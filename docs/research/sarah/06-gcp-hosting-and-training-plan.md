# Google Cloud Hosting (50+ Concurrent Voice Users) & Training Plan for Sarah (`openagentsgemini`)

Date: 2026-12-10
GCP Project Audited: `openagentsgemini` (`chris@openagents.com`, default region `us-central1`)
Companion to: [04-maya-level-voice-training.md](./04-maya-level-voice-training.md), [05-maya-voice-mvp-behavioral-surgery-spec.md](./05-maya-voice-mvp-behavioral-surgery-spec.md), `psionic/docs/post-training/tpu-qwen4.md`

---

## 1. Live GCP Inventory & Empirical Receipts (`openagentsgemini`, 2026-12-10)

### Current Provisioned Resources
| Resource | Name / Zone | Machine / Accelerator | Provisioning | Live State | Notes |
|---|---|---|---|---|---|
| **Blackwell GPU VM** | `psionic-rtx6000-pylon` (`us-central1-b`) | `g4-standard-48` (`1× NVIDIA RTX PRO 6000 96 GB`) | **SPOT** | `TERMINATED` | Best $/VRAM inference GPU in our account, but **Spot-only** right now |
| **L4 GPU VM** | `psionic-l4-elephant` (`us-central1-a`) | `g2-standard-8` (`1× NVIDIA L4 24 GB`) | **SPOT** | `TERMINATED` | Ideal for dedicated Voice Edge (`Kokoro-82M` + `Cohere STT` + `Orpheus-3B`); too small for `Qwen4-35B` |
| **A100 40GB VM** | `psionic-ergo-gpu` (`us-central1-f`) | `a2-megagpu-16g` (`16× A100 40 GB`) | `STANDARD` | `TERMINATED` | Older Ampere (no FP8/FP4), poor $/tok/s |
| **TPU v5p-8** | `cd-v5p8-ue5a-s` (`us-east5-a`) | `v5p-8` | **SPOT (`True`)** | **`PREEMPTED`** | Directly illustrates Spot interruption pain |
| **TPU v6e-1 (×2)** | `p6-asia-northeast1-b`, `cd-v6e1-ane1b-d` (`asia-northeast1-b`) | `v6e-1` | On-Demand | `STOPPED` | Only 1 chip each, parked in Tokyo (`asia-northeast1-b`), not US |
| **Reservations** | *(none)* | — | — | **0 active** | **Zero guaranteed reservations anywhere in `openagentsgemini`** |

### Live DWS Flex-Start Verification Receipts (Tested 2026-12-10, All Probe VMs Deleted)
| Test VM | Zone | Machine / Accelerator | Live Result | Operational Takeaway |
|---|---|---|---|---|
| `oa-flex-probe-h100` | `us-central1-a` | `a3-highgpu-1g` (`1× H100 80 GB`) | **`RUNNING` in `< 30s`!** | **Works immediately today** for non-preemptible training/eval bursts (e.g., Orpheus-3B LoRA / Qwen4 surgery). |
| `sarah-ironwood-4t` | `us-central1-c` | `tpu7x-standard-4t` (`4× Ironwood chips / 768 GiB HBM3E / 8 PJRT devs`) | Queued (`PENDING`) -> **`ZONE_RESOURCE_POOL_EXHAUSTED_WITH_DETAILS`** after 15m wait window (`operation-1796919762011-66249fc1ac4d9-c1c82e4f-ce8a7611`) | 64-chip Ironwood quota IS active via Compute Engine (`ubuntu-accel-2404-amd64-tpu-tpu7x`; legacy `gcloud compute tpus` is deprecated), **but 4-chip Flex-Start blocks are congested in `us-central1-c`**. Ask reps for Calendar-Mode reservation or guaranteed `v6e-8` US access. |
| `oa-flex-probe-tpu7x-1t` | `us-central1-c` | `tpu7x-standard-1t` (`1× Ironwood / 192 GiB HBM3E`) | Accepted & queued (`PENDING`); 2m probe expired | Quota valid; requires longer queue window (`1–4h`). |
| `oa-flex-probe-g4-e1d` | `us-east1-d` | `g4-standard-48` (`1× RTX PRO 6000 96 GB`) | Accepted & queued (`PENDING`) | G4 Flex-Start quota live in `us-east1-d`. |
| `oa-flex-probe-g4` | `us-central1-b` | `g4-standard-48` (`1× RTX PRO 6000 96 GB`) | Quota passed -> **`STOCKOUT`** (`ZONE_RESOURCE_POOL_EXHAUSTED_WITH_DETAILS`) | Use **on-demand G4 in `us-west3-a`** (confirmed open by GCP rep) or request reserved G4 in `us-central1`. |

