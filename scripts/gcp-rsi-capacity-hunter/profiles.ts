/**
 * OpenAgents GCP DWS Flex-Start Capacity Hunter — Device Profiles & RSI Workloads
 *
 * Maps scarce GCP Flex-Start accelerator profiles directly to OpenAgents RSI-as-a-Service
 * dogfood loops (`docs/rsi/DOGFOODING_CATALOG.md`), Cloud TPU `v2alpha1` `queuedResources`
 * Flex-Start slices (`docs/research/2026-12-10-psionic-tpu-fleet-dual-mode-scheduling-spec.md`),
 * and Sarah voice coding continual training:
 *  - D6 (`rsi:behavioral-surgery`): Qwen4-35B-A3B 40-layer null-space surgical LoRA (`tpu7x`, `v5p-8`, `v6e-8`)
 *  - P0/P1 Serve Upgrade: `v6e-4` (`128 GiB` HBM) US serving cost-efficiency slice
 *  - D1 (`rsi:agent-q-tbench`) + D9 (Sarah Voice Coding Agent): RTX PRO 6000 / H100 eval & voice LoRA
 */

export type ProfileTriggerMode = "scarce_autograb" | "queue_only"
export type CapacityResourceKind = "gce_instance" | "tpu_queued_resource"
export type CapacityProvisioningModel = "FLEX_START" | "SPOT"

export interface DurationWaterfallTier {
  readonly id: string
  readonly label: string
  readonly maxRunSeconds: number
  readonly provisioningModel: CapacityProvisioningModel
  readonly requestValidForSeconds: number
}

export const MAX_FLEX_START_RUN_SECONDS = 604_800 // 7 days (168h) GCP DWS Flex-Start max

export const TPU7X_DURATION_WATERFALL: ReadonlyArray<DurationWaterfallTier> = [
  {
    id: "168h",
    label: "7d (168h) FLEX_START",
    maxRunSeconds: 604_800,
    provisioningModel: "FLEX_START",
    requestValidForSeconds: 780
  },
  {
    id: "72h",
    label: "3d (72h) FLEX_START",
    maxRunSeconds: 259_200,
    provisioningModel: "FLEX_START",
    requestValidForSeconds: 780
  },
  {
    id: "24h",
    label: "24h FLEX_START",
    maxRunSeconds: 86_400,
    provisioningModel: "FLEX_START",
    requestValidForSeconds: 780
  },
  {
    id: "6h",
    label: "6h FLEX_START",
    maxRunSeconds: 21_600,
    provisioningModel: "FLEX_START",
    requestValidForSeconds: 780
  },
  {
    id: "spot",
    label: "6h SPOT (last resort)",
    maxRunSeconds: 21_600,
    provisioningModel: "SPOT",
    requestValidForSeconds: 0
  }
]

export interface CapacityProfile {
  readonly id: string
  readonly displayName: string
  readonly zone: string
  readonly resourceKind?: CapacityResourceKind
  readonly machineType: string
  readonly tpuAcceleratorType?: string
  readonly tpuRuntimeVersion?: string
  readonly acceleratorSummary: string
  readonly bootDiskSizeGb?: number
  readonly bootDiskType?: "hyperdisk-balanced" | "pd-balanced"
  readonly sourceImage?: string
  readonly guestAccelerators?: ReadonlyArray<{
    readonly acceleratorType: string
    readonly acceleratorCount: number
  }>
  readonly maxRunSeconds: number
  readonly requestValidForSeconds: number
  readonly estHourlyUsd: number
  readonly estMaxCostUsd: number
  readonly rsiLoopId: string
  readonly rsiObjective: string
  readonly triggerMode: ProfileTriggerMode
  readonly holdOnExit?: boolean
  readonly cooldownHours?: number
  readonly durationWaterfall?: ReadonlyArray<DurationWaterfallTier>
}

export interface QueuedRsiJob {
  readonly jobId: string
  readonly loopId: string
  readonly title: string
  readonly preferredProfiles: ReadonlyArray<string>
  readonly startupScriptUrl?: string
  readonly extraEnv?: Readonly<Record<string, string>>
  readonly maxRunSeconds?: number
  readonly notifyEmail?: string
  readonly createdAtIso?: string
}

export const DEFAULT_GCS_BUCKET = "openagentsgemini-psionic-ergo-us"
export const DEFAULT_HUNTER_PREFIX = "rsi-capacity-hunter"
export const DEFAULT_FLEET_QUEUE_PREFIX = "tpu-fleet/queue"

const TPU7X_IMAGE =
  "projects/ubuntu-os-accelerator-images/global/images/family/ubuntu-accel-2404-amd64-tpu-tpu7x"

