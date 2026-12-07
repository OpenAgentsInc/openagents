# `q-agentic-pretrain` — Standalone Agent Q Agentic Pre-Training & `AgenticPPL` Lab

Standalone experimental suite implementing **Waves `AP0`–`AP2`** of [`docs/agent-q/AGENTIC_PRETRAINING_SPEC.md`](../../docs/agent-q/AGENTIC_PRETRAINING_SPEC.md), paired with the `#authority` Coax admission & metric contract in [`runtime/agent/q_agentic_bpb.coax`](../../runtime/agent/q_agentic_bpb.coax) (`93` mutants, `0` survivors) and empirical writeup + receipt in [`docs/agent-q/baselines/ap0-ap2-agentic-pretrain-receipt.md`](../../docs/agent-q/baselines/ap0-ap2-agentic-pretrain-receipt.md) ([`JSON`](../../docs/agent-q/baselines/ap0-ap2-agentic-pretrain-receipt.json)).

## What This Project Implements & Verifies End-to-End

1. **Multi-Harness SWE Trace Ingestion + Ch 247 & SWE-bench Decontamination (`src/q_agentic_pretrain/data.py`):**
   - Streams real multi-turn coding trajectories across all 5 harnesses (`claudecode`, `openhands`, `sweagent`, `minisweagent`, `opencode`) from `nvidia/Open-SWE-Traces` (`CC-BY-4.0`) plus native Agent Q XML + Seam-2 Class-E `<exec_call>` micro-repo trajectories (retaining **both `resolved="1"` and `resolved="0"`** runs with explicit `<trajectory_meta resolved="0|1"/>` outcome conditioning).
   - Hard-blocks all `51` `TB 4.1` + `22` `TB 2.0` task slugs (`docs/agent-q/splits/tb41-splits.json`), all `12` `SWE-bench Verified` repositories (both via canonicalized `owner/repo` metadata and 8,000-char prompt scan), and `<｜DSML｜...>` markup leaks, splitting `val_openswe` strictly repo-disjoint from `train`.
   - Annotates every UTF-8 byte into the **9-role loss schedule (`C1`–`C9`)** — separating **in-context copied tool-argument bytes (`C2`)** from **unseen tool-argument bytes (`C1`)** via 6-gram causal prefix matching — and renders paired `[output hidden]` trajectories for contrastive observation-gain scoring.
2. **`CopyTikTok` Byte-Level BPE & Compile-Away `DualSurface` Lexical Sharing (`tokenizer.py`, `model.py`):**
   - Lossless UTF-8 byte-level BPE (`roundtrip_check == 100%`, monotonic `offsets_check == 100%`).
   - Partitions token embeddings and untied `lm_head` into `[0:d/2]` private, `[d/2:3d/4]` lowercase stem, `[3d/4:7d/8]` digit-masked 3-byte prefix, and `[7d/8:d]` digit-masked 3-byte suffix, verifying `fold_surface_()` zero-overhead `.safetensors` compilation (`max_abs_logit_diff < 1e-5`).
3. **Single-Pass `Q-Inkling` (`7M` & `23M` Non-Embed) + `ShardedInklingMuonH` + Shipped `Olmicro-275M` CPT (`model.py`, `optim.py`):**
   - `5:1` SWA / Full causal GQA, `EOS`-isolated 4-tap causal `sconv` (`causal_check < 1e-5` across packed documents), input-conditioned `d_rel=16` relative lag bias, Block Attention Residuals (`stride=2`), Softcapped SwiGLU, `TF-MTP-2`, and `PE-NorMuonH` + `RowEq-AdamH`.
   - Direct PyTorch `safetensors` loader & continual agentic mid-trainer for OpenAgents' local `Olmicro-275M` (`~/.openagents/models/olmicro-275m-base`, mandatory `FP32` Gated DeltaNet recurrent state matching `psionic/lib/olmicro-layer.coax`).
4. **Zero-Docker `q-agentic-eval` (`metrics.py`) + Live 16-Task `pytest` Sandbox Coding Harness (`sandbox_eval.py`):**
   - Measures `Raw Full PPL`, `C9 Stdout BPB`, `AgenticPPL` (`obsgain-easy`, `2.0`-bit byte & range cap), `AgenticBPB` (`bpb_tool_args`), `c2_bpb_full` (`Tool args + 0.1 thinking` BPB), and `Δlog_odds_close` (`</parameter>`, `</tool_call>`), plus live isolated temp-repo `pytest` bug-fixing (`Pass@1`, `finish`-first `k=3` selector, 4-step `(action, observation)` stuck detector, and Menon `+3.0 nat` decode-time closing-bias rescue).

## Quick Start (Isolated `~/.openagents/agentic-pretrain/.venv`)

```sh
# 1. Verify #authority Coax policy & 0 surviving mutants:
./vendor/coax/coax/bin/coax test runtime/agent/q_agentic_bpb.coax --library
./vendor/coax/coax/bin/coax mutate runtime/agent/q_agentic_bpb.coax --changed origin/main --library

# 2. Install standalone package into isolated uv venv (never pollutes repo git tree):
uv venv --python 3.12 ~/.openagents/agentic-pretrain/.venv
uv pip install --python ~/.openagents/agentic-pretrain/.venv/bin/python -e "evals/agentic-pretrain[dev]" pyarrow

# 3. Run anti-cheat & numerical parity unit tests:
~/.openagents/agentic-pretrain/.venv/bin/pytest evals/agentic-pretrain/tests/

# 4. Run < 60s fast smoke OR full 7-arm MPS GPU training + Olmicro CPT + 16-task pytest benchmark
#    (supports --stage {all,train_slice1,train_slice2,eval_only} for < 12-min bounded slices):
~/.openagents/agentic-pretrain/.venv/bin/q-agentic-pretrain --mode smoke
~/.openagents/agentic-pretrain/.venv/bin/q-agentic-pretrain --mode full --stage train_slice1
~/.openagents/agentic-pretrain/.venv/bin/q-agentic-pretrain --mode full --stage train_slice2
~/.openagents/agentic-pretrain/.venv/bin/q-agentic-pretrain --mode full --stage eval_only \
  --receipt-out docs/agent-q/baselines/ap0-ap2-agentic-pretrain-receipt.json
```