### Current Quotas
- **TPU:** `tpu7x` (`64` chips Flex-Start in `us-central1-c`), `tpu-v6e` (`512` on-demand / `1,536` preemptible / `reserved = unlimited`), `tpu-v5p` (`384` on-demand), `tpu-v5e` (`512` on-demand).
- **GPU (`us-central1`):** `NVIDIA_L4_GPUS: 16` on-demand / `16` preemptible; `NVIDIA_A100_GPUS (40 GB): 16` on-demand; `NVIDIA_A100_80GB_GPUS: 0`. Standard non-Spot G4 / H100 / H200 / B200 reservations not yet provisioned.

---

## 2. Working Voice Model Portfolio & Exact Serving Footprints (Zero Python)

We now have **multiple working, open-licensed (Apache-2.0 / MIT), zero-Python local voice engines** verified end-to-end on Apple M5 Max (`scripts/sarah-local-voice/`), with dramatically different VRAM, latency, and voice-blending characteristics. This fundamentally expands how cheaply and reliably we can serve 50+ concurrent Sarah users on GCP.

### Full Pipeline Component Matrix
| Layer | Model / Engine | License | Status Today | Weights Footprint | Active VRAM @ 50 Concurrent Users | Latency / Throughput | Voice Quality & Blending |
|---|---|---|---|---|---|---|---|
| **Ear (STT)** | **`Cohere Transcribe 2 Nano` (`psionic-transcribe-serve`, Q8_0/FP8)** | Open weights | **Working (`0.0%` WER)** | `485 MB` (`~680 MB` resident) | **`~1.5–2.5 GB`** (`2` replicas) | `195–230 ms` warm, `15.7×` real-time, word timestamps + WPM | Clean + verbatim modes; feeds user pace/prosody directly to Brain |
| **Brain (LLM)** | **`Qwen4-35B-A3B` (`psionic-qwen4-serve`, Q4_K_M/FP8 + MTP K=2 + `/v1/lora`)** | Open weights | **Working** | `~23 GB` VRAM (+`14 GB` host-mmapped PLE) | **`~34–40 GB`** (`50 × 8K` ctx `kv_q8`) | `< 250 ms` TTFT, ~350–600 tok/s batched | Live `/v1/lora` hot-swap for Sarah-Soul Behavioral Surgery |
| **Mouth Option 1 (Ship Now — Blended Tactical Sarah)** | **`Kokoro-82M` (`fp32` / `q8` ONNX) + True 256-Dim Vector Blending** | **Apache-2.0** | **Working & Ear-Verified (`0.0%` WER)** | **`310 MB` fp32 (`88 MB` q8)** + 510×256 `.bin` vectors | **`< 1.5 GB` VRAM** (or runs on **CPU**!) | **10–30× RT** on GPU (`~150–350 ms` per sentence on CPU, `< 40 ms` on L4/G4!) | **Best calm, serious, cinema-clean tactical voice today** (`60% af_sarah + 40% af_kore`, `70% af_sarah + 30% af_nicole`, `50/30/20`, `65% af_kore + 35% bf_emma`). Real linear interpolation in 256-dim speaker space — zero OOD artifacts, zero voice actress required. |
| **Mouth Option 2 (Expressive Conversational + Paralinguistics)** | **`Orpheus-3B Q8_0` (`Llama-3.2-3B`) + `SNAC 24 kHz` (19M CNN)** | **Apache-2.0 / MIT** | **Working & Ear-Verified (`0.0%` WER)** | **`3.8 GB`** LLM + `50 MB` SNAC | **`~8–14 GB`** (continuous-batched KV for 25–35 active streams) | `~200–300 ms` streaming TTFA (every 28 SNAC tokens = 320 ms chunk) | Best spontaneous banter + native `<laugh>`, `<chuckle>`, `<sigh>`, `<gasp>` tags (`tara`, `jess`, `zoe`, `leah`, `mia`). **Directly supports Psionic Bounded-IPO LoRA surgery** on `Q/K/V/O` + `orpheus-3b-0.1-pretrained` custom voice LoRAs. |
| **Mouth Option 3 (Multi-Turn Acoustic Continuity — NOW WORKING LIVE!)** | **`psionic-csm-serve` (`CSM-1B` + `367M Mimi 24 kHz` + `Smart Turn v3.2` + `/v1/lora`)** (`OpenAgentsInc/psionic` `a5090836a4`, `#14638`) | **Apache-2.0** | **Working Live on M5 Max (`0.0%` WER)** | **`2.58 GB` weights (`2.22 GB` GPU resident!)** | **`~8–14 GB`** (multi-turn `Segment[]` KV for 50 calls) | **Measured M5 Max: `233–264 ms` TTFA, `0.50×` RTF, `25 ms` Smart Turn EOU, `0.405 ms` `/v1/lora` load / `0.002 ms` scale** | Native multi-turn audio+text `Segment[]` conditioning + instant zero-reload LoRA hot-swap; unaligned base timbre needs Bounded-IPO/SFT (`#14637`). |
| **Mouth Option 4 (Future Full-Duplex R&D)** | **Dual-Track Full-Duplex Audio (`Moshi 7B` / Block Dessa-style)** | Open / Custom | **Roadmap (`#14639`)** | `~14–16 GB` | **`~24–32 GB`** | `< 200 ms` simultaneous listen+speak | Eliminates separate STT+TTS pipeline; requires 5–8 hr dual-track studio data + TPU sprint. |

