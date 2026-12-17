#!/usr/bin/env node
// Firm reason: 6 (Approved scripts/ TypeScript workspace CLI — GCP 51-way parallel Terminal-Bench 4.1 fleet planner, provisioner, and teardown controller for project openagentsgemini).
/**
 * OpenAgents GCP 51-Way Parallel Terminal-Bench 4.1 Fleet Controller (`scripts/gcp-tbench-fleet/fleet.ts`).
 *
 * Maps full Terminal-Bench 4.1 (`51` tasks = `178` vCPUs + `2` GPU tasks) and blind Rung 3
 * (`90` paired trials) directly onto `openagentsgemini` (`157437760789`) VPC hardware:
 *   - `tier-a`: Zero-wait US (`4x c3d-highcpu-60` Spot + `1x g2-standard-24` L4 + live `us-central1` inference)
 *   - `tier-b`: Sweet-spot burst (`2x c3d-highcpu-180` Spot + `1x a3-highgpu-1g` Flex + `v6e-8` / `us-east5` pool)
 *   - `tier-c`: Absolute speed limit (`4x c4-highcpu-96` Spot + `2x a3-highgpu-1g` Flex + `4x v6e-8` Flex)
 *
 * Every provisioned VM enforces hypervisor-level `--max-run-duration` + `--instance-termination-action=DELETE`.
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  GCP_TBENCH_FLEET_PLAN_SCHEMA,
  TBENCH_WORKERS_MANIFEST_SCHEMA,
  buildParallelExecutionPlan,
  loadTBenchSplitsManifest,
  resolveSplitTaskSlugs,
  type GcpTBenchFleetPlanSchema,
  type TBenchBatchSplitSelector,
  type TBenchInferenceReplicaSpec,
  type TBenchWorkerNodeSpec,
  type TBenchWorkersManifestSchema
} from "../../packages/agent/src/q/tbench/index.ts"

export type GcpTBenchFleetTier = "tier-a" | "tier-b" | "tier-c"

export interface GcpTBenchWorkerBlueprint {
  readonly id: string
  readonly role: "cpu-sandbox" | "gpu-sandbox"
  readonly zone: string
  readonly machineType: string
  readonly provisioningModel: "SPOT" | "FLEX_START" | "STANDARD"
  readonly vcpus: number
  readonly memoryGb: number
  readonly gpus: number
  readonly gpuModel?: string | undefined
  readonly acceleratorType?: string | undefined
  readonly localSsdCount: number
  readonly estHourlyUsd: number
}

export interface GcpTBenchFleetPlan {
  readonly schema: GcpTBenchFleetPlanSchema
  readonly project: string
  readonly runTag: string
  readonly tier: GcpTBenchFleetTier
  readonly zone: string
  readonly split: TBenchBatchSplitSelector
  readonly kTrials: number
  readonly maxRunSeconds: number
  readonly dockerSnapshotName: string
  readonly artifactRegistryPrefix: string
  readonly gcsArtifactsPrefix: string
  readonly workers: ReadonlyArray<GcpTBenchWorkerBlueprint>
  readonly inferenceReplicas: ReadonlyArray<TBenchInferenceReplicaSpec>
  readonly totalCapacityVcpus: number
  readonly totalCapacityGpus: number
  readonly requiredVcpus: number
  readonly requiredGpus: number
  readonly estSweepMinutesLow: number
  readonly estSweepMinutesHigh: number
  readonly estSweepCostUsd: number
  readonly workerLoadSummary: ReadonlyArray<{
    readonly workerId: string
    readonly assignedTrials: number
    readonly assignedVcpus: number
    readonly capacityVcpus: number
    readonly assignedGpus: number
    readonly capacityGpus: number
  }>
  readonly unroutableGpuTasks: ReadonlyArray<string>
}

export const DEFAULT_GCP_PROJECT = "openagentsgemini"
export const DEFAULT_DOCKER_SNAPSHOT = "oa-tbench-v410-docker-snap"
export const DEFAULT_AR_PREFIX = "us-central1-docker.pkg.dev/openagentsgemini/openagents/tbench"
export const DEFAULT_GCS_ARTIFACTS_PREFIX = "gs://openagents-bench-artifacts/agent-q/tbench"

export const buildTierBlueprints = (
  tier: GcpTBenchFleetTier,
  runTag: string,
  zoneOverride?: string
): {
  readonly zone: string
  readonly workers: ReadonlyArray<GcpTBenchWorkerBlueprint>
  readonly defaultInferenceReplicas: ReadonlyArray<TBenchInferenceReplicaSpec>
  readonly inferenceHourlyUsd: number
} => {
  const safeTag = runTag.toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 20) || "tb41"

  if (tier === "tier-a") {
    const zone = zoneOverride || "us-central1-a"
    return {
      zone,
      workers: [
        ...Array.from({ length: 4 }, (_, i) => ({
          id: `oa-tb-${safeTag}-cpu-${i + 1}`,
          role: "cpu-sandbox" as const,
          zone,
          machineType: "c3d-highcpu-60",
          provisioningModel: "SPOT" as const,
          vcpus: 60,
          memoryGb: 120,
          gpus: 0,
          localSsdCount: 0,
          estHourlyUsd: 0.48
        })),
        {
          id: `oa-tb-${safeTag}-gpu-1`,
          role: "gpu-sandbox" as const,
          zone,
          machineType: "g2-standard-24",
          provisioningModel: "STANDARD" as const,
          vcpus: 24,
          memoryGb: 96,
          gpus: 2,
          gpuModel: "nvidia-l4",
          acceleratorType: "nvidia-l4",
          localSsdCount: 0,
          estHourlyUsd: 2.15
        }
      ],
      defaultInferenceReplicas: [
        {
          id: "oa-serve-us-v5e",
          baseUrl: "http://10.128.0.56:8093",
          model: "agent-q/agent-q",
          maxConcurrentSlots: 32,
          estAggTokPerSec: 1920
        }
      ],
      inferenceHourlyUsd: 11.33
    }
  }

  if (tier === "tier-b") {
    const zone = zoneOverride || "us-central1-a"
    return {
      zone,
      workers: [
        ...Array.from({ length: 2 }, (_, i) => ({
          id: `oa-tb-${safeTag}-cpu-${i + 1}`,
          role: "cpu-sandbox" as const,
          zone,
          machineType: "c3d-highcpu-180",
          provisioningModel: "SPOT" as const,
          vcpus: 180,
          memoryGb: 360,
          gpus: 0,
          localSsdCount: 0,
          estHourlyUsd: 1.44
        })),
        {
          id: `oa-tb-${safeTag}-gpu-1`,
          role: "gpu-sandbox" as const,
          zone,
          machineType: "a3-highgpu-1g",
          provisioningModel: "FLEX_START" as const,
          vcpus: 26,
          memoryGb: 234,
          gpus: 1,
          gpuModel: "nvidia-h100-80gb",
          acceleratorType: "nvidia-h100-80gb",
          localSsdCount: 0,
          estHourlyUsd: 5.23
        }
      ],
      defaultInferenceReplicas: [
        {
          id: "tpu-v6e-8-flex-1",
          baseUrl: "http://10.128.0.80:8093",
          model: "agent-q/agent-q",
          maxConcurrentSlots: 64,
          estAggTokPerSec: 3239
        }
      ],
      inferenceHourlyUsd: 12.96
    }
  }

  // `tier-c`: Absolute speed limit (4x c4-highcpu-96 + 2x H100 GPU sandboxes + 4x v6e-8 inference)
  const zone = zoneOverride || "us-central1-a"
  return {
    zone,
    workers: [
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `oa-tb-${safeTag}-cpu-${i + 1}`,
        role: "cpu-sandbox" as const,
        zone,
        machineType: "c4-highcpu-96",
        provisioningModel: "SPOT" as const,
        vcpus: 96,
        memoryGb: 192,
        gpus: 0,
        localSsdCount: 0,
        estHourlyUsd: 1.05
      })),
      ...Array.from({ length: 2 }, (_, i) => ({
        id: `oa-tb-${safeTag}-gpu-${i + 1}`,
        role: "gpu-sandbox" as const,
        zone,
        machineType: "a3-highgpu-1g",
        provisioningModel: "FLEX_START" as const,
        vcpus: 26,
        memoryGb: 234,
        gpus: 1,
        gpuModel: "nvidia-h100-80gb",
        acceleratorType: "nvidia-h100-80gb",
        localSsdCount: 0,
        estHourlyUsd: 5.23
      }))
    ],
    defaultInferenceReplicas: Array.from({ length: 4 }, (_, i) => ({
      id: `tpu-v6e-8-flex-${i + 1}`,
      baseUrl: `http://10.128.0.${80 + i}:8093`,
      model: "agent-q/agent-q",
      maxConcurrentSlots: 32,
      estAggTokPerSec: 3239
    })),
    inferenceHourlyUsd: 12.96 * 4
  }
}

export const buildGcpTBenchFleetPlan = (options: {
  readonly tier: GcpTBenchFleetTier
  readonly split: TBenchBatchSplitSelector
  readonly kTrials?: number | undefined
  readonly runTag?: string | undefined
  readonly zone?: string | undefined
  readonly project?: string | undefined
  readonly maxRunSeconds?: number | undefined
  readonly inferenceEndpoints?: ReadonlyArray<string> | undefined
  readonly splitsFilePath?: string | undefined
}): GcpTBenchFleetPlan => {
  const project = options.project || DEFAULT_GCP_PROJECT
  const runTag = options.runTag || new Date().toISOString().slice(5, 16).replace(/[-:T]/g, "")
  const kTrials = Math.max(1, Math.floor(options.kTrials ?? 1))
  const maxRunSeconds = Math.min(21_600, Math.max(600, Math.floor(options.maxRunSeconds ?? 3_600)))

  const manifest = loadTBenchSplitsManifest({ splitsFilePath: options.splitsFilePath })
  if (!manifest) {
    throw new Error("Could not load evals/terminal-bench/splits/tb41-splits.json")
  }
  const { slugs, suite } = resolveSplitTaskSlugs(manifest, options.split)
  const planTasks = slugs.map((slug) => {
    const meta = manifest.tasks[slug]
    return {
      slug,
      suite: (meta ? "tb4" : suite) as "tb4" | "tb2",
      category: meta?.category ?? "TB2",
      cpus: meta?.cpus ?? 2,
      gpus: meta?.gpus ?? 0
    }
  })

  const bp = buildTierBlueprints(options.tier, runTag, options.zone)
  const inferenceReplicas: ReadonlyArray<TBenchInferenceReplicaSpec> =
    options.inferenceEndpoints && options.inferenceEndpoints.length > 0
      ? options.inferenceEndpoints.map((url, idx) => ({
          id: `custom-replica-${idx + 1}`,
          baseUrl: url,
          maxConcurrentSlots: 32,
          estAggTokPerSec: 2000
        }))
      : bp.defaultInferenceReplicas

  const workerSpecs: ReadonlyArray<TBenchWorkerNodeSpec> = bp.workers.map((w) => ({
    id: w.id,
    host: w.id,
    transport: "ssh",
    zone: w.zone,
    machineType: w.machineType,
    vcpus: w.vcpus,
    memoryGb: w.memoryGb,
    gpus: w.gpus,
    gpuModel: w.gpuModel
  }))

  const execPlan = buildParallelExecutionPlan({
    tasks: planTasks,
    workers: workerSpecs,
    inferenceReplicas,
    mode: "eval",
    kTrials
  })

  const totalCapacityVcpus = bp.workers.reduce((s, w) => s + w.vcpus, 0)
  const totalCapacityGpus = bp.workers.reduce((s, w) => s + w.gpus, 0)
  const requiredVcpus = planTasks.reduce((s, t) => s + t.cpus, 0) * kTrials
  const requiredGpus = planTasks.reduce((s, t) => s + t.gpus, 0) * kTrials

  // Physics-based wall-clock estimate (inference + straggler tool/verify floor)
  const totalDecodeTokens = planTasks.length * kTrials * 11_000
  const aggTokPerSec = inferenceReplicas.reduce((s, r) => s + (r.estAggTokPerSec ?? 1500), 0)
  const inferMinutes = totalDecodeTokens / Math.max(200, aggTokPerSec) / 60
  const cpuWaves = Math.max(1, requiredVcpus / Math.max(1, totalCapacityVcpus))
  const stragglerFloorMin = options.tier === "tier-c" ? 3.5 : options.tier === "tier-b" ? 4.5 : 5.5
  const estSweepMinutesLow = Number(
    Math.max(stragglerFloorMin, inferMinutes * 1.15 * cpuWaves).toFixed(1)
  )
  const estSweepMinutesHigh = Number((estSweepMinutesLow + 2.5).toFixed(1))

  const sandboxHourlyUsd = bp.workers.reduce((s, w) => s + w.estHourlyUsd, 0)
  const totalHourlyUsd = sandboxHourlyUsd + bp.inferenceHourlyUsd
  const estSweepCostUsd = Number((((estSweepMinutesLow + estSweepMinutesHigh) / 2 / 60) * totalHourlyUsd).toFixed(2))

  return {
    schema: GCP_TBENCH_FLEET_PLAN_SCHEMA,
    project,
    runTag,
    tier: options.tier,
    zone: bp.zone,
    split: options.split,
    kTrials,
    maxRunSeconds,
    dockerSnapshotName: DEFAULT_DOCKER_SNAPSHOT,
    artifactRegistryPrefix: DEFAULT_AR_PREFIX,
    gcsArtifactsPrefix: DEFAULT_GCS_ARTIFACTS_PREFIX,
    workers: bp.workers,
    inferenceReplicas,
    totalCapacityVcpus,
    totalCapacityGpus,
    requiredVcpus,
    requiredGpus,
    estSweepMinutesLow,
    estSweepMinutesHigh,
    estSweepCostUsd,
    workerLoadSummary: execPlan.workerLoadSummary,
    unroutableGpuTasks: execPlan.unroutableGpuTasks
  }
}

export const buildGcloudProvisionCommands = (
  plan: GcpTBenchFleetPlan,
  options?: {
    readonly startupScriptPath?: string | undefined
    readonly dockerSnapshotExists?: boolean | undefined
  }
): ReadonlyArray<ReadonlyArray<string>> => {
  const startupScript = options?.startupScriptPath
  return plan.workers.map((w) => {
    const args: Array<string> = [
      "gcloud",
      "compute",
      "instances",
      "create",
      w.id,
      `--project=${plan.project}`,
      `--zone=${w.zone}`,
      `--machine-type=${w.machineType}`,
      `--max-run-duration=${plan.maxRunSeconds}s`,
      "--instance-termination-action=DELETE",
      "--image-project=ubuntu-os-cloud",
      "--image-family=ubuntu-2404-lts-amd64",
      "--boot-disk-size=150GB",
      "--boot-disk-type=hyperdisk-balanced",
      "--scopes=cloud-platform",
      `--labels=openagents-role=tbench-worker,openagents-tier=${plan.tier},openagents-run=${plan.runTag}`
    ]

    if (w.provisioningModel === "SPOT") {
      args.push("--provisioning-model=SPOT")
    } else if (w.provisioningModel === "FLEX_START") {
      args.push("--provisioning-model=FLEX_START", "--request-valid-for-duration=840s")
    }

    if (w.role === "gpu-sandbox" && w.acceleratorType && !w.machineType.startsWith("g2-") && !w.machineType.startsWith("a3-")) {
      args.push(`--accelerator=type=${w.acceleratorType},count=${w.gpus}`)
    }
    if (w.role === "gpu-sandbox") {
      args.push("--maintenance-policy=TERMINATE")
    }

    for (let s = 0; s < w.localSsdCount; s += 1) {
      args.push("--local-ssd=interface=NVME")
    }

    if (options?.dockerSnapshotExists) {
      args.push(
        `--create-disk=name=${w.id}-docker,source-snapshot=${plan.dockerSnapshotName},type=hyperdisk-balanced,auto-delete=yes,device-name=tbench-docker`
      )
    }

    if (startupScript) {
      args.push(`--metadata-from-file=startup-script=${startupScript}`)
    }
    args.push(
      `--metadata=OA_TBENCH_AR_PREFIX=${plan.artifactRegistryPrefix},OA_TBENCH_RUN_TAG=${plan.runTag},OA_TBENCH_ROLE=${w.role}`
    )

    return args
  })
}

export const buildGcloudTeardownCommands = (
  plan: GcpTBenchFleetPlan
): ReadonlyArray<ReadonlyArray<string>> => {
  const byZone = new Map<string, Array<string>>()
  for (const w of plan.workers) {
    const list = byZone.get(w.zone) ?? []
    list.push(w.id)
    byZone.set(w.zone, list)
  }
  return [...byZone.entries()].map(([zone, names]) => [
    "gcloud",
    "compute",
    "instances",
    "delete",
    ...names,
    `--project=${plan.project}`,
    `--zone=${zone}`,
    "--quiet"
  ])
}

export const exportRunnerFleetManifest = (
  plan: GcpTBenchFleetPlan,
  options?: {
    readonly resolvedIpByWorkerId?: Readonly<Record<string, string>> | undefined
    readonly transport?: "gcloud-ssh" | "ssh" | undefined
  }
): {
  readonly schema: TBenchWorkersManifestSchema
  readonly project: string
  readonly runTag: string
  readonly inferenceReplicas: ReadonlyArray<TBenchInferenceReplicaSpec>
  readonly workers: ReadonlyArray<TBenchWorkerNodeSpec>
} => {
  const transport = options?.transport ?? "gcloud-ssh"
  const ipMap = options?.resolvedIpByWorkerId ?? {}
  return {
    schema: TBENCH_WORKERS_MANIFEST_SCHEMA,
    project: plan.project,
    runTag: plan.runTag,
    inferenceReplicas: plan.inferenceReplicas,
    workers: plan.workers.map((w) => ({
      id: w.id,
      host: ipMap[w.id] ?? w.id,
      transport,
      project: plan.project,
      zone: w.zone,
      machineType: w.machineType,
      vcpus: w.vcpus,
      memoryGb: w.memoryGb,
      gpus: w.gpus,
      gpuModel: w.gpuModel,
      workdir: "/opt/openagents"
    }))
  }
}

// ---- CLI Entrypoint ----

const isDirectEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isDirectEntrypoint) {
  const argv = process.argv.slice(2)
  const cmd = argv[0] || "plan"
  let tier: GcpTBenchFleetTier = "tier-a"
  let split: TBenchBatchSplitSelector = "tb41_all"
  let kTrials = 1
  let runTag = "tb41"
  let zone: string | undefined
  let project = DEFAULT_GCP_PROJECT
  let maxRunSeconds = 3_600
  let dryRun = false
  let dockerSnapshotExists = false
  let transport: "gcloud-ssh" | "ssh" = "gcloud-ssh"
  let jsonOut = ""
  let endpoints: Array<string> = []

  for (let i = 1; i < argv.length; i += 1) {
    const a = argv[i]
    const next = () => argv[++i] ?? ""
    if (a === "--tier") tier = next() as GcpTBenchFleetTier
    else if (a === "--split") split = next() as TBenchBatchSplitSelector
    else if (a === "--k") kTrials = Math.max(1, Number(next()) || 1)
    else if (a === "--run-tag") runTag = next()
    else if (a === "--zone") zone = next()
    else if (a === "--project") project = next()
    else if (a === "--max-run-seconds") maxRunSeconds = Math.max(600, Number(next()) || 3600)
    else if (a === "--inference-endpoints")
      endpoints = next()
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    else if (a === "--dry-run") dryRun = true
    else if (a === "--docker-snapshot-exists") dockerSnapshotExists = true
    else if (a === "--transport") transport = next() === "ssh" ? "ssh" : "gcloud-ssh"
    else if (a === "--json-out") jsonOut = next()
  }

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
  const startupScriptPath = path.join(repoRoot, "scripts", "gcp-tbench-fleet", "worker-startup.sh")
  const plan = buildGcpTBenchFleetPlan({
    tier,
    split,
    kTrials,
    runTag,
    zone,
    project,
    maxRunSeconds,
    inferenceEndpoints: endpoints,
    splitsFilePath: path.join(repoRoot, "docs", "agent-q", "splits", "tb41-splits.json")
  })

  if (cmd === "plan") {
    console.log(JSON.stringify(plan, null, 2))
  } else if (cmd === "fleet-json") {
    const manifest = exportRunnerFleetManifest(plan, { transport })
    const body = `${JSON.stringify(manifest, null, 2)}\n`
    if (jsonOut) {
      fs.mkdirSync(path.dirname(path.resolve(jsonOut)), { recursive: true })
      fs.writeFileSync(path.resolve(jsonOut), body, "utf8")
    }
    console.log(body)
  } else if (cmd === "up") {
    const cmds = buildGcloudProvisionCommands(plan, { startupScriptPath, dockerSnapshotExists })
    for (const c of cmds) {
      if (dryRun) {
        console.log(c.join(" "))
      } else {
        execFileSync(c[0]!, c.slice(1), { stdio: "inherit" })
      }
    }
  } else if (cmd === "down") {
    const cmds = buildGcloudTeardownCommands(plan)
    for (const c of cmds) {
      if (dryRun) {
        console.log(c.join(" "))
      } else {
        execFileSync(c[0]!, c.slice(1), { stdio: "inherit" })
      }
    }
  } else {
    console.error(`Unknown subcommand "${cmd}". Expected: plan | fleet-json | up | down`)
    process.exit(2)
  }
}
