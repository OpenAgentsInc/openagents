# Google Cloud Provisioning & Hosting Master Plan (Audio + Custom-Trained Psionic Models)

**Date:** 2026-12-10  
**Project:** `openagentsgemini` (Project Number: `157437760789`)  
**Budget Guard:** `< $1,500/mo` standing ceiling until funded/scaled (`openagents cloud budget`)  
**Consolidates:** [2026-11-11-capacity-update.md](./2026-11-11-capacity-update.md), [confidential-h100-tdx-psionic-runbook.md](./confidential-h100-tdx-psionic-runbook.md) *(live 7-day Confidential H100 TDX+CC runbook & scripts)*, [docs/research/2026-12-10-psionic-tpu-v7x-vs-v6e-surgical-lora.md](../research/2026-12-10-psionic-tpu-v7x-vs-v6e-surgical-lora.md), and [docs/research/sarah/06-gcp-hosting-and-training-plan.md](../research/sarah/06-gcp-hosting-and-training-plan.md).

---

## 1. Strategic Architecture: One Platform Hosting BOTH Audio & Our Own Custom-Trained Models

OpenAgents does **not** run generic off-the-shelf cloud wrappers or one GPU per fine-tuned model. Our zero-Python **Psionic** stack serves **both real-time voice audio AND our own custom-trained surgical models** on the same unified GPU pool:

1. **Multi-Cartridge Custom LLM Serving (`psionic-qwen4-serve` + `/v1/lora`):**
   - One resident `Qwen4-35B-A3B` base (`~23 GB` VRAM + `14 GB` host-mmapped PLE) serves **unlimited `86.25 MiB` orthogonal Behavioral Surgery cartridges** (`||(B1A1 + B2A2)U||_F < 1e-7`) hot-swapped per request/tenant in `< 1 ms`:
     - Uncensored / refusal-cleared `Qwen4-35B` (`100%` ReasonParity, `13.0%` SimpleQA hallucinations, `2.3×–4.2×` tighter KL drift than Spellbreaker).
     - `Sarah-Soul` conversational/tactical persona cartridges.
     - Coding, tool-use, and domain-specialist Marketplace cartridges.
2. **Multi-Engine Zero-Python Audio Serving (All Verified Live on Apple M5 Max at `0.0%` WER):**
   - **Ear (`psionic-transcribe-serve`, Cohere Transcribe 2 Nano Q8_0):** `485 MB` weights, `15.7×` real-time, `~195–230 ms`, word timestamps + WPM.
   - **Mouth 1 — Blended Tactical Voice (`Kokoro-82M fp32/q8` + True 256-Dim Vector Interpolation):** `310 MB` (`88 MB` q8), `< 1.5 GB` VRAM for 50+ concurrent callers, Apache-2.0 (`60% af_sarah + 40% af_kore`, `70% af_sarah + 30% af_nicole`, etc.).
   - **Mouth 2 — Expressive Banter (`Orpheus-3B Q8_0` + `SNAC 24 kHz`):** `3.8 GB` weights, Apache-2.0/MIT, `<chuckle>`/`<sigh>`/`<laugh>`, directly trainable with Psionic Bounded-IPO LoRA.
   - **Mouth 3 — Multi-Turn Acoustic Continuity (`psionic-csm-serve`, `#14638`, `a5090836a4`):** `2.22 GB` GPU resident, **`233–264 ms` TTFA**, **`0.50×` RTF**, **`25 ms` Smart Turn v3.2 EOU**, **`0.405 ms` `/v1/lora` load / `0.002 ms` scale**.

---

## 2. Hosting Options Matrix (Audio + Custom-Trained Models on GCP)

