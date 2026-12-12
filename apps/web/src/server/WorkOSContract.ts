import { Data, Context, Effect, Layer, type Redacted } from "effect"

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
   * Zero-dependency HTTP WorkOS AuthKit & Magic Auth client enabled when
   * `WORKOS_API_KEY` and `WORKOS_CLIENT_ID` (or `OA_WORKOS_*`) are configured.
   * Falls back cleanly to `makeDisabled()` when unset or `OA_WORKOS_ENABLED=0`.
   */
  static readonly makeFromEnv = (
    env: Readonly<Record<string, string | undefined>> = process.env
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

    const postWorkosJson = async (
      endpoint: string,
      payload: Record<string, unknown>,
      fallbackMessage: string
    ): Promise<Record<string, unknown>> => {
      const res = await fetch(`${origin}${endpoint}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify(payload)
      })
      const text = await res.text()
      let body: Record<string, unknown> = {}
      try {
        const parsed = JSON.parse(text)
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
            : typeof body["error_description"] === "string" && body["error_description"].trim().length > 0
              ? body["error_description"].trim()
              : fallbackMessage
        const errCode =
          typeof body["code"] === "string" && body["code"].trim().length > 0
            ? body["code"].trim()
            : typeof body["error"] === "string" && body["error"].trim().length > 0
              ? body["error"].trim()
              : "workos_error"
        throw new WorkOSError(errMsg, res.status >= 400 && res.status < 600 ? res.status : 502, errCode)
      }
      return body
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
      findUserByEmail: (email) =>
        Effect.tryPromise({
          try: async () => {
            const url = new URL(`${origin}/user_management/users`)
            url.searchParams.set("email", email)
            url.searchParams.set("limit", "1")
            const res = await fetch(url.toString(), {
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
