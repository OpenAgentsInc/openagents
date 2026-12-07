# Waves AP0–AP2 — Standalone Agentic Pre-Training, `q-agentic-eval` & `Olmicro-275M` CPT Live Receipt

- **Recorded At:** `2026-12-07T09:20:29Z`
- **Machine-Readable Receipt:** [`ap0-ap2-agentic-pretrain-receipt.json`](ap0-ap2-agentic-pretrain-receipt.json) (`receiptType: "agentic-pretrain-lab-e2e"`)
- **Standalone Project:** [`evals/agentic-pretrain/`](../../../evals/agentic-pretrain/README.md) (`q-agentic-pretrain`)
- **Specification:** [`AGENTIC_PRETRAINING_SPEC.md`](../AGENTIC_PRETRAINING_SPEC.md) · [`swe-pretrain/README.md`](../../research/swe-pretrain/README.md)
- **Hardware & Runtime:** Apple M5 Max (`128 GB` unified RAM, `darwin/arm64`, PyTorch `2.15.0` `mps`, `$0.00` local compute; checkpoints & corpus isolated outside git under `~/.openagents/agentic-pretrain/`)
- **`#authority` Policy & Metric Proof (`runtime/agent/q_agentic_bpb.coax`):** `5/5` `#test` assertions passed; **`93` mutants, `91` killed, `0` survived, `2` marked equivalent** (`./vendor/coax/coax/bin/coax mutate runtime/agent/q_agentic_bpb.coax --changed origin/main --library`)
- **Soundness & Parity Suite (`evals/agentic-pretrain/tests/test_soundness.py`):** **`6/6` passed (`0.90 s`)** — `CopyTikTok` exact UTF-8 round-trip & monotonic byte offsets (`100%`), `DualSurface` `fold_surface_()` equivalence (`0.00e+00` logit diff), `EOS`-isolated `sconv` & packed-doc causality (`0.00e+00` leak), Ch 247 (`73` TB slugs + `12` `SWE-bench Verified` repos + `<｜DSML｜...>` markup) firewall, 5-matmul nilpotent Chunkwise WY vs. sequential FP32 Gated DeltaNet (`< 1e-4`), and left-padded `O(T)` KV + 3-tap `sconv` cached decode parity

---

## 1. Corpus & Byte Physics (`Q-Trace-Mix` Laptop Slice)

`evals/agentic-pretrain/src/q_agentic_pretrain/data.py` streamed multi-turn coding trajectories directly from unauthenticated public `nvidia/Open-SWE-Traces` (`CC-BY-4.0`) across all **5 upstream agent harnesses** (`claudecode`, `openhands`, `sweagent`, `minisweagent`, `opencode`), paired with native Agent Q XML (`<step_zero_briefing>`, `<epoch_ledger>`, `<think>`, `<tool_call>`, Seam-2 `<exec_call>`) trajectories on synthetic Python micro-repositories:

| Metric / Partition | Value | Notes |
| :--- | ---: | :--- |
| **`Open-SWE-Traces` Scanned / Admitted** | `482 / 482` | `234` `resolved="1"` (`48.5%`) + `248` `resolved="0"` (`51.5%`); `0` `SWE-bench` / `TB 4.1` / `DSML` leaks |
| **Protected Slugs / Repos Enforced** | `73` slugs + `12` repos | [`splits/tb41-splits.json`](../splits/tb41-splits.json) (`51` `TB 4.1` + `22` `TB 2.0`) + canonicalized `SWE-bench Verified` repos |
| **`train` Trajectories** | `1,298` (`8.40 MB` UTF-8) | `418` `Open-SWE` + `880` Agent Q XML (`50%` `resolved=1`, `50%` `resolved=0` incomplete diagnostic runs) |
| **`val_openswe` (Repo-Disjoint OOD)** | `64` trajectories | Zero repository overlap with `train_openswe` (`36` multi-turn traces scored with paired `[output hidden]`) |
| **`val_qmicro` (Held-Out Stem Combos)** | `80` trajectories | Disjoint unseen 4-word identifier combinations (`32` multi-turn traces scored) |
| **`CopyTikTok-8K` Tokenizer** | `8,192` tokens | `16` reserved XML control tokens (`IDs 0..16`, closing IDs `10, 12, 14, 16`), `4,966` stems, `2,219` `prefix3`, `1,983` `suffix3` |
| **`Open-SWE` Terminal Stdout Share (`C9`)** | **`62.27%`** | Raw `<tool_response>` observation bytes dominate naive cross-entropy (`58.9%` in upstream `SWE-PreTrain`) |
| **`Open-SWE` Context / Briefing (`C8`)** | **`15.82%`** | User issue & `<step_zero_briefing>` prompt bytes (`loss_mask = 0`) |
| **`Open-SWE` `<think>` Reasoning (`C6`)** | **`10.93%`** | Weighted at `0.20` (`0.10` in `c2_bpb_full`) |
| **`Open-SWE` `<tool_call>` Arguments (`C1+C2`)** | **`5.46%`** | Action-bearing patch, command & path bytes; **`62.49%`** are direct `>= 6`-byte in-session copies (`C2`) |