| Option | GCP Topology | What It Hosts | Capacity | Live Quota / Guardrails |
|---|---|---|---|---|
| **Option A (Recommended All-In-One)** | **`1× g4-standard-48` (`RTX PRO 6000 96 GB`) On-Demand** (`us-west3-a` / `us-central1`; 2nd node for HA) | **Entire stack co-resident (`~56 / 96 GB` VRAM):** `Qwen4-35B` + 10+ `86 MiB` custom LoRAs + `Cohere STT` + `Kokoro-82M 256d` + `Orpheus-3B` + `psionic-csm-serve` | **50–75 concurrent voice + custom-LLM users** (2nd G4 -> 150 + HA) | **Lesson (`2026-11-11`):** *"open in `us-west3-a`"* ≠ quota — our on-demand `G4` quota was `0` and must be explicitly raised by the account team before launch! |
| **Option B (Split-Tier Elastic)** | **Brain:** `1× G4 96 GB` or `H100 80 GB`<br>**Voice Edge:** `1–3× L4` (`g2-standard-8` / **Cloud Run GPU L4**) | Decouples `Qwen4-35B` + custom LoRA serving from multi-region real-time audio (`Cohere STT` + `Kokoro 256d` + `Orpheus-3B` + `CSM-1B`) | **100–250+ concurrent users** with independent scaling & zero-downtime deploys | **`16× L4` on-demand quota already live** in `us-central1`! |
| **Option C (Sub-`$1,500/mo` Lean Launch)** | **`1× g2-standard-8` (`L4 24 GB`, `us-central1-a` On-Demand)** + **Cloud Run CPU/L4** | Hosts **all 3 audio engines + Cohere STT** (`~10–15 GB / 24 GB`) for `~$550–$650/mo`, pairing with external/burst LLM brain until funded for G4/H100 | **50–100 concurrent Kokoro callers** (or 15–25 Orpheus/CSM) | Fits comfortably inside the `< $1,500/mo` project ceiling **today** with zero quota wait |
| **Option D (Flagship Low-Latency)** | **`2× H100 80 GB` (`a3-highgpu`)** or **`1–2× H200 141 GB` (`a3-ultragpu`)** (Reserved / CUD) | Highest HBM bandwidth (`3.35–4.8 TB/s`) for heavy multi-LoRA `Qwen4-35B` + streaming `Orpheus-3B`/`CSM-1B` | **100–150+ users**, `< 200 ms` p99 TTFT & TTFA | Never use Spot or 7-day-capped Flex-Start for live 24/7 serving |
| **Option E (Live Production Hybrid — Deployed `2026-12-11`)** | **TEE Enclave:** `oa-conf-h100-us-1` (`H100 80 GB` TDX+CC) / `G4 96 GB` SEV+CC<br>**Non-TEE + Dual-Mode TPU:** `oa-serve-us` (`v5litepod-8`, `$11.33/hr` OD) + `oa-serve-asia` (`v6e-8`, `$25.92/hr` OD) | **Confidential GPUs** serve `--zdr` TEE, `>32K–1M` context & real-time audio; **Cloud TPUs** (`psionic-qwen4-tpu-serve`, `s8` INT8-MoE + `TP=8`) serve standard LLM traffic (`1,920–3,239 tok/s`, **`$1.64–$2.22/1M`**) and run `< 35s` `TRAIN <-> SERVE` `BF16` LoRA post-training (`7.76 s/step` on `v6e-8`) | **`B=128` (`1,700–3,239 tok/s`)** on TPU + **`32` TEE `1M`-ctx slots** on Confidential GPU | Unified via `oa-fleet-router` (`IE-13`): never spin down `oa-serve-us` or `oa-serve-asia` On-Demand TPU pods (see [Dual-Mode TPU Fleet Spec](../research/2026-12-10-psionic-tpu-fleet-dual-mode-scheduling-spec.md) & [Inference Engineering Strategy](../psionic/2026-12-11-inference-engineering-psionic-strategy.md)) |

### 2.1 Why We Combine Confidential GPUs + On-Demand Cloud TPUs (`oa-fleet-router`)
- **Confidential GPUs (`H100 TDX+CC`, `RTX PRO 6000 SEV+CC`)** provide hardware memory encryption + attestation (`--zdr`), dynamic unpadded paging for `>32K–1M` single-stream context (`Q4_K_M`/`FP8`), and low-VRAM co-residency for zero-Python voice engines (`Cohere STT`, `Kokoro`, `Orpheus-3B`, `CSM-1B`).
- **Cloud TPUs (`v5litepod-8`, `v6e-8`)** have no hardware TEE, but pack `6.55–13.1 TB/s` of aggregate HBM bandwidth and `1.58–7.34 PFLOPS` `BF16` across native `ICI` without NVIDIA supply shortages — delivering **`$1.64–$2.22 / 1M` tokens On-Demand** on standard traffic/subagents/evals while `oa-serve-asia` (`256 GiB` HBM) trains unquantized `BF16` `Qwen4-35B` cartridges at **`7.76 s/step`** during off-peak hours and flips to `SERVE_SPILLOVER` in **`33.3s`** (whereas single `80 GB` inference GPUs hit the `~70 GB` `BF16` weight wall for training and instead contribute zero-flip forward RL rollouts when idle).

---

## 3. Training Provisioning Lessons Learned (Empirical 2026-12-10 Receipts)

1. **Trillium `v6e-8` Spot (`asia-northeast1-b`) Is Our Workhorse Today:**
   - **3/3 boots in `~90s`**, **0 preemptions across 6 full 120-step runs (`720` steps)**, `27.97s` cold XLA compile (`0.09s` warm reload), `11.09 / 31.25 GiB` HBM/chip, **`15.5 min` per 40-layer `Qwen4-35B` surgical cartridge** (`7.76 s/step`).
