// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Terminal-Bench Docker/Colima container lifecycle, Step-0 workspace sync & clean snapshot verifier).
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ByteSize, Duration, Effect, Fiber, FileSystem, Layer, Option, Path, PlatformError } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { NodePathLayer, NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import {
  detectComposeVncEndpoint,
  parseDockerComposeServices,
  resolveExecutableOnSystem,
  resolveOpenAgentsHomeDir
} from "./tbenchCatalog.ts"
import {
  buildAgentChildEnv,
  getAgentProcessEnv,
  loadTBenchRuntimeEnvConfig,
  loadTBenchRuntimeEnvConfigEffect
} from "../agentEnvConfig.ts"
import type {
  TBenchActiveContainerSession,
  TBenchArtifactSpec,
  TBenchComposeCommandSpec,
  TBenchComposeServiceStatus,
  TBenchProgressCallbacks,
  TBenchRuntimeInfo,
  TBenchTaskDescriptor,
  TBenchTestCriterionResult,
  TBenchVerificationResult
} from "./tbenchTypes.ts"

const toSyncFsError = (method: string, pathOrDescriptor: string, cause: unknown): PlatformError.PlatformError =>
  PlatformError.systemError({
    _tag: (cause as { readonly code?: string } | null)?.code === "ENOENT" ? "NotFound" : "Unknown",
    module: "FileSystem",
    method,
    pathOrDescriptor,
    description: cause instanceof Error ? cause.message : String(cause),
    cause
  })

const syncStatOrNull = (p: string): fs.Stats | null => {
  try {
    return fs.statSync(p)
  } catch {
    return null
  }
}

const syncNodeFileSystem: FileSystem.FileSystem = FileSystem.makeNoop({
  exists: (p) => Effect.sync(() => syncStatOrNull(p) !== null),
  stat: (p) =>
    Effect.suspend(() => {
      const st = syncStatOrNull(p)
      if (!st) return Effect.fail(toSyncFsError("stat", p, new Error(`ENOENT: ${p}`)))
      const type: FileSystem.File.Type = st.isDirectory()
        ? "Directory"
        : st.isSymbolicLink()
          ? "SymbolicLink"
          : "File"
      return Effect.succeed({
        type,
        mtime: Option.some(new Date(st.mtimeMs)),
        atime: Option.some(new Date(st.atimeMs)),
        birthtime: Option.some(new Date(st.birthtimeMs)),
        dev: 0n,
        ino: Option.none(),
        mode: st.mode,
        nlink: Option.some(BigInt(st.nlink)),
        uid: Option.none(),
        gid: Option.none(),
        rdev: Option.none(),
        size: ByteSize.bytes(st.size),
        blksize: Option.none(),
        blocks: Option.none()
      })
    }),
  readDirectory: (p) =>
    Effect.try({
      try: () => fs.readdirSync(p),
      catch: (cause) => toSyncFsError("readDirectory", p, cause)
    })
})

const SyncCompatPersistenceLayer: Layer.Layer<FileSystem.FileSystem | Path.Path> = Layer.mergeAll(
  Layer.succeed(FileSystem.FileSystem, syncNodeFileSystem),
  NodePathLayer
)

const fsExists = (fileSys: FileSystem.FileSystem, p: string): Effect.Effect<boolean> =>
  fileSys.exists(p).pipe(Effect.orElseSucceed(() => false))

const runWithNodeFs = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>
): Promise<A> => Effect.runPromise(effect.pipe(Effect.provide(NodePersistenceLayer)))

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

const buildDockerEnv = (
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
  }
  return base
}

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
  Effect.gen(function* () {
    const maxChars = options.maxOutputChars ?? 32_000
    let stdout = ""
    let stderr = ""
    let combined = ""
    let lineBuf = ""
    let timedOut = false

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
      return {
        exitCode: 127,
        timedOut: false,
        stdout: "",
        stderr: msg,
        combined: msg
      }
    }

    const timeoutFiber = yield* Effect.forkChild(
      Effect.sleep(Duration.millis(Math.max(1_000, options.timeoutMs))).pipe(
        Effect.andThen(
          Effect.sync(() => {
            timedOut = true
            try {
              child.kill("SIGTERM")
            } catch (err) {
              recordNonFatalError("tbenchRuntime.killSigterm", err)
            }
          })
        ),
        Effect.andThen(Effect.sleep(Duration.millis(1_500))),
        Effect.andThen(
          Effect.sync(() => {
            try {
              child.kill("SIGKILL")
            } catch (err) {
              recordNonFatalError("tbenchRuntime.killSigkill", err)
            }
          })
        )
      )
    )

    return yield* Effect.callback<SpawnCommandResult>((resume) => {
      let settled = false
      const cleanup = (): void => {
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
        resume(
          Effect.succeed({
            exitCode: code,
            timedOut,
            stdout,
            stderr,
            combined
          })
        )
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

      return Effect.sync(() => {
        settled = true
        cleanup()
        try {
          child.kill("SIGTERM")
        } catch (err) {
          recordNonFatalError("tbenchRuntime.interruptKill", err)
        }
      })
    }).pipe(Effect.ensuring(Fiber.interrupt(timeoutFiber)))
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
}): Promise<SpawnCommandResult> => Effect.runPromise(runStreamingCommandEffect(options))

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

export interface TBenchComposeEnvOptions {
  readonly task: Pick<TBenchTaskDescriptor, "slug" | "taskDir" | "cpus" | "memoryMb">
  readonly projectName: string
  readonly imageTag: string
  readonly containerName: string
  readonly trialDir: string
  readonly containerLogsPath?: string | undefined
  readonly taskLogsPath?: string | undefined
  readonly agentLogsPath?: string | undefined
  readonly verifierLogsPath?: string | undefined
}

/**
 * Builds the Harbor / Terminal-Bench 4.1 variable substitution map written to a
 * per-trial `.env` file and passed to `docker compose --env-file`.
 */
export const buildTBenchComposeEnvVars = (
  options: TBenchComposeEnvOptions
): Readonly<Record<string, string>> => {
  const taskLogsPath = options.taskLogsPath ?? path.join(options.trialDir, "logs")
  const agentLogsPath = options.agentLogsPath ?? path.join(taskLogsPath, "agent")
  const verifierLogsPath = options.verifierLogsPath ?? path.join(taskLogsPath, "verifier")
  return {
    COMPOSE_PROJECT_NAME: options.projectName,
    T_BENCH_TASK_DOCKER_CLIENT_IMAGE_NAME: options.imageTag,
    T_BENCH_TASK_DOCKER_CLIENT_CONTAINER_NAME: options.containerName,
    T_BENCH_TASK_DOCKER_NAME_PREFIX: options.projectName,
    T_BENCH_CONTAINER_LOGS_PATH: options.containerLogsPath ?? "/logs",
    T_BENCH_TASK_LOGS_PATH: taskLogsPath,
    T_BENCH_CONTAINER_AGENT_LOGS_PATH: "/logs/agent",
    T_BENCH_TASK_AGENT_LOGS_PATH: agentLogsPath,
    T_BENCH_CONTAINER_VERIFIER_LOGS_PATH: "/logs/verifier",
    T_BENCH_TASK_VERIFIER_LOGS_PATH: verifierLogsPath,
    T_BENCH_TEST_DIR: "/tests",
    HARBOR_TASK_DIR: options.task.taskDir,
    HARBOR_ENVIRONMENT_DIR: path.join(options.task.taskDir, "environment"),
    HARBOR_TRIAL_DIR: options.trialDir,
    HARBOR_MAIN_IMAGE: options.imageTag,
    HARBOR_CPUS: String(options.task.cpus),
    HARBOR_MEMORY_MB: String(options.task.memoryMb)
  }
}

