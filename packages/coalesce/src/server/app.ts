/**
 * `CoalesceApp.define(...)` — Layer-2 Application Composition Atop `@openagentsinc/effuse/server`.
 *
 * Wraps `EffuseApp.define(...)` via `bootValidators` + `extraServicesLayer` and enforces
 * Coalesce's 3 unique pillars:
 *   1. `@openagentsinc/ui` + Tier 1/2/3 GPU (`psionic` / `darklit` / `arcade` themes, GPU surface bounds, `150 ms` background drain)
 *   2. `#authority` Coax C11 + `Effect-in-Coax` + Single-Source `.coax` Shaders (root-only `Grant { via }` validated against `COALESCE_CONTROL_RPC_METHODS`, `OA3E` v3 PQ E2EE, `PMU1` 2-strike OTA)
 *   3. 3-Tier `PsionicService` ML + Thin Native OS Shells (`https://openagents.com/api/v1` governance, rejecting direct upstream vendor endpoints/keys, and providing `PsionicService` + `makePsionicEffuseAiLayer` into `serviceLayer`!).
 */
import type * as http from "node:http"
import type { EffuseAiProvider } from "@openagentsinc/effuse/ai"
import {
  type AuthStateStore,
  type BootValidationIssue,
  BootValidationIssueSchema,
  type Broadcast,
  type BroadcastHub,
  type Cache,
  type DefinedEffuseApp,
  EffuseApp,
  type EffuseAppChannelSurface,
  type EffuseAppConfig,
  type EffuseAppDbOptions,
  type EffuseAppLoggerOptions,
  type EffuseAppRealtimeOptions,
  type EffuseAppThemesOptions,
  type EffuseBootIssue,
  type EffuseBootValidationError,
  type EffuseRouter,
  type EventSummary,
  type Events,
  isAdmittedColorTheme,
  type ListenOptions,
  type LiveQueryInvalidator,
  type LiveQueryInvalidatorApi,
  type Mail,
  type MiddlewareConfig,
  type Notifications,
  type RateLimit,
  type RouteSummary,
  type ShutdownReceipt,
  type Storage,
  type Telemetry,
  type WorkflowSummary
} from "@openagentsinc/effuse/server"
import { Effect, Layer, Schema } from "effect"
import {
  type CoalesceCapabilityGrant,
  isAdmittedCoalesceRpcMethod,
  OTA_HEALTH_WINDOW_MS,
  OTA_MAX_QUARANTINE_STRIKES,
  verifyCapabilityGrantChain
} from "../CoalesceHostPort.js"
import * as PsionicMod from "../PsionicService.js"
import {
  type MakePsionicEffuseAiLayerOptions,
  makePsionicEffuseAiLayer
} from "../ai/psionicProvider.js"
import { COALESCE_PAGE_PROTOCOL } from "./page.js"

const FORBIDDEN_RETIRED_FONT_TOKEN = ["proto", "molecule"].join("")
const FORBIDDEN_DIRECT_GOOGLE_ENV_KEY = ["GEMINI", "API", "KEY"].join("_")

export class CoalesceBootValidationError extends Schema.TaggedError<CoalesceBootValidationError>()(
  "CoalesceBootValidationError",
  {
    message: Schema.String,
    issues: Schema.Array(BootValidationIssueSchema),
    errors: Schema.Array(BootValidationIssueSchema)
  }
) {}

export interface CoalesceAppConfig extends EffuseAppConfig {
  readonly rpcMethods?: ReadonlyArray<string> | undefined
}

export type CoalesceGpuTierMode = "webgpu" | "native-underlay" | "pure-gpu"

export interface CoalesceGpuSurfaceConfig {
  readonly defaultMode?: CoalesceGpuTierMode | undefined
  readonly maxBgDrainMs?: number | undefined
  readonly surfaces?: ReadonlyArray<{
    readonly surfaceId: string
    readonly mode: CoalesceGpuTierMode
    readonly theme?: string | undefined
  }> | undefined
}

