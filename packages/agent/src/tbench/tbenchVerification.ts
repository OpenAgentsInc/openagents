// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Terminal-Bench clean snapshot & separate-container verifier).
import crypto from "node:crypto"
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  buildDockerEnv,
  detectDockerComposeCommand,
  runStreamingCommand,
  type TBenchCommandRunner
} from "./tbenchCommandAndDockerEnv.ts"
import { buildComposePsArgs, sanitizeDockerToken } from "./tbenchComposeAndDisk.ts"
import {
  computeDirectoryHash12,
  imageExistsLocally,
  isDockerDiskExhaustionError,
  reclaimDockerBuildDiskSpace
} from "./tbenchRuntimeDiscoveryAndImages.ts"
import type {
  TBenchActiveContainerSession,
  TBenchArtifactSpec,
  TBenchProgressCallbacks,
  TBenchTestCriterionResult,
  TBenchVerificationResult
} from "./tbenchTypes.ts"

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

export const parseCtrfCriteria = (
  rawJson: string
): {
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

  const hasVerifyFile = fs.existsSync(path.join(testsDir, "test.sh"))
  if (!task.hasVerifyScript || !hasVerifyFile) {
    throw new Error(`Task ${task.slug} does not have a tests/test.sh verifier script.`)
  }

  const label = `[tbench verify] Official Terminal-Bench verifier (${task.verifierEnvironmentMode} sandbox)`
  progress?.onStatus?.(
    `Running Terminal-Bench verifier (${task.slug})…`,
    `${task.verifierEnvironmentMode} sandbox`
  )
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
        const verHash = await computeDirectoryHash12(testsDir)
        resolvedVerImage = `oa-tbench-verifier/${sanitizeDockerToken(task.slug)}:${verHash}`
        const cachedVer = await runner({
          bin: runtime.dockerBin,
          args: ["image", "inspect", "--format", "{{.Id}} ({{.Architecture}})", resolvedVerImage],
          env,
          timeoutMs: 8_000
        })
        if (cachedVer.exitCode !== 0) {
          progress?.onStatus?.(
            `Building verifier sandbox image (${task.slug})…`,
            "tests/Dockerfile"
          )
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
          if (buildVer.exitCode !== 0 && /already exists/i.test(buildVer.combined)) {
            await new Promise((resolve) => setTimeout(resolve, 2_000))
            const checkVer = await runner({
              bin: runtime.dockerBin,
              args: ["image", "inspect", resolvedVerImage],
              env,
              timeoutMs: 15_000
            })
            if (checkVer.exitCode === 0) {
              buildVer = { ...buildVer, exitCode: 0, timedOut: false }
            } else {
              buildVer = await runVerifierBuild()
            }
          }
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
            ? ((await resolveComposeServiceContainerId({
                session,
                service: art.service,
                env,
                runCommand: runner
              })) ?? session.containerName)
            : session.containerName
        const copySpec = resolveSeparateVerifierArtifactCopySpec(art.source)
        const targetContainerDir = art.target
          ? resolveSeparateVerifierArtifactCopySpec(art.target).targetContainerDir
          : copySpec.targetContainerDir
        const localSlot = path.join(stageArtifactsDir, `art-${idx}`)
        await fsp.mkdir(localSlot, { recursive: true })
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
        throw new Error(
          `Failed to stage /tests into verifier container: ${cpTests.combined.trim()}`
        )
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

    if (
      expectsCtrfReport &&
      !execVer.timedOut &&
      ctrf.total === 0 &&
      parseTBenchRewardOutput(rewardProbe.stdout, execVer.exitCode, execVer.timedOut) < 0.999
    ) {
      await runner({
        bin: runtime.dockerBin,
        args: [
          "exec",
          targetVerifyContainer,
          "rm",
          "-f",
          "/logs/verifier/reward.txt",
          "/logs/verifier/reward.json",
          "/logs/verifier/ctrf.json"
        ],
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
      await fsp.rm(cleanupDir, { recursive: true, force: true }).catch((err) => {
        recordNonFatalError("tbenchRuntime.cleanupStageArtifactsDir", err, cleanupDir)
      })
    }
  }
}
