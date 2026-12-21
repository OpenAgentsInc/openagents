// Firm reason: 6 (Typed Effect v4 Config & Config.Redacted parser for @openagentsinc/agent runtime environment #14544).
import * as Config from "effect/Config"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as ManagedRuntime from "effect/ManagedRuntime"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"

let _agentEnvRuntime: ManagedRuntime.ManagedRuntime<never, never> | undefined
const getAgentEnvRuntime = (): ManagedRuntime.ManagedRuntime<never, never> =>
  (_agentEnvRuntime ??= ManagedRuntime.make(Layer.empty))

export const agentEnvRuntime = {
  runSync: <A, E>(effect: Effect.Effect<A, E, never>): A => getAgentEnvRuntime().runSync(effect),
  runSyncExit: <A, E>(effect: Effect.Effect<A, E, never>) => getAgentEnvRuntime().runSyncExit(effect),
  runPromise: <A, E>(effect: Effect.Effect<A, E, never>, options?: { readonly signal?: AbortSignal | undefined }): Promise<A> =>
    getAgentEnvRuntime().runPromise(effect, options),
  runPromiseExit: <A, E>(effect: Effect.Effect<A, E, never>, options?: { readonly signal?: AbortSignal | undefined }) =>
    getAgentEnvRuntime().runPromiseExit(effect, options),
  runFork: <A, E>(effect: Effect.Effect<A, E, never>) => getAgentEnvRuntime().runFork(effect)
} as const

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

const flagEqualsOne = (name: string): Config.Config<boolean> =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Config.map((v) => v === "1")
  )

const toEnvRecord = (env: Readonly<Record<string, string | undefined>>): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") out[k] = v
  }
  return out
}

// ---------------------------------------------------------------------------
// Psionic Provider Plugin Env Config
// ---------------------------------------------------------------------------

export interface PsionicProviderEnvConfig {
  readonly qwen4Url: Option.Option<string>
  readonly ergoLocalUrl: Option.Option<string>
  readonly ergoUrl: Option.Option<string>
  readonly ergoApiKey: Option.Option<Redacted.Redacted<string>>
  readonly deterministic: boolean
}

export const psionicProviderEnvConfig: Config.Config<PsionicProviderEnvConfig> = Config.all({
  qwen4Url: optString("OA_PSIONIC_QWEN4_URL"),
  ergoLocalUrl: optString("OA_PSIONIC_ERGO_LOCAL_URL"),
  ergoUrl: optString("OA_PSIONIC_ERGO_URL"),
  ergoApiKey: optRedacted("OA_PSIONIC_ERGO_API_KEY"),
  deterministic: flagEqualsOne("OA_PSIONIC_DETERMINISTIC")
})

export const loadPsionicProviderEnvConfigEffect = (
  env: Readonly<Record<string, string | undefined>> = process.env
): Effect.Effect<PsionicProviderEnvConfig> =>
  psionicProviderEnvConfig
    .parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) }))
    .pipe(Effect.orDie)

export const loadPsionicProviderEnvConfig = (
  env: Readonly<Record<string, string | undefined>> = process.env
): PsionicProviderEnvConfig => agentEnvRuntime.runSync(loadPsionicProviderEnvConfigEffect(env))

// ---------------------------------------------------------------------------
// Terminal-Bench Container Runtime Env Config
// ---------------------------------------------------------------------------

export interface TBenchRuntimeEnvConfig {
  readonly path: string
  readonly dockerHost: Option.Option<string>
  readonly xdgRuntimeDir: Option.Option<string>
}

export const tbenchRuntimeEnvConfig: Config.Config<TBenchRuntimeEnvConfig> = Config.all({
  path: Config.String("PATH").pipe(Config.withDefault("")),
  dockerHost: optString("DOCKER_HOST"),
  xdgRuntimeDir: optString("XDG_RUNTIME_DIR")
})

export const loadTBenchRuntimeEnvConfigEffect = (
  env: Readonly<Record<string, string | undefined>> = process.env
): Effect.Effect<TBenchRuntimeEnvConfig> =>
  tbenchRuntimeEnvConfig
    .parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) }))
    .pipe(Effect.orDie)

export const loadTBenchRuntimeEnvConfig = (
  env: Readonly<Record<string, string | undefined>> = process.env
): TBenchRuntimeEnvConfig => agentEnvRuntime.runSync(loadTBenchRuntimeEnvConfigEffect(env))

export const readAgentEnvString = (name: string): string | undefined =>
  Option.getOrUndefined(
    agentEnvRuntime.runSync(optString(name).parse(ConfigProvider.fromEnv()).pipe(Effect.orDie))
  )

export const getAgentProcessEnv = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => env

export const buildAgentChildEnv = (
  overrides?: Readonly<Record<string, string | undefined>>,
  env: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv => ({
  ...env,
  ...overrides
})

// ---------------------------------------------------------------------------
// Sovereign Cloud & Spark Settlement Env Config
// ---------------------------------------------------------------------------

export interface SovereignCloudEnvConfig {
  readonly openagentsApiKey: Option.Option<Redacted.Redacted<string>>
  readonly openagentsToken: Option.Option<Redacted.Redacted<string>>
  readonly oaApiKey: Option.Option<Redacted.Redacted<string>>
  readonly openagentsOrigin: Option.Option<string>
}

export const sovereignCloudEnvConfig: Config.Config<SovereignCloudEnvConfig> = Config.all({
  openagentsApiKey: optRedacted("OPENAGENTS_API_KEY"),
  openagentsToken: optRedacted("OPENAGENTS_TOKEN"),
  oaApiKey: optRedacted("OA_API_KEY"),
  openagentsOrigin: optString("OPENAGENTS_ORIGIN")
})

export const loadSovereignCloudEnvConfig = (): SovereignCloudEnvConfig =>
  agentEnvRuntime.runSync(sovereignCloudEnvConfig.parse(ConfigProvider.fromEnv()).pipe(Effect.orDie))

export interface SparkRailEnvConfig {
  readonly breezApiKey: Option.Option<Redacted.Redacted<string>>
  readonly sparkApiKey: Option.Option<Redacted.Redacted<string>>
}

export const sparkRailEnvConfig: Config.Config<SparkRailEnvConfig> = Config.all({
  breezApiKey: optRedacted("BREEZ_API_KEY"),
  sparkApiKey: optRedacted("SPARK_API_KEY")
})

export const loadSparkRailEnvConfig = (): SparkRailEnvConfig =>
  agentEnvRuntime.runSync(sparkRailEnvConfig.parse(ConfigProvider.fromEnv()).pipe(Effect.orDie))