export const formatDotEnvFile = (vars: Readonly<Record<string, string>>): string =>
  Object.entries(vars)
    .map(([key, value]) => {
      const cleanVal = value.replace(/\r?\n/g, " ")
      const needsQuotes = /[\s#"'`$]/.test(cleanVal)
      const encoded = needsQuotes
        ? `"${cleanVal.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
        : cleanVal
      return `${key}=${encoded}`
    })
    .join("\n") + "\n"

/**
 * Generates Harbor's base `docker-compose.yaml` overlay merged underneath the task's
 * `environment/docker-compose.yaml` (`-f <base> -f <taskCompose>`).
 *
 * Supplies default `image` / `build` (when the task compose omits them for `main`) and
 * default `command: ["sh", "-c", "sleep infinity"]` so images without a CMD stay alive
 * while Dockerfile `ENTRYPOINT` scripts or task-specified `command:` overrides still run.
 */
export const buildHarborBaseComposeYaml = (options: {
  readonly primaryService: string
  readonly taskSlug: string
  readonly projectName: string
  readonly conversationId: string
  readonly envDir: string
  readonly hasEnvironmentDockerfile: boolean
  readonly primaryHasBuildInTaskCompose: boolean
  readonly primaryHasImageInTaskCompose: boolean
  readonly usePrebuiltImageOnly?: boolean | undefined
}): string => {
  const lines: Array<string> = [
    "services:",
    `  ${options.primaryService}:`
  ]
  if (!options.primaryHasImageInTaskCompose) {
    lines.push("    image: ${T_BENCH_TASK_DOCKER_CLIENT_IMAGE_NAME}")
  }
  if (
    !options.primaryHasBuildInTaskCompose &&
    !options.primaryHasImageInTaskCompose &&
    options.hasEnvironmentDockerfile &&
    !options.usePrebuiltImageOnly
  ) {
    lines.push("    build:")
    lines.push(`      context: ${JSON.stringify(options.envDir)}`)
    lines.push('      dockerfile: "Dockerfile"')
  }
  lines.push('    command: ["sh", "-c", "sleep infinity"]')
  lines.push("    labels:")
  lines.push('      openagents.tbench: "1"')
  lines.push(`      openagents.task: ${JSON.stringify(options.taskSlug)}`)
  lines.push(`      openagents.project: ${JSON.stringify(options.projectName)}`)
  lines.push(`      openagents.conversation: ${JSON.stringify(options.conversationId || "default")}`)
  return `${lines.join("\n")}\n`
}

export interface ComposeInvocationBaseOptions {
  readonly composeCommand: TBenchComposeCommandSpec
  readonly projectName: string
  readonly projectDir?: string | undefined
  readonly envFilePath?: string | undefined
  readonly composeFiles: ReadonlyArray<string>
}

export const buildComposeCommonArgs = (options: ComposeInvocationBaseOptions): Array<string> => {
  const args: Array<string> = [
    ...options.composeCommand.prefixArgs,
    "-p",
    options.projectName
  ]
  if (options.projectDir && options.projectDir.trim().length > 0) {
    args.push("--project-directory", options.projectDir)
  }
  if (options.envFilePath && options.envFilePath.trim().length > 0) {
    args.push("--env-file", options.envFilePath)
  }
  for (const file of options.composeFiles) {
    if (file && file.trim().length > 0) {
      args.push("-f", file)
    }
  }
  return args
}

export const buildComposeUpArgs = (
  options: ComposeInvocationBaseOptions & {
    readonly build?: boolean | undefined
    readonly wait?: boolean | undefined
    readonly waitTimeoutSec?: number | undefined
    readonly forceRecreate?: boolean | undefined
  }
): Array<string> => {
  const args = [...buildComposeCommonArgs(options), "up", "-d"]
  if (options.build !== false) {
    args.push("--build")
  }
  if (options.forceRecreate) {
    args.push("--force-recreate")
  }
  if (options.wait && options.composeCommand.version === "v2") {
    args.push("--wait")
    if (options.waitTimeoutSec && options.waitTimeoutSec > 0) {
      args.push("--wait-timeout", String(Math.round(options.waitTimeoutSec)))
    }
  }
  return args
}

export const buildComposeDownArgs = (
  options: ComposeInvocationBaseOptions & {
    readonly timeoutSec?: number | undefined
  }
): Array<string> => [
  ...buildComposeCommonArgs(options),
  "down",
  "-v",
  "--remove-orphans",
  "--timeout",
  String(Math.max(1, Math.round(options.timeoutSec ?? 10)))
]

export const buildComposePsArgs = (
  options: ComposeInvocationBaseOptions & {
    readonly service?: string | undefined
    readonly quiet?: boolean | undefined
    readonly formatJson?: boolean | undefined
  }
): Array<string> => {
  const args = [...buildComposeCommonArgs(options), "ps"]
  if (options.quiet) {
    args.push("-q")
  } else if (options.formatJson && options.composeCommand.version === "v2") {
    args.push("--format", "json")
  }
  if (options.service && options.service.trim().length > 0) {
    args.push(options.service.trim())
  }
  return args
}

export const buildComposeLogsArgs = (
  options: ComposeInvocationBaseOptions & {
    readonly service: string
    readonly tail?: number | undefined
    readonly since?: string | undefined
  }
): Array<string> => {
  const tail = Math.max(1, Math.min(1_000, Math.round(options.tail ?? 80)))
  const args = [
    ...buildComposeCommonArgs(options),
    "logs",
    "--no-color",
    "--tail",
    String(tail)
  ]
  if (options.since && options.since.trim().length > 0) {
    args.push("--since", options.since.trim())
  }
  args.push(options.service.trim())
  return args
}

const normalizeComposePsRecord = (rec: Record<string, unknown>): TBenchComposeServiceStatus | null => {
  const service =
    typeof rec["Service"] === "string"
      ? rec["Service"].trim()
      : typeof rec["service"] === "string"
        ? rec["service"].trim()
        : ""
  if (!service) return null
  const idRaw = rec["ID"] ?? rec["Id"] ?? rec["id"]
  const nameRaw = rec["Name"] ?? rec["Names"] ?? rec["name"]
  const stateRaw = rec["State"] ?? rec["state"] ?? rec["Status"] ?? "unknown"
  const healthRaw = rec["Health"] ?? rec["health"]
  const portsRaw = rec["Ports"] ?? rec["Publishers"] ?? rec["ports"]
  let portsStr: string | undefined
  if (typeof portsRaw === "string" && portsRaw.trim().length > 0) {
    portsStr = portsRaw.trim()
  } else if (Array.isArray(portsRaw) && portsRaw.length > 0) {
    const formatted = portsRaw
      .map((p) => {
        if (typeof p === "string") return p
        if (typeof p === "object" && p !== null) {
          const pr = p as Record<string, unknown>
          const target = pr["TargetPort"] ?? pr["target"]
          const pub = pr["PublishedPort"] ?? pr["published"]
          const proto = pr["Protocol"] ?? "tcp"
          if (pub && Number(pub) > 0 && target) return `${pub}->${target}/${proto}`
          if (target) return `${target}/${proto}`
        }
        return ""
      })
      .filter(Boolean)
    if (formatted.length > 0) portsStr = formatted.join(", ")
  }
  const health =
    typeof healthRaw === "string" && healthRaw.trim().length > 0
      ? healthRaw.trim().toLowerCase()
      : undefined
  return {
    service,
    ...(typeof idRaw === "string" && idRaw.trim().length > 0 ? { containerId: idRaw.trim().slice(0, 12) } : {}),
    ...(typeof nameRaw === "string" && nameRaw.trim().length > 0 ? { name: nameRaw.trim() } : {}),
    state: String(stateRaw).trim().toLowerCase() || "unknown",
    ...(health ? { health } : {}),
    ...(portsStr ? { ports: portsStr } : {})
  }
}

/**
 * Parses `docker compose ps --format json` (both Compose v2.21+ NDJSON and v2.0-v2.20 JSON arrays)
 * as well as legacy `docker-compose ps` text output.
 */
export const parseComposePsOutput = (rawOutput: string): ReadonlyArray<TBenchComposeServiceStatus> => {
  const trimmed = rawOutput.trim()
  if (trimmed.length === 0) return []

  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
          .map(normalizeComposePsRecord)
          .filter((s): s is TBenchComposeServiceStatus => s !== null)
      }
    } catch {
      // fall through to line-by-line parsing
    }
  }

  const out: Array<TBenchComposeServiceStatus> = []
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim()
    if (!clean) continue
    if (clean.startsWith("{")) {
      try {
        const parsed = JSON.parse(clean) as Record<string, unknown>
        const normalized = normalizeComposePsRecord(parsed)
        if (normalized) out.push(normalized)
      } catch {
        // ignore malformed json line
      }
    }
  }
  if (out.length > 0) return out

  // Fallback for compose v1 text table (`Name   Command   State   Ports`)
  const lines = trimmed.split(/\r?\n/)
  const sepIdx = lines.findIndex((l) => /^-{3,}/.test(l.trim()))
  const bodyLines = sepIdx >= 0 ? lines.slice(sepIdx + 1) : lines.slice(1)
  for (const line of bodyLines) {
    const cols = line.trim().split(/\s{2,}/)
    if (cols.length < 3) continue
    const rawName = cols[0] ?? ""
    const stateCol = cols[2] ?? "unknown"
    const portsCol = cols[3]
    const svcMatch = rawName.match(/_([a-z0-9_.-]+)_\d+$/i) ?? rawName.match(/-([a-z0-9_.-]+)-\d+$/i)
    const service = svcMatch?.[1] ?? rawName
    const healthMatch = stateCol.match(/\((healthy|unhealthy|starting)\)/i)
    out.push({
      service,
      name: rawName,
      state: stateCol.toLowerCase().includes("up") ? "running" : stateCol.toLowerCase(),
      ...(healthMatch?.[1] ? { health: healthMatch[1].toLowerCase() } : {}),
      ...(portsCol && portsCol.trim().length > 0 ? { ports: portsCol.trim() } : {})
    })
  }
  return out
}

export const parseDockerSizeToBytes = (rawSize: string): number => {
  const m = rawSize.trim().match(/^(\d+(?:\.\d+)?)\s*([KMGT]?i?B|B)\b/i)
  if (!m) return 0
  const val = Number(m[1])
  if (!Number.isFinite(val) || val < 0) return 0
  const unit = (m[2] ?? "B").toUpperCase()
  const mult: Record<string, number> = {
    B: 1,
    KB: 1_000,
    KIB: 1_024,
    MB: 1_000_000,
    MIB: 1_048_576,
    GB: 1_000_000_000,
    GIB: 1_073_741_824,
    TB: 1_000_000_000_000,
    TIB: 1_099_511_627_776
  }
  return Math.round(val * (mult[unit] ?? 1))
}

export const DEFAULT_DOCKER_RECLAIMABLE_THRESHOLD_BYTES = 4 * 1_073_741_824 // 4 GiB
export const DEFAULT_DOCKER_FOOTPRINT_THRESHOLD_BYTES = 14 * 1_073_741_824 // 14 GiB

export interface DockerDiskHeadroomResult {
  readonly checked: boolean
  readonly pruned: boolean
  readonly totalBytes: number
  readonly reclaimableBytes: number
  readonly prunedImages: ReadonlyArray<string>
}

/**
 * Checks Docker daemon disk footprint via `docker system df --format "{{json .}}"`
 * before compose builds and automatically prunes stale `oa-tbench/*` images, stopped
 * tbench containers, and dangling build cache when above threshold.
 */
export const ensureDockerDiskHeadroom = async (options: {
  readonly runtime: Pick<TBenchRuntimeInfo, "dockerBin" | "dockerHost">
  readonly keepImageTag?: string | undefined
  readonly reclaimableThresholdBytes?: number | undefined
  readonly totalThresholdBytes?: number | undefined
  readonly progress?: TBenchProgressCallbacks | undefined
  readonly stepId?: string | undefined
  readonly runCommand?: TBenchCommandRunner | undefined
}): Promise<DockerDiskHeadroomResult> => {
  const runner = options.runCommand ?? runStreamingCommand
  const env = buildDockerEnv(options.runtime.dockerHost)
  const dfRes = await runner({
    bin: options.runtime.dockerBin,
    args: ["system", "df", "--format", "{{json .}}"],
    env,
    timeoutMs: 8_000
  })
  if (dfRes.exitCode !== 0 || dfRes.timedOut) {
    return { checked: false, pruned: false, totalBytes: 0, reclaimableBytes: 0, prunedImages: [] }
  }

  let totalBytes = 0
  let reclaimableBytes = 0
  for (const line of dfRes.stdout.split(/\r?\n/)) {
    const clean = line.trim()
    if (!clean.startsWith("{")) continue
    try {
      const rec = JSON.parse(clean) as Record<string, unknown>
      const type = typeof rec["Type"] === "string" ? rec["Type"].toLowerCase() : ""
      if (type === "images" || type === "build cache") {
        totalBytes += parseDockerSizeToBytes(String(rec["Size"] ?? "0B"))
        reclaimableBytes += parseDockerSizeToBytes(String(rec["Reclaimable"] ?? "0B"))
      }
    } catch {
      // ignore unparseable df line
    }
  }

  const reclaimThreshold = options.reclaimableThresholdBytes ?? DEFAULT_DOCKER_RECLAIMABLE_THRESHOLD_BYTES
  const totalThreshold = options.totalThresholdBytes ?? DEFAULT_DOCKER_FOOTPRINT_THRESHOLD_BYTES
  if (reclaimableBytes < reclaimThreshold && totalBytes < totalThreshold) {
    return { checked: true, pruned: false, totalBytes, reclaimableBytes, prunedImages: [] }
  }

  options.progress?.onStatus?.(
    "Pruning stale Terminal-Bench Docker cache…",
    `${(reclaimableBytes / 1_073_741_824).toFixed(1)} GB reclaimable`
  )
  if (options.stepId) {
    options.progress?.onStepOutput?.(
      options.stepId,
      `[disk-hygiene] Docker footprint ${(totalBytes / 1_073_741_824).toFixed(1)} GB (${(reclaimableBytes / 1_073_741_824).toFixed(1)} GB reclaimable) — pruning dangling build cache & stale oa-tbench/* images…`
    )
  }

  await runner({
    bin: options.runtime.dockerBin,
    args: ["container", "prune", "-f", "--filter", "label=openagents.tbench=1"],
    env,
    timeoutMs: 15_000
  })

  const imgListRes = await runner({
    bin: options.runtime.dockerBin,
    args: ["images", "--format", "{{.Repository}}:{{.Tag}}"],
    env,
    timeoutMs: 8_000
  })
  const prunedImages: Array<string> = []
  if (imgListRes.exitCode === 0) {
    const staleTags = imgListRes.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(
        (tag) =>
          tag.length > 0 &&
          !tag.endsWith(":<none>") &&
          tag !== options.keepImageTag &&
          (tag.startsWith("oa-tbench-snap/") ||
            tag.startsWith("oa-tbench-verifier/") ||
            tag.startsWith("oa-tbench/"))
      )
    if (staleTags.length > 0) {
      const rmiRes = await runner({
        bin: options.runtime.dockerBin,
        args: ["rmi", "-f", ...staleTags],
        env,
        timeoutMs: 25_000
      })
      if (rmiRes.exitCode === 0) {
        prunedImages.push(...staleTags)
      }
    }
  }

  await runner({
    bin: options.runtime.dockerBin,
    args: ["builder", "prune", "-f"],
    env,
    timeoutMs: 30_000
  })

  return {
    checked: true,
    pruned: true,
    totalBytes,
    reclaimableBytes,
    prunedImages
  }
}

export const inspectComposeServices = async (options: {
  readonly runtime: Pick<TBenchRuntimeInfo, "dockerBin" | "dockerHost" | "composeCommand">
  readonly projectName: string
  readonly composeFiles: ReadonlyArray<string>
  readonly projectDir?: string | undefined
  readonly envFilePath?: string | undefined
  readonly runCommand?: TBenchCommandRunner | undefined
}): Promise<ReadonlyArray<TBenchComposeServiceStatus>> => {
  const runner = options.runCommand ?? runStreamingCommand
  const composeCommand =
    options.runtime.composeCommand ??
    (await detectDockerComposeCommand({
      dockerBin: options.runtime.dockerBin,
      dockerHost: options.runtime.dockerHost,
      runCommand: runner
    }))
  if (!composeCommand) return []
  const args = buildComposePsArgs({
    composeCommand,
    projectName: options.projectName,
    projectDir: options.projectDir,
    envFilePath: options.envFilePath,
    composeFiles: options.composeFiles,
    formatJson: true
  })
  const res = await runner({
    bin: composeCommand.bin,
    args,
    env: buildDockerEnv(options.runtime.dockerHost),
    timeoutMs: 10_000
  })
  if (res.exitCode !== 0 || res.timedOut) return []
  return parseComposePsOutput(res.stdout)
}

export const COMPOSE_LOGS_MAX_CHARS = 12_288

export const readComposeServiceLogs = async (options: {
  readonly runtime: Pick<TBenchRuntimeInfo, "dockerBin" | "dockerHost" | "composeCommand">
  readonly projectName: string
  readonly composeFiles: ReadonlyArray<string>
  readonly projectDir?: string | undefined
  readonly envFilePath?: string | undefined
  readonly service: string
  readonly tail?: number | undefined
  readonly since?: string | undefined
  readonly maxChars?: number | undefined
  readonly runCommand?: TBenchCommandRunner | undefined
}): Promise<{ readonly ok: boolean; readonly exitCode: number; readonly output: string; readonly truncated: boolean }> => {
  const runner = options.runCommand ?? runStreamingCommand
  const composeCommand =
    options.runtime.composeCommand ??
    (await detectDockerComposeCommand({
      dockerBin: options.runtime.dockerBin,
      dockerHost: options.runtime.dockerHost,
      runCommand: runner
    }))
  if (!composeCommand) {
    return {
      ok: false,
      exitCode: 127,
      output: "Docker Compose CLI (`docker compose` or `docker-compose`) is not installed.",
      truncated: false
    }
  }
  const args = buildComposeLogsArgs({
    composeCommand,
    projectName: options.projectName,
    projectDir: options.projectDir,
    envFilePath: options.envFilePath,
    composeFiles: options.composeFiles,
    service: options.service,
    tail: options.tail,
    since: options.since
  })
  const res = await runner({
    bin: composeCommand.bin,
    args,
    env: buildDockerEnv(options.runtime.dockerHost),
    timeoutMs: 10_000
  })
  const maxChars = options.maxChars ?? COMPOSE_LOGS_MAX_CHARS
  const raw = res.combined.trimEnd()
  const truncated = raw.length > maxChars
  const output = truncated
    ? `[truncated to last ${maxChars} chars]\n${raw.slice(raw.length - maxChars)}`
    : raw
  return {
    ok: !res.timedOut && res.exitCode === 0,
    exitCode: res.exitCode,
    output,
    truncated
  }
}

const resolveColimaBinary = (env?: NodeJS.ProcessEnv): string | null =>
  resolveExecutableOnSystem("colima", getAgentProcessEnv(env))

export interface DockerSocketCandidate {
  readonly host: string | null
  readonly label: string
}

/**
 * Dynamically discovers candidate Docker-compatible Unix sockets across macOS and Linux
 * without any user-specific hardcoded profile names:
 * - `$DOCKER_HOST` override
 * - Docker Desktop (`~/.docker/run/docker.sock`)
 * - OrbStack (`~/.orbstack/run/docker.sock`)
 * - Rancher Desktop (`~/.rd/docker.sock`)
 * - Rootless Docker / Podman (`$XDG_RUNTIME_DIR/docker.sock`, `$XDG_RUNTIME_DIR/podman/podman.sock`)
 * - Standard system socket (`/var/run/docker.sock`)
 * - Any Colima profile under `~/.colima/<profile>/docker.sock` (`default` & `openagents` first)
 * - Any Lima instance under `~/.lima/<instance>/sock/docker.sock`
 * - Default `docker` CLI context (`host: null`)
 */
const listVisibleSubdirsEffect = (
  dir: string,
  errorLabel: string
): Effect.Effect<Array<string>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const stOpt = yield* fileSys.stat(dir).pipe(Effect.option)
    if (Option.isNone(stOpt) || stOpt.value.type !== "Directory") return []
    const namesOpt = yield* fileSys.readDirectory(dir).pipe(
      Effect.tapError((err) => Effect.sync(() => recordNonFatalError(errorLabel, err, dir))),
      Effect.option
    )
    if (Option.isNone(namesOpt)) return []
    const out: Array<string> = []
    for (const name of namesOpt.value) {
      if (name.startsWith(".") || name.startsWith("_")) continue
      const childSt = yield* fileSys.stat(pathSvc.join(dir, name)).pipe(Effect.option)
      if (Option.isSome(childSt) && childSt.value.type === "Directory") {
        out.push(name)
      }
    }
    return out
  })

export const discoverDockerSocketCandidatesEffect = (
  homeDir = os.homedir(),
  env?: NodeJS.ProcessEnv
): Effect.Effect<ReadonlyArray<DockerSocketCandidate>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const pathSvc = yield* Path.Path
    const envCfg = yield* loadTBenchRuntimeEnvConfigEffect(env)
    const candidates: Array<DockerSocketCandidate> = []
    const seenHosts = new Set<string>()

    const pushHost = (host: string | null, label: string): void => {
      const key = host ?? "__default_context__"
      if (seenHosts.has(key)) return
      seenHosts.add(key)
      candidates.push({ host, label })
    }

    if (Option.isSome(envCfg.dockerHost)) {
      pushHost(envCfg.dockerHost.value, `env DOCKER_HOST (${envCfg.dockerHost.value})`)
    }

    pushHost(`unix://${pathSvc.join(homeDir, ".docker", "run", "docker.sock")}`, "Docker Desktop")
    pushHost(`unix://${pathSvc.join(homeDir, ".orbstack", "run", "docker.sock")}`, "OrbStack")
    pushHost(`unix://${pathSvc.join(homeDir, ".rd", "docker.sock")}`, "Rancher Desktop")

    if (Option.isSome(envCfg.xdgRuntimeDir)) {
      pushHost(`unix://${pathSvc.join(envCfg.xdgRuntimeDir.value, "docker.sock")}`, "Rootless Docker")
      pushHost(`unix://${pathSvc.join(envCfg.xdgRuntimeDir.value, "podman", "podman.sock")}`, "Podman")
    }
    pushHost("unix:///var/run/docker.sock", "System Docker (/var/run/docker.sock)")

    const colimaRoot = pathSvc.join(homeDir, ".colima")
    const colimaEntries = yield* listVisibleSubdirsEffect(
      colimaRoot,
      "tbenchRuntime.discoverColimaSockets"
    )
    const rankProfile = (name: string): number =>
      name === "default" ? 0 : name === "openagents" ? 1 : 2
    colimaEntries.sort((a, b) => rankProfile(a) - rankProfile(b) || a.localeCompare(b))
    for (const profile of colimaEntries) {
      pushHost(`unix://${pathSvc.join(colimaRoot, profile, "docker.sock")}`, `Colima (${profile})`)
    }

    const limaRoot = pathSvc.join(homeDir, ".lima")
    const limaEntries = (yield* listVisibleSubdirsEffect(
      limaRoot,
      "tbenchRuntime.discoverLimaSockets"
    )).sort((a, b) => a.localeCompare(b))
    for (const inst of limaEntries) {
      pushHost(`unix://${pathSvc.join(limaRoot, inst, "sock", "docker.sock")}`, `Lima (${inst})`)
    }

    pushHost(null, "default docker context")
    return candidates
  })

