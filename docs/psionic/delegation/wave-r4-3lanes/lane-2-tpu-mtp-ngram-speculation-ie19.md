# Wave R4 · Lane 2 Delegation Brief — Cloud TPU Batch-Adaptive `blk.40` MTP (`K=2..3`) + Zero-Model N-Gram / `<tool_call>` Speculation at `B <= 4` (`psionic#1239` / `IE-19` → Closes Wave 3 Epic `#14653`)

You are **Lane R4-L2** of the 3-lane **Wave R4** push. Your mission is to ship **`IE-19`** ([`OpenAgentsInc/psionic#1239`](https://github.com/OpenAgentsInc/psionic/issues/1239)) on Cloud TPU (`oa-serve-us` `v5litepod-8`), closing **Wave 3 Epic [`openagents#14653`](https://github.com/OpenAgentsInc/openagents/issues/14653)**:
1. **Compiled StableHLO `blk.40` MTP + Target `K+1` Verification Graph at `B = 1, 2, 4` (`qwen4-serve-graph.coax`):** At low concurrency (`B <= 4`), TPU MXU (`128x128` systolic array) is purely HBM-bandwidth bound — verifying `K+1 = 3..4` tokens per slot (`4 * 4 = 16 <= 128` MXU rows!) costs virtually the **exact same HBM weight read time as `1` token**, turning spare MXU FLOPs into `1.7×–2.3×` lower single-stream ITL!
2. **Host-Overlapped Prompt/AST N-Gram Drafter & `<tool_call>` Scaffold Skip (`qwen4-tpu-serve.cc` + `#authority` `qwen4-serve-policy.coax`):** Draft `K=2..3` tokens from prompt/repo suffix N-grams or deterministic `<tool_call>` schema scaffolds at `0` TPU HBM cost when available, falling back to `blk.40` MTP at `B <= 4`, and automatically switching to unspeculated `B = 8..128` high-throughput decode as queue concurrency rises (`B > 4`).

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktree (`OpenAgentsInc/psionic` ONLY — NEVER edit `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-r4-lane2-tpuspec origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/psionic` ONLY):**
  - `psionic/lib/tpu/{qwen4-serve-graph,qwen4-serve-policy}.coax` *(already covered by `check.sh` — **0** `psionic/check.sh` edits!)*
  - `psionic/platform/qwen4-tpu-serve.cc` and `psionic/tests/qwen4_tpu_mtp_test.cc`
  - Do **NOT** edit `qwen4-serve.c` or `qwen4-cuda.c` (`R4-L1`) or `training-window.coax` (`R4-L3`).
- **Hardware & Port Lock:**
  - **Sole Wave R4 owner of `oa-serve-us` (`v5litepod-8`)**. Loopback ports: **`19531–19540` ONLY** · Scratch dir: `/tmp/oa-r4-lane2`.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 1239 -R OpenAgentsInc/psionic`, `psionic/lib/tpu/{qwen4-serve-graph,qwen4-serve-policy}.coax` (including `R2-L1` `G1/G2` prefix + `slot_lora_id` and `R3-L1` `<exec_call>` hooks), and `psionic/lib/qwen4/mtp.coax` first.

### Step 1: `#authority` TPU Speculation Policy & `TP=8` `blk.40` MTP StableHLO Graph
1. Extend `#authority` `qwen4-serve-policy.coax` (`0` surviving mutants via `./coax/bin/coax mutate psionic/lib/tpu/qwen4-serve-policy.coax --changed origin/main`) with `tpu_q4_select_spec_mode(active_slots, ema_accept_rate, has_ngram_hit, has_tool_scaffold)` enforcing:
   - Strict `K = 0` above `B = 4` (protecting `B = 8..128` `$1.64/1M` bulk throughput);
   - Exact rollback of speculative GDN recurrent state (`st_gdn_s_backup` on-chip HBM copy = only `3.75 MiB/chip`!) + QSA KV write pointer (`seq_len += n_accepted`) on partial draft rejection;
   - Exact truncation at `</think>` (`--think-budget`) and `</exec_call>` (`OO-06`) boundaries inside accepted draft spans.
2. Add `TP=8`-sharded `blk.40` MTP head + `B x (K+1)` causal verification mask in `qwen4-serve-graph.coax` (`B in {1, 2, 4}`, `K = 2..3`).

### Step 2: Live Cloud TPU Benchmark, Push & Close `psionic#1239` + Wave 3 Epic `openagents#14653`
1. Verify `qwen4_tpu_mtp_test.cc` locally (`-Wall -Wextra -Werror`) and deploy to `oa-serve-us` (`:8080`), confirming:
   - `100%` greedy token parity (`K=0` vs. `MTP K=2` vs. `N-gram K=3`) across multi-turn coding + `<tool_call>` + `<exec_call>` prompts;
   - `>= 1.6×–2.2×` single-stream `tok/s` boost at `B = 1..4` and **`0%` regression at `B = 32..128`**;
   - `psionic_spec_accept_rate` exported cleanly on `GET /metrics`.
2. Rebase `/Users/christopherdavid/work/psionic-r4-lane2-tpuspec` onto `origin/main`, push `HEAD:main`, close **`OpenAgentsInc/psionic#1239`**, verify `IE-10..IE-12` (`R3-L3`, `R4-L1`) are closed and close **Wave 3 Epic `OpenAgentsInc/openagents#14653`**, and clean up.
