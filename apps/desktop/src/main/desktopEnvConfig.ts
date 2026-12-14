// Firm reason: 6 (Typed Effect v4 Config & Config.Redacted parser for Electron main process environment #14523).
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

const flagEnabled = (name: string): Config.Config<boolean> =>
  optString(name).pipe(
    Config.map((o) => {
      const val = Option.getOrElse(o, () => "").toLowerCase()
      return val === "1" || val === "true"
    })
  )

const flagEqualsOne = (name: string): Config.Config<boolean> =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Config.map((v) => v === "1")
  )

export interface DesktopMainEnvConfig {
  readonly apiOrigin: Option.Option<string>
  readonly convexUrl: Option.Option<string>
  readonly webUrl: Option.Option<string>
  readonly dataDir: Option.Option<string>
  readonly skipPsionic: boolean
  readonly smokeExit: boolean
  readonly openrouterApiKey: Option.Option<Redacted.Redacted<string>>
  readonly geminiApiKey: Option.Option<Redacted.Redacted<string>>
  readonly openaiApiKey: Option.Option<Redacted.Redacted<string>>
  readonly anthropicApiKey: Option.Option<Redacted.Redacted<string>>
  readonly authToken: Option.Option<Redacted.Redacted<string>>
  readonly ergoApiKey: Option.Option<Redacted.Redacted<string>>
  readonly subqApiKey: Option.Option<Redacted.Redacted<string>>
  readonly subqBaseUrl: Option.Option<string>
}

export const desktopMainEnvConfig: Config.Config<DesktopMainEnvConfig> = Config.all({
  apiOrigin: optString("OA_API_ORIGIN"),
  convexUrl: optString("OA_CONVEX_URL"),
  webUrl: optString("OA_WEB_URL"),
  dataDir: optString("OA_DATA_DIR"),
  skipPsionic: flagEnabled("OA_SKIP_PSIONIC"),
  smokeExit: flagEnabled("OA_SMOKE_EXIT"),
  openrouterApiKey: optRedacted("OPENROUTER_API_KEY"),
  geminiApiKey: optRedacted("GEMINI_API_KEY"),
  openaiApiKey: optRedacted("OPENAI_API_KEY"),
  anthropicApiKey: optRedacted("ANTHROPIC_API_KEY"),
  authToken: optRedacted("OA_AUTH_TOKEN"),
  ergoApiKey: optRedacted("OA_PSIONIC_ERGO_API_KEY"),
  subqApiKey: optRedacted("SUBQ_API_KEY"),
  subqBaseUrl: optString("SUBQ_BASE_URL")
})

const toEnvRecord = (env: Readonly<Record<string, string | undefined>>): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") out[k] = v
  }
  return out
}

const DEFAULT_DESKTOP_ENV: NodeJS.ProcessEnv = process.env

export const runDesktopConfigSync = <A>(effect: Effect.Effect<A>): A => Effect.runSync(effect)

export const loadDesktopMainEnvConfigEffect = (
  env: Readonly<Record<string, string | undefined>> = DEFAULT_DESKTOP_ENV
): Effect.Effect<DesktopMainEnvConfig> =>
  desktopMainEnvConfig
    .parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) }))
    .pipe(Effect.orDie)

export const loadDesktopMainEnvConfig = (
  env: Readonly<Record<string, string | undefined>> = DEFAULT_DESKTOP_ENV
): DesktopMainEnvConfig => runDesktopConfigSync(loadDesktopMainEnvConfigEffect(env))

// ---------------------------------------------------------------------------
// Qwen4 Local Sidecar Env Config (#14544)
// ---------------------------------------------------------------------------

export interface Qwen4LocalEnvConfig {
  readonly url: Option.Option<string>
  readonly prefixCacheDir: Option.Option<string>
  readonly bin: Option.Option<string>
  readonly kernels: Option.Option<string>
  readonly modelPath: Option.Option<string>
  readonly modelDir: Option.Option<string>
  readonly mtpPath: Option.Option<string>
  readonly mmprojPath: Option.Option<string>
  readonly chatTemplateFile: Option.Option<string>
  readonly loraPath: Option.Option<string>
  readonly cacheDir: Option.Option<string>
  readonly repackCacheDir: Option.Option<string>
  readonly psionicMaxSlots: Option.Option<string>
}