export const discoverDockerSocketCandidates = (
  homeDir = os.homedir(),
  env?: NodeJS.ProcessEnv
): ReadonlyArray<DockerSocketCandidate> =>
  Effect.runSync(
    discoverDockerSocketCandidatesEffect(homeDir, env).pipe(
      Effect.provide(SyncCompatPersistenceLayer)
    )
  )

export const discoverColimaBootProfileEffect = (
  homeDir = os.homedir()
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const colimaRoot = pathSvc.join(homeDir, ".colima")
    const dirs = yield* listVisibleSubdirsEffect(
      colimaRoot,
      "tbenchRuntime.discoverColimaBootProfile"
    )
    const profiles: Array<string> = []
    for (const name of dirs) {
      if (
        (yield* fsExists(fileSys, pathSvc.join(colimaRoot, name, "colima.yaml"))) ||
        (yield* fsExists(fileSys, pathSvc.join(colimaRoot, name, "docker.sock")))
      ) {
        profiles.push(name)
      }
    }
    if (profiles.includes("default")) return "default"
    if (profiles.includes("openagents")) return "openagents"
    profiles.sort((a, b) => a.localeCompare(b))
    if (profiles.length > 0) return profiles[0]!
    return "default"
  })

export const discoverColimaBootProfile = (homeDir = os.homedir()): string =>
  Effect.runSync(
    discoverColimaBootProfileEffect(homeDir).pipe(Effect.provide(SyncCompatPersistenceLayer))
  )

export class TBenchGpuRequiredError extends Error {
  readonly code = "skipped_gpu_required" as const
  readonly taskSlug: string
  readonly requiredGpus: number
  readonly gpuTypes: ReadonlyArray<string>

  constructor(task: Pick<TBenchTaskDescriptor, "slug" | "gpus" | "gpuTypes">) {
    const types = task.gpuTypes.length > 0 ? ` (${task.gpuTypes.join(", ")})` : ""
    super(
      `Task "${task.slug}" requires ${task.gpus} GPU(s)${types}, but the active Docker runtime has no NVIDIA GPU passthrough (status: skipped_gpu_required). Route to a CUDA host (e.g., coderos-4080 or GCP L4/H100 worker).`
    )
    this.name = "TBenchGpuRequiredError"
    this.taskSlug = task.slug
    this.requiredGpus = task.gpus
    this.gpuTypes = task.gpuTypes
  }
}

const probeDockerDaemon = async (
  dockerBin: string,
  dockerHost: string | null,
  endpointLabel: string
): Promise<TBenchRuntimeInfo | null> => {
  const env = buildDockerEnv(dockerHost)
  const res = await runStreamingCommand({
    bin: dockerBin,
    args: ["version", "--format", "{{.Server.Version}}|{{.Server.Os}}/{{.Server.Arch}}"],
    env,
    timeoutMs: 6_000
  })
  if (res.exitCode !== 0) return null
  const firstLine = res.stdout.trim().split(/\r?\n/)[0]?.trim() ?? ""
  if (firstLine.length === 0) return null
  const [serverVersion = "unknown", osArch = "linux"] = firstLine.split("|")
  if (!serverVersion || serverVersion.trim().length === 0) return null

  let hasNvidiaGpu = false
  if (process.platform === "linux") {
    const infoRes = await runStreamingCommand({
      bin: dockerBin,
      args: ["info", "--format", "{{json .Runtimes}}"],
      env,
      timeoutMs: 4_000
    })
    if (infoRes.exitCode === 0 && /"nvidia"/i.test(infoRes.stdout)) {
      hasNvidiaGpu = true
    }
  }

  return {
    dockerBin,
    dockerHost,
    endpointLabel,
    serverVersion: serverVersion.trim(),
    osArch: osArch.trim(),
    startedColimaProfile: null,
    hasNvidiaGpu
  }
}

/**
 * Resolves a live Docker-compatible container runtime on macOS/Linux.
 * Automatically probes `$DOCKER_HOST`, Docker Desktop, OrbStack, Rancher Desktop,
 * `/var/run/docker.sock`, and any discovered Colima/Lima profile sockets, and boots
 * Colima automatically when stopped.
 */
