// Firm reason: 6 (Captures OA_SMOKE_* flags once in Electron main via Effect Config and strips them from process.env so child processes never recurse #14523).
import { Config, ConfigProvider, Effect, Option } from "effect"
import { getDesktopProcessEnv, runDesktopConfigSync } from "../desktopEnvConfig.ts"

export interface DesktopSmokeEnv {
  readonly exit: boolean
  readonly subq: boolean
  readonly fireworks: boolean
  readonly ergoLocal: boolean
  readonly qwen4Local: boolean
  readonly qwen4ScreenshotDir: string | undefined
  readonly swarmUi: boolean
  readonly swarmScreenshotDir: string | undefined
  readonly voice: boolean
  readonly voiceCoding: boolean
  readonly dictation: boolean
  readonly isolation: boolean
  readonly agentQ: boolean
  readonly fastPath: boolean
  readonly splitRouting: boolean
  readonly splitHost: string | undefined
  readonly tbench: boolean
  readonly tbenchVideoPath: string | undefined
  readonly tbenchTask: string | undefined
  readonly surgicalLora: boolean
  readonly surgicalLoraScreenshotDir: string | undefined
  readonly surgicalLoraSourcePath: string | undefined
  readonly heliumCloud: boolean
}

let capturedSmokeEnv: DesktopSmokeEnv | null = null

const smokeFlag = (name: string): Config.Config<boolean> =>
  Config.option(Config.String(name)).pipe(Config.map((o) => Option.getOrElse(o, () => "") === "1"))

const smokeOptStr = (name: string): Config.Config<string | undefined> =>
  Config.option(Config.String(name)).pipe(
    Config.map((o) =>
      Option.match(o, {
        onNone: () => undefined,
        onSome: (v) => {
          const t = v.trim()
          return t.length > 0 ? t : undefined
        }
      })
    )
  )

const desktopSmokeEnvConfig: Config.Config<DesktopSmokeEnv> = Config.all({
  exit: smokeFlag("OA_SMOKE_EXIT"),
  subq: smokeFlag("OA_SMOKE_SUBQ"),
  fireworks: smokeFlag("OA_SMOKE_FIREWORKS"),
  ergoLocal: smokeFlag("OA_SMOKE_ERGO_LOCAL"),
  qwen4Local: smokeFlag("OA_SMOKE_QWEN4_LOCAL"),
  qwen4ScreenshotDir: smokeOptStr("OA_SMOKE_QWEN4_SCREENSHOT_DIR"),
  swarmUi: smokeFlag("OA_SMOKE_SWARM_UI"),
  swarmScreenshotDir: smokeOptStr("OA_SMOKE_SWARM_SCREENSHOT_DIR"),
  voice: smokeFlag("OA_SMOKE_VOICE"),
  voiceCoding: smokeFlag("OA_SMOKE_VOICE_CODING"),
  dictation: smokeFlag("OA_SMOKE_DICTATION"),
  isolation: smokeFlag("OA_SMOKE_ISOLATION"),
  agentQ: smokeFlag("OA_SMOKE_AGENT_Q"),
  fastPath: smokeFlag("OA_SMOKE_FASTPATH"),
  splitRouting: smokeFlag("OA_SMOKE_SPLIT_ROUTING"),
  splitHost: smokeOptStr("OA_SMOKE_SPLIT_HOST"),
  tbench: smokeFlag("OA_SMOKE_TBENCH"),
  tbenchVideoPath: smokeOptStr("OA_SMOKE_TBENCH_VIDEO_PATH"),
  tbenchTask: smokeOptStr("OA_SMOKE_TBENCH_TASK"),
  surgicalLora: smokeFlag("OA_SMOKE_SURGICAL_LORA"),
  surgicalLoraScreenshotDir: smokeOptStr("OA_SMOKE_SURGICAL_LORA_SCREENSHOT_DIR"),
  surgicalLoraSourcePath: smokeOptStr("OA_SMOKE_SURGICAL_LORA_SOURCE_PATH"),
  heliumCloud: smokeFlag("OA_SMOKE_HELIUM_CLOUD")
})

function readSmokeEnvFrom(env: NodeJS.ProcessEnv): DesktopSmokeEnv {
  const record: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") record[k] = v
  }
  return runDesktopConfigSync(
    desktopSmokeEnvConfig.parse(ConfigProvider.fromEnv({ env: record })).pipe(Effect.orDie)
  )
}

/**
 * Snapshots all `OA_SMOKE_*` flags at Electron main startup and deletes every `OA_SMOKE_*`
 * variable from `env` (`process.env`) so child processes (`DetachedAgentRunnerClient`,
 * OpenCode workers, PTY shells) never inherit smoke flags and spawn recursive smoke runs.
 */
export function consumeDesktopSmokeEnv(
  env: NodeJS.ProcessEnv = getDesktopProcessEnv()
): DesktopSmokeEnv {
  const hostEnv = getDesktopProcessEnv()
  if (env === hostEnv && capturedSmokeEnv !== null) {
    return capturedSmokeEnv
  }
  const snapshot = readSmokeEnvFrom(env)
  for (const key of Object.keys(env)) {
    if (key.startsWith("OA_SMOKE_")) {
      delete env[key]
    }
  }
  if (env === hostEnv) {
    capturedSmokeEnv = snapshot
  }
  return snapshot
}

export function getDesktopSmokeEnv(): DesktopSmokeEnv {
  const hostEnv = getDesktopProcessEnv()
  if (capturedSmokeEnv !== null) {
    // Allow unit tests that mutate process.env["OA_SMOKE_*"] directly after import to override.
    if (hostEnv["OA_SMOKE_EXIT"] !== undefined) {
      return readSmokeEnvFrom(hostEnv)
    }
    return capturedSmokeEnv
  }
  return readSmokeEnvFrom(hostEnv)
}

export function isSmokeExitEnabled(): boolean {
  const hostEnv = getDesktopProcessEnv()
  if (hostEnv["OA_SMOKE_EXIT"] !== undefined) {
    return hostEnv["OA_SMOKE_EXIT"] === "1"
  }
  return capturedSmokeEnv?.exit === true
}

export function resetSmokeEnvForTests(): void {
  capturedSmokeEnv = null
}
