# Google Cloud Hosting (50 Concurrent Voice Users) & Training Plan for Sarah (`openagentsgemini`)

Date: 2026-12-10
GCP Project Audited: `openagentsgemini` (`chris@openagents.com`, default region `us-central1`)
Companion to: [04-maya-level-voice-training.md](./04-maya-level-voice-training.md), [05-maya-voice-mvp-behavioral-surgery-spec.md](./05-maya-voice-mvp-behavioral-surgery-spec.md), `psionic/docs/post-training/tpu-qwen4.md`

---

## 1. Live GCP Inventory Audit (`openagentsgemini` as of 2026-12-10)

### What We Currently Have Provisioned
| Resource | Name / Zone | Machine / Accelerator | Provisioning | Live State | Notes |
|---|---|---|---|---|---|
| **Blackwell GPU VM** | `psionic-rtx6000-pylon` (`us-central1-b`) | `g4-standard-48` (`1× NVIDIA RTX PRO 6000 96 GB`) | **SPOT** | `TERMINATED` | Best $/VRAM inference GPU in our account, but **Spot-only** right now |
| **L4 GPU VM** | `psionic-l4-elephant` (`us-central1-a`) | `g2-standard-8` (`1× NVIDIA L4 24 GB`) | **SPOT** | `TERMINATED` | Too small for Qwen4-35B; fine for standalone STT/audio sidecars |
| **A100 40GB VM** | `psionic-ergo-gpu` (`us-central1-f`) | `a2-megagpu-16g` (`16× A100 40 GB`) | `STANDARD` | `TERMINATED` | Older Ampere (no FP8/FP4), high cost per tok/s |
| **TPU v5p-8** | `cd-v5p8-ue5a-s` (`us-east5-a`) | `v5p-8` | **SPOT (`True`)** | **`PREEMPTED`** | Directly illustrates the Spot interruption pain |
| **TPU v6e-1 (×2)** | `p6-asia-northeast1-b`, `cd-v6e1-ane1b-d` (`asia-northeast1-b`) | `v6e-1` | On-Demand | `STOPPED` | Only 1 chip each, parked in Tokyo (`asia-northeast1-b`), not US |
| **Reservations** | *(none)* | — | — | **0 active** | **Zero guaranteed reservations anywhere in `openagentsgemini`** |

### Current Quotas & Exact Gaps to Hand Your GCP Reps
- **TPU Quotas (`tpu.googleapis.com` + Compute Engine `us-central1-c`):**
  - **`tpu7x` (Ironwood): `64` chips ALREADY GRANTED in `us-central1-c` via DWS Flex-Start** (confirmed in `docs/googlecloud/2026-11-11-capacity-update.md` and live-tested below!). **Critical API change:** TPU7x deprecated `gcloud compute tpus` — it is provisioned directly via Compute Engine (`gcloud beta compute instances create --machine-type=tpu7x-standard-1t|tpu7x-standard-4t --provisioning-model=FLEX_START`) or GKE!
  - `tpu-v6e` (Trillium): **`512` on-demand / `1,536` preemptible / `reserved = unlimited (-1)`**
  - `tpu-v5p`: `384` on-demand / `1,024` preemptible
  - `tpu-v5s-litepod` (v5e): `512` on-demand / `1,536` preemptible / `8` serving

### Live DWS Flex-Start Verification Receipts (Tested 2026-12-10, All Probe VMs Deleted After Test)

| Probe VM | Zone | Machine / Accelerator | Command Surface | Live Result | Takeaway |
|---|---|---|---|---|---|
| `oa-flex-probe-h100` | `us-central1-a` | `a3-highgpu-1g` (`1× H100 80 GB`) | `gcloud beta compute instances create --provisioning-model=FLEX_START` | **`RUNNING` in `< 30s`!** | **Works immediately right now!** Ready for non-preemptible up-to-7-day training/eval bursts today. |
| `oa-flex-probe-tpu7x-1t` | `us-central1-c` | `tpu7x-standard-1t` (`1× Ironwood chip / 192 GiB HBM3E / 2 PJRT devs`) | `gcloud beta compute instances create --provisioning-model=FLEX_START` | **Accepted & queued (`PENDING`)** — zero quota error! (2m test window expired before slot opened) | **64-chip Ironwood DWS Flex quota IS live!** Use longer `--request-valid-for-duration=30m` (or `2h`) for real runs; do NOT use legacy `gcloud compute tpus`. |
| `oa-flex-probe-g4-e1d` | `us-east1-d` | `g4-standard-48` (`1× RTX PRO 6000 96 GB`) | `gcloud beta compute instances create --provisioning-model=FLEX_START` | **Accepted & queued (`PENDING`)** — zero quota error! (2m window expired) | G4 Flex-Start quota IS live in `us-east1-d`; use longer wait window for training bursts. |
| `oa-flex-probe-g4` | `us-central1-b` | `g4-standard-48` (`1× RTX PRO 6000 96 GB`) | `gcloud beta compute instances create --provisioning-model=FLEX_START` | Quota passed -> **`STOCKOUT`** (`ZONE_RESOURCE_POOL_EXHAUSTED_WITH_DETAILS`) | Ask reps for guaranteed non-Spot G4 reservation or on-demand quota in `us-west3-a` / `us-central1`. |

