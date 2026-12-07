// Firm reason: 6 (Captures OA_SMOKE_* flags once in Electron main and strips them from process.env so child processes never recurse).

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
}

let capturedSmokeEnv: DesktopSmokeEnv | null = null

function readSmokeEnvFrom(env: NodeJS.ProcessEnv): DesktopSmokeEnv {
  const rawDir = env["OA_SMOKE_QWEN4_SCREENSHOT_DIR"]?.trim()
  const rawSwarmDir = env["OA_SMOKE_SWARM_SCREENSHOT_DIR"]?.trim()
  const rawTBenchVideo = env["OA_SMOKE_TBENCH_VIDEO_PATH"]?.trim()
  const rawTBenchTask = env["OA_SMOKE_TBENCH_TASK"]?.trim()
  const rawSplitHost = env["OA_SMOKE_SPLIT_HOST"]?.trim()
  return {
    exit: env["OA_SMOKE_EXIT"] === "1",
    subq: env["OA_SMOKE_SUBQ"] === "1",
    fireworks: env["OA_SMOKE_FIREWORKS"] === "1",
    ergoLocal: env["OA_SMOKE_ERGO_LOCAL"] === "1",
    qwen4Local: env["OA_SMOKE_QWEN4_LOCAL"] === "1",
    qwen4ScreenshotDir: rawDir && rawDir.length > 0 ? rawDir : undefined,
    swarmUi: env["OA_SMOKE_SWARM_UI"] === "1",
    swarmScreenshotDir: rawSwarmDir && rawSwarmDir.length > 0 ? rawSwarmDir : undefined,
    voice: env["OA_SMOKE_VOICE"] === "1",
    voiceCoding: env["OA_SMOKE_VOICE_CODING"] === "1",
    dictation: env["OA_SMOKE_DICTATION"] === "1",
    isolation: env["OA_SMOKE_ISOLATION"] === "1",
    agentQ: env["OA_SMOKE_AGENT_Q"] === "1",
    fastPath: env["OA_SMOKE_FASTPATH"] === "1",
    splitRouting: env["OA_SMOKE_SPLIT_ROUTING"] === "1",
    splitHost: rawSplitHost && rawSplitHost.length > 0 ? rawSplitHost : undefined,
    tbench: env["OA_SMOKE_TBENCH"] === "1",
    tbenchVideoPath: rawTBenchVideo && rawTBenchVideo.length > 0 ? rawTBenchVideo : undefined,
    tbenchTask: rawTBenchTask && rawTBenchTask.length > 0 ? rawTBenchTask : undefined
  }
}

/**
 * Snapshots all `OA_SMOKE_*` flags at Electron main startup and deletes every `OA_SMOKE_*`
 * variable from `env` (`process.env`) so child processes (`DetachedAgentRunnerClient`,
 * OpenCode workers, PTY shells) never inherit smoke flags and spawn recursive smoke runs.
 */
export function consumeDesktopSmokeEnv(env: NodeJS.ProcessEnv = process.env): DesktopSmokeEnv {
  if (env === process.env && capturedSmokeEnv !== null) {
    return capturedSmokeEnv
  }
  const snapshot = readSmokeEnvFrom(env)
  for (const key of Object.keys(env)) {
    if (key.startsWith("OA_SMOKE_")) {
      delete env[key]
    }
  }
  if (env === process.env) {
    capturedSmokeEnv = snapshot
  }
  return snapshot
}

export function getDesktopSmokeEnv(): DesktopSmokeEnv {
  if (capturedSmokeEnv !== null) {
    // Allow unit tests that mutate process.env["OA_SMOKE_*"] directly after import to override.
    if (process.env["OA_SMOKE_EXIT"] !== undefined) {
      return readSmokeEnvFrom(process.env)
    }
    return capturedSmokeEnv
  }
  return readSmokeEnvFrom(process.env)
}

export function isSmokeExitEnabled(): boolean {
  if (process.env["OA_SMOKE_EXIT"] !== undefined) {
    return process.env["OA_SMOKE_EXIT"] === "1"
  }
  return capturedSmokeEnv?.exit === true
}

export function resetSmokeEnvForTests(): void {
  capturedSmokeEnv = null
}
