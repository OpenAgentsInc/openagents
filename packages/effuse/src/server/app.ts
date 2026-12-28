/**
 * `EffuseApp.define(...)` Whole-Graph Boot Validator, Web Fetch Handler,
 * `node:http` Graceful Drain Server (`SERVER_SHUTDOWN_TIMEOUT = 20_000` ms),
 * CLI Inspection Helpers, and Layer 2 Extension Seams (`bootValidators` + `extraServicesLayer`)
 * (`@openagentsinc/effuse/server/app`).
 */
import * as crypto from "node:crypto"
import * as http from "node:http"
import type * as net from "node:net"
import { Effect, Layer, Schema } from "effect"
import { type AuthStateStore, createInMemoryAuthStateStore } from "./auth.js"
import {
  Broadcast,
  type BroadcastBackplane,
  type BroadcastHub,
  type ChannelRegistry,
  createBroadcastHub,
  createChannelRegistry,
  type PreUpgradeMiddleware
} from "./broadcast.js"
import { Cache } from "./cache.js"
import {
  type CustomErrorHandler,
  type EffuseColorTheme,
  isAdmittedColorTheme
} from "./errorRenderer.js"
import {
  type AnyListenerDefinition,
  Authenticated,
  BatchCompleted,
  CurrentDeviceLogout,
  Events,
  JobFailed,
  JobProcessed,
  LoginFailed,
  Logout,
  TokenAuthenticated,
  WorkflowCompleted,
  WorkflowFailed
} from "./events.js"
import {
  createHttpKernel,
  isKnownMiddlewareReference
} from "./kernel.js"
import { type LocalizationConfig } from "./lang.js"
import {
  type AnyLiveQueryDefinition,
  createLiveQueryEngine,
  createLiveQueryInvalidator,
  createLiveQueryRegistry,
  LiveQueryInvalidator,
  type LiveQueryInvalidatorApi
} from "./liveQuery.js"
import { Mail } from "./mail.js"
import {
  type AppKeyRing,
  decodeSingleAppKey,
  type EffusePageProtocolSettings,
  type EffuseResponse,
  type MiddlewareConfig,
  parseTrustedProxyCidrs,
  type RequestContext,
  SERVER_BODY_TIMEOUT,
  type ViteManifestChunk
} from "./middleware.js"
import { Notifications } from "./notifications.js"
import { type NamedRateLimiter, RateLimit } from "./rateLimit.js"
import {
  createRouterCompiler,
  type EffuseRouter,
  type RouteSummary
} from "./router.js"
import { Storage, type StorageConfig } from "./storage.js"
import { Telemetry } from "./telemetry.js"
import {
  attachEffuseWebSocketServer,
  DEFAULT_WS_REALTIME_PATH
} from "./websocket.js"

export const SERVER_SHUTDOWN_TIMEOUT = 20_000 as const

export const BootValidationIssueSchema = Schema.Struct({
  path: Schema.String,
  code: Schema.String,
  message: Schema.String
})

export interface EffuseBootIssue extends Schema.Schema.Type<typeof BootValidationIssueSchema> {}
export type BootValidationIssue = EffuseBootIssue
export type BootIssue = EffuseBootIssue

export class EffuseBootValidationError extends Schema.TaggedError<EffuseBootValidationError>()(
  "EffuseBootValidationError",
  {
    message: Schema.String,
    issues: Schema.Array(BootValidationIssueSchema),
    errors: Schema.Array(BootValidationIssueSchema)
  }
) {}

export interface EffuseAppConfig {
  readonly appUrl?: string | undefined
  readonly appKey?: string | undefined
  readonly previousKeys?: ReadonlyArray<string> | undefined
  readonly requireAppKey?: boolean | undefined
  readonly encryption?: {
    readonly enabled?: boolean | undefined
  } | undefined
  readonly debug?: boolean | undefined
  readonly assetVersion?: string | undefined
  readonly publicDir?: string | undefined
  readonly viteManifest?: Readonly<Record<string, ViteManifestChunk>> | undefined
  readonly fontFamily?: string | undefined
  readonly fonts?: ReadonlyArray<string> | Readonly<Record<string, string>> | undefined
  readonly pageProtocol?: EffusePageProtocolSettings | undefined
  readonly storage?: StorageConfig | undefined
  readonly localization?: LocalizationConfig | undefined
  readonly errorHandler?: CustomErrorHandler<RequestContext, EffuseResponse> | undefined
  readonly rateLimiters?: ReadonlyArray<NamedRateLimiter<RequestContext>> | undefined
  readonly listeners?: ReadonlyArray<AnyListenerDefinition> | undefined
}

export interface EffuseAppChannelSurface {
  readonly public: (pattern: string) => void
  readonly private: (
    pattern: string,
    authorize: (
      ctx: RequestContext,
      params: Readonly<Record<string, string>>
    ) => Effect.Effect<boolean, unknown, unknown>
  ) => void
  readonly presence: (
    pattern: string,
    authorize: (
      ctx: RequestContext,
      params: Readonly<Record<string, string>>
    ) => Effect.Effect<Readonly<Record<string, unknown>> | null, unknown, unknown>
  ) => void
}

