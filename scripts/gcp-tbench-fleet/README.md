# OpenAgents GCP 51-Way Parallel Terminal-Bench 4.1 Fleet (`scripts/gcp-tbench-fleet/`)

Runs full **Terminal-Bench 4.1 (`v4.1.0`, 51 tasks, 178 vCPUs + 2 GPU tasks)** and blind **Rung 3 (`15 × k=3 × 2 arms = 90` paired trials)** in **`~4–9 minutes`** on Google Cloud project **`openagentsgemini`** (`157437760789`) by separating **Inference Brain** (`Split Inference` sticky `Snapshot B` TPU/GPU pods) from **Container Sandboxes** (Spot `c3d`/`c4` + `L4`/`H100` VMs inside the same VPC zone).

## Fleet Tiers

| Tier | CPU Sandboxes (49 tasks / 154 vCPUs) | GPU Sandboxes (2 tasks) | Inference Brain (Sticky `Snapshot B`) | Full 51-Task Wall Time | Est. Cost / Sweep |
| :--- | :--- | :--- | :--- | :---: | :---: |
| **`tier-a`** *(Zero-Wait US)* | `4× c3d-highcpu-60` Spot (`240` vCPU, NVMe) | `1× g2-standard-24` (`L4`, existing `16× L4` quota) | Existing `oa-serve-us` (`v5litepod-8`, `1,920 tok/s`) | **`~6–9 min`** | **`~$0.50–$1.80`** |
| **`tier-b`** *(Sweet-Spot Burst)* | `2× c3d-highcpu-180` Spot (`360` vCPU, NVMe) | `1× a3-highgpu-1g` Flex-Start (`H100 80 GB`) | `1× tpu-v6e-8` Flex-Start (`3,239 tok/s`) | **`~5–7 min`** | **`~$1.80–$2.50`** |
| **`tier-c`** *(Speed Limit)* | `4× c4-highcpu-96` Spot (`384` Emerald Rapids vCPU) | `2× a3-highgpu-1g` Flex-Start (`1` H100 / GPU task) | `4× tpu-v6e-8` Flex-Start (`~13,000 tok/s`, `150–180 tok/s`/task) | **`~3.5–6 min`** *(full 51)* / **`~7–10 min`** *(90-trial R3)* | **`~$5–$8`** |

## Quick Commands

```sh
# 1. Inspect the LPT bin-packed 51-way execution plan & cost estimate (zero cloud spend)
node --experimental-strip-types scripts/gcp-tbench-fleet/fleet.ts plan --tier tier-a --split tb41_all

# 2. Dry-run full provision + teardown commands
DRY_RUN=1 TB41_GCP_TIER=tier-a TB41_SPLIT=tb41_dev scripts/gcp-tbench-fleet/dispatch-sweep.sh

# 3. One-time pre-bake of all 102 pinned v4.1.0 images (51 env + 51 separate verifier)
#    into Artifact Registry + Hyperdisk snapshot (`oa-tbench-v410-docker-snap`) for <2s T_setup
scripts/gcp-tbench-fleet/bake-images.sh

# 4. Launch a live parallel sweep with auto-teardown + hypervisor DELETE guardrails
TB41_GCP_TIER=tier-a TB41_SPLIT=tb41_dev \
  TB41_INFERENCE_ENDPOINTS="http://10.128.0.56:8093" \
  scripts/gcp-tbench-fleet/dispatch-sweep.sh
```

## Safety Rails
- Every worker VM enforces `--max-run-duration` (`<= 6h`, default `1h`) + `--instance-termination-action=DELETE` at the GCP hypervisor level.
- `tb41_confirm` and `tb41_vault` automatically force `--blind` mode (zero per-task output or reasoning leaks).
- Sticky `trialId -> inferenceReplica` hashing preserves `Snapshot B` KV+GDN cache across all turns of each task.
