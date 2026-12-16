// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Terminal-Bench Docker/Colima container lifecycle, Step-0 workspace sync & clean snapshot verifier).
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ByteSize, Duration, Effect, Fiber, FileSystem, Layer, Option, Path, PlatformError } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import { resolveExecutableOnSystem, resolveOpenAgentsHomeDir } from "./tbenchCatalog.ts"
import {
  buildAgentChildEnv,
  getAgentProcessEnv,
  loadTBenchRuntimeEnvConfig,
  loadTBenchRuntimeEnvConfigEffect
} from "../../agentEnvConfig.ts"
import type {
  TBenchActiveContainerSession,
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
  Path.layer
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

export const resolveDockerBinary = (env?: NodeJS.ProcessEnv): string | null =>
  resolveExecutableOnSystem("docker", getAgentProcessEnv(env), [
    "/Applications/Docker.app/Contents/Resources/bin",
    path.join(os.homedir(), ".rd", "bin")
  ])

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
}): Promise<{ readonly imageTag: string; readonly source: "cached" | "pulled" | "built" }> => {
  const { task, runtime, progress } = options
  const stepId = "tbench-image"
  const envDir = path.join(task.taskDir, "environment")
  const localHash = task.hasEnvironmentDockerfile
    ? await runWithNodeFs(computeDirectoryHash12Effect(envDir))
    : "prebuilt"
  const builtTag = `oa-tbench/${task.slug}:${localHash}`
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

export const stopTBenchContainerSession = async (
  session: Pick<TBenchActiveContainerSession, "containerName" | "runtime" | "trialDir">,
  options?: { readonly cleanupTrialDir?: boolean | undefined }
): Promise<void> => {
  await runStreamingCommand({
    bin: session.runtime.dockerBin,
    args: ["rm", "-f", session.containerName],
    env: buildDockerEnv(session.runtime.dockerHost),
    timeoutMs: 12_000
  }).catch((err) => {
    recordNonFatalError("tbenchRuntime.stopContainerSession", err, session.containerName)
  })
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
}): Promise<TBenchActiveContainerSession> => {
  const { task, runtime, imageTag, imageSource, progress } = options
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

  progress?.onStatus?.(`Starting container ${containerName}…`, `${task.cpus} CPU · ${task.memoryMb} MB RAM`)
  progress?.onStepStart?.(stepId, `[tbench 4/5] Start isolated container ${containerName}`)

  // Inspect image WORKDIR so `/app` (or task-specific WORKDIR) is preserved accurately.
  const inspectWd = await runStreamingCommand({
    bin: runtime.dockerBin,
    args: ["image", "inspect", "--format", "{{.Config.WorkingDir}}", imageTag],
    env: buildDockerEnv(runtime.dockerHost),
    timeoutMs: 6_000
  })
  const rawWorkdir = inspectWd.exitCode === 0 ? inspectWd.stdout.trim() : ""
  const containerWorkdir = rawWorkdir.length > 0 ? rawWorkdir : "/app"

  if (task.gpus > 0 && runtime.hasNvidiaGpu !== true) {
    const gpuErr = new TBenchGpuRequiredError(task)
    progress?.onStepFinish?.(stepId, {
      commandLabel: `[tbench 4/5] Start isolated container ${containerName}`,
      exitCode: 1,
      output: gpuErr.message
    })
    throw gpuErr
  }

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

  const runRes = await runStreamingCommand({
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
  const probeRes = await runStreamingCommand({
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
  await runStreamingCommand({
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

export const verifyTBenchContainerSession = async (
  session: TBenchActiveContainerSession,
  progress?: TBenchProgressCallbacks
): Promise<TBenchVerificationResult> => {
  const { task, runtime } = session
  const stepId = `tbench-verify-${Date.now()}`
  const startedMs = Date.now()
  const verifyTag = `${session.containerName}-verify-${crypto.randomBytes(2).toString("hex")}`
  const snapshotImage = `oa-tbench-snap/${sanitizeDockerToken(task.slug)}:${crypto.randomBytes(3).toString("hex")}`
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
  let createdSnapshotImage = false

  try {
    let verifierImage = ""
    let verifierWorkdir = session.containerWorkdir

    if (task.verifierEnvironmentMode === "separate" && task.hasSeparateVerifierDockerfile) {
      const arPrefix = process.env["OA_TBENCH_AR_PREFIX"]?.trim().replace(/\/+$/, "") || ""
      const arVerTag = arPrefix.length > 0 ? `${arPrefix}/verifier-${task.slug}:v4.1.0` : null
      let resolvedVerImage = ""

      if (arVerTag) {
        const cachedArVer = await imageExistsLocally(runtime, arVerTag)
        if (cachedArVer) {
          resolvedVerImage = arVerTag
        } else {
          const pullArVer = await runStreamingCommand({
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
        const cachedVer = await imageExistsLocally(runtime, resolvedVerImage)
        if (!cachedVer) {
          progress?.onStatus?.(`Building verifier sandbox image (${task.slug})…`, "tests/Dockerfile")
          const runVerifierBuild = () =>
            runStreamingCommand({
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

      const bootVer = await runStreamingCommand({
        bin: runtime.dockerBin,
        args: ["run", "-d", "--name", verifyTag, verifierImage, "sleep", "infinity"],
        env,
        timeoutMs: 25_000
      })
      if (bootVer.exitCode !== 0) {
        throw new Error(`Failed to boot separate verifier container: ${bootVer.combined.trim()}`)
      }

      // Stage declared artifacts (or `/app/.` fallback) from live container into separate verifier container.
      stageArtifactsDir = await fsp.mkdtemp(path.join(os.tmpdir(), "oa-tb-artifacts-"))
      const artifactPaths =
        task.artifacts.length > 0 ? task.artifacts : [`${session.containerWorkdir}/.`]
      for (let idx = 0; idx < artifactPaths.length; idx += 1) {
        const art = artifactPaths[idx]!
        const copySpec = resolveSeparateVerifierArtifactCopySpec(art)
        const localSlot = path.join(stageArtifactsDir, `art-${idx}`)
        await runWithNodeFs(
          Effect.gen(function*() {
            const fileSys = yield* FileSystem.FileSystem
            yield* fileSys.makeDirectory(localSlot, { recursive: true })
          })
        )
        const cpOut = await runStreamingCommand({
          bin: runtime.dockerBin,
          args: ["cp", `${session.containerName}:${copySpec.sourceContainerPath}`, localSlot],
          env,
          timeoutMs: 30_000
        })
        if (cpOut.exitCode === 0) {
          await runStreamingCommand({
            bin: runtime.dockerBin,
            args: ["exec", verifyTag, "mkdir", "-p", copySpec.targetContainerDir],
            env,
            timeoutMs: 8_000
          })
          await runStreamingCommand({
            bin: runtime.dockerBin,
            args: ["cp", `${localSlot}/.`, `${verifyTag}:${copySpec.targetContainerDir}`],
            env,
            timeoutMs: 30_000
          })
        }
      }
    } else {
      // `same` mode: commit live container into an ephemeral snapshot image so `/tests` never touches Agent Q's container.
      const commitRes = await runStreamingCommand({
        bin: runtime.dockerBin,
        args: ["commit", session.containerName, snapshotImage],
        env,
        timeoutMs: 30_000
      })
      if (commitRes.exitCode !== 0) {
        throw new Error(`Failed to snapshot container ${session.containerName}: ${commitRes.combined.trim()}`)
      }
      createdSnapshotImage = true

      const bootVer = await runStreamingCommand({
        bin: runtime.dockerBin,
        args: [
          "run",
          "-d",
          "--name",
          verifyTag,
          "-w",
          verifierWorkdir,
          snapshotImage,
          "sleep",
          "infinity"
        ],
        env,
        timeoutMs: 25_000
      })
      if (bootVer.exitCode !== 0) {
        throw new Error(`Failed to start snapshot verifier container: ${bootVer.combined.trim()}`)
      }

      await runStreamingCommand({
        bin: runtime.dockerBin,
        args: ["exec", verifyTag, "mkdir", "-p", "/tests", "/logs/verifier"],
        env,
        timeoutMs: 8_000
      })
      const cpTests = await runStreamingCommand({
        bin: runtime.dockerBin,
        args: ["cp", `${testsDir}/.`, `${verifyTag}:/tests/`],
        env,
        timeoutMs: 15_000
      })
      if (cpTests.exitCode !== 0) {
        throw new Error(`Failed to stage /tests into verifier container: ${cpTests.combined.trim()}`)
      }
    }

    const timeoutMs = Math.min(Math.max(60, task.verifierTimeoutSec), 3_600) * 1000
    const execVer = await runStreamingCommand({
      bin: runtime.dockerBin,
      args: [
        "exec",
        "-w",
        verifierWorkdir,
        verifyTag,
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

    const rewardProbe = await runStreamingCommand({
      bin: runtime.dockerBin,
      args: [
        "exec",
        verifyTag,
        "/bin/sh",
        "-c",
        "if [ -f /logs/verifier/reward.txt ]; then cat /logs/verifier/reward.txt; elif [ -f /logs/verifier/reward.json ]; then cat /logs/verifier/reward.json; fi"
      ],
      env,
      timeoutMs: 8_000
    })
    const ctrfProbe = await runStreamingCommand({
      bin: runtime.dockerBin,
      args: [
        "exec",
        verifyTag,
        "/bin/sh",
        "-c",
        "if [ -f /logs/verifier/ctrf.json ]; then cat /logs/verifier/ctrf.json; fi"
      ],
      env,
      timeoutMs: 8_000
    })

    const reward = parseTBenchRewardOutput(rewardProbe.stdout, execVer.exitCode, execVer.timedOut)

    const ctrf = parseCtrfCriteria(ctrfProbe.stdout.trim())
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
    await runStreamingCommand({
      bin: runtime.dockerBin,
      args: ["rm", "-f", verifyTag],
      env,
      timeoutMs: 12_000
    }).catch((err) => {
      recordNonFatalError("tbenchRuntime.cleanupVerifyContainer", err, verifyTag)
    })
    if (createdSnapshotImage) {
      await runStreamingCommand({
        bin: runtime.dockerBin,
        args: ["rmi", "-f", snapshotImage],
        env,
        timeoutMs: 12_000
      }).catch((err) => {
        recordNonFatalError("tbenchRuntime.cleanupSnapshotImage", err, snapshotImage)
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
