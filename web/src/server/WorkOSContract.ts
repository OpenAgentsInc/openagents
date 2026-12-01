import { Context, Effect, Layer, type Redacted } from "effect"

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

export class WorkOSError {
  readonly _tag = "WorkOSError"
  readonly status: number
  readonly code: string
  readonly message: string
  constructor(message: string, status = 502, code = "workos_error") {
    this.message = message
    this.status = status
    this.code = code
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
}