export const qwen4LocalEnvConfig: Config.Config<Qwen4LocalEnvConfig> = Config.all({
  url: optString("OA_PSIONIC_QWEN4_URL"),
  prefixCacheDir: optString("QWEN4_PREFIX_CACHE_DIR"),
  bin: optString("OA_PSIONIC_QWEN4_BIN"),
  kernels: optString("OA_PSIONIC_QWEN4_KERNELS"),
  modelPath: optString("OA_PSIONIC_QWEN4_MODEL_PATH"),
  modelDir: optString("OA_PSIONIC_QWEN4_MODEL_DIR"),
  mtpPath: optString("OA_PSIONIC_QWEN4_MTP_PATH"),
  mmprojPath: optString("OA_PSIONIC_QWEN4_MMPROJ_PATH"),
  chatTemplateFile: optString("OA_PSIONIC_QWEN4_CHAT_TEMPLATE_FILE"),
  loraPath: optString("OA_PSIONIC_QWEN4_LORA_PATH"),
  cacheDir: optString("QWEN4_CACHE_DIR"),
  repackCacheDir: optString("QWEN4_REPACK_CACHE_DIR"),
  psionicMaxSlots: optString("PSIONIC_MAX_SLOTS")
})

export const loadQwen4LocalEnvConfigEffect = (
  env: Readonly<Record<string, string | undefined>> = DEFAULT_DESKTOP_ENV
): Effect.Effect<Qwen4LocalEnvConfig> =>
  qwen4LocalEnvConfig
    .parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) }))
    .pipe(Effect.orDie)

export const loadQwen4LocalEnvConfig = (
  env: Readonly<Record<string, string | undefined>> = DEFAULT_DESKTOP_ENV
): Qwen4LocalEnvConfig => runDesktopConfigSync(loadQwen4LocalEnvConfigEffect(env))

// ---------------------------------------------------------------------------
// Desktop Window Scheme Env Config (#14544)
// ---------------------------------------------------------------------------

export interface DesktopWindowSchemeEnvConfig {
  readonly channel: Option.Option<string>
  readonly electronRendererUrl: Option.Option<string>
  readonly webOrigin: Option.Option<string>
  readonly desktopOffline: boolean
  readonly desktopLiveWeb: boolean
  readonly cloudOrigin: Option.Option<string>
}

export const desktopWindowSchemeEnvConfig: Config.Config<DesktopWindowSchemeEnvConfig> = Config.all({
  channel: optString("OA_CHANNEL"),
  electronRendererUrl: optString("ELECTRON_RENDERER_URL"),
  webOrigin: optString("OA_WEB_ORIGIN"),
  desktopOffline: flagEqualsOne("OA_DESKTOP_OFFLINE"),
  desktopLiveWeb: flagEqualsOne("OA_DESKTOP_LIVE_WEB"),
  cloudOrigin: optString("OA_CLOUD_ORIGIN")
})

export const loadDesktopWindowSchemeEnvConfigEffect = (
  env: Readonly<Record<string, string | undefined>> = DEFAULT_DESKTOP_ENV
): Effect.Effect<DesktopWindowSchemeEnvConfig> =>
  desktopWindowSchemeEnvConfig
    .parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) }))
    .pipe(Effect.orDie)

export const loadDesktopWindowSchemeEnvConfig = (
  env: Readonly<Record<string, string | undefined>> = DEFAULT_DESKTOP_ENV
): DesktopWindowSchemeEnvConfig => runDesktopConfigSync(loadDesktopWindowSchemeEnvConfigEffect(env))

export const getDesktopProcessEnv = (
  env: NodeJS.ProcessEnv = DEFAULT_DESKTOP_ENV
): NodeJS.ProcessEnv => env