export const ensureTBenchContainerRuntime = async (
  progress?: TBenchProgressCallbacks,
  homeDir = os.homedir(),
  env?: NodeJS.ProcessEnv
): Promise<TBenchRuntimeInfo> => {
  const stepId = "tbench-runtime"
  progress?.onStatus?.("Checking container runtime…", "Probing Docker / OrbStack / Colima sockets")
  progress?.onStepStart?.(stepId, "[tbench 2/5] Verify container runtime")

  const dockerBin = resolveDockerBinary(env)
  if (!dockerBin) {
    const errText =
      "Docker CLI not found on PATH. Install Docker Desktop, OrbStack, or Colima (`brew install docker colima` on macOS, or `docker.io` on Linux) to run Terminal-Bench containers."
    progress?.onStepFinish?.(stepId, {
      commandLabel: "[tbench 2/5] Verify container runtime",
      exitCode: 1,
      output: errText
    })
    throw new Error(errText)
  }

  const socketCandidates = await runWithNodeFs(discoverDockerSocketCandidatesEffect(homeDir, env))

  for (const cand of socketCandidates) {
    if (cand.host?.startsWith("unix://")) {
      const sockPath = cand.host.slice("unix://".length)
      const exists = await runWithNodeFs(
        Effect.gen(function*() {
          const fileSys = yield* FileSystem.FileSystem
          return yield* fileSys.exists(sockPath)
        })
      )
      if (!exists) continue
    }
    const live = await probeDockerDaemon(dockerBin, cand.host, cand.label)
    if (live) {
      const summary = `Runtime ready: ${live.endpointLabel} · Docker ${live.serverVersion} (${live.osArch})`
      progress?.onStepFinish?.(stepId, {
        commandLabel: "[tbench 2/5] Verify container runtime",
        exitCode: 0,
        output: summary
      })
      return live
    }
  }

  // No running daemon found — check if Colima can be auto-started!
  const colimaBin = resolveColimaBinary(env)
  if (colimaBin) {
    const chosenProfile = await runWithNodeFs(discoverColimaBootProfileEffect(homeDir))
    progress?.onStatus?.(
      `Starting Colima (${chosenProfile})…`,
      "Booting Linux container VM for Terminal-Bench"
    )
    const bootRes = await runStreamingCommand({
      bin: colimaBin,
      args: chosenProfile === "default" ? ["start"] : ["start", chosenProfile],
      env: buildDockerEnv(null),
      timeoutMs: 120_000,
      onLine: (line) => {
        progress?.onStepOutput?.(stepId, line)
        progress?.onStatus?.(`Starting Colima (${chosenProfile})…`, line.slice(0, 110))
      }
    })
    const sockPath = path.join(homeDir, ".colima", chosenProfile, "docker.sock")
    const colimaHost = `unix://${sockPath}`
    const sockExists =
      bootRes.exitCode === 0 &&
      (await runWithNodeFs(
        Effect.gen(function*() {
          const fileSys = yield* FileSystem.FileSystem
          return yield* fileSys.exists(sockPath)
        })
      ))
    if (sockExists) {
      const live = await probeDockerDaemon(dockerBin, colimaHost, `Colima (${chosenProfile})`)
      if (live) {
        const booted: TBenchRuntimeInfo = {
          ...live,
          startedColimaProfile: chosenProfile
        }
        const summary = `Auto-started Colima (${chosenProfile}) · Docker ${booted.serverVersion} (${booted.osArch})\n${bootRes.combined.trim().slice(-900)}`
        progress?.onStepFinish?.(stepId, {
          commandLabel: `[tbench 2/5] Start Colima (${chosenProfile})`,
          exitCode: 0,
          output: summary
        })
        return booted
      }
    }
    const failMsg = `Failed to start container runtime via \`colima start${chosenProfile === "default" ? "" : ` ${chosenProfile}`}\` (exit ${bootRes.exitCode}):\n${bootRes.combined.trim().slice(-1200)}`
    progress?.onStepFinish?.(stepId, {
      commandLabel: `[tbench 2/5] Start Colima (${chosenProfile})`,
      exitCode: bootRes.exitCode || 1,
      timedOut: bootRes.timedOut,
      output: failMsg
    })
    throw new Error(failMsg)
  }

  const noDaemonMsg =
    "No running Docker daemon found (checked Docker Desktop, OrbStack, and Colima). Start Docker Desktop / OrbStack / Colima and re-run `/tbench`."
  progress?.onStepFinish?.(stepId, {
    commandLabel: "[tbench 2/5] Verify container runtime",
    exitCode: 1,
    output: noDaemonMsg
  })
  throw new Error(noDaemonMsg)
}

export const computeDirectoryHash12Effect = (
  dirPath: string
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function*() {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const hash = crypto.createHash("sha256")
    const walk = (
      cur: string
    ): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
      Effect.gen(function*() {
        const names = [...(yield* fileSys.readDirectory(cur))].sort((a, b) => a.localeCompare(b))
        for (const name of names) {
          const full = pathSvc.join(cur, name)
          const rel = pathSvc.relative(dirPath, full)
          hash.update(rel)
          const st = yield* fileSys.stat(full)
          if (st.type === "Directory") {
            yield* walk(full)
          } else if (st.type === "File") {
            hash.update(yield* fileSys.readFile(full))
          }
        }
      })
    yield* walk(dirPath)
    return hash.digest("hex").slice(0, 12)
  })

const imageExistsLocally = async (
  runtime: TBenchRuntimeInfo,
  imageTag: string
): Promise<string | null> => {
  const res = await runStreamingCommand({
    bin: runtime.dockerBin,
    args: ["image", "inspect", "--format", "{{.Id}} ({{.Architecture}})", imageTag],
    env: buildDockerEnv(runtime.dockerHost),
    timeoutMs: 8_000
  })
  return res.exitCode === 0 ? res.stdout.trim() : null
}

const isDockerDiskExhaustionError = (output: string): boolean =>
  /no space left on device|ENOSPC|invalid signature|Could not create temporary file/i.test(output)

const reclaimDockerBuildDiskSpace = async (
  dockerBin: string,
  env: NodeJS.ProcessEnv,
  progress?: TBenchProgressCallbacks,
  stepId?: string,
  label = "task"
): Promise<void> => {
  progress?.onStatus?.(`Reclaiming Docker disk space (${label})…`)
  if (stepId) {
    progress?.onStepOutput?.(
      stepId,
      "Disk full (ENOSPC) — pruning stopped containers, unused images, and build cache before retry…"
    )
  }
  for (const args of [
    ["container", "prune", "-f"],
    ["image", "prune", "-a", "-f"],
    ["builder", "prune", "-a", "-f"]
  ]) {
    await runStreamingCommand({
      bin: dockerBin,
      args,
      env,
      timeoutMs: 45_000
    })
  }
}

export const ensureTBenchTaskImage = async (options: {
  readonly task: TBenchTaskDescriptor
  readonly runtime: TBenchRuntimeInfo
  readonly rebuild?: boolean | undefined
  readonly pullImage?: boolean | undefined
  readonly progress?: TBenchProgressCallbacks | undefined
  readonly runCommand?: TBenchCommandRunner | undefined
}): Promise<{ readonly imageTag: string; readonly source: "cached" | "pulled" | "built" }> => {
  const { task, runtime, progress } = options
  const runner = options.runCommand ?? runStreamingCommand
  const stepId = "tbench-image"
  const envDir = path.join(task.taskDir, "environment")
  const localHash =
    task.hasEnvironmentDockerfile || Boolean(task.composeFilePath)
      ? await runWithNodeFs(computeDirectoryHash12Effect(envDir))
      : "prebuilt"
  const builtTag = `oa-tbench/${task.slug}:${localHash}`

  // Multi-container docker-compose tasks build all services together via `docker compose up -d --build`
  // during container boot so custom service Dockerfiles (e.g. `Dockerfile.agent`, sidecars) and `.env`
  // substitutions are honored in one pass.
  if (task.composeFilePath) {
    const svcCount = task.composeServices?.length ?? 1
    const targetTag = task.dockerImage ?? builtTag
    const label = `[tbench 3/5] Prepare docker-compose stack (${svcCount} service${svcCount === 1 ? "" : "s"})`
    progress?.onStatus?.(`Preparing docker-compose stack (${task.slug})…`, `${svcCount} services`)
    progress?.onStepStart?.(stepId, label)
    const cachedRes = await runner({
      bin: runtime.dockerBin,
      args: ["image", "inspect", "--format", "{{.Id}} ({{.Architecture}})", targetTag],
      env: buildDockerEnv(runtime.dockerHost),
      timeoutMs: 8_000
    })
    const isCached = !options.rebuild && cachedRes.exitCode === 0 && cachedRes.stdout.trim().length > 0
    progress?.onStepFinish?.(stepId, {
      commandLabel: label,
      exitCode: 0,
      output: [
        `Compose manifest: ${path.basename(task.composeFilePath)}`,
        `Primary service: ${task.primaryService ?? "main"}`,
        `Services (${svcCount}): ${(task.composeServices ?? [task.primaryService ?? "main"]).join(", ")}`,
        `Main image tag: ${targetTag} (${isCached ? "cached" : "will build via docker compose"})`
      ].join("\n")
    })
    return { imageTag: targetTag, source: isCached ? "cached" : "built" }
  }

  const arPrefix = process.env["OA_TBENCH_AR_PREFIX"]?.trim().replace(/\/+$/, "") || ""
  const arEnvTag = arPrefix.length > 0 ? `${arPrefix}/env-${task.slug}:v4.1.0` : null

  // 0. Check pre-baked GCP Artifact Registry image when OA_TBENCH_AR_PREFIX is configured (unless `--rebuild`).
  if (arEnvTag && !options.rebuild) {
    const cachedAr = await imageExistsLocally(runtime, arEnvTag)
    if (cachedAr) {
      progress?.onStepStart?.(stepId, `[tbench 3/5] Cached pre-baked image ${arEnvTag}`)
      progress?.onStepFinish?.(stepId, {
        commandLabel: `[tbench 3/5] Cached pre-baked image ${arEnvTag}`,
        exitCode: 0,
        output: `Using warm pre-baked image ${arEnvTag}\nDigest: ${cachedAr}`
      })
      return { imageTag: arEnvTag, source: "cached" }
    }
    const arPullLabel = `[tbench 3/5] docker pull ${arEnvTag}`
    progress?.onStatus?.(`Pulling pre-baked image ${arEnvTag}…`, task.suiteLabel)
    progress?.onStepStart?.(stepId, arPullLabel)
    const arPull = await runStreamingCommand({
      bin: runtime.dockerBin,
      args: ["pull", arEnvTag],
      env: buildDockerEnv(runtime.dockerHost),
      timeoutMs: task.buildTimeoutSec * 1000,
      onLine: (line) => progress?.onStepOutput?.(stepId, line)
    })
    if (arPull.exitCode === 0) {
      progress?.onStepFinish?.(stepId, {
        commandLabel: arPullLabel,
        exitCode: 0,
        output: arPull.combined.trim().slice(-1200) || `Pulled ${arEnvTag}`
      })
      return { imageTag: arEnvTag, source: "pulled" }
    }
  }

  // 1. Check cached prebuilt image or cached local build first (unless `--rebuild` was passed).
  if (!options.rebuild) {
    if (task.dockerImage) {
      const cachedPrebuilt = await imageExistsLocally(runtime, task.dockerImage)
      if (cachedPrebuilt) {
        progress?.onStepStart?.(stepId, `[tbench 3/5] Inspect cached image ${task.dockerImage}`)
        progress?.onStepFinish?.(stepId, {
          commandLabel: `[tbench 3/5] Cached image ${task.dockerImage}`,
          exitCode: 0,
          output: `Using warm cached image ${task.dockerImage}\nDigest: ${cachedPrebuilt}`
        })
        return { imageTag: task.dockerImage, source: "cached" }
      }
    }
    const cachedBuilt = await imageExistsLocally(runtime, builtTag)
    if (cachedBuilt) {
      progress?.onStepStart?.(stepId, `[tbench 3/5] Inspect cached image ${builtTag}`)
      progress?.onStepFinish?.(stepId, {
        commandLabel: `[tbench 3/5] Cached image ${builtTag}`,
        exitCode: 0,
        output: `Using warm cached image ${builtTag}\nDigest: ${cachedBuilt}`
      })
      return { imageTag: builtTag, source: "cached" }
    }
  }

  // 2. Match upstream Harbor behavior: when `task.toml` declares `docker_image` (and `--rebuild` was NOT passed),
  //    prefer pulling `docker_image` (or reusing a locally cached sibling tag of the same repository) before
  //    attempting a cold `Dockerfile` build.
  if (task.dockerImage && !options.rebuild) {
    const repoPrefix = task.dockerImage.split(":")[0] ?? ""
    if (repoPrefix.length > 0 && !options.pullImage) {
      const siblingRes = await runStreamingCommand({
        bin: runtime.dockerBin,
        args: ["images", "--format", "{{.Repository}}:{{.Tag}}", repoPrefix],
        env: buildDockerEnv(runtime.dockerHost),
        timeoutMs: 6_000
      })
      const siblingTag = siblingRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => s.length > 0 && !s.endsWith(":<none>"))
      if (siblingTag) {
        progress?.onStepStart?.(stepId, `[tbench 3/5] Cached image ${siblingTag}`)
        progress?.onStepFinish?.(stepId, {
          commandLabel: `[tbench 3/5] Cached image ${siblingTag}`,
          exitCode: 0,
          output: `Using warm cached Terminal-Bench image ${siblingTag} (requested ${task.dockerImage})`
        })
        return { imageTag: siblingTag, source: "cached" }
      }
    }

    const label = `[tbench 3/5] docker pull ${task.dockerImage}`
    progress?.onStatus?.(`Pulling task image ${task.dockerImage}…`, task.suiteLabel)
    progress?.onStepStart?.(stepId, label)
    const pullRes = await runStreamingCommand({
      bin: runtime.dockerBin,
      args: ["pull", task.dockerImage],
      env: buildDockerEnv(runtime.dockerHost),
      timeoutMs: task.buildTimeoutSec * 1000,
      onLine: (line) => {
        progress?.onStepOutput?.(stepId, line)
        progress?.onStatus?.(`Pulling ${task.dockerImage}…`, line.slice(0, 110))
      }
    })
    if (pullRes.exitCode === 0) {
      progress?.onStepFinish?.(stepId, {
        commandLabel: label,
        exitCode: 0,
        output: pullRes.combined.trim().slice(-2000) || `Pulled ${task.dockerImage}`
      })
      return { imageTag: task.dockerImage, source: "pulled" }
    }
    if (!task.hasEnvironmentDockerfile) {
      progress?.onStepFinish?.(stepId, {
        commandLabel: label,
        exitCode: pullRes.exitCode || 1,
        timedOut: pullRes.timedOut,
        output: pullRes.combined.trim().slice(-2000)
      })
      throw new Error(`Failed to pull image ${task.dockerImage}: ${pullRes.combined.trim().slice(-600)}`)
    }
  }

  if (!task.hasEnvironmentDockerfile) {
    throw new Error(`Task ${task.slug} has neither a local environment/Dockerfile nor a pullable docker_image.`)
  }

  const buildLabel = `[tbench 3/5] docker build -t ${builtTag} environment/`
  progress?.onStatus?.(`Building task container ${builtTag}…`, `${task.suiteLabel} · ${task.category}`)
  progress?.onStepStart?.(stepId, buildLabel)
  const dockerEnv = buildDockerEnv(runtime.dockerHost)
  const runTaskBuild = () =>
    runStreamingCommand({
      bin: runtime.dockerBin,
      args: ["build", "-t", builtTag, envDir],
      env: dockerEnv,
      timeoutMs: task.buildTimeoutSec * 1000,
      onLine: (line) => {
        progress?.onStepOutput?.(stepId, line)
        progress?.onStatus?.(`Building ${task.slug} container…`, line.slice(0, 110))
      }
    })
  let buildRes = await runTaskBuild()
  if (buildRes.exitCode !== 0 && isDockerDiskExhaustionError(buildRes.combined)) {
    await reclaimDockerBuildDiskSpace(runtime.dockerBin, dockerEnv, progress, stepId, task.slug)
    buildRes = await runTaskBuild()
  }
  progress?.onStepFinish?.(stepId, {
    commandLabel: buildLabel,
    exitCode: buildRes.exitCode,
    timedOut: buildRes.timedOut,
    output: buildRes.combined.trim().slice(-2500)
  })
  if (buildRes.exitCode !== 0) {
    throw new Error(
      `Container image build failed for ${task.slug} (exit ${buildRes.exitCode}):\n${buildRes.combined.trim().slice(-900)}`
    )
  }
  return { imageTag: builtTag, source: "built" }
}

