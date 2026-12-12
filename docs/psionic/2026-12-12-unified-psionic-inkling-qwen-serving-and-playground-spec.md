# Unified Zero-Python Psionic Serving (`Qwen4` + `Inkling 2 Mini / Base`) & Hosted Playground Specification

**Date:** 2026-12-12  
**Status:** Canonical Execution Specification (Zero-Python Psionic Only — **Zero SGLang / Zero vLLM / Zero Python**)  
**Target Surface:** Hosted OpenAgents Playground (`/playground` + `/api/v1/{chat/completions,completions,checkpoints}`) with full `Base model | Checkpoint` hot-loaded Multi-LoRA, `Reasoning effort (0.0–0.99)`, `Max tokens`, `Web search`, `System prompt`, `Text · Image` multimodal inputs, `</> View code`, strict ZDR (`Chats are never stored`), and USD credit tiering (`64k · free` / `512k` / `1m`)  
**Baselines Verified Live:**
- `OpenAgentsInc/psionic` `main` @ `96585bea` (last 48h commits: `#1222`–`#1238`, `ee597617`, `1762e106`, `be1b7d06`, `9b32a83b`, `0f8a84b4`, `96585bea`)
- `OpenAgentsInc/openagents` `origin/main` @ `ed15f580` (`OO-01` `826e61947c`, `OO-02` `7e8c72035a`, `OO-03` `b8b6b30137`, `IE-02`, `IE-06`, `IE-09`, `IE-14`)  
**Companion Specifications:**
- [`Inkling-2-Mini-Base` Technical Study & Roadmap](./2026-12-12-inkling-2-mini-base-study-and-roadmap.md)
- [The "One Organism" Master Roadmap (`OO-01`–`OO-22`)](./2026-12-11-one-organism-unified-roadmap.md)
- [Psionic & OpenAgents Inference Engineering Strategy (Round 2)](./2026-12-11-inference-engineering-psionic-strategy.md)
- [Confidential H100 (`TDX + CC`) Concurrency Benchmark](./2026-12-10-confidential-h100-concurrency-benchmark.md)
- [Confidential H100 TDX Psionic Runbook](../googlecloud/confidential-h100-tdx-psionic-runbook.md)

---

## 1. Executive Mandate: One Zero-Python Psionic Stack for Both `Qwen4` and `Inkling`

In the last 48 hours (`2026-12-10`–`2026-12-12`), OpenAgents shipped a production-grade, **100% zero-Python C11 + Coax + PTX/StableHLO** inference stack for `Qwen4-35B-A3B` across Confidential Blackwell `RTX PRO 6000` (`sm_120`, `182–206 tok/s` `C=1`, `262 tok/s` `C=8` at `\$2.55/hr`), Confidential `H100` (`sm_90`, `221 tok/s` `C=64` with `--zdr`), Cloud TPU `v6e-8` (`B=128`, `INT8-MoE`, `<30ms` disconnect abort), and Apple Silicon Metal 4 — wired end-to-end through our 4-plane `oa-fleet-router` v2 (`OO-01`), `OACI PQ2/PQ3` (`OO-02`), and `scripts/gcp-confidential-gpu/`.

**Architectural Rule:** We will **NOT** stand up Python SGLang or vLLM to host `Inkling-2-Mini` or `Inkling-2-Mini-Base`. `psionic-inkling-serve` *already* shares `batch-scheduler.h`, `psionic-serve-security.h`, and `psionic-tensor-manifest.h` with `psionic-qwen4-serve`, *already* has `ink_step_slots`, `reasoning_effort`, `--zdr`, `/metrics`, and verified `< 1e-5` Coax CUDA `ink_dv_nvfp4` / `ink_dv_mxfp8` kernels (`inkling-cuda.c:6090–6235`).

Instead of maintaining two divergent model servers, this specification **extracts the shared serving, prefix-pool, dynamic Multi-LoRA (`SGMV`), Blackwell `sm_120` NVFP4/MXFP8, vision I/O, GCP bootstrap, and 4-plane fleet-router infrastructure once** so **`Qwen4-35B-A3B`, `Inkling-2-Mini`, and `Inkling-2-Mini-Base` run on one unified Psionic substrate** — powering a Tinker-grade hosted `/playground` immediately with hardware-attested Confidential Computing (`TDX/SEV+CC`) and `$0` third-party engine dependencies.

```mermaid
flowchart TB
    subgraph UI["OpenAgents Web / Playground (apps/web/src/client/ — Darklit v2)"]
        PG["/playground (Ephemeral ZDR · 'Chats are never stored')<br/>Base model | Checkpoint · Reasoning effort 0.0..0.99<br/>Max tokens · Web search · System prompt · Text+Image · View code"]
        CK["Checkpoints & API Keys Console<br/>(Org LoRAs from TPU Surgery / Tinker Bridge + PlatformV1 keys)"]
    end

    subgraph GW["Unified Gateway & Control Plane (apps/web/src/server/ + runtime/gateway/)"]
        IR["inferenceRoutes.ts<br/>POST /api/v1/chat/completions<br/>POST /api/v1/completions<br/>GET /api/v1/checkpoints"]
        FR["4-Plane oa-fleet-router v2 (OO-01)<br/>modelFamily + loraId sticky routing<br/>Planes 0..3 (Owned / TEE GPU / TPU / Pylon)"]
        CR["CreditLedgerService + Exa Search Loop<br/>(64k free tier · 512k/1m paid USD · web_search=true)"]
    end

    subgraph Shared["Unified Zero-Python Psionic Core (Shared 1:1 by Qwen4 & Inkling)"]
        HTTP["psionic-http-serve.{h,c}<br/>/v1/chat/completions · /v1/completions<br/>/v1/responses · /v1/lora · /v1/oaci/* · /metrics"]
        BS["batch-scheduler.{h,c} (#authority serve-batch.coax)<br/>max_slots=32 · adaptive ITL prefill · <5ms steer abort"]
        PP["psionic-prefix-pool.{h,c} (#1227)<br/>G1 VRAM + G2 Pinned RAM · salted ZDR zeroing"]
        ML["psionic-sgmv-lora.{h,c,coax} (OO-04)<br/>PsLoraAdapterPool (GCS LRU + #1216 sig)<br/>CUDA-Graph-safe d_slot_lora_desc[32] SGMV"]
        CC["psionic-cuda-common.{h,cuh} (#1230 / OO-09)<br/>8-stream DAG · multi-slot CUDA Graphs<br/>sm_120 80 MiB L2 pinning · native NVFP4/MXFP8"]
        VI["psionic-image-io.{h,c}<br/>Base64/URL decode + resize + embd_override"]
    end

    subgraph Engines["Thin Model-Specific Backends"]
        Q4["psionic-qwen4-serve<br/>(GDN+QSA+PLE · 40L · MTP)"]
        INK["psionic-inkling-serve<br/>(Looped 3x MoE · 24->48L · DSpark + 23L ViT)<br/>Serves BOTH Inkling-2-Mini & Inkling-2-Mini-Base"]
        TPU["psionic-*-tpu-serve<br/>(tpu-host + tpu-gcs-peer + tpu-mode-supervisor<br/>slot_lora_id[B] on v6e-8 / tpu7x)"]
    end

    PG --> IR
    CK --> IR
    IR --> CR --> FR
    FR --> HTTP
    HTTP --> BS
    BS --> PP & ML & CC & VI
    PP & ML & CC & VI --> Q4 & INK
    FR --> TPU
```