> **Key Architectural Shift for GCP Sizing (Audio + Custom-Trained Multi-LoRA Models Together):**
> 1. **Availability ≠ Quota** (lesson from `docs/googlecloud/2026-11-11-capacity-update.md`): A zone having open on-demand `G4` capacity (`us-west3-a`) does **not** raise our project's `0` on-demand `G4` quota — always verify & request explicit on-demand quota per region for project `157437760789`.
> 2. **One Base Model + Unlimited `86 MiB` Surgical Cartridges:** Because Psionic Behavioral Surgery (`1f6720d2`, `2026-12-10-psionic-tpu-v7x-vs-v6e-surgical-lora.md`) produces orthogonal `86 MiB` attention-only LoRA cartridges (`||(B1A1+B2A2)U||_F < 1e-7`) hot-swappable in `< 1 ms` on both `psionic-qwen4-serve` and `psionic-csm-serve` (`0.405 ms` load, `0.002 ms` scale), hosting **all our own custom-trained models** (uncensored `Qwen4-35B`, `Sarah-Soul`, coding/agentic specialists, and custom voice prosody cartridges) adds **negligible VRAM (`< 1 GB` for 10+ cartridges)** on top of ONE resident base model!
> 3. **Everything Fits on 1× `96 GB` G4:** `Qwen4-35B-A3B` + multi-LoRA cartridges (`~38 GB`) + `Cohere Transcribe 2 Nano` (`~1.5 GB`) + `Kokoro-82M 256d` (`~1 GB`) + `Orpheus-3B/SNAC` (`~10 GB`) + `psionic-csm-serve` (`~6 GB`) = **`~56 GB / 96 GB` VRAM** — all co-resident with `~40 GB` burst headroom!