const sanitizeDockerToken = (raw: string): string =>
  raw
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28) || "default"

const teardownComposeProject = async (options: {
  readonly runtime: Pick<TBenchRuntimeInfo, "dockerBin" | "dockerHost" | "composeCommand">
  readonly composeProjectName: string
  readonly composeFilePath?: string | undefined
  readonly composeBaseFilePath?: string | undefined
  readonly composeEnvFilePath?: string | undefined
  readonly timeoutSec?: number | undefined
  readonly runCommand?: TBenchCommandRunner | undefined
}): Promise<void> => {
  const runner = options.runCommand ?? runStreamingCommand
  const env = buildDockerEnv(options.runtime.dockerHost)
  const composeCommand =
    options.runtime.composeCommand ??
    (await detectDockerComposeCommand({
      dockerBin: options.runtime.dockerBin,
      dockerHost: options.runtime.dockerHost,
      runCommand: runner
    }))
  const composeFiles = [options.composeBaseFilePath, options.composeFilePath].filter(
    (f): f is string => Boolean(f && f.trim().length > 0 && fs.existsSync(f))
  )
  const projectDir = options.composeFilePath ? path.dirname(options.composeFilePath) : undefined
  let downSucceeded = false

  if (composeCommand) {
    const downArgs = buildComposeDownArgs({
      composeCommand,
      projectName: options.composeProjectName,
      projectDir,
      envFilePath:
        options.composeEnvFilePath && fs.existsSync(options.composeEnvFilePath)
          ? options.composeEnvFilePath
          : undefined,
      composeFiles,
      timeoutSec: options.timeoutSec ?? 10
    })
    const downRes = await runner({
      bin: composeCommand.bin,
      args: downArgs,
      env,
      timeoutMs: 30_000
    }).catch((err) => {
      recordNonFatalError("tbenchRuntime.composeDown", err, options.composeProjectName)
      return { exitCode: 1, timedOut: false, stdout: "", stderr: String(err), combined: String(err) }
    })
    downSucceeded = downRes.exitCode === 0 && !downRes.timedOut
  }

  // Belt-and-suspenders cleanup if `docker compose down` failed or CLI was unavailable:
  // force-remove any containers labeled with this compose project and prune the default network.
  if (!downSucceeded) {
    const psRes = await runner({
      bin: options.runtime.dockerBin,
      args: [
        "ps",
        "-aq",
        "--filter",
        `label=com.docker.compose.project=${options.composeProjectName}`
      ],
      env,
      timeoutMs: 8_000
    }).catch(() => ({ exitCode: 1, timedOut: false, stdout: "", stderr: "", combined: "" }))
    const leftoverIds = psRes.stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (leftoverIds.length > 0) {
      await runner({
        bin: options.runtime.dockerBin,
        args: ["rm", "-f", "-v", ...leftoverIds],
        env,
        timeoutMs: 15_000
      }).catch((err) => {
        recordNonFatalError("tbenchRuntime.composeFallbackRm", err, options.composeProjectName)
      })
    }
    await runner({
      bin: options.runtime.dockerBin,
      args: ["network", "rm", `${options.composeProjectName}_default`],
      env,
      timeoutMs: 8_000
    }).catch(() => undefined)
  }
}

export const stopTBenchContainerSession = async (
  session: Pick<
    TBenchActiveContainerSession,
    | "containerName"
    | "runtime"
    | "trialDir"
    | "composeProjectName"
    | "composeFilePath"
    | "composeBaseFilePath"
    | "composeEnvFilePath"
  >,
  options?: {
    readonly cleanupTrialDir?: boolean | undefined
    readonly runCommand?: TBenchCommandRunner | undefined
  }
): Promise<void> => {
  const runner = options?.runCommand ?? runStreamingCommand
  if (session.composeProjectName && session.composeProjectName.trim().length > 0) {
    await teardownComposeProject({
      runtime: session.runtime,
      composeProjectName: session.composeProjectName,
      composeFilePath: session.composeFilePath,
      composeBaseFilePath: session.composeBaseFilePath,
      composeEnvFilePath: session.composeEnvFilePath,
      timeoutSec: 10,
      runCommand: runner
    })
  } else {
    await runner({
      bin: session.runtime.dockerBin,
      args: ["rm", "-f", session.containerName],
      env: buildDockerEnv(session.runtime.dockerHost),
      timeoutMs: 12_000
    }).catch((err) => {
      recordNonFatalError("tbenchRuntime.stopContainerSession", err, session.containerName)
    })
  }
  if (options?.cleanupTrialDir !== false && session.trialDir && session.trialDir.trim().length > 0) {
    const resolvedTrialDir = path.resolve(session.trialDir)
    if (resolvedTrialDir.includes(`${path.sep}trials${path.sep}`)) {
      await runWithNodeFs(
        Effect.gen(function* () {
          const fileSys = yield* FileSystem.FileSystem
          yield* fileSys.remove(resolvedTrialDir, { recursive: true, force: true })
        }).pipe(
          Effect.catch((err) => {
            recordNonFatalError("tbenchRuntime.cleanupTrialDir", err, resolvedTrialDir)
            return Effect.void
          })
        )
      )
    }
  }
}