---

## 2. Exact Audit: Last 48 Hours of Qwen4 Infrastructure vs. Inkling Today

Every capability shipped on `OpenAgentsInc/psionic` between `2026-12-10` and `2026-12-12` was audited directly against `inkling-serve.c`, `inkling-cuda.c`, `inkling-metal.c`, `inkling-gguf.c`, and `openagents` gateway files:

| Infrastructure Layer | Shipped for `Qwen4` (Last 48h Exact Receipts) | Current `Inkling` State (`main @ 96585bea`) | Exact Delta to Unify & Share |
| --- | --- | --- | --- |
| **1. HTTP Routes & `/v1/lora` Hot-Swap** | `qwen4-serve.c`: `/health`, `/metrics`, `/v1/models`, `/v1/lora` (`5abe8cbd`), `/v1/qualify`, `/v1/chat/completions`, `/v1/responses`, `/v1/oaci/*`, `/v1/prefix-prewarm`, `/v1/workspace-context`. | `inkling-serve.c` already `#include`s `batch-scheduler.h`, `psionic-serve-security.h`, `psionic-tensor-manifest.h`; has `/health`, `/metrics`, `/v1/models`, `/v1/chat/completions`, `/v1/responses`, `reasoning_effort`, `--zdr`. **Missing:** `/v1/completions`, `/v1/lora`, `/v1/oaci/*`, `/v1/prefix-prewarm`. | Extract **`psionic-http-serve.{h,c}`** driven by a thin `PsModelServeOps` vtable. Add **`POST /v1/completions`** (raw token/text prompt + `echo` + `logprobs` + `stop` + `eos_token_id=199999`) once — automatically enabled for **both** Inkling Base and Qwen4! |
| **2. Continuous Batching & Adaptive ITL (`#1229`)** | `batch-scheduler.{h,c}` (`be1b7d06`): `PS_BATCH_MAX_SLOTS = 32`, `PS_BATCH_MAX_POOL = 64`, `bcfg.adaptive_prefill = true` (`1024/512/256/128` chunking), `<5ms` steer abort, `POLLHUP` disconnect abort, Prometheus `/metrics`. | `inkling-serve.c` already links `batch-scheduler.c`, but defaults `max_slots = 4` (`inkling-serve.c:5613`), leaves `adaptive_prefill = false`, and `inkling-cuda.c:5204` clamps `ink_step_slots` to **`n_slots <= 8`**. | Lift `ink_step_slots` cap `8 → 32` (`PS_BATCH_MAX_SLOTS`), enable `bcfg.adaptive_prefill = true`, and wire `ps_zero_slot_kv_and_act` (`#1213`) on every slot retirement under `--zdr`. |
| **3. CUDA Multi-Slot Graphs & Blackwell `sm_120` (`#1224`, `#1230`)** | `qwen4-cuda.c` (`ee597617`, `96585bea`): 8-stream DAG fork-join + multi-slot CUDA Graph capture (`C=1..32`), `sm_90` `OA_LB`, `sm_120` RTX PRO 6000 (`0 B` PTXAS spills, 64-bit block offsets, `80 MiB` `CU_LIMIT_PERSISTING_L2_CACHE_SIZE` pinning, `cu_dp4a` MoE, coop `T=1` mega-kernels `775→124` launches, `182–206 tok/s` `C=1`, `262 tok/s` `C=8`). | `inkling-cuda.c` already has zero-spill Tensor Core prefill (`634 tok/s` on RTX 4080), segmented `C=1` CUDA Graphs, **`PTX_ARCHES="75 80 89 90 100 120"`** in `inkling-cuda-build.sh`, and **already-verified `<1e-5` `ink_dv_nvfp4` & `ink_dv_mxfp8` Coax CUDA kernels** (`inkling-cuda.c:6090–6235`)! **Missing:** multi-slot `B=1..32` CUDA Graph table, `sm_120` unroll guard & L2 pinning, and wiring `ink_dv_nvfp4`/`ink_dv_mxfp8` to direct Safetensors execution. | Extract **`psionic-cuda-common.{h,cuh}`**: shared `pc_l2_pin_window()` (`80 MiB` on `sm_120`), shared `PsMultiSlotGraphCache` (`B=1,2,4,8,16,32`), shared `__CUDA_ARCH__ == 1200` PTXAS guard, and shared `OO-09` Blackwell `NVFP4`/`MXFP8` GEMV/MMA kernels (`psionic-cuda-nvfp4-sm120.cuh`) consumed by **both** `inkling-cuda.c` and `qwen4-cuda.c`. |
| **4. G1 VRAM + G2 Pinned-RAM Prefix Cache Pool (`#1227`)** | `qwen4-cuda.c` (`1762e106`): `--prefix-vram-gb 24..40`, `--prefix-ram-gb 128`, `--prefix-slots 64`, `--prefix-max-tokens 262144`, salted ZDR zeroing, `99.15%` warm hit (`0.24 ms` TTFT). | `inkling-serve.c` has basic single-session `ink_prefix_save`/`restore` + L3 disk cache (`l3-cache.h`), missing the unified G1/G2 VRAM+RAM multi-slot pool. | Extract **`psionic-prefix-pool.{h,c}`**: opaque byte-blob G1 (GPU device buffers) + G2 (pinned host buffers) LRU pool with tenant salt + TTL sweep + ZDR zeroing. Qwen4 stores `{GDN, conv, PLE, QSA KV}`; Inkling stores `{10 global KV slots, 38 SWA-1024 KV slots, 4-tap sconv}` (~4× smaller per token than dense models!). |
| **5. Dynamic Multi-LoRA (`Checkpoint` Tab — `#1222` + `OO-04`)** | `qwen4-cuda.c` (`b01c6499`) matches `Q4CudaLoraBind` by struct offset across cloned batch slots; `qwen4-serve.c` exposes `POST /v1/lora`; `OO-04` specifies CUDA-Graph-safe indirect-pointer **`SGMV`** (`d_slot_lora_desc[32]`). | `inkling-gguf.c:1851–1862` binds only 3 static startup `--lora` tensors (`token_embd`, `attn_output`, `ffn_down_exps`); no `/v1/lora` or per-slot adapter switching. | Build **ONE shared `psionic-sgmv-lora.{h,c,coax}`**: (a) `PsLoraAdapterPool` (LRU cache in VRAM/RAM, PEFT Safetensors + GGUF LoRA parser, `#1216` PQ-manifest verification, GCS background pull), and (b) CUDA-Graph-safe `SGMV` kernel driven by `d_slot_lora_desc[PS_BATCH_MAX_SLOTS]` so **1 GPU serves `Base + 16+ user Checkpoints` simultaneously** in one batch for **both** Qwen4 and Inkling! |
| **6. Multimodal Vision (`Text · Image`)** | `qwen4-vision.{h,c}` (`161 KB` pure C11): base64/image decode, resize, patchification, ViT forward, and `opt_embd_override` injection into `qwen4_prefill`. | `inkling-serve.c` is text-only despite `Inkling-2-Mini` & `-Base` shipping the exact 23-layer `inkling2_vision` ViT (`d=1024`, patch `20`, `2×2` merge, `4096→2304`). | Extract **`psionic-image-io.{h,c}`** from `qwen4-vision.c` (JPEG/PNG/WebP decode, base64 data-URI parsing, `40px..4096px` smart resize), add `opt_embd_override` to `ink_prefill`, and implement `inkling-vision.{h,c}` (~600 LOC) executing the 23-layer ViT on shared CUDA/Metal GEMM kernels. |
| **7. Cloud TPU Serving (`#1238`)** | `qwen4-tpu-serve.cc` (`27a9f572`, `9b32a83b`, `0f8a84b4`): `INT8-MoE + TP=8 B=128`, `#authority` think-budget, ITL-fair prefill pacing, `<30ms` disconnect abort, `PeftLoraBundle`, `tpu-host.{h,c}`, `tpu-gcs-peer.{h,c}`, `tpu-mode-supervisor.cc`. | No `inkling2-loop-serve-graph.coax` yet. | Reuse `tpu-host.{h,c}`, `tpu-gcs-peer.{h,c}`, `tpu-mode-supervisor.cc`, `PeftLoraBundle`, and `qwen4-serve-policy.coax` verbatim; add `tpu-inkling-loader.c` (`ch266` NVFP4/MXFP8 → BF16/INT8) + `inkling2-loop-serve-graph.coax` (`EP=8`, `B=1..128`, `slot_lora_id[B]` from `OO-05`). |
| **8. GCP Confidential Fleet Automation** | `scripts/gcp-confidential-gpu/{provision,bootstrap,canary-deploy,sync-gcs-mirrors,verify}.sh` + Grafana/Prometheus dashboards (`h100-tdx` `sm_90` & `g4-sev` `sm_120`). | Hardcoded to `psionic-qwen4-serve` (`q4km` / `iq2xs`) on port `8093`. | Parameterize **`bootstrap.sh` & `provision.sh`** with `--engine qwen4|inkling|dual` and `--model-variant inkling-mini|inkling-base|inkling-dual` (ports `8093` Qwen4, `8094` Inkling Mini, `8095` Inkling Base) with identical regional GCS mirror sync (`<45s` cold start) and Prometheus scrape targets. |
| **9. 4-Plane `oa-fleet-router` v2 (`OO-01`)** | `apps/web/src/server/lib/{oaFleetRouter,inferenceUpstreamDispatch}.ts` + `routes/inferenceRoutes.ts`: 4 native planes, signed prefix affinity, `X-OA-Timing`, ZDR tenant salt, `CreditLedgerService`, health polling. | Model selector only recognizes `qwen4` / `psionic-qwen4` slugs and only exposes `POST /api/v1/chat/completions`. | Add **`modelFamily: "qwen4" | "inkling2_mini" | "inkling2_mini_base"`** and **`loraId?: string`** to `FleetBackendConfig` + `oaFleetRouter.selectRoutePlan()` (warm-LoRA sticky affinity using `backend.warmLoras` which is *already* in `FleetOwnedNodeCandidate`!), register Inkling model slugs + `ckpt:<id>`, add `POST /api/v1/completions`, and wire Exa `web_search` gateway tool loop. |

