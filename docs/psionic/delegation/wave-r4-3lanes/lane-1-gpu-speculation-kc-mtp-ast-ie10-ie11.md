# Wave R4 · Lane 1 Delegation Brief — GPU Batch-Adaptive `K(C, accept_rate)` Controller, Multi-Slot MTP (`C=2..4`), Workspace AST/N-Gram Drafter & `<tool_call>` Skip (`psionic#1234` + `psionic#1235`)

You are **Lane R4-L1** of the 3-lane **Wave R4** push. Both `IE-10` and `IE-11` govern the GPU speculative decode loop in `qwen4-serve.c` / `qwen4-cuda.c`, so you execute them together with zero merge friction:
1. **`IE-10` ([`OpenAgentsInc/psionic#1234`](https://github.com/OpenAgentsInc/psionic/issues/1234)):** Implement `#authority` batch-adaptive speculation `K(C, ema_accept_rate)` (`K=0..7`, auto-selecting between `DFlash2 B=8` from `R3-L3` at `C=1`, multi-slot `blk.40` MTP `K=2..3` at `C=2..4`, and `K=0` dense batched decode when `C > C_cutoff` or `ema_accept_rate < alpha_min` so speculation **never** causes negative speedup!) and extend `qwen4-cuda.c` MTP verification from `C=1` to concurrent multi-slot `C=2..4`.
2. **`IE-11` ([`OpenAgentsInc/psionic#1235`](https://github.com/OpenAgentsInc/psionic/issues/1235)):** Add a zero-VRAM suffix-array / rolling hash **Prompt + Workspace AST N-gram drafter** (`K=4..8` tokens in `< 20 us` CPU/host overlap when editing existing files!) AND **deterministic `<tool_call>` XML/JSON schema scaffolding injection** (`psionic/lib/qwen4/tool-parse.coax`), force-prefilling fixed tool boilerplate (`<tool_call>\n{"name":"...","arguments":{"`) without burning autoregressive decode steps!

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktree (`OpenAgentsInc/psionic` ONLY — NEVER edit `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r4-lane1-gpuspec origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/psionic` ONLY):**
  - `psionic/lib/{spec-control,speculation-gate,draft-length}.coax`, `psionic/lib/qwen4/{mtp,tool-parse}.coax`, and new `#authority` `psionic/lib/qwen4/ngram-ast-draft.coax`
  - `psionic/check.sh` *(sole Wave R4 writer)*
  - `psionic/platform/{qwen4-serve.c,qwen4-cuda.c,qwen4-build.sh,qwen4-cuda-build.sh,psionic-dflash2.h,psionic-dflash2.c}`
  - `psionic/tests/gpu_spec_controller_test.c`
  - Do **NOT** edit `qwen4-tpu-serve.cc` (`R4-L2`) or `training-window.coax` (`R4-L3`).
- **Hardware & Port Lock:**
  - **Sole Wave R4 owner of `oa-conf-h100-us-1` (`sm_90a`) and `g4-standard-48` (`sm_120a`)**. Loopback ports: **`19431–19440` ONLY** · Scratch dir: `/tmp/oa-r4-lane1`.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 1234 -R OpenAgentsInc/psionic`, `timeout 30 gh issue view 1235 -R OpenAgentsInc/psionic`, `psionic/lib/{spec-control,speculation-gate}.coax`, `psionic/lib/qwen4/{mtp,tool-parse,dflash}.coax`, and `psionic/docs/serving/dflash2-vs-eagle3-h2h.md` (`R3-L3`) first.

### Step 1: `#authority` `K(C, accept_rate)` Roofline Selector + N-Gram/AST & `<tool_call>` Policy (`0` Surviving Mutants)
1. Extend `spec-control.coax` + new `#authority` `ngram-ast-draft.coax` (`#test` + `#forall` + `0` surviving mutants):
   - Roofline-aware drafter selection: `(1)` if deterministic `<tool_call>` grammar suffix is uniquely determined by registered tool schema (`tool-parse.coax`), emit exact scaffold tokens (`accept_rate == 1.0`, `0` draft model FLOPs); `(2)` else if suffix N-gram (`n = 3..5`) matches prompt/AST context uniquely, draft `K <= 6` continuation tokens; `(3)` else at `C == 1` with `DFlash2` loaded & `ema_tau >= tau_dflash_min`, run `DFlash2 B=8`; `(4)` else at `C <= 4` & `ema_accept >= alpha_mtp_min`, run multi-slot `blk.40` MTP `K = 1..3`; `(5)` else `K = 0` (`>= 1.00×` throughput floor at high `C`!).
   - Prove `<exec_call>` (`R3-L1`) + speculative verification compose losslessly: if token `j` inside a verified draft block closes `</exec_call>`, truncate accepted tokens strictly at `j` (`0` leaked post-`</exec_call>` hallucinated tokens!).

### Step 2: Multi-Slot `C=2..4` CUDA-Graphed MTP + Live `qwen4-serve.c` Integration
1. Upgrade `qwen4-cuda.c`'s MTP verification path to batch `C = 1..4` active slots (`C * (K + 1)` ragged/blocked tokens) inside captured CUDA Graphs alongside `PsSlotLoraTable` SGMV (`R1-L4`) and `FP8`/`NVFP4` kernels (`R2-L2`, `R3-L2`).
2. Wire `--drafter auto|mtp|dflash2|ngram|off` + Prometheus `psionic_spec_accept_rate{drafter=...}` in `qwen4-serve.c`.

### Step 3: Live H100 & PRO 6000 Verification, Push & Close `psionic#1234` + `psionic#1235`
1. Verify on `oa-conf-h100-us-1` and `g4-standard-48` across `C = 1, 2, 4, 8, 16`:
   - `100%` greedy token parity across all drafter modes;
   - `>= 1.8×–2.6×` speedup on Agent Q file-edit + `<tool_call>` turns at `C = 1..4`, and **`0%` regression (`>= 1.00×` vs. `K=0`) at `C = 8, 16`**!
2. Restore `:8093/health 200`, rebase `/Users/christopherdavid/work/psionic-r4-lane1-gpuspec` onto `origin/main`, push `HEAD:main`, close **both** `psionic#1234` and `psionic#1235` (checking off `IE-10` & `IE-11` in `openagents#14653` & `#14655`), and clean up.