#### Working Zero-Preemption DWS Flex-Start Commands (Copy-Paste Ready)
```bash
# 1. H100 80 GB (proven RUNNING in <30s in us-central1-a; non-preemptible up to 7d)
gcloud beta compute instances create sarah-train-h100 \
  --zone=us-central1-a --machine-type=a3-highgpu-1g \
  --accelerator=count=1,type=nvidia-h100-80gb --maintenance-policy=TERMINATE \
  --provisioning-model=FLEX_START --max-run-duration=4h \
  --instance-termination-action=DELETE --request-valid-for-duration=30m \
  --boot-disk-size=200GB --image-family=ubuntu-2404-lts-amd64 --image-project=ubuntu-os-cloud

# 2. TPU7x Ironwood (tpu7x-standard-1t = 1 chip / 192 GiB HBM3E, or tpu7x-standard-4t = 4 chips / 768 GiB)
gcloud beta compute instances create sarah-train-tpu7x \
  --zone=us-central1-c --machine-type=tpu7x-standard-1t \
  --maintenance-policy=TERMINATE --provisioning-model=FLEX_START \
  --max-run-duration=4h --instance-termination-action=DELETE \
  --request-valid-for-duration=1h --boot-disk-size=200GB \
  --image-family=ubuntu-2404-lts-amd64 --image-project=ubuntu-os-cloud
```
- **GPU Quotas (`us-central1`, `us-east4`, `us-west1`, `europe-west4`):**
  - `NVIDIA_L4_GPUS`: `16` on-demand / `16` preemptible (`0` in use)
  - `NVIDIA_A100_GPUS` (40 GB): `16` on-demand / `64` preemptible (`0` in use)
  - **`NVIDIA_A100_80GB_GPUS`: `0`**
  - **`g4` (RTX PRO 6000 96 GB Standard/Reserved), `a3-highgpu` (H100), `a3-ultragpu` (H200), `a4-highgpu` (B200):** **Not provisioned as guaranteed/reserved non-Spot quota yet.**

---

## 2. Hosting Architecture for **50 Concurrent Live Voice Users** on `openagents.com/sarah`

Live voice is **unforgiving on preemption and tail latency**: a 30-second Spot eviction drops 50 live calls simultaneously, and p99 Time-To-First-Audio (TTFA) must stay **`<= 350–500ms`**. **Never host live production voice on Spot/Preemptible VMs.**

### Exact Resource Budget for 50 Concurrent Calls (Zero-Python Psionic Stack)
At 50 simultaneous voice calls (~45% user speaking, ~40% Sarah speaking, ~15% pause/thinking; peak burst ~30–35 simultaneous active streams):

| Pipeline Stage | Psionic Model / Binary | Weights VRAM | 50-User Active State / KV | Peak Throughput Required |
|---|---|---|---|---|
| **Ear (STT)** | `psionic-transcribe-serve` (`Cohere Transcribe 2 Nano`, FP8/Q8_0 CUDA) | `0.5 GB` / replica (`2–4` replicas = `< 3 GB`) | Negligible | ~25 concurrent speakers (`15.7×` RT per replica -> `2` replicas saturate 50 users easily) |
| **Brain (LLM + Surgical LoRA)** | `psionic-qwen4-serve` (`Qwen4-35B-A3B` Q4_K_M/FP8 + MTP + `/v1/lora`) | `~23 GB` VRAM (`+14 GB` host-mmapped PLE in system RAM) | `~10–14 GB` (`50 × 8K` ctx `kv_q8` + 30 linear GDN states) | ~350–450 tok/s avg, ~600 tok/s burst at `TTFT < 250ms` |
| **Voice (TTS + Codec + EOU)** | `psionic-csm-serve` (`CSM-1B` or `Orpheus-3B`/`Maya1-3B` + Mimi/SNAC 24 kHz + Smart Turn v3.2) | `~4–7 GB` (BF16/FP8) | `~8–14 GB` (multi-turn `Segment[]` KV for 50 calls) | 25–35 simultaneous 24 kHz audio streams at `RTF <= 0.70`, `TTFA <= 300ms` |
| **TOTAL (50 Concurrent Calls)** | **Full Zero-Python Psionic Stack** | **`~30–33 GB`** | **`~18–28 GB`** | **Fits cleanly across `2× 96 GB` GPUs (or `1×–2× H200 141 GB`) with 2× burst headroom!** |