---

## 3. Shared Psionic Core Design (`OpenAgentsInc/psionic`)

To prevent any further feature drift between `qwen4-serve` and `inkling-serve`, we introduce **six model-agnostic C11/Coax libraries** in `psionic/platform/` and `psionic/lib/`. Both `psionic-qwen4-serve` and `psionic-inkling-serve` compile against the exact same headers and binaries.

### 3.1 `psionic-http-serve.{h,c}` — Unified OpenAI / Open Responses / Base Completions / Multi-LoRA Server Shell

Both `qwen4-serve.c` (360 KB) and `inkling-serve.c` (200+ KB) duplicate socket loops, HTTP/1.1 keep-alive, SSE chunk framing, JSON body parsing, `/metrics` Prometheus formatting, `OACI` envelope unwrapping, and `batch-scheduler.c` worker pumping. We unify the protocol layer behind a small `PsModelServeOps` interface:

```c
typedef struct PsModelServeOps {
    const char *engine_name;          /* "psionic-cuda" | "psionic-metal" | "psionic-tpu" */
    const char *model_family;         /* "qwen4" | "inkling2_mini" | "inkling2_mini_base" */
    int         supports_chat;        /* 1 for instruct/post-trained; 0 for raw base unless LoRA adds template */
    int         supports_completions; /* 1 for ALL models (raw text/token prompt + echo + logprobs) */
    int         supports_vision;      /* 1 when ViT/mmproj loaded */
    int         max_ctx;
    int32_t     default_eos_id;       /* 200006 for Inkling-2-Mini; 199999 for Inkling-2-Mini-Base */

    /* Tokenizer & template hooks */
    int (*encode_chat)(void *ctx, const PsChatReq *req, int32_t *out_ids, int cap, PsVisionSpans *vis);
    int (*encode_raw)(void *ctx, const char *prompt, size_t len, int add_bos, int32_t *out_ids, int cap);
    int (*decode_token)(void *ctx, int32_t tok, char *buf, size_t cap);

    /* Multi-slot execution + per-slot LoRA + ZDR zeroing */
    int  (*open_slot)(void *ctx, int slot_max_ctx, void **out_slot, char *err, size_t err_cap);
    int  (*prefill_chunk)(void *slot, const int32_t *toks, int n, const PsVisionSpans *vis,
                          int lora_slot_idx, int want_logprobs, float *out_logprobs);
    int  (*step_slots)(void **slots, const int32_t *toks, const int *lora_slot_idx, int n_slots);
    int  (*sample_slot)(void *slot, const PsSampleParams *sp, uint64_t *rng,
                        int32_t *out_tok, PsTopLogprobs *out_lp);
    void (*zero_slot_zdr)(void *slot); /* Mandatory GPU KV + conv/act memset epilogue (#1213) */

    /* Unified G1/G2 prefix pool + dynamic Multi-LoRA pool */
    PsPrefixPool      *prefix_pool;
    PsLoraAdapterPool *lora_pool;
} PsModelServeOps;
```