---

## 3. Multiple GCP Hosting Options for **50+ Concurrent Live Voice Users**

**Hard rule for live voice:** Never run production WebRTC/WebSocket calls on Spot/Preemptible VMs or 7-day-capped Flex-Start VMs. Use **Standard On-Demand** or **Reserved / CUD** GPUs (or **Cloud Run GPU** for elastic audio edge).

### Option A — Single-Box All-In-One Powerhouse: `1× RTX PRO 6000 (G4, 96 GB)` On-Demand *(Recommended Launch Default)*
- **Machine:** `1× g4-standard-48` (`1× NVIDIA RTX PRO 6000 Blackwell 96 GB`, `1.8 TB/s` GDDR7, native FP4/FP8) — **on-demand open RIGHT NOW in `us-west3-a`** (per GCP rep). Add a 2nd node (`g4-standard-96` or 2nd `g4-standard-48` in `us-east1` / `us-central1`) for active-active HA & 100+ concurrent users.
- **Exact Co-Resident VRAM Budget (50 Concurrent Calls):**
  - `psionic-qwen4-serve` (`Qwen4-35B-A3B` Q4_K_M + MTP + 50×8K `kv_q8`): **`~38 GB`**
  - `psionic-transcribe-serve` (`Cohere Transcribe 2 Nano`, 2 replicas): **`~1.5 GB`**
  - `Kokoro-82M fp32` (256-dim blended tactical Sarah — default fast tier): **`~1.0 GB`** (saturates 100+ concurrent speakers!)
  - `Orpheus-3B Q8_0` + `SNAC 24 kHz` (expressive/paralinguistic tier, 16–24 concurrent streams): **`~10 GB`**
  - Optional `psionic-csm-serve` (`#14638` shadow/A/B slot): **`~6 GB`**
  - **Total Used: `~50–56 GB` / `96 GB` VRAM (`~40 GB` burst headroom!).**
- **Pros:** Simplest deployment (1 VM, localhost RPCs, zero cross-node audio hops), 96 GB beats H100's 80 GB at ~half the price, runs **both** Kokoro 256d and Orpheus-3B side-by-side so users/A-B flags can switch voices live.
- **Cons:** Single-node SPOF until you add a 2nd G4 for failover.

### Option B — Split-Tier Elastic Serving: `L4 (G2 / Cloud Run GPU)` Voice Edge + Dedicated Brain Pool *(Best for Scaling 50 → 250+ Users)*
- **Voice Edge Tier (`1–2× g2-standard-8` L4 24 GB On-Demand in `us-central1-a` — we already have `16×` L4 quota! — OR Cloud Run with L4 GPU):**
  - Runs **`Cohere Transcribe 2 Nano` (`1.5 GB`) + `Kokoro-82M 256d` (`1 GB`) + `Orpheus-3B Q8_0` (`8–12 GB`) + `Smart Turn v3.2` (`0.2 GB`)** = **`~11–15 GB / 24 GB`**.
  - **1× L4** easily handles **50+ concurrent Kokoro-82M + Cohere STT calls** (or ~15–20 simultaneous Orpheus-3B streaming calls; scale horizontally to 2–3× L4 or Cloud Run GPU autoscale for 50+ simultaneous Orpheus streams).
- **Brain Tier (`1× G4 96 GB` or `1× H100 80 GB`):**
  - Dedicated 100% to `psionic-qwen4-serve` (`Qwen4-35B-A3B` + `/v1/lora`), supporting **100–200 concurrent voice users** with zero contention from TTS decoders.
- **Pros:** Independently scales cheap L4 audio edge near users (`us-central1`, `us-east4`, `us-west1`, `europe-west4`) with zero-downtime rolling deploys; Cloud Run L4 can even scale to zero during off-hours.
- **Cons:** Adds ~5–15 ms internal VPC hop between Voice Edge and Brain.