export interface CoalesceAuthorityConfig {
  readonly oa3eVersion?: number | undefined
  readonly otaHealthWindowMs?: number | undefined
  readonly otaMaxQuarantineStrikes?: number | undefined
}

export interface SurfaceDefinition {
  readonly component: string
  readonly theme?: string | undefined
  readonly requiredCapabilities?: ReadonlyArray<{
    readonly via: ReadonlyArray<string>
    readonly capability: string
  }> | undefined
}

export interface CoalesceAppPsionicOptions extends MakePsionicEffuseAiLayerOptions {
  readonly cloudApiBaseUrl?: string | undefined
}

export interface CoalesceAppOptions<TChannels = EffuseAppChannelSurface> {
  readonly name?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly config?: CoalesceAppConfig | undefined
  readonly routes?: ((router: EffuseRouter) => void) | undefined
  readonly channels?: ((channels: TChannels) => void) | undefined
  readonly realtime?: EffuseAppRealtimeOptions | undefined
  readonly middleware?: MiddlewareConfig | undefined
  readonly db?: EffuseAppDbOptions | undefined
  readonly requirePersistentDbInProduction?: boolean | undefined
  readonly migrations?: ReadonlyArray<{
    readonly id?: string | undefined
    readonly name?: string | undefined
  }> | undefined
  readonly jobs?: ReadonlyArray<{ readonly name: string }> | undefined
  readonly workflows?: ReadonlyArray<{ readonly name: string }> | undefined
  readonly surfaces?: ReadonlyArray<SurfaceDefinition> | undefined
  readonly gpu?: CoalesceGpuSurfaceConfig | undefined
  readonly authority?: CoalesceAuthorityConfig | undefined
  readonly grants?: ReadonlyArray<CoalesceCapabilityGrant> | undefined
  readonly psionic?: CoalesceAppPsionicOptions | undefined
  readonly themes?: EffuseAppThemesOptions | undefined
  readonly logger?: EffuseAppLoggerOptions | undefined
  readonly authStore?: AuthStateStore | undefined
  readonly layer?: Layer.Layer<any, any, never> | undefined
  readonly extraServicesLayer?: Layer.Layer<any, any, never> | undefined
  readonly bootValidators?: ReadonlyArray<() => ReadonlyArray<EffuseBootIssue>> | undefined
  readonly shutdownTimeoutMs?: number | undefined
}

export interface RunningCoalesceServer {
  readonly url: string
  readonly wsUrl: string | undefined
  readonly host: string
  readonly port: number
  readonly server: http.Server
  readonly activeWebSocketCount: () => number
  readonly close: () => Effect.Effect<ShutdownReceipt>
  readonly closePromise: () => Promise<ShutdownReceipt>
}

export interface DefinedCoalesceApp {
  readonly name: string
  readonly options: CoalesceAppOptions<unknown>
  readonly effuseApp: DefinedEffuseApp
  readonly authStore: AuthStateStore
  readonly broadcastHub: BroadcastHub
  readonly liveQueryInvalidator: LiveQueryInvalidatorApi
  readonly serviceLayer: Layer.Layer<
    | Telemetry
    | Events
    | Cache
    | Mail
    | Notifications
    | Storage
    | RateLimit
    | Broadcast
    | LiveQueryInvalidator
    | PsionicMod.PsionicService
    | EffuseAiProvider
  >
  readonly validateBoot: () => ReadonlyArray<BootValidationIssue>
  readonly boot: () => Effect.Effect<DefinedCoalesceApp, CoalesceBootValidationError>
  readonly withLayer: <R>(extraLayer: Layer.Layer<R>) => DefinedCoalesceApp
  readonly toWebHandler: () => (
    request: Request,
    options?: { readonly peerIp?: string | undefined }
  ) => Promise<globalThis.Response>
  readonly handle: (
    request: Request,
    options?: { readonly peerIp?: string | undefined }
  ) => Promise<globalThis.Response>
  readonly handleEffect: (
    request: Request,
    options?: { readonly peerIp?: string | undefined }
  ) => Effect.Effect<globalThis.Response, CoalesceBootValidationError>
  readonly flushBackgroundTasks: () => Promise<number>
  readonly listen: (
    options?: ListenOptions | undefined
  ) => Effect.Effect<RunningCoalesceServer, CoalesceBootValidationError>
  readonly listRoutes: () => ReadonlyArray<RouteSummary>
  readonly listWorkflows: () => ReadonlyArray<WorkflowSummary>
  readonly listEvents: () => ReadonlyArray<EventSummary>
}

