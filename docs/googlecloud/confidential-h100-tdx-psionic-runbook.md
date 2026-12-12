# Repeatable Runbook: GCP Confidential GPU + Zero-Python Psionic Inference

**Last Verified Live:** `2026-12-12` on `oa-conf-h100-us-2` (`us-central1-a`, `a3-highgpu-1g`, Intel TDX + NVIDIA H100 80GB HBM3, successor to retired `oa-conf-h100-us-1` via live 4-step Canary cutover)  
**GCP Project:** `openagentsgemini` (`157437760789`)  
**Companion Docs:** [2026-12-10-provisioning-and-hosting-master-plan.md](./2026-12-10-provisioning-and-hosting-master-plan.md) · [2026-12-10-confidential-h100-concurrency-benchmark.md](../psionic/2026-12-10-confidential-h100-concurrency-benchmark.md) *(live `C=1..64` scaling & tok/s report)* · [06 · Zero Data Retention (ZDR)](../encryption/06-zero-data-retention-zdr.md) · [RFC-002-confidential-inference.md](../encryption/RFC-002-confidential-inference.md) · [CLOUD_GPU_TUNNEL_SPEC.md](../agent-q/CLOUD_GPU_TUNNEL_SPEC.md)  
**Automation Scripts:**
- [`scripts/gcp-confidential-gpu/provision.sh`](../../scripts/gcp-confidential-gpu/provision.sh) — Multi-zone sequential Confidential GPU provisioning + guest TEE verification
- [`scripts/gcp-confidential-gpu/bootstrap.sh`](../../scripts/gcp-confidential-gpu/bootstrap.sh) — Idempotent Secure-Boot NVIDIA CC driver, NVMe RAID0, ConfigFS-TSM hardware quote, regional GCS mirror fast-pull (`< 45s` cold start), CUDA 12.8, Psionic `sm_90`/`sm_120` `.ptxb` build, static `G1` VRAM prewarm, and `systemd` setup
- [`scripts/gcp-confidential-gpu/verify.sh`](../../scripts/gcp-confidential-gpu/verify.sh) — End-to-end attestation, CC state, loopback isolation, `/health`, and 3-turn streaming tok/s verification
- [`scripts/gcp-confidential-gpu/sync-gcs-mirrors.sh`](../../scripts/gcp-confidential-gpu/sync-gcs-mirrors.sh) — Regional GCS weight, LoRA, & precompiled `.ptxb` mirror sync (`us-central1`, `us-south1`, `us-east5`, `europe-west4`) with `SHA256SUMS` verification (`IE-14`)
- [`scripts/gcp-confidential-gpu/renew.sh`](../../scripts/gcp-confidential-gpu/renew.sh) — Automated Day-5.5 (`132h`) zero-downtime `FLEX_START` replacement + Xid/ECC health controller (`IE-14`)
- [`scripts/gcp-confidential-gpu/canary-deploy.sh`](../../scripts/gcp-confidential-gpu/canary-deploy.sh) — Automated 4-step Canary rollout (`5% → 25% → 50% → 100%`) with SLO gate & `< 60s` automatic rollback (`IE-14`)
- [`scripts/gcp-confidential-gpu/observability/`](../../scripts/gcp-confidential-gpu/observability/) — Unified `--zdr`-safe Grafana dashboard JSON & Prometheus alert rules (`IE-06`)

---

## 1. Supported Confidential GPU Profiles & Live Quotas (`openagentsgemini`)

> [!IMPORTANT]
> **Cloud TPUs (`v5e`, `v6e`, `tpu7x`) do NOT support Google Cloud Confidential VM or Confidential Space.** Use TPUs for RFC-002 Tier 1 (`open`) high-concurrency serving and training; use Confidential GPUs below for Tier 4 (`tee-gpu` / `tee-cloud`) hardware-attested confidential inference.

