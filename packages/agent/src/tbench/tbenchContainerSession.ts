// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Terminal-Bench container & compose session lifecycle).
import crypto from "node:crypto"
import fsp from "node:fs/promises"
import path from "node:path"
import { Duration, Effect, FileSystem } from "effect"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { syncPersistenceRuntime } from "../syncPersistenceLayer.ts"
import {
  detectComposeVncEndpoint,
  parseDockerComposeServices,
  resolveOpenAgentsHomeDir
} from "./tbenchCatalog.ts"
import {
  buildDockerEnv,
  detectDockerComposeCommand,
  runStreamingCommand,
  runWithNodeFs,
  type TBenchCommandRunner
} from "./tbenchCommandAndDockerEnv.ts"
import {
  buildComposePsArgs,
  buildComposeUpArgs,
  buildHarborBaseComposeYaml,
  buildTBenchComposeEnvVars,
  ensureDockerDiskHeadroom,
  formatDotEnvFile,
  inspectComposeServices,
  readComposeServiceLogs,
  sanitizeDockerToken,
  teardownComposeProject
} from "./tbenchComposeAndDisk.ts"
import {
  TBenchGpuRequiredError,
  isDockerDiskExhaustionError,
  reclaimDockerBuildDiskSpace
} from "./tbenchRuntimeDiscoveryAndImages.ts"
import type {
  TBenchActiveContainerSession,
  TBenchComposeServiceStatus,
  TBenchProgressCallbacks,
  TBenchRuntimeInfo,
  TBenchTaskDescriptor
} from "./tbenchTypes.ts"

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
    Effect.gen(function* () {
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
      Effect.gen(function* () {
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
        await syncPersistenceRuntime.runPromise(Effect.sleep(Duration.millis(pollIntervalMs)))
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
        Effect.gen(function* () {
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

  await runner({
    bin: runtime.dockerBin,
    args: ["cp", `${containerName}:${containerWorkdir}/.`, hostMirrorDir],
    env: buildDockerEnv(runtime.dockerHost),
    timeoutMs: 15_000
  }).catch((err) => {
    recordNonFatalError("tbenchRuntime.copyInitialWorkspace", err, containerName)
  })

  const initialFiles = await runWithNodeFs(
    Effect.gen(function* () {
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