export interface EffuseAppDbOptions {
  readonly connection?: string | undefined
  readonly dialect?: string | undefined
  readonly writeUrl?: string | undefined
  readonly url?: string | undefined
  readonly database?: string | undefined
  readonly readUrls?: ReadonlyArray<string> | undefined
}

export interface EffuseAppThemesOptions {
  readonly defaultTheme: string
  readonly allowed?: ReadonlyArray<string> | undefined
}

export interface EffuseAppLoggerOptions {
  readonly level?: "debug" | "info" | "warn" | "error" | undefined
  readonly captureEffectLogs?: boolean | undefined
}

export interface EffuseAppRealtimeOptions {
  readonly enabled?: boolean | undefined
  readonly path?: string | undefined
  readonly nodeId?: string | undefined
  readonly backplane?: BroadcastBackplane | undefined
  readonly channelRegistry?: ChannelRegistry | undefined
  readonly liveQueries?: ReadonlyArray<AnyLiveQueryDefinition> | undefined
  readonly preUpgradeMiddleware?: ReadonlyArray<PreUpgradeMiddleware> | undefined
  readonly maxFrameBytes?: number | undefined
}

export interface EffuseAppOptions<TChannels = EffuseAppChannelSurface> {
  readonly name?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly config?: EffuseAppConfig | undefined
  readonly routes?: ((router: EffuseRouter) => void) | undefined
  readonly channels?: ((channels: TChannels) => void) | undefined
  readonly realtime?: EffuseAppRealtimeOptions | undefined
  readonly middleware?: MiddlewareConfig | undefined
  readonly db?: EffuseAppDbOptions | undefined
  readonly requirePersistentDbInProduction?: boolean | undefined
  readonly migrations?: ReadonlyArray<{ readonly id?: string | undefined; readonly name?: string | undefined }> | undefined
  readonly jobs?: ReadonlyArray<{ readonly name: string }> | undefined
  readonly workflows?: ReadonlyArray<{ readonly name: string }> | undefined
  readonly themes?: EffuseAppThemesOptions | undefined
  readonly logger?: EffuseAppLoggerOptions | undefined
  readonly authStore?: AuthStateStore | undefined
  readonly layer?: Layer.Layer<any, any, never> | undefined
  readonly extraServicesLayer?: Layer.Layer<any, any, never> | undefined
  readonly bootValidators?: ReadonlyArray<() => ReadonlyArray<EffuseBootIssue>> | undefined
  readonly shutdownTimeoutMs?: number | undefined
}

export interface WorkflowSummary {
  readonly name: string
}

export interface EventSummary {
  readonly event: string
  readonly listeners: ReadonlyArray<string>
  readonly builtin: boolean
}

export interface ShutdownReceipt {
  readonly drainedInFlight: boolean
  readonly completedAfterResponseCount: number
  readonly timedOut: boolean
  readonly elapsedMs: number
}

export interface ListenOptions {
  readonly port?: number | undefined
  readonly host?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly installSignalHandlers?: boolean | undefined
}

export interface RunningEffuseServer {
  readonly url: string
  readonly wsUrl: string | undefined
  readonly host: string
  readonly port: number
  readonly server: http.Server
  readonly activeWebSocketCount: () => number
  readonly close: () => Effect.Effect<ShutdownReceipt>
  readonly closePromise: () => Promise<ShutdownReceipt>
}

export interface DefinedEffuseApp {
  readonly name: string
  readonly options: EffuseAppOptions<unknown>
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
  >
  readonly validateBoot: () => ReadonlyArray<EffuseBootIssue>
  readonly boot: () => Effect.Effect<DefinedEffuseApp, EffuseBootValidationError>
  readonly withLayer: <R>(extraLayer: Layer.Layer<R>) => DefinedEffuseApp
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
  ) => Effect.Effect<globalThis.Response, EffuseBootValidationError>
  readonly flushBackgroundTasks: () => Promise<number>
  readonly listen: (
    options?: ListenOptions | undefined
  ) => Effect.Effect<RunningEffuseServer, EffuseBootValidationError>
  readonly listRoutes: () => ReadonlyArray<RouteSummary>
  readonly listWorkflows: () => ReadonlyArray<WorkflowSummary>
  readonly listEvents: () => ReadonlyArray<EventSummary>
}

function isAdmittedFontDeclaration(raw: unknown): boolean {
  if (raw === undefined || raw === null) return true
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (trimmed.length === 0) return true
    return trimmed === "Psionic Sans" || trimmed === "Psionic Mono"
  }
  if (Array.isArray(raw)) {
    return raw.every(isAdmittedFontDeclaration)
  }
  if (typeof raw === "object") {
    return Object.values(raw).every(isAdmittedFontDeclaration)
  }
  return true
}

const BUILTIN_EVENT_NAMES: ReadonlyArray<string> = [
  Authenticated.name,
  LoginFailed.name,
  Logout.name,
  CurrentDeviceLogout.name,
  TokenAuthenticated.name,
  JobProcessed.name,
  JobFailed.name,
  BatchCompleted.name,
  WorkflowCompleted.name,
  WorkflowFailed.name
]