function containsRetiredFontToken(raw: unknown): boolean {
  if (typeof raw === "string") {
    return raw.toLowerCase().includes(FORBIDDEN_RETIRED_FONT_TOKEN)
  }
  if (Array.isArray(raw)) {
    return raw.some(containsRetiredFontToken)
  }
  if (typeof raw === "object" && raw !== null) {
    return Object.values(raw).some(containsRetiredFontToken)
  }
  return false
}

function isAdmittedGpuTierMode(mode: string): mode is CoalesceGpuTierMode {
  return mode === "webgpu" || mode === "native-underlay" || mode === "pure-gpu"
}

function mapEffuseBootError(err: EffuseBootValidationError): CoalesceBootValidationError {
  return new CoalesceBootValidationError({
    message: err.message.replace(/^EffuseApp /, "CoalesceApp "),
    issues: err.issues,
    errors: err.errors
  })
}

function wrapEffuseAppAsCoalesce<TChannels = EffuseAppChannelSurface>(
  effuseApp: DefinedEffuseApp,
  options: CoalesceAppOptions<TChannels>,
  coalesceExtraLayer: Layer.Layer<PsionicMod.PsionicService | EffuseAiProvider>
): DefinedCoalesceApp {
  const combinedServiceLayer = Layer.mergeAll(effuseApp.serviceLayer, coalesceExtraLayer)

  const instance: DefinedCoalesceApp = {
    name: effuseApp.name,
    options: options as CoalesceAppOptions<unknown>,
    effuseApp,
    authStore: effuseApp.authStore,
    broadcastHub: effuseApp.broadcastHub,
    liveQueryInvalidator: effuseApp.liveQueryInvalidator,
    serviceLayer: combinedServiceLayer,
    validateBoot: () => effuseApp.validateBoot(),
    boot: () =>
      effuseApp.boot().pipe(
        Effect.map(() => instance),
        Effect.mapError(mapEffuseBootError)
      ),
    withLayer: <R>(extraLayer: Layer.Layer<R>) =>
      wrapEffuseAppAsCoalesce(effuseApp.withLayer(extraLayer), options, coalesceExtraLayer),
    toWebHandler: () => (request, reqOpts) => instance.handle(request, reqOpts),
    handle: (request, reqOpts) => Effect.runPromise(instance.handleEffect(request, reqOpts)),
    handleEffect: (request, reqOpts) =>
      effuseApp
        .handleEffect(request, reqOpts)
        .pipe(Effect.mapError(mapEffuseBootError)),
    flushBackgroundTasks: () => effuseApp.flushBackgroundTasks(),
    listen: (listenOpts) =>
      effuseApp
        .listen(listenOpts)
        .pipe(Effect.mapError(mapEffuseBootError)),
    listRoutes: () => effuseApp.listRoutes(),
    listWorkflows: () => effuseApp.listWorkflows(),
    listEvents: () => effuseApp.listEvents()
  }

  return instance
}

