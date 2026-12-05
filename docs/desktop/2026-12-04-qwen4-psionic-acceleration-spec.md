# Qwen4-35B-A3B Local Acceleration Specification (`Psionic` + `OpenAgents Desktop`)

Status: **Approved Architecture & Execution Plan**, 2026-12-04.
Canonical Baselines Audited: `OpenAgentsInc/openagents` @ `6299696535` (`v1.0.0-rc8`), `OpenAgentsInc/psionic` @ `28dc00773a`, `OpenAgentsInc/coax` @ `07d2f5b`.

## Cross-Repository Tracking Issues

- **OpenAgents Desktop, Agent & Catalog Integration:** [`OpenAgentsInc/openagents#14357`](https://github.com/OpenAgentsInc/openagents/issues/14357) (follows initial bring-up `#14340`)
- **Psionic Engine Master Roadmap:** [`OpenAgentsInc/psionic#1178`](https://github.com/OpenAgentsInc/psionic/issues/1178) — full first-principles physics derivation & empirical PTX/AIR/counter breakdown in `vendor/psionic/psionic/docs/targets/qwen4-performance-master-plan.md` ([`OpenAgentsInc/psionic` `main`](https://github.com/OpenAgentsInc/psionic/blob/main/psionic/docs/targets/qwen4-performance-master-plan.md))
  - Phase 0–1: [`OpenAgentsInc/psionic#1173`](https://github.com/OpenAgentsInc/psionic/issues/1173) (`[Qwen4 P1]`)
  - Phase 2: [`OpenAgentsInc/psionic#1174`](https://github.com/OpenAgentsInc/psionic/issues/1174) (`[Qwen4 P2]`)
  - Phase 3: [`OpenAgentsInc/psionic#1175`](https://github.com/OpenAgentsInc/psionic/issues/1175) (`[Qwen4 P3]`)
  - Phase 4: [`OpenAgentsInc/psionic#1176`](https://github.com/OpenAgentsInc/psionic/issues/1176) (`[Qwen4 P4]`)
  - Phase 5: [`OpenAgentsInc/psionic#1177`](https://github.com/OpenAgentsInc/psionic/issues/1177) (`[Qwen4 P5]`)
- **Coax Compiler & GPU Compute Stdlib Prerequisite:** [`OpenAgentsInc/coax#4`](https://github.com/OpenAgentsInc/coax/issues/4)

---

## 1. Locked Architectural Decisions (2026-12-04 Sign-Off)

1. **Upstream Coax GPU Backend First (`OpenAgentsInc/coax#4`):** Land all 7 general GPU compiler & compute stdlib primitives (`--release` GPU `versioned_for` slice-bounds hoisting, `#pragma METAL fp contract(fast)` + CUDA `--fmad=true`, `cu_dp4a` / `cu_shfl_xor_*` / `cu_f16_to_f32` / `cu_ldg_u32x4` / `am_load_u32x4`, multi-warp `for thread:` admission, 32-bit `Narrow` in `emit_cuda` with `NARROW_BOUND = 1<<30`, `const __restrict__` read-only slice pointers, and adjacent barrier elision) directly in `OpenAgentsInc/coax` upstream first, then bump `vendor/coax` in `psionic` and `vendor/psionic` in `openagents`.
2. **Default `kv_q8` & `BF16` Persistent GDN State (`OpenAgentsInc/psionic#1174`, `#1176`):**
   - **QSA KV Cache:** Group-32 `int8` + `f16` scale (`kv_q8`, `26 MB/1K` vs. `100 MB/1K` `BF16`) + `FP16` `k_pool` becomes the **default** once validated within $\Delta\text{PPL} < 0.005$ / $\text{KL} < 0.0015$ / $\ge 99.5\%$ top-512 block overlap (`--kv-bf16` diagnostic override). On `<= 16 GB` GPUs when `ctx > 64K`, **Walsh-Hadamard `q4_0` KV (`14 MB/1K`, `--kv-q4`)** activates automatically so `256K` context fits in `1,760 MiB` (`15.1 GiB` total VRAM!).
   - **Gated DeltaNet Recurrent State:** Persistent `gdn_ssm_buf` defaults to **`BF16` (`30 MiB` across 30L, `-50%` state DRAM traffic)** while keeping intra-step `t = 0..T-1` register evolution and the `0.94 MiB/slot` Rank-1 $(\gamma_t, k_t, d_t)$ speculative journal in exact **`FP32`** (`--gdn-f32` diagnostic override).
3. **Maximum-Throughput `16 GB` Trunk Repack (`B_step = 1.58 GB`, `OpenAgentsInc/psionic#1175`):** Stock community `UD-IQ2_XS` quantizes only routed experts (`332.4 MB` active) while leaving `GDN` (`733.6 MB`), `QSA` (`239.0 MB`), and `shexp` (`221.8 MB`) in `Q8_0`/`Q6_K`/`Q5_K` (`2.35 GB` active weights/step = `97.5%` of `Q4_K_M`!). OpenAgents + Psionic will **both** ship a canonical fast `16 GB` catalog preset (`IQ2_XS`/`IQ3_XXS` routed experts + `IQ4_XS`/`Q4_K` GDN/QSA/shared-expert trunk + `Q8S` HC + `Q4_0` `blk.40`/`dvocab`) **and** perform an automatic disk-cached first-load repack (`~/.openagents/cache/psionic/repack-<sha256>.bin`) whenever a stock `UD-IQ2_XS` GGUF is opened.
4. **OpenAgents Desktop Local Sampling Defaults (`packages/agent/src/psionicProviderPlugin.ts`):** Local Qwen4 coding and agentic tool turns default to **`temperature: 0.0`, `repeat_penalty: 1.0`** so `40.9K` `dvocab` + lossless Top-2 tree verification run 100% on GPU with zero `248K` CPU scans/`qsort`s; explicit non-zero temperature or repetition-controlled turns route through Psionic's 2-stage GPU `top_k <= 64` + sparse penalty-mask kernel so `dvocab` remains active in all modes.

---

## 2. End-to-End Target Envelope Across Hardware Tiers

| Hardware Tier | Metric | Verified Baseline (`v1.0.0-rc8`) | Phase 1 | Phase 2 | Phase 3 | Phase 4–5 Target | Physical Roofline |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Apple M5 Max (`128 GB`)**<br>`614 GB/s` (`Q4_K_M` / `UD-IQ4_XS`) | Decode `T=1` / Coding Spec (tok/s) | `52.4` / `62.0` *(Desktop: `~46`)* | `68` / `105` | `118` / `185` | `168` / `285` | **`195–210` / `350–420`** | `304` / `580+` |
| | Prefill `pp4096` (tok/s) | `~560–652` | `1,350` | `2,800` | `4,200` | **`5,200–6,400`** | `~11,500` |
| | Cold / Warm Prefix TTFT (ms) | `5,600` / `219` | `1,800` / `65` | `950` / `28` | `650` / `16` | **`<120` (mmap) / `<12`** | `<5` |
| | Decode @ `256K` (tok/s & RAM) | `38` (`27.2 GiB`) | `50` | `98` | `142` | **`170` (`21.8 GiB`)** | `270` |
| **Apple M3/M4 Pro/Max (`36–48 GB`)**<br>`273–410 GB/s` (`UD-IQ4_XS` / `IQ3_M`) | Decode `T=1` / Coding Spec (tok/s) | `28–36` / `34–44` | `44–55` / `68–86` | `78–98` / `125–158` | `108–138` / `185–235` | **`125–160` / `230–300`** | `159–238` / `420+` |
| | Decode @ `256K` (`36 GB` Mac) | `OOM / swap` | `OOM` | `74` | `105` | **`124` (`21.1 GiB` wired, `0` swap)** | `215` |
| **NVIDIA RTX 4080 (`16 GB`)**<br>`sm_89`, `717 GB/s` (`IQ2_XS`+`Q4` trunk) | Decode `T=1` / Coding Spec (tok/s) | `48.4` / `51.8` *(Desktop: `~28`)* | `72` / `115` | `135` / `215` | `245` / `420` | **`285–315` / `520–640`** | `454` / `850+` |
| | Cold Load / Warm TTFT (ms) | `76,034` / `263` | `2,200` / `85` | `1,400` / `32` | `950` / `15` | **`<150` (mmap) / `<10`** | `<5` |
| | Decode @ `256K` (`16 GB` VRAM) | `OOM` (`>32K`) | `OOM` | `122` (`@128K`) | `205` | **`248` (`15.1 GiB` VRAM, `0` PCIe!)** | `430` |
| **NVIDIA RTX 3090 / 4090 (`24 GB`)**<br>`936–1,008 GB/s` (`UD-IQ4_XS`) | Decode `T=1` / Coding Spec (tok/s) | `~58–68` / `~65–75` | `90–105` / `145–170` | `165–190` / `265–310` | `270–315` / `460–540` | **`315–360` / `560–680`** | `488–525` / `920+` |
| **NVIDIA RTX 5090 (`32 GB`)**<br>`1,792 GB/s` (`Q4_K_M` / `UD-IQ4_XS`) | Decode `T=1` / Coding Spec (tok/s) | `~95–115` / `~105–125` | `155` / `250` | `285` / `460` | `465` / `810` | **`540–610` / `980–1,180`** | `905` / `1,600+` |

---

## 3. OpenAgents Desktop & `@openagentsinc/agent` Architecture Changes

### 3.1 Eliminate Desktop-Induced Sampling & Penalty Slowdowns (`packages/agent/src/psionicProviderPlugin.ts`)
- Today, `psionicProviderPlugin.ts` (`L610-665`) sets `temperature: 1.0` and injects post-tool `presence_penalty` / `frequency_penalty` (`repeatLevel > 0`). On CUDA (`qwen4-cuda.c:3365`), `temperature > 0` runs CPU `qsort` over all `248,320` logits (`~15–25 ms` stall per cycle); on Metal (`qwen4-metal.c:3844`), `has_pen` sets `use_dv = 0`, disabling the `87 MB` `40.9K` `Q8S` draft head and falling back to the `417 MB` `248K` `Q6_K` output head (`4.8×` slower drafting).
- **Fix:** Default local Qwen4 coding/tool turns to `temperature: 0.0, repeat_penalty: 1.0`. For explicit creative turns (`temperature > 0`), emit bounded `top_k: 40` handled by Psionic's 2-stage GPU `top_k <= 64` + sparse penalty-mask kernel (`< 25 µs`, `use_dv = 1` preserved).

### 3.2 `100%` Snapshot-B Hit Rate on Agentic Tool Turns (`chat-encode.coax` + `qwen4-serve.c`)
- Today, `q4c_trim_bounds` in `psionic/lib/qwen4/chat-encode.coax` strips leading/trailing `\n` around `reasoning_content` when re-encoding `<think>...</think><tool_call>`, diverging at token 1 from the model's generated `<think>\n...\n</think>\n\n<tool_call>` and missing `Snapshot B` on **100% of multi-turn tool loops**.
- **Fix:** Preserve exact `<think>\n...\n</think>\n\n` framing in `chat-encode.coax` so Turn-2+ tool responses only prefill `<tool_response>...</tool_response>` (`~50–250` tokens -> **`< 25 ms` TTFT**).

### 3.3 Instant `< 5 ms` Mid-Stream Steer Abort (`qwen4-serve.c`)
- Today, `qwen4-serve.c` ignores `SIGPIPE` without checking `send_sse_event()` return values or client EOF during decode, causing a mid-stream steer (`6c554fb721`) to leave the single-threaded server generating up to `16,384` wasted tokens before accepting the steered request.
- **Fix:** Check `send_sse_event() < 0` and poll `recv(client_fd, &peek, 1, MSG_PEEK | MSG_DONTWAIT) == 0` every decode step so client abort stops GPU work within `1` step (`< 5 ms`) while preserving the valid prefix in `s->live_tokens`.

### 3.4 Boot Prewarm & Disk-Persisted Mmap Prefix Snapshot (`apps/desktop/src/main/psionic/qwen4-local.ts`)
- Enable `local_model` (`psionic/qwen4-35b-a3b`) in `bootAndPrewarm.ts` to pre-prefill the static `~3,000`-token OpenAgents system + tool schema prompt on idle sidecar startup and persist `Snapshot A` (`30 MiB` `BF16` GDN state + `36.4 MiB` `kv_q8` KV + PLE conv state = **`~68–100 MiB`**) to `~/.openagents/cache/psionic/prefix-<sha256>.bin`. Subsequent app launches `mmap` the snapshot in `< 15 ms`, reducing cold Turn-1 TTFT from **`5.6–7.3 s` to `< 120 ms`**.

### 3.5 Hardware Catalog, `16 GB` Fast Trunk Preset, P2P Swarm Distribution, & Workspace AST Drafter (`apps/desktop/src/main/psionic/`)
- **`catalog.ts` & `store.ts`:** Surface the fast `16 GB` repacked `Qwen4-35B-A3B` preset (`IQ2_XS`/`IQ3_XXS` experts + `IQ4_XS`/`Q4_K` trunk) and report cached repack progress via `turn_status` SSE when opening stock `UD-IQ2_XS` shards. Pin BEP 52 `SwarmLocator` (`piecesRoot` + `infohashV2`) metadata and route weight acquisition through the pure-Coax BitTorrent v1+v2 + authenticated Hugging Face `Range` co-scheduler (`#14370`, `#14362`–`#14369`; [PirateFace Swarm Distribution Audit](../research/2026-12-04-pirateface-model-distribution-audit.md)).
- **`hardware.ts`:** Update VRAM/RAM admission math to reflect `0 MiB` PLE VRAM, eliminated `861 MiB` `d_mmproj_blob` + `568 MiB` `d_ring_gdn_state`, `30 MiB` `BF16` GDN state, default `kv_q8` (`26 MB/1K`), and auto-`16 GB` Hadamard `q4_0` KV (`14 MB/1K`), unlocking `256K` context across `16 GB` CUDA (`15.1 GiB`), `24 GB` CUDA (`22.4 GiB`), and `36 GB` macOS (`21.1 GiB`).
- **Workspace File Context Feed (`Phase 5`):** Stream active file buffers / recent `read` & `edit` spans to `psionic-qwen4-serve`'s `O(1)` 3/4-gram hash drafter (`OpenAgentsInc/psionic#1177`) alongside deterministic XML `<tool_call>` scaffolding token skipping (`12–22` free tokens per tool call).

---

## 4. Verification Contract

Every phase bump of `vendor/psionic` into `OpenAgentsInc/openagents` must pass:
1. `pnpm check:packages && pnpm test:packages`
2. `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test`
3. `pnpm --dir apps/web verify`
4. `apps/desktop/build.sh` + live packaged `/Applications/OpenAgents.app` E2E verification (cold boot `< 120 ms` warm-mmap TTFT, multi-turn `<think>` + XML `<tool_call>` `Snapshot B` hit rate = `100%`, mid-stream steer abort `< 10 ms`, `256K` passkey retrieval, and `$0.00` USD-only local cost UI).
