// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Terminal-Bench streaming command runner & Docker environment helpers).
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, type FileSystem } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  buildAgentChildEnv,
  getAgentProcessEnv,
  loadTBenchRuntimeEnvConfig
} from "../agentEnvConfig.ts"
import { resolveExecutableOnSystem, resolveOpenAgentsHomeDir } from "./tbenchCatalog.ts"
import type { TBenchComposeCommandSpec } from "./tbenchTypes.ts"

export const fsExists = (fileSys: FileSystem.FileSystem, p: string): Effect.Effect<boolean> =>
  fileSys.exists(p).pipe(Effect.orElseSucceed(() => false))

export interface SpawnCommandResult {
  readonly exitCode: number
  readonly timedOut: boolean
  readonly stdout: string
  readonly stderr: string
  readonly combined: string
}

const ensureColimaSafeDockerConfigDir = (): string | null => {
  try {
    const userCfgPath = path.join(os.homedir(), ".docker", "config.json")
    if (!fs.existsSync(userCfgPath)) return null
    const raw = fs.readFileSync(userCfgPath, "utf8")
    if (!/"credsStore"\s*:\s*"desktop"/.test(raw)) return null
    const anonDir = path.join(resolveOpenAgentsHomeDir(), "tbench", "docker-config")
    const anonCfg = path.join(anonDir, "config.json")
    if (!fs.existsSync(anonCfg)) {
      fs.mkdirSync(anonDir, { recursive: true })
      fs.writeFileSync(anonCfg, "{}\n", "utf8")
    }
    return anonDir
  } catch {
    return null
  }
}

export const buildDockerEnv = (
  dockerHost: string | null,
  extraEnv?: Record<string, string>
): NodeJS.ProcessEnv => {
  const envCfg = loadTBenchRuntimeEnvConfig()
  const base: NodeJS.ProcessEnv = buildAgentChildEnv({
    PATH: [
      envCfg.path,
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      path.join(os.homedir(), ".local", "bin")
    ]
      .filter(Boolean)
      .join(":"),
    ...extraEnv
  })
  if (dockerHost && dockerHost.trim().length > 0) {
    const trimmedHost = dockerHost.trim()
    base["DOCKER_HOST"] = trimmedHost
    base["DOCKER_CONTEXT"] = "default"
    // Avoid hanging on `docker-credential-desktop` when Docker Desktop is stopped and Colima is active.
    if (trimmedHost.includes(".colima") && !base["DOCKER_CONFIG"]) {
      const safeDir = ensureColimaSafeDockerConfigDir()
      if (safeDir) {
        base["DOCKER_CONFIG"] = safeDir
      }
    }
    // Rootless Podman sockets paired with a `docker-container` buildx default builder silently
    // discard `docker build -t ...` outputs unless `--load` or `DOCKER_BUILDKIT=0` is set.
    if (trimmedHost.includes("podman") && !base["DOCKER_BUILDKIT"]) {
      base["DOCKER_BUILDKIT"] = "0"
    }
  }
  return base
}

const runStreamingCommandWithSignal = (
  options: {
    readonly bin: string
    readonly args: ReadonlyArray<string>
    readonly cwd?: string | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly stdinText?: string | undefined
    readonly timeoutMs: number
    readonly maxOutputChars?: number | undefined
    readonly onLine?: ((line: string) => void) | undefined
  },
  signal?: AbortSignal
): Promise<SpawnCommandResult> =>
  new Promise<SpawnCommandResult>((resolve) => {
    const maxChars = options.maxOutputChars ?? 32_000
    let stdout = ""
    let stderr = ""
    let combined = ""
    let lineBuf = ""
    let timedOut = false
    let settled = false

    const appendBounded = (prev: string, chunk: string): string => {
      const next = prev + chunk
      return next.length > maxChars ? next.slice(next.length - maxChars) : next
    }

    const flushLines = (chunk: string): void => {
      if (!options.onLine) return
      lineBuf += chunk
      const parts = lineBuf.split(/\r?\n|\r/)
      lineBuf = parts.pop() ?? ""
      for (const p of parts) {
        const clean = p.trim()
        if (clean.length > 0) options.onLine(clean)
      }
    }

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(options.bin, [...options.args], {
        cwd: options.cwd,
        ...(options.env !== undefined ? { env: options.env } : {}),
        stdio: ["pipe", "pipe", "pipe"]
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      resolve({
        exitCode: 127,
        timedOut: false,
        stdout: "",
        stderr: msg,
        combined: msg
      })
      return
    }

    let killEscalationTimer: ReturnType<typeof setTimeout> | undefined
    const timeoutTimer = setTimeout(
      () => {
        timedOut = true
        try {
          child.kill("SIGTERM")
        } catch (err) {
          recordNonFatalError("tbenchRuntime.killSigterm", err)
        }
        killEscalationTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL")
          } catch (err) {
            recordNonFatalError("tbenchRuntime.killSigkill", err)
          }
        }, 1_500)
        killEscalationTimer.unref?.()
      },
      Math.max(1_000, options.timeoutMs)
    )
    timeoutTimer.unref?.()

    const onAbort = (): void => {
      try {
        child.kill("SIGTERM")
      } catch (err) {
        recordNonFatalError("tbenchRuntime.interruptKill", err)
      }
    }
    if (signal) {
      if (signal.aborted) {
        onAbort()
      } else {
        signal.addEventListener("abort", onAbort, { once: true })
      }
    }

    const cleanup = (): void => {
      clearTimeout(timeoutTimer)
      if (killEscalationTimer !== undefined) clearTimeout(killEscalationTimer)
      signal?.removeEventListener("abort", onAbort)
      child.stdout?.off("data", onStdout)
      child.stderr?.off("data", onStderr)
      child.off("error", onError)
      child.off("close", onClose)
    }

    const onStdout = (buf: Buffer): void => {
      const text = buf.toString("utf8")
      stdout = appendBounded(stdout, text)
      combined = appendBounded(combined, text)
      flushLines(text)
    }
    const onStderr = (buf: Buffer): void => {
      const text = buf.toString("utf8")
      stderr = appendBounded(stderr, text)
      combined = appendBounded(combined, text)
      flushLines(text)
    }
    const finish = (code: number): void => {
      if (settled) return
      settled = true
      cleanup()
      if (lineBuf.trim().length > 0) {
        options.onLine?.(lineBuf.trim())
      }
      resolve({
        exitCode: code,
        timedOut,
        stdout,
        stderr,
        combined
      })
    }
    const onError = (err: Error): void => {
      stderr = appendBounded(stderr, `\n${err.message}`)
      combined = appendBounded(combined, `\n${err.message}`)
      finish(127)
    }
    const onClose = (code: number | null): void => {
      finish(typeof code === "number" ? code : timedOut ? 124 : 1)
    }

    child.stdout?.on("data", onStdout)
    child.stderr?.on("data", onStderr)
    child.on("error", onError)
    child.on("close", onClose)

    if (options.stdinText !== undefined) {
      child.stdin?.write(options.stdinText)
    }
    child.stdin?.end()
  })

