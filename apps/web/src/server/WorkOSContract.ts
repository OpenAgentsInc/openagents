import { Data, Context, Effect, Layer, Redacted } from "effect"

/**
 * Pure, dependency-free contract for optional WorkOS AuthKit & Pipes integration.
 *
 * Core open-source control-plane modules (`apiRoutes`, `SessionHub`, `GitHubPrService`,
 * `stdioEntry`, `createServerLayer`) depend ONLY on this contract and default to
 * `WorkOSService.layerDisabled` in self-hosted mode — zero external WorkOS SDK dependency.
 *
 * Hosted deployments (e.g. `openagents.com`) provide the live WorkOS adapter layer
 * from `WorkOSService.ts` at the server composition root.
 */

export class WorkOSError extends Data.TaggedError("WorkOSError")<{
  readonly status: number
  readonly code: string
  readonly message: string
}> {
  constructor(message: string, status = 502, code = "workos_error") {
    super({ message, status, code })
  }
}

export interface WorkOSUserProfile {
  readonly id: string
  readonly email: string
  readonly firstName: string | null
  readonly lastName: string | null
  readonly profilePictureUrl: string | null
  readonly organizationId: string | null
}

export interface GitHubPipeStatus {
  readonly connected: boolean
  readonly needsReauth: boolean
  readonly scopes: ReadonlyArray<string>
  readonly missingScopes: ReadonlyArray<string>
  readonly login: string | null
  readonly accountIdentifier: string | null
}

export interface GitHubSandboxCredentials {
  readonly token: Redacted.Redacted<string>
  readonly id?: string | undefined
  readonly createdAtMs?: number | null | undefined
  readonly login: string
  readonly name: string
  readonly email: string
  readonly scopes: ReadonlyArray<string>
  readonly missingScopes: ReadonlyArray<string>
}

export type WorkOSOAuthProvider =
  | "authkit"
  | "GoogleOAuth"
  | "AppleOAuth"
  | "GitHubOAuth"

export interface WorkOSActionResult {
  readonly object: "authentication_action_response" | "user_registration_action_response"
  readonly payload: {
    readonly timestamp: number
    readonly verdict: "Allow" | "Deny"
    readonly error_message?: string
  }
  readonly signature: string
}

export interface WorkOSWebhookEvent {
  readonly id: string
  readonly event: string
}

export interface WorkOSServiceApi {
  readonly enabled: boolean
  readonly clientId: string
  readonly actionSecretConfigured: boolean
  readonly webhookSecretConfigured: boolean
  readonly getAuthKitUrl: (opts: {
    readonly redirectUri: string
    readonly state: string
    readonly provider?: WorkOSOAuthProvider | undefined
    readonly screenHint?: "sign-in" | "sign-up" | undefined
    readonly loginHint?: string | undefined
  }) => Effect.Effect<string, WorkOSError>
  readonly authenticateWithCode: (opts: {
    readonly code: string
    readonly codeVerifier?: string | undefined
    readonly ipAddress?: string | undefined
    readonly userAgent?: string | undefined
  }) => Effect.Effect<WorkOSUserProfile, WorkOSError>
  readonly startMagicAuth: (opts: {
    readonly email: string
    readonly ipAddress?: string | undefined
    readonly userAgent?: string | undefined
    readonly signal?: AbortSignal | undefined
  }) => Effect.Effect<{ readonly id: string; readonly email: string }, WorkOSError>
  readonly verifyMagicAuth: (opts: {
    readonly email: string
    readonly code: string
    readonly ipAddress?: string | undefined
    readonly userAgent?: string | undefined
    readonly signal?: AbortSignal | undefined
  }) => Effect.Effect<WorkOSUserProfile, WorkOSError>
  readonly handleAction: (opts: {
    readonly rawBody: string
    readonly sigHeader: string
  }) => Effect.Effect<WorkOSActionResult, WorkOSError>
  readonly verifyWebhook: (opts: {
    readonly rawBody: string
    readonly sigHeader: string
  }) => Effect.Effect<WorkOSWebhookEvent, WorkOSError>
  readonly getGitHubAuthorizeUrl: (opts: {
    readonly userId: string
    readonly organizationId?: string | undefined
    readonly returnTo: string
    readonly codeChallenge?: string | undefined
    readonly codeChallengeMethod?: "S256" | undefined
  }) => Effect.Effect<string, WorkOSError>
  readonly finishGitHubConnection?: (opts: {
    readonly connectCode: string
    readonly codeVerifier: string
    readonly state?: string | undefined
    readonly userId?: string | undefined
  }) => Effect.Effect<void, WorkOSError>
  readonly getGitHubStatus: (opts: {
    readonly userId: string
    readonly organizationId?: string | undefined
  }) => Effect.Effect<GitHubPipeStatus, WorkOSError>
  readonly getGitHubCredentials: (opts: {
    readonly userId: string
    readonly organizationId?: string | undefined
    readonly fallbackName?: string | undefined
    readonly fallbackEmail?: string | undefined
  }) => Effect.Effect<GitHubSandboxCredentials | null, WorkOSError>
  readonly disconnectGitHub: (opts: {
    readonly userId: string
    readonly organizationId?: string | undefined
  }) => Effect.Effect<void, WorkOSError>
  readonly saveGitHubConnection?: (opts: {
    readonly userId: string
    readonly organizationId?: string | undefined
    readonly accessToken: string
    readonly scopes: ReadonlyArray<string>
    readonly login: string
    readonly name: string
  }) => Effect.Effect<void, WorkOSError>
  readonly findUserByEmail?: (
    email: string
  ) => Effect.Effect<WorkOSUserProfile | null, WorkOSError>
}