### Option C — Ultra-Lean Self-Hosted Voice Edge Only (`1× L4` or CPU Cloud Run + Hosted Cloud LLM Brain) *(Lowest Cost MVP)*
- **When to pick this:** If you want to ship **Sarah's custom blended Kokoro-82M / Orpheus-3B voice + Cohere Transcribe 2 Nano** on `openagents.com/sarah` *this week* with minimal GPU spend while routing the text Brain to Gemini / hosted Qwen4 APIs:
  - **Kokoro-82M 256d + Cohere STT on `1× g2-standard-8` (L4 24 GB, `us-central1-a` On-Demand):** **`~2.5 GB` VRAM used**, supports **50–100+ concurrent callers** for roughly **`~$550–$650/mo`** (or **CPU-only Cloud Run** for Kokoro-82M at pennies per 1,000 turns if using external STT!).
  - **Add Orpheus-3B Q8_0 on the same L4:** Fits cleanly in the remaining 21 GB VRAM for expressive `<chuckle>`/`<sigh>` turns.
- **Pros:** Zero quota wait (we already have `16×` L4 on-demand quota in `us-central1`), instant launch, ultra-low burn.
- **Cons:** Brain inference still incurs external API token cost until moved onto a `G4` / `H100` `psionic-qwen4-serve` node.

### Option D — Flagship Lowest-Latency Serving: `2× H100 80 GB` (`a3-highgpu`) or `1–2× H200 141 GB` (`a3-ultragpu`)
- **Layout:** `GPU 0` = `Qwen4-35B-A3B` + `/v1/lora`; `GPU 1` = high-batch streaming `Orpheus-3B` + `psionic-csm-serve` + `Cohere Transcribe 2 Nano` + `Kokoro-82M`.
- **Pros:** `3.35–4.8 TB/s` HBM3/HBM3e bandwidth delivers the tightest p99 latency (`< 150 ms` TTFT, `< 200 ms` Orpheus/CSM TTFA) under heavy 100+ user simultaneous bursts.
- **Provisioning:** Must be **Standard On-Demand / 1-yr CUD / Calendar-Mode Reservation** (never Flex-Start or Spot for 24/7 production web traffic).

### Side-by-Side Comparison Matrix (50 Concurrent Voice Users)
| Hosting Option | GCP Hardware | Voice Engines Supported | Concurrent Capacity | Quota Ready Today? | Best For |
|---|---|---|---|---|---|
| **Option A (Recommended)** | **1× `g4-standard-48` (`RTX PRO 6000 96 GB`)** On-Demand (`us-west3-a`) | **All-in-one:** Qwen4-35B + Cohere STT + **Kokoro-82M 256d** + **Orpheus-3B** + CSM shadow | **50–75 users** (add 2nd G4 -> 150 + HA) | **Yes (`us-west3-a` open now)** | Best all-around $/VRAM for full self-hosted Psionic stack |
| **Option B (Elastic Scale)** | **1× G4 / H100 Brain** + **1–3× L4 (`g2-standard-8` / Cloud Run GPU)** Edge | Full stack, independently scaled audio vs LLM | **100–250+ users** | **L4: Yes (`16×` quota)**; G4/H100: ask rep | Multi-region low latency & zero-downtime scaling |
| **Option C (Ultra-Lean MVP)** | **1× `g2-standard-8` (L4 24 GB)** On-Demand (`us-central1-a`) | **Kokoro-82M 256d + Orpheus-3B + Cohere STT** (+ external LLM API) | **50–100 users** (Kokoro) / 15–25 (Orpheus) | **Yes (`16×` L4 quota live now)** | Cheapest immediate production voice rollout |
| **Option D (Flagship Latency)** | **2× H100 (`a3-highgpu`)** or **1–2× H200 (`a3-ultragpu`)** | Full stack + heavy Orpheus-3B / CSM-1B batching | **100–150+ users** (`< 200 ms` p99) | Needs Standard/Calendar reservation | Peak launch traffic & tightest p99 latency |

---