**Routes served identically by BOTH `psionic-qwen4-serve` and `psionic-inkling-serve`:**
- `GET /health` — reports `model_family`, `supports_completions`, `supports_vision`, `max_slots`, `active_slots`, `warm_loras: [...]`, `g1_prefix_mb`, `g2_prefix_mb`, `zdr`, `manifest_root`.
- `GET /metrics` — unified Prometheus metrics (`psionic_ttft_ms`, `psionic_itl_ms`, `psionic_active_slots`, `psionic_prefix_hit_ratio`, `psionic_lora_cache_hits`, `psionic_zdr_zeroings_total`).
- `GET /v1/models` — lists base model ID + all currently resident/warm checkpoint LoRA IDs (`ckpt:<id>`).
- `POST /v1/chat/completions` — streaming SSE + JSON with `reasoning_effort` (`0.0..0.99` / `"none".."max"`), `max_tokens`, `model: "<base>" | "ckpt:<id>"`, `lora_id`, multimodal `image_url` content parts, `cache_prompt` / `X-OA-Cache-Salt`, and `usage.{prompt,completion}_tokens_details`.
- **`POST /v1/completions`** *(New — shared by both Base and Instruct!)* — OpenAI-compatible raw text or token-array (`prompt: string | int[]`) completion endpoint supporting `stream`, `max_tokens`, `temperature`, `top_p`, `top_k`, `stop` (string/token list), `echo: true`, and `logprobs: 0..20` (for both the Playground token-probability inspector and `#authority q_agentic_bpb.coax` `AgenticPPL` scoring!).
- `POST /v1/responses` — Open Responses SSE & JSON.
- `POST /v1/lora` (`load` / `unload` / `list` / `prefetch`) — non-blocking background load into `PsLoraAdapterPool` (zero pause of active batch slots!).
- `GET /v1/oaci/keys` & `POST /v1/oaci/chat/completions` — Confidential `OACI PQ2/PQ3` blind envelopes.
- `POST /v1/prefix-prewarm` — pre-populates G1/G2 system-prompt snapshots.

### 3.2 `psionic-sgmv-lora.{h,c,coax}` — Shared CUDA-Graph-Safe Multi-LoRA (`Checkpoint` Tab Engine)

A Tinker-style playground **lives or dies on multi-tenant checkpoint serving**: 20 users hitting the same GPU simultaneously, where User A runs stock `Inkling-2-Mini`, User B runs `ckpt:sarah-v3`, User C runs `ckpt:agent-q-coax`, and User D runs `ckpt:company-acme-operator` — all inside the **exact same continuous batch** with **zero server restart and zero CUDA Graph invalidation**.

We build **one** shared `SGMV` Multi-LoRA subsystem (`OO-04` generalized across `qwen4` and `inkling2_loop`):

1. **`PsLoraAdapterPool` (Host + VRAM LRU Cache):**
   - Accepts both **PEFT Safetensors** (`adapter_model.safetensors` + `adapter_config.json`, identical to `PeftLoraBundle` already shipped in `qwen4-tpu-serve.cc:145–245`, compatible with Tinker-exported AND TPU-trained LoRAs!) and **Psionic GGUF LoRA** (`--lora`).
   - Fail-closed verification via `psionic-tensor-manifest.h` (`#1216`) + optional CMEK decryption before GPU upload.
   - Fixed VRAM pool (`--lora-vram-gb 4`, holds **`~40–90` concurrent `30–100 MiB` rank-32 adapters** on a 96 GB RTX PRO 6000!) backed by a local NVMe + GCS LRU puller (`<250 ms` cold adapter fetch from regional GCS mirror).
   - **Full Target-Site Coverage for Inkling (`inkling2_loop`):** Expands beyond `inkling-gguf.c`'s 3 legacy sites to bind:
     - Attention: `q_proj`, `k_proj`, `v_proj`, `r_proj`, `o_proj`, `gate_attn` (per-layer `0..23`)
     - MoE experts: `w13_weight` (`gate_up`), `w2_weight` (`down`) (batched 3D `[128, r, d]` / `[128, d, r]` for looped & non-looped layers)
     - Recurrence / residual control: optional `attn_res` / `middle_cycle_cross_pass` low-rank deltas
     - Embeddings / head: `embed`, `unembed` (for custom vocabulary / special-token tuning on `Inkling-2-Mini-Base`).
2. **CUDA-Graph-Safe Indirect `SGMV` Dispatch (`d_slot_lora_desc[PS_BATCH_MAX_SLOTS]`):**
   - Instead of baking `n_lora_binds > 0` branches into CUDA Graph capture (which today invalidates graphs whenever a LoRA is loaded), every batch step updates one tiny `32`-entry device descriptor array (`d_slot_lora_desc[slot] = { a_ptr, b_ptr, rank, scale }`, `~1 KiB` async H2D memcpy before `cuGraphLaunch`).
   - Inside the captured graph, `ps_sgmv_lora_add` executes an **immediate single-branch zero-op exit when `scale == 0.0f`** (`< 1.5 µs` overhead for base-model slots) and fuses `y += scale * (x @ A) @ B` for active checkpoint slots — keeping **100% of multi-slot CUDA Graphs active even under mixed `Base + N Checkpoints` batches!**

### 3.3 `psionic-cuda-common.{h,cuh}` & Direct Native `NVFP4`/`MXFP8` on Blackwell `sm_120`

`Inkling-2-Mini` and `Inkling-2-Mini-Base` ship **natively in ModelOpt `NVFP4` (L0–19 MoE, `[1,16]` E4M3 scales) + `MXFP8` (L20–23 MoE, `[32,32]` UE8M0 scales) + `BF16` attention/embed/ViT**. Meanwhile, our `RTX PRO 6000` (`sm_120`, 96 GB, `\$2.55/hr`) has **native hardware Blackwell NVFP4 & MXFP8 Tensor Cores**, and `inkling-cuda.c:6090–6235` *already* has verified `<1e-5` Coax CUDA dequant kernels (`ink_dv_nvfp4`, `ink_dv_mxfp8`)!