| Profile | Machine & GPU | Confidential Tech | Supported Provisioning & Live Quota | Est. Hourly Cost (incl. CC) | Supported Zones |
|---|---|---|---|---|---|
| **`h100-tdx`** *(highest raw tok/s, turnkey TDX)* | `a3-highgpu-1g` (26 vCPU, 234 GiB RAM, 1× H100 80 GB, 750 GiB Local NVMe) | **Intel TDX** + NVIDIA CC (`sm_90`) | `FLEX_START` (up to 7d non-preemptible) & `SPOT`: **`64` GPUs/region** (`PREEMPTIBLE-NVIDIA-H100-GPUS`). *Standard On-Demand is not supported by GCP.* | `~$5.23/hr` Flex-Start (`$4.79` + `~$0.44` CC) · `~$6.83/hr` Spot | **3 zones only:** `us-central1-a` (Iowa, ~20 ms from Dallas), `us-east5-a` (Ohio), `europe-west4-c` |
| **`g4-sev`** *(best tok/s per \$, US + EU + Asia)* | `g4-standard-48` (48 vCPU, 180 GiB RAM, 1× RTX PRO 6000 96 GB, 1.5 TB Local NVMe) | **AMD SEV** + NVIDIA CC (`sm_120`) | `FLEX_START` (up to 7d non-preemptible) & `SPOT`: **`16` GPUs/region** (`PREEMPTIBLE-NVIDIA-RTX-PRO-6000-GPUS`). On-Demand (`GPUS-PER-GPU-FAMILY`) is currently `0` pending rep approval. | `~$2.55/hr` Flex-Start (`$2.25` + `$0.22` + `$0.08` NV CC) · `~$1.09/hr` Spot | **47 zones** incl. Dallas (`us-south1-{a,b}`), Iowa (`us-central1-{b,c,f}`), Ohio (`us-east5-{a,b,c}`), Tokyo (`asia-northeast1-b`), Singapore (`asia-southeast1-{a,b,c}`) |

*DWS Calendar Mode (`gcloud beta compute advice calendar-mode`) is currently **not supported** for either `g4-standard-48` or `a3-highgpu-1g`.*

---

## 2. One-Command Repeatable Bring-Up

### Option A: Provision + Bootstrap a 7-Day Non-Preemptible Confidential H100 (`h100-tdx`)

```bash
# Provision with automatic sequential zone fallback (us-central1-a -> us-east5-a -> europe-west4-c)
# and chain straight into bootstrap.sh:
scripts/gcp-confidential-gpu/provision.sh \
  --profile h100-tdx \
  --name oa-conf-h100-us-2 \
  --provisioning-model FLEX_START \
  --max-run-duration 604800s \
  --request-valid-for 90s \
  --bootstrap -- --model-variant q4km
```

### Option B: Provision + Bootstrap a 7-Day Confidential RTX PRO 6000 (`g4-sev`)

```bash
# Tries Dallas (us-south1-a/b) first, then falls back cleanly across US zones:
scripts/gcp-confidential-gpu/provision.sh \
  --profile g4-sev \
  --name oa-conf-g4-us-1 \
  --provisioning-model FLEX_START \
  --max-run-duration 604800s \
  --request-valid-for 90s \
  --bootstrap -- --model-variant q4km
```

### Option C: Auto Fallback (`h100-tdx` US → `g4-sev` US)

```bash
scripts/gcp-confidential-gpu/provision.sh --profile auto --name oa-conf-gpu-1 --bootstrap
```

### Verify Any Existing Node End-to-End

```bash
scripts/gcp-confidential-gpu/verify.sh --name oa-conf-h100-us-1 --zone us-central1-a
```

---

## 3. Step-by-Step Anatomy & Hard-Won Gotchas

Every step below is automated inside [`provision.sh`](../../scripts/gcp-confidential-gpu/provision.sh) and [`bootstrap.sh`](../../scripts/gcp-confidential-gpu/bootstrap.sh):

