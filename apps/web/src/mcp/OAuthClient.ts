import { createHash, randomBytes } from "node:crypto"
import { Clock, Context, Data, Deferred, Effect, Exit, Layer } from "effect"
import { HttpClient, HttpClientRequest } from "effect/http"
import {
  McpCredentialVault,
  type CredentialKey,
  type VaultedClientRegistration,
  type VaultError
} from "./CredentialVault.ts"
import {
  assertSecureMcpEndpoint,
  canonicalizeResourceUri,
  hasRequiredScopes,
  isLoopbackHost,
  mergeScopes,
  parseWwwAuthenticateBearer,
  protectedResourceMetadataUrls,
  validateAuthorizationServerMetadata,
  validateProtectedResourceMetadata,
  type AuthorizationServerMetadata,
  type OAuthPolicyError,
  type ProtectedResourceMetadata
} from "./OAuthPolicy.ts"

/**
 * Pure Effect MCP `2026-07-28` OAuth 2.1 Client:
 *  - RFC 9728 Protected Resource Metadata discovery (`WWW-Authenticate` + path-suffixed + root)
 *  - RFC 8414 + OpenID Connect Authorization Server Metadata discovery (enforces PKCE `S256`)
 *  - Client identity precedence: Pre-registered -> CIMD -> RFC 7591 DCR (with `application_type`)
 *  - PKCE `S256` + RFC 8707 `resource` indicator on authorize, token exchange, and refresh
 *  - RFC 9207 `iss` issuer validation on OAuth callback (mix-up attack protection)
 *  - Issuer-keyed (`SEP-2352`) encrypted token persistence via `McpCredentialVault`
 *  - Single-flight token refresh + RFC 6750 `403 insufficient_scope` step-up scope union
 */

export class OAuthDiscoveryError extends Data.TaggedError("OAuthDiscoveryError")<{
  readonly stage: "prm" | "as" | "dcr"
  readonly message: string
}> {}

export class OAuthTokenError extends Data.TaggedError("OAuthTokenError")<{
  readonly status?: number | undefined
  readonly oauthError?: string | undefined
  readonly message: string
}> {}

export class OAuthMixUpError extends Data.TaggedError("OAuthMixUpError")<{
  readonly expectedIssuer: string
  readonly actualIssuer: string | undefined
  readonly message: string
}> {}

export type McpOAuthClientError =
  | OAuthPolicyError
  | OAuthDiscoveryError
  | OAuthTokenError
  | OAuthMixUpError
  | VaultError

export interface StartAuthInput {
  readonly accountId: string
  readonly projectId: string
  readonly connectorId: string
  readonly resourceUrl: string
  readonly publicOrigin: string
  readonly wwwAuthenticate?: string | undefined
  readonly preconfiguredClientId?: string | undefined
  readonly extraScopes?: ReadonlyArray<string> | undefined
  readonly returnTo?: string | undefined
}

export interface StartAuthResult {
  readonly authorizeUrl: string
  readonly state: string
  readonly issuer: string
  readonly resourceUri: string
  readonly scopes: ReadonlyArray<string>
  readonly clientId: string
  readonly registrationSource: "static" | "cimd" | "dcr"
}

export interface CompleteAuthInput {
  readonly state: string
  readonly code: string
  readonly iss?: string | undefined
}

export interface CompleteAuthResult {
  readonly accountId: string
  readonly projectId: string
  readonly connectorId: string
  readonly asIssuer: string
  readonly resourceUri: string
  readonly scopes: ReadonlyArray<string>
  readonly expiresAtMs?: number | undefined
  readonly returnTo: string
}

export type ResolveTokenResult =
  | {
      readonly status: "ok"
      readonly accessToken: string
      readonly asIssuer: string
      readonly scopes: ReadonlyArray<string>
      readonly refreshed: boolean
    }
  | {
      readonly status: "auth_required"
      readonly authorizeUrl: string
      readonly state: string
      readonly issuer: string
      readonly resourceUri: string
      readonly scopes: ReadonlyArray<string>
      readonly reason: string
    }