export class WorkOSService extends Context.Service<WorkOSService, WorkOSServiceApi>()(
  "openagents/WorkOSService"
) {
  static readonly makeDisabled = (): WorkOSServiceApi =>
    WorkOSService.of({
      enabled: false,
      clientId: "",
      actionSecretConfigured: false,
      webhookSecretConfigured: false,
      getAuthKitUrl: () =>
        Effect.fail(
          new WorkOSError(
            "WorkOS AuthKit is not configured. Set WORKOS_API_KEY and WORKOS_CLIENT_ID.",
            503,
            "workos_not_configured"
          )
        ),
      authenticateWithCode: () =>
        Effect.fail(
          new WorkOSError("WorkOS AuthKit is not configured.", 503, "workos_not_configured")
        ),
      startMagicAuth: () =>
        Effect.fail(
          new WorkOSError("WorkOS Magic Auth is not configured.", 503, "workos_not_configured")
        ),
      verifyMagicAuth: () =>
        Effect.fail(
          new WorkOSError("WorkOS Magic Auth is not configured.", 503, "workos_not_configured")
        ),
      handleAction: () =>
        Effect.fail(
          new WorkOSError(
            "WorkOS Actions secret is not configured.",
            503,
            "workos_action_not_configured"
          )
        ),
      verifyWebhook: () =>
        Effect.fail(
          new WorkOSError(
            "WorkOS Webhook secret is not configured.",
            503,
            "workos_webhook_not_configured"
          )
        ),
      getGitHubAuthorizeUrl: () =>
        Effect.fail(
          new WorkOSError("WorkOS Pipes is not configured.", 503, "workos_not_configured")
        ),
      finishGitHubConnection: () =>
        Effect.fail(
          new WorkOSError("WorkOS Pipes is not configured.", 503, "workos_not_configured")
        ),
      getGitHubStatus: () =>
        Effect.succeed({
          connected: false,
          needsReauth: false,
          scopes: [],
          missingScopes: [],
          login: null,
          accountIdentifier: null
        }),
      getGitHubCredentials: () => Effect.succeed(null),
      disconnectGitHub: () => Effect.void,
      saveGitHubConnection: () => Effect.void
    })

  static readonly layerDisabled = Layer.sync(WorkOSService, () => WorkOSService.makeDisabled())

  /**
   * Zero-dependency HTTP WorkOS AuthKit, Magic Auth & Pipes client enabled when
   * `WORKOS_API_KEY` and `WORKOS_CLIENT_ID` (or `OA_WORKOS_*`) are configured.
   * Falls back cleanly to `makeDisabled()` when unset or `OA_WORKOS_ENABLED=0`.
   */
  static readonly makeFromEnv = (
    env: Readonly<Record<string, string | undefined>> = process.env,
    opts?: {
      readonly fetchImpl?: typeof fetch | undefined
    }
  ): WorkOSServiceApi => {
    const workosFlag = (env["OA_WORKOS_ENABLED"] ?? "").trim().toLowerCase()
    if (workosFlag === "0" || workosFlag === "false") {
      return WorkOSService.makeDisabled()
    }
    const apiKey = (env["WORKOS_API_KEY"] ?? env["OA_WORKOS_API_KEY"] ?? "").trim()
    const clientId = (env["WORKOS_CLIENT_ID"] ?? env["OA_WORKOS_CLIENT_ID"] ?? "").trim()
    if (apiKey.length === 0 || clientId.length === 0) {
      return WorkOSService.makeDisabled()
    }
    const origin = (env["WORKOS_API_ORIGIN"] ?? "https://api.workos.com").trim().replace(/\/+$/, "")
    const githubApiOrigin = (env["GITHUB_API_BASE_URL"] ?? "https://api.github.com")
      .trim()
      .replace(/\/+$/, "")
    const fetchFn = opts?.fetchImpl ?? fetch

    interface CachedGitHubProfile {
      readonly id: string
      readonly createdAtMs: number | null
      readonly login: string
      readonly name: string
      readonly email: string
      readonly fetchedAt: number
    }

    const ghProfileCache = new Map<string, CachedGitHubProfile>()

    const fetchGitHubProfile = async (
      accessToken: string,
      fallbackName?: string,
      fallbackEmail?: string
    ): Promise<CachedGitHubProfile> => {
      const signal = AbortSignal.timeout(8_000)
      try {
        const res = await fetchFn(`${githubApiOrigin}/user`, {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: "application/vnd.github+json",
            "User-Agent": "openagents-web"
          },
          signal
        })
        if (!res.ok) {
          return {
            id: "",
            createdAtMs: null,
            login: "",
            name: fallbackName || "OpenAgents User",
            email: fallbackEmail || "user@openagents.com",
            fetchedAt: 0
          }
        }
        const data = (await res.json()) as Record<string, unknown>
        const rawId = data["id"]
        const id =
          typeof rawId === "number" && Number.isFinite(rawId)
            ? String(Math.trunc(rawId))
            : typeof rawId === "string"
              ? rawId.trim()
              : ""
        const rawCreated = typeof data["created_at"] === "string" ? data["created_at"].trim() : ""
        const parsedCreated = rawCreated.length > 0 ? Date.parse(rawCreated) : Number.NaN
        const createdAtMs = Number.isFinite(parsedCreated) && parsedCreated > 0 ? parsedCreated : null
        const login = typeof data["login"] === "string" ? data["login"].trim() : ""
        const name =
          (typeof data["name"] === "string" && data["name"].trim().length > 0
            ? data["name"].trim()
            : login) ||
          fallbackName ||
          "OpenAgents User"
        let resolvedEmail =
          typeof data["email"] === "string" && data["email"].trim().length > 0
            ? data["email"].trim()
            : ""
        if (resolvedEmail.length === 0) {
          try {
            const emailsRes = await fetchFn(`${githubApiOrigin}/user/emails`, {
              headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: "application/vnd.github+json",
                "User-Agent": "openagents-web"
              },
              signal
            })
            if (emailsRes.ok) {
              const emailsJson: unknown = await emailsRes.json()
              if (Array.isArray(emailsJson)) {
                const records = emailsJson.filter(
                  (entry): entry is Record<string, unknown> =>
                    typeof entry === "object" && entry !== null && !Array.isArray(entry)
                )
                const primaryVerified = records.find(
                  (e) =>
                    e["primary"] === true &&
                    e["verified"] === true &&
                    typeof e["email"] === "string" &&
                    e["email"].trim().length > 0
                )
                const anyVerified = records.find(
                  (e) =>
                    e["verified"] === true &&
                    typeof e["email"] === "string" &&
                    e["email"].trim().length > 0
                )
                const picked = primaryVerified ?? anyVerified
                if (picked && typeof picked["email"] === "string") {
                  resolvedEmail = picked["email"].trim()
                }
              }
            }
          } catch {
            // Fall through to fallback email
          }
        }
        const email =
          resolvedEmail ||
          fallbackEmail ||
          (login ? `${login}@users.noreply.github.com` : "user@openagents.com")
        return { id, createdAtMs, login, name, email, fetchedAt: Date.now() }
      } catch {
        return {
          id: "",
          createdAtMs: null,
          login: "",
          name: fallbackName || "OpenAgents User",
          email: fallbackEmail || "user@openagents.com",
          fetchedAt: 0
        }
      }
    }

    const resolveGhProfile = async (
      userId: string,
      accessToken: string,
      fallbackName?: string,
      fallbackEmail?: string
    ): Promise<CachedGitHubProfile> => {
      const cached = ghProfileCache.get(userId)
      if (cached && cached.login.length > 0 && Date.now() - cached.fetchedAt < 10 * 60_000) {
        return cached
      }
      const fresh = await fetchGitHubProfile(accessToken, fallbackName, fallbackEmail)
      if (fresh.login.length > 0) {
        ghProfileCache.set(userId, fresh)
      }
      return fresh
    }

    const requestWorkosJson = async (opts: {
      readonly method: "GET" | "POST" | "PUT" | "DELETE"
      readonly endpoint: string
      readonly query?: Readonly<Record<string, string | undefined>> | undefined
      readonly payload?: Record<string, unknown> | undefined
      readonly fallbackMessage: string
      readonly allowNotFound?: boolean | undefined
    }): Promise<Record<string, unknown>> => {
      const url = new URL(`${origin}${opts.endpoint}`)
      if (opts.query) {
        for (const [k, v] of Object.entries(opts.query)) {
          if (v !== undefined && v.length > 0) {
            url.searchParams.set(k, v)
          }
        }
      }
      const res = await fetchFn(url.toString(), {
        method: opts.method,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
          ...(opts.payload !== undefined ? { "Content-Type": "application/json" } : {})
        },
        ...(opts.payload !== undefined ? { body: JSON.stringify(opts.payload) } : {}),
        signal: AbortSignal.timeout(12_000)
      })
      if (opts.allowNotFound && res.status === 404) {
        return {}
      }
      const text = await res.text()
      let body: Record<string, unknown> = {}
      try {
        const parsed: unknown = JSON.parse(text)
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          body = parsed as Record<string, unknown>
        }
      } catch {
        // non-JSON response handled below
      }
      if (!res.ok) {
        const errMsg =
          typeof body["message"] === "string" && body["message"].trim().length > 0
            ? body["message"].trim()
            : typeof body["error_description"] === "string" &&
                body["error_description"].trim().length > 0
              ? body["error_description"].trim()
              : opts.fallbackMessage
        const errCode =
          typeof body["code"] === "string" && body["code"].trim().length > 0
            ? body["code"].trim()
            : typeof body["error"] === "string" && body["error"].trim().length > 0
              ? body["error"].trim()
              : "workos_error"
        throw new WorkOSError(
          errMsg,
          res.status >= 400 && res.status < 600 ? res.status : 502,
          errCode
        )
      }
      return body
    }

    const postWorkosJson = (
      endpoint: string,
      payload: Record<string, unknown>,
      fallbackMessage: string
    ): Promise<Record<string, unknown>> =>
      requestWorkosJson({
        method: "POST",
        endpoint,
        payload,
        fallbackMessage
      })

    const parseStringArray = (raw: unknown): Array<string> =>
      Array.isArray(raw)
        ? raw.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        : []

    const fetchPipesGitHubToken = async (opts: {
      readonly userId: string
      readonly organizationId?: string | undefined
    }): Promise<
      | {
          readonly active: true
          readonly accessToken: string
          readonly scopes: Array<string>
          readonly missingScopes: Array<string>
        }
      | {
          readonly active: false
          readonly error: string | null
        }
    > => {
      const body = await postWorkosJson(
        "/data-integrations/github/token",
        {
          user_id: opts.userId,
          ...(opts.organizationId ? { organization_id: opts.organizationId } : {})
        },
        "Failed to vend GitHub access token from WorkOS Pipes."
      )
      if (body["active"] !== true) {
        return {
          active: false,
          error: typeof body["error"] === "string" ? body["error"] : null
        }
      }
      const tokenObj =
        typeof body["access_token"] === "object" &&
        body["access_token"] !== null &&
        !Array.isArray(body["access_token"])
          ? (body["access_token"] as Record<string, unknown>)
          : {}
      const accessToken =
        typeof tokenObj["access_token"] === "string" ? tokenObj["access_token"].trim() : ""
      if (accessToken.length === 0) {
        return { active: false, error: "invalid_token_response" }
      }
      return {
        active: true,
        accessToken,
        scopes: parseStringArray(tokenObj["scopes"]),
        missingScopes: parseStringArray(tokenObj["missing_scopes"])
      }
    }

    const toUserProfile = (body: Record<string, unknown>): WorkOSUserProfile => {
      const user = (body["user"] ?? {}) as Record<string, unknown>
      const id = typeof user["id"] === "string" ? user["id"] : ""
      const email = typeof user["email"] === "string" ? user["email"] : ""
      if (!id || !email) {
        throw new WorkOSError("WorkOS returned an incomplete user profile.", 502, "workos_invalid_response")
      }
      return {
        id,
        email,
        firstName: typeof user["first_name"] === "string" ? user["first_name"] : null,
        lastName: typeof user["last_name"] === "string" ? user["last_name"] : null,
        profilePictureUrl: typeof user["profile_picture_url"] === "string" ? user["profile_picture_url"] : null,
        organizationId: typeof body["organization_id"] === "string" ? body["organization_id"] : null
      }
    }

    const disabled = WorkOSService.makeDisabled()
    return WorkOSService.of({
      ...disabled,
      enabled: true,
      clientId,
      getAuthKitUrl: ({ redirectUri, state, provider, screenHint, loginHint }) =>
        Effect.try({
          try: () => {
            const url = new URL(`${origin}/user_management/authorize`)
            url.searchParams.set("client_id", clientId)
            url.searchParams.set("provider", provider ?? "authkit")
            url.searchParams.set("redirect_uri", redirectUri)
            url.searchParams.set("response_type", "code")
            url.searchParams.set("state", state)
            if (screenHint) url.searchParams.set("screen_hint", screenHint)
            if (loginHint) url.searchParams.set("login_hint", loginHint)
            return url.toString()
          },
          catch: (err) =>
            err instanceof WorkOSError
              ? err
              : new WorkOSError("Failed to build WorkOS authorization URL.", 502, "workos_error")
        }),
      authenticateWithCode: ({ code, codeVerifier, ipAddress, userAgent }) =>
        Effect.tryPromise({
          try: async () => {
            const body = await postWorkosJson(
              "/user_management/authenticate",
              {
                grant_type: "authorization_code",
                client_id: clientId,
                client_secret: apiKey,
                code,
                ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
                ...(ipAddress ? { ip_address: ipAddress } : {}),
                ...(userAgent ? { user_agent: userAgent } : {})
              },
              "WorkOS AuthKit code exchange failed."
            )
            return toUserProfile(body)
          },
          catch: (err) =>
            err instanceof WorkOSError
              ? err
              : new WorkOSError("WorkOS AuthKit code exchange failed.", 502, "workos_error")
        }),
      startMagicAuth: ({ email }) =>
        Effect.tryPromise({
          try: async () => {
            const body = await postWorkosJson(
              "/user_management/magic_auth",
              { email },
              "The email didn't send. Try again."
            )
            const id = typeof body["id"] === "string" ? body["id"] : ""
            const outEmail = typeof body["email"] === "string" ? body["email"] : email
            return { id, email: outEmail }
          },
          catch: (err) =>
            err instanceof WorkOSError
              ? err
              : new WorkOSError("The email didn't send. Try again.", 502, "workos_error")
        }),
      verifyMagicAuth: ({ email, code, ipAddress, userAgent }) =>
        Effect.tryPromise({
          try: async () => {
            const body = await postWorkosJson(
              "/user_management/authenticate",
              {
                grant_type: "urn:workos:oauth:grant-type:magic-auth:code",
                client_id: clientId,
                client_secret: apiKey,
                email,
                code,
                ...(ipAddress ? { ip_address: ipAddress } : {}),
                ...(userAgent ? { user_agent: userAgent } : {})
              },
              "That code didn't work. Check it and try again."
            )
            return toUserProfile(body)
          },
          catch: (err) =>
            err instanceof WorkOSError
              ? err
              : new WorkOSError("That code didn't work. Check it and try again.", 502, "workos_error")
        }),
      getGitHubAuthorizeUrl: ({
        userId,
        organizationId,
        returnTo,
        codeChallenge,
        codeChallengeMethod
      }) =>
        Effect.tryPromise({
          try: async () => {
            const body = await postWorkosJson(
              "/data-integrations/github/authorize",
              {
                user_id: userId,
                ...(organizationId ? { organization_id: organizationId } : {}),
                return_to: returnTo,
                ...(codeChallenge
                  ? {
                      code_challenge: codeChallenge,
                      code_challenge_method: codeChallengeMethod ?? "S256"
                    }
                  : {})
              },
              "Failed to generate WorkOS Pipes GitHub authorize URL."
            )
            const url = typeof body["url"] === "string" ? body["url"].trim() : ""
            if (url.length === 0) {
              throw new WorkOSError(
                "WorkOS Pipes returned an empty authorize URL.",
                502,
                "workos_invalid_response"
              )
            }
            return url
          },
          catch: (err) =>
            err instanceof WorkOSError
              ? err
              : new WorkOSError(
                  "Failed to generate WorkOS Pipes GitHub authorize URL.",
                  502,
                  "workos_error"
                )
        }),
      finishGitHubConnection: ({ connectCode, codeVerifier, state, userId }) =>
        Effect.tryPromise({
          try: async () => {
            await postWorkosJson(
              "/data-integrations/finish",
              {
                connect_code: connectCode,
                code_verifier: codeVerifier,
                ...(state ? { state } : {})
              },
              "Failed to finalize WorkOS Pipes GitHub connection."
            )
            if (userId) ghProfileCache.delete(userId)
            else ghProfileCache.clear()
          },
          catch: (err) =>
            err instanceof WorkOSError
              ? err
              : new WorkOSError(
                  "Failed to finalize WorkOS Pipes GitHub connection.",
                  502,
                  "workos_error"
                )
        }),
      getGitHubStatus: ({ userId, organizationId }) =>
        Effect.tryPromise({
          try: async (): Promise<GitHubPipeStatus> => {
            const res = await fetchPipesGitHubToken({ userId, organizationId })
            if (!res.active) {
              return {
                connected: false,
                needsReauth: res.error === "needs_reauthorization",
                scopes: [],
                missingScopes: [],
                login: null,
                accountIdentifier: null
              }
            }
            const profile = await resolveGhProfile(userId, res.accessToken)
            return {
              connected: true,
              needsReauth: false,
              scopes: res.scopes,
              missingScopes: res.missingScopes,
              login: profile.login || null,
              accountIdentifier: profile.login || null
            }
          },
          catch: (err) =>
            err instanceof WorkOSError
              ? err
              : new WorkOSError("Failed to check WorkOS Pipes GitHub status.", 502, "workos_error")
        }).pipe(
          Effect.catch(() =>
            Effect.succeed<GitHubPipeStatus>({
              connected: false,
              needsReauth: false,
              scopes: [],
              missingScopes: [],
              login: null,
              accountIdentifier: null
            })
          )
        ),
      getGitHubCredentials: ({ userId, organizationId, fallbackName, fallbackEmail }) =>
        Effect.tryPromise({
          try: async (): Promise<GitHubSandboxCredentials | null> => {
            const res = await fetchPipesGitHubToken({ userId, organizationId })
            if (!res.active) return null
            const profile = await resolveGhProfile(
              userId,
              res.accessToken,
              fallbackName,
              fallbackEmail
            )
            return {
              token: Redacted.make(res.accessToken),
              ...(profile.id.length > 0 ? { id: profile.id } : {}),
              createdAtMs: profile.createdAtMs,
              login: profile.login || "x-access-token",
              name: profile.name,
              email: profile.email,
              scopes: res.scopes,
              missingScopes: res.missingScopes
            }
          },
          catch: (err) =>
            err instanceof WorkOSError
              ? err
              : new WorkOSError(
                  "Failed to vend GitHub access token from WorkOS Pipes.",
                  502,
                  "workos_error"
                )
        }),
      disconnectGitHub: ({ userId, organizationId }) =>
        Effect.tryPromise({
          try: async () => {
            await requestWorkosJson({
              method: "DELETE",
              endpoint: `/user_management/users/${encodeURIComponent(userId)}/connected_accounts/github`,
              query: organizationId ? { organization_id: organizationId } : undefined,
              fallbackMessage: "Failed to disconnect GitHub in WorkOS Pipes.",
              allowNotFound: true
            })
            ghProfileCache.delete(userId)
          },
          catch: (err) =>
            err instanceof WorkOSError
              ? err
              : new WorkOSError("Failed to disconnect GitHub in WorkOS Pipes.", 502, "workos_error")
        }),
      saveGitHubConnection: ({ userId, organizationId, accessToken, scopes, login, name }) =>
        Effect.tryPromise({
          try: async () => {
            const endpoint = `/user_management/users/${encodeURIComponent(userId)}/connected_accounts/github`
            const query = organizationId ? { organization_id: organizationId } : undefined
            const payload = {
              access_token: accessToken,
              scopes: [...scopes],
              state: "connected",
              ...(login ? { account_identifier: login } : {}),
              ...(name ? { account_display_name: name } : {})
            }
            try {
              await requestWorkosJson({
                method: "POST",
                endpoint,
                query,
                payload,
                fallbackMessage: "Failed to sync GitHub connection to WorkOS Pipes."
              })
            } catch (err) {
              if (err instanceof WorkOSError && err.status === 409) {
                await requestWorkosJson({
                  method: "PUT",
                  endpoint,
                  query,
                  payload,
                  fallbackMessage: "Failed to update GitHub connection in WorkOS Pipes."
                })
              } else {
                throw err
              }
            }
            ghProfileCache.delete(userId)
          },
          catch: (err) =>
            err instanceof WorkOSError
              ? err
              : new WorkOSError(
                  "Failed to sync GitHub connection to WorkOS Pipes.",
                  502,
                  "workos_error"
                )
        }),
      findUserByEmail: (email) =>
        Effect.tryPromise({
          try: async () => {
            const url = new URL(`${origin}/user_management/users`)
            url.searchParams.set("email", email)
            url.searchParams.set("limit", "1")
            const res = await fetchFn(url.toString(), {
              headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" }
            })
            if (!res.ok) return null
            const body = (await res.json()) as { readonly data?: ReadonlyArray<Record<string, unknown>> }
            const first = Array.isArray(body.data) ? body.data[0] : undefined
            if (!first || typeof first["id"] !== "string" || typeof first["email"] !== "string") {
              return null
            }
            return {
              id: first["id"],
              email: first["email"],
              firstName: typeof first["first_name"] === "string" ? first["first_name"] : null,
              lastName: typeof first["last_name"] === "string" ? first["last_name"] : null,
              profilePictureUrl:
                typeof first["profile_picture_url"] === "string" ? first["profile_picture_url"] : null,
              organizationId: null
            }
          },
          catch: () => new WorkOSError("Failed to look up WorkOS user.", 502, "workos_error")
        })
    })
  }

  static readonly layerFromEnv = Layer.sync(WorkOSService, () => WorkOSService.makeFromEnv())
}