export const CAPACITY_PROFILES: ReadonlyArray<CapacityProfile> = [
  // ---- 1. GCE Ironwood TPU7x Profiles (Empirically Verified Quota Zones: us-central1-c / us-central1-b) ----
  // NOTE: us-east5 is excluded for TPU7x because TPUS_PER_TPU_FAMILY=0 for TPU7X in us-east5.
  // All Ironwood TPU7x profiles cascade longest-first (168h -> 72h -> 24h -> 6h -> SPOT),
  // keep holdOnExit=true (zero shutdown on script exit), and set cooldownHours=0 so v7s stay busy.
  {
    id: "tpu7x-1t-sarah-surgery",
    displayName: "Ironwood TPU7x 1-chip (us-central1-c, 192 GiB HBM3E)",
    zone: "us-central1-c",
    resourceKind: "gce_instance",
    machineType: "tpu7x-standard-1t",
    acceleratorSummary: "1x Ironwood TPU7x (2 PJRT cores, 192 GiB HBM3E)",
    bootDiskSizeGb: 250,
    bootDiskType: "hyperdisk-balanced",
    sourceImage: TPU7X_IMAGE,
    maxRunSeconds: 604_800,
    requestValidForSeconds: 780,
    estHourlyUsd: 5.0,
    estMaxCostUsd: 840.0,
    rsiLoopId: "D6",
    rsiObjective:
      "Zealots/Dragoons & Sarah-Soul continual Ironwood training (run-tpu7x-next.sh, zero-Python PJRT)",
    triggerMode: "scarce_autograb",
    holdOnExit: true,
    cooldownHours: 0,
    durationWaterfall: TPU7X_DURATION_WATERFALL
  },
  {
    id: "tpu7x-1t-uc1b-surgery",
    displayName: "Ironwood TPU7x 1-chip (us-central1-b, 192 GiB HBM3E)",
    zone: "us-central1-b",
    resourceKind: "gce_instance",
    machineType: "tpu7x-standard-1t",
    acceleratorSummary: "1x Ironwood TPU7x (2 PJRT cores, 192 GiB HBM3E)",
    bootDiskSizeGb: 250,
    bootDiskType: "hyperdisk-balanced",
    sourceImage: TPU7X_IMAGE,
    maxRunSeconds: 604_800,
    requestValidForSeconds: 780,
    estHourlyUsd: 5.0,
    estMaxCostUsd: 840.0,
    rsiLoopId: "D6",
    rsiObjective:
      "Zealots/Dragoons & Sarah-Soul continual Ironwood training (us-central1-b 64-chip quota zone)",
    triggerMode: "scarce_autograb",
    holdOnExit: true,
    cooldownHours: 0,
    durationWaterfall: TPU7X_DURATION_WATERFALL
  },
  {
    id: "tpu7x-1t-ue1b-surgery",
    displayName: "Ironwood TPU7x 1-chip (us-east1-b, 192 GiB HBM3E)",
    zone: "us-east1-b",
    resourceKind: "gce_instance",
    machineType: "tpu7x-standard-1t",
    acceleratorSummary: "1x Ironwood TPU7x (2 PJRT cores, 192 GiB HBM3E)",
    bootDiskSizeGb: 250,
    bootDiskType: "hyperdisk-balanced",
    sourceImage: TPU7X_IMAGE,
    maxRunSeconds: 604_800,
    requestValidForSeconds: 780,
    estHourlyUsd: 5.0,
    estMaxCostUsd: 840.0,
    rsiLoopId: "D6",
    rsiObjective:
      "Zealots/Dragoons & Sarah-Soul Ironwood training (us-east1-b queue-only expansion)",
    triggerMode: "queue_only",
    holdOnExit: true,
    cooldownHours: 0,
    durationWaterfall: TPU7X_DURATION_WATERFALL
  },
  {
    id: "tpu7x-1t-ew2a-surgery",
    displayName: "Ironwood TPU7x 1-chip (europe-west2-a, 192 GiB HBM3E)",
    zone: "europe-west2-a",
    resourceKind: "gce_instance",
    machineType: "tpu7x-standard-1t",
    acceleratorSummary: "1x Ironwood TPU7x (2 PJRT cores, 192 GiB HBM3E)",
    bootDiskSizeGb: 250,
    bootDiskType: "hyperdisk-balanced",
    sourceImage: TPU7X_IMAGE,
    maxRunSeconds: 604_800,
    requestValidForSeconds: 780,
    estHourlyUsd: 5.5,
    estMaxCostUsd: 924.0,
    rsiLoopId: "D6",
    rsiObjective:
      "Zealots/Dragoons & Sarah-Soul Ironwood training (europe-west2-a queue-only expansion)",
    triggerMode: "queue_only",
    holdOnExit: true,
    cooldownHours: 0,
    durationWaterfall: TPU7X_DURATION_WATERFALL
  },
  {
    id: "tpu7x-4t-sarah-batch",
    displayName: "Ironwood TPU7x 4-chip (us-central1-c, 768 GiB HBM3E)",
    zone: "us-central1-c",
    resourceKind: "gce_instance",
    machineType: "tpu7x-standard-4t",
    acceleratorSummary: "4x Ironwood TPU7x (8 PJRT cores, 768 GiB HBM3E)",
    bootDiskSizeGb: 250,
    bootDiskType: "hyperdisk-balanced",
    sourceImage: TPU7X_IMAGE,
    maxRunSeconds: 604_800,
    requestValidForSeconds: 780,
    estHourlyUsd: 18.0,
    estMaxCostUsd: 3024.0,
    rsiLoopId: "D6",
    rsiObjective:
      "EP8 Zealots/Dragoons & Qwen4-35B-A3B multi-cartridge Ironwood training (us-central1-c)",
    triggerMode: "scarce_autograb",
    holdOnExit: true,
    cooldownHours: 0,
    durationWaterfall: TPU7X_DURATION_WATERFALL
  },
  {
    id: "tpu7x-4t-dq4a-deepseek-surgery",
    displayName: "Ironwood TPU7x 4-chip DQ4A Surgery (us-central1-c, 768 GiB HBM3E)",
    zone: "us-central1-c",
    resourceKind: "gce_instance",
    machineType: "tpu7x-standard-4t",
    acceleratorSummary: "4x Ironwood TPU7x (8 PJRT cores, 768 GiB HBM3E)",
    bootDiskSizeGb: 350,
    bootDiskType: "hyperdisk-balanced",
    sourceImage: TPU7X_IMAGE,
    maxRunSeconds: 604_800,
    requestValidForSeconds: 780,
    estHourlyUsd: 18.0,
    estMaxCostUsd: 3024.0,
    rsiLoopId: "D6-dq4a",
    rsiObjective:
      "DQ4A DeepSeek-V4.1-Flash-1214 (8108c1f4) L15..L42 MLA Bounded-IPO Surgical LoRA (frozen 256+1 MoE & 202.8 GB Engram, DSpark MTP >= 0.72)",
    triggerMode: "queue_only",
    holdOnExit: true,
    cooldownHours: 0,
    durationWaterfall: TPU7X_DURATION_WATERFALL
  },
  {
    id: "tpu-v6e8-dq4a-deepseek-flex",
    displayName: "Cloud TPU v6e-8 DQ4A Flex-Start (us-east5-b, 256 GiB HBM3e)",
    zone: "us-east5-b",
    resourceKind: "tpu_queued_resource",
    machineType: "ct6e-standard-8t",
    tpuAcceleratorType: "v6e-8",
    tpuRuntimeVersion: "v2-alpha-tpuv6e",
    acceleratorSummary: "8x Trillium TPU v6e (256 GiB HBM3e)",
    maxRunSeconds: 10_800,
    requestValidForSeconds: 840,
    estHourlyUsd: 10.8,
    estMaxCostUsd: 32.4,
    rsiLoopId: "D6-dq4a",
    rsiObjective:
      "DQ4A tenant-specific L-F deepseek_v41 MLA Surgical LoRA (q_a/q_b/kv_a/kv_b/o on L15..L42, var_keep >= 0.85)",
    triggerMode: "queue_only"
  },

  // ---- 2. Cloud TPU v2alpha1 QueuedResource Flex-Start Profiles (Empirically Verified ACCEPTED) ----
  // NOTE: Excludes unsupported zone/type pairs (v6e in us-east1-d/us-central1-b/us-west1-c; v5p-8 in europe-west4-b).
  {
    id: "tpu-v5p8-ue5a-flex",
    displayName: "Cloud TPU v5p-8 Flex-Start (us-east5-a, 380 GiB HBM)",
    zone: "us-east5-a",
    resourceKind: "tpu_queued_resource",
    machineType: "v5p-8",
    tpuAcceleratorType: "v5p-8",
    tpuRuntimeVersion: "v2-alpha-tpuv5",
    acceleratorSummary: "4x TPU v5p chips (8 cores, 380 GiB HBM2e, 459 TFLOPS/chip)",
    maxRunSeconds: 7_200,
    requestValidForSeconds: 840,
    estHourlyUsd: 16.8,
    estMaxCostUsd: 33.6,
    rsiLoopId: "D6",
    rsiObjective:
      "Queue-driven high-HBM (380 GiB) long-context Qwen4-35B-A3B surgical LoRA & cartridge distillation via Cloud TPU v2alpha1 Flex-Start",
    triggerMode: "queue_only"
  },
  {
    id: "tpu-v6e8-uc1a-flex",
    displayName: "Cloud TPU Trillium v6e-8 Flex-Start (us-central1-a, 256 GiB HBM)",
    zone: "us-central1-a",
    resourceKind: "tpu_queued_resource",
    machineType: "v6e-8",
    tpuAcceleratorType: "v6e-8",
    tpuRuntimeVersion: "v2-alpha-tpuv6e",
    acceleratorSummary: "8x Trillium v6e chips (256 GiB HBM, co-located with GCS bucket)",
    maxRunSeconds: 7_200,
    requestValidForSeconds: 840,
    estHourlyUsd: 12.96,
    estMaxCostUsd: 25.92,
    rsiLoopId: "D6",
    rsiObjective:
      "Co-located us-central1-a Trillium v6e-8 burst surgical LoRA & full-N Spellbreaker BF16 eval runner",
    triggerMode: "queue_only"
  },
  {
    id: "tpu-v6e8-ue5a-flex",
    displayName: "Cloud TPU Trillium v6e-8 Flex-Start (us-east5-a, 256 GiB HBM)",
    zone: "us-east5-a",
    resourceKind: "tpu_queued_resource",
    machineType: "v6e-8",
    tpuAcceleratorType: "v6e-8",
    tpuRuntimeVersion: "v2-alpha-tpuv6e",
    acceleratorSummary: "8x Trillium v6e chips (256 GiB HBM)",
    maxRunSeconds: 7_200,
    requestValidForSeconds: 840,
    estHourlyUsd: 12.96,
    estMaxCostUsd: 25.92,
    rsiLoopId: "D6",
    rsiObjective: "us-east5-a Trillium v6e-8 burst surgical LoRA & eval runner",
    triggerMode: "queue_only"
  },
  {
    id: "tpu-v6e8-ue5b-flex",
    displayName: "Cloud TPU Trillium v6e-8 Flex-Start (us-east5-b, 256 GiB HBM)",
    zone: "us-east5-b",
    resourceKind: "tpu_queued_resource",
    machineType: "v6e-8",
    tpuAcceleratorType: "v6e-8",
    tpuRuntimeVersion: "v2-alpha-tpuv6e",
    acceleratorSummary: "8x Trillium v6e chips (256 GiB HBM)",
    maxRunSeconds: 7_200,
    requestValidForSeconds: 840,
    estHourlyUsd: 12.96,
    estMaxCostUsd: 25.92,
    rsiLoopId: "D6",
    rsiObjective: "us-east5-b Trillium v6e-8 burst surgical LoRA & eval runner",
    triggerMode: "queue_only"
  },
  {
    id: "tpu-v6e8-ew4a-flex",
    displayName: "Cloud TPU Trillium v6e-8 Flex-Start (europe-west4-a, 256 GiB HBM)",
    zone: "europe-west4-a",
    resourceKind: "tpu_queued_resource",
    machineType: "v6e-8",
    tpuAcceleratorType: "v6e-8",
    tpuRuntimeVersion: "v2-alpha-tpuv6e",
    acceleratorSummary: "8x Trillium v6e chips (256 GiB HBM)",
    maxRunSeconds: 7_200,
    requestValidForSeconds: 840,
    estHourlyUsd: 14.25,
    estMaxCostUsd: 28.5,
    rsiLoopId: "D6",
    rsiObjective: "europe-west4-a Trillium v6e-8 burst surgical LoRA & EU spillover benchmark",
    triggerMode: "queue_only"
  },
  {
    id: "tpu-v6e4-uc1a-flex",
    displayName: "Cloud TPU Trillium v6e-4 Flex-Start (us-central1-a, 128 GiB HBM)",
    zone: "us-central1-a",
    resourceKind: "tpu_queued_resource",
    machineType: "v6e-4",
    tpuAcceleratorType: "v6e-4",
    tpuRuntimeVersion: "v2-alpha-tpuv6e",
    acceleratorSummary: "4x Trillium v6e chips (128 GiB HBM, 918 TFLOPS/chip)",
    maxRunSeconds: 10_800,
    requestValidForSeconds: 840,
    estHourlyUsd: 6.48,
    estMaxCostUsd: 19.44,
    rsiLoopId: "P1-serve-bench",
    rsiObjective:
      "Right-sized 4-chip Trillium v6e-4 (128 GiB HBM) INT8 MoE Qwen4-35B-A3B serving $/1M benchmark",
    triggerMode: "queue_only"
  },
  {
    id: "tpu-v6e4-ue5b-flex",
    displayName: "Cloud TPU Trillium v6e-4 Flex-Start (us-east5-b, 128 GiB HBM)",
    zone: "us-east5-b",
    resourceKind: "tpu_queued_resource",
    machineType: "v6e-4",
    tpuAcceleratorType: "v6e-4",
    tpuRuntimeVersion: "v2-alpha-tpuv6e",
    acceleratorSummary: "4x Trillium v6e chips (128 GiB HBM, 918 TFLOPS/chip)",
    maxRunSeconds: 10_800,
    requestValidForSeconds: 840,
    estHourlyUsd: 6.48,
    estMaxCostUsd: 19.44,
    rsiLoopId: "P1-serve-bench",
    rsiObjective:
      "Right-sized 4-chip Trillium v6e-4 (128 GiB HBM) INT8 MoE Qwen4-35B-A3B serving $/1M benchmark (us-east5-b)",
    triggerMode: "queue_only"
  },
  {
    id: "tpu-v5p8-ue5a-deepseek",
    displayName: "Cloud TPU v5p-8 DeepSeek-V4.1 Flash (us-east5-a, 380 GiB HBM)",
    zone: "us-east5-a",
    resourceKind: "tpu_queued_resource",
    machineType: "v5p-8",
    tpuAcceleratorType: "v5p-8",
    tpuRuntimeVersion: "v2-alpha-tpuv5",
    acceleratorSummary: "4x TPU v5p chips (8 cores, 380 GiB HBM2e, 448 GiB DDR5, TP=4/EP=4)",
    maxRunSeconds: 7_200,
    requestValidForSeconds: 840,
    estHourlyUsd: 16.8,
    estMaxCostUsd: 33.6,
    rsiLoopId: "P2-deepseek-serve",
    rsiObjective:
      "Single-host Cloud TPU v5p-8 zero-Python Psionic DeepSeek-V4.1-Flash-1017 serving with DSpark speculative decoding",
    triggerMode: "queue_only"
  },
  {
    id: "tpu-v6e16-uc1a-deepseek",
    displayName: "Cloud TPU Trillium v6e-16 DeepSeek-V4.1 Flash (us-central1-a, 512 GiB HBM)",
    zone: "us-central1-a",
    resourceKind: "tpu_queued_resource",
    machineType: "v6e-16",
    tpuAcceleratorType: "v6e-16",
    tpuRuntimeVersion: "v2-alpha-tpuv6e",
    acceleratorSummary: "16x Trillium v6e chips (4 hosts, 512 GiB HBM, TP=8/EP=16, co-located with GCS)",
    maxRunSeconds: 7_200,
    requestValidForSeconds: 840,
    estHourlyUsd: 25.92,
    estMaxCostUsd: 51.84,
    rsiLoopId: "P2-deepseek-serve",
    rsiObjective:
      "Multi-host Trillium v6e-16 zero-Python Psionic DeepSeek-V4.1-Flash-1017 serving with sharded host-RAM Engram & DSpark",
    triggerMode: "queue_only"
  },
  {
    id: "tpu-v5litepod64-uc1a-deepseek",
    displayName: "Cloud TPU v5litepod-64 DeepSeek-V4.1 Flash (us-central1-a, 1024 GiB HBM)",
    zone: "us-central1-a",
    resourceKind: "tpu_queued_resource",
    machineType: "v5litepod-64",
    tpuAcceleratorType: "v5litepod-64",
    tpuRuntimeVersion: "v2-alpha-tpuv5-lite",
    acceleratorSummary: "64x v5e chips (16 hosts, 1024 GiB HBM, TP=4/EP=64)",
    maxRunSeconds: 7_200,
    requestValidForSeconds: 840,
    estHourlyUsd: 23.04,
    estMaxCostUsd: 46.08,
    rsiLoopId: "P2-deepseek-serve",
    rsiObjective:
      "16-host Cloud TPU v5litepod-64 zero-Python Psionic DeepSeek-V4.1-Flash-1017 serving with sharded Engram & high-concurrency DEP",
    triggerMode: "queue_only"
  },

  // ---- 3. GPU Profiles (RTX PRO 6000 Blackwell & H100) ----
  {
    id: "g4-rtx6000-e1d-rsi-bench",
    displayName: "RTX PRO 6000 96 GB (us-east1-d)",
    zone: "us-east1-d",
    resourceKind: "gce_instance",
    machineType: "g4-standard-48",
    acceleratorSummary: "1x NVIDIA RTX PRO 6000 Blackwell (96 GB GDDR7)",
    bootDiskSizeGb: 250,
    bootDiskType: "hyperdisk-balanced",
    sourceImage:
      "projects/ubuntu-os-accelerator-images/global/images/family/ubuntu-accelerator-2404-amd64-with-nvidia-580",
    maxRunSeconds: 14_400,
    requestValidForSeconds: 840,
    estHourlyUsd: 3.0,
    estMaxCostUsd: 12.0,
    rsiLoopId: "D1+D9",
    rsiObjective:
      "Sarah Voice Coding Agent + Qwen4-35B multi-LoRA concurrency & Terminal-Bench 4.1 hillclimb runner",
    triggerMode: "scarce_autograb"
  },
  {
    id: "g4-rtx6000-c1b-rsi-bench",
    displayName: "RTX PRO 6000 96 GB (us-central1-b)",
    zone: "us-central1-b",
    resourceKind: "gce_instance",
    machineType: "g4-standard-48",
    acceleratorSummary: "1x NVIDIA RTX PRO 6000 Blackwell (96 GB GDDR7)",
    bootDiskSizeGb: 250,
    bootDiskType: "pd-balanced",
    sourceImage:
      "projects/deeplearning-platform-release/global/images/family/common-cu128-ubuntu-2204-nvidia-570",
    maxRunSeconds: 14_400,
    requestValidForSeconds: 840,
    estHourlyUsd: 3.0,
    estMaxCostUsd: 12.0,
    rsiLoopId: "D1+D9",
    rsiObjective:
      "Sarah Voice Coding Agent + Qwen4-35B multi-LoRA concurrency & Terminal-Bench 4.1 hillclimb runner",
    triggerMode: "scarce_autograb"
  },
  {
    id: "h100-1g-voice-rsi",
    displayName: "H100 80 GB (us-central1-a, queue-driven)",
    zone: "us-central1-a",
    resourceKind: "gce_instance",
    machineType: "a3-highgpu-1g",
    acceleratorSummary: "1x NVIDIA H100 80 GB HBM3",
    bootDiskSizeGb: 250,
    bootDiskType: "pd-balanced",
    sourceImage:
      "projects/ubuntu-os-accelerator-images/global/images/family/ubuntu-accelerator-2404-amd64-with-nvidia-580",
    maxRunSeconds: 7_200,
    requestValidForSeconds: 300,
    estHourlyUsd: 4.0,
    estMaxCostUsd: 8.0,
    rsiLoopId: "D6-voice",
    rsiObjective:
      "Queue-driven Sarah voice prosody LoRA (Orpheus-3B / CSM-1B Bounded-IPO) & org-specific RSI shift runner",
    triggerMode: "queue_only"
  }
]