---

## 2. Training Matrix (`7` From-Scratch `Q-Inkling` Arms + `Olmicro-275M` Continual Pre-Training)

Every `Q-Inkling` arm trained from random initialization for **`440` steps (`2,703,360` packed tokens, `batch=16 × seq_len=384`)** under `ShardedInklingMuonH` (`PE-NorMuonH` 5-step Newton-Schulz on 2D projections + `RowEq-AdamH` on embeddings/head, `5:1` SWA/Full GQA, `EOS`-isolated 4-tap `sconv`, `d_rel=16` lag bias, Block Attention Residuals, `TF-MTP-2`, and per-document RoPE reset at `doc_id` boundaries). `Olmicro-275M-Agentic-CPT` started from `~/.openagents/models/olmicro-275m-base/model.safetensors` (`275M` params, `18` FP32 Gated DeltaNet + `6` NoPE full-attention layers) for `140` steps (`322,560` tokens):

| Model / Knockout Arm | Non-Embed Params | Total Params | Steps (`Tokens`) | Throughput (`tok/s`) | Wall Time (`s`) | Loss (`Start -> End`) | `fold_surface` Max Diff |
| :--- | ---: | ---: | ---: | ---: | ---: | :---: | ---: |
| **`Q-Inkling-23M-Full`** (`DualSurface` + 9-role `C4=1.00`) | `19.69M` | `24.20M` | `440` (`2.70M`) | `13,551.7` | `199.5` | `9.1840 -> 0.7564` | `0.00e+00` |
| **`Q-Inkling-7M-Full`** (`d=256, L=6` micro-scale) | `6.60M` | `9.60M` | `440` (`2.70M`) | `26,450.4` | `102.2` | `9.0829 -> 0.9766` | `0.00e+00` |
| **`Knockout-No-DualSurface`** (standard untied `embed`/`lm_head`) | `19.69M` | `25.98M` (`+1.78M`) | `440` (`2.70M`) | `12,357.2` | `218.8` | `9.1215 -> 0.7747` | `0.00e+00` |
| **`Knockout-Closing-C4-0.05`** (Menon closing-tag trap) | `19.69M` | `24.20M` | `440` (`2.70M`) | `11,553.2` | `234.0` | `9.1352 -> 0.9247` | `0.00e+00` |
| **`Knockout-Uniform-Loss`** (`w=1.0` across all `C1..C9`) | `19.69M` | `24.20M` | `440` (`2.70M`) | `11,226.6` | `240.8` | `9.1181 -> 1.4694` | `0.00e+00` |
| **`Knockout-Resolved1-Only`** (filters out `resolved=0`) | `19.69M` | `24.20M` | `440` (`2.70M`) | `11,672.1` | `231.6` | `9.2023 -> 1.8609` | `0.00e+00` |
| **`Knockout-Plain-Code-Only`** (`0%` agent trajectories) | `19.69M` | `24.20M` | `440` (`2.70M`) | `10,219.9` | `264.5` | `9.1167 -> 2.0575` | `0.00e+00` |
| **`Olmicro-275M-Agentic-CPT`** (FP32 GDN + NoPE CPT) | `~197.9M` | `275.0M` | `140` (`0.32M`) | `4,483.1` | `72.0` | `3.2984 -> 0.7064` | n/a |

---

## 3. Zero-Docker `q-agentic-eval` Results (`val_openswe` Repo-Disjoint OOD & `val_qmicro`)

All 9 models passed all three `#authority` anti-cheat gates (`causal_max_diff == 0.0`, `roundtrip_ok == true`, `offsets_ok == true`):

