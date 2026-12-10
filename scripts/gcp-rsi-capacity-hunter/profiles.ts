/**
 * OpenAgents GCP DWS Flex-Start Capacity Hunter — Device Profiles & RSI Workloads
 *
 * Maps scarce GCP Flex-Start accelerator profiles directly to OpenAgents RSI-as-a-Service
 * dogfood loops (`docs/rsi/DOGFOODING_CATALOG.md`) and Sarah voice coding continual training:
 *  - D6 (`rsi:behavioral-surgery`): Qwen4-35B-A3B 40-layer null-space surgical LoRA (`tpu7x`)
 *  - D1 (`rsi:agent-q-tbench`) + D9 (Sarah Voice Coding Agent): RTX PRO 6000 / H100 eval & voice LoRA
 */

export type ProfileTriggerMode = "scarce_autograb" | "queue_only"

export interface CapacityProfile {
  readonly id: string
  readonly displayName: string
  readonly zone: string
  readonly machineType: string
  readonly acceleratorSummary: string
  readonly bootDiskSizeGb: number
  readonly bootDiskType: "hyperdisk-balanced" | "pd-balanced"
  readonly sourceImage: string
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

export const CAPACITY_PROFILES: ReadonlyArray<CapacityProfile> = [
  {
    id: "tpu7x-1t-sarah-surgery",
    displayName: "Ironwood TPU7x 1-chip (192 GiB HBM3E)",
    zone: "us-central1-c",
    machineType: "tpu7x-standard-1t",
    acceleratorSummary: "1x Ironwood TPU7x (2 PJRT cores, 192 GiB HBM3E)",
    bootDiskSizeGb: 250,
    bootDiskType: "hyperdisk-balanced",
    sourceImage:
      "projects/ubuntu-os-accelerator-images/global/images/family/ubuntu-accel-2404-amd64-tpu-tpu7x",
    maxRunSeconds: 10_800, // 3h hard hypervisor auto-delete
    requestValidForSeconds: 840, // 14m rolling Flex-Start window (matches 15m scheduler)
    estHourlyUsd: 5.0,
    estMaxCostUsd: 15.0,
    rsiLoopId: "D6",
    rsiObjective:
      "Sarah-Soul & org-specific 40-layer Qwen4-35B-A3B Bounded-IPO Surgical LoRA (zero-Python PJRT, var_keep=0.85)",
    triggerMode: "scarce_autograb"
  },
  {
    id: "tpu7x-4t-sarah-batch",
    displayName: "Ironwood TPU7x 4-chip (768 GiB HBM3E)",
    zone: "us-central1-c",
    machineType: "tpu7x-standard-4t",
    acceleratorSummary: "4x Ironwood TPU7x (8 PJRT cores, 768 GiB HBM3E)",
    bootDiskSizeGb: 250,
    bootDiskType: "hyperdisk-balanced",
    sourceImage:
      "projects/ubuntu-os-accelerator-images/global/images/family/ubuntu-accel-2404-amd64-tpu-tpu7x",
    maxRunSeconds: 7_200, // 2h hard hypervisor auto-delete
    requestValidForSeconds: 840,
    estHourlyUsd: 18.0,
    estMaxCostUsd: 36.0,
    rsiLoopId: "D6",
    rsiObjective:
      "EP8 long-context (seq_len=1024) Sarah-Soul + Qwen4-35B-A3B multi-cartridge Behavioral Surgery benchmark & LoRA sweep",
    triggerMode: "scarce_autograb"
  },
  {
    id: "g4-rtx6000-e1d-rsi-bench",
    displayName: "RTX PRO 6000 96 GB (us-east1-d)",
    zone: "us-east1-d",
    machineType: "g4-standard-48",
    acceleratorSummary: "1x NVIDIA RTX PRO 6000 Blackwell (96 GB GDDR7)",
    bootDiskSizeGb: 250,
    bootDiskType: "hyperdisk-balanced",
    sourceImage:
      "projects/ubuntu-os-accelerator-images/global/images/family/ubuntu-accelerator-2404-amd64-with-nvidia-580",
    maxRunSeconds: 14_400, // 4h hard hypervisor auto-delete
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
    machineType: "g4-standard-48",
    acceleratorSummary: "1x NVIDIA RTX PRO 6000 Blackwell (96 GB GDDR7)",
    bootDiskSizeGb: 250,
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
    machineType: "a3-highgpu-1g",
    acceleratorSummary: "1x NVIDIA H100 80 GB HBM3",
    bootDiskSizeGb: 250,
    bootDiskType: "pd-balanced",
    sourceImage:
      "projects/ubuntu-os-accelerator-images/global/images/family/ubuntu-accelerator-2404-amd64-with-nvidia-580",
    maxRunSeconds: 7_200, // 2h hard hypervisor auto-delete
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

export function buildStartupScript(opts: {
  readonly profile: CapacityProfile
  readonly runId: string
  readonly bucket: string
  readonly prefix: string
  readonly job?: QueuedRsiJob
}): string {
  const { profile, runId, bucket, prefix, job } = opts
  const runGcsDir = `gs://${bucket}/${prefix}/runs/${runId}`
  const customScriptUrl = job?.startupScriptUrl?.trim() ?? ""
  const extraEnvLines = Object.entries(job?.extraEnv ?? {})
    .filter(([k]) => /^[A-Z0-9_]+$/.test(k))
    .map(([k, v]) => `export ${k}=${JSON.stringify(v)}`)
    .join("\n")

  const isTpu = profile.machineType.startsWith("tpu7x-")

  const workloadBody = customScriptUrl
    ? `
echo "[hunter] Fetching queued RSI job script: ${customScriptUrl}"
gcloud storage cp ${JSON.stringify(customScriptUrl)} /tmp/oa-rsi-job.sh
chmod +x /tmp/oa-rsi-job.sh
bash /tmp/oa-rsi-job.sh 2>&1 | tee /tmp/oa-rsi-run.log
`
    : isTpu
      ? `
echo "[hunter] Running staged zero-Python Sarah-Soul Ironwood TPU7x Surgical LoRA (Loop ${profile.rsiLoopId})..."
gcloud storage cp gs://${bucket}/qwen4-post-train/sarah-v1/run-sarah-ironwood.sh /tmp/run-sarah-ironwood.sh
chmod +x /tmp/run-sarah-ironwood.sh
bash /tmp/run-sarah-ironwood.sh 2>&1 | tee /tmp/oa-rsi-run.log
`
      : `
echo "[hunter] Booted GPU node (${profile.machineType}) for ${profile.rsiLoopId}: ${profile.rsiObjective}"
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv | tee /tmp/oa-rsi-run.log || true
echo "[hunter] Staging Qwen4 + Sarah artifacts check..." | tee -a /tmp/oa-rsi-run.log
gcloud storage ls gs://${bucket}/qwen4-post-train/ | tee -a /tmp/oa-rsi-run.log || true
echo "[hunter] Node ready for live SSH/RSI harness execution until hypervisor maxRunDuration (${profile.maxRunSeconds}s)." | tee -a /tmp/oa-rsi-run.log
`

  const autoShutdown = isTpu || Boolean(customScriptUrl)
    ? `
echo "[hunter] Workload finished with status=$RC; shutting down VM cleanly..."
sudo shutdown -h now || true
`
    : `
echo "[hunter] Interactive GPU node stays online until maxRunDuration (${profile.maxRunSeconds}s) auto-delete."
`

  return `#!/usr/bin/env bash
set -uo pipefail
export OA_RSI_RUN_ID=${JSON.stringify(runId)}
export OA_RSI_PROFILE_ID=${JSON.stringify(profile.id)}
export OA_RSI_LOOP_ID=${JSON.stringify(job?.loopId ?? profile.rsiLoopId)}
export OA_RSI_OUT_GCS=${JSON.stringify(runGcsDir)}
${extraEnvLines}

STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
echo "[hunter] Starting run $OA_RSI_RUN_ID on $(hostname) (${profile.machineType} / ${profile.zone}) at $STARTED_AT"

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