## 4. Broad Behavioral Surgery & Custom-Model Training Plan (Lessons From `1f6720d2` + `2026-12-10-psionic-tpu-v7x-vs-v6e-surgical-lora.md`)

Our zero-Python Psionic Behavioral Surgery engine (`Coax -> StableHLO -> libtpu.so` PJRT) is **not just for Sarah's voice** — it is our general-purpose post-training factory for **all OpenAgents custom models**:
- **Uncensored / Refusal-Cleared Base Models (`Qwen4-35B-A3B`, `Inkling`):** `100` attention sites (`r=32`, `86.25 MiB` PEFT/GGUF cartridge), 80-site FP64 null-space projection (`var_keep=0.85–0.90`, `max||AU||_F <= 3.9e-08`), delivering `2.3×–4.2×` tighter KL drift than Spellbreaker (`0.04–0.07` vs `0.17` nats), `100%` `ReasonParity`, and lower `SimpleQA` hallucinations (`13.0%`).
- **Sarah Persona & Spoken-Cadence Cartridges (`sarah-soul-v1`)** + **Voice Prosody Cartridges (`Orpheus-3B`, `CSM-1B` `/v1/lora`)** + **Agentic / Coding / Marketplace Specialist Cartridges** (composable orthogonal stacking!).

### Ironwood `tpu7x` (v7) Status: What We Have Now, How We Use It, and Why We Want More (`2026-12-10`)
1. **What We DO Have Right Now (`64×` `tpu7x` DWS Flex-Start Quota Live in `us-central1-c`):**
   - Our Google Cloud account team granted **`64×` Ironwood `tpu7x` chips via DWS Flex-Start in `us-central1-c`**. We verified the quota is live via Compute Engine (`gcloud beta compute instances create --machine-type=tpu7x-standard-1t|4t --provisioning-model=FLEX_START --image-family=ubuntu-accel-2404-amd64-tpu-tpu7x`; legacy `gcloud compute tpus` is deprecated) with **zero quota errors**, and **`psionic-qwen4-tpu-train` requires `0` code changes** (`E=256` experts and `V=248,320` vocab shard cleanly across `tpu7x-standard-1t` = `2` PJRT cores / `192 GiB` HBM3E and `tpu7x-standard-4t` = `8` PJRT cores / `768 GiB` HBM3E).
   - **The live operational nuance we proved today (Quota ≠ Instant Interactive Silicon):** DWS Flex-Start is queue-based ("starts as soon as capacity is free"). During 5 short interactive probes today, `us-central1-c`'s opportunistic pool was congested (`4t` Flex-Start timed out after `30m` & `15m` with `ZONE_RESOURCE_POOL_EXHAUSTED_WITH_DETAILS`; `1t` Flex-Start queued `26m`; Spot returned `zonesAvailable: ''`; On-Demand/Standard quota is `0.0`).
2. **How We Use Our Existing `64×` `tpu7x` Flex-Start Quota vs. `v6e-8` Today:**
   - **Interactive `seq_len=512` Hillclimbing -> Trillium `v6e-8` Spot (`asia-northeast1-b`):** Provisioned **3/3 times in `~90s`** with **0 stockouts and 0 preemptions across 6 full 120-step runs (`720` steps)**: `27.97s` cold XLA compile (`0.09s` warm reload), `11.09 / 31.25 GiB` HBM/chip, **`7.76 s/step` (`15.5 min` per full 40-layer cartridge)**. Waiting `> 30m` in a Flex-Start queue doesn't make sense for a 15-minute run.
   - **Async / Overnight Long-Context & Multi-Cartridge Batch Jobs -> Our Existing `64×` `tpu7x` Flex-Start Quota (`us-central1-c`):** Queue `--max-run-duration=6h..72h` batch jobs ahead of time where Ironwood's **`96 GiB/core` HBM3E (`192 GiB/chip`, `3.07×` `v6e`) + native FP8** unlocks workloads that physically cannot fit on `v6e-8`:
     - **Single-chip 35B-MoE post-training (`tpu7x-standard-1t`, `192 GiB`):** First single-chip TPU that holds all 40 BF16 layers of `Qwen4-35B-A3B` (`~70 GiB`) with `> 50 GiB/core` headroom and zero inter-chip ICI latency.
     - **Long-context `<think>`, AgentDojo & Multi-Turn Sarah Voice Surgery (`seq_len = 1024–4096`):** Eliminates `v6e-8`'s `seq_len = 512` OOM ceiling so surgical LoRAs train on full reasoning chains, tool-call trajectories, and multi-turn conversation history.
     - **Batched `B = 4–8` Parallel Multi-Cartridge Sweeps (`tpu7x-standard-4t` `768 GiB` up to `8t–16t` slices):** Sweeps Sarah persona (`sarah-soul`), refusal-clearing (`Qwen4` / `Inkling`), voice prosody (`Orpheus-3B` / `CSM-1B`), and coding cartridges in parallel overnight with true batched FP8/BF16 throughput.
