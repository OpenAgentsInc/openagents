// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — Terminal-Bench Docker Compose & disk headroom helpers).
import fs from "node:fs"
import path from "node:path"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  buildDockerEnv,
  detectDockerComposeCommand,
  runStreamingCommand,
  type TBenchCommandRunner
} from "./tbenchCommandAndDockerEnv.ts"
import type {
  TBenchComposeCommandSpec,
  TBenchComposeServiceStatus,
  TBenchProgressCallbacks,
  TBenchRuntimeInfo,
  TBenchTaskDescriptor
} from "./tbenchTypes.ts"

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

export const ensureDockerDiskHeadroom = async (options: {
  readonly runtime: Pick<TBenchRuntimeInfo, "dockerBin" | "dockerHost">
  readonly keepImageTag?: string | undefined
  readonly reclaimableThresholdBytes?: number | undefined
  readonly totalThresholdBytes?: number | undefined
  readonly progress?: TBenchProgressCallbacks | undefined
  readonly stepId?: string | undefined
  readonly runCommand?: TBenchCommandRunner | undefined
}): Promise<DockerDiskHeadroomResult> => {
  if (process.env["OA_TBENCH_DISABLE_PRUNE"] === "1") {
    return { checked: false, pruned: false, totalBytes: 0, reclaimableBytes: 0, prunedImages: [] }
  }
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

export const sanitizeDockerToken = (raw: string): string =>
  raw
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28) || "default"

export const teardownComposeProject = async (options: {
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