Unifying `qwen4-cuda.c` and `inkling-cuda.c` via `psionic-cuda-common.{h,cuh}` unlocks four immediate wins for Inkling:
1. **Direct Safetensors `mmap` Loader (`inkling-safetensors.c`):** Reads upstream `thinkingmachines/Inkling-2-Mini-Base/model-00001-of-00001.safetensors` and `thinkingmachines/Inkling-2-Mini/model-00001-of-00001.safetensors` directly (`1,244` identical tensors, `18.18 GiB`), verified by `ch266` admission rules (`psionic/lib/inkling-weights.coax`) — **zero GGUF re-quantization loss** and zero conversion delay! (Existing GGUF `IQ4_NL` continues to work identically for local 12–24 GB consumer Macs/PCs.)
2. **Native Blackwell `sm_120` NVFP4/MXFP8 Kernels (`OO-09` Shared):** Both `Inkling` (which is natively NVFP4+MXFP8 today!) and `Qwen4` (`OO-09` Blackwell NVFP4) share the exact same Coax-emitted `sm_120` block-16 `E2M1` + `E4M3` and block-32 `MXFP8` MoE matvec/MMA kernels + `80 MiB` `CU_LIMIT_PERSISTING_L2_CACHE_SIZE` L2 pinning for embeddings/unembed/active routers!
3. **32-Slot Multi-Slot CUDA Graphs + 8-Stream DAG (`#1224` Port):** Raise `ink_step_slots` from `n_slots <= 8` (`inkling-cuda.c:5204`) to **`PS_BATCH_MAX_SLOTS = 32`**, capturing fixed-bucket graphs (`B = 1, 2, 4, 8, 16, 32`) with the shared `PsMultiSlotGraphCache` and `ps_zero_slot_kv_and_act` (`#1213`) ZDR slot retirement.
4. **Hardware-Calibrated `SpecCtrl` + DSpark (`mtp.safetensors`):** Port `qwen4-cuda.c`'s `cuDeviceGetAttribute` bandwidth calibration (`96585bea`) to `inkling-cuda.c` and wire `Inkling-2-Mini`'s bundled `mtp.safetensors` (`~640 MB`) into multi-slot `C=1..8` CUDA serving (auto-disabled when running `Inkling-2-Mini-Base` which omits `mtp.safetensors`).

### 3.4 `psionic-prefix-pool.{h,c}` — Shared G1 VRAM + G2 Pinned-RAM Prefix Cache (`#1227`)

Inkling's 5:1 hybrid attention (`20` local SWA-1024 layers + only `4` global layers → **`10` logical global KV slots** across 3 loops + `38` bounded `W=1024` SWA slots + `4`-tap `sconv`) makes its KV footprint dramatically smaller than dense transformers:
- **SWA state per slot (fixed regardless of context length):** `38 slots × 1024 tok × 8 kv_heads × 128 head_dim × 2 (K,V) × 2 B (BF16)` = **`~152 MiB`** constant!
- **Global KV per 1K tokens:** `10 logical global slots × 1024 tok × 8 × 128 × 2 × 2 B` = **`~40 MiB / 1K tokens`** (`~2.56 GiB` at `64K`, `~20.5 GiB` at `512K`, `~41 GiB` at `1M` in BF16; halved to `~20.5 GiB` at `1M` in FP8 KV!).
- Using the exact same `psionic-prefix-pool.{h,c}` (`--prefix-vram-gb 24 --prefix-ram-gb 128 --prefix-slots 64 --prefix-ttl-sec 1800 --zdr`) shipped for Qwen4 (`1762e106`) gives multi-turn playground chats, editable system prompts, and shared few-shot base prompts **sub-millisecond warm TTFT** with **strict tenant-salt isolation** and automatic ZDR memory zeroing on eviction/TTL!

### 3.5 `psionic-image-io.{h,c}` + `inkling-vision.{h,c}` — Shared Multimodal `Text · Image` Pipeline

Extract the pure C11 image decode/resize/base64-URI parser from `qwen4-vision.c` (`161 KB`) into `psionic-image-io.{h,c}` so both `qwen4` and `inkling` share identical HTTP multimodal parsing (`40px..4096px` bounds, max payload guard). Add `inkling-vision.{h,c}` implementing the 23-layer `inkling2_vision` ViT (`d=1024`, `16` heads, `patch=20`, `2×2` adapter merge, `4096→2304` projector) executing on the shared CUDA/Metal BF16 GEMM kernels, and pass the resulting `[n_img_tok, 2304]` embeddings via `opt_embd_override` into `ink_prefill` (exact same hook as `qwen4-engine.h:201`).

---

## 4. Hardware Sizing, Co-Residency & Economics on Our Confidential GCP Fleet

Because `Inkling-2-Mini` and `Inkling-2-Mini-Base` are only **`18.18 GiB`** each in native NVFP4+MXFP8 (`16.4 GiB` `IQ4_NL`), our existing Confidential GCP profiles (`scripts/gcp-confidential-gpu/provision.sh`) fit them with enormous headroom:

### 4.1 Single-VM Deployment Topologies (`scripts/gcp-confidential-gpu/bootstrap.sh`)

| Deployment Profile | GCP Machine & Silicon | Hourly Cost (Flex-Start) | What Fits Resident in VRAM Simultaneously | Concurrency & Playground Capacity |
| --- | --- | ---: | --- | --- |
| **Profile A: Dual-Inkling All-in-One Playground Node** *(Recommended Immediate Launch!)* | **`1× g4-standard-48`** (`RTX PRO 6000` **96 GB GDDR7**, Blackwell `sm_120`, AMD SEV + GPU CC `ON`, 192 GiB Host RAM) | **`\$2.55 / hr`** (`~\$1,836/mo` 24/7) | **BOTH models on ONE single GPU!**<br/>• `psionic-inkling-serve` `:8094` — `Inkling-2-Mini` (`18.2 GiB` NVFP4/MXFP8 + `0.64 GiB` DSpark + `4 GiB` Multi-LoRA pool + `24 GiB` KV/G1 prefix up to `512K–1M`) = **`46.8 GiB`**<br/>• `psionic-inkling-serve` `:8095` — `Inkling-2-Mini-Base` (`18.2 GiB` NVFP4/MXFP8 + `4 GiB` Multi-LoRA pool + `18 GiB` KV/G1 prefix up to `512K`) = **`40.2 GiB`**<br/>• Headroom: **`~8.5 GiB`** + `128 GiB` G2 Host RAM prefix pool! | **~80–160 concurrent interactive playground users** across Chat (`64k free` + `1m paid`), Base Completions (`512k`), AND `40–80` hot-loaded user LoRA Checkpoints on **one `\$2.55/hr` Confidential GPU!** |
| **Profile B: Dedicated `1M`-Context Flagship Node** | **`1× g4-standard-48`** (`RTX PRO 6000` 96 GB SEV+CC) or **`1× a3-highgpu-1g`** (`H100` 80 GB TDX+CC) | `\$2.55 / hr` (`g4`) / `\$5.23 / hr` (`a3`) | Single `psionic-inkling-serve` (`18.2 GiB` weights + `8 GiB` Multi-LoRA pool + **`50–64 GiB` KV & G1 prefix pool** → multiple simultaneous `512K–1M` contexts!) | Dedicated high-context `1m` paid tier + heavy multi-user checkpoint playground (`~200–300+ tok/s` aggregate on `sm_120` NVFP4). |
| **Profile C: Co-Resident `Qwen4 + Inkling` Dev/Staging Node** | **`1× g4-standard-48`** (`RTX PRO 6000` 96 GB SEV+CC) | `\$2.55 / hr` | `psionic-qwen4-serve` `:8093` (`~34 GiB` w/ GPU PLE + MTP) + `psionic-inkling-serve` `:8094` (`~32 GiB` w/ `64K` KV + LoRA pool) + `~30 GiB` headroom | Lets staging & canary verify **both** Qwen4 and Inkling on a single VM before promoting to regional fleets. |
| **Profile D: High-Throughput Cloud TPU Pool** *(Phase 2 Scale-Out)* | **`v6e-8` Spot** (`256 GiB` HBM, `\$8.80/hr`) or **`tpu7x-standard-1t/4t`** (`192–768 GiB` HBM3E) | `\$8.80 / hr` (`v6e-8`) | Full BF16/INT8 `Inkling-2-Mini` (`~26–53 GiB`), `B = 128` continuous batching, `slot_lora_id[B]` (`OO-05`) | Massive free-tier (`64k · free`) & high-throughput API absorption (`>1,500+ tok/s` aggregate, `\$0.40–\$0.90/1M` COGS). |

