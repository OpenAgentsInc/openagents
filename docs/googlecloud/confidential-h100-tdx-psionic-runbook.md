# Repeatable Runbook: GCP Confidential GPU + Zero-Python Psionic Inference

**Last Verified Live:** `2026-12-10` on `oa-conf-h100-us-1` (`us-central1-a`, `a3-highgpu-1g`, Intel TDX + NVIDIA H100 80GB HBM3)  
**GCP Project:** `openagentsgemini` (`157437760789`)  
**Companion Docs:** [2026-12-10-provisioning-and-hosting-master-plan.md](./2026-12-10-provisioning-and-hosting-master-plan.md) · [2026-12-10-confidential-h100-concurrency-benchmark.md](../psionic/2026-12-10-confidential-h100-concurrency-benchmark.md) *(live `C=1..64` scaling & tok/s report)* · [06 · Zero Data Retention (ZDR)](../encryption/06-zero-data-retention-zdr.md) · [RFC-002-confidential-inference.md](../encryption/RFC-002-confidential-inference.md) · [CLOUD_GPU_TUNNEL_SPEC.md](../agent-q/CLOUD_GPU_TUNNEL_SPEC.md)  
**Automation Scripts:**
- [`scripts/gcp-confidential-gpu/provision.sh`](../../scripts/gcp-confidential-gpu/provision.sh) — Multi-zone sequential Confidential GPU provisioning + guest TEE verification
- [`scripts/gcp-confidential-gpu/bootstrap.sh`](../../scripts/gcp-confidential-gpu/bootstrap.sh) — Idempotent Secure-Boot NVIDIA CC driver, NVMe RAID0, ConfigFS-TSM hardware quote, CUDA 12.8, Psionic `sm_90`/`sm_120` `.ptxb` build, model staging, and `systemd` setup
- [`scripts/gcp-confidential-gpu/verify.sh`](../../scripts/gcp-confidential-gpu/verify.sh) — End-to-end attestation, CC state, loopback isolation, `/health`, and 3-turn streaming tok/s verification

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
   - **Upstream Psionic patches applied automatically by `bootstrap.sh` (as of `psionic@27a9f57`):**
     1. `psionic/platform/qwen4-cuda.c` (`ps_zero_slot_kv_and_act`): replaces `hp->head_dim` with `hp->key_length`.
     2. `psionic/platform/qwen4-gguf.c`: permits metadata-only shard 0 (`n_tensors == 0` when `i == 0 && g->n_shards > 1`) required by `ggml-org/Qwen4-35B-A3B-GGUF` 3-shard `Q4_K_M` / `Q8_0` splits.
     3. `psionic/platform/qwen4-cuda.c` (`Q4CudaLoraBind.target_off`): matches LoRA bindings by byte offset within `Qwen4Session` so cloned batch slots (`--max-slots > 1`) apply loaded LoRA adapters instead of comparing `&primary->layers[il]` pointers against `&slot->layers[il]`. Verified live on `oa-conf-h100-us-1` (`v11a_champion`, `--max-slots 8`, `C=2` concurrent reasoning-on + reasoning-off): `0/5` refusals vs `3/3` refusals before the fix.
     4. `psionic/platform/{batch-scheduler.{h,c},qwen4-cuda.c,qwen4-serve.c}`: batched multi-turn prefix cache restoration (`qwen4_prefix_query_match` + `ps_batch_list_unfilled_queued` + turn-boundary snapshot save before `<|im_start|>assistant\n<think>...` + preserving tenant `salt_id` after `qwen4_session_fork_state` + `usable_len` `req_n = pos + 1` fix + H100 `max_batch=1024` / `prefill_chunk=512`). Verified live on `oa-conf-h100-us-1`: multi-step tool-call turns (`reasoning_effort="low"`) hit **`98.1%` cache (`317.8 ms` TTFT, `105.8 tok/s` decode)**; 6-step growing chat (`5K → 17K`) stays flat at **`~2.1–2.2s` TTFT** (`86.3%` cached) vs `52.5s` uncached; concurrent `C=2` decode stays at **`86.9 tok/s`** vs `11.4–13.1 tok/s` before.
   - **Known issue (`psionic@27a9f57`):** Passing `--lora` with attention/GDN-only safetensors cartridges (`v13_native_tight`) currently triggers `q4_moe_up_gate: CUDA error 700` on CUDA; `bootstrap.sh` stages the LoRA to `/mnt/nvme/models/lora/active/` and keeps `--lora` opt-in (`--enable-lora`) until that upstream CUDA LoRA fix lands.

6. **Loopback Isolation, `--zdr`, and TLS/Tunnel Exposure:**
   - `psionic-qwen4-conf.service` binds **strictly to `127.0.0.1:8093`** with **`--zdr`** (zero data retention + `ps_zero_slot_kv_and_act` GPU KV/activation zeroing on slot release).
   - Never open port `8093` on GCE firewalls. Expose the endpoint only through:
     - **OpenAgents Cloud Confidential Gateway (live on `oa-conf-h100-us-1`):** Zero-log Caddy automatic HTTPS terminating **inside Intel TDX** (`https://34-46-111-79.sslip.io`, firewall tag `oa-conf-gpu-https`, `header_up Host 127.0.0.1:8093`, `log { output discard }`, fail-closed `401` bearer gate backed by GCP Secret Manager `oa-confidential-qwen4-token`), serving `v11a_champion` (`v11a_L11_24_m170_o165` surgical LoRA) and wired to `openagents.com` `/api/v1/inference` via `OA_CONFIDENTIAL_QWEN4_URL` + `OA_CONFIDENTIAL_QWEN4_TOKEN` for Desktop/Web/CLI model **`confidential/psionic-qwen4`** (**Confidential Cloud · Psionic Qwen 4 Abliterated**), OR
     - **Encrypted E2EE tunnel with hardware TDX quote binding:** `openagents-host infer-share --upstream http://127.0.0.1:8093 --attestation-kind tdx --attestation-quote-file /mnt/nvme/attestation/tdx_quote.bin` (see [CLOUD_GPU_TUNNEL_SPEC.md](../agent-q/CLOUD_GPU_TUNNEL_SPEC.md)), OR
     - **SSH local port forward** for owner/operator testing: `gcloud compute ssh oa-conf-h100-us-1 --zone=us-central1-a -- -L 8093:127.0.0.1:8093 -N`.

