# Wave R3 · Lane 3 Delegation Brief — `DFlash2` `B=8` Parallel Block Drafter with Warp-Ballot `T=1..8` MoE Expert Dedup & EAGLE-3 Head-to-Head (`psionic#1236` / `IE-12`)

You are **Lane R3-L3** of the 3-lane **Wave R3** push. Your mission is to ship **`IE-12`** ([`OpenAgentsInc/psionic#1236`](https://github.com/OpenAgentsInc/psionic/issues/1236), under Wave 3 Epic [`openagents#14653`](https://github.com/OpenAgentsInc/openagents/issues/14653)):
1. **GPU `DFlash2` `B=8` Parallel Block-Diffusion Drafter (`psionic/platform/psionic-dflash2.{h,c}` reusing `#authority` `psionic/lib/qwen4/dflash.coax`):** Execute all `7` draft mask slots (`B=8` block) in a single parallel 5-layer forward pass (`H=2048, L=5, I=6144, taps=[20,24,28,32,36], sliding_window=2048, 2-tap dynamic grouped conv, 512-tok out-of-draft-vocab identifier supplement, rank-256 bilinear top-16 selector`)!
2. **Warp-Ballot `T=1..8` Target MoE Expert Deduplication:** During `B=8` target-model verification (`8` tokens × top-`8` = up to `64` expert assignments across `512` experts), coalesce duplicate expert IDs via `__ballot_sync` / shared-memory bitmask (`512 bits = 16 × u32`!) so shared experts activated by consecutive coding tokens load weights **once** instead of `2×–8×`!
3. **Rigorous Head-to-Head vs. Native `blk.40` MTP (`K=2..3`) & EAGLE-3 (`dflash2-vs-eagle3-h2h.md`):** Measure real wall-clock `tok/s`, mean accepted length `tau`, and draft overhead `ms` across coding (`Agent Q` TypeScript/Coax diffs), math (`GPQA`), and chat at concurrency `C = 1, 2, 4, 8` on H100 `oa-conf-h100-us-1`.

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktree (`OpenAgentsInc/psionic` ONLY — NEVER edit `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r3-lane3-dflash2 origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/psionic` ONLY — ZERO `qwen4-cuda.c` / `qwen4-serve.c` / `check.sh` EDITS!):**
  - `psionic/lib/qwen4/dflash.coax` *(already registered in `psionic/check.sh`!)*
  - New standalone `psionic/platform/{psionic-dflash2.h,psionic-dflash2.c,dflash2-bench.c,dflash2-cuda-build.sh}` (links `qwen4-cuda` read-only via `qwen4-engine.h` / exported target verification entrypoints; Wave R4 Lane `R4-L1` wires `--drafter dflash2` into `qwen4-serve.c` so `R3-L1`, `R3-L2`, and `R3-L3` have **0% file overlap**!)
  - `psionic/docs/serving/dflash2-vs-eagle3-h2h.md`
- **Hardware & Port Lock:**
  - **Sole Wave R3 owner of Confidential H100 `oa-conf-h100-us-1` (`sm_90a`)** (always keep/restore production `:8093/health 200`). Loopback ports: **`19621–19630` ONLY** · Scratch dir: `/tmp/oa-r3-lane3`.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 1236 -R OpenAgentsInc/psionic`, `psionic/lib/qwen4/{dflash,mtp}.coax`, and `psionic/platform/qwen4-cuda.c` first.

### Step 1: `#authority` `dflash.coax` Warp-Ballot Dedup Oracle & Standalone CUDA `psionic-dflash2.{h,c}`
1. Extend `#authority` `psionic/lib/qwen4/dflash.coax` (`0` surviving mutants via `./coax/bin/coax mutate psionic/lib/qwen4/dflash.coax --changed origin/main`) with the exact `512`-bit expert bitmask deduplication & token-gather mapping invariant (`unique_experts <= min(512, B * top_k)`, bit-exact output vs. un-deduplicated `B=8` MoE sweep).
2. Implement `psionic-dflash2.{h,c}` (safetensors/GGUF loader for `RadixArk/Qwen4-35B-A3B-Dflash2`, CUDA-Graph-captured 5-layer `B=8` block drafter, `512`-token identifier supplement ring for TypeScript/Coax repo identifiers, bilinear `top-16` selector, and lossless greedy + temperature rejection-sampling verifier).

### Step 2: Live H100 Benchmark vs. MTP (`K=2..3`) & EAGLE-3 (`dflash2-vs-eagle3-h2h.md`)
1. Run `dflash2-bench` on `oa-conf-h100-us-1` across `N >= 30` prompts (`Code/TS+Coax`, `STEM/GPQA`, `General Chat`) at `C = 1, 2, 4, 8`:
   - Verify **bit-exact greedy token equality** (`100%` match over `512` generated tokens) between unspeculated `T=1`, `MTP K=2`, and `DFlash2 B=8`.
   - Record `tau` (mean accepted tokens/step), unique-expert dedup ratio (`e.g. 64 -> ~26–34` unique experts on code!), draft latency (`ms`), target `B=8` verify latency (`ms`), and net `tok/s` crossover vs. `MTP` and `EAGLE-3`, documenting exact crossover thresholds (`C_max`) for `R4-L1`'s `K(C, accept_rate)` controller.

### Step 3: Push & Close `psionic#1236`
1. Confirm `oa-conf-h100-us-1` `:8093/health` returns `200 OK`, rebase `/Users/christopherdavid/work/psionic-r3-lane3-dflash2` onto `origin/main`, push `HEAD:main`, close `OpenAgentsInc/psionic#1236` (checking off `IE-12` in `openagents#14653` & `#14655`), and remove `/Users/christopherdavid/work/psionic-r3-lane3-dflash2` + `/tmp/oa-r3-lane3`.