export const startTBenchTaskContainer = async (options: {
  readonly conversationId: string
  readonly task: TBenchTaskDescriptor
  readonly runtime: TBenchRuntimeInfo
  readonly imageTag: string
  readonly imageSource: "cached" | "pulled" | "built"
  readonly trialsRootDir?: string | undefined
  readonly progress?: TBenchProgressCallbacks | undefined
  readonly rebuild?: boolean | undefined
  readonly healthWaitTimeoutSec?: number | undefined
  readonly healthPollIntervalMs?: number | undefined
  readonly runCommand?: TBenchCommandRunner | undefined
}): Promise<TBenchActiveContainerSession> => {
  const { task, runtime, imageTag, imageSource, progress } = options
  const runner = options.runCommand ?? runStreamingCommand
  const stepId = "tbench-boot"
  const trialId = `${Date.now()}-${crypto.randomBytes(3).toString("hex")}`
  const convShort = sanitizeDockerToken(options.conversationId.slice(0, 12) || "ui")
  const slugShort = sanitizeDockerToken(task.slug)
  const containerName = `oa-tb-${convShort}-${slugShort}-${trialId.slice(-6)}`

  const trialsRoot =
    options.trialsRootDir ??
    path.join(resolveOpenAgentsHomeDir(), "tbench", "trials")
  const trialDir = path.join(trialsRoot, `${slugShort}-${trialId}`)
  const hostMirrorDir = path.join(trialDir, "workspace")
  const launcherDir = path.join(trialDir, "bin")
  await runWithNodeFs(
    Effect.gen(function*() {
      const fileSys = yield* FileSystem.FileSystem
      yield* fileSys.makeDirectory(hostMirrorDir, { recursive: true })
      yield* fileSys.makeDirectory(launcherDir, { recursive: true })
    })
  )

  if (task.gpus > 0 && runtime.hasNvidiaGpu !== true) {
    const gpuErr = new TBenchGpuRequiredError(task)
    progress?.onStepFinish?.(stepId, {
      commandLabel: `[tbench 4/5] Start isolated container ${containerName}`,
      exitCode: 1,
      output: gpuErr.message
    })
    throw gpuErr
  }

  // Multi-container docker-compose.yaml orchestration path
  if (task.composeFilePath) {
    const composeProjectName = `oa-tb-${slugShort}-${trialId.slice(-6)}`
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
    const primaryService = task.primaryService ?? "main"
    const envDir = path.dirname(task.composeFilePath)
    const logsDir = path.join(trialDir, "logs")
    const agentLogsDir = path.join(logsDir, "agent")
    const verifierLogsDir = path.join(logsDir, "verifier")
    await runWithNodeFs(
      Effect.gen(function*() {
        const fileSys = yield* FileSystem.FileSystem
        yield* fileSys.makeDirectory(agentLogsDir, { recursive: true })
        yield* fileSys.makeDirectory(verifierLogsDir, { recursive: true })
      })
    )

    const composeCommand =
      runtime.composeCommand ??
      (await detectDockerComposeCommand({
        dockerBin: runtime.dockerBin,
        dockerHost: runtime.dockerHost,
        runCommand: runner
      }))
    if (!composeCommand) {
      const errMsg =
        "Docker Compose (`docker compose` v2 plugin or `docker-compose` v1) is required to run multi-container Terminal-Bench tasks, but neither was found on PATH."
      progress?.onStepFinish?.(stepId, {
        commandLabel: `[tbench 4/5] Start compose stack ${composeProjectName}`,
        exitCode: 1,
        output: errMsg
      })
      throw new Error(errMsg)
    }

    const runtimeWithCompose: TBenchRuntimeInfo = {
      ...runtime,
      composeCommand
    }

    const composeEnvVars = buildTBenchComposeEnvVars({
      task,
      projectName: composeProjectName,
      imageTag,
      containerName,
      trialDir,
      taskLogsPath: logsDir,
      agentLogsPath: agentLogsDir,
      verifierLogsPath: verifierLogsDir
    })
    const composeEnvFilePath = path.join(trialDir, ".env")
    await fsp.writeFile(composeEnvFilePath, formatDotEnvFile(composeEnvVars), "utf8")

    const taskComposeRaw = await fsp.readFile(task.composeFilePath, "utf8").catch(() => "")
    const parsedCompose = parseDockerComposeServices(taskComposeRaw)
    const primaryMeta = parsedCompose.serviceMeta[primaryService]
    const composeBaseFilePath = path.join(trialDir, "docker-compose.base.yaml")
    const baseYaml = buildHarborBaseComposeYaml({
      primaryService,
      taskSlug: task.slug,
      projectName: composeProjectName,
      conversationId: options.conversationId,
      envDir,
      hasEnvironmentDockerfile: task.hasEnvironmentDockerfile,
      primaryHasBuildInTaskCompose: primaryMeta?.hasBuild === true,
      primaryHasImageInTaskCompose: primaryMeta?.hasImage === true,
      usePrebuiltImageOnly: Boolean(task.dockerImage && !options.rebuild)
    })
    await fsp.writeFile(composeBaseFilePath, baseYaml, "utf8")

    const composeFiles = [composeBaseFilePath, task.composeFilePath]
    const waitTimeoutSec = Math.max(15, Math.min(300, Math.round(options.healthWaitTimeoutSec ?? 90)))
    const dockerEnv = buildDockerEnv(runtime.dockerHost)
    const stepLabel = `[tbench 4/5] docker compose -p ${composeProjectName} up -d --build`
    progress?.onStatus?.(
      `Booting compose stack ${composeProjectName}…`,
      `${(task.composeServices ?? [primaryService]).length} services`
    )
    progress?.onStepStart?.(stepId, stepLabel)

    await ensureDockerDiskHeadroom({
      runtime: runtimeWithCompose,
      keepImageTag: imageTag,
      progress,
      stepId,
      runCommand: runner
    }).catch((err) => {
      recordNonFatalError("tbenchRuntime.composeDiskHeadroom", err, composeProjectName)
    })

    const runComposeUp = (useWaitFlag: boolean) =>
      runner({
        bin: composeCommand.bin,
        args: buildComposeUpArgs({
          composeCommand,
          projectName: composeProjectName,
          projectDir: envDir,
          envFilePath: composeEnvFilePath,
          composeFiles,
          build: true,
          wait: useWaitFlag,
          waitTimeoutSec,
          forceRecreate: options.rebuild
        }),
        env: dockerEnv,
        timeoutMs: Math.max(180, task.buildTimeoutSec + waitTimeoutSec) * 1000,
        onLine: (line) => {
          progress?.onStepOutput?.(stepId, line)
          progress?.onStatus?.(`Booting ${task.slug} stack…`, line.slice(0, 110))
        }
      })

    try {
      let upRes = await runComposeUp(composeCommand.version === "v2")
      if (upRes.exitCode !== 0 && /unknown flag.*--wait/i.test(upRes.combined)) {
        upRes = await runComposeUp(false)
      }
      if (upRes.exitCode !== 0 && isDockerDiskExhaustionError(upRes.combined)) {
        await reclaimDockerBuildDiskSpace(runtime.dockerBin, dockerEnv, progress, stepId, task.slug)
        upRes = await runComposeUp(composeCommand.version === "v2")
      }
      if (upRes.exitCode !== 0) {
        progress?.onStepFinish?.(stepId, {
          commandLabel: stepLabel,
          exitCode: upRes.exitCode || 1,
          timedOut: upRes.timedOut,
          output: upRes.combined.trim().slice(-2500)
        })
        throw new Error(
          `docker compose up failed for ${task.slug} (exit ${upRes.exitCode}):\n${upRes.combined.trim().slice(-900)}`
        )
      }

      // Resolve primary service container ID via `docker compose -p <project> ps -q <primaryService>`
      const psPrimaryRes = await runner({
        bin: composeCommand.bin,
        args: buildComposePsArgs({
          composeCommand,
          projectName: composeProjectName,
          projectDir: envDir,
          envFilePath: composeEnvFilePath,
          composeFiles,
          service: primaryService,
          quiet: true
        }),
        env: dockerEnv,
        timeoutMs: 10_000
      })
      const rawContainerId = psPrimaryRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find((s) => s.length > 0)
      if (psPrimaryRes.exitCode !== 0 || !rawContainerId) {
        throw new Error(
          `Failed to resolve container ID for primary compose service "${primaryService}" in project ${composeProjectName}: ${psPrimaryRes.combined.trim()}`
        )
      }
      const resolvedContainerId = rawContainerId.slice(0, 12)

      // Inspect exact container name and WORKDIR
      const inspectPrimary = await runner({
        bin: runtime.dockerBin,
        args: ["inspect", "--format", "{{.Name}}|{{.Config.WorkingDir}}", rawContainerId],
        env: dockerEnv,
        timeoutMs: 8_000
      })
      const inspectParts =
        inspectPrimary.exitCode === 0 ? inspectPrimary.stdout.trim().split("|") : []
      const inspectedName = (inspectParts[0] ?? "").trim().replace(/^\/+/, "")
      const inspectedWorkdir = (inspectParts[1] ?? "").trim()
      const resolvedContainerName = inspectedName.length > 0 ? inspectedName : rawContainerId
      const containerWorkdir = inspectedWorkdir.length > 0 ? inspectedWorkdir : "/app"

      // Verify declared compose service healthchecks up to bounded waitTimeoutSec (0ms delay if already healthy).
      const healthDeadlineMs = Date.now() + waitTimeoutSec * 1000
      const pollIntervalMs = Math.max(50, options.healthPollIntervalMs ?? 1_500)
      let latestServices: ReadonlyArray<TBenchComposeServiceStatus> = []
      while (true) {
        latestServices = await inspectComposeServices({
          runtime: runtimeWithCompose,
          projectName: composeProjectName,
          projectDir: envDir,
          envFilePath: composeEnvFilePath,
          composeFiles,
          runCommand: runner
        })
        const unhealthy = latestServices.find((s) => s.health === "unhealthy")
        if (unhealthy) {
          const logTail = await readComposeServiceLogs({
            runtime: runtimeWithCompose,
            projectName: composeProjectName,
            projectDir: envDir,
            envFilePath: composeEnvFilePath,
            composeFiles,
            service: unhealthy.service,
            tail: 40,
            maxChars: 2_000,
            runCommand: runner
          })
          throw new Error(
            `Compose service "${unhealthy.service}" reported unhealthy during boot:\n${logTail.output}`
          )
        }
        const stillStarting = latestServices.filter((s) => s.health === "starting")
        if (stillStarting.length === 0) break
        if (Date.now() >= healthDeadlineMs) {
          throw new Error(
            `Timed out after ${waitTimeoutSec}s waiting for compose services to become healthy: ${stillStarting.map((s) => s.service).join(", ")}`
          )
        }
        await Effect.runPromise(Effect.sleep(Duration.millis(pollIntervalMs)))
      }

      const probeRes = await runner({
        bin: runtime.dockerBin,
        args: [
          "exec",
          resolvedContainerName,
          "/bin/sh",
          "-c",
          `mkdir -p "${containerWorkdir}" && rm -rf /tests /solution && cd "${containerWorkdir}" && ls -la`
        ],
        env: dockerEnv,
        timeoutMs: 10_000
      })

      await runner({
        bin: runtime.dockerBin,
        args: ["cp", `${resolvedContainerName}:${containerWorkdir}/.`, hostMirrorDir],
        env: dockerEnv,
        timeoutMs: 15_000
      }).catch((err) => {
        recordNonFatalError("tbenchRuntime.copyInitialWorkspace", err, resolvedContainerName)
      })

      const initialFiles = await runWithNodeFs(
        Effect.gen(function*() {
          const fileSys = yield* FileSystem.FileSystem
          const names = yield* fileSys.readDirectory(hostMirrorDir)
          return names.filter((n) => n !== "." && n !== "..").sort()
        }).pipe(
          Effect.catch((err) => {
            recordNonFatalError("tbenchRuntime.readHostMirrorDir", err, hostMirrorDir)
            return Effect.succeed([] as Array<string>)
          })
        )
      )

      const serviceNames =
        task.composeServices && task.composeServices.length > 0
          ? task.composeServices
          : parsedCompose.services.length > 0
            ? parsedCompose.services
            : [primaryService]

      const vncEndpoint = detectComposeVncEndpoint(taskComposeRaw, latestServices, primaryService)

      const bootSummary = [
        `Compose Project: ${composeProjectName} (${composeCommand.version})`,
        `Primary Container: ${resolvedContainerName} (${resolvedContainerId}, service: ${primaryService})`,
        `Services (${serviceNames.length}): ${latestServices.length > 0 ? latestServices.map((s) => `${s.service}[${s.health ?? s.state}]`).join(", ") : serviceNames.join(", ")}`,
        ...(vncEndpoint ? [`VNC Bridge: ${vncEndpoint.host}:${vncEndpoint.port}`] : []),
        `Workdir: ${containerWorkdir}`,
        `Agent Tools: shell, read, read_image, write, edit, glob, grep -> ${resolvedContainerName} · container_logs -> host compose${vncEndpoint ? ` · vnc_screenshot/vnc_action -> ${vncEndpoint.host}:${vncEndpoint.port}` : ""}`,
        probeRes.stdout.trim().length > 0 ? `\nInitial ${containerWorkdir} listing:\n${probeRes.stdout.trim()}` : ""
      ]
        .filter(Boolean)
        .join("\n")

      progress?.onStepFinish?.(stepId, {
        commandLabel: stepLabel,
        exitCode: 0,
        output: bootSummary
      })

      return {
        trialId,
        conversationId: options.conversationId,
        task,
        runtime: runtimeWithCompose,
        imageTag,
        imageSource,
        containerName: resolvedContainerName,
        containerId: resolvedContainerId,
        containerWorkdir,
        trialDir,
        hostMirrorDir,
        launcherDir,
        initialFiles,
        startedAtMs: Date.now(),
        composeProjectName,
        composeFilePath: task.composeFilePath,
        composeBaseFilePath,
        composeEnvFilePath,
        composeServices: serviceNames,
        primaryService,
        ...(vncEndpoint ? { vnc: vncEndpoint } : {}),
        lastVerification: null
      }
    } catch (err) {
      await teardownComposeProject({
        runtime: runtimeWithCompose,
        composeProjectName,
        composeFilePath: task.composeFilePath,
        composeBaseFilePath,
        composeEnvFilePath,
        timeoutSec: 10,
        runCommand: runner
      })
      throw err
    }
  }

  progress?.onStatus?.(`Starting container ${containerName}…`, `${task.cpus} CPU · ${task.memoryMb} MB RAM`)
  progress?.onStepStart?.(stepId, `[tbench 4/5] Start isolated container ${containerName}`)

  // Inspect image WORKDIR so `/app` (or task-specific WORKDIR) is preserved accurately.
  const inspectWd = await runner({
    bin: runtime.dockerBin,
    args: ["image", "inspect", "--format", "{{.Config.WorkingDir}}", imageTag],
    env: buildDockerEnv(runtime.dockerHost),
    timeoutMs: 6_000
  })
  const rawWorkdir = inspectWd.exitCode === 0 ? inspectWd.stdout.trim() : ""
  const containerWorkdir = rawWorkdir.length > 0 ? rawWorkdir : "/app"

  const runArgs = [
    "run",
    "-d",
    "--name",
    containerName,
    "--label",
    "openagents.tbench=1",
    "--label",
    `openagents.task=${task.slug}`,
    "--label",
    `openagents.conversation=${options.conversationId || "default"}`,
    "--cpus",
    String(task.cpus),
    "--memory",
    `${task.memoryMb}m`,
    ...(task.gpus > 0 ? ["--gpus", "all"] : []),
    "-w",
    containerWorkdir,
    imageTag,
    "sleep",
    "infinity"
  ]

  const runRes = await runner({
    bin: runtime.dockerBin,
    args: runArgs,
    env: buildDockerEnv(runtime.dockerHost),
    timeoutMs: 30_000
  })
  if (runRes.exitCode !== 0) {
    progress?.onStepFinish?.(stepId, {
      commandLabel: `[tbench 4/5] Start isolated container ${containerName}`,
      exitCode: runRes.exitCode || 1,
      timedOut: runRes.timedOut,
      output: runRes.combined.trim()
    })
    throw new Error(`Failed to start container ${containerName}: ${runRes.combined.trim()}`)
  }
  const containerId = runRes.stdout.trim().slice(0, 12)

  // Ensure workdir exists inside container, remove any stray `/tests` or `/solution` if an upstream image bundled them,
  // and list initial files in `containerWorkdir`.
  const probeRes = await runner({
    bin: runtime.dockerBin,
    args: [
      "exec",
      containerName,
      "/bin/sh",
      "-c",
      `mkdir -p "${containerWorkdir}" && rm -rf /tests /solution && cd "${containerWorkdir}" && ls -la`
    ],
    env: buildDockerEnv(runtime.dockerHost),
    timeoutMs: 10_000
  })

  // Copy initial `containerWorkdir` snapshot to `hostMirrorDir` so Agent Q's Step-0 workspace index sees initial `/app` files.
  await runner({
    bin: runtime.dockerBin,
    args: ["cp", `${containerName}:${containerWorkdir}/.`, hostMirrorDir],
    env: buildDockerEnv(runtime.dockerHost),
    timeoutMs: 15_000
  }).catch((err) => {
    recordNonFatalError("tbenchRuntime.copyInitialWorkspace", err, containerName)
  })

  const initialFiles = await runWithNodeFs(
    Effect.gen(function*() {
      const fileSys = yield* FileSystem.FileSystem
      const names = yield* fileSys.readDirectory(hostMirrorDir)
      return names.filter((n) => n !== "." && n !== "..").sort()
    }).pipe(
      Effect.catch((err) => {
        recordNonFatalError("tbenchRuntime.readHostMirrorDir", err, hostMirrorDir)
        return Effect.succeed([] as Array<string>)
      })
    )
  )

  const bootSummary = [
    `Container: ${containerName} (${containerId})`,
    `Image: ${imageTag} (${imageSource})`,
    `Workdir: ${containerWorkdir} · Limits: ${task.cpus} CPU / ${task.memoryMb} MB`,
    `Agent Q Tools: shell, read, write, edit, glob, grep -> routed inside ${containerName}`,
    probeRes.stdout.trim().length > 0 ? `\nInitial ${containerWorkdir} listing:\n${probeRes.stdout.trim()}` : ""
  ]
    .filter(Boolean)
    .join("\n")

  progress?.onStepFinish?.(stepId, {
    commandLabel: `[tbench 4/5] Start isolated container ${containerName}`,
    exitCode: 0,
    output: bootSummary
  })

  return {
    trialId,
    conversationId: options.conversationId,
    task,
    runtime,
    imageTag,
    imageSource,
    containerName,
    containerId,
    containerWorkdir,
    trialDir,
    hostMirrorDir,
    launcherDir,
    initialFiles,
    startedAtMs: Date.now(),
    lastVerification: null
  }
}