2. **H100 `a3-highgpu-1g` DWS Flex-Start (`us-central1-a`) Works Immediately (`< 30s` Boot):**
   - Proven non-preemptible up to 7 days — ideal **right now** for 5–15 minute `Orpheus-3B` / `CSM-1B` voice LoRA & Bounded-IPO surgery runs.
3. **Ironwood `tpu7x` (v7) — `64×` DWS Flex-Start Quota IS Live in `us-central1-c` (Async Batch Today; Why We Want More):**
   - **What works right now:** Our **`64`-chip `tpu7x` DWS Flex-Start quota in `us-central1-c`** is active with zero quota errors via Compute Engine (`gcloud beta compute instances create --machine-type=tpu7x-standard-1t|4t --provisioning-model=FLEX_START --image-project=ubuntu-os-accelerator-images --image-family=ubuntu-accel-2404-amd64-tpu-tpu7x`; legacy `gcloud compute tpus` is deprecated), and `psionic-qwen4-tpu-train` needs **`0` code changes** (`1t` = `2` PJRT cores / `192 GiB` HBM3E; `4t` = `8` PJRT cores / `768 GiB` HBM3E).
   - **How we use our existing `64×` Flex-Start quota:** Queue **asynchronous / overnight multi-hour batch jobs (`--max-run-duration=6h..72h`)** for workloads that require Ironwood's **`96 GiB/core` HBM3E (`3.07×` `v6e`) + native FP8**: (a) **long-context `seq_len = 1024–4096`** `<think>`, AgentDojo, and multi-turn Sarah voice surgery (which OOM on `v6e-8`'s `31.25 GiB/core`), (b) **single-chip (`1t`) 40-layer BF16 `Qwen4-35B-A3B`** post-training with zero ICI overhead, and (c) **batched `B = 4–8` parallel multi-cartridge sweeps** (`4t`–`16t`).
   - **Live congestion caveat (2026-12-10):** Short 15–30 min interactive Flex-Start probes in `us-central1-c` hit pool congestion (`4t` timed out after `30m` & `15m` with `ZONE_RESOURCE_POOL_EXHAUSTED_WITH_DETAILS`; `1t` queued `26m`; Spot returned `zonesAvailable: ''`; Standard quota is `0.0`). Keep interactive 15-min `seq_len=512` runs on `v6e-8` Spot (`~90s` boot).
   - **Why we want MORE / BETTER `tpu7x` capacity:** (1) a **small guaranteed `1t–4t` (`1–4` chip) Calendar-Mode or On-Demand slice** for interactive long-context surgery without queue waits, (2) **multi-zone `tpu7x` Flex-Start quota (`us-east5-a` + other US zones)** so overnight sweeps never stall on single-zone congestion, and (3) a **scale path to `128–256×` `tpu7x`** (Calendar-Mode when funded, preserving our `< $1,500/mo` guard today) for full-duplex audio foundation sprints (Dessa/Moshi-class), parallel RLVR / Terminal-Bench sweeps, and full-weight MoE mid-training.

---

## 4. Exact Quota & Reservation Ask List for Google Cloud Account Team (`157437760789`)

1. **On-Demand `G4` (`RTX PRO 6000 96 GB`) Quota Increase:** Lift project `157437760789` from `0` to **`4–8` on-demand GPUs** in `us-west3-a` and `us-central1` (plus 1-yr CUD / reservation pricing) for non-Spot 24/7 hosting of `Qwen4-35B` multi-LoRA + all 3 voice engines.
2. **Confirm `L4` Cloud Run GPU Eligibility:** Confirm our existing `16× L4` quota applies to **Cloud Run GPU** in `us-central1` / `us-east4` for elastic audio-edge autoscaling (`Kokoro-82M` + `Cohere STT` + `CSM-1B`/`Orpheus-3B`).
3. **Expand & De-Congest Ironwood `tpu7x` + Unlock US `v6e` Access:**
   - Add **multi-zone `tpu7x` DWS Flex-Start quota** (`us-east5-a` + additional US Ironwood zones alongside our existing `64` chips in `us-central1-c`) so queued batch sweeps never stall on single-zone congestion.
   - Enable a **small guaranteed `tpu7x-standard-1t` / `4t` (`1–4` chip) Calendar-Mode or On-Demand slice** in `us-central1-c` for interactive long-context (`seq_len = 1024–4096`) surgery, confirm `tpu7x` Flex-Start & Calendar-Mode per-chip-hour pricing, and outline the scale path to **`128–256` chips** for upcoming full-duplex audio & RLVR sprints.
   - Lift the US `v6e` permission block in `us-central1` / `us-east1` (we already hold `512` `tpu-v6e` quota, currently forced to `asia-northeast1-b`).
4. **Startup Credit Coverage:** Confirm startup credits cover **DWS Flex-Start**, **Calendar-Mode Reservations**, **G4 On-Demand**, and **Cloud Run GPU**.
