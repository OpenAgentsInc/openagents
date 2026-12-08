// Firm reason: 6 (Typed Effect v4 Config parser for standalone desktop-host-bridge provider-turn env vars #14544).
import { Config, ConfigProvider, Effect, Option } from "effect"

const optString = (name: string): Config.Config<Option.Option<string>> =>
  Config.option(Config.String(name)).pipe(
    Config.map((opt) =>
      Option.flatMap(opt, (v) => {
        const t = v.trim()
        return t.length > 0 ? Option.some(t) : Option.none()
      })
    )
  )

const toEnvRecord = (env: Readonly<Record<string, string | undefined>>): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") out[k] = v
  }
  return out
}

export interface DesktopHostProviderTurnEnvConfig {
  readonly workerBin: string
  readonly claudeBin: string
  readonly codexBin: string
  readonly geminiBin: string
  readonly antigravityBin: string
  readonly acpBin: string
}

export const desktopHostProviderTurnEnvConfig: Config.Config<DesktopHostProviderTurnEnvConfig> =
  Config.all({
    workerBin: optString("OA_WORKER_BIN").pipe(
      Config.map((o) =>
        Option.getOrElse(o, () => "/Applications/OpenAgents.app/Contents/Resources/oa-worker")
      )
    ),
    claudeBin: optString("OA_CLAUDE_BIN").pipe(Config.map((o) => Option.getOrElse(o, () => "claude"))),
    codexBin: optString("OA_CODEX_BIN").pipe(Config.map((o) => Option.getOrElse(o, () => "codex"))),
    geminiBin: optString("OA_GEMINI_BIN").pipe(Config.map((o) => Option.getOrElse(o, () => "gemini"))),
    antigravityBin: optString("OA_ANTIGRAVITY_BIN").pipe(
      Config.map((o) => Option.getOrElse(o, () => "agy"))
    ),
    acpBin: optString("OA_ACP_BIN").pipe(Config.map((o) => Option.getOrElse(o, () => "")))
  })

export const loadDesktopHostProviderTurnEnvConfigEffect = (
  env: Readonly<Record<string, string | undefined>> = process.env
): Effect.Effect<DesktopHostProviderTurnEnvConfig> =>
  desktopHostProviderTurnEnvConfig
    .parse(ConfigProvider.fromEnv({ env: toEnvRecord(env) }))
    .pipe(Effect.orDie)

export const loadDesktopHostProviderTurnEnvConfig = (
  env: Readonly<Record<string, string | undefined>> = process.env
): DesktopHostProviderTurnEnvConfig =>
  Effect.runSync(loadDesktopHostProviderTurnEnvConfigEffect(env))

export const getDesktopHostBaseProcessEnv = (
  env: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv => env