1. **Provision with `--shielded-secure-boot` + `ubuntu-2404-lts-amd64`:**
   - Standard Google Deep Learning VM images are rejected by GCE as non-TDX/SEV-compatible. Always start from `ubuntu-os-cloud/ubuntu-2404-lts-amd64` (kernel `7.0.0-*-gcp` carries `TDX_CAPABLE`, `SEV_CAPABLE`, `GVNIC`, and ConfigFS-TSM).
   - `a3-highgpu-1g` uses `--boot-disk-type=pd-balanced`; `g4-standard-48` uses `--boot-disk-type=hyperdisk-balanced`.
   - `--request-valid-for-duration` must be between **`90s` and `7200s`** on `FLEX_START` (values `< 90s` fail API validation).
   - Allow 30–60s after GCE reports `RUNNING` for encrypted RAM initialization before the first SSH connection succeeds.

2. **Install Ubuntu's Secure-Boot-Signed NVIDIA Open Kernel Module (No Reboot Required):**
   - Because `--shielded-secure-boot` is enabled, unsigned DKMS modules are rejected by UEFI. Always install the kernel-matched pre-signed open module:
     ```bash
     sudo apt-get install -y \
       "linux-modules-nvidia-580-server-open-$(uname -r)" \
       nvidia-utils-580-server nvidia-headless-no-dkms-580-server-open \
       libnvidia-compute-580-server nvidia-compute-utils-580-server
     ```
   - `sudo modprobe nvidia` loads cleanly on the live kernel without rebooting.

3. **Enable Persistence + NVIDIA Confidential Computing Ready State (`nvidia-cc-ready.service`):**
   - Confidential GPUs stay blocked until persistence mode and the CC ready bit are set:
     ```bash
     sudo nvidia-smi -pm 1
     sudo nvidia-smi conf-compute -srs 1
     ```
   - Verify all three hard gates before starting inference:
     - `sudo nvidia-smi conf-compute -f` → **`CC status: ON`**
     - `sudo nvidia-smi conf-compute -e` → **`CC Environment: PRODUCTION`**
     - `sudo nvidia-smi conf-compute -grs` → **`Confidential Compute GPUs Ready state: ready`**

4. **Capture Live Hardware TEE Quote via Linux ConfigFS-TSM:**
   - Ubuntu 24.04's `7.0.0-*-gcp` kernel exposes `/sys/kernel/config/tsm/report`. Writing a 64-byte nonce (`sha256(host_pk || sid)` when binding to `openagents-host`) to `inblob` and reading `outblob` yields a real hardware-signed **8,000-byte Intel TDX DCAP Quote v4** (`04 00 02 00 81 00 00 00 ...`, Intel QE Vendor ID `939a7233-f79c-4ca9-940a-0db3957f0607`).