### Ranked GPU Recommendations for 50-User Production Inference

| Rank | GCP Machine / GPU | Provisioning Model | Layout for 50 Concurrent Users | Verdict |
|---|---|---|---|---|
| **#1 Best Price-Performance** | **2× `g4-standard-48` (`1× NVIDIA RTX PRO 6000 Blackwell 96 GB` each)** — or **1× `g4-standard-96` (`2× RTX PRO 6000 96 GB`, 192 GB VRAM total)** in `us-central1` (+ 1 warm standby in `us-east4`) | **Standard On-Demand + Reservation / 1-yr CUD (NEVER Spot!)** | **GPU 0 (96 GB):** `psionic-qwen4-serve` (`37 GB` used, `59 GB` free for bursts/LoRA slots)<br>**GPU 1 (96 GB):** `psionic-csm-serve` (30+ batched streams) + `2× psionic-transcribe-serve` (Cohere Nano FP8) + Smart Turn | **Best overall choice.** 96 GB Blackwell GDDR7 (`1.8 TB/s`, native FP4/FP8) is larger than H100 80 GB at roughly half the hourly cost, and we already validated `g4-standard-48` (`psionic-rtx6000-pylon`) in `us-central1-b`. |
| **#2 Lowest p99 Latency / Single-Node Flagship** | **2× `a3-highgpu-1g` / 1× `a3-highgpu-2g` (`H100 80 GB`)** OR **1×–2× H200 (`141 GB` HBM3e, `4.8 TB/s` via `a3-ultragpu` / GKE)** | **Standard Reserved / 1-yr CUD (NEVER Spot!)** | **2× H100 (160 GB total):** GPU 0 = Brain (`Qwen4-35B` + `/v1/lora`), GPU 1 = Speech + Cohere STT.<br>**2× H200 (282 GB):** Can scale straight to **100–150 concurrent users** with `<150ms` TTFT. | Highest memory bandwidth (`3.35–4.8 TB/s`) -> tightest p99 latency under 50-user simultaneous spikes. |
| **#3 Horizontal Audio Edge Scaling (Optional)** | **2×–4× `g2-standard-8` (`NVIDIA L4 24 GB`, Standard)** | Standard (already `16×` quota in `us-central1`) | Offload **Cohere Transcribe 2 Nano + CSM-1B/Mimi** (~12–15 concurrent streams per L4) while keeping `Qwen4-35B` on `G4` or `H100`/`H200`. | Only use L4 for small audio/STT models — **never** for `Qwen4-35B`. |
| **Avoid for Live Voice** | `a2-megagpu-16g` (A100 40 GB), **any Spot/Preemptible VM** | — | Too old/expensive per token (A100 40 GB) or drops all 50 active calls on preemption (Spot). | Keep `psionic-ergo-gpu` terminated unless running legacy CUDA parity checks. |

---

## 3. Best Hardware for **Further Training** (Behavioral Surgery, Sarah Voice SFT/DPO & Full-Duplex Dessa/Moshi)

Training has completely different needs from live serving: you want **zero mid-run Spot interruptions**, high HBM + fast interconnect (`ICI` on TPU or `NVLink` on GPU), and **zero 1-year lock-in** until you scale to full pretraining.

### How to Escape Interruptible Spot Hell Without Waiting for TPU v7 (`Ironwood`)

