// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Terminal-Bench Docker/Colima discovery & task image caching).
import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Data, Effect, FileSystem, Option, Path, type PlatformError } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  getAgentProcessEnv,
  loadTBenchRuntimeEnvConfig,
  loadTBenchRuntimeEnvConfigEffect
} from "../agentEnvConfig.ts"
import { resolveExecutableOnSystem } from "./tbenchCatalog.ts"
import {
  buildDockerEnv,
  fsExists,
  resolveDockerBinary,
  runStreamingCommand,
  type TBenchCommandRunner
} from "./tbenchCommandAndDockerEnv.ts"
import type {
  TBenchProgressCallbacks,
  TBenchRuntimeInfo,
  TBenchTaskDescriptor
} from "./tbenchTypes.ts"

const resolveColimaBinary = (env?: NodeJS.ProcessEnv): string | null =>
  resolveExecutableOnSystem("colima", getAgentProcessEnv(env))

export interface DockerSocketCandidate {
  readonly host: string | null
  readonly label: string
}

const listVisibleSubdirsEffect = (
  dir: string,
  errorLabel: string
): Effect.Effect<Array<string>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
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
  Effect.gen(function* () {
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
      pushHost(
        `unix://${pathSvc.join(envCfg.xdgRuntimeDir.value, "docker.sock")}`,
        "Rootless Docker"
      )
      pushHost(
        `unix://${pathSvc.join(envCfg.xdgRuntimeDir.value, "podman", "podman.sock")}`,
        "Podman"
      )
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

const listVisibleSubdirsSync = (dir: string, errorLabel: string): Array<string> => {
  try {
    if (!fs.statSync(dir).isDirectory()) return []
  } catch {
    return []
  }
  let names: Array<string>
  try {
    names = fs.readdirSync(dir)
  } catch (err) {
    recordNonFatalError(errorLabel, err, dir)
    return []
  }
  const out: Array<string> = []
  for (const name of names) {
    if (name.startsWith(".") || name.startsWith("_")) continue
    try {
      if (fs.statSync(path.join(dir, name)).isDirectory()) {
        out.push(name)
      }
    } catch {
      // ignore inaccessible child entry
    }
  }
  return out
}

export const discoverDockerSocketCandidates = (
  homeDir = os.homedir(),
  env?: NodeJS.ProcessEnv
): ReadonlyArray<DockerSocketCandidate> => {
  const envCfg = loadTBenchRuntimeEnvConfig(env)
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

  pushHost(`unix://${path.join(homeDir, ".docker", "run", "docker.sock")}`, "Docker Desktop")
  pushHost(`unix://${path.join(homeDir, ".orbstack", "run", "docker.sock")}`, "OrbStack")
  pushHost(`unix://${path.join(homeDir, ".rd", "docker.sock")}`, "Rancher Desktop")

  if (Option.isSome(envCfg.xdgRuntimeDir)) {
    pushHost(`unix://${path.join(envCfg.xdgRuntimeDir.value, "docker.sock")}`, "Rootless Docker")
    pushHost(`unix://${path.join(envCfg.xdgRuntimeDir.value, "podman", "podman.sock")}`, "Podman")
  }
  pushHost("unix:///var/run/docker.sock", "System Docker (/var/run/docker.sock)")

  const colimaRoot = path.join(homeDir, ".colima")
  const colimaEntries = listVisibleSubdirsSync(colimaRoot, "tbenchRuntime.discoverColimaSockets")
  const rankProfile = (name: string): number =>
    name === "default" ? 0 : name === "openagents" ? 1 : 2
  colimaEntries.sort((a, b) => rankProfile(a) - rankProfile(b) || a.localeCompare(b))
  for (const profile of colimaEntries) {
    pushHost(`unix://${path.join(colimaRoot, profile, "docker.sock")}`, `Colima (${profile})`)
  }

  const limaRoot = path.join(homeDir, ".lima")
  const limaEntries = listVisibleSubdirsSync(limaRoot, "tbenchRuntime.discoverLimaSockets").sort(
    (a, b) => a.localeCompare(b)
  )
  for (const inst of limaEntries) {
    pushHost(`unix://${path.join(limaRoot, inst, "sock", "docker.sock")}`, `Lima (${inst})`)
  }

  pushHost(null, "default docker context")
  return candidates
}

export const discoverColimaBootProfileEffect = (
  homeDir = os.homedir()
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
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

export const discoverColimaBootProfile = (homeDir = os.homedir()): string => {
  const colimaRoot = path.join(homeDir, ".colima")
  const dirs = listVisibleSubdirsSync(colimaRoot, "tbenchRuntime.discoverColimaBootProfile")
  const profiles: Array<string> = []
  for (const name of dirs) {
    if (
      fs.existsSync(path.join(colimaRoot, name, "colima.yaml")) ||
      fs.existsSync(path.join(colimaRoot, name, "docker.sock"))
    ) {
      profiles.push(name)
    }
  }
  if (profiles.includes("default")) return "default"
  if (profiles.includes("openagents")) return "openagents"
  profiles.sort((a, b) => a.localeCompare(b))
  if (profiles.length > 0) return profiles[0]!
  return "default"
}

export class TBenchGpuRequiredError extends Data.TaggedError("TBenchGpuRequiredError")<{
  readonly message: string
  readonly code: "skipped_gpu_required"
  readonly taskSlug: string
  readonly requiredGpus: number
  readonly gpuTypes: ReadonlyArray<string>
}> {
  constructor(task: Pick<TBenchTaskDescriptor, "slug" | "gpus" | "gpuTypes">) {
    const types = task.gpuTypes.length > 0 ? ` (${task.gpuTypes.join(", ")})` : ""
    super({
      message: `Task "${task.slug}" requires ${task.gpus} GPU(s)${types}, but the active Docker runtime has no NVIDIA GPU passthrough (status: skipped_gpu_required). Route to a CUDA host (e.g., coderos-4080 or GCP L4/H100 worker).`,
      code: "skipped_gpu_required",
      taskSlug: task.slug,
      requiredGpus: task.gpus,
      gpuTypes: task.gpuTypes
    })
    this.name = "TBenchGpuRequiredError"
  }
}

export const probeDockerDaemon = async (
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

  const socketCandidates = discoverDockerSocketCandidates(homeDir, env)

  for (const cand of socketCandidates) {
    if (cand.host?.startsWith("unix://")) {
      const sockPath = cand.host.slice("unix://".length)
      if (!fs.existsSync(sockPath)) continue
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

  const colimaBin = resolveColimaBinary(env)
  if (colimaBin) {
    const chosenProfile = discoverColimaBootProfile(homeDir)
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
    const sockExists = bootRes.exitCode === 0 && fs.existsSync(sockPath)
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
  Effect.gen(function* () {
    const fileSys = yield* FileSystem.FileSystem
    const pathSvc = yield* Path.Path
    const hash = crypto.createHash("sha256")
    const walk = (
      cur: string
    ): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
      Effect.gen(function* () {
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

export const computeDirectoryHash12 = async (dirPath: string): Promise<string> => {
  const hash = crypto.createHash("sha256")
  const walk = async (cur: string): Promise<void> => {
    const names = [...(await fsp.readdir(cur))].sort((a, b) => a.localeCompare(b))
    for (const name of names) {
      const full = path.join(cur, name)
      const rel = path.relative(dirPath, full)
      hash.update(rel)
      const st = await fsp.stat(full)
      if (st.isDirectory()) {
        await walk(full)
      } else if (st.isFile()) {
        hash.update(await fsp.readFile(full))
      }
    }
  }
  await walk(dirPath)
  return hash.digest("hex").slice(0, 12)
}

export const imageExistsLocally = async (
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

export const isDockerDiskExhaustionError = (output: string): boolean =>
  /no space left on device|ENOSPC|invalid signature|Could not create temporary file/i.test(output)

export const reclaimDockerBuildDiskSpace = async (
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
      ? await computeDirectoryHash12(envDir)
      : "prebuilt"
  const builtTag = `oa-tbench/${task.slug}:${localHash}`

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
    const isCached =
      !options.rebuild && cachedRes.exitCode === 0 && cachedRes.stdout.trim().length > 0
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
      throw new Error(
        `Failed to pull image ${task.dockerImage}: ${pullRes.combined.trim().slice(-600)}`
      )
    }
  }

  if (!task.hasEnvironmentDockerfile) {
    throw new Error(
      `Task ${task.slug} has neither a local environment/Dockerfile nor a pullable docker_image.`
    )
  }

  const buildLabel = `[tbench 3/5] docker build -t ${builtTag} environment/`
  progress?.onStatus?.(
    `Building task container ${builtTag}…`,
    `${task.suiteLabel} · ${task.category}`
  )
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
  if (buildRes.exitCode !== 0 && /already exists/i.test(buildRes.combined)) {
    for (let checkIdx = 0; checkIdx < 6; checkIdx += 1) {
      if (await imageExistsLocally(runtime, builtTag)) {
        progress?.onStepFinish?.(stepId, {
          commandLabel: buildLabel,
          exitCode: 0,
          timedOut: false,
          output: `Image ${builtTag} built concurrently by sibling worker; using cached image.`
        })
        return { imageTag: builtTag, source: "cached" }
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
  }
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
