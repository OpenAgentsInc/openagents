# DeepSeek-V4.1-Flash Cloud TPU Ops (`Plane 2`)

Zero-Python Psionic OpenXLA PJRT deployment scripts for serving `deepseek-ai/DeepSeek-V4.1-Flash-1214` (`openagents/psionic-deepseek-v41-1214` / `psionic-deepseek-v41-1214`, pinned `8108c1f477ea07125394e8be834696f6f9b13cfe`, `510.31 GB` / 48 shards / 96,085 tensors) on OpenAgents Plane 2 Cloud TPU slices.

## Supported Topologies

| Profile | Hosts | Chips / Cores | Total HBM | Default TP / EP | Runtime / Image | Default Zones |
|---|---:|---|---:|---|---|---|
| `v5p-8` | 1 | 4 chips / 8 cores | `380 GiB` HBM2e (`448 GiB` DDR5) | `TP=4, EP=4` | `v2-alpha-tpuv5` | `us-east5-a` |
| `v6e-16` | 4 | 16 Trillium chips | `512 GiB` HBM | `TP=8, EP=16` | `v2-alpha-tpuv6e` | `us-central1-a`, `us-east5-a`, `us-east5-b`, `europe-west4-a` |
| `v5litepod-64` | 16 | 64 v5e chips | `1024 GiB` HBM | `TP=8, EP=64 (1M ctx)` | `v2-alpha-tpuv5-lite` | `us-central1-a`, `us-west4-a`, `us-east1-b`, `us-east1-c` |
| `v7x-4` | 1 | 4 Ironwood chips / 8 cores | `768 GiB` HBM3E | `TP=8, EP=8` | `ubuntu-accel-2404-amd64-tpu-tpu7x` | `us-central1-c`, `us-east5-a` |

Canonical GCS mirror (project `openagentsgemini`):

```text
gs://openagentsgemini-psionic-mirror-us-east5/deepseek-v41-flash-1214
```

## Quickstart

```bash
# 1. Provision Spot or Flex-Start slice (sequential zone fallback, zero duplicates)
scripts/gcp-tpu-deepseek/provision.sh \
  --name oa-serve-deepseek-1 \
  --profile v5p-8 \
  --provisioning-model SPOT

# 2. Build zero-Python psionic-deepseek-tpu-serve and start systemd coordinator/worker units
scripts/gcp-tpu-deepseek/bootstrap.sh \
  --name oa-serve-deepseek-1 \
  --zone us-east5-a \
  --profile v5p-8 \
  --budget-usd-cents 2500 \
  --dspark \
  --sharded-engram

# 3. Verify /health, /metrics, Bearer auth, streaming chat, and 2-turn OpenAI tool calling
scripts/gcp-tpu-deepseek/verify.sh \
  --name oa-serve-deepseek-1 \
  --zone us-east5-a \
  --profile v5p-8 \
  --token "$OA_TPU_DEEPSEEK_TOKEN"

# 4. Tear down slice & verify 0 orphaned TPU VMs / QueuedResources
scripts/gcp-tpu-deepseek/teardown.sh \
  --name oa-serve-deepseek-1 \
  --zone us-east5-a \
  --profile v5p-8
```

## Control-Plane Wiring (`apps/web`)

Set these environment variables on the OpenAgents control plane (`oa-fleet-router`):

- `OA_TPU_DEEPSEEK_URLS` (or single `OA_TPU_DEEPSEEK_URL`): e.g. `https://deepseek-tpu.openagents.com` or `oa-serve-deepseek-v5p=http://127.0.0.1:8092@zone=us-east5-a@slots=4`
- `OA_TPU_DEEPSEEK_TOKEN` (falls back to `OA_TPU_TOKEN`)

## Plane 2 Privacy Isolation Contract

`openagents/psionic-deepseek-v41-1214` runs strictly on **Plane 2 (`PLANE_2_CLOUD_TPU`)**. It is **not** hardware-attested Confidential TEE: `oa-fleet-router` and `runtime/gateway/fleet-router-policy.coax` fail closed (`422 min_tier_unsatisfied` / `404 private_host_unavailable`) if `--zdr`, `@tier:tee`, or `@private` is requested.