| Model | `SWE` Raw Full PPL | `SWE` `C9` Stdout BPB | `SWE` **`AgenticPPL`** (`obsgain`) | `SWE` **`AgenticBPB`** (`tool_args`) | `SWE` **`c2_bpb_full`** | `SWE` Closing Log-Odds (`nats`) | `QVal` **`c2_bpb_full`** |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **`Q-Inkling-23M-Full`** | `2.647` | `1.9348` | **`1.537`** | **`0.9742`** | **`0.9741`** | **`+5.438`** | **`0.0173`** |
| **`Q-Inkling-7M-Full`** | `2.933` | `2.0609` | `1.601` | `1.0972` | `1.0975` | `+4.946` | `0.0917` |
| **`Knockout-No-DualSurface`** (`+1.78M` params) | `2.661` | `1.9515` | `1.561` | `0.9746` | `0.9757` | `+6.284` | `0.0206` |
| **`Knockout-Closing-C4-0.05`** | `2.654` | `1.9584` | `1.534` | `0.9796` | `0.9785` | **`+3.205` (`-2.233`)** | `0.0184` |
| **`Knockout-Uniform-Loss`** (`w=1.0`) | **`2.329` (best raw!)** | **`1.6596`** | `1.590` (worse) | `1.0064` (worse) | `0.9964` (worse) | `+5.317` | `0.0185` |
| **`Knockout-Resolved1-Only`** | `2.769` | `2.0450` | `1.563` | `1.0037` | `1.0050` | `+6.601` | `0.0462` |
| **`Knockout-Plain-Code-Only`** | `2.805` | `1.6500` | `1.720` | `1.3815` | `1.3361` | `-11.640` | `1.7354` |
| **`Olmicro-275M-Base`** (Web-Pretrained) | `1.738` | `0.6115` | `1.696` | `0.9944` | `0.9635` | `0.000`* | `0.6392` |
| **`Olmicro-275M-Agentic-CPT`** (`140` steps) | `1.448` | `0.5955` | **`1.207`** | **`0.3549`** | **`0.3683`** | `0.000`* | **`0.0017`** |

*\*Note: `Olmicro-275M`'s frozen `100,352`-token web BPE splits `</parameter>` and `</tool_call>` into multi-token subword sequences rather than single atomic control IDs, so single-token `closing_token_ids` is `()` (`0.000`); its actual multi-token XML closure behavior is measured directly in Section 4 (`unclosed_tool_calls: 644 -> 0`).*

### Spearman Rank Correlation vs. Live Multi-Turn `pytest` `Pass@1` (`n = 9` Models)

| Repo-Disjoint `Open-SWE-Traces` Proxy Metric (`-metric` vs. `Pass@1`) | Spearman $\rho$ | Direction |
| :--- | ---: | :--- |
| **`-Raw Full PPL`** (naive full-sequence perplexity) | **`-0.1667`** | **Inverted (ranks stdout-memorizing models ahead of working agents)** |
| **`-AgenticPPL` (`obsgain-easy`, `2.0`-bit token & range cap)** | **`+0.5167`** | **Correctly aligned (`+0.6834` swing over Raw Full PPL)** |
| **`-AgenticBPB` (`bpb_tool_args`)** | **`+0.3500`** | **Aligned (`+0.5167` swing over Raw Full PPL)** |
| **`-c2_bpb_full` (`Tool args + 0.1 thinking`, cross-tokenizer)** | `+0.0333` | Neutral across heterogeneous tokenizers (`Olmicro` `100K` subwords vs. `CopyTikTok-8K` atomic XML); monotonic (`0.9741 < 0.9964 < 1.0050 < 1.0975 < 1.3361`) within fixed-tokenizer `Q-Inkling` |

---

## 4. Live 16-Task Isolated `pytest` Sandbox Benchmark (`read -> edit -> shell(pytest) -> finish`)

Each task materializes a fresh temporary Python repository (`pkg/<stem>.py` + `tests/test_<stem>.py`) containing a real arithmetic, comparison, or off-by-one bug (`+` vs `-`, `<` vs `<=`, `> 0` vs `>= 0`, `+ 1` vs `- 1`). Models execute real multi-turn `<tool_call>` loops (`max_turns = 5`) using `O(T)` left-padded KV + 3-tap `sconv` cached greedy decoding, guarded by the deterministic **4-step `(action, observation)` stuck detector**. **Tier A (`8` tasks)** uses held-out combinations of in-vocabulary lowercase stems; **Tier B (`8` tasks)** stresses `CamelCase`/`UPPER_CASE` stems (`5` `DualSurface` tasks) plus completely unseen OOD subwords (`3` tasks):