function buildCoalesceBootValidator<TChannels = EffuseAppChannelSurface>(
  options: CoalesceAppOptions<TChannels>,
  configuredCloudUrl: string,
  allowLoopbackCloud: boolean
): () => ReadonlyArray<EffuseBootIssue> {
  return () => {
    const env = options.env ?? {}
    const issues: Array<EffuseBootIssue> = []

    // Pillar 1: `@openagentsinc/ui` Themes + Tier 1/2/3 GPU Surfaces
    const rawTheme = options.themes?.defaultTheme ?? env["COALESCE_THEME"] ?? "psionic"
    if (
      containsRetiredFontToken(rawTheme) ||
      containsRetiredFontToken(options.themes?.allowed) ||
      containsRetiredFontToken(options.config?.fontFamily) ||
      containsRetiredFontToken(options.config?.fonts) ||
      (options.surfaces ?? []).some((s) => containsRetiredFontToken(s.theme)) ||
      (options.gpu?.surfaces ?? []).some((s) => containsRetiredFontToken(s.theme))
    ) {
      issues.push({
        path: "themes",
        code: "forbidden_font_theme",
        message:
          'Retired display font/theme is forbidden; use "psionic", "darklit", or "arcade" with "Psionic Sans" and "Psionic Mono".'
      })
    }

    for (let i = 0; i < (options.surfaces ?? []).length; i++) {
      const surface = options.surfaces?.[i]
      if (surface?.theme !== undefined && !isAdmittedColorTheme(surface.theme)) {
        issues.push({
          path: `surfaces[${i}].theme`,
          code: "invalid_theme",
          message: `Surface "${surface.component}" uses unsupported theme "${surface.theme}". Allowed: psionic, darklit, arcade.`
        })
      }
    }

    if (options.gpu) {
      if (
        options.gpu.defaultMode !== undefined &&
        !isAdmittedGpuTierMode(options.gpu.defaultMode)
      ) {
        issues.push({
          path: "gpu.defaultMode",
          code: "invalid_gpu_mode",
          message: `Unsupported gpu.defaultMode "${String(options.gpu.defaultMode)}". Expected "webgpu", "native-underlay", or "pure-gpu".`
        })
      }
      if (
        options.gpu.maxBgDrainMs !== undefined &&
        (!Number.isFinite(options.gpu.maxBgDrainMs) ||
          options.gpu.maxBgDrainMs <= 0 ||
          options.gpu.maxBgDrainMs > PsionicMod.MHP_MAX_BG_DRAIN_MS)
      ) {
        issues.push({
          path: "gpu.maxBgDrainMs",
          code: "invalid_gpu_bg_drain",
          message: `gpu.maxBgDrainMs must be in 1..${PsionicMod.MHP_MAX_BG_DRAIN_MS}ms to guarantee 0xdead10cc immunity.`
        })
      }
      for (let i = 0; i < (options.gpu.surfaces ?? []).length; i++) {
        const gs = options.gpu.surfaces?.[i]
        if (!gs) continue
        if (gs.surfaceId.trim().length === 0) {
          issues.push({
            path: `gpu.surfaces[${i}].surfaceId`,
            code: "invalid_gpu_surface",
            message: "GPU surfaceId must be non-empty."
          })
        }
        if (!isAdmittedGpuTierMode(gs.mode)) {
          issues.push({
            path: `gpu.surfaces[${i}].mode`,
            code: "invalid_gpu_mode",
            message: `Unsupported GPU surface mode "${String(gs.mode)}".`
          })
        }
      }
    }

    // Pillar 2: `#authority` Coax `Grant { via }`, `OA3E` v3 PQ E2EE, and `PMU1` 2-Strike OTA
    const grants = options.grants ?? []
    for (let i = 0; i < grants.length; i++) {
      const grant = grants[i]
      if (!grant) continue
      if (
        grant.via.length === 0 ||
        grant.via.some((seg) => typeof seg !== "string" || seg.trim().length === 0)
      ) {
        issues.push({
          path: `grants[${i}].via`,
          code: "invalid_grant_chain",
          message: `Grant[${i}] must specify a non-empty call-chain via array.`
        })
      }
      if (grant.capabilities.length === 0) {
        issues.push({
          path: `grants[${i}].capabilities`,
          code: "invalid_grant_chain",
          message: `Grant[${i}] must specify at least one capability.`
        })
      }
      for (const cap of grant.capabilities) {
        if (!isAdmittedCoalesceRpcMethod(cap)) {
          issues.push({
            path: `grants[${i}].capabilities`,
            code: "unadmitted_rpc_method",
            message: `Unadmitted host RPC method "${cap}" in Grant[${i}]; must belong to COALESCE_CONTROL_RPC_METHODS.`
          })
        } else if (grant.via.length > 0 && !verifyCapabilityGrantChain(grants, grant.via, cap)) {
          issues.push({
            path: `grants[${i}].via`,
            code: "invalid_grant_chain",
            message: `Grant chain verification failed for capability "${cap}".`
          })
        }
      }
    }

    for (const rpcName of options.config?.rpcMethods ?? []) {
      if (!isAdmittedCoalesceRpcMethod(rpcName)) {
        issues.push({
          path: "config.rpcMethods",
          code: "unadmitted_rpc_method",
          message: `Unadmitted host RPC method "${rpcName}".`
        })
      }
    }

    for (let i = 0; i < (options.surfaces ?? []).length; i++) {
      const surface = options.surfaces?.[i]
      if (!surface?.requiredCapabilities) continue
      for (const reqCap of surface.requiredCapabilities) {
        if (!isAdmittedCoalesceRpcMethod(reqCap.capability)) {
          issues.push({
            path: `surfaces[${i}].requiredCapabilities`,
            code: "unadmitted_rpc_method",
            message: `Surface "${surface.component}" requested unadmitted RPC "${reqCap.capability}".`
          })
        } else if (!verifyCapabilityGrantChain(grants, reqCap.via, reqCap.capability)) {
          issues.push({
            path: `surfaces[${i}].requiredCapabilities`,
            code: "invalid_grant_chain",
            message: `Surface "${surface.component}" requires ungranted capability "${reqCap.capability}" via [${reqCap.via.join(" -> ")}].`
          })
        }
      }
    }

    if (options.authority) {
      if (options.authority.oa3eVersion !== undefined && options.authority.oa3eVersion !== 3) {
        issues.push({
          path: "authority.oa3eVersion",
          code: "invalid_oa3e_version",
          message: `OA3E PQ transport version must be 3 (got ${String(options.authority.oa3eVersion)}).`
        })
      }
      if (
        options.authority.otaHealthWindowMs !== undefined &&
        (!Number.isFinite(options.authority.otaHealthWindowMs) ||
          options.authority.otaHealthWindowMs <= 0 ||
          options.authority.otaHealthWindowMs > OTA_HEALTH_WINDOW_MS)
      ) {
        issues.push({
          path: "authority.otaHealthWindowMs",
          code: "invalid_ota_window",
          message: `PMU1 otaHealthWindowMs must be in 1..${OTA_HEALTH_WINDOW_MS}ms.`
        })
      }
      if (
        options.authority.otaMaxQuarantineStrikes !== undefined &&
        (!Number.isInteger(options.authority.otaMaxQuarantineStrikes) ||
          options.authority.otaMaxQuarantineStrikes < 1 ||
          options.authority.otaMaxQuarantineStrikes > OTA_MAX_QUARANTINE_STRIKES)
      ) {
        issues.push({
          path: "authority.otaMaxQuarantineStrikes",
          code: "invalid_ota_strikes",
          message: `PMU1 otaMaxQuarantineStrikes must be in 1..${OTA_MAX_QUARANTINE_STRIKES}.`
        })
      }
    }

    // Pillar 3: 3-Tier `PsionicService` + `https://openagents.com/api/v1` Cloud Governance
    const forbiddenGoogleKey =
      options.psionic?.directGoogleKey ?? env[FORBIDDEN_DIRECT_GOOGLE_ENV_KEY]
    if (forbiddenGoogleKey !== undefined && forbiddenGoogleKey.trim().length > 0) {
      issues.push({
        path: "psionic.directGoogleKey",
        code: "cloud_url_forbidden",
        message: `Direct upstream Google key is forbidden: route 100% of cloud inference through ${PsionicMod.OPENAGENTS_CLOUD_API_V1_BASE}.`
      })
    }

    if (
      !PsionicMod.validateOpenAgentsCloudBaseUrl(configuredCloudUrl, {
        allowLocalLoopback: allowLoopbackCloud
      })
    ) {
      issues.push({
        path: "psionic.cloudBaseUrl",
        code: "cloud_url_forbidden",
        message: `Forbidden cloudBaseUrl "${configuredCloudUrl}": 100% of cloud inference must route through ${PsionicMod.OPENAGENTS_CLOUD_API_V1_BASE}.`
      })
    }

    return issues
  }
}