### 4.2 Extensions to `scripts/gcp-confidential-gpu/`

Extend our existing idempotent scripts (`bootstrap.sh`, `provision.sh`, `sync-gcs-mirrors.sh`, `canary-deploy.sh`, `verify.sh`) with zero breaking changes to Qwen4:
- Add `--engine qwen4|inkling|inkling-dual|co-resident` to `bootstrap.sh`.
- Add regional GCS mirror paths under `gs://openagentsgemini-psionic-mirror-<region>/inkling2/`:
  - `Inkling-2-Mini/model-00001-of-00001.safetensors` + `mtp.safetensors` + `tokenizer.json` + `#1216` `.psig` manifest
  - `Inkling-2-Mini-Base/model-00001-of-00001.safetensors` + `tokenizer.json` + `#1216` `.psig` manifest
  - Prebuilt `inkling-kernels-cuda.ptxb` (`sm_89, sm_90, sm_100, sm_120`) + `psionic-inkling-serve` binary → **`< 45s` cold VM boot to `/health 200`**!
- Systemd unit templates: `psionic-inkling-mini.service` (`127.0.0.1:8094`) and `psionic-inkling-base.service` (`127.0.0.1:8095`), both scraped by our existing `psionic-fleet-prometheus-alerts.yaml` & Grafana dashboard.

---

## 5. Control Plane, 4-Plane `oa-fleet-router` & Playground API (`OpenAgentsInc/openagents`)

### 5.1 Generalizing `oa-fleet-router` v2 (`OO-01`) Across `Qwen4` + `Inkling` + `Checkpoints`

`apps/web/src/server/lib/oaFleetRouter.ts` and `inferenceUpstreamDispatch.ts` already implement 4-plane routing (`PLANE_0_OWNED`, `PLANE_1_CLOUD_TEE`, `PLANE_2_CLOUD_TPU`, `PLANE_3_PYLON_SWARM`), signed prefix affinity, ZDR tenant salting, health polling, and even a `warmLoras?: ReadonlyArray<string>` field on `FleetOwnedNodeCandidate`!

To serve **both Qwen4 and Inkling + per-request Checkpoints** through the exact same router:

1. **Add `modelFamily` & `warmLoras` to `FleetBackendConfig` (`inferenceUpstreamDispatch.ts`):**
   - `modelFamily: "qwen4" | "inkling2_mini" | "inkling2_mini_base"`
   - `supportsCompletions: boolean`, `supportsVision: boolean`, `supportsDynamicLora: boolean`
   - Parse `warm_loras` from `/health` in `parsePsionicHealthPayload()` so the router knows which replica already has `ckpt:<id>` hot in VRAM (avoiding the `250 ms` GCS cold pull!).
2. **Register Playground Model Catalog Slugs (`inferenceRoutes.ts`):**

| Public Model / Checkpoint Slug | `modelFamily` | Endpoint(s) | Context Cap | Billing / Rate-Limit Policy (`CreditLedgerService`) |
| --- | --- | --- | ---: | --- |
| `inkling-2-mini-64k` *(Free tier)* | `inkling2_mini` | `/v1/chat/completions`, `/v1/responses` | `65,536` | **`Free`** (rate-limited per user/org/IP, hard `max_tokens <= 8192`, `--zdr` forced) |
| `inkling-2-mini` / `inkling-2-mini-1m` | `inkling2_mini` | `/v1/chat/completions`, `/v1/responses` | `1,048,576` | **USD Credits** (requires positive org balance; shows `"Balance required"` banner when `$0`) |
| `inkling-2-mini-base` | `inkling2_mini_base` | **`/v1/completions`** (raw) | `524,288` | **Authenticated + USD Credits required** (never anonymous free tier — raw base is unaligned!) |
| `psionic-qwen4` / `confidential/psionic-qwen4` | `qwen4` | `/v1/chat/completions`, `/v1/completions`, `/v1/responses` | `1,048,576` | Existing USD Credits + Confidential TEE routing (unchanged) |
| `ckpt:<checkpointId>` | Inherited from checkpoint's `baseModel` | Chat (if instruct/SFT) or Completions (if raw base LoRA) | Inherited | **Org-scoped auth + USD Credits**; resolves `gcsUri` + `#1216` signature from Convex `checkpoints` table → routes sticky to a replica with `warm_loras` containing `ckpt:<id>` (or issues `POST /v1/lora` prefetch + forwards `lora_id`!). |

3. **Add `POST /api/v1/completions` (`inferenceRoutes.ts`):**
   - Mirrors `POST /api/v1/chat/completions` auth (`WorkOS` session OR `PlatformV1CoreService` org `oa_sk_*` API key), USD credit metering, `oaFleetRouter` selection, `--zdr` salt header, and SSE/JSON passthrough directly to Psionic's new `POST /v1/completions`.
4. **Server-Side `web_search` Toggle (Gateway Tool Loop):**
   - When a Playground or API request includes `web_search: true` (or Open Responses `tools: [{ type: "web_search" }]`), `inferenceRoutes.ts` injects a compact `web_search(query)` tool definition, intercepts model tool calls in the SSE stream, executes our existing **Exa search client** (`docs/exa/SPEC.md`), streams structured `search_status` / citation events to the UI, and feeds tool results back to Psionic (`cache_prompt: true` with request-scoped ZDR salt so Turn-2 prefill hits G1 cache in `<2ms`!).