5. **Build Zero-Python `psionic-qwen4-serve` + Single-Arch `.ptxb`:**
   - **Do NOT shallow-clone `vendor/coax` (`--depth 1`):** Coax `0.53.0` validates the commit hash in `coax/CHANGELOG.md` against git history during `coax/build.sh`. Use full `git submodule update --init vendor/coax` (or pull a fingerprint-matched tarball from `gs://openagentsgemini-coax-build-cache/compiler/x86_64/<fingerprint>.tar.gz`).
   - **Always pass `CUBIN_ARCHES=90 PTX_ARCHES=90` (for H100) or `120` (for RTX PRO 6000):**
     - Without `CUBIN_ARCHES`, `qwen4-cuda-build.sh` compiles 6 GPU architectures in parallel (`170 MB` `.ptxb`).
     - Without `.ptxb`, single-threaded NVRTC JIT on the 74K-line `.cu` takes **4.5 minutes** on every cold boot (`272,036 ms`), whereas a prebuilt `sm_90`-only `.ptxb` (`64 MB`) loads in **`95.6 ms`** (**13 seconds** total cold start).
   - **Upstream Psionic patches (`OpenAgentsInc/psionic@b01c6499`, `#1222`–`#1225`):**
     1. **Now upstreamed in `psionic@b01c6499`** (kept as idempotent guards in `bootstrap.sh` for older `--psionic-ref` pins): `ps_zero_slot_kv_and_act` (`hp->key_length`), metadata-only shard 0 (`n_tensors == 0`), per-tensor CUDA 2D LoRA binding + `Q4K_HC_MIX_GATE_T` fix (attention/GDN-only LoRAs like `v13_native_tight` and `v11a_champion` now run cleanly with zero CUDA 700 errors), `Q4CudaLoraBind.target_off` byte-offset matching for cloned batch slots (`--max-slots > 1`), `sm_90`/`sm_120` `OA_LB` launch bounds, multi-slot CUDA Graph capture + 8-stream fork-join (`--max-slots 32`), `kv_budget_tokens` clamping to `CB_LIVE_MAX_KV` (`16M`) for `1M` ctx × `32` slots, zero-VRAM `Q8_0 → Q8S` dense repacking with `cu_ldg_cs_u32x4`, and zero-spill `q4_shexp_gu_q8_0_dp4a`.
     2. **Now upstreamed in `OpenAgentsInc/psionic@1762e106` (`#1227`, `IE-01`):** `Q4_SNAP_KV_MAX_TOK = 262,144` & `Q4_MAX_SNAPS = 64` across `#authority prefix-lru.coax` and `qwen4-cuda.c`, packed 256B-aligned two-tier `G1` VRAM (`--prefix-vram-gb 24`) + `G2` pinned host-RAM (`--prefix-ram-gb 128`, requires `LimitMEMLOCK=infinity`) prefix pool with weighted LRU demotion/promotion, direct slot save/restore (`qwen4_prefix_save_from` / `qwen4_prefix_restore_into`), strict `--zdr` zeroing on demotion/TTL sweep/shutdown (`--prefix-ttl-sec 1800`), batched multi-turn prefix cache matching (`ps_batch_list_unfilled_queued` covering both `queued` and `running` `filled==0` slots), and 16 `/health` pool telemetry fields. Verified live on `oa-conf-h100-us-1` (H100 TDX+CC): `32K`/`64K`/`128K` `G1 → G2 → G1` reload hits `99.88–99.97%` (`0.47–1.75 s` TTFT, exact needle retrieval), `126.7K` & `260.6K` `G1` hits reach `99.97–99.99%` (`221.5 ms` & `263.1 ms` TTFT, `1.915 ms` G1 DMA for `1,905 MiB`), `32K` `G2` restore measures `82.7 ms` in `kv_q8` (`97.7%` of H100 CC's `6.39 GiB/s` PCIe Gen4x16 AES-GCM-256 ceiling) / `55.5 ms` in `QWEN4_KV_Q4=1`, `C=16` concurrent distinct `X-Psionic-Cache-Salt` tenants get `0` cross-tenant hits and `16/16` (`>= 99.45%`) follow-up hits, and `6s` `--zdr` TTL sweep zeroes expired snapshots cleanly.
     3. **Now upstreamed in `OpenAgentsInc/psionic@b31562be` (`#1228`, `IE-03` / `OO-04`):** CUDA-Graph-safe BF16-packed `u32` SGMV multi-LoRA (`q4_sgmv_lora_rank32_{a,b}`, `256` output rows/CTA, unrolled `rank==32`, zero-B pair filtering, `PsLoraAdapterPool` + `PsSlotLoraTable` with FNV-1a dirty-checked async H2D sync and `on_adapter_free` coalesced VRAM slab eviction) + per-request `model: "ckpt:<id>"` & `POST /v1/lora` hot-swap with **zero CUDA Graph recapture**. Verified live on H100 TDX+CC: mixed-batch `slot 0=base / slot 1=v15_L11_24 / slot 2=v11a_champion` matches ungraphed reference (`argmax=(16,16,17)`, `max_abs_diff=(0.0,0.0,0.0)`, `inter_slot=(1.2577, 1.7683)`), `C=1` graphed SGMV decode overhead is **`2.82%`** (`100.52 -> 97.69 tok/s`, `< 3%` SLA), and dynamic HTTPS `POST /v1/lora` (`134.5 ms`) + `ckpt:<id>` keeps `cuda_graph_captures_total` frozen while `cuda_graph_launches_total` increments.

6. **Loopback Isolation, `--zdr`, and TLS/Tunnel Exposure:**
   - `psionic-qwen4-conf.service` binds **strictly to `127.0.0.1:8093`** with **`--zdr`** (zero data retention + `ps_zero_slot_kv_and_act` GPU KV/activation zeroing on slot release).
   - Never open port `8093` on GCE firewalls. Expose the endpoint only through:
     - **OpenAgents Cloud Confidential Gateway (live on `oa-conf-h100-us-2`):** Zero-log Caddy automatic HTTPS terminating **inside Intel TDX** (`https://34-10-63-135.sslip.io`, firewall tag `oa-conf-gpu-https`, `header_up Host 127.0.0.1:8093`, `log { output discard }`, fail-closed `401` bearer gate backed by GCP Secret Manager `oa-confidential-qwen4-token`), serving pre-merged `Qwen4-35B-A3B-v15-Abliterated-Q4_K_M.gguf` (`v15_L11_24`, `0/5` refusals, `0.0 ms` LoRA overhead on base path + dynamic BF16 SGMV `ckpt:<id>`) and wired via `OA_CONFIDENTIAL_QWEN4_URL` / `OA_CONFIDENTIAL_QWEN4_URLS` + `OA_CONFIDENTIAL_QWEN4_TOKEN` for Desktop/Web/CLI model **`confidential/psionic-qwen4`** (**Confidential Cloud · Psionic Qwen 4 Abliterated**), OR
     - **Encrypted E2EE tunnel with hardware TDX quote binding:** `openagents-host infer-share --upstream http://127.0.0.1:8093 --attestation-kind tdx --attestation-quote-file /mnt/nvme/attestation/tdx_quote.bin` (see [CLOUD_GPU_TUNNEL_SPEC.md](../agent-q/CLOUD_GPU_TUNNEL_SPEC.md)), OR
     - **SSH local port forward** for owner/operator testing: `gcloud compute ssh oa-conf-h100-us-1 --zone=us-central1-a -- -L 8093:127.0.0.1:8093 -N`.

---

## 4. Automated Day-5.5 Renewal, Regional GCS Mirrors, 4-Step Canary & `oa-fleet-router` (`IE-13` / `IE-14`)

Because `FLEX_START` has a hard 7-day (`604800s`) hypervisor termination limit (`instanceTerminationAction: DELETE`):

1. **Sync Regional GCS Weight & `.ptxb` Mirrors (`< 45 s` Cold Start):**
   ```bash
   scripts/gcp-confidential-gpu/sync-gcs-mirrors.sh \
     --regions "us-central1 us-south1 us-east5 europe-west4" \
     --model-variant q4km
   ```
   `bootstrap.sh` automatically detects the VM's region (`gs://openagentsgemini-psionic-mirror-<region>`), pulls verified shards + precompiled `sm_90`/`sm_120` `.ptxb` tarballs at `> 2–3 GB/s` with `sha256sum -c`, and pre-warms the static system-prompt `G1` VRAM slot before serving traffic.

2. **Automated Zero-Downtime Day-5.5 (`132h`) Renewal & Xid Health Controller:**
   ```bash
   # Check age + Xid/ECC/loopback health (exits 0 if healthy, 10 if renewal needed):
   scripts/gcp-confidential-gpu/renew.sh --name oa-conf-h100-us-1 --zone us-central1-a --check-only

   # Execute full zero-downtime replacement (provision -> bootstrap -> verify -> 4-step canary -> 60s SSE drain -> delete):
   scripts/gcp-confidential-gpu/renew.sh \
     --name oa-conf-h100-us-1 \
     --zone us-central1-a \
     --stable-url https://34-46-111-79.sslip.io \
     --canary-url-template "https://{DASH_IP}.sslip.io"
   ```

3. **4-Step Canary Rollout (`5% → 25% → 50% → 100%`) & Active-Active Multi-Zone `oa-fleet-router`:**
   ```bash
   scripts/gcp-confidential-gpu/canary-deploy.sh \
     --stable-id oa-conf-h100-us-1 --stable-url https://34-46-111-79.sslip.io \
     --canary-id oa-conf-g4-us-1 --canary-url https://34-174-0-10.sslip.io --canary-zone us-south1-a --canary-profile g4-sev
   ```
   `apps/web/src/server/routes/inferenceRoutes.ts` (`oa-fleet-router`, `IE-13`) consumes `OA_CONFIDENTIAL_QWEN4_URLS`, `OA_TPU_US_URL`, and `OA_TPU_ASIA_URL` with persistent HTTP/1.1 & HTTP/2 keep-alive pooling (`X-OA-Timing`), routing `--zdr` / `@tier:tee` / `> 32K` strictly to Confidential GPUs (with `HMAC-SHA256` sticky `G1` KV-prefix affinity) and standard `<= 32K` turns to `oa-serve-us` (`$1.64/1M`) with automatic `< 35s` `oa-serve-asia` spillover.

4. **Immediate Early Teardown:**
   ```bash
   gcloud compute instances delete oa-conf-h100-us-1 --zone=us-central1-a --project=openagentsgemini --quiet
   ```

---

## 5. Live Verification Receipts

### Live Day-5.5 Zero-Downtime Replacement, Pre-Merged `v15` Flagship & 4-Step Canary Cutover (`oa-conf-h100-us-1` → `oa-conf-h100-us-2`, `2026-12-12`, `psionic#1228` + `openagents#14648`)

- **Active Successor Instance:** `oa-conf-h100-us-2` · `us-central1-a` · `a3-highgpu-1g` · External IP `34.10.63.135` (`https://34-10-63-135.sslip.io`, fail-closed `401` / auth `200`, firewall tag `oa-conf-gpu-https`) · Internal IP `10.128.0.56`
- **Scheduling Lock:** `provisioningModel: FLEX_START`, `preemptible: false`, `maxRunDuration: 604800s` (created `2026-12-12T04:41:05-08:00`, locked through `2026-12-19 ~06:41 CST`), `instanceTerminationAction: DELETE`
- **Guest TEE & NVIDIA CC Proof (`verify.sh` PASS):**
  - `/dev/tdx_guest` present · ConfigFS-TSM hardware quote: provider `tdx_guest`, **`8,000` bytes**
  - `NVIDIA H100 80GB HBM3` · Driver `580.196.07` · `CC status: ON` · `CC Environment: PRODUCTION` · `Confidential Compute GPUs Ready state: ready`
  - Loopback socket: `LISTEN 127.0.0.1:8093` · `--zdr` · `max_ctx=1048576` · `max_slots=32` · `prefix_slots=64` (`G1=24 GiB`, `G2=128 GiB`) · `mtp_ready=true` (`spec_draft_k=3`) · `supports_dynamic_lora=true`
- **Pre-Merged Flagship Artifact & PQ `#1216` Manifest (`psionic#1228`):**
  - Source champion: `gs://openagentsgemini-psionic-ergo-us/qwen4-post-train/champions/v15_L11_24/adapter_model.safetensors` (`sha256: 470dd872e433b46a086035269ab779169ef9964b4596619f45c8d6c1290a263e`)
  - Merged via `psionic-lora-merge --protect-edited --edited-dtype q8_0`: `Qwen4-35B-A3B-v15-Abliterated-Q4_K_M.gguf` (`matched=100`, `edited=100`, `untouched=782` verified `byte_identical=true`, `fp64 mean_rel_delta=0.006821 max=0.039323`, **`0/5` refusals**)
  - Ed25519 + ML-DSA-65 PQ-signed detached `#1216` manifest (`Qwen4-35B-A3B-v15-Abliterated-Q4_K_M.gguf.psig`, verified via `psionic-manifest verify`):
    - `manifest_root`: `3bd922b4c4da15d410690806732377493d4a27591f1c966b03513b5ae056bf8c`
    - `metadata_sha256`: `0cf741936f24683155a97ea326fb625f23e965e66a4431c3de1293d6d1b05f78`
    - `signer_pubkey`: `9cabab1f70fc0d04cc96b9ac82f30b8db2834cd8ac10cd1aea00579772660649`
- **Regional GCS Mirror & Cold-Start Timing (`OpenAgentsInc/psionic@b31562be`, `sm_90` `.ptxb`):**
  - Staged into `gs://openagentsgemini-psionic-mirror-{us-central1,us-south1,us-east5,europe-west4}` (`models/qwen4-35b-a3b/q4km-v15/`, `models/lora/active/`, `bin/sm_90/b31562be/`)
  - Cold-start pull & boot on `oa-conf-h100-us-2`: prebuilt `sm_90` `.ptxb` + binary bundle **`2s`** (`sha256sum -c OK`), **`engine_load_sec = 27s`** (`< 45s` model-load + engine-ready SLA; `pull_sec = 47s` at `713.8 MiB/s` CRC32C-verified for 31.8 GiB single-file GGUF)
- **Live 4-Step Canary Rollout (`5% → 25% → 50% → 100%`) & Zero-Drop SSE Drain (`oa-conf-h100-us-1` → `oa-conf-h100-us-2`):**
  - Executed `scripts/gcp-confidential-gpu/canary-deploy.sh` under continuous `C=4` concurrent HTTPS SSE `/v1/chat/completions` traffic: **`114` SSE streams completed**, **`0` errors (`5xx = 0.00%`)**, **`0` dropped SSE streams** across all 4 shifts (`0%: 9/0`, `5%: 20/3`, `25%: 17/4`, `50%: 19/12`, `100%: 0/30`), total rollout `78.89s`
  - Prometheus `/metrics` histogram SLO gate on `oa-conf-h100-us-2`: **`P99 ITL = 24.8–24.9 ms`** (`<= 50 ms`), **`P99 TTFT = 199.0–1974.0 ms`** (`<= 3000 ms`), `cuda_graph_launches_total: 630 → 3661`
  - Live `C=4` throughput gain (pre-merged `v15` vs. legacy runtime LoRA): `oa-conf-h100-us-1` avg **`64.2 tok/s`** (`1668.5 ms` TTFT) → `oa-conf-h100-us-2` avg **`90.5 tok/s`** (`+41.0%` per-user, `1295.6 ms` TTFT); single-stream `verify.sh` decode up to **`132.7 tok/s`**
  - Dynamic HTTPS `POST /v1/lora` + `model: "ckpt:v15_dyn"` on `oa-conf-h100-us-2`: loaded in `134.5 ms` with `0 MB` VRAM delta (`32229 MiB`), **`cuda_graph_launches_total: 3661 → 3721`** with **zero graph recapture (`cuda_graph_captures_total: 24 → 24`)**
  - Retiring node `oa-conf-h100-us-1` drained cleanly to `active_slots = 0` and was deleted. Active fleet spec:
    ```
    OA_CONFIDENTIAL_QWEN4_URLS="oa-conf-h100-us-2=https://34-10-63-135.sslip.io@weight=100@zone=us-central1-a@profile=h100-tdx"
    ```

### Historical Baseline Receipt (`oa-conf-h100-us-1`, `2026-12-10`, Retired `2026-12-12`)

- **Instance:** `oa-conf-h100-us-1` · `us-central1-a` · `a3-highgpu-1g` · External IP `34.46.111.79` · Internal IP `10.128.0.74`
- **Scheduling Lock:** `provisioningModel: FLEX_START`, `preemptible: false`, `maxRunDuration: 604800s` (created `2026-12-10T19:06:50-08:00`, locked through `2026-12-17 ~21:07 CST`), `instanceTerminationAction: DELETE`
- **Guest TEE Proof:**
  - `/dev/tdx_guest` present; `Memory Encryption Features active: Intel TDX`; `systemd[1]: Detected confidential virtualization tdx`
  - ConfigFS-TSM hardware quote: provider `tdx_guest`, **`8,000` bytes**, header `04 00 02 00 81 00 00 00 00 00 00 00 93 9a 72 33 f7 9c 4c a9 94 0a 0d b3 95 7f 06 07` (Intel TDX DCAP Quote v4)
- **GPU CC Proof:**
  - `NVIDIA H100 80GB HBM3` · Driver `580.196.07` (Secure-Boot signed `linux-modules-nvidia-580-server-open-7.0.0-1021-gcp`)
  - `CC status: ON` · `CC Environment: PRODUCTION` · `Confidential Compute GPUs Ready state: ready`
- **Runtime & Storage:**
  - `OpenAgentsInc/psionic@b01c6499` (`#1222`–`#1225`) + `OpenAgentsInc/coax` `0.53.0` + CUDA `12.8.93`
  - `qwen4-kernels-cuda.ptxb` (`64 MB`, `sm_90`-only): loaded in **`94–98 ms`** (13 s cold start)
  - Model: `Qwen4-35B-A3B-Q4_K_M` (3 shards, `ggml-org`) + `mtp-Qwen4-35B-A3B-Q4_0.gguf` (`--draft-k 3`) + `--lora /mnt/nvme/models/lora/v11a_champion/adapter_model.safetensors`, **`1,048,576` (`1M`) ctx** (elastic `32,768`-token `kv_q8` pages on 10 QSA + 1 MTP attention layers, O(1) recurrent state on 30 GDN layers), **`32` batch slots** (`4` prefix slots), **`--zdr`**
  - Memory: `26,548 MiB / 81,559 MiB` VRAM active (`20,691 MB` allocated, `55.0 GiB` free VRAM; `24,348 MiB` verified across the `32K → 64K` elastic KV page boundary with exact needle retrieval) · `10,987 MB` host PLE · `750 GiB` NVMe RAID0 at `/mnt/nvme`
  - Socket: `LISTEN 127.0.0.1:8093` (loopback only)

### Live `/v1/chat/completions` Streaming Benchmarks (Inside TDX + H100 CC)

| Configuration (`oa-conf-h100-us-1`, `--zdr`) | `C=1` Decode | `C=8` Aggregate (`per-user`) | `C=32` Aggregate | `C=64` Aggregate | Peak VRAM |
|---|---:|---:|---:|---:|---:|
| **Baseline (`psionic@27a9f57`, `--max-slots 8 --draft-k 2`)** | `72.2 tok/s` | `144.1 tok/s` (`20.9`/u) | `144.4 tok/s` | `144.8 tok/s` | `24,168 MiB` |
| **Optimized Base (`psionic@3183ea8c`, `--max-slots 32 --draft-k 3`, 32K)** | **`125.4 tok/s`** (`+73.7%`) | **`196.9 tok/s`** (`30.8`/u, `+36.6%`) | **`219.1 tok/s`** (`+51.8%`) | **`221.0 tok/s`** (`+52.6%`) | `29,284 MiB` |
| **Live Production (`psionic@b01c6499`, `v11a_champion` LoRA, `1M` ctx, 32 slots)** | **`111.6 tok/s`** | **`176.8 tok/s`** (`26.7`/u) | **`208.4 tok/s`** | — | `26,548 MiB` |

*(Full concurrency & MTP `K=3` code/math tables (`151–181.7 tok/s` single-stream) are documented in [2026-12-10-confidential-h100-concurrency-benchmark.md](../psionic/2026-12-10-confidential-h100-concurrency-benchmark.md). Remaining Hopper FP8/`wgmma`+TMA prefill and DFlash2 `B=8` work is tracked in `OpenAgentsInc/psionic#1225` and `#1226`.)*
