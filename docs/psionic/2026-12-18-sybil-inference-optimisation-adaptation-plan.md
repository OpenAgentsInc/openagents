# `sybil-solutions/inference-optimisation-skill` vs. `Psionic` & `Psionic Code` — Forensic Audit & Adaptation Plan (`2026-12-18`)

> **Sources Inspected:**
> - **Sybil Skill:** `sybil-solutions/inference-optimisation-skill@fda968e` (MIT, cloned locally at `~/work/projects/repos/inference-optimisation-skill`)
> - **Psionic Engine:** `OpenAgentsInc/psionic@f039b14b` (`~/work/psionic` `origin/main` — pure-Coax Metal 4 / CUDA / Cloud TPU PJRT / CPU inference, serving, & `#authority` policies)
> - **OpenAgents Monorepo:** `OpenAgentsInc/openagents@d9a308875f` (`origin/main` — `apps/psionic-code/` `v0.3.2-rc.1` & `packages/agent/` `@openagentsinc/agent`)
> **Tracking Epic & Issues:** Umbrella Epic [`openagents#14883`](https://github.com/OpenAgentsInc/openagents/issues/14883) · `openagents` [`#14880`–`#14882`](https://github.com/OpenAgentsInc/openagents/issues/14880) · `psionic` [`psionic#1282`–`#1288`](https://github.com/OpenAgentsInc/psionic/issues/1282)
> **Related Specs:** [`2026-12-18-actual-cpp-vs-psionic-gap-analysis.md`](./2026-12-18-actual-cpp-vs-psionic-gap-analysis.md), [`2026-12-12-round3-roofline-closure-plan.md`](./2026-12-12-round3-roofline-closure-plan.md), [`2026-12-15-confidential-qwen4-rc06-dvocab-hallucination-audit.md`](../audits/2026-12-15-confidential-qwen4-rc06-dvocab-hallucination-audit.md)

---

## Executive Summary

`sybil-solutions/inference-optimisation-skill` is a compact (`18` files, MIT), engine-agnostic agent workflow and stdlib-only benchmark harness distilled from empirical LLM serving hill-climbs across Intel Arc B390 (`64 GB` LPDDR5X UMA), Arc Pro B70, RTX 3090, and `4x H200 NVL`. Crucially, its flagship worked example — **Ornith-1.5-35B-A3B (`40` layers: `30` Gated DeltaNet + `10` full-attention, `256` routed experts `top-8`, `248K` untied LM head)** — has the **exact same hybrid MoE + GDN topology** as Psionic's flagship local/cloud coding model **`Qwen4-35B-A3B` (`PQ4A`)**.

Comparing Sybil's methodology and scripts line-by-line against `~/work/psionic` and `Psionic Code` (`apps/psionic-code/` + `packages/agent/`) reveals a sharp asymmetry:

1. **On engine architecture, kernels, and formal verification, `Psionic` is substantially ahead of Sybil's vLLM/SGLang/ExLlama stack.** Psionic compiles zero-Python Metal 4, CUDA (`sm_80`–`sm_121`), and Cloud TPU PJRT StableHLO directly from Coax, breaks the depth-2 MTP wall via `DFlash2 B=8` parallel block diffusion + `#authority` `512`-bit warp/simd-ballot MoE deduplication (`q4_dflash_moe_dedup_512`), proves exact 64-token `WY` chunkwise GDN prefill (`gdn-wy.coax`), snapshots complete `{QSA KV + GDN recurrent + conv}` prefix states (`prefix-lru.coax`), and enforces userspace macOS Metal/swap admission (`metal-guard.coax`).
2. **On automated hill-climb hygiene, ceiling-first planning, and live benchmark methodology, Sybil exposes 10 concrete, high-leverage gaps in `Psionic` and `Psionic Code` (`SYB-01`–`SYB-10`).** Most notably, `apps/psionic-code/scripts/bench-pq4a-tps.ts` currently scores single-wave (`N=1`) means without interleaved controls, averages per-chunk `tokensPerSecond` instead of authoritative `(completion_tokens - 1) / (t_end - t_first)`, lacks an n-gram degenerate-loop detector or AC-power/thermal guard, and omits cold cache-busted prefill sweeps; `localPsionic.ts` escalates from `SIGTERM` to `SIGKILL` after `2.5 s` without an active-batch abort/drain RPC; `qualify.coax` (`P1`–`P6`) lacks an `85–100%` long-context multi-needle gate and concurrent `N x ctx` full-state soak; and `draft-length.coax` (`dl_choose`) is not yet wired as a live `k(N, ctx)` controller in `qwen4-serve.c`.

### Executive Scorecard Across 12 Dimensions

| Dimension | Sybil `inference-optimisation-skill` (`fda968e`) | `Psionic` (`f039b14b`) + `Psionic Code` (`d9a308875f`) | Verdict & Action |
| :--- | :--- | :--- | :--- |
| **1. Roofline & Theoretical Ceilings** | `ceiling.py` + `ceilings.md`: computes decode/prefill/TTFT/KV ceilings upfront (`THEORY.md`) from *measured* device copy GB/s & GEMM TFLOPS + MoE expert union $1 - (1 - k/E)^{(d+1)N}$. | Hand-authored Markdown roofline tables (`2026-12-13-round3-*-receipt.md`); `memory-budget.coax` checks static byte fit; no general runtime ceiling probe or `/rsi` `THEORY.md` gate. | **Adapt (`SYB-01`)** |
| **2. Drift & Noise Control** | Mandatory `>= 6` reps, medians, and `queue.sh ctl cand ctl` interleaving; candidate must beat *both* neighboring controls with `<= 3%` secondary regression; AC-power guard. | `psionic/lib/bench.coax` enforces single-variable identity + P50/P90/P95/P99, and `gptoss_speed.c` alternates before/after, **but** `bench-pq4a-tps.ts` runs `N=1` single-wave means with no AC/thermal check. | **Adapt (`SYB-02`)** |
| **3. Token, Prefill & cN Accounting** | Server `usage.completion_tokens` only (never SSE chunks); cold prefill uses real tokenizer + unique `[doc seed-ns]` prefix; `cN` uses wall-clock first-start to last-finish. | `qwen4-serve` & `deepseek-v41-serve.h` emit rich `usage` + `cached_tokens_details`, **but** `bench-pq4a-tps.ts` averages streamed chunk `tokensPerSecond` and prewarms every fresh session (`0` cold prefill sweep). | **Adapt (`SYB-02`)** |
| **4. Degenerate Output Sanity** | `bench.py` flags 8-gram repetition (`> 50%` repeated shingles -> `LOOP`), request failures, `< 60%` GPU busy, and battery fallback. | `qualify.coax` checks `<think>` hygiene & markup leaks; `streamLoopGuard.ts` guards live turns; `bench-pq4a-tps.ts` only checks `length >= 20` + keyword substring. | **Adapt (`SYB-02`)** |
| **5. Speculative Draft-Head Pruning** | Prune *only* draft LM head vocab to top blocks (`98.6%` coverage, `+14–27%` `c1`); target **always** verifies against full vocab so sampling is lossless. | `RC-06` pruned `dvocab` (`40,960 / 248,320` = `16.5%`, missing `Bash`/`Glob`) and mistakenly wired `use_dvocab_lm_head = 1` onto target verify/sampling (`#14680` audit); Metal `logits_mode == 1` still scans `248K` floats on CPU. | **Adapt (`SYB-03`)** |
| **6. Speculative Architecture & MoE Verify** | Engine-provided MTP / EAGLE / draft model; hit `14%` depth-2 MTP wall on Ornith-35B-A3B (`53 tok/s`). | Native `DFlash2 B=8` (`K=7`) parallel block drafter + `#authority` `512`-bit ballot MoE dedup (`1.35x–1.69x` H100 MoE verify) + workspace AST/3-4-gram drafter (`POST /v1/workspace-context`). | **Psionic leads** |
| **7. Dynamic Draft Depth `k(N, ctx)`** | Sweeps `k` per `(concurrency, context)` (`k=4` at `c1` -> `k=2` at `c16`; `k=3` at `4K` -> `k=1` at `128K`; `k=0` on bandwidth-starved Apple Silicon); decode-style verify attention. | `#authority` `draft-length.coax` (`dl_choose`, `dl_never`) exists in library, **but** `localPsionic.ts` passes static `--dflash2 <dir> --max-slots 1` (`B=8`) across all context depths, and `blk.40` ran even when `draft_k == 0`. | **Adapt (`SYB-04`)** |
| **8. Hybrid Recurrent State & Prefix Cache** | Manual `--max-mamba-cache-size` tuning & `cached_tokens > 0` verification on SGLang/vLLM. | Native `{QSA KV + BF16/F32 GDN + conv}` G1/G2/L3 prefix snapshots (`prefix-lru.coax`, `l3-cache.coax`), `WY-64` UT-transform GDN prefill (`gdn-wy.coax`), and `POST /v1/prefix-prewarm` from `Psionic Code`. | **Psionic leads** |
| **9. Unified-Memory Residency & Admission** | `mem.sh` sums cgroup `anon` + deduplicated `/proc/<pid>/fdinfo` `drm-resident-*` (`nvidia-smi` on discrete) via `sudo` watchdog. | `metal-guard.coax` enforces `/tmp/psionic-metal-heavy.lock`, swap floor (`>= 35 GiB`), & UMA watermark (`<= 78%`) on macOS; Linux UMA / `GB10` (`sm_121`) live driver-residency telemetry is not yet surfaced in `/server_info`. | **Hybrid (`SYB-06`)** |
| **10. Graceful Drain vs. Mid-Batch Kill** | Aborts requests (`POST /abort_request`), waits `5 s` drain, then `docker stop -t 60` to prevent mid-prefill GPU page faults. | `qwen4-serve.c` tracks `ps_batch_abort_request` & `POLLHUP`, **but** `localPsionic.ts` sends `SIGTERM` -> `2.5 s` -> `SIGKILL` with no HTTP abort/drain step before killing a busy sidecar. | **Adapt (`SYB-06`)** |
| **11. Long-Context Needle & Soak Gates** | Exact 3-code retrieval needles at `~50%` & `~85–100%` window + concurrent `N x full_ctx` soak before calling any config `"best"`. | `qualify.coax` runs `P1`–`P6` (ready, tool emit, tool roundtrip, `<think>` hygiene, vision, short decode floor) in `90 s`, **without** a `50%/85%` context needle or `N x ctx` concurrent soak. | **Adapt (`SYB-05`)** |
| **12. Startup Caches, Lossy Prefill & Release Parity** | Persistent JIT/autotune caches (`1` compile thread under tight RAM); Hadamard `INT8`/`FP8` prefill (`1.89x`) with lossless decode; clean-pin rebuild A/B vs hill-climb image. | Dual-signed PQ executor manifests (`executor-release.coax`) & `Maya-S` `QzCard` namespace isolation (`quant-recipe.coax`), **but** persistent NVRTC/Metal/PJRT cache keying (`performance.md#L215`), labelled `fast-int8` prefill, and clean-pin A/B speed gates remain open. | **Adapt (`SYB-07`, `SYB-08`, `SYB-10`)** |

---

## Part I — Distilled Anatomy of `sybil-solutions/inference-optimisation-skill`

The Sybil repository packages field lessons from `local-ai-registry`, `trellis-serve`, and `qwen-serve` into three layers:

1. **Procedural Contract (`skills/inference-optimisation/SKILL.md` & `PROMPT.md`):**
   - Requires creating a structured workspace (`THEORY.md`, `PLAN.md`, `ledger.jsonl`, `configs/`, `best-config.json`) *before* changing a flag.
   - Computes physics ceilings first so impossible targets (e.g., `100 tok/s` single-user decode on `115 GB/s` LPDDR5X when depth-2 MTP accepts only `14%`) are flagged immediately with arithmetic rather than chased blindly.
   - Orders optimization levers strictly by `(ceiling_gap x likelihood) / engineering_cost`:
     `persistent JIT caches & eager load -> decode graphs -> per-step speculative decoding (pruned draft head, k(N, ctx) sweep, decode-style verify, GPU sampling) -> KV & hybrid-state slot sizing + prefix cache -> chunked prefill & Hadamard int8/fp8 GEMMs -> thread/tile retuning -> ISA kernel surgery`.
   - Declares a formal **plateau** when 3 consecutive levers land inside run-to-run noise, requiring a `STATUS` root-cause breakdown in `PLAN.md` before escalating to custom kernel work.
2. **Progressive-Disclosure Reference Playbooks (`references/*.md`):**
   - `ceilings.md`: Roofline equations grounded in *measured* device-to-device copy bandwidth and `4096^3` / `8192^3` GEMMs (capturing thermal clock droop). Models MoE verify weight traffic via the active-expert union $1 - (1 - \text{top\_k} / E)^{(d+1)N}$.
   - `methodology.md`: Catalogs real measurement failures — SSE chunks bundling multiple MTP tokens, `"random word"` filler tokenizing at `3.5 tok/word` (`"32K"` prompts actually running `58K`), `53.8 -> 49.5 tok/s` thermal drift over 60 minutes, `107 -> 75 tok/s` decode drop from light host CPU load on laptops, `117 tok/s` `"records"` caused by infinite numbered-list loops, and `14 GiB` cgroup `MemAvailable` deltas hiding `29.4 GiB` actual UMA GPU residency.
   - `levers.md` & `gotchas.md`: Hardware- and engine-tagged (`[G]` vs `[S]`) empirical deltas plus negative results (e.g., three separate small-kernel fusions yielding `0%` once graph capture was active; software pipelining causing register spills that regressed `M=16` `39 -> 86 ms`; PCIe AER replay link drops masquerading as GPU kernel crashes).
   - `publishing.md`: Six mandatory acceptance gates on a clean pinned rebuild (load, chat, reasoning separation, full tool round-trip, `~85%` window exact needle, `30 s` server-tokenized decode floor + concurrent `N x ctx` soak), followed by a back-to-back interleaved A/B proving the clean build matches the hill-climb winner within noise.
3. **Zero-Dependency Stdlib Harness (`scripts/{ceiling.py,bench.py,queue.sh,mem.sh}`):**
   - `bench.py` (`262` LOC Python stdlib) drives any `/v1/chat/completions` endpoint across a fixed 6-prompt coding/prose panel, computes `decode = (completion_tokens - 1) / (t_end - t_first)` strictly from `stream_options.include_usage`, busts prefix caches on cold prefill via `[doc seed-ns]`, embeds 3 random 8-char needles across long contexts, checks `pmset -g batt` / `/sys/class/power_supply/*/online`, runs a background memory-cap watchdog thread, and appends structured rows (`LOOP`, `REQ_FAIL`, `ON_BATTERY`, `MEM_CAP`) to `ledger.jsonl`.
   - `queue.sh` (`14` LOC) serializes GPU runs across callers with `flock /tmp/inference-hillclimb.lock` for `ctl-a cand ctl-b` execution.

---

## Part II — How `~/work/psionic` & `Psionic Code` Work Together Today

```mermaid
flowchart LR
    subgraph Harness["Psionic Code (apps/psionic-code) & @openagentsinc/agent"]
        LP["localPsionic.ts + binaryResolver.ts\n4-tier launch plans, PID/port probe,\nQWEN4_LORA_VRAM_MB, /server_info"]
        SUP["HttpSidecarSupervisor.ts\nDesktop --idle-exit-s 300"]
        PR["provider.ts + responsesWire.ts\nDynamic prompt boundary,\n/v1/prefix-prewarm, /v1/workspace-context"]
        RSI["rsiMode.ts + bench-pq4a-tps.ts\nChampion/Challenger shifts,\n8-case coding bps benchmark"]
        QUAL["modelQualification.ts + hardwarePolicy.ts\nVRAM/UMA fit, ctx tiering, think hygiene"]
    end

    subgraph Engine["~/work/psionic (Pure Coax -> Metal 4 / CUDA / TPU PJRT)"]
        SRV["qwen4-serve.c / inkling-serve.c / deepseek-serve.cc\n/v1/chat/completions, /v1/responses,\n/server_info, /health_generate, /v1/qualify"]
        SPEC["Speculative & Constrained Stack\ndflash.coax (B=8, 512b MoE dedup),\nmtp.coax, ngram-ast-draft.coax, draft-length.coax"]
        KERN["Hybrid Model & Prefix Kernels\ngdn-wy.coax (WY-64), kernels*.coax,\nprefix-lru.coax, l3-cache.coax"]
        AUTH["#authority Guards & Qualification\nmetal-guard.coax, hw-policy.coax,\nmemory-budget.coax, qualify.coax, bench.coax"]
    end

    LP -->|"spawn + /health_generate"| SRV
    SUP -->|"supervise :18794"| SRV
    PR -->|"SSE + AST symbols + prewarm"| SRV
    RSI -->|"ChatSession streamTurn"| SRV
    QUAL -->|"--probe-hw / --qualify-json"| AUTH
    SRV --> SPEC
    SRV --> KERN
    SRV --> AUTH
```

### Key Architectural Strengths Already Present in `Psionic` + `Psionic Code`

1. **Coax `#authority` Policies with Zero-Mutant Verification (`~/work/psionic/psionic/lib/`):**
   - `psionic/lib/bench.coax` (`#authority`, Ch. 172) already defines integer-microsecond `BnSummary` (`P50/P90/P95/P99` for TTFT, ITL, E2E, server inference vs. overhead) and `BnRun` (`8` identity words refusing comparisons that mutate `> 1` variable).
   - `psionic/lib/qwen4/{hw-policy,memory-budget,qualify,dflash,gdn-wy}.coax` and `psionic/lib/{metal-guard,draft-length}.coax` keep hardware admission, memory estimation (`Device_inf` vs. CPU-`mmap` `38.15 GiB` PLE), post-load qualification (`P1`–`P6`), MoE deduplication, and expected-gain draft selection inside mutation-tested Coax rather than untyped shell scripts.
2. **Breaking the Hybrid MoE Speculation Wall (`DFlash2 B=8` + Ballot Dedup + Workspace AST):**
   - On `Qwen4-35B-A3B`, `psionic/docs/serving/metal4-megagraph-wy-dflash2-benchmarks.md` diagnosed the exact MoE Birthday Paradox (`5 x 8 = 40` verify slots activating `~34.6` unique experts/layer = `4.33x` DRAM weight reads) that capped `blk.40` MTP on both M5 Max (`1.26x`) and Sybil's Arc B390 (`53 tok/s`).
   - Psionic's `DFlash2 B=8` parallel block drafter + `q4_dflash_moe_dedup_512` (`1.59x–1.69x` H100 MoE verify speedup on code) + `Psionic Code`'s `POST /v1/workspace-context` (`qwen4WorkspaceContext.ts` feeding active file symbols into `ngram-ast-draft.coax`) directly address both draft acceptance and verify byte amplification.
3. **Co-Designed Harness Prefix Stability & Warm Detached Sidecars (`apps/psionic-code/src/chat/`):**
   - `provider.ts` splits static instructions from dynamic workspace state at `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY` and triggers `POST /v1/prefix-prewarm` (`250 ms` head start while the user types) against G1/G2/L3 `{QSA KV + GDN + conv}` caches.
   - `localPsionic.ts` resolves pinned `v0.4.5+` binaries, computes `QWEN4_LORA_VRAM_MB` (`>= 128 MiB` so tight-VRAM CUDA hosts never drop to a `64 MiB` SGMV pool and reject the `86.3 MiB` `PQ4A v35_L11_24` adapter), probes `/server_info` + 1-token `/health_generate` GPU-queue liveness (`#1272`), and keeps `psionic-qwen4-serve` warm across `psi` CLI invocations on `127.0.0.1:8093`.

---

## Part III — Forensic Gap Analysis Against Sybil's Playbook

Inspecting the live integration seams against Sybil's `references/{ceilings,methodology,levers,gotchas,publishing}.md` surfaces six concrete discrepancies:

1. **`bench-pq4a-tps.ts` Violates Four Statistical & Accounting Rules (`apps/psionic-code/scripts/bench-pq4a-tps.ts#L121-L276`):**
   - **Single-wave `mean` (`N=1`) without interleaved controls:** Each of `t1..t8` runs once (`scoreBps = Math.round(mean(...))`). Thermal droop on Apple Silicon (`M1`–`M5`) or workstation GPUs easily shifts decode by `5–10%` across consecutive `/rsi` shifts, risking false promotions or rollbacks in `rsiMode.ts`.
   - **Stream-chunk averaging on `decodeTokPerSec` (`#L154`):** `decodeSum / decodeCount` averages instantaneous event rates across streamed SSE chunks rather than computing `(usage.completion_tokens - 1) / (t_last - t_first)`. Under `DFlash2 B=8` (`1..8` tokens committed per verify step), chunk-level averages misweight burst steps.
   - **Missing degenerate-loop (`LOOP`) & environment (`ON_BATTERY` / thermal) flags (`#L162-L165`):** `ok` checks only `replyText.trim().length >= 20` and `mustContainAny`. A run that emits `"setTimeout"` on line 1 and then loops an 8-gram (`echo "echo \"...`) achieves maximal `DFlash2` acceptance (`a -> 8.0`) and an artificially high `score_bps`. Nor does the script check `pmset -g batt` / Linux AC status (`8–10%` battery penalty).
   - **Zero cold cache-busted prefill coverage (`#L222`):** Every fresh session calls `session.prewarmPrefix()`, leaving cold `4K / 32K / 128K / 256K` prefill throughput (and tokenizer-exact prompt sizing) unmeasured in `Psionic Code`'s hill-climb loop.
2. **The `RC-06` `dvocab` Incident Was a Textbook Violation of Draft-Only Vocabulary Pruning (`docs/audits/2026-12-15-confidential-qwen4-rc06-dvocab-hallucination-audit.md`):**
   - Sybil's `levers.md` states the exact soundness boundary: prune *only* the **draft** head's vocabulary (`98.6%` token coverage) while the **target** verifies against the full vocabulary (`100%` lossless).
   - `RC-06` Safetensors bundles set `use_dvocab_lm_head = 1` on target sampling/verification using a `40,960`-token (`16.5%`) subset that omitted `b'Ba'` (`Bash`), `b'bash'`, `b'Glob'`, and `b':**'`, causing `temperature = 0` greedy decoding to emit `p = 3.3e-7` tokens and enter infinite repetition loops. Separately, on Metal 4 (`metal4-megagraph-wy-dflash2-benchmarks.md`), `logits_mode == 1` still performs a synchronous CPU linear scan over `248,320` floats instead of keeping argmax/Gumbel-max sampling on the GPU (`+10%` `c1` in Sybil's B390 run).
3. **Static Speculation Depth vs. Workload-Aware `k(N, ctx)` (`localPsionic.ts#L2139-L2141`, `psionic/lib/draft-length.coax`):**
   - `localPsionic.ts`'s `optimal` launch plan unconditionally enables `--dflash2 <dir> --max-slots 1` (`B=8 / K=7`). Sybil demonstrated `2x` slowdowns at `128K` context (`15.5` vs `29.6 tok/s`) and net losses on bandwidth-tight Apple Silicon when draft depth `k` is not stepped down as context `ctx` or active slot count `N` grows. Although Psionic already has `#authority` `dl_choose` / `dl_never` in `psionic/lib/draft-length.coax`, `qwen4-serve.c` does not yet adapt `k in {0, 1, 2, 4, 7}` per `(N, ctx)` bucket (and `qwen4_step` previously ran `blk.40` `+1.1 ms` even when `draft_k == 0`).
4. **Abrupt `2.5 s` `SIGKILL` Escalation Without Active-Batch Drain (`localPsionic.ts#L1885-L1920`):**
   - When restarting a stale or reconfigured sidecar on `:8093`, `localPsionic.ts` sends `SIGTERM` + dummy `GET /health` and escalates to `SIGKILL` after `2.5 s`. During a `32K–128K` prefill chunk or multi-slot batch, `2.5 s` can elapse mid-kernel, tearing down Metal/CUDA contexts mid-flight — a known root cause of wedged GPU queues (`localPsionic.ts#L942`) and Linux driver page faults (`gotchas.md`).
5. **Post-Load Qualification (`qualify.coax`) Stops at Short Context (`P1`–`P6`):**
   - `psionic/lib/qwen4/qualify.coax` verifies `ready_plain`, `tool_call_emit`, `tool_roundtrip`, `thinking_hygiene`, `vision_mmproj`, and short-context `throughput_receipt`, **but** neither `qualify.coax` nor `packages/agent/src/sidecars/modelQualification.ts` runs an exact multi-needle retrieval check at `~50%` and `~85–100%` of the advertised context window (`32K`–`256K`) or a concurrent `N x full_ctx` soak testing QSA KV + GDN state + DFlash2 scratch together.
6. **Missing Upfront Ceiling Probe, Persistent Kernel Cache Keying & Labelled Fast-Prefill Profile:**
   - Neither `psionic-qwen4-serve` nor `Psionic Code` measures live device-copy GB/s and sustained GEMM TFLOPS (`4096^3` vs. `8192^3`) to report `% of practical ceiling`.
   - Persistent NVRTC/Metal/PJRT binary cache authentication (`psionic/docs/serving/performance.md#L215`) and single-thread compile throttling under low host RAM remain unshipped across cold updates.
   - Compute-bound long-repo prefills in `Psionic Code` always run exact-profile projections even when the user would gladly opt into a labelled, `QzCard`-isolated Hadamard `INT8`/`FP8` prefill (`~1.89x` faster) with bit-exact decode.

---

## Part IV — Prioritized Adaptation Plan (`SYB-01`–`SYB-10`)

### Tier `P0` — Measurement Truth, Physics Ceilings & Sound Speculation

#### `SYB-01` ([`psionic#1282`](https://github.com/OpenAgentsInc/psionic/issues/1282)) — `#authority` Roofline & Measured Ceiling Calculator (`psionic/lib/roofline-ceiling.coax` + `--probe-roofline` + `/rsi` `THEORY.md`)
- **Target:** `psionic/lib/roofline-ceiling.coax`, `psionic/platform/{qwen4-serve.c,inkling-serve.c}`, `apps/psionic-code/src/chat/rsiMode.ts`.
- **Adaptation:**
  1. Author `#authority` `psionic/lib/roofline-ceiling.coax` (`0` surviving mutants) computing closed-form practical ceilings from checkpoint tensor byte sizes (never `params * bits`):
     - **Decode (`c1` & `cN`):**
       $$\text{verify\_bytes}(k, N) = B_{\text{dense}} + B_{\text{lm\_head}} + B_{\text{experts}} \cdot \left(1 - \left(1 - \frac{\text{top\_k}}{E}\right)^{(k+1)N}\right) + N \cdot \left(B_{\text{kv/tok}} \cdot \text{ctx} + 2 B_{\text{gdn\_state}}\right)$$
       plus $N \cdot B_{\text{draft}}(k)$, divided by $a(k) \cdot N$ and *measured* device-copy bandwidth.
     - **Prefill (`L`):** $0.5 \times \text{measured\_peak\_flops}(8192^3)$ divided by per-token linear + QSA causal attention + `WY-64` GDN FLOPs.
     - **KV / Hybrid Slot Ceiling:** max concurrent full-context streams under `memory-budget.coax` / `metal-guard.coax` caps.
  2. Add `psionic-qwen4-serve --probe-roofline` (`1 GiB` device-to-device copy + `4096^3` and `8192^3` FP16/BF16 GEMMs capturing thermal/clock drop) and expose `ceiling_c1_tok_s`, `ceiling_prefill_tok_s`, and `pct_of_ceiling` in `/server_info`.
  3. Require `rsiMode.ts` (when targeting inference speed) to materialize `THEORY.md` before Shift 1 and immediately flag user stretch goals that exceed `100%` of the physics ceiling.

#### `SYB-02` ([`openagents#14880`](https://github.com/OpenAgentsInc/openagents/issues/14880)) — Noise-Controlled `bench-pq4a-tps.ts` & `bench.coax` (`ctl -> cand -> ctl`, Medians, Cold Prefill, `LOOP` & Power Guards)
- **Target:** `apps/psionic-code/scripts/bench-pq4a-tps.ts`, `psionic/lib/bench.coax`, `apps/psionic-code/src/chat/rsiMode.ts`.
- **Adaptation:**
  1. Replace chunk-averaged `decodeTokPerSec` with authoritative `(usage.outputTokens - 1) / ((tLastTokenMs - tFirstTokenMs) / 1000)` from server `usage` stats; compute `cN` aggregate throughput strictly as `sum(completion_tokens) / (max(t_end) - min(t_start))`.
  2. Default to `--reps 6` over the seeded prompt panel using **medians** (`P50`) rather than single-run means, discarding the post-boot warm-up request.
  3. Add an `--interleave ctl,cand,ctl` runner (acquiring `/tmp/psionic-metal-heavy.lock` / `flock` so only one GPU job runs at a time) and extend `bench.coax` (`bn_promote_interleaved`) so a candidate promotes **only** if `median(cand) > max(median(ctl_pre), median(ctl_post))` on the primary metric and regresses no secondary metric by `> 3%`.
  4. Add Cold Unique Prefill probes (`4K`, `32K`, and optional `--long 131072` / `262144` sized via the real Qwen4 tokenizer with a `[doc seed-ns]` cache-busting header) reported separately from warm `prewarmPrefix()` multi-turn cases.
  5. Add 8-gram shingle repetition detection (`> 50%` repeated 8-grams over `> 50` words -> `LOOP`, `scoreBps = 0`) and AC-power / thermal-state checks (`pmset -g batt` + `ProcessInfo` thermal state on macOS; `/sys/class/power_supply/*/online` + GPU busy/clocks on Linux), voiding runs where power/thermal state degrades mid-run.

#### `SYB-03` ([`psionic#1283`](https://github.com/OpenAgentsInc/psionic/issues/1283)) — Type-Separated Draft-Only `dvocab` (`>= 98.5%` Coverage) + Full-Vocab GPU Target Verification & Sampling
- **Target:** `psionic/lib/qwen4/{dflash.coax,mtp.coax}`, `psionic/platform/{qwen4-metal.c,qwen4-cuda.c}`, `psionic/tools/`.
- **Adaptation:**
  1. Enforce a compile-time and `#authority` separation between `DraftVocabHead` (`32K–49K` rows, bound **exclusively** to `DFlash2` / `MTP` draft proposals) and `TargetLmHead` (`248,320` rows, **unconditionally** bound to `T=1` decode and `T=k+1` speculative verification). Delete or hard-refuse any runtime flag that routes target verification or greedy/temperature sampling through a truncated vocabulary (`0` possibility of `RC-06`-class token amputation).
  2. Rebuild `draft_vocab_ids` against OpenAgents' ATIF coding + tool-call + Coax/TypeScript corpus (`Bash`, `Glob`, `Read`, `Edit`, XML `<tool_call>` delimiters, Markdown fences) with a build-time check requiring **`>= 98.5%` token-hit coverage** while staying `<= 96 MB` inside Apple Silicon SLC / GPU L2.
  3. Move Metal 4 / CUDA target sampling (`temperature == 0` argmax and `temperature > 0` Gumbel-max / staged top-k) entirely onto the GPU, eliminating `qwen4-metal.c`'s `logits_mode == 1` synchronous `248,320`-float CPU scan.

---

### Tier `P1` — Adaptive Runtime Levers, Long-Context Qualification & Sidecar Hygiene

#### `SYB-04` ([`psionic#1284`](https://github.com/OpenAgentsInc/psionic/issues/1284)) — Online 2D `k(N, ctx)` Speculative Depth Controller & Decode-Style Verify Attention
- **Target:** `psionic/lib/draft-length.coax`, `psionic/platform/{qwen4-serve.c,qwen4-metal.c,qwen4-cuda.c,deepseek-serve.cc}`, `apps/psionic-code/src/chat/localPsionic.ts`.
- **Adaptation:**
  1. Wire `draft-length.coax` (`dl_choose` maximizing $E(k) / c(k)$ with shortest-$k$ tie-break and `dl_never` early exit) into `qwen4-serve.c` indexed by `(active_slots_bucket, ctx_len_bucket)` (`< 16K`, `16K–64K`, `64K–128K`, `> 128K`).
  2. When `dl_choose` selects `k == 0` (e.g., high concurrency `N >= 4`, `>= 128K` context on bandwidth-limited UMA, or low-acceptance hard reasoning), skip `DFlash2` / `blk.40` forward and state commit **completely** (`0.0 ms` drafter tax).
  3. Ensure `T = 2..8` verify queries always dispatch to the multi-query decode-style sparse/flash attention kernel (`q4k_qsa_decode_mq`) rather than falling into prefill attention where step latency scales linearly with context.

#### `SYB-05` ([`psionic#1285`](https://github.com/OpenAgentsInc/psionic/issues/1285)) — Long-Context Exact-Needle Gate (`P7`) & Concurrent `N x ctx` Full-State Soak (`P8`)
- **Target:** `psionic/lib/qwen4/qualify.coax`, `psionic/platform/qwen4-serve.c`, `packages/agent/src/sidecars/{modelQualification.ts,hardwarePolicy.ts}`.
- **Adaptation:**
  1. Extend `qualify.coax` beyond `P1`–`P6` with an opt-in `--qualify-full-ctx` tier:
     - **`P7 long_context_needle`:** Deterministic SplitMix64 filler documents at `50%` and `85%` (plus `~98%` on release gates) of `max_ctx` containing `3` spread 8-char retrieval codes that must be returned verbatim with `0` `<think>` or GDN state corruption (`!!!` canary check).
     - **`P8 concurrent_full_kv_soak`:** When `--max-slots N > 1`, run `N` simultaneous long-context requests (`N x max_ctx_per_slot`), proving `N/N` exact needle hits, zero GDN slot starvation, and peak memory strictly below the admitted `memory-budget.coax` / `metal-guard.coax` cap.
  2. Require `P7` + `P8` receipts before `hardwarePolicy.ts` promotes any new `(hardware_tier, quant, max_ctx, max_slots)` preset to default in `Psionic Code` or Desktop.

#### `SYB-06` ([`openagents#14881`](https://github.com/OpenAgentsInc/openagents/issues/14881)) — Graceful `POST /v1/abort` + Drain Before Sidecar Stop & Self-Reported UMA Residency
- **Target:** `psionic/platform/{qwen4-serve.c,inkling-serve.c,deepseek-serve.cc}`, `apps/psionic-code/src/chat/localPsionic.ts`, `packages/agent/src/sidecars/HttpSidecarSupervisor.ts`.
- **Adaptation:**
  1. Expose `POST /v1/abort` (`{"abort_all": true}`, loopback-authenticated) on `psionic-*-serve`, triggering `qwen4-serve.c`'s existing `ps_batch_abort_request` + `QWEN4_PREFILL_ABORTED` chunk-boundary cancellation and returning `{"aborted": k, "in_flight": 0}` once the active GPU pass completes.
  2. Update `localPsionic.ts` (`stopExistingOnPort`) and `HttpSidecarSupervisor.ts` to execute `POST /v1/abort` -> poll `/health` until `in_flight == 0` (up to `10 s` bounded deadline) -> `SIGTERM` -> `SIGKILL` only as a last resort, eliminating mid-prefill GPU page faults and wedged Metal/CUDA command queues.
  3. Surface **in-process** unified-memory driver residency directly in `/server_info` (`gpu_resident_bytes` + `host_anon_bytes` + `peak_footprint_bytes`, read by the server process itself via `MTLDevice.currentAllocatedSize` / `task_vm_info` on macOS and `/proc/self/fdinfo` `drm-resident-*` + `/proc/self/statm` on Linux UMA / `GB10`) — achieving Sybil's `mem.sh` accuracy **without requiring `sudo`**.

#### `SYB-07` ([`psionic#1286`](https://github.com/OpenAgentsInc/psionic/issues/1286)) — Identity-Keyed Persistent Kernel Caches & Low-RAM Single-Worker Compile Guard
- **Target:** `psionic/lib/cache-security.coax`, `psionic/platform/{cuda-host.c,metal-host.m,tpu-host.c}`.
- **Adaptation:**
  1. Persist compiled CUDA cubins, Metal `MTLBinaryArchive` pipelines, and serialized PJRT XLA executables under `~/.openagents/cache/psionic-kernels/` keyed by `SHA256(coax_rev || kernel_src || arch || driver_ver || compile_flags)` and verified via `cache-security.coax` before load (`-50%` to `-70%` warm-restart time).
  2. Automatically cap JIT/shader compile concurrency to `1` worker thread whenever `memory-budget.coax` reports `< 8 GiB` free host RAM headroom (`~6 GiB` transient compile-worker savings).

#### `SYB-08` ([`psionic#1287`](https://github.com/OpenAgentsInc/psionic/issues/1287)) — Opt-In Labelled Lossy Hadamard `INT8`/`FP8` Prefill Profile (`"workstation-lossy-prefill-int8"`)
- **Target:** `psionic/lib/qwen4/{quant-recipe,qualify,kernels*}.coax`, `psionic/platform/{qwen4-metal.c,qwen4-cuda.c}`.
- **Adaptation:**
  1. Following `Maya-S`'s strict `QzCard` namespace isolation (`psionic/INVARIANTS.md` §1), add an explicitly labelled `--prefill-profile fast-int8` mode (`"workstation-lossy-prefill-int8"`, never silent on `"exact-qualification"`) that runs compute-bound prefill linear projections in Hadamard-rotated per-row `INT8`/`FP8` while keeping `T=1..8` decode/verify weights and reductions 100% unchanged.
  2. Gate admission on `mean_kl <= 0.02` vs. exact prefill, `>= 97%` top-1 token agreement, `100%` `P2`/`P3` tool-call parity, and `100%` `P7` long-context needle retrieval.

---

### Tier `P2` — Autonomous Inference Hill-Climb Skill & Release Reproducibility

#### `SYB-09` ([`openagents#14882`](https://github.com/OpenAgentsInc/openagents/issues/14882)) — OpenAgents-Native `psionic-inference-hillclimb` Skill & `PLAN.md` Negative-Result Ledger
- **Target:** `.agents/skills/psionic-inference-hillclimb/SKILL.md`, `apps/psionic-code/src/chat/rsiMode.ts`.
- **Adaptation:**
  1. Create `.agents/skills/psionic-inference-hillclimb/SKILL.md` (mirroring `.agents/skills/psionic-code-tbench-hillclimb/SKILL.md` for Terminal-Bench) encoding:
     - `THEORY.md` (`--probe-roofline`) -> `PLAN.md` (mandatory negative-result log so agents never re-try rejected kernel fusions or register-spilling prefetches) -> `ledger.jsonl` (`ctl -> cand -> ctl`) -> 3-strike plateau rule.
     - **4-level lossless kernel gate** before any custom Metal/CUDA/StableHLO kernel promotion: `(1) weights bit-identical -> (2) per-layer output vs fp64 across every served row count M -> (3) graph/ICB replay vs eager -> (4) full-model KL & greedy equivalence` (comparing logits at first divergence so `< 0.02 nat` top-2 ties are distinguished from real bugs).
     - **OpenAgents hardware isolation (`#14680`, `#14688`):** strict ban on touching `10-prod-lock.conf` production TEE/TPU units; CUDA hill-climbs run exclusively on `psionic-rtx6000-pylon` or ephemeral Flex-Start bench VMs, and macOS runs serialize through `/tmp/psionic-metal-heavy.lock`.

#### `SYB-10` ([`psionic#1288`](https://github.com/OpenAgentsInc/psionic/issues/1288)) — Clean-Pin Rebuild A/B Parity Gate & Dual-Harness Receipt Labelling
- **Target:** `psionic/platform/coax-notes-gate.sh`, `apps/desktop/script/stage-psionic.ts`, `docs/psionic/benchmarks/`.
- **Adaptation:**
  1. Before promoting any `psionic-sidecar-<ver>-<platform>.tar.gz` release, run an automated back-to-back interleaved `ctl -> cand -> ctl` benchmark proving the clean-checkout pinned release tarball matches the winning hill-climb binary within noise, and mechanically diff the benchmarked flags against `localPsionic.ts`'s `optimal` launch plan.
  2. Stamp release receipts with **both** `qualify_gate_tok_s` (`thinking: on`, first `30 s`, `P1`–`P8`) and `hillclimb_median_tok_s` (`thinking: off`, 6-prompt panel, `>= 6`-rep median, temperature) so gate floors and peak hill-climb medians are never conflated in docs or UI.

---

## Part V — Explicit Non-Goals (What NOT to Copy from Sybil)

1. **Do NOT adopt Python/Docker serving engines (`vLLM`, `SGLang`, `TabbyAPI`, `ExLlama`) in OpenAgents products:** Sybil's skill assumes tuning third-party Python containers via launch flags and monkey-patch plugins. OpenAgents keeps 100% of shipped inference, scheduling, and admission in pure Coax + thin C11/Metal 4/CUDA/PJRT hosts (`zero` Python runtime dependencies). External engines are used strictly as benchmark baselines on isolated bench hosts.
2. **Do NOT invoke `sudo` shell probes (`sudo -n bash mem.sh`) from `Psionic Code` or Desktop:** Reading `/proc/self/fdinfo` and Metal `MTLDevice` counters *inside* the `psionic-*-serve` sidecar process (same UID) gives exact unified-memory driver residency with zero privilege escalation or password files.
3. **Do NOT silently mutate host OS power profiles:** Instead of running privileged `powerprofilesctl` / `cpupower` mutations behind the user's back, `bench-pq4a-tps.ts` and `psionic-*-serve` should *observe* AC/battery and thermal state (`pmset -g batt`, sysfs, GPU clocks), record them in `ledger.jsonl`, and refuse or flag (`ON_BATTERY`, `THERMAL_THROTTLE`) degraded hill-climb runs cleanly.
4. **Do NOT restart or hill-climb live production TEE/TPU units (`#14680`):** Sybil's `PROMPT.md` restarts a single target server in place. In OpenAgents, `oa-conf-h100-us-2`, `oa-conf-h100-2`, `oa-conf-g4-us-1`, and `oa-serve-us` enforce `RefuseManualStop=yes` (`10-prod-lock.conf`); cloud hill-climbs run on `psionic-rtx6000-pylon` or ephemeral bench VMs and roll out solely via `scripts/deploy-psionic-conf.sh`.

---

## Recommended Execution Order

| ID | Issue | Priority | Repo Scope | Deliverable | Primary Verification Gate |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **`SYB-01`** | [`psionic#1282`](https://github.com/OpenAgentsInc/psionic/issues/1282) | `P0` | `psionic` + `openagents` | `#authority` `roofline-ceiling.coax` + `--probe-roofline` + `/rsi` `THEORY.md` | `coax test` + `0` mutants on `roofline-ceiling.coax`; live `--probe-roofline` JSON |
| **`SYB-02`** | [`#14880`](https://github.com/OpenAgentsInc/openagents/issues/14880) | `P0` | `openagents` + `psionic` | `bench-pq4a-tps.ts` & `bench.coax` `ctl/cand/ctl` medians, cold prefill, `LOOP` & AC guard | Paired unit/PBT tests + live `:8093` interleaved `ctl -> cand -> ctl` receipt |
| **`SYB-03`** | [`psionic#1283`](https://github.com/OpenAgentsInc/psionic/issues/1283) | `P0` | `psionic` | Draft-only `dvocab` (`>= 98.5%` ATIF coverage) + full-vocab GPU target verify/sample | `0`-ULP greedy parity vs unpruned `T=1` + `Bash`/`Glob` canary check + Metal GPU argmax |
| **`SYB-04`** | [`psionic#1284`](https://github.com/OpenAgentsInc/psionic/issues/1284) | `P1` | `psionic` + `openagents` | Online `k(N, ctx)` controller (`draft-length.coax` -> `qwen4-serve.c`) + `k=0` zero-tax bypass | Measured `tok/s` across `ctx = {4K, 32K, 128K, 256K}` & `N = {1, 4}` |
| **`SYB-05`** | [`psionic#1285`](https://github.com/OpenAgentsInc/psionic/issues/1285) | `P1` | `psionic` + `openagents` | `P7` (`50%/85%` exact 3-needle) + `P8` (`N x ctx` concurrent soak) in `qualify.coax` | `coax mutate` on `qualify.coax` + live `128K/256K` `3/3` needle & soak receipt |
| **`SYB-06`** | [`#14881`](https://github.com/OpenAgentsInc/openagents/issues/14881) | `P1` | `psionic` + `openagents` | `POST /v1/abort` + active-batch drain in `localPsionic.ts` + self-reported UMA residency | Mid-`32K`-prefill abort/restart test (`0` GPU faults) + `/server_info` residency check |
| **`SYB-07`** | [`psionic#1286`](https://github.com/OpenAgentsInc/psionic/issues/1286) | `P1` | `psionic` | SHA-256 persistent NVRTC/Metal/PJRT binary caches + `1`-thread low-RAM compile throttle | Cold vs warm restart timing (`>= 50%` faster) + `< 8 GiB` host RAM cap test |
| **`SYB-08`** | [`psionic#1287`](https://github.com/OpenAgentsInc/psionic/issues/1287) | `P1` | `psionic` | Opt-in `"workstation-lossy-prefill-int8"` Hadamard prefill profile (`QzCard`-isolated) | `mean_kl <= 0.02`, `100%` tool & `P7` needle parity, bit-exact decode |
| **`SYB-09`** | [`#14882`](https://github.com/OpenAgentsInc/openagents/issues/14882) | `P2` | `openagents` | `.agents/skills/psionic-inference-hillclimb/SKILL.md` + `rsiMode.ts` `psionic_inference` | Doctest / skill lint + end-to-end local `/rsi` shift writing `THEORY.md` & `PLAN.md` |
| **`SYB-10`** | [`psionic#1288`](https://github.com/OpenAgentsInc/psionic/issues/1288) | `P2` | `psionic` + `openagents` | Clean-pin rebuild A/B parity gate & dual-harness (`qualify` vs `hillclimb`) receipt schema | Clean release build within `<= 3%` of hill-climb winner on interleaved controls |
