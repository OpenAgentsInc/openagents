// Firm reason: 6 (Typed Effect v4 Config & Config.Redacted parser for @openagentsinc/agent runtime environment #14544).
import { Config, ConfigProvider, Effect, Layer, ManagedRuntime, Option, Redacted } from "effect"

const agentEnvRuntime = ManagedRuntime.make(Layer.empty)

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
): PsionicProviderEnvConfig => Effect.runSync(loadPsionicProviderEnvConfigEffect(env))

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
): TBenchRuntimeEnvConfig => Effect.runSync(loadTBenchRuntimeEnvConfigEffect(env))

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
