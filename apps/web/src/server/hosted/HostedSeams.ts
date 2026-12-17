import { Context, Effect, Layer, Option } from "effect"
import {
  loadHostedSeamsEnvConfig,
  loadHostedSeamsEnvConfigEffect
} from "../ServerEnvConfig.ts"
import type { PublicPageEntry } from "../AgentReadyData.ts"
import { WorkOSService, type WorkOSServiceApi } from "../WorkOSContract.ts"

/**
 * Pluggable Effect service seams separating open-source self-hostable OpenAgents
 * control-plane logic from hosted SaaS deployment layers (`openagents.com`).
 *
 * Every seam ships with a clean, dependency-free open default (`layerOpenSelfHost`
 * / `layerSelfHost`) requiring zero WorkOS or GCP configuration. Hosted deployments
 * override any subset of these layers at the server composition root.
 */

// ---- 1. AuthProviderService ----

export type AuthProviderKind = "self_host" | "hosted_workos" | "oidc"

export interface AuthProviderServiceApi {
  readonly kind: AuthProviderKind
  readonly supportsWorkOS: boolean
  readonly supportsNip98: boolean
  readonly supportsDevLocal: boolean
  readonly oidcIssuerUrl: string | null
  readonly workos: WorkOSServiceApi
}

export class AuthProviderService extends Context.Service<
  AuthProviderService,
  AuthProviderServiceApi
>()("openagents/AuthProviderService") {
  static readonly makeOpenSelfHost = (opts?: {
    readonly oidcIssuerUrl?: string | undefined
    readonly supportsDevLocal?: boolean | undefined
  }): AuthProviderServiceApi => {
    const cfg = loadHostedSeamsEnvConfig()
    const issuer = (opts?.oidcIssuerUrl ?? Option.getOrElse(cfg.oidcIssuerUrl, () => "")).trim()
    return AuthProviderService.of({
      kind: issuer.length > 0 ? "oidc" : "self_host",
      supportsWorkOS: false,
      supportsNip98: true,
      supportsDevLocal:
        opts?.supportsDevLocal ?? Option.getOrElse(cfg.authMode, () => "") !== "required",
      oidcIssuerUrl: issuer.length > 0 ? issuer : null,
      workos: WorkOSService.makeDisabled()
    })
  }

  static readonly layerOpenSelfHost = Layer.sync(AuthProviderService, () =>
    AuthProviderService.makeOpenSelfHost()
  )

  static readonly layerFromWorkOS = Layer.effect(
    AuthProviderService,
    Effect.gen(function*() {
      const workosOpt = yield* Effect.serviceOption(WorkOSService)
      const workos =
        workosOpt._tag === "Some" ? workosOpt.value : WorkOSService.makeDisabled()
      const cfg = yield* loadHostedSeamsEnvConfigEffect()
      const issuer = Option.getOrElse(cfg.oidcIssuerUrl, () => "")
      return AuthProviderService.of({
        kind: workos.enabled ? "hosted_workos" : issuer.length > 0 ? "oidc" : "self_host",
        supportsWorkOS: workos.enabled,
        supportsNip98: true,
        supportsDevLocal: Option.getOrElse(cfg.authMode, () => "") !== "required",
        oidcIssuerUrl: issuer.length > 0 ? issuer : null,
        workos
      })
    })
  )
}

// ---- 2. SandboxProvisionerService ----

export type SandboxProvisionerKind = "local" | "docker" | "http_bridge" | "gcp_cloud_run"

export interface SandboxProvisionerServiceApi {
  readonly kind: SandboxProvisionerKind
  readonly bridgeUrl: string | null
  readonly defaultRepos: ReadonlyArray<string>
  readonly canaryEnabled: boolean
  readonly requiresBridgeToken: boolean
}

export class SandboxProvisionerService extends Context.Service<
  SandboxProvisionerService,
  SandboxProvisionerServiceApi
>()("openagents/SandboxProvisionerService") {
  static readonly makeOpenSelfHost = (
    env?: Record<string, string | undefined>
  ): SandboxProvisionerServiceApi => {
    const cfg = loadHostedSeamsEnvConfig(env)
    const bridgeUrl = Option.getOrElse(cfg.sandboxBridgeUrl, () => "")
    const dockerMode = Option.getOrElse(cfg.sandboxMode, () => "") === "docker"
    const kind: SandboxProvisionerKind =
      bridgeUrl.length > 0 ? "http_bridge" : dockerMode ? "docker" : "local"
    return SandboxProvisionerService.of({
      kind,
      bridgeUrl: bridgeUrl.length > 0 ? bridgeUrl : null,
      defaultRepos: cfg.defaultRepos,
      canaryEnabled: false,
      requiresBridgeToken: bridgeUrl.length > 0
    })
  }

  static readonly layerOpenSelfHost = Layer.sync(SandboxProvisionerService, () =>
    SandboxProvisionerService.makeOpenSelfHost()
  )

  static readonly layerHostedCloudRun = (opts: {
    readonly bridgeUrl: string | null
    readonly defaultRepos?: ReadonlyArray<string> | undefined
    readonly canaryEnabled?: boolean | undefined
  }) =>
    Layer.succeed(
      SandboxProvisionerService,
      SandboxProvisionerService.of({
        kind: opts.bridgeUrl ? "gcp_cloud_run" : "local",
        bridgeUrl: opts.bridgeUrl,
        defaultRepos: opts.defaultRepos ?? [],
        canaryEnabled: opts.canaryEnabled ?? true,
        requiresBridgeToken: Boolean(opts.bridgeUrl)
      })
    )
}