function buildEffuseAppInstance<TChannels = EffuseAppChannelSurface>(
  options: EffuseAppOptions<TChannels>,
  extraLayers: ReadonlyArray<Layer.Layer<unknown>> = []
): DefinedEffuseApp {
  const env = options.env ?? {}
  const appName = options.name ?? env["APP_NAME"] ?? "effuse-app"
  const rawAppEnv = (env["APP_ENV"] ?? "development").trim().toLowerCase()
  const isProdOrStaging = rawAppEnv === "production" || rawAppEnv === "staging"

  const debugFlag =
    options.config?.debug !== undefined
      ? options.config.debug
      : env["APP_DEBUG"] !== undefined
        ? env["APP_DEBUG"].toLowerCase() === "true" || env["APP_DEBUG"] === "1"
        : !isProdOrStaging

  const bootIssues: Array<EffuseBootIssue> = []

  // 1. Validate `APP_KEY` & `APP_PREVIOUS_KEYS`
  const rawAppKey = options.config?.appKey ?? env["APP_KEY"]
  const encryptionExplicitlyRequired =
    isProdOrStaging ||
    options.config?.requireAppKey === true ||
    options.config?.encryption?.enabled === true

  let primaryKeyBytes: Uint8Array = new Uint8Array(
    crypto.createHash("sha256").update(`effuse-dev-key:${appName}`, "utf8").digest()
  )

  if (rawAppKey !== undefined && rawAppKey.trim().length > 0) {
    const decoded = decodeSingleAppKey(rawAppKey)
    if (decoded === null) {
      bootIssues.push({
        path: "env.APP_KEY",
        code: "invalid_app_key",
        message: "APP_KEY must decode to at least 32 bytes (e.g. base64:<44-chars> or hex:<64-chars>)."
      })
    } else {
      primaryKeyBytes = decoded
    }
  } else if (encryptionExplicitlyRequired) {
    bootIssues.push({
      path: "env.APP_KEY",
      code: "missing_app_key",
      message: "APP_KEY is required when encryption/signing is enabled or in production/staging."
    })
  }

  const previousKeysBytes: Array<Uint8Array> = []
  const rawPrevList =
    options.config?.previousKeys ??
    (env["APP_PREVIOUS_KEYS"]
      ? env["APP_PREVIOUS_KEYS"]
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
      : [])
  for (let i = 0; i < rawPrevList.length; i++) {
    const dec = decodeSingleAppKey(rawPrevList[i] ?? "")
    if (dec === null) {
      bootIssues.push({
        path: `env.APP_PREVIOUS_KEYS[${i}]`,
        code: "invalid_app_key",
        message: `APP_PREVIOUS_KEYS[${i}] is malformed; expected 32-byte key.`
      })
    } else {
      previousKeysBytes.push(dec)
    }
  }

  // 2. Validate `APP_URL`, `PORT`, `TRUSTED_PROXIES`, `TRUSTED_HOSTS`, `SERVER_BODY_TIMEOUT`, `SERVER_SHUTDOWN_TIMEOUT`
  const rawAppUrl = options.config?.appUrl ?? env["APP_URL"] ?? "http://localhost:3000"
  let appOrigin = "http://localhost:3000"
  let derivedHost = "localhost"
  try {
    const parsedAppUrl = new URL(rawAppUrl)
    appOrigin = parsedAppUrl.origin
    derivedHost = parsedAppUrl.hostname.toLowerCase()
  } catch {
    bootIssues.push({
      path: "env.APP_URL",
      code: "invalid_app_url",
      message: `Invalid APP_URL "${rawAppUrl}".`
    })
  }

  if (env["PORT"] !== undefined && env["PORT"].trim().length > 0) {
    const p = Number(env["PORT"])
    if (!Number.isInteger(p) || p < 1 || p > 65_535) {
      bootIssues.push({
        path: "env.PORT",
        code: "invalid_port",
        message: `PORT "${env["PORT"]}" must be an integer between 1 and 65535.`
      })
    }
  }

  const rawTrustedProxies =
    options.middleware?.trustedProxies ?? env["TRUSTED_PROXIES"] ?? ""
  const parsedProxies = parseTrustedProxyCidrs(rawTrustedProxies)
  if (!parsedProxies.ok) {
    bootIssues.push({
      path: "env.TRUSTED_PROXIES",
      code: "invalid_trusted_proxies",
      message: `Invalid CIDR/IP "${parsedProxies.invalidEntry}" in TRUSTED_PROXIES.`
    })
  }

  const trustedHosts: ReadonlyArray<string> =
    options.middleware?.trustedHosts ??
    (env["TRUSTED_HOSTS"] !== undefined && env["TRUSTED_HOSTS"].trim().length > 0
      ? env["TRUSTED_HOSTS"]
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
      : isProdOrStaging
        ? []
        : [derivedHost, "localhost", "127.0.0.1", "[::1]"])

  if (isProdOrStaging && trustedHosts.length === 0) {
    bootIssues.push({
      path: "env.TRUSTED_HOSTS",
      code: "missing_trusted_hosts",
      message: "TRUSTED_HOSTS is required in production/staging."
    })
  }

  if (options.requirePersistentDbInProduction === true && isProdOrStaging) {
    const candidateDbUrl = (
      options.db?.writeUrl ??
      options.db?.url ??
      options.db?.database ??
      env["DATABASE_URL"] ??
      ""
    ).trim()

    if (candidateDbUrl.length === 0) {
      bootIssues.push({
        path: "db.writeUrl",
        code: "missing_persistent_db",
        message:
          "Persistent database URL (db.writeUrl or env.DATABASE_URL) is required when requirePersistentDbInProduction is enabled in production/staging."
      })
    } else if (
      candidateDbUrl === ":memory:" ||
      /^sqlite:(?:\/\/\/?)?:memory:(?:$|[?#])/i.test(candidateDbUrl) ||
      /^file::memory:/i.test(candidateDbUrl) ||
      /[?&]mode=memory\b/i.test(candidateDbUrl)
    ) {
      bootIssues.push({
        path: "db.writeUrl",
        code: "ephemeral_db_forbidden",
        message: `Ephemeral in-memory database "${candidateDbUrl}" is forbidden when requirePersistentDbInProduction is enabled in ${rawAppEnv}.`
      })
    }
  }

  const rawBodyTimeout =
    options.middleware?.bodyLimits?.bodyTimeoutMs ??
    (env["SERVER_BODY_TIMEOUT"] !== undefined
      ? Number(env["SERVER_BODY_TIMEOUT"])
      : SERVER_BODY_TIMEOUT)
  if (!Number.isFinite(rawBodyTimeout) || rawBodyTimeout <= 0) {
    bootIssues.push({
      path: "env.SERVER_BODY_TIMEOUT",
      code: "invalid_body_timeout",
      message: "SERVER_BODY_TIMEOUT must be a positive number of milliseconds."
    })
  }

  const resolvedShutdownTimeout =
    options.shutdownTimeoutMs ??
    (env["SERVER_SHUTDOWN_TIMEOUT"] !== undefined
      ? Number(env["SERVER_SHUTDOWN_TIMEOUT"])
      : SERVER_SHUTDOWN_TIMEOUT)
  if (!Number.isFinite(resolvedShutdownTimeout) || resolvedShutdownTimeout <= 0) {
    bootIssues.push({
      path: "shutdownTimeoutMs",
      code: "invalid_shutdown_timeout",
      message: "SERVER_SHUTDOWN_TIMEOUT / shutdownTimeoutMs must be a positive number of milliseconds."
    })
  }

  // 3. Validate Themes & Admitted Fonts (`Psionic Sans` & `Psionic Mono`)
  const rawDefaultTheme =
    options.themes?.defaultTheme ??
    options.config?.pageProtocol?.defaultTheme ??
    env["EFFUSE_THEME"] ??
    "psionic"

  if (
    !isAdmittedFontDeclaration(options.config?.fontFamily) ||
    !isAdmittedFontDeclaration(options.config?.fonts)
  ) {
    bootIssues.push({
      path: "config.fonts",
      code: "forbidden_font",
      message:
        'Only "Psionic Sans" and "Psionic Mono" are admitted in Effuse font configuration.'
    })
  }

  if (!isAdmittedColorTheme(rawDefaultTheme)) {
    bootIssues.push({
      path: "themes.defaultTheme",
      code: "invalid_theme",
      message: `Unsupported theme "${rawDefaultTheme}". Allowed themes: psionic, darklit, arcade.`
    })
  }

  for (const allowedCandidate of options.themes?.allowed ?? []) {
    if (!isAdmittedColorTheme(allowedCandidate)) {
      bootIssues.push({
        path: "themes.allowed",
        code: "invalid_theme",
        message: `Unsupported theme "${allowedCandidate}" in themes.allowed.`
      })
    }
  }

  const safeDefaultTheme: EffuseColorTheme = isAdmittedColorTheme(rawDefaultTheme)
    ? rawDefaultTheme
    : "psionic"

  // 4. Compile Routes, Channels & Middleware References
  const routerState = createRouterCompiler()
  if (options.routes) {
    options.routes(routerState.router)
  }

  const channelRegistry = options.realtime?.channelRegistry ?? createChannelRegistry()
  const registeredChannelPatterns = new Set<string>()
  if (options.channels) {
    const channelRegistrar: EffuseAppChannelSurface = {
      public: (pat) => {
        if (registeredChannelPatterns.has(pat)) {
          bootIssues.push({
            path: `channels.${pat}`,
            code: "channel_conflict",
            message: `Duplicate realtime channel registration "${pat}".`
          })
          return
        }
        registeredChannelPatterns.add(pat)
        channelRegistry.public(pat)
      },
      private: (pat, authorize) => {
        if (registeredChannelPatterns.has(pat)) {
          bootIssues.push({
            path: `channels.${pat}`,
            code: "channel_conflict",
            message: `Duplicate realtime channel registration "${pat}".`
          })
          return
        }
        registeredChannelPatterns.add(pat)
        channelRegistry.private(pat, {
          authorize: (subCtx, params) =>
            authorize(
              {
                user: subCtx.actor ?? null,
                actor: subCtx.actor,
                headers: subCtx.headers,
                clientIp: subCtx.clientIp
              } as unknown as RequestContext,
              params
            ) as Effect.Effect<boolean, unknown>
        })
      },
      presence: (pat, authorize) => {
        if (registeredChannelPatterns.has(pat)) {
          bootIssues.push({
            path: `channels.${pat}`,
            code: "channel_conflict",
            message: `Duplicate realtime channel registration "${pat}".`
          })
          return
        }
        registeredChannelPatterns.add(pat)
        channelRegistry.presence(pat, {
          authorizeMember: (subCtx, params) =>
            Effect.map(
              authorize(
                {
                  user: subCtx.actor ?? null,
                  actor: subCtx.actor,
                  headers: subCtx.headers,
                  clientIp: subCtx.clientIp
                } as unknown as RequestContext,
                params
              ) as Effect.Effect<Readonly<Record<string, unknown>> | null, unknown>,
              (memberObj) => {
                if (!memberObj) return null
                const id = typeof memberObj["id"] === "string" ? memberObj["id"] : ""
                if (id.length === 0) return null
                return { id, info: memberObj }
              }
            )
        })
      }
    }
    options.channels(channelRegistrar as unknown as TChannels)
  }

  const broadcastHub = createBroadcastHub({
    registry: channelRegistry,
    nodeId: options.realtime?.nodeId,
    backplane: options.realtime?.backplane
  })
  const liveQueryRegistry = createLiveQueryRegistry(options.realtime?.liveQueries ?? [])
  const liveQueryInvalidator = createLiveQueryInvalidator(broadcastHub)

  for (const rIssue of routerState.issues) {
    bootIssues.push({
      path: rIssue.path,
      code: rIssue.code,
      message: rIssue.message
    })
  }

  const rateLimiterMap = new Map<string, NamedRateLimiter<RequestContext>>()
  for (const rl of options.config?.rateLimiters ?? []) {
    rateLimiterMap.set(rl.name, rl)
  }

  const checkMiddlewareList = (
    groupLabel: string,
    refs: ReadonlyArray<string | { readonly name: string }> | undefined
  ): void => {
    for (const ref of refs ?? []) {
      if (
        typeof ref === "string" &&
        !isKnownMiddlewareReference(ref, options.middleware, rateLimiterMap)
      ) {
        bootIssues.push({
          path: groupLabel,
          code: "unknown_middleware",
          message: `Unknown middleware "${ref}" referenced in ${groupLabel}.`
        })
      }
    }
  }
  checkMiddlewareList("middleware.global", options.middleware?.global)
  checkMiddlewareList("middleware.web", options.middleware?.web)
  checkMiddlewareList("middleware.api", options.middleware?.api)
  checkMiddlewareList("middleware.realtime", options.middleware?.realtime)
  for (const r of routerState.routes) {
    checkMiddlewareList(`routes.${r.method} ${r.pattern}`, r.middleware)
  }

  // 5. Extension Seam: Custom Layer 2 Boot Validators (`CoalesceApp.define(...)`)
  for (const customValidator of options.bootValidators ?? []) {
    for (const extraIssue of customValidator()) {
      bootIssues.push(extraIssue)
    }
  }

  // 6. Assemble Default Core Services Layer & Kernel
  const authStore =
    options.authStore ??
    createInMemoryAuthStateStore({
      appKey: primaryKeyBytes,
      previousKeys: previousKeysBytes
    })

  const telemetryLayer = Telemetry.memoryLayer({
    program: appName,
    captureEffectLogs: options.logger?.captureEffectLogs
  })
  const eventsLayer = Events.layer({
    listeners: options.config?.listeners
  }).pipe(Layer.provideMerge(telemetryLayer))
  const cacheLayer = Cache.memoryLayer().pipe(Layer.provideMerge(telemetryLayer))
  const mailLayer = Mail.memoryLayer().pipe(Layer.provideMerge(telemetryLayer))
  const notificationsLayer = Notifications.layer({
    appKey: Buffer.from(primaryKeyBytes).toString("base64url")
  }).pipe(Layer.provideMerge(mailLayer), Layer.provideMerge(telemetryLayer))
  const storageLayer = (
    options.config?.storage
      ? Storage.layer(options.config.storage)
      : Storage.memoryDiskLayer()
  ).pipe(Layer.provideMerge(telemetryLayer))
  const rateLimitLayer = RateLimit.memoryLayer().pipe(Layer.provideMerge(telemetryLayer))
  const broadcastLayer = Layer.succeed(Broadcast, Broadcast.of(broadcastHub))
  const liveQueryInvalidatorLayer = Layer.succeed(
    LiveQueryInvalidator,
    LiveQueryInvalidator.of(liveQueryInvalidator)
  )

  const defaultServiceLayer = Layer.mergeAll(
    telemetryLayer,
    eventsLayer,
    cacheLayer,
    mailLayer,
    notificationsLayer,
    storageLayer,
    rateLimitLayer,
    broadcastLayer,
    liveQueryInvalidatorLayer
  )

  let composedRuntimeLayer = defaultServiceLayer as unknown as Layer.Layer<never, never, never>
  if (options.extraServicesLayer) {
    composedRuntimeLayer = Layer.provideMerge(
      options.extraServicesLayer as unknown as Layer.Layer<never, never, never>,
      composedRuntimeLayer
    ) as unknown as Layer.Layer<never, never, never>
  }
  if (options.layer) {
    composedRuntimeLayer = Layer.provideMerge(
      options.layer as unknown as Layer.Layer<never, never, never>,
      composedRuntimeLayer
    ) as unknown as Layer.Layer<never, never, never>
  }
  for (const extra of extraLayers) {
    composedRuntimeLayer = Layer.provideMerge(
      extra as unknown as Layer.Layer<never, never, never>,
      composedRuntimeLayer
    ) as unknown as Layer.Layer<never, never, never>
  }

  let draining = false
  const activeSseAborts = new Set<() => void>()
  const pendingBackgroundPromises = new Set<Promise<void>>()

  const trackAfterResponseTasks = (tasks: ReadonlyArray<Effect.Effect<void>>): void => {
    for (const task of tasks) {
      const p = Effect.runPromise(
        Effect.ignore(task.pipe(Effect.provide(composedRuntimeLayer)))
      ).finally(() => {
        pendingBackgroundPromises.delete(p)
      })
      pendingBackgroundPromises.add(p)
    }
  }

  const keyRing: AppKeyRing = {
    primaryKey: primaryKeyBytes,
    previousKeys: previousKeysBytes,
    appOrigin
  }

  const kernel = createHttpKernel({
    appName,
    debug: debugFlag,
    hsts: isProdOrStaging,
    assetVersion: options.config?.assetVersion ?? "v1",
    defaultTheme: safeDefaultTheme,
    pageProtocol: options.config?.pageProtocol,
    keyRing,
    routerState,
    middlewareConfig: options.middleware ?? {},
    trustedProxyRules: parsedProxies.ok ? parsedProxies.rules : [],
    trustedHosts,
    bodyTimeoutMs:
      Number.isFinite(rawBodyTimeout) && rawBodyTimeout > 0 ? rawBodyTimeout : SERVER_BODY_TIMEOUT,
    publicDir: options.config?.publicDir,
    viteManifest: options.config?.viteManifest,
    errorHandler: options.config?.errorHandler,
    rateLimiters: rateLimiterMap,
    localizationConfig: options.config?.localization,
    authStore,
    runtimeLayer: composedRuntimeLayer,
    isDraining: () => draining,
    registerActiveSseAbort: (abortFn) => {
      activeSseAborts.add(abortFn)
      return () => {
        activeSseAborts.delete(abortFn)
      }
    }
  })

  const createBootError = (): EffuseBootValidationError =>
    new EffuseBootValidationError({
      message: `EffuseApp "${appName}" failed upfront boot validation with ${bootIssues.length} issue(s): ${bootIssues
        .map((i) => `[${i.code}] ${i.path}: ${i.message}`)
        .join("; ")}`,
      issues: bootIssues,
      errors: bootIssues
    })

  const ensureBootValid: Effect.Effect<void, EffuseBootValidationError> =
    bootIssues.length === 0 ? Effect.void : Effect.fail(createBootError())

  const handleEffect: DefinedEffuseApp["handleEffect"] = Effect.fn(
    "EffuseApp.handleEffect"
  )(function* (request, reqOpts) {
    yield* ensureBootValid
    const result = yield* kernel.execute(request, reqOpts)
    if (result.afterResponseCallbacks.length > 0) {
      queueMicrotask(() => {
        trackAfterResponseTasks(result.afterResponseCallbacks)
      })
    }
    return result.webResponse
  })

  const handlePromise: DefinedEffuseApp["handle"] = (request, reqOpts) =>
    Effect.runPromise(handleEffect(request, reqOpts))

  const flushBackgroundTasks = async (): Promise<number> => {
    await new Promise<void>((resolve) => queueMicrotask(resolve))
    const count = pendingBackgroundPromises.size
    if (count > 0) {
      await Promise.allSettled([...pendingBackgroundPromises])
    }
    return count
  }

  const listen: DefinedEffuseApp["listen"] = Effect.fn("EffuseApp.listen")(function* (
    listenOpts = {}
  ) {
    yield* ensureBootValid
    const listenCtx = yield* Effect.context<never>()
    const runWithListenCtx = Effect.runPromiseWith(listenCtx)
    draining = false

    const host = listenOpts.host ?? "127.0.0.1"
    const requestedPort =
      listenOpts.port ??
      (env["PORT"] !== undefined && env["PORT"].trim().length > 0 ? Number(env["PORT"]) : 3_000)

    const inFlightRequests = new Set<Promise<void>>()
    const openSockets = new Set<net.Socket>()
    let completedAfterResponseCount = 0

    const nodeServer = http.createServer((req, res) => {
      const requestTask = (async () => {
        try {
          const proto = "http"
          const hostHdr = req.headers.host ?? `${host}:${requestedPort}`
          const fullUrl = `${proto}://${hostHdr}${req.url ?? "/"}`
          const headers = new Headers()
          for (const [hk, hv] of Object.entries(req.headers)) {
            if (Array.isArray(hv)) {
              headers.set(hk, hv.join(", "))
            } else if (typeof hv === "string") {
              headers.set(hk, hv)
            }
          }

          const method = (req.method ?? "GET").toUpperCase()
          const hasBody = method !== "GET" && method !== "HEAD" && method !== "OPTIONS"
          const webBody = hasBody
            ? new ReadableStream<Uint8Array>({
                start(controller) {
                  req.on("data", (chunk: Buffer) => {
                    controller.enqueue(new Uint8Array(chunk))
                  })
                  req.on("end", () => {
                    try {
                      controller.close()
                    } catch {
                      // Ignore
                    }
                  })
                  req.on("error", (err) => {
                    controller.error(err)
                  })
                }
              })
            : undefined

          const webInit: RequestInit & { duplex?: "half" } = {
            method,
            headers
          }
          if (webBody !== undefined) {
            webInit.body = webBody
            webInit.duplex = "half"
          }
          const webReq = new Request(fullUrl, webInit)
          const peerIp = req.socket.remoteAddress ?? "127.0.0.1"

          const execResult = await runWithListenCtx(kernel.execute(webReq, { peerIp }))
          const webResp = execResult.webResponse

          const setCookies =
            typeof webResp.headers.getSetCookie === "function"
              ? webResp.headers.getSetCookie()
              : []
          webResp.headers.forEach((val, key) => {
            if (key.toLowerCase() !== "set-cookie") {
              res.setHeader(key, val)
            }
          })
          if (setCookies.length > 0) {
            res.setHeader("Set-Cookie", setCookies)
          }
          res.statusCode = webResp.status

          const schedulePostFlush = () => {
            if (execResult.afterResponseCallbacks.length === 0) return
            for (const cb of execResult.afterResponseCallbacks) {
              const bgPromise = runWithListenCtx(
                Effect.ignore(cb.pipe(Effect.provide(composedRuntimeLayer)))
              ).finally(() => {
                completedAfterResponseCount += 1
                pendingBackgroundPromises.delete(bgPromise)
              })
              pendingBackgroundPromises.add(bgPromise)
            }
          }

          if (!webResp.body) {
            res.end(() => {
              schedulePostFlush()
            })
            return
          }

          const reader = webResp.body.getReader()
          req.on("close", () => {
            void reader.cancel().catch(() => undefined)
          })
          while (true) {
            const step = await reader.read()
            if (step.done) break
            const ok = res.write(Buffer.from(step.value))
            if (!ok) {
              await new Promise<void>((resolve) => res.once("drain", resolve))
            }
          }
          res.end(() => {
            schedulePostFlush()
          })
        } catch {
          if (!res.headersSent) {
            res.statusCode = 500
            res.setHeader("Content-Type", "application/json; charset=utf-8")
          }
          res.end(JSON.stringify({ message: "Server error." }))
        }
      })()

      inFlightRequests.add(requestTask)
      void requestTask.finally(() => {
        inFlightRequests.delete(requestTask)
      })
    })

    nodeServer.on("connection", (socket) => {
      openSockets.add(socket)
      socket.on("close", () => {
        openSockets.delete(socket)
      })
    })

    const wsRealtimeEnabled = options.realtime?.enabled !== false
    const wsPath = options.realtime?.path?.trim() || DEFAULT_WS_REALTIME_PATH
    if (wsRealtimeEnabled) {
      yield* Effect.ignore(broadcastHub.startBackplane())
    }
    const liveQueryEngine = createLiveQueryEngine({
      registry: liveQueryRegistry,
      hub: broadcastHub,
      runEffect: <A, E>(eff: Effect.Effect<A, E, any>) =>
        runWithListenCtx(
          (eff as Effect.Effect<A, E, never>).pipe(Effect.provide(composedRuntimeLayer))
        )
    })
    const attachedWs = wsRealtimeEnabled
      ? attachEffuseWebSocketServer({
          server: nodeServer,
          hub: broadcastHub,
          liveQueryEngine,
          path: wsPath,
          preUpgradeMiddleware: options.realtime?.preUpgradeMiddleware,
          maxFrameBytes: options.realtime?.maxFrameBytes
        })
      : undefined

    const boundAddress = yield* Effect.tryPromise({
      try: () =>
        new Promise<{ readonly port: number; readonly host: string }>((resolve, reject) => {
          nodeServer.once("error", reject)
          nodeServer.listen(requestedPort, host, () => {
            const addr = nodeServer.address()
            if (typeof addr === "object" && addr !== null) {
              resolve({ port: addr.port, host: addr.address })
            } else {
              resolve({ port: requestedPort, host })
            }
          })
        }),
      catch: (cause) =>
        new EffuseBootValidationError({
          message: `Failed binding HTTP port ${requestedPort}: ${cause instanceof Error ? cause.message : String(cause)}`,
          issues: [
            {
              path: "listen.port",
              code: "bind_failed",
              message: cause instanceof Error ? cause.message : String(cause)
            }
          ],
          errors: [
            {
              path: "listen.port",
              code: "bind_failed",
              message: cause instanceof Error ? cause.message : String(cause)
            }
          ]
        })
    })

    let shutdownPromise: Promise<ShutdownReceipt> | null = null

    const runGracefulShutdown = (): Promise<ShutdownReceipt> => {
      if (shutdownPromise !== null) return shutdownPromise
      shutdownPromise = (async () => {
        const t0 = performance.now()
        draining = true

        for (const abortSse of [...activeSseAborts]) {
          abortSse()
        }
        if (attachedWs) {
          await attachedWs.closeAll(1001, "Server shutting down")
        }
        await Effect.runPromise(Effect.ignore(broadcastHub.close()))

        const serverCloseDone = new Promise<void>((resolve) => {
          nodeServer.close(() => resolve())
          if (typeof nodeServer.closeIdleConnections === "function") {
            nodeServer.closeIdleConnections()
          }
        })

        let timedOut = false
        let deadlineTimer: ReturnType<typeof setTimeout> | undefined
        const deadlinePromise = new Promise<"timeout">((resolve) => {
          deadlineTimer = setTimeout(() => {
            timedOut = true
            resolve("timeout")
          }, resolvedShutdownTimeout)
        })

        const drainAllWork = (async () => {
          await Promise.allSettled([...inFlightRequests])
          await new Promise<void>((resolve) => queueMicrotask(resolve))
          if (pendingBackgroundPromises.size > 0) {
            await Promise.allSettled([...pendingBackgroundPromises])
          }
          await serverCloseDone
          return "drained" as const
        })()

        await Promise.race([drainAllWork, deadlinePromise])
        if (deadlineTimer !== undefined) clearTimeout(deadlineTimer)

        if (timedOut) {
          for (const sock of openSockets) {
            sock.destroy()
          }
        }
        cleanupSignals()

        return {
          drainedInFlight: !timedOut && inFlightRequests.size === 0,
          completedAfterResponseCount,
          timedOut,
          elapsedMs: Math.max(0.01, performance.now() - t0)
        } satisfies ShutdownReceipt
      })()
      return shutdownPromise
    }

    const onProcessSignal = () => {
      void runGracefulShutdown()
    }
    const onAbortSignal = () => {
      void runGracefulShutdown()
    }

    if (listenOpts.installSignalHandlers !== false) {
      process.once("SIGTERM", onProcessSignal)
      process.once("SIGINT", onProcessSignal)
    }
    if (listenOpts.signal) {
      if (listenOpts.signal.aborted) {
        void runGracefulShutdown()
      } else {
        listenOpts.signal.addEventListener("abort", onAbortSignal, { once: true })
      }
    }

    function cleanupSignals(): void {
      if (listenOpts.installSignalHandlers !== false) {
        process.removeListener("SIGTERM", onProcessSignal)
        process.removeListener("SIGINT", onProcessSignal)
      }
      if (listenOpts.signal) {
        listenOpts.signal.removeEventListener("abort", onAbortSignal)
      }
    }

    const formattedHost = boundAddress.host.includes(":")
      ? `[${boundAddress.host}]`
      : boundAddress.host
    return {
      url: `http://${formattedHost}:${boundAddress.port}`,
      wsUrl: wsRealtimeEnabled ? `ws://${formattedHost}:${boundAddress.port}${wsPath}` : undefined,
      host: boundAddress.host,
      port: boundAddress.port,
      server: nodeServer,
      activeWebSocketCount: () => attachedWs?.activeConnectionCount() ?? 0,
      close: () => Effect.promise(() => runGracefulShutdown()),
      closePromise: runGracefulShutdown
    } satisfies RunningEffuseServer
  })

  const appInstance: DefinedEffuseApp = {
    name: appName,
    options: options as EffuseAppOptions<unknown>,
    authStore,
    broadcastHub,
    liveQueryInvalidator,
    serviceLayer: defaultServiceLayer,
    validateBoot: () => bootIssues.slice(),
    boot: () => Effect.as(ensureBootValid, appInstance),
    withLayer: (extraLayer) =>
      buildEffuseAppInstance(options, [...extraLayers, extraLayer as Layer.Layer<unknown>]),
    toWebHandler: () => {
      if (bootIssues.length > 0) {
        const err = createBootError()
        return () => Promise.reject(err)
      }
      return (req, reqOpts) => handlePromise(req, reqOpts)
    },
    handle: handlePromise,
    handleEffect,
    flushBackgroundTasks,
    listen,
    listRoutes: () => routerState.listRoutes(),
    listWorkflows: () =>
      (options.workflows ?? []).map((w) => ({
        name: w.name
      })),
    listEvents: () => {
      const grouped = new Map<string, { listeners: Array<string>; builtin: boolean }>()
      for (const builtinName of BUILTIN_EVENT_NAMES) {
        grouped.set(builtinName, { listeners: [], builtin: true })
      }
      for (const listener of options.config?.listeners ?? []) {
        const existing = grouped.get(listener.event.name)
        if (existing) {
          existing.listeners.push(listener.name)
        } else {
          grouped.set(listener.event.name, { listeners: [listener.name], builtin: false })
        }
      }
      const summaries: Array<EventSummary> = []
      for (const [ev, meta] of grouped.entries()) {
        summaries.push({
          event: ev,
          listeners: meta.listeners,
          builtin: meta.builtin
        })
      }
      summaries.sort((a, b) => a.event.localeCompare(b.event))
      return summaries
    }
  }

  return appInstance
}

export const EffuseApp = {
  define: <TChannels = EffuseAppChannelSurface>(
    options: EffuseAppOptions<TChannels> = {}
  ): DefinedEffuseApp => buildEffuseAppInstance(options)
} as const
