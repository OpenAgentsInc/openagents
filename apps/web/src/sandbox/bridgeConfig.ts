// Firm reason: 6 (Typed Effect v4 Config & Config.Redacted parser for the Linux Sandbox Bridge #14523).
import { Config, ConfigProvider, Effect, Option, Redacted } from "effect"

const optString = (name: string): Config.Config<Option.Option<string>> =>
  Config.option(Config.String(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (v) => {
        const t = v.trim()
        return t.length > 0 ? Option.some(t) : Option.none()
      })
    )
  )

const optRedacted = (name: string): Config.Config<Option.Option<Redacted.Redacted<string>>> =>
  Config.option(Config.Redacted(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (r) => {
        const t = Redacted.value(r).trim()
        return t.length > 0 ? Option.some(Redacted.make(t)) : Option.none()
      })
    )
  )

const optInt = (name: string): Config.Config<Option.Option<number>> =>
  Config.option(Config.Int(name))

const intWithDefault = (name: string, fallback: number, min?: number, max?: number): Config.Config<number> =>
  Config.option(Config.Int(name)).pipe(
    Config.map((opt) => {
      const raw = Option.getOrElse(opt, () => fallback)
      const lo = min !== undefined ? Math.max(min, raw) : raw
      return max !== undefined ? Math.min(max, lo) : lo
    })
  )

export interface SandboxBridgeConfig {
  readonly port: number
  readonly host: string
  readonly previewUid: Option.Option<number>
  readonly previewGid: Option.Option<number>
  readonly bridgeToken: Option.Option<Redacted.Redacted<string>>
  readonly cloudSyncUrl: Option.Option<string>
  readonly cloudSyncToken: Option.Option<Redacted.Redacted<string>>
  /** @deprecated Compatibility alias for `cloudSyncUrl` */
  readonly convexUrl: Option.Option<string>
  /** @deprecated Compatibility alias for `cloudSyncToken` */
  readonly convexDeployKey: Option.Option<Redacted.Redacted<string>>
  readonly rawWorkerBin: string
  readonly explicitWorkerEngine: string
  readonly opencodeWorkerCli: Option.Option<string>
  readonly workspaceRoot: Option.Option<string>
  readonly homesRoot: Option.Option<string>
  readonly tmpRoot: Option.Option<string>
  readonly metaRoot: Option.Option<string>
  readonly uidBase: Option.Option<number>
  readonly uidCount: Option.Option<number>
  readonly repoCacheRoot: string
  readonly maxIdleSessionDirs: number
  readonly memoryPressurePct: number
  readonly cacheRefreshTtlMs: number
  readonly desktopHostsCacheTtlMs: number
  readonly defaultCallbackUrl: string
  readonly persistDeltaCheckpointMs: number
  readonly persistDeltaCheckpointBytes: number
  readonly checkpointDebounceMs: number
  readonly recoveryInitialDelayMs: number
  readonly maxStreamDurationMs: number
  readonly maxConcurrentHydrations: number
  readonly idleWorkerTtlMs: number
  readonly controlPlaneOrigin: string
}