export const CoalesceApp = {
  define: <TChannels = EffuseAppChannelSurface>(
    options: CoalesceAppOptions<TChannels> = {}
  ): DefinedCoalesceApp => {
    const env = options.env ?? {}
    const appName = options.name ?? env["APP_NAME"] ?? "coalesce-app"
    const rawAppEnv = (env["APP_ENV"] ?? "development").trim().toLowerCase()
    const isProdOrStaging = rawAppEnv === "production" || rawAppEnv === "staging"

    const configuredCloudUrl =
      options.psionic?.cloudBaseUrl ??
      options.psionic?.cloudApiBaseUrl ??
      env["OPENAGENTS_API_BASE"] ??
      PsionicMod.OPENAGENTS_CLOUD_API_V1_BASE

    const allowLoopbackCloud =
      options.psionic?.allowLocalLoopbackCloud ?? !isProdOrStaging

    const resolvedDefaultTheme =
      options.themes?.defaultTheme ?? env["COALESCE_THEME"] ?? "psionic"

    const psionicServiceLayer = PsionicMod.makePsionicServiceLayer({
      ...(options.psionic ?? {}),
      cloudBaseUrl: configuredCloudUrl,
      allowLocalLoopbackCloud: allowLoopbackCloud
    })

    const psionicAiLayer = makePsionicEffuseAiLayer({
      ...(options.psionic ?? {}),
      cloudBaseUrl: configuredCloudUrl,
      allowLocalLoopbackCloud: allowLoopbackCloud,
      env
    }).pipe(Layer.provide(psionicServiceLayer))

    const coalescePillarServicesLayer = Layer.mergeAll(psionicServiceLayer, psionicAiLayer)
    const mergedExtraLayer = options.extraServicesLayer
      ? Layer.mergeAll(coalescePillarServicesLayer, options.extraServicesLayer)
      : coalescePillarServicesLayer

    const coalesceBootValidator = buildCoalesceBootValidator(
      options,
      configuredCloudUrl,
      allowLoopbackCloud
    )

    const effuseApp = EffuseApp.define<TChannels>({
      name: appName,
      env,
      config: {
        ...(options.config ?? {}),
        pageProtocol: options.config?.pageProtocol ?? COALESCE_PAGE_PROTOCOL
      },
      routes: options.routes,
      channels: options.channels,
      realtime: options.realtime,
      middleware: options.middleware,
      db: options.db,
      requirePersistentDbInProduction: options.requirePersistentDbInProduction,
      migrations: options.migrations,
      jobs: options.jobs,
      workflows: options.workflows,
      themes: {
        defaultTheme: resolvedDefaultTheme,
        ...(options.themes?.allowed !== undefined ? { allowed: options.themes.allowed } : {})
      },
      logger: options.logger,
      authStore: options.authStore,
      layer: options.layer,
      extraServicesLayer: mergedExtraLayer,
      bootValidators: [coalesceBootValidator, ...(options.bootValidators ?? [])],
      shutdownTimeoutMs: options.shutdownTimeoutMs
    })

    return wrapEffuseAppAsCoalesce(effuseApp, options, coalescePillarServicesLayer)
  }
} as const
