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
  authToken: optRedacted("OA_AUTH_TOKEN")
})

const toEnvRecord = (env: NodeJS.ProcessEnv): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") out[k] = v
  }
  return out
}

export const loadDesktopMainEnvConfigEffect = (
  env: NodeJS.ProcessEnv = process.env
): Effect.Effect<DesktopMainEnvConfig> =>
  desktopMainEnvConfig
    .parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) }))
    .pipe(Effect.orDie)

export const loadDesktopMainEnvConfig = (
  env: NodeJS.ProcessEnv = process.env
): DesktopMainEnvConfig => Effect.runSync(loadDesktopMainEnvConfigEffect(env))