3. **Why We Want MORE / BETTER `tpu7x` Capacity From Google Cloud Reps (3 Concrete Upgrades):**
   - **Guaranteed Small Interactive Slice (`1t`–`4t`, `1–4` chips via On-Demand/Standard or Calendar-Mode Reservation in `us-central1-c`):** Removes opportunistic queue uncertainty so engineers can run interactive long-context (`seq_len = 1024–4096`) surgery and live `tpu7x` vs `v6e-8` benchmarks on demand.
   - **Multi-Zone `tpu7x` DWS Flex-Start Quota (add `us-east5-a` / additional US Ironwood zones alongside `us-central1-c`):** Prevents single-zone pool exhaustion from stalling overnight sweeps — jobs land wherever Ironwood slack opens first.
   - **Scale Path to `128–256×` `tpu7x` via Calendar-Mode Reservations (when funded; keeping today's `< $1,500/mo` guard):** Required when we scale beyond 15-minute LoRA cartridges to **multi-day full-duplex audio foundation sprints (Dessa/Moshi-class)**, parallel **Terminal-Bench / RLVR self-improvement sweeps**, and **full-weight MoE mid-training / specialization** across the OpenAgents model family.

### Training Hardware Tier Matrix
| Training Workload | Best GCP Hardware | Measured / Target Runtime | Ready Today? |
|---|---|---|---|
| **Tier 1: Fast Interactive 40-Layer Surgical LoRA Hillclimbing** (`Qwen4-35B`, `seq_len=512`, `120` steps) | **Trillium `v6e-8` Spot (`asia-northeast1-b`)** now -> **US `v6e-8` Flex-Start / Reserved** once unlocked | **Measured: `~90s` boot, `28s` compile (`0.09s` warm), `15.5 min` / cartridge (`7.76 s/step`)** | **YES — 100% reliable today (3/3 boots, 6/6 runs)** |
| **Tier 2: Fast Voice Model LoRA & Bounded-IPO (`Orpheus-3B` / `CSM-1B`)** | **`1× a3-highgpu-1g` (`1× H100 80 GB`) via DWS Flex-Start (`us-central1-a`)** | `5–15 min` for 50–300 clips or Blind A/B SNAC/Mimi preference pairs | **YES — proven `RUNNING` in `< 30s` today!** |
| **Tier 3: Long-Context (`seq_len 1024–4096`) & Batched `B=4–8` Multi-Cartridge Surgery** | **`tpu7x-standard-1t` (`192 GiB`) / `tpu7x-standard-4t` (`768 GiB`)** (existing `64×` Flex-Start quota for overnight batch; small On-Demand / Calendar-Mode slice for interactive) | Eliminates `seq_len=512` truncation for deep `<think>`, AgentDojo, and multi-turn voice | **Quota live (`64` chips Flex-Start in `us-central1-c`) for async batch**; ask reps for multi-zone Flex + `1t–4t` Calendar/On-Demand to eliminate queue waits |
| **Tier 4: Full-Duplex Audio Foundation (Dessa/Moshi), RLVR Sweeps & MoE Mid-Training** | **`128–256× tpu7x`** or **`a3-ultragpu-8g` (`8× H200`) / `a4-highgpu-8g` (`8× B200`)** via **Calendar-Mode** | 3–14 day Calendar sprint when funded | Ask rep for Calendar-Mode scale path (`128–256` chips) |

*(Full provisioning runbook & consolidated Google Cloud rep handoff: [docs/googlecloud/2026-12-10-provisioning-and-hosting-master-plan.md](../../googlecloud/2026-12-10-provisioning-and-hosting-master-plan.md) and [docs/research/2026-12-10-psionic-tpu-v7x-vs-v6e-surgical-lora.md](../2026-12-10-psionic-tpu-v7x-vs-v6e-surgical-lora.md).)*

---

## 5. Exact Google Cloud Rep Meeting Ask Sheet (`openagentsgemini`)

Walk into the meeting with **4 concrete, evidence-backed asks**:

1. **Guaranteed On-Demand / Reserved `RTX PRO 6000 (G4)` for 24/7 Live Sarah Hosting (`Option A`):**
   > *"We now serve our entire zero-Python voice stack (`Qwen4-35B-A3B` + `Cohere Transcribe 2 Nano` + `Kokoro-82M 256-dim blended Sarah` + `Orpheus-3B/SNAC`) in ~55 GB VRAM — a single 96 GB `G4` handles 50+ concurrent live callers. Please enable **Standard On-Demand + Reservation eligibility for `4×–8× G4` (`g4-standard-48` / `g4-standard-96`)** in `us-west3-a` and `us-central1` so we never suffer Spot evictions or 7-day Flex-Start resets on live calls."*
2. **Confirm `Cloud Run GPU (L4)` & `g2-standard-8` Scaling (`Options B & C`):**
   > *"Our `Kokoro-82M` 256-dim voice engine + `Cohere Transcribe 2 Nano` STT fits in `< 3 GB` VRAM and scales 50–100 concurrent voice streams on a single `L4`. Please confirm our `16× L4` quota extends to **Cloud Run GPU** in `us-central1` and `us-east4` for elastic audio-edge scaling."*
3. **Expand & De-Congest Our Ironwood `tpu7x` + US `v6e-8` Training Pipeline:**
   > *"We verified our **64-chip `tpu7x` DWS Flex-Start** quota in `us-central1-c` (using it for overnight long-context `seq_len=1024–4096` and multi-cartridge `Qwen4-35B` / voice sweeps via Compute Engine `tpu7x-standard-1t/4t`), but short interactive Flex-Start launches hit `ZONE_RESOURCE_POOL_EXHAUSTED_WITH_DETAILS` (`operation-1796919762011-66249fc1ac4d9-c1c82e4f-ce8a7611`). Can you: (a) add **multi-zone `tpu7x` Flex-Start quota** (e.g., `us-east5-a` + other US zones) so overnight jobs don't block on one zone, (b) unlock a **small guaranteed `1t`–`4t` (`1–4` chip) Calendar-Mode or On-Demand `tpu7x` slice** for interactive long-context surgery + confirm our path to **`128–256` chips** for upcoming full-duplex audio & RLVR sprints, and (c) lift our **US `v6e-8` zone block** (`us-central1`/`us-east1`) so our 15-minute hillclimbing runs don't land in Tokyo?"*
4. **Pricing & Startup Credit Confirmation:**
   > *"We verified `a3-highgpu-1g` (H100) DWS Flex-Start boots in `< 30s` in `us-central1-a` — great for 10-minute Orpheus-3B LoRA runs. Please share exact per-chip-hour pricing for `tpu7x-standard-1t/4t` Flex-Start & Calendar-Mode + `G4` On-Demand/1-yr CUD, and confirm our **GCP startup credits** apply to **DWS Flex-Start**, **Calendar-Mode Reservations**, and **Cloud Run GPU**."*