export function findProfile(id: string): CapacityProfile | undefined {
  return CAPACITY_PROFILES.find((p) => p.id === id)
}

export function resolvePreferredSurgeryProfiles(modelFamily: string): ReadonlyArray<string> {
  const norm = modelFamily.trim().toLowerCase()
  if (
    norm === "deepseek_v41" ||
    norm === "deepseek-v4.1" ||
    norm === "deepseek-v4.1-flash-1214" ||
    norm === "psionic-deepseek-v41-1214" ||
    norm === "openagents/psionic-deepseek-v41-1214" ||
    norm === "dq4a" ||
    norm === "openagents/dq4a"
  ) {
    return ["tpu7x-4t-dq4a-deepseek-surgery", "tpu-v6e8-dq4a-deepseek-flex"]
  }
  return [
    "tpu7x-1t-sarah-surgery",
    "tpu7x-1t-uc1b-surgery"
  ]
}

export function isTpuQueuedResourceProfile(profile: CapacityProfile): boolean {
  return profile.resourceKind === "tpu_queued_resource"
}

export function isHoldOnExitProfile(profile: CapacityProfile): boolean {
  return profile.holdOnExit ?? profile.machineType.startsWith("tpu7x-")
}

export function estimateTierMaxCostUsd(
  profile: CapacityProfile,
  maxRunSeconds: number
): number {
  return Number(((maxRunSeconds / 3600) * profile.estHourlyUsd).toFixed(2))
}

