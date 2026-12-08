// Firm reason: 6 (Typed Effect v4 Config & Config.Redacted parser for GameBuilder World Host server #14523).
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

export interface GameBuilderServerEnvConfig {
  readonly port: number
  readonly host: string
  readonly databaseUrl: Option.Option<Redacted.Redacted<string>>
  readonly ticketSecret: Redacted.Redacted<string>
  readonly contentPackFile: Option.Option<string>
  readonly contentPackJson: Option.Option<string>
  readonly worldTitle: Option.Option<string>
  readonly defaultSeed: Option.Option<string>
  readonly botAssetLabel: Option.Option<string>
  readonly botGlbFile: Option.Option<string>
  readonly staticDir: Option.Option<string>
  readonly gcsBucket: Option.Option<string>
  readonly gcsLocalDir: Option.Option<string>
}

export const gameBuilderServerEnvConfig: Config.Config<GameBuilderServerEnvConfig> = Config.all({
  port: Config.option(Config.Int("PORT")).pipe(Config.map((o) => Option.getOrElse(o, () => 8080))),
  host: optString("HOST").pipe(Config.map((o) => Option.getOrElse(o, () => "0.0.0.0"))),
  databaseUrl: optRedacted("DATABASE_URL"),
  ticketSecret: optRedacted("TICKET_SECRET").pipe(
    Config.map((o) => Option.getOrElse(o, () => Redacted.make("gamebuilder-dev-secret")))
  ),
  contentPackFile: optString("CONTENT_PACK_FILE"),
  contentPackJson: optString("CONTENT_PACK_JSON"),
  worldTitle: optString("WORLD_TITLE"),
  defaultSeed: optString("DEFAULT_SEED"),
  botAssetLabel: optString("BOT_ASSET_LABEL"),
  botGlbFile: optString("BOT_GLB_FILE"),
  staticDir: optString("STATIC_DIR"),
  gcsBucket: optString("GCS_BUCKET"),
  gcsLocalDir: optString("GCS_LOCAL_DIR")
})

const toEnvRecord = (env: NodeJS.ProcessEnv): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") out[k] = v
  }
  return out
}

export const loadGameBuilderServerConfigEffect = (
  env: NodeJS.ProcessEnv = process.env
): Effect.Effect<GameBuilderServerEnvConfig> =>
  gameBuilderServerEnvConfig
    .parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) }))
    .pipe(
      Effect.orElseSucceed(() =>
        Effect.runSync(gameBuilderServerEnvConfig.parse(ConfigProvider.fromEnv({ env: {} })))
      )
    )

export const loadGameBuilderServerConfig = (
  env: NodeJS.ProcessEnv = process.env
): GameBuilderServerEnvConfig => Effect.runSync(loadGameBuilderServerConfigEffect(env))