export const parseTBenchRewardOutput = (
  rawStdout: string,
  verifierExitCode: number,
  verifierTimedOut: boolean
): number => {
  const rawReward = rawStdout.trim()
  if (rawReward.startsWith("{")) {
    try {
      const rj = JSON.parse(rawReward) as Record<string, unknown>
      if (typeof rj["reward"] === "number" && Number.isFinite(rj["reward"])) {
        return rj["reward"]
      }
    } catch (err) {
      recordNonFatalError("tbenchRuntime.parseRewardJson", err)
      return 0
    }
    return 0
  }
  if (rawReward.length > 0) {
    const parsedNum = Number(rawReward.split(/\s+/)[0])
    if (Number.isFinite(parsedNum)) return parsedNum
    return 0
  }
  if (verifierExitCode === 0 && !verifierTimedOut) {
    return 1
  }
  return 0
}

export const parseCtrfCriteria = (rawJson: string): {
  readonly passed: number
  readonly total: number
  readonly criteria: ReadonlyArray<TBenchTestCriterionResult>
} => {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>
    const results = (parsed["results"] as Record<string, unknown> | undefined) ?? parsed
    const rawTests = Array.isArray(results["tests"]) ? results["tests"] : []
    const criteria: Array<TBenchTestCriterionResult> = []
    let passedCount = 0
    for (const item of rawTests) {
      if (typeof item !== "object" || item === null) continue
      const rec = item as Record<string, unknown>
      const name = typeof rec["name"] === "string" ? rec["name"] : "criterion"
      const rawStatus = typeof rec["status"] === "string" ? rec["status"].toLowerCase() : "other"
      const status: "passed" | "failed" | "other" =
        rawStatus === "passed" ? "passed" : rawStatus === "failed" ? "failed" : "other"
      if (status === "passed") passedCount += 1
      const message =
        typeof rec["message"] === "string"
          ? rec["message"].trim().slice(0, 260)
          : typeof rec["trace"] === "string"
            ? rec["trace"].trim().slice(0, 260)
            : ""
      criteria.push({ name, status, message })
    }
    return {
      passed: passedCount,
      total: criteria.length,
      criteria
    }
  } catch (err) {
    recordNonFatalError("tbenchRuntime.parseCtrfCriteria", err)
    return { passed: 0, total: 0, criteria: [] }
  }
}

/**
 * Runs the official Terminal-Bench verifier (`tests/test.sh` or separate `tests/Dockerfile`)
 * against an ephemeral committed snapshot of Agent Q's live practice container so `/tests`
 * NEVER leaks into Agent Q's active `/app` container across multi-turn practice!
 */
/**
 * Compute Docker `cp` source/target paths for staging a task artifact from the
 * agent container into a `separate` verifier container without double-nesting
 * directory paths (e.g. `artifacts = ["/app/"]` must populate `/app/*`, never `/app/app/*`).
 */
export const resolveSeparateVerifierArtifactCopySpec = (
  artifactPath: string
): {
  readonly isDirectoryContents: boolean
  readonly sourceContainerPath: string
  readonly targetContainerDir: string
} => {
  const trimmed = artifactPath.trim()
  if (trimmed.endsWith("/.")) {
    const cleanDir = trimmed.slice(0, -2) || "/"
    return {
      isDirectoryContents: true,
      sourceContainerPath: cleanDir === "/" ? "/." : `${cleanDir}/.`,
      targetContainerDir: cleanDir
    }
  }
  if (trimmed.endsWith("/")) {
    const cleanDir = trimmed.replace(/\/+$/, "") || "/"
    return {
      isDirectoryContents: true,
      sourceContainerPath: cleanDir === "/" ? "/." : `${cleanDir}/.`,
      targetContainerDir: cleanDir
    }
  }
  return {
    isDirectoryContents: false,
    sourceContainerPath: trimmed,
    targetContainerDir: path.posix.dirname(trimmed) || "/"
  }
}

const resolveComposeServiceContainerId = async (options: {
  readonly session: TBenchActiveContainerSession
  readonly service: string
  readonly env: NodeJS.ProcessEnv
  readonly runCommand: TBenchCommandRunner
}): Promise<string | null> => {
  const { session, service, env, runCommand } = options
  if (!session.composeProjectName) return null
  if (service === (session.primaryService ?? "main")) {
    return session.containerName
  }
  const composeCommand =
    session.runtime.composeCommand ??
    (await detectDockerComposeCommand({
      dockerBin: session.runtime.dockerBin,
      dockerHost: session.runtime.dockerHost,
      runCommand
    }))
  if (!composeCommand) return null
  const composeFiles = [session.composeBaseFilePath, session.composeFilePath].filter(
    (f): f is string => Boolean(f && f.trim().length > 0)
  )
  const psRes = await runCommand({
    bin: composeCommand.bin,
    args: buildComposePsArgs({
      composeCommand,
      projectName: session.composeProjectName,
      projectDir: session.composeFilePath ? path.dirname(session.composeFilePath) : undefined,
      envFilePath: session.composeEnvFilePath,
      composeFiles,
      service,
      quiet: true
    }),
    env,
    timeoutMs: 10_000
  })
  if (psRes.exitCode !== 0) return null
  const id = psRes.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s.length > 0)
  return id ?? null
}

const resolveComposeVerifierNetwork = async (options: {
  readonly session: TBenchActiveContainerSession
  readonly env: NodeJS.ProcessEnv
  readonly runCommand: TBenchCommandRunner
}): Promise<string | null> => {
  const { session, env, runCommand } = options
  if (!session.composeProjectName) return null
  const inspectRes = await runCommand({
    bin: session.runtime.dockerBin,
    args: [
      "inspect",
      "--format",
      "{{.HostConfig.NetworkMode}}|{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}",
      session.containerName
    ],
    env,
    timeoutMs: 8_000
  })
  if (inspectRes.exitCode === 0) {
    const [rawMode = "", rawNets = ""] = inspectRes.stdout.trim().split("|")
    const mode = rawMode.trim()
    if (mode.startsWith("container:")) {
      return mode
    }
    const firstNet = rawNets
      .trim()
      .split(/\s+/)
      .find((n) => n.length > 0 && n !== "none")
    if (firstNet) {
      return firstNet
    }
  }
  return `${session.composeProjectName}_default`
}