export function getProfileWaterfallTiers(
  profile: CapacityProfile
): ReadonlyArray<DurationWaterfallTier> {
  if (profile.durationWaterfall && profile.durationWaterfall.length > 0) {
    return profile.durationWaterfall
  }
  return [
    {
      id: `${Math.round(profile.maxRunSeconds / 3600)}h`,
      label: `${(profile.maxRunSeconds / 3600).toFixed(1)}h FLEX_START`,
      maxRunSeconds: profile.maxRunSeconds,
      provisioningModel: "FLEX_START",
      requestValidForSeconds: profile.requestValidForSeconds
    }
  ]
}

export function buildStartupScript(opts: {
  readonly profile: CapacityProfile
  readonly runId: string
  readonly bucket: string
  readonly prefix: string
  readonly job?: QueuedRsiJob
  readonly tier?: DurationWaterfallTier
}): string {
  const { profile, runId, bucket, prefix, job, tier } = opts
  const runGcsDir = `gs://${bucket}/${prefix}/runs/${runId}`
  const customScriptUrl = job?.startupScriptUrl?.trim() ?? ""
  const extraEnvLines = Object.entries(job?.extraEnv ?? {})
    .filter(([k]) => /^[A-Z0-9_]+$/.test(k))
    .map(([k, v]) => `export ${k}=${JSON.stringify(v)}`)
    .join("\n")

  const isIronwood = profile.machineType.startsWith("tpu7x-")
  const isTpuQr = isTpuQueuedResourceProfile(profile)
  const isAnyTpu = isIronwood || isTpuQr
  const shouldHoldOnExit = isHoldOnExitProfile(profile)
  const maxHrs = (profile.maxRunSeconds / 3600).toFixed(1)
  const sshCmdHint = isTpuQr
    ? `gcloud compute tpus tpu-vm ssh $VM_HOSTNAME --zone=${profile.zone} --project=$PROJECT_ID`
    : `gcloud compute ssh $VM_HOSTNAME --zone=${profile.zone} --project=$PROJECT_ID`

  const bootVerifyBlock = isAnyTpu
    ? `
echo "[hunter] Running hardware + PJRT + GCS bootstrap verification..." | tee -a /tmp/oa-rsi-run.log
UNAME_INFO="$(uname -a 2>&1 || true)"
echo "[hunter] uname: $UNAME_INFO" | tee -a /tmp/oa-rsi-run.log
PCI_GOOGLE="$(lspci 2>/dev/null | grep -i google || true)"
echo "[hunter] lspci(google): \${PCI_GOOGLE:-none}" | tee -a /tmp/oa-rsi-run.log
LIBTPU_PATH="$(find /usr/lib /usr/local/lib /lib /opt -maxdepth 4 -name 'libtpu.so*' 2>/dev/null | head -n 5 | tr '\\n' ' ' | sed 's/[[:space:]]*$//' || true)"
if [ -z "$LIBTPU_PATH" ]; then
  LIBTPU_PATH="$(ldconfig -p 2>/dev/null | grep -i libtpu | head -n 3 | tr '\\n' ' ' | sed 's/[[:space:]]*$//' || true)"
fi
echo "[hunter] libtpu.so: \${LIBTPU_PATH:-not-found}" | tee -a /tmp/oa-rsi-run.log
BOOTSTRAP_GCS="gs://${bucket}/zealot-v1/bootstrap/"
BOOTSTRAP_LISTING="$(gcloud storage ls "$BOOTSTRAP_GCS" 2>&1 || true)"
echo "[hunter] bootstrap ($BOOTSTRAP_GCS):" | tee -a /tmp/oa-rsi-run.log
echo "$BOOTSTRAP_LISTING" | tee -a /tmp/oa-rsi-run.log

READY_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
PCI_COUNT="$(printf '%s\\n' "$PCI_GOOGLE" | grep -c -i google || true)"
[ -n "$PCI_COUNT" ] || PCI_COUNT=0
LIBTPU_FOUND="false"
if [ -n "$LIBTPU_PATH" ]; then LIBTPU_FOUND="true"; fi
BOOTSTRAP_OK="false"
if printf '%s' "$BOOTSTRAP_LISTING" | grep -q "$BOOTSTRAP_GCS"; then BOOTSTRAP_OK="true"; fi

cat > /tmp/oa-rsi-ready.json <<EOF
{
  "runId": "${runId}",
  "profileId": "${profile.id}",
  "machineType": "${profile.machineType}",
  "zone": "${profile.zone}",
  "hostname": "$VM_HOSTNAME",
  "loopId": "${job?.loopId ?? profile.rsiLoopId}",
  "holdOnExit": ${shouldHoldOnExit ? "true" : "false"},
  "maxRunSeconds": ${profile.maxRunSeconds},
  "readyAt": "$READY_AT",
  "googlePciDeviceCount": $PCI_COUNT,
  "libtpuFound": $LIBTPU_FOUND,
  "bootstrapGcsReachable": $BOOTSTRAP_OK,
  "sshCommand": "${sshCmdHint}"
}
EOF
gcloud storage cp /tmp/oa-rsi-ready.json "${runGcsDir}/ready.json" || true
`
    : ""

  const workloadBody = customScriptUrl
    ? `
echo "[hunter] Fetching queued RSI job script: ${customScriptUrl}" | tee -a /tmp/oa-rsi-run.log
if gcloud storage cp ${JSON.stringify(customScriptUrl)} /tmp/oa-rsi-job.sh; then
  chmod +x /tmp/oa-rsi-job.sh
  bash /tmp/oa-rsi-job.sh 2>&1 | tee -a /tmp/oa-rsi-run.log
else
  echo "[hunter] ERROR: failed to fetch queued job script ${customScriptUrl}" | tee -a /tmp/oa-rsi-run.log
  false
fi
`
    : isAnyTpu
      ? `
NEXT_SCRIPT_GCS="gs://${bucket}/zealot-v1/bootstrap/run-tpu7x-next.sh"
echo "[hunter] Checking staged next-run script: $NEXT_SCRIPT_GCS" | tee -a /tmp/oa-rsi-run.log
if gcloud storage ls "$NEXT_SCRIPT_GCS" >/dev/null 2>&1 && gcloud storage cp "$NEXT_SCRIPT_GCS" /tmp/run-tpu7x-next.sh; then
  echo "[hunter] Running staged script $NEXT_SCRIPT_GCS (Loop ${profile.rsiLoopId}, ${profile.machineType})..." | tee -a /tmp/oa-rsi-run.log
  chmod +x /tmp/run-tpu7x-next.sh
  bash /tmp/run-tpu7x-next.sh 2>&1 | tee -a /tmp/oa-rsi-run.log
else
  echo "[hunter] No staged run-tpu7x-next.sh found in gs://${bucket}/zealot-v1/bootstrap/; TPU node is verified and ready for SSH / chained training." | tee -a /tmp/oa-rsi-run.log
fi
`
      : `
echo "[hunter] Booted GPU node (${profile.machineType}) for ${profile.rsiLoopId}: ${profile.rsiObjective}" | tee -a /tmp/oa-rsi-run.log
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv | tee -a /tmp/oa-rsi-run.log || true
echo "[hunter] Staging Qwen4 + Sarah artifacts check..." | tee -a /tmp/oa-rsi-run.log
gcloud storage ls gs://${bucket}/qwen4-post-train/ | tee -a /tmp/oa-rsi-run.log || true
echo "[hunter] Node ready for live SSH/RSI harness execution until hypervisor maxRunDuration (${profile.maxRunSeconds}s)." | tee -a /tmp/oa-rsi-run.log
`

  const autoShutdown = shouldHoldOnExit
    ? `
echo "[hunter] HOLD MODE ACTIVE (holdOnExit=true, exitCode=$RC): keeping VM alive up to ${maxHrs}h (${profile.maxRunSeconds}s hypervisor maxRunDuration)." | tee -a /tmp/oa-rsi-run.log
echo "[hunter] SSH: ${sshCmdHint}" | tee -a /tmp/oa-rsi-run.log
`
    : !isTpuQr && Boolean(customScriptUrl)
      ? `
echo "[hunter] Workload finished with status=$RC; shutting down GCE VM cleanly..." | tee -a /tmp/oa-rsi-run.log
sudo shutdown -h now || true
`
      : isTpuQr
        ? `
echo "[hunter] TPU QueuedResource workload finished with status=$RC; deleting QueuedResource cleanly..." | tee -a /tmp/oa-rsi-run.log
TOKEN="$(curl -sf -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token | sed -n 's/.*"access_token":"\\([^"]*\\)".*/\\1/p')"
if [ -n "$TOKEN" ] && [ -n "$PROJECT_ID" ]; then
  curl -sf -X DELETE -H "Authorization: Bearer $TOKEN" "https://tpu.googleapis.com/v2alpha1/projects/$PROJECT_ID/locations/${profile.zone}/queuedResources/$OA_RSI_QR_ID?force=true" || true
fi
`
        : `
echo "[hunter] Interactive GPU node stays online until maxRunDuration (${profile.maxRunSeconds}s) auto-delete." | tee -a /tmp/oa-rsi-run.log
`

  return `#!/usr/bin/env bash
set -uo pipefail
export OA_RSI_RUN_ID=${JSON.stringify(runId)}
export OA_RSI_PROFILE_ID=${JSON.stringify(profile.id)}
export OA_RSI_LOOP_ID=${JSON.stringify(job?.loopId ?? profile.rsiLoopId)}
export OA_RSI_OUT_GCS=${JSON.stringify(runGcsDir)}
export OA_RSI_HOLD_ON_EXIT=${JSON.stringify(shouldHoldOnExit ? "true" : "false")}
export OA_RSI_MAX_RUN_SECONDS=${JSON.stringify(String(profile.maxRunSeconds))}
export OA_RSI_TIER_ID=${JSON.stringify(tier?.id ?? `${Math.round(profile.maxRunSeconds / 3600)}h`)}
export OA_RSI_PROVISIONING_MODEL=${JSON.stringify(tier?.provisioningModel ?? "FLEX_START")}
${extraEnvLines}

STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
VM_HOSTNAME="$(hostname)"
PROJECT_ID="$(curl -sf -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/project/project-id || echo openagentsgemini)"
echo "[hunter] Starting run $OA_RSI_RUN_ID on $VM_HOSTNAME (${profile.machineType} / ${profile.zone}) at $STARTED_AT (holdOnExit=${shouldHoldOnExit})" | tee /tmp/oa-rsi-run.log
${bootVerifyBlock}
set +e
${workloadBody}
RC=$?
set -e

ENDED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
cat > /tmp/oa-rsi-receipt.json <<EOF
{
  "runId": "${runId}",
  "profileId": "${profile.id}",
  "machineType": "${profile.machineType}",
  "zone": "${profile.zone}",
  "loopId": "${job?.loopId ?? profile.rsiLoopId}",
  "jobId": "${job?.jobId ?? ""}",
  "holdOnExit": ${shouldHoldOnExit ? "true" : "false"},
  "startedAt": "$STARTED_AT",
  "endedAt": "$ENDED_AT",
  "exitCode": $RC,
  "outputGcs": "${runGcsDir}"
}
EOF

gcloud storage cp /tmp/oa-rsi-receipt.json "${runGcsDir}/receipt.json" || true
gcloud storage cp /tmp/oa-rsi-run.log "${runGcsDir}/run.log" || true
${autoShutdown}
`
}