export interface McpOAuthClientApi {
  readonly discoverProtectedResource: (
    resourceUrl: string,
    wwwAuthenticate?: string | undefined
  ) => Effect.Effect<{ readonly prm: ProtectedResourceMetadata; readonly resourceUri: string }, McpOAuthClientError>
  readonly discoverAuthorizationServer: (
    issuerUrl: string
  ) => Effect.Effect<AuthorizationServerMetadata, McpOAuthClientError>
  readonly resolveClientIdentity: (options: {
    readonly key: CredentialKey
    readonly asMetadata: AuthorizationServerMetadata
    readonly publicOrigin: string
    readonly redirectUri: string
    readonly preconfiguredClientId?: string | undefined
  }) => Effect.Effect<VaultedClientRegistration, McpOAuthClientError>
  readonly startAuthorization: (
    input: StartAuthInput
  ) => Effect.Effect<StartAuthResult, McpOAuthClientError>
  readonly completeAuthorization: (
    input: CompleteAuthInput
  ) => Effect.Effect<CompleteAuthResult, McpOAuthClientError>
  readonly resolveAccessToken: (options: {
    readonly accountId: string
    readonly projectId: string
    readonly connectorId: string
    readonly resourceUrl: string
    readonly publicOrigin: string
    readonly wwwAuthenticate?: string | undefined
    readonly preconfiguredClientId?: string | undefined
    readonly requiredScopes?: ReadonlyArray<string> | undefined
    readonly forceDiscover?: boolean | undefined
  }) => Effect.Effect<ResolveTokenResult, McpOAuthClientError>
}

const TOKEN_REFRESH_SKEW_MS = 30_000

const computePkceChallenge = (verifier: string): string =>
  createHash("sha256").update(verifier, "ascii").digest("base64url")

/**
 * Computes RFC 8414 + OIDC Discovery URLs in MCP `2026-07-28` priority order.
 */
export const authorizationServerMetadataUrls = (issuerUrl: string): ReadonlyArray<string> => {
  const parsed = new URL(issuerUrl)
  const origin = parsed.origin
  const pathname = parsed.pathname.replace(/\/+$/, "")
  if (pathname.length > 0 && pathname !== "/") {
    return [
      `${origin}/.well-known/oauth-authorization-server${pathname}`,
      `${origin}/.well-known/openid-configuration${pathname}`,
      `${origin}${pathname}/.well-known/openid-configuration`
    ]
  }
  return [
    `${origin}/.well-known/oauth-authorization-server`,
    `${origin}/.well-known/openid-configuration`
  ]
}