export const verifyTBenchContainerSession = async (
  session: TBenchActiveContainerSession,
  progress?: TBenchProgressCallbacks,
  options?: { readonly runCommand?: TBenchCommandRunner | undefined }
): Promise<TBenchVerificationResult> => {
  const { task, runtime } = session
  const runner = options?.runCommand ?? runStreamingCommand
  const stepId = `tbench-verify-${Date.now()}`
  const startedMs = Date.now()
  const verifyTag = `${session.containerName}-verify-${crypto.randomBytes(2).toString("hex")}`
  const testsDir = path.join(task.taskDir, "tests")

  const hasVerifyFile = await runWithNodeFs(
    Effect.gen(function*() {
      const fileSys = yield* FileSystem.FileSystem
      return yield* fileSys.exists(path.join(testsDir, "test.sh"))
    })
  )
  if (!task.hasVerifyScript || !hasVerifyFile) {
    throw new Error(`Task ${task.slug} does not have a tests/test.sh verifier script.`)
  }

  const label = `[tbench verify] Official Terminal-Bench verifier (${task.verifierEnvironmentMode} sandbox)`
  progress?.onStatus?.(`Running Terminal-Bench verifier (${task.slug})…`, `${task.verifierEnvironmentMode} sandbox`)
  progress?.onStepStart?.(stepId, label)

  const env = buildDockerEnv(runtime.dockerHost)
  let stageArtifactsDir: string | null = null
  let spawnedSeparateVerifier = false
  let targetVerifyContainer = session.containerName

  try {
    let verifierImage = ""
    let verifierWorkdir = session.containerWorkdir
    const composeNetwork = session.composeProjectName
      ? await resolveComposeVerifierNetwork({ session, env, runCommand: runner })
      : null
    const verifierEnvArgs: Array<string> = []
    if (task.verifierEnv) {
      for (const [k, v] of Object.entries(task.verifierEnv)) {
        verifierEnvArgs.push("-e", `${k}=${v}`)
      }
    }

    if (task.verifierEnvironmentMode === "separate" && task.hasSeparateVerifierDockerfile) {
      targetVerifyContainer = verifyTag
      // Run any declared `[[verifier.collect]]` hooks inside their target compose service containers
      // before staging artifacts (e.g. snapshotting Kafka logs in `payments-pipeline-fix`).
      if (session.composeProjectName && task.verifierCollect && task.verifierCollect.length > 0) {
        for (const collect of task.verifierCollect) {
          const targetContainer = await resolveComposeServiceContainerId({
            session,
            service: collect.service,
            env,
            runCommand: runner
          })
          if (!targetContainer) continue
          const collectTimeoutMs = Math.min(Math.max(10, collect.timeoutSec ?? 120), 300) * 1000
          await runner({
            bin: runtime.dockerBin,
            args: ["exec", targetContainer, "/bin/sh", "-c", collect.command],
            env,
            timeoutMs: collectTimeoutMs
          })
        }
      }

      const arPrefix = process.env["OA_TBENCH_AR_PREFIX"]?.trim().replace(/\/+$/, "") || ""
      const arVerTag = arPrefix.length > 0 ? `${arPrefix}/verifier-${task.slug}:v4.1.0` : null
      let resolvedVerImage = ""

      if (arVerTag) {
        const cachedArVer = await imageExistsLocally(runtime, arVerTag)
        if (cachedArVer) {
          resolvedVerImage = arVerTag
        } else {
          const pullArVer = await runner({
            bin: runtime.dockerBin,
            args: ["pull", arVerTag],
            env,
            timeoutMs: task.buildTimeoutSec * 1000
          })
          if (pullArVer.exitCode === 0) {
            resolvedVerImage = arVerTag
          }
        }
      }

      if (!resolvedVerImage) {
        const verHash = await runWithNodeFs(computeDirectoryHash12Effect(testsDir))
        resolvedVerImage = `oa-tbench-verifier/${sanitizeDockerToken(task.slug)}:${verHash}`
        const cachedVer = await runner({
          bin: runtime.dockerBin,
          args: ["image", "inspect", "--format", "{{.Id}} ({{.Architecture}})", resolvedVerImage],
          env,
          timeoutMs: 8_000
        })
        if (cachedVer.exitCode !== 0) {
          progress?.onStatus?.(`Building verifier sandbox image (${task.slug})…`, "tests/Dockerfile")
          const runVerifierBuild = () =>
            runner({
              bin: runtime.dockerBin,
              args: ["build", "-t", resolvedVerImage, testsDir],
              env,
              timeoutMs: task.buildTimeoutSec * 1000,
              onLine: (line) => {
                progress?.onStepOutput?.(stepId, `[verifier-build] ${line}`)
                progress?.onStatus?.(`Building verifier image (${task.slug})…`, line.slice(0, 100))
              }
            })
          let buildVer = await runVerifierBuild()
          if (buildVer.exitCode !== 0 && isDockerDiskExhaustionError(buildVer.combined)) {
            await reclaimDockerBuildDiskSpace(
              runtime.dockerBin,
              env,
              progress,
              stepId,
              `${task.slug} verifier`
            )
            buildVer = await runVerifierBuild()
          }
          if (buildVer.exitCode !== 0) {
            throw new Error(
              `Failed to build separate verifier image for ${task.slug}: ${buildVer.combined.trim().slice(-800)}`
            )
          }
        }
      }
      verifierImage = resolvedVerImage
      verifierWorkdir = "/tests"

      const bootVerArgs = [
        "run",
        "-d",
        "--name",
        verifyTag,
        ...(composeNetwork ? ["--network", composeNetwork] : []),
        ...verifierEnvArgs,
        verifierImage,
        "sleep",
        "infinity"
      ]
      const bootVer = await runner({
        bin: runtime.dockerBin,
        args: bootVerArgs,
        env,
        timeoutMs: 25_000
      })
      if (bootVer.exitCode !== 0) {
        throw new Error(`Failed to boot separate verifier container: ${bootVer.combined.trim()}`)
      }
      spawnedSeparateVerifier = true

      // Stage declared artifacts (supporting both plain main paths and compose service-scoped artifacts)
      // from live container(s) into the separate verifier container.
      stageArtifactsDir = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-tb-artifacts-"))
      const artifactSpecs: ReadonlyArray<TBenchArtifactSpec> =
        task.serviceArtifacts && task.serviceArtifacts.length > 0
          ? task.serviceArtifacts
          : task.artifacts.length > 0
            ? task.artifacts.map((source) => ({ source }))
            : [{ source: `${session.containerWorkdir}/.` }]

      for (let idx = 0; idx < artifactSpecs.length; idx += 1) {
        const art = artifactSpecs[idx]!
        const sourceContainer =
          art.service && session.composeProjectName
            ? (await resolveComposeServiceContainerId({
                session,
                service: art.service,
                env,
                runCommand: runner
              })) ?? session.containerName
            : session.containerName
        const copySpec = resolveSeparateVerifierArtifactCopySpec(art.source)
        const targetContainerDir = art.target
          ? resolveSeparateVerifierArtifactCopySpec(art.target).targetContainerDir
          : copySpec.targetContainerDir
        const localSlot = path.join(stageArtifactsDir, `art-${idx}`)
        await runWithNodeFs(
          Effect.gen(function*() {
            const fileSys = yield* FileSystem.FileSystem
            yield* fileSys.makeDirectory(localSlot, { recursive: true })
          })
        )
        const cpOut = await runner({
          bin: runtime.dockerBin,
          args: ["cp", `${sourceContainer}:${copySpec.sourceContainerPath}`, localSlot],
          env,
          timeoutMs: 30_000
        })
        if (cpOut.exitCode === 0) {
          await runner({
            bin: runtime.dockerBin,
            args: ["exec", verifyTag, "mkdir", "-p", targetContainerDir],
            env,
            timeoutMs: 8_000
          })
          await runner({
            bin: runtime.dockerBin,
            args: ["cp", `${localSlot}/.`, `${verifyTag}:${targetContainerDir}`],
            env,
            timeoutMs: 30_000
          })
        }
      }
    } else {
      // `same` mode (official Harbor semantics): execute `/tests/test.sh` inside the live
      // `session.containerName` so in-memory background services started by the agent (`nginx`,
      // `pypi-server`, `haproxy`, `redis`, `postgres`, etc.) stay alive during verification,
      // and scrub `/tests` + `/logs/verifier` in `finally` before any follow-up turn.
      targetVerifyContainer = session.containerName
      await runner({
        bin: runtime.dockerBin,
        args: ["exec", targetVerifyContainer, "rm", "-rf", "/tests", "/logs/verifier"],
        env,
        timeoutMs: 8_000
      }).catch(() => undefined)
      await runner({
        bin: runtime.dockerBin,
        args: ["exec", targetVerifyContainer, "mkdir", "-p", "/tests", "/logs/verifier"],
        env,
        timeoutMs: 8_000
      })
      const cpTests = await runner({
        bin: runtime.dockerBin,
        args: ["cp", `${testsDir}/.`, `${targetVerifyContainer}:/tests/`],
        env,
        timeoutMs: 15_000
      })
      if (cpTests.exitCode !== 0) {
        throw new Error(`Failed to stage /tests into verifier container: ${cpTests.combined.trim()}`)
      }
    }

    const testShText = await fsp.readFile(path.join(testsDir, "test.sh"), "utf8").catch(() => "")
    const expectsCtrfReport = testShText.includes("ctrf.json")

    const timeoutMs = Math.min(Math.max(60, task.verifierTimeoutSec), 3_600) * 1000
    const execEnvArgs = spawnedSeparateVerifier ? [] : verifierEnvArgs
    const runVerifierOnce = () =>
      runner({
        bin: runtime.dockerBin,
        args: [
          "exec",
          ...execEnvArgs,
          "-w",
          verifierWorkdir,
          targetVerifyContainer,
          "/bin/bash",
          "/tests/test.sh"
        ],
        env,
        timeoutMs,
        onLine: (line) => {
          progress?.onStepOutput?.(stepId, line)
          progress?.onStatus?.(`Verifying ${task.slug}…`, line.slice(0, 110))
        }
      })

    let execVer = await runVerifierOnce()

    const readRewardAndCtrf = async () => {
      const rProbe = await runner({
        bin: runtime.dockerBin,
        args: [
          "exec",
          targetVerifyContainer,
          "/bin/sh",
          "-c",
          "if [ -f /logs/verifier/reward.txt ]; then cat /logs/verifier/reward.txt; elif [ -f /logs/verifier/reward.json ]; then cat /logs/verifier/reward.json; fi"
        ],
        env,
        timeoutMs: 8_000
      })
      const cProbe = await runner({
        bin: runtime.dockerBin,
        args: [
          "exec",
          targetVerifyContainer,
          "/bin/sh",
          "-c",
          "if [ -f /logs/verifier/ctrf.json ]; then cat /logs/verifier/ctrf.json; fi"
        ],
        env,
        timeoutMs: 8_000
      })
      return { rProbe, cProbe, parsedCtrf: parseCtrfCriteria(cProbe.stdout.trim()) }
    }

    let { rProbe: rewardProbe, parsedCtrf: ctrf } = await readRewardAndCtrf()

    // Guard against transient `apt-get` / `astral.sh/uv` / PyPI bootstrap network flakes inside
    // Harbor `tests/test.sh` scripts where `pytest --ctrf /logs/verifier/ctrf.json` never executed.
    if (
      expectsCtrfReport &&
      !execVer.timedOut &&
      ctrf.total === 0 &&
      parseTBenchRewardOutput(rewardProbe.stdout, execVer.exitCode, execVer.timedOut) < 0.999
    ) {
      await runner({
        bin: runtime.dockerBin,
        args: ["exec", targetVerifyContainer, "rm", "-f", "/logs/verifier/reward.txt", "/logs/verifier/reward.json", "/logs/verifier/ctrf.json"],
        env,
        timeoutMs: 5_000
      }).catch(() => undefined)
      execVer = await runVerifierOnce()
      const retried = await readRewardAndCtrf()
      rewardProbe = retried.rProbe
      ctrf = retried.parsedCtrf
    }

    const reward = parseTBenchRewardOutput(rewardProbe.stdout, execVer.exitCode, execVer.timedOut)
    const passed = !execVer.timedOut && reward >= 0.999
    const durationMs = Math.max(1, Date.now() - startedMs)
    const outputTail = [
      `Verdict: ${passed ? "PASS" : "FAIL"} · reward = ${reward} · duration = ${(durationMs / 1000).toFixed(1)}s`,
      ctrf.total > 0 ? `Criteria: ${ctrf.passed}/${ctrf.total} passed` : "",
      execVer.combined.trim().slice(-2400)
    ]
      .filter(Boolean)
      .join("\n")

    progress?.onStepFinish?.(stepId, {
      commandLabel: `${label} -> ${passed ? "PASS" : "FAIL"} (reward=${reward})`,
      exitCode: passed ? 0 : execVer.exitCode || 1,
      timedOut: execVer.timedOut,
      output: outputTail
    })

    const verification: TBenchVerificationResult = {
      passed,
      reward,
      exitCode: execVer.exitCode,
      timedOut: execVer.timedOut,
      durationMs,
      mode: task.verifierEnvironmentMode,
      testsPassed: ctrf.passed,
      testsTotal: ctrf.total,
      criteria: ctrf.criteria,
      outputTail,
      verifiedAtMs: Date.now()
    }
    session.lastVerification = verification
    return verification
  } finally {
    if (spawnedSeparateVerifier) {
      await runner({
        bin: runtime.dockerBin,
        args: ["rm", "-f", verifyTag],
        env,
        timeoutMs: 12_000
      }).catch((err) => {
        recordNonFatalError("tbenchRuntime.cleanupVerifyContainer", err, verifyTag)
      })
    } else {
      await runner({
        bin: runtime.dockerBin,
        args: ["exec", session.containerName, "rm", "-rf", "/tests", "/logs/verifier"],
        env,
        timeoutMs: 8_000
      }).catch((err) => {
        recordNonFatalError("tbenchRuntime.cleanupInPlaceVerifyFiles", err, session.containerName)
      })
    }
    if (stageArtifactsDir) {
      const cleanupDir = stageArtifactsDir
      await runWithNodeFs(
        Effect.gen(function*() {
          const fileSys = yield* FileSystem.FileSystem
          yield* fileSys.remove(cleanupDir, { recursive: true, force: true })
        }).pipe(
          Effect.catch((err) => {
            recordNonFatalError("tbenchRuntime.cleanupStageArtifactsDir", err, cleanupDir)
            return Effect.void
          })
        )
      )
    }
  }
}