5. **Strict ZDR Guarantee (`"Chats are never stored"`):**
   - Playground requests pass `X-OA-Playground-ZDR: 1`, skip all Convex thread/message persistence, set `zdr_mode` + request-salted ephemeral prefix TTL on Psionic, and never log prompt or completion text in server logs.
6. **Checkpoint Registry (`GET /api/v1/checkpoints`, `POST /api/v1/checkpoints`):**
   - Unifies LoRA artifacts produced by:
     1. OpenAgents' Cloud TPU Surgical LoRA / RLVR trainer (`BehavioralSurgeryMarketplaceService.ts`),
     2. Customer Company-Aligned Operator LoRAs (`CompanyAlignmentLoraService.ts`), and
     3. Uploaded Apache-2.0 PEFT / GGUF LoRA bundles (including Tinker-exported adapters).
   - Stores `{ id, orgId, name, baseModel, mode: "chat" | "completions", rank, gcsUri, sha256, manifestSig, quarantineStatus, createdAt }` in Convex (`apps/web/convex/` — **must deploy Convex staging + production before Vercel per `AGENTS.md` lockstep rule!**).

---

## 6. Hosted Playground UI Specification (`apps/web/src/client/`)

Built 100% in `@openagentsinc/ui` (Effect/TS) adhering strictly to [`DESIGN-BIBLE.md`](../design/DESIGN-BIBLE.md) (Darklit v2 `#000000` ground, `Inter Variable` only, zero ALL-CAPS badges, zero chrome monospace, `"Log in"` never `"Sign in"`, `<= 35` words per inspector view, verified by `pnpm audit:wordiness:check && pnpm design:lint:check` and `pnpm --dir apps/web shots`):

### 6.1 Layout & Feature Parity With Tinker Playground

| Region | Component & Behavior | Wired Backend Contract |
| --- | --- | --- |
| **Left Navigation Rail** | Org switcher (`Personal` / Team orgs), `Playground`, `Checkpoints`, `Sessions`, `API Keys`, `Models`, `Docs` | WorkOS orgs + `PlatformV1CoreRoutes.ts` (`oa_sk_*` key mint/revoke) + `/models` catalog |
| **Top Bar** | `Playground` title · subtle ZDR indicator (`Chats are never stored`) · `View code` button · inspector toggle | `View code` generates copy-pasteable `curl`, TypeScript, and Python snippets targeting `https://openagents.com/api/v1/{chat/completions,completions}` with the **exact live inspector state** |
| **Center Canvas (Empty State)** | Concise prompt chips (`Write clean code`, `Pressure-test an idea`, `Find a proof flaw`, `Compare checkpoints`) + streaming reasoning (`<think>` collapsible trace) + final output + optional Web Search citations | Streams SSE chunks from `POST /api/v1/chat/completions` (Chat mode) or `POST /api/v1/completions` (Base mode, with hoverable token logprob heatmap when `logprobs > 0`) |
| **Composer & Credit Banner** | Conditional inline banner (`Balance required — Add USD credits`) when a paid model/checkpoint is selected with `$0.00` balance; `+` image attachment (`40px..4096px`), multiline input, expand toggle, and mic button (`@openagentsinc/voice`) | `CreditLedgerService.ts` USD balance check (zero Bitcoin/sats in v1 UI); `inkling-vision` / `qwen4-vision` base64 image parts |
| **Right Inspector Panel** | Built with `InspectorCard`, `Row`, `RowList`, `InlinePair`, `Advanced`:<br/>1. **Segmented toggle:** `Base model` \| `Checkpoint`<br/>2. **Model / Checkpoint picker:** shows `Inkling-2-Mini · 64k · Free`, `Inkling-2-Mini · 1m`, `Inkling-2-Mini-Base · 512k`, `Qwen4-35B-A3B · 1m`, or org's `Checkpoints` list<br/>3. **Compact metadata rows:** Context (`64k` / `512k` / `1m`), Price (`Free` / `Standard`), Inputs (`Text · Image`)<br/>4. **Mode-aware controls:**<br/>&nbsp;&nbsp;• *Chat / Instruct / Chat-Checkpoint:* **`Reasoning effort`** (`None 0.0`, `Min 0.1`, `Low 0.2`, `Medium 0.7`, `High 0.9`, `Max 0.99`), **`Max tokens`** slider (`Shorter ↔ Auto`), **`Web search`** toggle, editable **`System prompt`** (supports `{{ current_date }}`, expand modal, char count)<br/>&nbsp;&nbsp;• *Raw `Inkling-2-Mini-Base` / Base-Checkpoint:* auto-switches to **Completions controls** (`Temperature`, `Top-p`, `Max tokens`, `Stop sequences`, `Logprobs` toggle) so Base behaves honestly as a completion engine | Persists inspector config in ephemeral local UI state (URL-shareable preset optional); passes exact parameters to `POST /api/v1/{chat/completions,completions}` |

---

## 7. Zero-Collision 5-Lane Parallel Execution Plan (`PI-01`–`PI-08`)

Every lane below touches **disjoint files**, uses its own sibling worktree (`../psionic-pi-*` / `../oa-pi-*`), and runs **immediately in parallel** so the entire unified Qwen4+Inkling engine and hosted `/playground` ship in days, not weeks:

| Lane | IDs | Repo & Worktree | Exclusive File Ownership | Deliverables & Hard Acceptance Gate |
| --- | --- | --- | --- | --- |
| **Lane 1 — Shared Psionic HTTP/Prefix/Batch Core** | `PI-01`, `PI-02` | `psionic` (`../psionic-pi-serve`) | `psionic/platform/psionic-http-serve.{h,c}`, `psionic-prefix-pool.{h,c}`, `inkling-serve.c`, `qwen4-serve.c` | Extract shared `PsModelServeOps` HTTP shell + `POST /v1/completions` (`echo` + `logprobs`) + `POST /v1/lora` + `/v1/oaci/*` + unified G1/G2 `psionic-prefix-pool` (`--prefix-vram-gb`, `--prefix-ram-gb`, `--prefix-slots 64`) + `adaptive_prefill = true` + `ps_zero_slot_kv_and_act` on BOTH `qwen4-serve` and `inkling-serve`. **Gate:** `C=32` `--zdr` soak test (`0` errors) + live `/v1/completions` logprob parity test on both engines. |
| **Lane 2 — Inkling CUDA 32-Slot Graphs, Shared `SGMV` Multi-LoRA & Blackwell `sm_120` NVFP4/MXFP8** | `PI-03`, `PI-04` | `psionic` (`../psionic-pi-cuda`) | `psionic/platform/psionic-cuda-common.{h,cuh}`, `psionic-sgmv-lora.{h,c,coax}`, `inkling-safetensors.c`, `inkling-cuda.c`, `inkling-gguf.c`, `psionic/lib/inkling/kernels-cuda.coax` | Lift `ink_step_slots` `8 → 32` with shared multi-slot CUDA Graph cache + 8-stream DAG; implement shared `PsLoraAdapterPool` (PEFT Safetensors + GGUF + `#1216` sig) & CUDA-Graph-safe `d_slot_lora_desc[32]` `SGMV` covering full Inkling attention+MoE sites; connect verified `ink_dv_nvfp4`/`ink_dv_mxfp8` kernels to direct upstream Safetensors loading on `sm_120`/`sm_90` (`0 B` PTXAS spills). **Gate:** Live `g4-standard-48` (`RTX PRO 6000` SEV+CC) receipt serving `Inkling-2-Mini` + `Inkling-2-Mini-Base` + 4 simultaneous LoRAs in one `C=16` batch at `0` graph invalidations & `<5e-3` parity vs `ch266`. |
| **Lane 3 — Shared Image I/O & `inkling2_vision` (23-Layer ViT)** | `PI-05` | `psionic` (`../psionic-pi-vision`) | `psionic/platform/psionic-image-io.{h,c}`, `inkling-vision.{h,c}`, `qwen4-vision.{h,c}` (thin refactor) | Extract `psionic-image-io.{h,c}` from `qwen4-vision.c`; wire 23-layer `inkling2_vision` ViT (`patch=20`, `2×2` merge, `4096→2304`) + `opt_embd_override` into `ink_prefill` (CUDA + Metal). **Gate:** Live image-understanding qualification test (`40px..4096px`) passing on both `Inkling-2-Mini` and `Qwen4-35B-A3B` with zero regression on `qwen4-vision`. |
| **Lane 4 — GCP Fleet Bootstrap, 4-Plane `oa-fleet-router` Multi-Model & Gateway API** | `PI-06`, `PI-07` | `openagents` (`../oa-pi-gateway`) | `scripts/gcp-confidential-gpu/{bootstrap,provision,sync-gcs-mirrors,verify}.sh`, `apps/web/src/server/lib/{oaFleetRouter,inferenceUpstreamDispatch}.ts`, `apps/web/src/server/routes/inferenceRoutes.ts`, `apps/web/convex/` (`checkpoints` table) | Add `--engine inkling-dual` to `bootstrap.sh` + regional GCS mirrors (`<45s` boot); generalize `oaFleetRouter` by `modelFamily` + `warmLoras` checkpoint affinity; register `inkling-2-mini-64k` (free), `inkling-2-mini-1m`, `inkling-2-mini-base`, and `ckpt:<id>`; ship `POST /api/v1/completions`, `GET /api/v1/checkpoints`, and Exa `web_search` gateway loop; deploy Convex staging+production first before Vercel. **Gate:** Live E2E `curl` against `https://openagents.com/api/v1/{chat/completions,completions}` hitting live Confidential `g4-standard-48` Psionic node (`X-OA-Timing`, `--zdr`, `web_search=true`, hot-loaded `ckpt:<id>`). |
| **Lane 5 — Darklit v2 `/playground` Web UI** | `PI-08` | `openagents` (`../oa-pi-ui`) | `apps/web/src/client/pages/PlaygroundPage.ts` (and inspector/code-modal subviews), `docs/design/screens/` inventory | Ship `/playground` with `Base model \| Checkpoint` switch, mode-aware Chat (`Reasoning effort 0.0–0.99`, `Max tokens`, `Web search`, `System prompt`) vs. Base Completions (`Temperature`, `Top-p`, `Stop`, `Logprobs`), multimodal `+` image + `@openagentsinc/voice` mic, `View code` modal, and USD `Balance required` gate. **Gate:** `pnpm audit:wordiness:check && pnpm design:lint:check && pnpm --dir apps/web check:ui && pnpm --dir apps/web shots` (visual inspection of logged-in screenshots) + live E2E streaming turn against Lane 4. |

### Optional Phase 2 Scale-Out (Zero Blocker to Launch): Cloud TPU `psionic-inkling-tpu-serve` (`PI-09`)
Once Lanes 1–5 are live on `g4-standard-48` (`\$2.55/hr`), add `tpu-inkling-loader.c` + `inkling2-loop-serve-graph.coax` (`EP=8`, `B=1..128`, `slot_lora_id[B]`) reusing `tpu-host.{h,c}`, `tpu-gcs-peer.{h,c}`, `tpu-mode-supervisor.cc`, and `#1238` `qwen4-serve-policy.coax` — allowing `oa-fleet-router` Plane 2 (`tpu_us`) to absorb massive `inkling-2-mini-64k` free-tier traffic at sub-`\$1/1M` COGS while Confidential GPUs handle `1m` context, `Base` completions, and `TDX/SEV+CC` private turns.

---

## 8. Mandatory Safety, Security & Lockstep Invariants

1. **Zero Python on Serving Hosts:** Neither `g4-standard-48` nor `a3-highgpu-1g` nor Cloud TPU serving nodes install SGLang, vLLM, PyTorch, or Python runtimes. Every inference host runs signed, `-Werror`-clean, zero-spill Psionic C11/Coax binaries (`--verify-signer` + `--verify-pq-signer`).
2. **Fail-Closed ZDR Isolation:** Every playground request enforces `--zdr` with per-request/per-tenant cache salts and mandatory GPU `ps_zero_slot_kv_and_act` slot retirement (`#1213`). Prompts and completions are never persisted to Convex or server logs.
3. **Raw Base Access Control:** `inkling-2-mini-base` (`/v1/completions`) is unaligned and has no built-in refusals; it MUST require an authenticated org with positive USD credits and explicit AUP acceptance (never exposed on the anonymous/unauthenticated `64k · free` tier).
4. **Convex-Before-Vercel Lockstep:** When Lane 4 adds the `checkpoints` schema/functions under `apps/web/convex/`, deploy and verify self-hosted Convex staging & production (`pnpm convex:deploy:staging && pnpm convex:deploy:production && pnpm convex:check:production` in `~/work/openagents.com`) **before** pushing frontend `/playground` routes to production.
5. **No Regressions on `Qwen4-35B-A3B` (`v15`):** All shared extractions (`psionic-http-serve`, `psionic-prefix-pool`, `psionic-sgmv-lora`, `psionic-cuda-common`, `psionic-image-io`) must pass `psionic-qwen4-serve`'s existing `6/6` `--qualify-json`, `C=64` `--zdr` soak, and `RTX PRO 6000` `sm_120` throughput gates (`>= 182 tok/s` `C=1` MTP, `>= 260 tok/s` `C=8`).