export const sandboxBridgeConfig: Config.Config<SandboxBridgeConfig> = Config.all({
  portPrimary: optInt("PORT"),
  portFallback: optInt("OA_SANDBOX_BRIDGE_PORT"),
  host: optString("OA_SANDBOX_BRIDGE_HOST"),
  previewUid: optInt("OA_PREVIEW_UID"),
  previewGid: optInt("OA_PREVIEW_GID"),
  bridgeToken: optRedacted("OA_SANDBOX_BRIDGE_TOKEN"),
  apiUrlPrimary: optString("OA_API_URL"),
  cloudSyncUrlPrimary: optString("OA_CLOUD_SYNC_URL"),
  convexUrlPrimary: optString("CONVEX_URL"),
  convexUrlFallback: optString("OA_CONVEX_URL"),
  cloudSyncTokenPrimary: optRedacted("OA_CLOUD_SYNC_TOKEN"),
  cloudSyncTokenFallback: optRedacted("OA_SYNC_INTERNAL_SECRET"),
  convexDeployKey: optRedacted("CONVEX_DEPLOY_KEY"),
  rawWorkerBin: optString("OA_WORKER_BIN"),
  explicitWorkerEngine: optString("OA_SANDBOX_WORKER_ENGINE"),
  opencodeWorkerCli: optString("OA_OPENCODE_WORKER_CLI"),
  workspaceRoot: optString("OA_SANDBOX_WORKSPACE"),
  homesRoot: optString("OA_SANDBOX_HOMES_ROOT"),
  tmpRoot: optString("OA_SANDBOX_TMP_ROOT"),
  metaRoot: optString("OA_SANDBOX_META_ROOT"),
  uidBase: optInt("OA_SANDBOX_UID_BASE"),
  uidCount: optInt("OA_SANDBOX_UID_COUNT"),
  repoCacheRoot: optString("OA_SANDBOX_REPO_CACHE"),
  maxIdleSessionDirs: intWithDefault("OA_MAX_SESSION_DIRS", 6, 2),
  memoryPressurePct: intWithDefault("OA_MEMORY_PRESSURE_PCT", 78, 50, 92),
  cacheRefreshTtlMs: intWithDefault("OA_REPO_CACHE_REFRESH_MS", 60_000, 10_000),
  desktopHostsCacheTtlMs: intWithDefault("OA_DESKTOP_HOSTS_CACHE_MS", 30_000, 5_000),
  defaultCallbackUrl: optString("OA_CONTROL_PLANE_EVENTS_URL"),
  persistDeltaCheckpointMs: intWithDefault("OA_PERSIST_DELTA_CHECKPOINT_MS", 250, 100),
  persistDeltaCheckpointBytes: intWithDefault("OA_PERSIST_DELTA_CHECKPOINT_BYTES", 8192, 256),
  checkpointDebounceMs: intWithDefault("OA_CHECKPOINT_DEBOUNCE_MS", 12_000, 200),
  recoveryInitialDelayMs: intWithDefault("OA_RECOVERY_DELAY_MS", 1_000, 50),
  maxStreamDurationMs: intWithDefault("OA_MAX_STREAM_MS", 4 * 60_000, 500),
  maxConcurrentHydrations: intWithDefault("OA_MAX_CONCURRENT_HYDRATIONS", 3, 1),
  idleWorkerTtlMs: intWithDefault("OA_IDLE_WORKER_TTL_MS", 30 * 60_000, 60_000),
  controlPlaneOrigin: optString("OA_CONTROL_PLANE_ORIGIN")
}).pipe(
  Config.map((raw): SandboxBridgeConfig => {
    const cloudSyncTokenOpt = Option.orElse(raw.cloudSyncTokenPrimary, () =>
      Option.orElse(raw.cloudSyncTokenFallback, () => raw.convexDeployKey)
    )
    const explicitSyncUrlOpt = Option.orElse(raw.cloudSyncUrlPrimary, () =>
      Option.orElse(raw.apiUrlPrimary, () =>
        Option.orElse(raw.convexUrlFallback, () => raw.convexUrlPrimary)
      )
    ).pipe(Option.map((u) => u.replace(/\/+$/, "")))
    const resolvedSyncUrlOpt = Option.isSome(explicitSyncUrlOpt)
      ? explicitSyncUrlOpt
      : Option.isSome(cloudSyncTokenOpt)
        ? Option.some("https://openagents.com")
        : Option.none()
    return {
      port: Option.getOrElse(
        Option.orElse(raw.portPrimary, () => raw.portFallback),
        () => 8787
      ),
      host: Option.getOrElse(raw.host, () => "0.0.0.0"),
      previewUid: raw.previewUid,
      previewGid: raw.previewGid,
      bridgeToken: raw.bridgeToken,
      cloudSyncUrl: resolvedSyncUrlOpt,
      cloudSyncToken: cloudSyncTokenOpt,
      convexUrl: resolvedSyncUrlOpt,
      convexDeployKey: cloudSyncTokenOpt,
      rawWorkerBin: Option.getOrElse(raw.rawWorkerBin, () => ""),
      explicitWorkerEngine: Option.getOrElse(raw.explicitWorkerEngine, () => "").toLowerCase(),
      opencodeWorkerCli: raw.opencodeWorkerCli,
      workspaceRoot: raw.workspaceRoot,
      homesRoot: raw.homesRoot,
      tmpRoot: raw.tmpRoot,
      metaRoot: raw.metaRoot,
      uidBase: raw.uidBase,
      uidCount: raw.uidCount,
      repoCacheRoot: Option.getOrElse(raw.repoCacheRoot, () => "/workspace-cache"),
      maxIdleSessionDirs: raw.maxIdleSessionDirs,
      memoryPressurePct: raw.memoryPressurePct,
      cacheRefreshTtlMs: raw.cacheRefreshTtlMs,
      desktopHostsCacheTtlMs: raw.desktopHostsCacheTtlMs,
      defaultCallbackUrl: Option.getOrElse(raw.defaultCallbackUrl, () => ""),
      persistDeltaCheckpointMs: raw.persistDeltaCheckpointMs,
      persistDeltaCheckpointBytes: raw.persistDeltaCheckpointBytes,
      checkpointDebounceMs: raw.checkpointDebounceMs,
      recoveryInitialDelayMs: raw.recoveryInitialDelayMs,
      maxStreamDurationMs: raw.maxStreamDurationMs,
      maxConcurrentHydrations: raw.maxConcurrentHydrations,
      idleWorkerTtlMs: raw.idleWorkerTtlMs,
      controlPlaneOrigin: Option.getOrElse(raw.controlPlaneOrigin, () => "")
    }
  })
)

const toEnvRecord = (env: NodeJS.ProcessEnv): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") out[k] = v
  }
  return out
}

const DEFAULT_BRIDGE_ENV: NodeJS.ProcessEnv = process.env

export const loadSandboxBridgeConfigEffect = (
  env: NodeJS.ProcessEnv = DEFAULT_BRIDGE_ENV
): Effect.Effect<SandboxBridgeConfig> =>
  sandboxBridgeConfig
    .parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) }))
    .pipe(
      Effect.catch(() =>
        sandboxBridgeConfig.parse(ConfigProvider.fromEnv({ env: {} })).pipe(Effect.orDie)
      )
    )

export const loadSandboxBridgeConfig = (
  env: NodeJS.ProcessEnv = DEFAULT_BRIDGE_ENV
): SandboxBridgeConfig => Effect.runSync(loadSandboxBridgeConfigEffect(env))