| Arm | `Pass@1` (`16` Tasks) | Tier A (`In-Vocab` Combos) | Tier B (`MixedCase` + Subword OOD) | Unclosed Tool Calls (`Rate`) | Mean Arg Bytes / Call | `4`-Step Stuck Triggers | Eval Wall (`s`) |
| :--- | :---: | :---: | :---: | :---: | ---: | :---: | ---: |
| **`Q-Inkling-23M-Full`** | **`8 / 16` (`50.0%`)** | **`7 / 8` (`87.5%`)** | `1 / 8` (`12.5%`) | **`0` (`0.00%`)** | `59.8` | `0` | **`6.15`** |
| **`Q-Inkling-23M-Full` + `k=3` `finish`-First (`T=0.55`)** | **`8 / 16` (`50.0%`)** *(vs. `5/16` single-sample)* | **`7 / 8`** | `1 / 8` | `0` (`0.00%`) | `59.8` | `0` | `18.4` |
| **`Q-Inkling-7M-Full`** (`6.6M` non-embed) | `7 / 16` (`43.8%`) | `6 / 8` (`75.0%`) | `1 / 8` (`12.5%`) | `6` (`8.96%`) | `51.2` | `0` | `8.47` |
| **`Knockout-No-DualSurface`** (`+1.78M` params) | `9 / 16` (`56.3%`) | `7 / 8` (`87.5%`) | `2 / 8` (`25.0%`) | **`15` (`21.43%`)** | `64.2` | `0` | `11.56` |
| **`Knockout-Closing-C4-0.05`** (Menon trap) | `8 / 16` (`50.0%`) | `7 / 8` (`87.5%`) | `1 / 8` (`12.5%`) | **`4` (`6.15%`)** | **`84.0` (`+40.5%`)** | `0` | `9.51` |
| **`Knockout-Closing-C4-0.05` + `+3.0 nat` Decode Bias** | **`8 / 16` (`50.0%`)** | **`7 / 8` (`87.5%`)** | `1 / 8` (`12.5%`) | **`2` (`3.12%`, `-49%`)** | **`61.7` (`-26.5%`)** | `0` | `13.79` |
| **`Knockout-Uniform-Loss`** (`w=1.0`) | `7 / 16` (`43.8%`) | `6 / 8` (`75.0%`) | `1 / 8` (`12.5%`) | `2` (`3.12%`) | `57.8` | `0` | `9.52` |
| **`Knockout-Resolved1-Only`** | `8 / 16` (`50.0%`) | `7 / 8` (`87.5%`) | `1 / 8` (`12.5%`) | `0` (`0.00%`) | `72.6` | `0` | `6.79` |
| **`Knockout-Plain-Code-Only`** (`0%` traces) | **`0 / 16` (`0.0%`)** | `0 / 8` | `0 / 8` | `0` (`0.00%`) | `0.0` | **`16 / 16`** | `12.52` |
| **`Olmicro-275M-Base`** (Web-Pretrained) | **`0 / 16` (`0.0%`)** | `0 / 8` | `0 / 8` | **`644` (`100.0%`)** | `0.0` | `0` | `123.67` |
| **`Olmicro-275M-Agentic-CPT`** (`140` steps) | `0 / 16` (`0.0%`) | `0 / 8` | `0 / 8` | **`0` (`0.00%`)** | `19.6` | `0` | `18.59` |

---

## 5. Seven Key Empirical Findings & Honest Scale Boundaries

1. **Raw Perplexity Inversion Reproduced Live (`2.329` vs. `2.647`, Spearman `-0.1667` vs. `+0.5167`):**
   - `Knockout-Uniform-Loss` (`w = 1.0` everywhere) achieves the **lowest Raw Full PPL** among all `Q-Inkling` runs (`2.329` vs. `2.647` on `Open-SWE-Traces`; `1.024` vs. `1.043` on `val_qmicro`) purely by spending model capacity predicting `62.27%` terminal stdout (`stdout_c9_bpb: 1.6596 vs. 1.9348`). Yet it **degrades** `AgenticPPL` (`1.590` vs. `1.537`), `c2_bpb_full` (`0.9964` vs. `0.9741`), and live `pytest` `Pass@1` (`7/16` vs. `8/16`). Across all 9 models including `Olmicro-275M`, `-Raw Full PPL` correlates **negatively** with `Pass@1` ($\rho = -0.1667$), whereas `-AgenticPPL` correlates **positively** ($\rho = +0.5167$).
2. **Real Multi-Turn Bug-Fixing Emerges From Scratch in `102–200 s` at `6.6M–19.7M` Non-Embed Params:**
   - With zero web pre-training, `Q-Inkling-7M-Full` (`6.60M` non-embed, `102.2 s`) solves `7/16` (`6/8` Tier A) and `Q-Inkling-23M-Full` (`19.69M` non-embed, `199.5 s`) solves **`8/16` (`7/8 = 87.5%` Tier A)** with **`0` unclosed tool calls across `64` live turns (`6.15 s`)**, whereas `Knockout-Plain-Code-Only` (trained on identical Python source code without agent trajectories) scores **`0/16`** (`16/16` caught by the 4-step stuck detector).