const parseScopeString = (raw: unknown): ReadonlyArray<string> =>
  typeof raw === "string"
    ? raw
        .split(/\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : []

const canonicalizeIssuer = (raw: string): string => raw.trim().replace(/\/+$/, "")

export class McpOAuthClient extends Context.Service<McpOAuthClient, McpOAuthClientApi>()(
  "openagents/mcp/OAuthClient"
) {
  static readonly layer = Layer.effect(
    McpOAuthClient,
    Effect.gen(function*() {
      const http = yield* HttpClient.HttpClient
      const vault = yield* McpCredentialVault
      const refreshFlights = new Map<string, Deferred.Deferred<string, McpOAuthClientError>>()

      const fetchJson = (
        url: string,
        stage: "prm" | "as"
      ): Effect.Effect<unknown, OAuthDiscoveryError | OAuthPolicyError> =>
        Effect.gen(function*() {
          yield* assertSecureMcpEndpoint(url)
          const res = yield* http
            .execute(HttpClientRequest.get(url).pipe(HttpClientRequest.setHeader("accept", "application/json")))
            .pipe(
              Effect.mapError(
                (err) =>
                  new OAuthDiscoveryError({
                    stage,
                    message: `HTTP error fetching ${url}: ${String(err)}`
                  })
              )
            )
          if (res.status < 200 || res.status >= 300) {
            return yield* Effect.fail(
              new OAuthDiscoveryError({
                stage,
                message: `Discovery URL ${url} returned HTTP ${res.status}`
              })
            )
          }
          return yield* res.json.pipe(
            Effect.mapError(
              (err) =>
                new OAuthDiscoveryError({
                  stage,
                  message: `Invalid JSON at ${url}: ${String(err)}`
                })
            )
          )
        })

      const discoverProtectedResource: McpOAuthClientApi["discoverProtectedResource"] = (
        resourceUrl,
        wwwAuthenticate
      ) =>
        Effect.gen(function*() {
          const resourceUri = yield* canonicalizeResourceUri(resourceUrl)
          const challenge = parseWwwAuthenticateBearer(wwwAuthenticate)
          const fallbackUrls = yield* protectedResourceMetadataUrls(resourceUri)
          const candidates: Array<string> = []
          if (challenge?.resourceMetadata) {
            candidates.push(challenge.resourceMetadata)
          }
          for (const u of fallbackUrls) {
            if (!candidates.includes(u)) candidates.push(u)
          }

          let lastErr: McpOAuthClientError = new OAuthDiscoveryError({
            stage: "prm",
            message: `No Protected Resource Metadata found for ${resourceUri}`
          })
          for (const url of candidates) {
            const attempt = yield* fetchJson(url, "prm").pipe(
              Effect.flatMap((json) => validateProtectedResourceMetadata(json, resourceUri)),
              Effect.result
            )
            if (attempt._tag === "Success") {
              return { prm: attempt.success, resourceUri }
            }
            // Audience mismatch is a hard security failure — do not silently fall through
            if (attempt.failure._tag === "AudienceMismatchError") {
              return yield* Effect.fail(attempt.failure)
            }
            lastErr = attempt.failure
          }
          return yield* Effect.fail(lastErr)
        })

      const discoverAuthorizationServer: McpOAuthClientApi["discoverAuthorizationServer"] = (
        issuerUrl
      ) =>
        Effect.gen(function*() {
          yield* assertSecureMcpEndpoint(issuerUrl)
          const candidates = authorizationServerMetadataUrls(issuerUrl)
          let lastErr: McpOAuthClientError = new OAuthDiscoveryError({
            stage: "as",
            message: `No Authorization Server Metadata found for ${issuerUrl}`
          })
          for (const url of candidates) {
            const attempt = yield* fetchJson(url, "as").pipe(
              Effect.flatMap((json) => validateAuthorizationServerMetadata(json)),
              Effect.result
            )
            if (attempt._tag === "Success") {
              // Enforce RFC 8414 exact issuer match
              if (canonicalizeIssuer(attempt.success.issuer) !== canonicalizeIssuer(issuerUrl)) {
                return yield* Effect.fail(
                  new OAuthMixUpError({
                    expectedIssuer: canonicalizeIssuer(issuerUrl),
                    actualIssuer: canonicalizeIssuer(attempt.success.issuer),
                    message: `AS metadata issuer '${attempt.success.issuer}' does not match expected '${issuerUrl}'`
                  })
                )
              }
              return attempt.success
            }
            lastErr = attempt.failure
          }
          return yield* Effect.fail(lastErr)
        })

      const resolveClientIdentity: McpOAuthClientApi["resolveClientIdentity"] = ({
        key,
        asMetadata,
        publicOrigin,
        redirectUri,
        preconfiguredClientId
      }) =>
        Effect.gen(function*() {
          if (preconfiguredClientId && preconfiguredClientId.trim().length > 0) {
            const reg = {
              clientId: preconfiguredClientId.trim(),
              registrationSource: "static" as const,
              redirectUri
            }
            yield* vault.putClientRegistration(key, reg)
            return { ...reg, registeredAtMs: yield* Clock.currentTimeMillis }
          }

          const cached = yield* vault.getClientRegistration(key)
          if (cached && cached.redirectUri === redirectUri) {
            return cached
          }

          // MCP 2026-07-28 preferred path: Client ID Metadata Document (CIMD)
          if (asMetadata.client_id_metadata_document_supported === true) {
            const cleanOrigin = publicOrigin.trim().replace(/\/+$/, "")
            const cimdClientId = `${cleanOrigin}/.well-known/oauth-client.json`
            const reg = {
              clientId: cimdClientId,
              registrationSource: "cimd" as const,
              redirectUri
            }
            yield* vault.putClientRegistration(key, reg)
            return { ...reg, registeredAtMs: yield* Clock.currentTimeMillis }
          }

          // Fallback: RFC 7591 Dynamic Client Registration with explicit `application_type`
          if (asMetadata.registration_endpoint) {
            yield* assertSecureMcpEndpoint(asMetadata.registration_endpoint)
            let appType: "web" | "native" = "web"
            try {
              const parsedRedir = new URL(redirectUri)
              if (parsedRedir.protocol === "http:" && isLoopbackHost(parsedRedir.hostname)) {
                appType = "native"
              }
            } catch {
              appType = "web"
            }

            const supportedMethods = asMetadata.token_endpoint_auth_methods_supported ?? []
            const preferredAuthMethods: ReadonlyArray<"none" | "client_secret_post"> =
              supportedMethods.length > 0 &&
              !supportedMethods.includes("none") &&
              supportedMethods.includes("client_secret_post")
                ? ["client_secret_post"]
                : ["none", "client_secret_post"]

            let parsed: Record<string, unknown> | null = null
            let lastStatus = 500
            for (const authMethod of preferredAuthMethods) {
              const dcrBody = {
                client_name: "OpenAgents",
                client_uri: publicOrigin.trim().replace(/\/+$/, ""),
                redirect_uris: [redirectUri],
                grant_types: ["authorization_code", "refresh_token"],
                response_types: ["code"],
                token_endpoint_auth_method: authMethod,
                application_type: appType
              }

              const req = yield* HttpClientRequest.post(asMetadata.registration_endpoint).pipe(
                HttpClientRequest.setHeader("accept", "application/json"),
                HttpClientRequest.bodyJson(dcrBody),
                Effect.mapError(
                  (err) =>
                    new OAuthDiscoveryError({
                      stage: "dcr",
                      message: `Failed to encode DCR payload: ${String(err)}`
                    })
                )
              )
              const res = yield* http.execute(req).pipe(
                Effect.mapError(
                  (err) =>
                    new OAuthDiscoveryError({
                      stage: "dcr",
                      message: `DCR request failed: ${String(err)}`
                    })
                )
              )
              lastStatus = res.status
              if (res.status >= 200 && res.status < 300) {
                parsed = (yield* res.json.pipe(
                  Effect.mapError(
                    (err) =>
                      new OAuthDiscoveryError({
                        stage: "dcr",
                        message: `Invalid DCR JSON response: ${String(err)}`
                      })
                  )
                )) as Record<string, unknown>
                break
              }
              if (res.status !== 400) break
            }

            if (!parsed) {
              return yield* Effect.fail(
                new OAuthDiscoveryError({
                  stage: "dcr",
                  message: `DCR endpoint returned HTTP ${lastStatus}`
                })
              )
            }

            const clientId = typeof parsed["client_id"] === "string" ? parsed["client_id"].trim() : ""
            if (clientId.length === 0) {
              return yield* Effect.fail(
                new OAuthDiscoveryError({
                  stage: "dcr",
                  message: "DCR response missing client_id"
                })
              )
            }
            const clientSecret =
              typeof parsed["client_secret"] === "string" && parsed["client_secret"].length > 0
                ? parsed["client_secret"]
                : undefined
            const reg = {
              clientId,
              ...(clientSecret !== undefined ? { clientSecret } : {}),
              registrationSource: "dcr" as const,
              redirectUri
            }
            yield* vault.putClientRegistration(key, reg)
            return { ...reg, registeredAtMs: yield* Clock.currentTimeMillis }
          }

          return yield* Effect.fail(
            new OAuthDiscoveryError({
              stage: "dcr",
              message:
                "Authorization server supports neither CIMD nor Dynamic Client Registration and no pre-registered clientId was provided"
            })
          )
        })

      const postTokenForm = (
        tokenEndpoint: string,
        form: Record<string, string>,
        clientSecret?: string | undefined,
        clientId?: string | undefined
      ): Effect.Effect<
        {
          readonly accessToken: string
          readonly refreshToken?: string | undefined
          readonly tokenType: string
          readonly scopes: ReadonlyArray<string>
          readonly expiresAtMs?: number | undefined
        },
        McpOAuthClientError
      > =>
        Effect.gen(function*() {
          yield* assertSecureMcpEndpoint(tokenEndpoint)
          const params = new URLSearchParams()
          for (const [k, v] of Object.entries(form)) {
            if (v.length > 0) params.set(k, v)
          }
          let req = HttpClientRequest.post(tokenEndpoint).pipe(
            HttpClientRequest.setHeader("accept", "application/json"),
            HttpClientRequest.setHeader("content-type", "application/x-www-form-urlencoded"),
            HttpClientRequest.bodyText(params.toString(), "application/x-www-form-urlencoded")
          )
          if (clientSecret && clientId) {
            const basic = Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64")
            req = HttpClientRequest.setHeader(req, "authorization", `Basic ${basic}`)
          }
          const res = yield* http.execute(req).pipe(
            Effect.mapError(
              (err) =>
                new OAuthTokenError({
                  message: `Token request to ${tokenEndpoint} failed: ${String(err)}`
                })
            )
          )
          const body = (yield* res.json.pipe(Effect.orElseSucceed(() => ({})))) as Record<
            string,
            unknown
          >
          if (res.status < 200 || res.status >= 300) {
            const oauthErr = typeof body["error"] === "string" ? body["error"] : undefined
            const desc =
              typeof body["error_description"] === "string"
                ? body["error_description"]
                : `Token endpoint returned HTTP ${res.status}`
            return yield* Effect.fail(
              new OAuthTokenError({
                status: res.status,
                ...(oauthErr !== undefined ? { oauthError: oauthErr } : {}),
                message: desc
              })
            )
          }
          const accessToken =
            typeof body["access_token"] === "string" ? body["access_token"].trim() : ""
          if (accessToken.length === 0) {
            return yield* Effect.fail(
              new OAuthTokenError({
                status: res.status,
                message: "Token response missing access_token"
              })
            )
          }
          const refreshToken =
            typeof body["refresh_token"] === "string" && body["refresh_token"].trim().length > 0
              ? body["refresh_token"].trim()
              : undefined
          const tokenType =
            typeof body["token_type"] === "string" && body["token_type"].trim().length > 0
              ? body["token_type"].trim()
              : "Bearer"
          const nowMs = yield* Clock.currentTimeMillis
          const expiresIn =
            typeof body["expires_in"] === "number" && Number.isFinite(body["expires_in"]) && body["expires_in"] > 0
              ? body["expires_in"]
              : undefined
          const expiresAtMs = expiresIn !== undefined ? nowMs + Math.floor(expiresIn * 1000) : undefined
          return {
            accessToken,
            ...(refreshToken !== undefined ? { refreshToken } : {}),
            tokenType,
            scopes: parseScopeString(body["scope"]),
            ...(expiresAtMs !== undefined ? { expiresAtMs } : {})
          }
        })

      const startAuthorization: McpOAuthClientApi["startAuthorization"] = (input) =>
        Effect.gen(function*() {
          const { prm, resourceUri } = yield* discoverProtectedResource(
            input.resourceUrl,
            input.wwwAuthenticate
          )
          const asIssuer = canonicalizeIssuer(prm.authorization_servers[0]!)
          const asMetadata = yield* discoverAuthorizationServer(asIssuer)

          const cleanOrigin = input.publicOrigin.trim().replace(/\/+$/, "")
          const redirectUri = `${cleanOrigin}/api/mcp/oauth/callback`
          const key: CredentialKey = {
            accountId: input.accountId,
            projectId: input.projectId,
            asIssuer,
            resourceUri
          }

          const clientReg = yield* resolveClientIdentity({
            key,
            asMetadata,
            publicOrigin: cleanOrigin,
            redirectUri,
            preconfiguredClientId: input.preconfiguredClientId
          })

          // Step-up scope union: existing granted scopes ∪ challenge scopes ∪ extra scopes (fallback PRM scopes)
          const existingToken = yield* vault.getToken(key)
          const challenge = parseWwwAuthenticateBearer(input.wwwAuthenticate)
          let scopes = mergeScopes(existingToken?.scopes ?? [], [
            ...(challenge?.scopes ?? []),
            ...(input.extraScopes ?? [])
          ])
          if (scopes.length === 0 && prm.scopes_supported && prm.scopes_supported.length > 0) {
            scopes = [...prm.scopes_supported]
          }

          const codeVerifier = randomBytes(32).toString("base64url")
          const codeChallenge = computePkceChallenge(codeVerifier)
          const state = randomBytes(24).toString("base64url")

          yield* vault.setConnectorLastIssuer(
            input.accountId,
            input.projectId,
            input.connectorId,
            asIssuer
          )

          yield* vault.putPendingAuth({
            state,
            accountId: input.accountId,
            projectId: input.projectId,
            connectorId: input.connectorId,
            resourceUri,
            asIssuer,
            authorizationEndpoint: asMetadata.authorization_endpoint,
            tokenEndpoint: asMetadata.token_endpoint,
            clientId: clientReg.clientId,
            ...(clientReg.clientSecret !== undefined
              ? { clientSecret: clientReg.clientSecret }
              : {}),
            redirectUri,
            codeVerifier,
            requestedScopes: scopes,
            expectIssParam: asMetadata.authorization_response_iss_parameter_supported === true,
            returnTo: input.returnTo ?? `/projects/${input.projectId}`
          })

          const authUrl = new URL(asMetadata.authorization_endpoint)
          authUrl.searchParams.set("response_type", "code")
          authUrl.searchParams.set("client_id", clientReg.clientId)
          authUrl.searchParams.set("redirect_uri", redirectUri)
          authUrl.searchParams.set("code_challenge", codeChallenge)
          authUrl.searchParams.set("code_challenge_method", "S256")
          authUrl.searchParams.set("state", state)
          authUrl.searchParams.set("resource", resourceUri)
          if (scopes.length > 0) {
            authUrl.searchParams.set("scope", scopes.join(" "))
          }

          return {
            authorizeUrl: authUrl.toString(),
            state,
            issuer: asIssuer,
            resourceUri,
            scopes,
            clientId: clientReg.clientId,
            registrationSource: clientReg.registrationSource
          }
        })

      const completeAuthorization: McpOAuthClientApi["completeAuthorization"] = (input) =>
        Effect.gen(function*() {
          const pending = yield* vault.consumePendingAuth(input.state)

          // RFC 9207 Authorization Server Issuer Identification (mix-up protection)
          const actualIss = input.iss !== undefined ? canonicalizeIssuer(input.iss) : undefined
          if (pending.expectIssParam && actualIss === undefined) {
            return yield* Effect.fail(
              new OAuthMixUpError({
                expectedIssuer: pending.asIssuer,
                actualIssuer: undefined,
                message: "Authorization response missing required RFC 9207 'iss' parameter"
              })
            )
          }
          if (actualIss !== undefined && actualIss !== pending.asIssuer) {
            return yield* Effect.fail(
              new OAuthMixUpError({
                expectedIssuer: pending.asIssuer,
                actualIssuer: actualIss,
                message: `RFC 9207 issuer mismatch: expected '${pending.asIssuer}', got '${actualIss}'`
              })
            )
          }

          const tokenRes = yield* postTokenForm(
            pending.tokenEndpoint,
            {
              grant_type: "authorization_code",
              code: input.code,
              redirect_uri: pending.redirectUri,
              client_id: pending.clientId,
              code_verifier: pending.codeVerifier,
              resource: pending.resourceUri
            },
            pending.clientSecret,
            pending.clientId
          )

          const grantedScopes =
            tokenRes.scopes.length > 0 ? tokenRes.scopes : pending.requestedScopes

          const key: CredentialKey = {
            accountId: pending.accountId,
            projectId: pending.projectId,
            asIssuer: pending.asIssuer,
            resourceUri: pending.resourceUri
          }

          yield* vault.putToken(key, {
            accessToken: tokenRes.accessToken,
            ...(tokenRes.refreshToken !== undefined ? { refreshToken: tokenRes.refreshToken } : {}),
            tokenType: tokenRes.tokenType,
            scopes: grantedScopes,
            ...(tokenRes.expiresAtMs !== undefined ? { expiresAtMs: tokenRes.expiresAtMs } : {}),
            clientId: pending.clientId
          })

          yield* vault.setConnectorLastIssuer(
            pending.accountId,
            pending.projectId,
            pending.connectorId,
            pending.asIssuer
          )

          return {
            accountId: pending.accountId,
            projectId: pending.projectId,
            connectorId: pending.connectorId,
            asIssuer: pending.asIssuer,
            resourceUri: pending.resourceUri,
            scopes: grantedScopes,
            ...(tokenRes.expiresAtMs !== undefined ? { expiresAtMs: tokenRes.expiresAtMs } : {}),
            returnTo: pending.returnTo
          }
        })

      const refreshAccessTokenSingleFlight = (options: {
        readonly key: CredentialKey
        readonly refreshToken: string
        readonly currentScopes: ReadonlyArray<string>
        readonly asMetadata: AuthorizationServerMetadata
        readonly clientId: string
        readonly clientSecret?: string | undefined
      }): Effect.Effect<string, McpOAuthClientError> =>
        Effect.gen(function*() {
          const flightKey = `${options.key.accountId}\0${options.key.projectId}\0${options.key.asIssuer}\0${options.key.resourceUri}`
          const existing = refreshFlights.get(flightKey)
          if (existing) {
            return yield* Deferred.await(existing)
          }
          const deferred = yield* Deferred.make<string, McpOAuthClientError>()
          refreshFlights.set(flightKey, deferred)

          const exit = yield* Effect.exit(
            Effect.gen(function*() {
              const refreshed = yield* postTokenForm(
                options.asMetadata.token_endpoint,
                {
                  grant_type: "refresh_token",
                  refresh_token: options.refreshToken,
                  client_id: options.clientId,
                  resource: options.key.resourceUri
                },
                options.clientSecret,
                options.clientId
              )
              yield* vault.putToken(options.key, {
                accessToken: refreshed.accessToken,
                refreshToken: refreshed.refreshToken ?? options.refreshToken,
                tokenType: refreshed.tokenType,
                scopes: refreshed.scopes.length > 0 ? refreshed.scopes : options.currentScopes,
                ...(refreshed.expiresAtMs !== undefined
                  ? { expiresAtMs: refreshed.expiresAtMs }
                  : {}),
                clientId: options.clientId
              })
              return refreshed.accessToken
            })
          )
          refreshFlights.delete(flightKey)

          if (Exit.isSuccess(exit)) {
            yield* Deferred.succeed(deferred, exit.value)
            return exit.value
          }
          yield* Deferred.failCause(deferred, exit.cause)
          return yield* Effect.failCause(exit.cause)
        })

      const resolveAccessToken: McpOAuthClientApi["resolveAccessToken"] = (options) =>
        Effect.gen(function*() {
          const resourceUri = yield* canonicalizeResourceUri(options.resourceUrl)
          const connector = yield* vault.getConnector(
            options.accountId,
            options.projectId,
            options.connectorId
          )
          const challenge = parseWwwAuthenticateBearer(options.wwwAuthenticate)
          const requiredScopes = mergeScopes(
            options.requiredScopes ?? [],
            challenge?.scopes ?? []
          )
          const nowMs = yield* Clock.currentTimeMillis

          // Fast path when we already know lastIssuer and aren't forcing re-discovery
          let asIssuer = connector?.lastIssuer
          if (!asIssuer || options.forceDiscover || challenge?.resourceMetadata) {
            const { prm } = yield* discoverProtectedResource(resourceUri, options.wwwAuthenticate)
            asIssuer = canonicalizeIssuer(prm.authorization_servers[0]!)
            yield* vault.setConnectorLastIssuer(
              options.accountId,
              options.projectId,
              options.connectorId,
              asIssuer
            )
          }

          const key: CredentialKey = {
            accountId: options.accountId,
            projectId: options.projectId,
            asIssuer,
            resourceUri
          }

          const stored = yield* vault.getToken(key)
          const scopesSatisfied =
            stored !== null &&
            (challenge?.error !== "insufficient_scope" &&
              hasRequiredScopes(stored.scopes, requiredScopes))

          if (stored && scopesSatisfied) {
            const isFresh =
              stored.expiresAtMs === undefined || nowMs < stored.expiresAtMs - TOKEN_REFRESH_SKEW_MS
            if (isFresh && !options.forceDiscover) {
              return {
                status: "ok" as const,
                accessToken: stored.accessToken,
                asIssuer,
                scopes: stored.scopes,
                refreshed: false
              }
            }
            if (stored.refreshToken) {
              const asMetadata = yield* discoverAuthorizationServer(asIssuer)
              const clientReg = yield* vault.getClientRegistration(key)
              const clientId =
                stored.clientId ?? clientReg?.clientId ?? options.preconfiguredClientId ?? ""
              if (clientId.length > 0) {
                const refreshAttempt = yield* refreshAccessTokenSingleFlight({
                  key,
                  refreshToken: stored.refreshToken,
                  currentScopes: stored.scopes,
                  asMetadata,
                  clientId,
                  clientSecret: clientReg?.clientSecret
                }).pipe(Effect.result)

                if (refreshAttempt._tag === "Success") {
                  const updated = yield* vault.getToken(key)
                  return {
                    status: "ok" as const,
                    accessToken: refreshAttempt.success,
                    asIssuer,
                    scopes: updated?.scopes ?? stored.scopes,
                    refreshed: true
                  }
                }
              }
            }
          }

          // Missing token, issuer migrated, refresh failed, or step-up scopes needed -> start OAuth
          const started = yield* startAuthorization({
            accountId: options.accountId,
            projectId: options.projectId,
            connectorId: options.connectorId,
            resourceUrl: resourceUri,
            publicOrigin: options.publicOrigin,
            wwwAuthenticate: options.wwwAuthenticate,
            preconfiguredClientId: options.preconfiguredClientId,
            extraScopes: requiredScopes
          })

          const reason =
            challenge?.error === "insufficient_scope" || !scopesSatisfied
              ? `Additional OAuth scope(s) required: ${started.scopes.join(" ")}`
              : "OAuth authorization required"

          return {
            status: "auth_required" as const,
            authorizeUrl: started.authorizeUrl,
            state: started.state,
            issuer: started.issuer,
            resourceUri: started.resourceUri,
            scopes: started.scopes,
            reason
          }
        })

      return McpOAuthClient.of({
        discoverProtectedResource,
        discoverAuthorizationServer,
        resolveClientIdentity,
        startAuthorization,
        completeAuthorization,
        resolveAccessToken
      })
    })
  )
}