---

## 4. Rolling 7-Day Renewal & Clean Teardown

Because `FLEX_START` has a hard 7-day (`604800s`) hypervisor termination limit (`instanceTerminationAction: DELETE`):

1. **Zero-Downtime Renewal (Day 6, ~12–24h before expiry):**
   ```bash
   scripts/gcp-confidential-gpu/provision.sh --profile h100-tdx --name oa-conf-h100-us-2 --bootstrap
   scripts/gcp-confidential-gpu/verify.sh --name oa-conf-h100-us-2 --zone <winning-zone>
   # Cut traffic / tunnel invite over to oa-conf-h100-us-2, then delete the old node:
   gcloud compute instances delete oa-conf-h100-us-1 --zone=us-central1-a --project=openagentsgemini --quiet
   ```
2. **Immediate Early Teardown:**
   ```bash
   gcloud compute instances delete oa-conf-h100-us-1 --zone=us-central1-a --project=openagentsgemini --quiet
   ```

---

## 5. Live Verification Receipt (`oa-conf-h100-us-1`, `2026-12-10`)

- **Instance:** `oa-conf-h100-us-1` · `us-central1-a` · `a3-highgpu-1g` · External IP `34.46.111.79` · Internal IP `10.128.0.74`
- **Scheduling Lock:** `provisioningModel: FLEX_START`, `preemptible: false`, `maxRunDuration: 604800s` (created `2026-12-10T19:06:50-08:00`, locked through `2026-12-17 ~21:07 CST`), `instanceTerminationAction: DELETE`
- **Guest TEE Proof:**
  - `/dev/tdx_guest` present; `Memory Encryption Features active: Intel TDX`; `systemd[1]: Detected confidential virtualization tdx`
  - ConfigFS-TSM hardware quote: provider `tdx_guest`, **`8,000` bytes**, header `04 00 02 00 81 00 00 00 00 00 00 00 93 9a 72 33 f7 9c 4c a9 94 0a 0d b3 95 7f 06 07` (Intel TDX DCAP Quote v4)
- **GPU CC Proof:**
  - `NVIDIA H100 80GB HBM3` · Driver `580.196.07` (Secure-Boot signed `linux-modules-nvidia-580-server-open-7.0.0-1021-gcp`)
  - `CC status: ON` · `CC Environment: PRODUCTION` · `Confidential Compute GPUs Ready state: ready`
- **Runtime & Storage:**
  - `OpenAgentsInc/psionic@27a9f57` + `OpenAgentsInc/coax` `0.53.0` + CUDA `12.8.93`
  - `qwen4-kernels-cuda.ptxb` (`64 MB`, `sm_90`-only): loaded in **`95.6 ms`** (13 s cold start)
  - Model: `Qwen4-35B-A3B-Q4_K_M` (3 shards, `ggml-org`) + `mtp-Qwen4-35B-A3B-Q4_0.gguf` (`K=2`) + `--lora /mnt/nvme/models/lora/v11a_champion/adapter_model.safetensors`, **`1,048,576` (`1M`) ctx** (elastic `32,768`-token `kv_q8` pages on 10 QSA + 1 MTP attention layers, O(1) recurrent state on 30 GDN layers), `8` batch/prefix slots, **`--zdr`**
  - Memory: `22,886 MiB / 81,559 MiB` VRAM idle (`20,691 MB` allocated, `57.7 GiB` free VRAM; `24,348 MiB` after live `49,464`-token needle-in-a-haystack verification crossing the `32K → 64K` elastic KV page boundary with exact needle retrieval) · `10,987 MB` host PLE · `750 GiB` NVMe RAID0 at `/mnt/nvme`
  - Socket: `LISTEN 127.0.0.1:8093` (loopback only)

### Live `/v1/chat/completions` Streaming Benchmarks (Inside TDX + H100 CC)

| Turn | Prompt | Completion Tokens | TTFT | Decode Throughput | End-to-End Throughput |
|---|---|---:|---:|---:|---:|
| **Turn 1 (warmup)** | Python binary search + complexity | `160` | **`164.3 ms`** | **`72.2 tok/s`** | `67.2 tok/s` |
| **Turn 2 (steady-state code)** | TypeScript `O(1)` LRU cache | `256` | **`153.4 ms`** | **`72.1 tok/s`** | `69.1 tok/s` |
| **Turn 3 (prose)** | Intel TDX + Hopper CC explanation | `256` | **`158.4 ms`** | **`72.1 tok/s`** | `69.0 tok/s` |

*(Note: `psionic-qwen4-serve` on `Q4_K_M` is currently utilizing only a small fraction of H100's 3.35 TB/s HBM3 bandwidth due to un-repacked scalar FP32 MoE fallbacks documented in [2026-12-06-qwen4-rtx-pro-6000-audit-and-optimization-plan.md](../desktop/2026-12-06-qwen4-rtx-pro-6000-audit-and-optimization-plan.md); as those CUDA MoE kernels land in `OpenAgentsInc/psionic`, re-running `bootstrap.sh` on this exact H100 node will scale single-stream decode well past `400–1,000+ tok/s`.)*