3. **Menon Closing-Token Prior Collapse & Zero-Retraining `+3.0 nat` Decode Rescue:**
   - Down-weighting `ROLE_C4_CLOSING_DELIM` (`</parameter>`, `</tool_call>`) from `1.00 -> 0.05` drops closing-delimiter log-odds on `Open-SWE-Traces` by **`-2.233 nats` (`+5.438 -> +3.205`)** (immediately tripped by `#authority q_agentic_gate_verdict`'s `-150` mnat floor!), inflates generated tool arguments by **`+40.5%`** (`59.8 -> 84.0` bytes/call), and introduces `6.15%` unclosed tool calls. Applying Menon's post-hoc logit adjustment (`+3.0 nats` $\approx -\ln(0.05 / 1.00)$) only while inside an open `<tool_call>` span cuts unclosed calls in half (`6.15% -> 3.12%`) and restores concise `61.7`-byte arguments with zero retraining.
4. **Zero-Oracle `finish`-First `k = 3` Selector Recovers `100%` of `Pass@3`:**
   - Under `T = 0.55` stochastic rollout sampling (`k = 3`), single-trial accuracy drops to `5/16` (`31.3%`) due to sampling variance, while `oracle_pass_at_k` reaches `8/16` (`50.0%`). Selecting the first candidate whose episode explicitly invoked `<function=finish>` after observing a clean tool trajectory — **without peeking at the hidden evaluator test check** — recovers **`8/16` (`100%` of `oracle_pass_at_k`)**.
5. **`DualSurface` Tradeoff at `2.7M` Laptop Tokens (Honest Nuance):**
   - `DualSurface` (`24.20M` total params) outperforms `Knockout-No-DualSurface` (`25.98M` total — `+1.78M` more parameters) on `Open-SWE` `AgenticPPL` (`1.537` vs. `1.561`), `Open-SWE` `c2_bpb_full` (`0.9741` vs. `0.9757`), `val_qmicro` `c2_bpb_full` (`0.0173` vs. `0.0206`), training throughput (`+9.7%`), and structural XML closure (`0.00%` vs. `21.43%` unclosed tool calls!), while folding into standard `.safetensors` weights with **`0.00e+00` logit error**. However, on the 8-task Tier-B subword/case OOD sandbox at only `2.7M` training tokens, `No-DualSurface` happened to land `2/8` vs. `1/8` for `Full`: multi-token subword reassembly of unseen identifiers (`Tier B`) remains data-limited at `2.7M` tokens and requires `Wave AP3` multi-billion-token budgets (`CopyTikTok-32K`).
6. **Mandatory `FP32` Gated DeltaNet State Rediscovered Empirically on `Olmicro-275M`:**
   - Running `Olmicro-275M` under `torch.autocast("mps", dtype=torch.bfloat16)` without an explicit inner `torch.autocast(..., enabled=False)` fence caused PyTorch to downcast the `32×32` Chunkwise WY GDN state matmuls to `BF16`, producing immediate recurrent `NaN`s on multi-turn `Open-SWE` contexts. Enforcing strict `FP32` inside `_OlmicroGDNLayer.forward` cured `NaN`s (`0` skipped steps, `loss 3.2984 -> 0.7064` in `72.0 s`), empirically confirming `psionic/docs/targets/olmicro.md` Invariant #1.
7. **Why `Olmicro-275M-Agentic-CPT` (`322K` Tokens) Unblocks `Layer 2.5` Sidecar Curation Immediately While Multi-Turn Patching Needs Atomic XML Tokens + Longer Horizon:**
   - `Olmicro-275M-Base` reproduces Phase Q3's [`base_model_chat_refused`](q3-classe-sidecars-receipt.md) behavior (`644` unclosed tags, `100%` unclosed rate). Just `72 s` (`322K` tokens) of 9-role CPT eliminates unclosed tags (`644 -> 0`), cuts `Open-SWE` `AgenticPPL` `1.696 -> 1.207` and `c2_bpb_full` `0.9635 -> 0.3683`, and emits valid single-turn `<function=read>` calls (`19.6` arg bytes/call) — sufficient for `Layer 2.5` `olmicroCurator.ts` structured classification/scoring — while full multi-turn `edit -> pytest -> finish` patching (`~60` arg bytes/call) over `Olmicro`'s `100,352` subword BPE requires splicing atomic XML special tokens + `seq_len >= 4096` (`Wave AP2b`).
