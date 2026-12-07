# Agent Q — Terminal-Bench 4.1 (`v4.1.0`) Live Hillclimbing Scorecard

**Protocol & Statistical Gates:** [`../TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../TERMINAL_BENCH_HILLCLIMBING_SPEC.md)  
**Sealed Ch 247 Task Splits:** [`../splits/tb41-splits.json`](../splits/tb41-splits.json) (`4070d6cef56a7d20cb5dc98d5e10ada88a6b9440`, `51` TB 4.1 tasks: `24` Dev, `15` Confirm, `12` Vault + `12` TB2 Dev Anchor, `10` TB2 Vault)  
**Machine-Readable Receipts:** [`experiment_ledger.jsonl`](experiment_ledger.jsonl)  
**Distilled Laws & Dead Ends:** [`../lessons/tbench-lessons-log.md`](../lessons/tbench-lessons-log.md)

> **Blind Split Anti-Spoiler Rule:** Never record per-task pass/fail rows or task-specific commentary for **`tb41_confirm`** (`15` tasks) or **`tb41_vault`** (`12` tasks) in this file—report only aggregate split & domain-level pass rates so blind promotion and milestone splits remain unspoiled across all future agent shifts.

---

## 1. Champion Progression Table

| Gen | Date (UTC) | Champion Commit | Hardware Tier | `TB41-Dev` (`Pass@1`, `24`) | `TB41-Confirm` (`Pass@1` / `Pass@3`, `15 × 3`) | `TB2-Anchor` (`Pass@1`, `12`) | `Infra / GPU-Skip` | Mean `Turns` | Mean `T_agent` | Mean `T_setup` | `Calib (%)` | `Cost ($)` | $\mathcal{L}(\pi)$ | Key Promoted Delta & Lesson |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Q6.6 Anchor** | `2026-12-06` | `12caf8df99` (`v1.0.0-rc11`) | `m5max-128gb-metal4` | *Pending full 24-task sweep* | *Pending Judge sweep* | `25/25` (`100%` Q6 Docker-25) | `0` | `2.08` *(Q6-25)* | `12.85s` *(Q6-25)* | `15.24s` | `100%` | `$0.00` | `16,050` | Shipped `/tbench` container router, Step-0 + `Olmicro`, `QSymbolicStateLedger`, Class-E Seam-2 `<exec_call>`, and sealed `v4.1.0` splits (`LAW-TB-001`–`007`). |
| **Champion #0** | `2026-12-07` | `2223647657` (`psionic 9b990411`) | `rtx4080-16gb-cuda-iq2xs-mtp4` | `0 / 23` (`0.0%`) | `0 / 13` (`0.0%` / `0.0%`, `13 × 3` active) | `4 / 12` (`33.3%`) | `2 compose-skip` *(Confirm)* / `1 gpu-skip` (`math-eval-grader`) | `26.57` *(Dev)* / `11.67` *(Confirm)* / `25.67` *(TB2)* | `232.00s` *(Dev)* / `152.19s` *(Confirm)* / `173.27s` *(TB2)* | `3.05s` *(Dev)* / `3.46s` *(Confirm)* / `0.27s` *(TB2)* | `100%` | `$0.00` | `1,011,600` *(Dev)* / `1,007,600` *(Confirm)* | Day-Zero calibrated (`36/36` `Null=0.0`, `Oracle=1.0`, `5/5` wire assertions, `0` `Snapshot B` invalidations); held Champion crown after Cycle 3 (`L3` container spine: `+33.3 pp` on `TB2-Anchor`, `-41.7 pp` leave-one-out ablation) was quarantined at Rung 3 Gate 1 (`DEAD-TB-008`). |

> **Single-GPU 16 GB VRAM Co-Residency Policy (`coderos-4080`):** `psionic-qwen4-serve` (`--ctx-size 262144 --draft-k 4`, `Qwen4-35B-A3B-UD-IQ2_XS` + `mtp-Q4_0`) occupies `13,252 MiB / 16,376 MiB` VRAM (`3,124 MiB` free). `math-eval-grader` (`gpus = 1`, `gpu_types = ["H100"]`, `Qwen2.5-Math-1.5B` `fp16` `~3.7 GiB` VRAM) is calibrated for `Null = 0.0` without GPU passthrough and explicitly recorded as `skipped_gpu_vram_contention` (`1 gpu-skip`, denominator `23` on `tb41_dev`, `0` GPU tasks in `tb41_confirm`) so CUDA OOM never crashes `psionic-qwen4-serve` or conflates hardware capacity with `agent_failure`.

---

## 2. `TB41-Dev` (`24` Tasks) Domain Breakdown Template

Update this breakdown whenever a new Champion promotes on Rung 3:

| Domain | `tb41_dev` Tasks | Current Champion `Pass@1` | Top Remaining Failure Class (`F1`–`F10`) | Active Claim / Next Hypothesis |
| :--- | :---: | :---: | :---: | :--- |
| **Software** | `8` | `0 / 8` (`0.0%`) | `F8_THINKING_TIMEOUT_BURN` / `F4_TOOL_GRAMMAR_TRUNC` | Cycle 4 (`L1`: fix `thinkingCap.ts` premature `finish_reason="stop"` cancel + `agentQProviderPlugin.ts:996` `cappedAttemptBySession` sync wipe + post-`</think>` prose cap), then re-layer `L3` container spine (`DEAD-TB-008`) |
| **Science** | `4` | `0 / 4` (`0.0%`) | `F8_THINKING_TIMEOUT_BURN` | Cycle 4 (`L1` `thinkingCap.ts` carry-forward & subword-aligned cap) |
| **Operations** | `4` | `0 / 4` (`0.0%`) | `F8_THINKING_TIMEOUT_BURN` / `F4_TOOL_GRAMMAR_TRUNC` | Cycle 4 (`L1` post-`</think>` deliberation cap) + `L3` container spine |
| **Security** | `3` | `0 / 3` (`0.0%`) | `F8_THINKING_TIMEOUT_BURN` | Cycle 4 (`L1`: dense cipher/hex `<think>` hit `chars/3.8` `512`-tok cap at `seq 1–4`, `DEAD-TB-008`) |
| **ML** | `2` (`1` `gpus=1`) | `0 / 1` (`0.0%`, `1` `gpu-skip`) | `F4_TOOL_GRAMMAR_TRUNC` | `math-eval-grader` guarded under `single_gpu_16gb_co_residency_guard` |
| **Hardware** | `2` | `0 / 2` (`0.0%`) | `F8_THINKING_TIMEOUT_BURN` | Cycle 4 (`L1` `thinkingCap.ts` `capHits=3` premature stop fix) |
| **Media** | `1` | `0 / 1` (`0.0%`) | `F4_TOOL_GRAMMAR_TRUNC` | Cycle 4 (`L1`) + `L3` binary-safe container `read` |
| **Total `tb41_dev`** | **`24`** (`23` active) | **`0 / 23` (`0.0%`)** | **`F8_THINKING_TIMEOUT_BURN` + `F4`** | **Cycle 4 (`L1` `thinkingCap.ts` + `agentQProviderPlugin.ts`, per `DEAD-TB-008`)** |