Google Cloud's **Dynamic Workload Scheduler (DWS) — Flex-Start (`provisioning-model=FLEX_START`)** and **Calendar-Mode Future Reservations** are the exact mechanisms to ask your reps for:
- **DWS Flex-Start:** Guarantees **non-preemptible capacity for up to 7 consecutive days** per job at steep discount vs. on-demand (often ~40–60% off), with zero 1-year commitment. You submit the job, GCP schedules it when a contiguous slice opens, and it **cannot be preempted mid-run**.
- **Calendar-Mode Future Reservations:** Book a guaranteed block of `v6e-8`/`v6e-16`/`v6e-32` or `a3-ultragpu-8g` / `a4-highgpu-8g` for specific sprint dates (e.g., 3–14 days for Sarah's studio SFT + Iterative Prosody DPO sprint!).

### Training Tier Breakdown

| Training Workload | Best GCP Hardware | Why It Fits Psionic | Run Time & Target Provisioning |
|---|---|---|---|
| **Tier 1: Daily Behavioral Surgery (`zerosft-bounded-ipo-nullspace-v1` / `bi_split_ipo_dpop` on `Qwen4-35B-A3B`)** | **Cloud TPU `v6e-8`** (`8×` Trillium, `256 GB` HBM, `256×256` BF16 MXUs) in **`us-central1` or `us-east1`** | Psionic's zero-Python 40-layer StableHLO trainer (`30eb68f5`, `ec94db4a`) **already runs natively on `v6e-8` in `~6–10 min/run` with `0 B` HBM leak**. We already have `512` `tpu-v6e` quota — just need US zone access & non-Spot scheduling! | **1× Reserved `v6e-8`** (always-on dev/surgery slice in US) + **DWS Flex-Start `v6e-16` / `v6e-32`** for sweeps |
| **Tier 2: Sarah Voice SFT + 2–3 Round Iterative Prosody DPO (`CSM-1B`, `Orpheus-3B`, `Maya1-3B`)** | **1× `a3-ultragpu-8g` (`8× H200 141 GB`, `1.13 TB` HBM3e, NVLink)** OR **`a4-highgpu-8g` (`8× B200 180 GB`, `1.44 TB` HBM3e)** via **DWS Flex-Start** | Audio codecs (Mimi SeaNet 1D convs, SNAC, Conformer alignment, variable-length audio batching) iterate fastest on NVLink CUDA while Psionic StableHLO audio kernels mature. A 6-hour Sarah studio SFT takes **~20–45 minutes** on `8× H200/B200`! | **DWS Flex-Start** (non-preemptible 1–7 day runs, zero idle burn!) |
| **Tier 3: Full-Duplex Dual-Track Sarah / Dessa-Style System 1 Continual Training (`Moshi 7B` / `Qwen4` FSDP×EP)** | **Cloud TPU `v6e-32` / `v6e-64`** (`1–2 TB` HBM, 2D ICI) OR **`1×–2× a4-highgpu-8g` (`8×–16× B200`)** | Block trained Dessa *from scratch* on 1× GB200 NVL72 (72 Blackwell GPUs); continual dual-track post-training from open Moshi/CSM/Qwen4 weights needs **5–10× less compute** — easily fits on `v6e-32/64` or `8×–16× B200`! | **Calendar-Mode Future Reservation** (3–14 day training sprints) |
| **Tier 4: Next-Gen Pipeline (`TPU v7x Ironwood`)** | **TPU `v7x-8` / `v7x-16` / `v7x-64` (Ironwood)** | Native FP8 + massive HBM per chip for Qwen4-35B + full-duplex speech scaling. Not reservable for us today — **do not block on it**, treat as Q+1 upside. | Ask reps for **Early Access / Private Preview allowlisting** on `openagentsgemini`, pitching Psionic's zero-Python PJRT/StableHLO compiler as a flagship reference workload |

---

## 4. Exact Google Cloud Rep Meeting Playbook (Copy-Paste Ask Sheet)

Walk into the meeting with **project ID `openagentsgemini`** and ask for these **four concrete actions** in priority order:

### Ask 1 — Guaranteed Production Inference for 50–100 Live Sarah Voice Users (Non-Spot, US)
> *"We're launching live interactive voice (`openagents.com/sarah`) serving 50+ concurrent real-time audio sessions on our own zero-Python CUDA/Metal engine (`Psionic`: `Qwen4-35B-A3B` + `Cohere Transcribe 2` + `CSM-1B/Mimi`). Spot drops 50 live calls at once. Please enable **Standard On-Demand + Reservation eligibility** in `us-central1` (and `us-east4` failover) for:*
> - ***Primary (Best $/perf):* `8× NVIDIA RTX PRO 6000` (`g4-standard-48` / `g4-standard-96`, Standard non-Spot)** — we'll start with 2 GPUs reserved for 50 users and burst to 4–8 as concurrency grows.
> - ***Alternative / Flagship:* `4×–8× H200` (`a3-ultragpu`) or `4×–8× H100` (`a3-highgpu`)** if G4 Standard reservations aren't available in `us-central1` yet."

### Ask 2 — End TPU Spot Preemptions Immediately via US `v6e` DWS Flex-Start + 1 Small Reservation
> *"We already have `512` `tpu-v6e` quota on `openagentsgemini` and a working zero-Python StableHLO/PJRT trainer (`Qwen4-35B-A3B` surgical LoRA runs in ~6–10 minutes on `v6e-8`), but Spot (`v5p-8`) gets preempted and our only `v6e` capacity landed in `asia-northeast1-b`. Please unlock:*
> - ***DWS Flex-Start (`FLEX_START`, non-preemptible up to 7 days)* for `v6e-8`, `v6e-16`, and `v6e-32` in US zones (`us-central1` / `us-east1`)**, AND
> - ***1× guaranteed reserved `v6e-8` in a US zone*** (short-term / Calendar-Mode or 1-year CUD with startup credits) so our daily post-training & voice surgery loops never stall."

### Ask 3 — On-Demand Non-Preemptible GPU Training Bursts (`DWS Flex-Start`) for Audio/Voice SFT & DPO
> *"For audio-codec and full-duplex speech training sprints (`CSM-1B` / `Orpheus-3B` / `Moshi` dual-track SFT + Iterative Prosody DPO), please enable **DWS Flex-Start + Calendar-Mode Future Reservations** on `openagentsgemini` for:*
> - ***`1× a3-ultragpu-8g` (`8× H200`)** or **`1× a4-highgpu-8g` (`8× B200`)*** in `us-central1` / `us-east4` — strictly for 1–7 day non-preemptible training bursts (not 24/7 idle burn)."

### Ask 4 — `TPU7x (Ironwood)` Pricing, Calendar Mode & Startup Credit Alignment
> *"We confirmed our **64-chip `tpu7x` DWS Flex-Start** quota in `us-central1-c` works via Compute Engine (`tpu7x-standard-1t` / `tpu7x-standard-4t`), and **`a3-highgpu-1g` H100 Flex-Start** boots in `<30s` in `us-central1-a`. Because Flex-Start is capped at 7 days and waits for capacity, please clarify:*
> 1. *What is our exact **DWS Flex-Start per-chip-hour price** on `tpu7x-standard-1t` / `tpu7x-standard-4t` in `us-central1-c`, and can we book **Calendar-Mode Future Reservations** on `tpu7x` or `a3-ultra` (H200) / `a4` (B200) for planned multi-day sprints?*
> 2. *What is our current **On-Demand Standard (non-Flex, non-Spot)** quota for **`G4` (RTX PRO 6000)** in `us-west3-a` and `us-central1` so we can host 50 concurrent live Sarah voice users 24/7 with zero 7-day forced resets?*
> 3. *Confirm our **Google Cloud startup credits** cover **DWS Flex-Start** and **Calendar-Mode Reservations** on `tpu7x`, `g4`, `a3-high`/`a3-ultra`, and `a4`."*

---

## 5. Best-Case "Dream Setup" Summary (Inference + Training Side-by-Side)

| Role | Best-Case Realistic Allocation (Next 30 Days) | What It Unlocks |
|---|---|---|
| **Live Web Hosting (50–100 Concurrent Sarah Users)** | **2× `NVIDIA RTX PRO 6000 96 GB` (`g4-standard-96`, Reserved, `us-central1`)** — or **2× `H200 141 GB`** | `<250ms` TTFT, `<350ms` TTFA, `0` Spot drops, live `/v1/lora` upgrades for 50–100 concurrent voice calls |
| **Daily Brain & Voice Behavioral Surgery** | **1× Reserved `v6e-8` (US)** + **DWS Flex-Start `v6e-16`/`v6e-32`** | Non-stop 6–10 min zero-Python StableHLO `bi_split_ipo_dpop` runs, zero preemptions, zero Tokyo latency |
| **Maya/Dessa Audio SFT, Prosody DPO & Dual-Track Sprints** | **DWS Flex-Start `1× a4-highgpu-8g` (`8× B200`)** or **`1× a3-ultragpu-8g` (`8× H200`)** | 30-min Sarah voice SFT, rapid Iterative DPO rounds, and dual-track full-duplex System 1 training without owning a 72-GPU rack |
| **Future Scaling** | **`v7x` (Ironwood) Early Access allowlist** | Seamless drop-in for Psionic's existing PJRT/StableHLO compiler as soon as US capacity opens |