export const runStreamingCommand = (options: {
  readonly bin: string
  readonly args: ReadonlyArray<string>
  readonly cwd?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly stdinText?: string | undefined
  readonly timeoutMs: number
  readonly maxOutputChars?: number | undefined
  readonly onLine?: ((line: string) => void) | undefined
}): Promise<SpawnCommandResult> => runStreamingCommandWithSignal(options)

export const runStreamingCommandEffect = (options: {
  readonly bin: string
  readonly args: ReadonlyArray<string>
  readonly cwd?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly stdinText?: string | undefined
  readonly timeoutMs: number
  readonly maxOutputChars?: number | undefined
  readonly onLine?: ((line: string) => void) | undefined
}): Effect.Effect<SpawnCommandResult> =>
  Effect.callback<SpawnCommandResult>((resume) => {
    const controller = new AbortController()
    void runStreamingCommandWithSignal(options, controller.signal).then((result) => {
      resume(Effect.succeed(result))
    })
    return Effect.sync(() => {
      controller.abort()
    })
  })

export type TBenchCommandRunner = typeof runStreamingCommand

export const resolveDockerBinary = (env?: NodeJS.ProcessEnv): string | null =>
  resolveExecutableOnSystem("docker", getAgentProcessEnv(env), [
    "/Applications/Docker.app/Contents/Resources/bin",
    path.join(os.homedir(), ".rd", "bin")
  ])

export const resolveDockerComposeBinary = (env?: NodeJS.ProcessEnv): string | null =>
  resolveExecutableOnSystem("docker-compose", getAgentProcessEnv(env), [
    "/Applications/Docker.app/Contents/Resources/bin",
    path.join(os.homedir(), ".rd", "bin")
  ])

/**
 * Detects whether `docker compose` (v2 plugin) or standalone `docker-compose` (v1)
 * is available for the active `DOCKER_HOST`.
 */
export const detectDockerComposeCommand = async (options: {
  readonly dockerBin: string
  readonly dockerHost: string | null
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly runCommand?: TBenchCommandRunner | undefined
  readonly resolveComposeBin?: ((env?: NodeJS.ProcessEnv) => string | null) | undefined
}): Promise<TBenchComposeCommandSpec | null> => {
  const runner = options.runCommand ?? runStreamingCommand
  const dockerEnv = buildDockerEnv(options.dockerHost)

  const v2Res = await runner({
    bin: options.dockerBin,
    args: ["compose", "version"],
    env: dockerEnv,
    timeoutMs: 5_000
  })
  if (v2Res.exitCode === 0) {
    return {
      bin: options.dockerBin,
      prefixArgs: ["compose"],
      version: "v2"
    }
  }

  const composeBin = (options.resolveComposeBin ?? resolveDockerComposeBinary)(options.env)
  if (composeBin) {
    const v1Res = await runner({
      bin: composeBin,
      args: ["version"],
      env: dockerEnv,
      timeoutMs: 5_000
    })
    if (v1Res.exitCode === 0) {
      return {
        bin: composeBin,
        prefixArgs: [],
        version: "v1"
      }
    }
  }

  return null
}