// ---- 3. HostedQuotaAndAbusePolicy ----

export interface TurnAdmissionCheck {
  readonly accountId: string
  readonly activeSessions: number
  readonly requestsInLastMinute?: number | undefined
}

export interface TurnAdmissionDecision {
  readonly allowed: boolean
  readonly reason?: string | undefined
  readonly retryAfterSeconds?: number | undefined
}

export interface HostedQuotaAndAbusePolicyApi {
  readonly tier: "self_host" | "hosted"
  readonly maxConcurrentSessionsPerAccount: number
  readonly maxRequestsPerMinute: number
  readonly maxSandboxTurnTimeoutMs: number
  readonly checkTurnAdmission: (
    input: TurnAdmissionCheck
  ) => Effect.Effect<TurnAdmissionDecision>
}

export class HostedQuotaAndAbusePolicy extends Context.Service<
  HostedQuotaAndAbusePolicy,
  HostedQuotaAndAbusePolicyApi
>()("openagents/HostedQuotaAndAbusePolicy") {
  static readonly makeSelfHost = (
    env?: Record<string, string | undefined>
  ): HostedQuotaAndAbusePolicyApi => {
    const cfg = loadHostedSeamsEnvConfig(env)
    const maxConcurrentSessionsPerAccount = cfg.maxConcurrentSessionsPerAccount
    const maxRequestsPerMinute = cfg.maxRequestsPerMinute
    const maxSandboxTurnTimeoutMs = cfg.maxSandboxTurnTimeoutMs
    return HostedQuotaAndAbusePolicy.of({
      tier: "self_host",
      maxConcurrentSessionsPerAccount,
      maxRequestsPerMinute,
      maxSandboxTurnTimeoutMs,
      checkTurnAdmission: (input) => {
        if (input.activeSessions >= maxConcurrentSessionsPerAccount) {
          return Effect.succeed({
            allowed: false,
            reason: `Concurrent session limit reached (${maxConcurrentSessionsPerAccount}).`,
            retryAfterSeconds: 5
          })
        }
        if (
          input.requestsInLastMinute !== undefined &&
          input.requestsInLastMinute >= maxRequestsPerMinute
        ) {
          return Effect.succeed({
            allowed: false,
            reason: `Request rate limit reached (${maxRequestsPerMinute}/min).`,
            retryAfterSeconds: 10
          })
        }
        return Effect.succeed({ allowed: true })
      }
    })
  }

  static readonly layerSelfHost = Layer.sync(HostedQuotaAndAbusePolicy, () =>
    HostedQuotaAndAbusePolicy.makeSelfHost()
  )
}

// ---- 4. HostedCatalogOverlay ----

export interface HostedCatalogOverlayApi {
  readonly mode: "self_host" | "hosted"
  readonly brandName: string
  readonly canonicalOrigin: string
  readonly docsOrigin: string
  readonly hostedMarketingEnabled: boolean
  readonly extraPublicPages: ReadonlyArray<PublicPageEntry>
}

export class HostedCatalogOverlay extends Context.Service<
  HostedCatalogOverlay,
  HostedCatalogOverlayApi
>()("openagents/HostedCatalogOverlay") {
  static readonly makeSelfHost = (
    env?: Record<string, string | undefined>
  ): HostedCatalogOverlayApi => {
    const cfg = loadHostedSeamsEnvConfig(env)
    const origin = cfg.publicOrigin
    const docsOrigin = Option.getOrElse(cfg.docsOrigin, () => `${origin}/docs`)
    const brandName = cfg.brandName
    return HostedCatalogOverlay.of({
      mode: "self_host",
      brandName,
      canonicalOrigin: origin,
      docsOrigin,
      hostedMarketingEnabled: false,
      extraPublicPages: []
    })
  }

  static readonly layerSelfHost = Layer.sync(HostedCatalogOverlay, () =>
    HostedCatalogOverlay.makeSelfHost()
  )

  static readonly layerHosted = (opts?: {
    readonly canonicalOrigin?: string | undefined
    readonly docsOrigin?: string | undefined
    readonly brandName?: string | undefined
    readonly extraPublicPages?: ReadonlyArray<PublicPageEntry> | undefined
  }) =>
    Layer.succeed(
      HostedCatalogOverlay,
      HostedCatalogOverlay.of({
        mode: "hosted",
        brandName: opts?.brandName ?? "OpenAgents",
        canonicalOrigin: opts?.canonicalOrigin ?? "https://openagents.com",
        docsOrigin: opts?.docsOrigin ?? "https://openagents.com/docs",
        hostedMarketingEnabled: true,
        extraPublicPages: opts?.extraPublicPages ?? []
      })
    )
}

export const SelfHostControlPlaneSeamsLive = Layer.mergeAll(
  WorkOSService.layerDisabled,
  AuthProviderService.layerOpenSelfHost,
  SandboxProvisionerService.layerOpenSelfHost,
  HostedQuotaAndAbusePolicy.layerSelfHost,
  HostedCatalogOverlay.layerSelfHost
)
