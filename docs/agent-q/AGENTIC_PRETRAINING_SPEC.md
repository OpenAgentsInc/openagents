# Agent Q — Agentic Pre-Training, Zero-Rollout Proxy Gating & Git-Swarm Experimentation Specification

**Status:** Active Engineering Specification & Empirical Lab (`Waves AP0–AP2` Executed & Verified Live in [`evals/agentic-pretrain/`](../../evals/agentic-pretrain/README.md) + `#authority` [`runtime/agent/q_agentic_bpb.coax`](../../runtime/agent/q_agentic_bpb.coax) — see [`baselines/ap0-ap2-agentic-pretrain-receipt.md`](baselines/ap0-ap2-agentic-pretrain-receipt.md); `Waves AP3–AP5` Ready for Multi-GPU / Cloud TPU Scale-Up)  
**Scope:** `runtime/{agent,tbench}/`, `evals/{agentic-pretrain,terminal-bench}/`, `vendor/psionic/psionic/lib/`, `packages/agent/src/q/`  
**Companion Specifications:** [`MASTER_SPEC.md`](MASTER_SPEC.md) · [`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](TERMINAL_BENCH_HILLCLIMBING_SPEC.md) · [`symbolic-reasoning-lessons.md`](symbolic-reasoning-lessons.md) · [`ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md`](ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md) · [`CLOUD_GPU_TUNNEL_SPEC.md`](CLOUD_GPU_TUNNEL_SPEC.md) · [`baselines/ap0-ap2-agentic-pretrain-receipt.md`](baselines/ap0-ap2-agentic-pretrain-receipt.md)  
**External Research Deep-Dive:** [`docs/research/swe-pretrain/README.md`](../research/swe-pretrain/README.md) ([`01-agentic-ppl.md`](../research/swe-pretrain/01-agentic-ppl.md), [`02-swe-pretrain-benchmark-data-and-metrics.md`](../research/swe-pretrain/02-swe-pretrain-benchmark-data-and-metrics.md), [`03-architectures-recipes-and-kernels.md`](../research/swe-pretrain/03-architectures-recipes-and-kernels.md), [`04-pumpkin-and-72-agent-git-swarm.md`](../research/swe-pretrain/04-pumpkin-and-72-agent-git-swarm.md))

---

## 0. Honesty & Ground-Truth Audit (`origin/main` + `vendor/psionic`)

Per `AGENTS.md` (*"Done means the real thing works — separate what is shipped today from proposed experimental waves"*):

- **Already shipped & verified across `openagents` + `psionic`:**
  - **Coax Pre-Training & Post-Training Primitives (`vendor/psionic/`):** Exact UTF-8 round-trip BPE trainer & `PST5` packer (`psionic/lib/bpe-train.coax`), Newton-Schulz `Muon` + `AdamW` group planner (`psionic/lib/optim/{muon,adamw}.coax`), Gated DeltaNet + NoPE reverse-mode differentiation & 64K best-fit sequence packing (`psionic/lib/olmicro-{bwd,midtrain,rlvr,swarm}.coax`), `Inkling 2 Mini` Metal/CUDA target specs (`psionic/docs/targets/inkling.md`), and Cloud TPU `v6e`/`v5p`/`v7x` `Qwen4-35B-A3B` `FSDP × EP` `MoE-LoRA` + `GSPO` + `MOPD` (`psionic/docs/post-training/{README,tpu-qwen4,agentic-harnesses-and-scale}.md`).
  - **Agent Q Co-Designed Runtime (`packages/agent/src/q/` + `runtime/agent/`):** `psionic-qwen4-serve` (`Snapshot A/B`, `Qwen4XmlToolDfa`, `thinkingCap`, `/v1/workspace-context` 3/4-gram drafter), 13 `exec-vm-v1` `binary64` Class-E exact cores (`q3-classe-sidecars-receipt.md`), `#authority` Ch 247 trace decontamination + rank-8 `H2_ROUTING_ONLY` LoRA + Ch 274 4-Gate Quarantine (`rank8LoraAndQuarantine.ts`), and sealed `TB 4.1` splits (`splits/tb41-splits.json`).
  - **Shipped & Empirically Verified `Waves AP0–AP2` Standalone Lab (`runtime/agent/q_agentic_bpb.coax` + `evals/agentic-pretrain/`):** `#authority` observation-gain, `2.0`-bit `AgenticPPL`, `c2_bpb_full`, Menon `-150` mnat closing-prior gate, and queue-ticket age preservation (`93` mutants, **`0` survived**); multi-harness `nvidia/Open-SWE-Traces` + Agent Q XML Ch 247/SWE-bench decontaminated builder; `CopyTikTok` byte-level BPE + zero-overhead `DualSurface` (`0.00e+00` fold diff); 7 from-scratch `Q-Inkling` (`7M` & `23M`) MPS GPU runs (`8/16` live `pytest` `Pass@1`, `7/8` Tier A, `0.0%` unclosed calls in `199.5 s`); and `Olmicro-275M` FP32-GDN continual agentic pre-training (`Open-SWE` `c2_bpb_full` `0.9635 -> 0.3683`, unclosed tags `644 -> 0` in `72.0 s`) — full receipt in [`baselines/ap0-ap2-agentic-pretrain-receipt.md`](baselines/ap0-ap2-agentic-pretrain-receipt.md).
- **Architecture & Remaining Scale-Up Scope (`Waves AP3–AP5`):**
  1. **`q-agentic-eval` (Rung 0.5 & Gate 2 `probability-v2` upgrade):** Replacing raw full-trajectory perplexity (which ranks coding agents **backwards** at $\rho = -0.88$) with zero-Docker single-pass **`AgenticPPL`** (`obsgain-easy`, 2-bit cap), **`AgenticBPB`** (`bpb_tool_args`), **`c2_bpb_full`** (`Tool args + 0.1 thinking` BPB), and a **Closing-Token Log-Odds Monitor** (`Δlog_odds_close`).
  2. **Sovereign `Q-Inkling` Agentic Pre-Training Ladder (`23M` / `103M` / `341M` / `905M` non-embed):** Training ultra-compact coding agents, `Layer 2.5` `Judgment` sidecars, and speculative drafters **from scratch on 32K–64K decontaminated multi-harness + Agent Q traces** (zero `FineWeb-Edu`), using single-pass `Inkling 2` (`5:1` SWA-1024/Full-32K + `EOS`-isolated `sconv` + `1,024`-lag relative bias), compile-away **`DualSurface` lexical slice sharing**, and 9-role loss weighting with closing-delimiter protection.
  3. **Continual Agentic Mid-Training (`CPT`) on `Olmicro-275M..1.4B` & `Qwen4-35B-A3B`:** Resolving `Olmicro`'s current `admitStatus="base_model_chat_refused"` gap ([`baselines/q3-classe-sidecars-receipt.md`](baselines/q3-classe-sidecars-receipt.md)) and inserting a cheap, zero-sandbox TPU `v6e-8` agentic mid-training stage ahead of `Qwen4` `GSPO` RLVR.
  4. **`Pumpkin`-Inspired Git + `git-bug` Autonomous Speedrun Swarm:** Upgrading Agent Q's 24/7 hillclimbing broker with queue-age-preserving GPU tickets, 8-window pre-queue smoke checks, isolated exact-math kernel lanes (`<= 7.9e-5` step-1 parity), and decentralized `git-bug` (`refs/bugs/*`) coordination.

---

## 1. Strategic Thesis: Why Agentic Pre-Training Changes Agent Q's Stack

Until now, Agent Q has treated neural foundation checkpoints (`Qwen4-35B-A3B`, `Inkling-2-Mini`, `Olmicro-275M..2.7B`) as fixed upstream artifacts pre-trained on trillions of web tokens (`FineWeb-Edu`, `Dolma`), applying local learning only at the thin post-training adapter edge (`rank-8` `H2_ROUTING_ONLY` LoRA or Cloud TPU `MoE-LoRA`).

Wenhao Chai et al.'s **`SWE-PreTrain`** and **`AgenticPPL`** establish four empirical results that directly reshape **Layer 1, Layer 2, Layer 2.5, and Layer 4** of Agent Q:

1. **Agentic capability emerges at `22.8M` non-embedding parameters (`56.3M` total) when pre-trained directly on 32K coding traces:**
   - Standard web-pretrained models below `~0.5B–4B` score `0%` on repository-level SWE benchmarks because almost their entire parameter budget is spent memorizing world-knowledge encyclopedias (`FineWeb-Edu` / `Paloma`).
   - Pre-training from random initialization **exclusively on 32K multi-harness software-engineering traces** (`Open-SWE-Traces` v2.0 + `Nemotron-SFT-Agentic-v4` — **zero `FineWeb-Edu`!**) yields working end-to-end repository bug-fixing at **`22.8M` non-embed (`3/91` `SWE-bench Verified` `subset91`)**, scaling cleanly through **`103M` (`6/91`)**, **`341M` (`13/91`)**, and **`905M` (`34/91` `subset91`, `9.49%` full decontaminated `SWE-bench Verified`)**.
2. **Perfect Harmony With Agent Q's `W3.1` / `W3.2` Exactness Laws (`MASTER_SPEC.md` §3.2):**
   - Does `SWE-PreTrain` contradict Phase Q3's `W3.2` Falsification Law (*stochastic neural weights score `0.0%` imitating exact multi-step `binary64` symbolic execution*)? **No — it completes the exact complementary half of the equation:**

| Sub-Problem Inside a Coding Turn | Information-Theoretic Regime | Optimal Substrate in Agent Q |
| :--- | :--- | :--- |
| **In-session identifier/path/span copying (`79.8%` of tool-arg bytes)** | Long-range causal retrieval (`0.095` BPB at `32K` ctx) | **Agentically Pre-Trained Hybrid Backbone** (`Q-Inkling` `5:1` SWA+Full+`sconv` or `Qwen4` `GDN+QSA`) + dynamic `/v1/workspace-context` drafter |
| **Lexical morphology across rare identifiers (`20.2%` unseen arg bytes)** | Subword stem/affix generalization (`ValueError` $\leftrightarrow$ `valueerror`) | **Compile-away `DualSurface` lexical slice sharing** (`-0.0087` BPB, `0` inference bytes/FLOPs after `fold_surface()`) |
| **Repo navigation, `Step-0` triage, hypothesis ranking & `<tool_call>` routing** | Multi-turn trajectory prior learned from both failed & resolved runs | **Agentic Trace Pre-Training / Mid-Training** (`resolved=0\|1` conditioned) + `QSymbolicStateLedger` |
| **Exact line-offset rebase, regex NFA matching, config syntax & `binary64` budgets** | Discontinuous combinatorial exactness (1 bit wrong = broken patch) | **Frozen Tassadar Class-E `exec-vm-v1` Cores** (`oa-exec-diff-verify`, `edit-anchor`, `regex-nfa`, `conf-lint` via Seam-2 `<exec_call>`) + `#authority` Coax tools |

   - Pairing a **`103M–905M` agentically pre-trained `Q-Inkling` model** with Agent Q's **`< 250 ms` `Step-0` briefing**, **`QSymbolicStateLedger`**, and **`13` Seam-2 Class-E exact cores** avoids wasting micro-model capacity on mental arithmetic or blind exploratory `ls` turns (`LAW-TB-001`, `LAW-TB-004`).
3. **Why Static Hashed $N$-Gram Tables (`ANVIL2` / Unfrozen `20.48B` `PLE`) Lose at `32K` While Dynamic Workspace Drafters Win:**
   - In `SWE-PreTrain`, adding a **`130 GB` `ANVIL2` hashed 2/3-gram residual embedding table** moved 32K `AgenticBPB` by **`-0.0001` (pure noise)** because `79.8%` of tool-argument bytes already appear earlier in the 32K session context and are copied at `0.095` BPB by attention + shortconv!
   - **Two immediate consequences for Psionic & Agent Q:**
     1. **For `Q-Inkling` micro-models (`23M–905M`):** Never attach giant static `PLE` / `Engram` / `ANVIL2` $n$-gram tables; keep checkpoints ultra-small (`45 MiB–1.8 GiB` BF16, `15 MiB–550 MiB` Q4) and rely on `DualSurface` + Agent Q's **dynamic per-session `O(1)` 3/4-gram `/v1/workspace-context` drafter** (which indexes active repo files *before* they even enter the prompt!).
     2. **For `Qwen4-35B-A3B` Cloud TPU Mid-Training (`psionic/docs/post-training/tpu-qwen4.md`):** Freezing `blk.1`'s `20.48B` `per_layer_token_embd` table (`Regimes A & B`, saving `327.7 GB` of dense AdamW HBM) sacrifices **zero** agentic coding capability, because static 3-gram tables exist for closed-book encyclopedic trivia, not 32K+ repo engineering!
4. **Solving `Olmicro`'s `base_model_chat_refused` Sidecar Bottleneck (`baselines/q3-classe-sidecars-receipt.md`):**
   - Today, Agent Q's installed `Olmicro-275M` (`525.5 MiB` `bf16_safetensors`) reports `admitStatus="base_model_chat_refused"` because upstream `allenai/olmicro` was pre-trained on general web corpora (`Dolma`), forcing `olmicroCurator.ts` to rely on a deterministic heuristic stand-in until a post-trained head is attached.
   - Continual agentic pre-training on `Olmicro-275M` (or from-scratch `Q-Inkling-103M` at half the memory footprint: `~206 MiB` BF16) produces a **trace-native `Layer 2.5` sidecar** that natively scores `Step-0` file chunks, predicts verification pass probabilities (`Predict-Before-Verify`), drafts `0.75`-threshold `Epoch` compactions, and (when trained on `Qwen4`'s `248,320` BPE) acts as a **trace-native speculative drafter** for `Qwen4-35B-A3B`.

---

## 2. Zero-Rollout Proxy Evaluation Suite (`Rung 0.5` & Upgraded `Ch 274` Gate 2)

### 2.1 Why Plain Perplexity (`ΔPPL`) Is Broken on Coding-Agent Traces

In `TERMINAL_BENCH_HILLCLIMBING_SPEC.md` §4.2 and `MASTER_SPEC.md` §8.3, **Ch 274 Gate 2 (`probability-v2`)** previously guarded L1/L4 weight and quantization changes with generic `ΔPPL < 0.005`.

`AgenticPPL` ([`01-agentic-ppl.md`](../research/swe-pretrain/01-agentic-ppl.md)) proves that **full-trajectory perplexity on terminal-agent traces correlates negatively ($\rho = -0.88$) with real `Terminal-Bench` solve rates**:
- Raw terminal stdout/stderr accounts for **`58.9%` of total bits** and **`87%` of cross-model loss variance**, with an **inverted sign** ($\rho = -0.88$).
- Unfiltered assistant prose/thinking adds length-confounded formatting variance, while heavy-tailed random hashes/UUIDs inside command arguments allow a single token to swing trajectory scores by `> 20` bits.

### 2.2 The Three-Metric `q-agentic-eval` Contract

For all **Layer 1, Layer 2.5, and Layer 4** changes (from-scratch pre-training, continual mid-training, `MoE-LoRA` / rank-8 `LoRA` SFT, `Q4_K_M` / `IQ4_XS` / `UD-IQ2_XS` weight quantization, `kv_q8` / Walsh-Hadamard `q4_0` KV compression, and architecture ablations), Agent Q introduces **`q-agentic-eval`** (`Rung 0.5`, `< 2–3 min` on local M5 Max or `coderos-4080` with **zero Docker containers**):

```mermaid
flowchart LR
    TR["Frozen Ch 247-Clean Dev Trace Bank\n(tb41_dev + tb2_anchor12_dev + Open-SWE val\nNEVER tb41_confirm or tb41_vault!)"]
    REF["Frozen Reference Contrast Pass\n(Real prior outputs vs. '[output hidden]')"]
    M1["1. AgenticPPL (obsgain-easy, 2-bit cap)\nObservation-conditioned action bytes\n(Held-out TB rank rho = +0.79)"]
    M2["2. AgenticBPB (bpb_tool_args)\nTokenizer-invariant UTF-8 bits/byte\non XML <parameter> & <exec_call> values"]
    M3["3. c2_bpb_full + Closing-Token Guard\nTool args + 0.1 * <think> BPB\n& Delta log-odds on </tool_call> >= -0.15 nats"]

    TR --> REF
    REF --> M1
    TR --> M2
    TR --> M3
```

#### Metric 1 — `AgenticPPL` (`obsgain-easy`, `2.0`-Bit Cap)
1. **Observation-Gain Token Mask (computed once offline per frozen trace slice using a pinned reference model `Olmicro-275M` or `Qwen4-35B-A3B`):**
   - Pass A (*Full*): teacher-force the real multi-turn trajectory $(u_1, a_1, o_1, \dots, a_T)$.
   - Pass B (*Observation-Masked*): replace every prior `<tool_response>` / terminal observation $o_{<t}$ with the literal placeholder `[output hidden]`.
   - Select action/command bytes $i$ inside `<tool_call>` `<parameter=...>` spans whose negative log-likelihood drops by **$> 0.5\text{ bits}$** when real observations are visible ($\text{NLL}_{\text{masked}}(i) - \text{NLL}_{\text{full}}(i) > 0.5 \ln 2$) and whose reference loss is manageable ($\le 4\text{ bits}$). This isolates tokens that genuinely test *reading stack traces, file paths, and compiler output* rather than boilerplate `pytest -q` muscle memory.
2. **Per-Token & Per-Range `2.0`-Bit Cap:**
   - Map evaluated model token NLLs uniformly onto overlapped UTF-8 character bytes $b_j$, clamp each byte/token contribution to $c_{\text{tok}} = 2.0\text{ bits}$, clamp each selected span $r$'s mean bits/byte to $c_{\text{range}} = 2.0\text{ bits}$, average equally across spans inside each trajectory $\tau$, and report:
     $$
     \text{AgenticPPL} = 2^{\frac{1}{|\mathcal{T}|}\sum_{\tau \in \mathcal{T}} \bar{\ell}(\tau)}
     $$

#### Metric 2 — `AgenticBPB` (`bpb_tool_args`)
- Strictly sums raw cross-entropy (in nats, **no cap**) over tokens overlapping XML `<tool_call>` `<parameter=...>` value spans (and Seam-2 `<exec_call>` payload spans), divided by the **fixed ground-truth UTF-8 byte count** $B_{\text{args}}$:
  $$
  \text{AgenticBPB} = \frac{\sum_{t \in \mathcal{S}_{\text{args}}} w_t \cdot \text{NLL}(x_t \mid x_{<t})}{B_{\text{args}} \cdot \ln 2}
  $$
- Because $B_{\text{args}}$ is an invariant byte count of the raw trace JSONL, `AgenticBPB` compares **custom tokenizers** (`CopyTikTok-32K` vs. `OLMo-3-100K` vs. `Qwen4-248K`) apples-to-apples without fertility bias.

#### Metric 3 — `c2_bpb_full` (`Tool Args + 0.1 Thinking` BPB) & Closing-Delimiter Log-Odds Monitor
- `SWE-PreTrain` discovered a classic Goodhart failure mode when scaling from `23M` to `905M`: optimizing `AgenticBPB` (`bpb_tool_args`) alone encouraged recipes that starved `<think>` tokens (`w_think -> 0`) and down-weighted structural JSON/XML closing delimiters (`w_wrap = 0.05`), shifting closing-delimiter log-odds by $\log w_{\text{close}} - \log w_{\text{body}} \approx -2.92\text{ nats}$ (`2.0×` longer bash commands, `3.1×` unclosed tool calls, and `13/91 -> 5/91` collapse on `subset91`!).
- Every `q-agentic-eval` run therefore tracks **both**:
  1. **`c2_bpb_full`:**
     $$
     \text{c2\_bpb\_full} = \frac{\text{NLL}_{\text{tool\_args}} + 0.1 \cdot \text{NLL}_{\text{think}}}{\bigl(B_{\text{args}} + 0.1 \cdot B_{\text{think}}\bigr)\ln 2}
     $$
  2. **Closing-Delimiter Log-Odds Guard (`Δlog_odds_close`):** At every ground-truth `</parameter>` and `</tool_call>` position, record $z_{\text{close}} - \max_{v \in \mathcal{V}_{\text{body}}} z_v$. Any candidate that shifts mean closing log-odds by **`< -0.15 nats`** relative to baseline triggers an immediate warning before container rollouts begin.

### 2.3 `#authority` Anti-Cheat & Numerical Determinism Invariants (`runtime/tbench/agentic_bpb.coax`)

Every `q-agentic-eval` receipt is verified by a `#authority` Coax module (`0` surviving mutants) enforcing five soundness checks adapted from `swe-pretrain/evaluate.py` and Psionic Ch 239–241:
1. **`roundtrip_check`:** `bt_decode(bt_encode(doc)) == doc` byte-for-byte on 100% of evaluated trace windows (`psionic/lib/bpe-train.coax`).
2. **`offsets_check`:** Token byte offsets `(start_byte, end_byte)` partition UTF-8 trace bytes monotonically with zero overlap or gap.
3. **`causal_check` (`1e-3` Future-Token Perturbation Gate):** Corrupting token $t_{\text{future}} > t$ inside a batch window must change logits at positions $\le t$ by **`0.0` in FP64** (`<= 1e-4` in BF16) — catching non-causal shortconv padding, leaked document-packing masks, or bidirectional relative-bias bugs immediately.
4. **Cross-Window Statelessness:** Every `32,768`-token window resets KV, GDN (`FP32`), PLE dilated conv, and 4-tap `sconv` states cleanly at `window_start` and at every `EOS` / `doc_id` boundary.
5. **`256`-Row-Padded BF16 Prefill Parity:** Pad prompt/eval prefill matrices to multiples of `256` rows so tensor-core / Metal SIMD tile shapes stay identical between prefill and decode (`max_abs_logit_diff <= 4.6e-5` vs. FP32 reference, eliminating the `0.375` unpadded BF16 row-count logit drift observed in `SWE-PreTrain` §7.4).

### 2.4 The Explicit Boundary Law: What `q-agentic-eval` Gates vs. What Requires Live Docker Rollouts

> **Law (`AP-GATE-BOUNDARY`):**  
> - **Use `q-agentic-eval` (`AgenticPPL` + `AgenticBPB` + `c2_bpb_full`)** to screen and rank **pre-training architectures, tokenizers, `DualSurface` embeddings, continual mid-training (`CPT`), trace SFT, LoRA ranks, and weight/KV quantization** in `< 3 minutes` without booting Docker.  
> - **NEVER use `q-agentic-eval` alone to reject RLVR (`GSPO` / `GRPO` / `DAPO`) or Layer 3 harness/ledger changes (`Step-0`, `QSymbolicStateLedger`, `Predict-Before-Verify`).** `AgenticPPL` empirically proved that RL post-training lifts `Terminal-Bench` solve rates by `+10–17 pp` (e.g., `Nemotron-Cascade-2` `50% -> 67%`) via *strategic action selection* while leaving single-pass teacher-forced `AgenticPPL` flat (`2.29 -> 2.31`). RLVR and L3 harness changes remain governed by live paired Harbor/Docker rollouts (`TERMINAL_BENCH_HILLCLIMBING_SPEC.md` Rungs 1–3).

---

## 3. Multi-Harness Agentic Pre-Training Corpus & Ch 247 Firewall

### 3.1 Corpus Composition (`Q-Trace-Mix v1`, Permissive Open Licenses Only)

Following `SWE-PreTrain` (`~5.82B` tokens in `Open-SWE-Traces` v2.0 + `Nemotron-SFT-Agentic-v4`) and Psionic's multi-harness rotation law (`psionic/docs/post-training/agentic-harnesses-and-scale.md` §2), `Q-Trace-Mix v1` combines five permissively licensed trajectory streams — **with `0%` `FineWeb-Edu` for pure coding specialists**:

| Stream | Source Dataset / Generator | License | Share | Harness Diversity & Purpose |
| :--- | :--- | :---: | :---: | :--- |
| **S1 — Multi-Harness SWE Traces** | `nvidia/Open-SWE-Traces` (`v2.0`, `99,515` trajectories, `~5.82B` tokens) | `CC-BY-4.0` | `50%` | `OpenHands`, `SWE-agent`, `mini-SWE-agent`, `Claude Code`, `OpenCode` across real multi-file repos; includes **both `resolved=1` and `resolved=0`** runs |
| **S2 — Pivot & Tool-Calling Traces** | `nvidia/Nemotron-SFT-Agentic-v4` (`swe_2`, `swe_pivot`, `tool_calling`) | `ODC-BY` / `CC-BY-4.0` | `20%` | Hypothesis pivots after failed test runs + broad schema-randomized tool calling |
| **S3 — Terminal & Systems Traces** | `Kurt232/Terminal-Lego-Traj-8k` + `juls173/terminal-wrench` (`Terminus 2`) | Permissive Open | `10%` | Sysadmin, build/CMake/Rust/C, networking, SQLite/WAL, and binary debugging (`TB 4.1` domain coverage) |
| **S4 — Native Agent Q `ATIF-v1.8` & `CaptureProxy` Traces** | Local `Qwen4-35B-A3B @ high/xhigh`, `Inky`, `Ergo 1.1T`, & opt-in Ch 247-clean `Antigravity`/`Claude` worktree runs (`harvestDecontaminatedAtifTraces`) | OpenAgents Apache-2.0 / User-Owned | `15%` | Native Agent Q grammar: `<step_zero_briefing>`, `<epoch_ledger>`, `<think>`, XML `<tool_call>`, Seam-2 `<exec_call>` / `<exec_return>`, and `Predict-Before-Verify` |
| **S5 — Coax `#authority` & Exact Math Replay** *(Optional: `0%` on `Q-Micro` pure SWE; `5%` on `Olmicro`/`Qwen4` CPT)* | Verified `.coax` `#test`/`#forall`/`mutate` compiler traces + math invariants (`psionic/lib/nanochat/continue.coax`) | `Apache-2.0` | `5%` | Prevents Coax/math catastrophic forgetting (`SF_DRIFT_MAX`) during continual mid-training |

### 3.2 Five Non-Negotiable Data Laws (Synthesizing `SWE-PreTrain` + `Ch 247`)

1. **Keep Failed (`resolved = 0`) Trajectories With Explicit Outcome Conditioning (`-0.0026..-0.0072` BPB Win):**
   - `SWE-PreTrain` proved that discarding failed trajectories (`resolved == 1` filtering) hurt held-out `AgenticBPB` by **`+5.5 SD`** because failed runs contain rich stack traces, compiler errors, and file-search transitions.
   - **Agent Q Rule:** Retain all schema-valid trajectories (`resolved=0` and `resolved=1`), prepend an explicit outcome tag in the training header (`<trajectory_meta resolved="1" harness="agent-q"/>` or `resolved="0"` with `loss_mask = 0` on the header), and always condition inference/rollouts on `resolved="1"`.
2. **Transcode `60%` of External Traces Into Native Agent Q XML Grammar + Keep `40%` Multi-Harness Dialects:**
   - Transcoding `60%` of `Open-SWE-Traces` / `Terminal-Lego` tool calls into Qwen4/Agent Q's exact `<think>...</think>\n<tool_call>\n<function=NAME>\n<parameter=KEY>VALUE</parameter>\n</function>\n</tool_call>` wire contract ensures `Q-Inkling` and `Olmicro` plug directly into `agentQProviderPlugin.ts` and `Qwen4XmlToolDfa` with zero adapter glue, while keeping `40%` in native `OpenCode` / `OpenHands` / `Terminus` JSON/XML formats prevents single-harness lock-in (`agentic-harnesses-and-scale.md` §2.2).
3. **Hard Decontamination Against Both `TB 4.1` (`splits/tb41-splits.json`) AND `SWE-bench Verified`:**
   - Extend `#authority runtime/agent/q_authority.coax` (`q_auth_admit_training_trace`) and the offline shard builder with four deterministic filters:
     - **Filter A (`TB 4.1` & `TB 2.0` Firewall):** Reject any trace referencing any of the `51` `TB 4.1` slugs or `22` `TB 2.0` slugs in [`splits/tb41-splits.json`](splits/tb41-splits.json) (both `tb41_confirm`, `tb41_vault`, `tb2_vault10_holdout`, *and* `tb41_dev` when training general base weights so `tb41_dev` remains a clean harness iteration split!).
     - **Filter B (`SWE-bench Verified` 12-Repo Firewall):** Canonicalize `repo` metadata via lowercase `owner__repo -> owner/repo` AND scan the user prompt + first `8,000` characters for all `12` `SWE-bench Verified` repository names (`astropy/astropy`, `django/django`, `matplotlib/matplotlib`, `mwaskom/seaborn`, `pallets/flask`, `psf/requests`, `pydata/xarray`, `pylint-dev/pylint`, `pytest-dev/pytest`, `scikit-learn/scikit-learn`, `sphinx-doc/sphinx`, `sympy/sympy`), closing the missing-repo-metadata leak found in `SWE-PreTrain` §3.2 (`5,709` rows in `Nemotron-SFT-Agentic-v4`).
     - **Filter C (Markup & Corruption Sanitizer):** Drop trajectories containing leaked `<｜DSML｜...>` markup (`0.84%` of upstream traces), truncated UTF-8 sequences, or mismatched tool-call/response pairs.
     - **Filter D (`blake2b-128` Deduplication + Gitleaks Redaction):** Deduplicate normalized `(first_user_msg, first_assistant_msg)` hashes via `blake2b-128` and scrub all API keys/tokens (`rank8LoraAndQuarantine.ts`).
4. **Never Re-Tokenize `CaptureProxy` RL/Self-Distill Rollouts (`Token Drift` Guard):**
   - For S4 traces captured from live `psionic-qwen4-serve` or `psionic-inkling-serve` sessions on the *same* tokenizer, persist exact integer `prompt_ids` and `completion_ids` (`psionic/lib/post-train/capture-trace.coax`) rather than re-rendering Markdown/JSON text.
5. **Best-Fit `32K` / `64K` Document Packing With Hard State Resets:**
   - Pack variable-length trajectories into `32,768` (or `65,536`) token windows (`psionic/lib/post-train/packing.coax`), enforcing `doc_id` attention masks and **explicitly zeroing** 4-tap `sconv`, `GDN` FP32 state, and `PLE` dilated conv at every `EOS` / `doc_id` boundary.

---

## 4. Model Architecture, Compile-Away `DualSurface` & Loss Physics

### 4.1 The `Q-Inkling` Micro-to-Small Coding Ladder (`23M` → `905M` Non-Embed)

Across 9 tested architectures at fixed FLOPs/token (`~0.73 GFLOPs/tok`, `32K` context) in `SWE-PreTrain`, **single-pass (`L = 1`) `Inkling 2`** (`0.1759` `AgenticBPB`) beat `Qwen3` (`0.2048`), `Olmicro` (`0.2050`), `Llama` (`0.2073`), `Gemma 3` (`0.2094`), `GPT-OSS` (`0.2193`), and `DeepSeek-V3` (`0.2410`) by **`~0.029–0.065` BPB** — and outperformed `3`-pass looped Inkling (`0.1819` BPB) under equal wall-clock training budgets.

We define four canonical Apache-2.0 **`Q-Inkling`** target sizes for Psionic (`vendor/psionic/psionic/lib/inkling/`):

| Model ID | Non-Embed Params | Total Params (`32K` `CopyTikTok` Untied) | Layers (`5:1` SWA-1024 : Full-32K) | `d_model` | Heads (`Q / KV`, `d_head=64`) | SwiGLU `d_ff` | BF16 / Q4_K_M Footprint | Target Hardware & Agent Q Role |
| :--- | ---: | ---: | :---: | ---: | :---: | ---: | ---: | :--- |
| **`Q-Inkling-23M`** | `22.8M` | `56.3M` | `12` (`10` SWA, `2` Full `[5, 11]`) | `384` | `6 / 2` | `1,024` | `108 MiB` / `36 MiB` | **Fastest ablation & browser/mobile scout** (`> 500 tok/s` local; 2.5h single-node speedrun lab) |
| **`Q-Inkling-103M`** | `103.2M` | `168.7M` | `16` (`13` SWA, `3` Full `[5, 10, 15]`) | `768` | `12 / 4` | `2,048` | `322 MiB` / `105 MiB` | **Default `Layer 2.5` `Judgment` & `Compaction` sidecar** + **`Qwen4` speculative drafter** (replaces `525 MiB` web-only `Olmicro-275M` on `16–36 GB` tiers!) |
| **`Q-Inkling-341M`** | `341.0M` | `439.3M` | `20` (`16` SWA, `4` Full `[4, 9, 14, 19]`) | `1,152` | `18 / 6` | `3,072` | `838 MiB` / `270 MiB` | **iOS / Android / `16 GB` laptop standalone `$0.00` subagent** (`explore` & bounded `worker` worktrees) |
| **`Q-Inkling-905M`** | `905.4M` | `1,036.5M` | `24` (`20` SWA, `4` Full `[5, 11, 17, 23]`) | `1,600` | `25 / 5` | `4,352` | `1.98 GiB` / `640 MiB` | **Sub-2GB sovereign local coder** paired with `Step-0` + `QSymbolicStateLedger` + `13` Class-E exact cores |

*(Note: When training `Q-Inkling-103M-QwenVocab` specifically as a speculative draft model for `Qwen4-35B-A3B`, swap `CopyTikTok-32K` for `Qwen4`'s frozen `248,320` BPE embedding rows initialized from `Qwen4` SVD/PCA projection so draft token IDs match `psionic-qwen4-serve` 1-to-1!)*

#### Core Architectural Ingredients of `Q-Inkling`
1. **`5:1` Interleaved Sliding-Window (`W = 1,024`) + Full `32K–64K` Causal GQA:** `83%` of layers pay $O(T \cdot 1024)$ memory and compute while periodic full-attention layers perform exact 32K+ repository-wide identifier copying.
2. **4-Tap Causal Short-Convolution (`sconv`) Isolated at `EOS`:** Depthwise causal `conv1d(k = 4)` before QKV projection, strictly masked across document boundaries so packed trajectories never leak tokens (`causal_check == 0.0`).
3. **`1,024`-Lag Input-Conditioned Relative Position Bias (`d_rel = 16`):** Low-rank query-conditioned distance bias over the most recent `1,024` tokens, outperforming pure RoPE when scanning repetitive stack traces and line-numbered diffs (`-0.0114` BPB in `SWE-PreTrain` ablation).
4. **Block Attention Residuals (`block_size = 2`) + Softcapped SwiGLU (`30 * tanh(x / 30)`):** Learned Softmax depth-routing across 2-layer residual blocks plus logit/activation softcapping for spike-free `Muon` steps at high learning rates.

### 4.2 Compile-Away `DualSurface` Lexical Slice Sharing (`0` Inference Overhead)

Coding trajectories constantly map morphological variants of the same symbol (`HttpClient` $\leftrightarrow$ `httpclient`, `line_142` $\leftrightarrow$ `line_890`, `test_parser.py` $\leftrightarrow$ `parser.py`). Small models waste scarce capacity learning these independently.

`DualSurface` partitions both the input embedding vector $e(v) \in \mathbb{R}^d$ and the untied output `lm_head` row $u(v) \in \mathbb{R}^d$ into four orthogonal slices during training:

```text
  Token Vector [0 ................................. d]
  ├── [0      : d/2 ]  Private per-token weight (exact BPE token identity)
  ├── [d/2    : 3d/4]  Shared lowercase-normalized stem table ("ValueError" == "valueerror")
  ├── [3d/4   : 7d/8]  Shared digit-masked 3-byte prefix table ("err_404" == "err_500" -> "err")
  └── [7d/8   : d   ]  Shared digit-masked 3-byte suffix table ("foo.coax" == "bar.coax" -> "oax")
```

- **Measured Single-Factor Knockout Gain:** **`-0.0087` `AgenticBPB` (`-6.7 SD`)** — the single largest parameter-free modeling gain in `SWE-PreTrain` after loss weighting.
- **Zero Serving Complexity (`fold_surface()`):** At checkpoint export time, `fold_surface()` materializes the concatenated slice lookups into standard dense `[V, d]` `token_embd.weight` and `output.weight` tensors! `psionic-inkling-serve` and `psionic-qwen4-serve` execute standard GGUF / Safetensors embedding lookups with **zero extra runtime memory, zero extra gather kernels, and zero latency cost**.

### 4.3 Nine-Role Loss Weighting + Closing-Delimiter Prior Protection

To concentrate gradient signal on actual decision and copying tokens **without** triggering the Menon et al. label-weighting log-odds shift (`-2.92 nats` on closing delimiters when structural wrappers are down-weighted relative to argument bodies), `Q-Inkling` and `Qwen4`/`Olmicro` agentic mid-training use the following `#authority`-verified 9-class token weight schedule:

| Class ID | Trajectory Span (`chat-encode.coax` / `tool-parse.coax`) | Loss Weight $w_c$ | Why This Exact Weight |
| :---: | :--- | :---: | :--- |
| **`C1`** | **Unseen `<tool_call>` `<parameter>` value tokens** (not in prior 32K ctx) | **`1.35`** | Highest-leverage synthesis tokens (new code hunks, flags, regexes) |
| **`C2`** | **In-context copied `<parameter>` value tokens** (seen in prior 32K ctx) | **`1.00`** | Anchors exact identifier/path/line copying (`79.8%` of argument bytes) |
| **`C3`** | **Seam-2 `<exec_call>` module & payload tokens** | **`1.35`** | Teaches exact routing into Tassadar Class-E `binary64` cores (`W3.1` Law) |
| **`C4`** | **Closing structural delimiters (`</parameter>`, `</function>`, `</tool_call>`, `</exec_call>`, `"}}`)** | **`1.00`** | **CRITICAL (`--arg_end_w 1.0`):** Must match `C2` (`1.00`) so $\log(w_{\text{close}} / w_{\text{body}}) = 0$, preventing unclosed tool calls & runaway bash length! |
| **`C5`** | **Opening `<tool_call>`, `<function=NAME>`, `<parameter=KEY>` tags** | **`0.25`** | Deterministic under `Qwen4XmlToolDfa`, but non-zero weight preserves unconstrained calibration |
| **`C6`** | **`<think>...</think>` reasoning spans** | **`0.20`** | Preserves multi-step reasoning (`c2_bpb_full`) without letting verbose CoT drown out `C1`–`C4` |
| **`C7`** | **Assistant natural-language summary / final reply** | **`0.15`** | Maintains coherent user-facing explanations |
| **`C8`** | **User prompt, `<step_zero_briefing>`, `<epoch_ledger>`** | **`0.05`** | Tiny auxiliary conditioning signal (`0.00` during pure SFT; `0.05` during from-scratch pre-training) |
| **`C9`** | **Raw `<tool_response>` / `<exec_return>` / terminal stdout** | **`0.02`** | Teaches basic environment dynamics while preventing `58.9%` noisy stdout from dominating gradients |

> **Inference-Time Escape Hatch (`closing_token_bias_nats`):** When evaluating external or legacy checkpoints trained with down-weighted wrapper tokens ($w_{\text{wrap}} < w_{\text{arg}}$), `psionic-inkling-serve` / `psionic-qwen4-serve` exposes an optional sampler parameter `closing_token_bias_nats = -log(w_wrap / w_arg)` (e.g., `+2.0..+2.5` nats active strictly while inside an open `<parameter>` or JSON string argument), which restored `SWE-bench` `subset91` solves from `5/91 -> 13/91` (`341M`) and `25/91 -> 34/91` (`905M`) with zero retraining!

### 4.4 Optimizer & Speculative `TF-MTP-{2,3}` Co-Training (`ShardedInklingMuonH`)

Extending `psionic/lib/optim/muon.coax` (`McKind.muon` + `McKind.adamw`):
1. **`PE-NorMuonH` on 2D Hidden Matrices:** 5-step Polar Express / Newton-Schulz orthogonalized momentum update followed by **per-output-neuron fixed-Frobenius / unit-sphere reprojection** (`NorMuonH`), bounding effective step curvature across long 32K packed windows without weight-decay tuning drift.
2. **`RowEq-AdamH` on Embeddings & Untied `lm_head`:** `AdamW` (`beta1 = 0.85, beta2 = 0.95`) with **row-norm homeostasis** so rare vs. frequent BPE rows maintain balanced norm scales prior to `fold_surface()`.
3. **Strict Precision Contract:** Keep `embed` and `lm_head` matmuls in **`BF16` with `FP32` accumulation** (never naive `FP8` `lm_head`, which degraded `AgenticBPB` by `+0.0106` / `+8.2 SD`), and keep all recurrent states (`GDN` `[heads, 128, 256]`) in **mandatory `FP32`**.
4. **Teacher-Forced Multi-Token Prediction (`TF-MTP-{2,3}`, $\lambda_{\text{mtp}} = 0.05$):** Lightweight 2-ahead and 3-ahead auxiliary prediction heads (`-0.0033` BPB representation boost during training) that export directly as **zero-extra-model speculative draft heads** (`K = 2..3`, `65–75%` acceptance on code) inside Psionic!

---

## 5. Concrete Experiment Playbook (`Waves AP0–AP5` — Ready to Run)

This playbook is ordered from **immediate 30-minute local `$0.00` experiments** on your Apple M5 Max (`128 GB`) and `coderos-4080` (`16 GB` RTX 4080) up to **cloud `8×H100` / Spot TPU `v6e-8` runs**, with explicit falsifiable gates at every wave.

```mermaid
flowchart TD
    AP0["Wave AP0 (~30 min · Local M5 Max / RTX 4080 · $0.00)\nBuild #authority agentic_bpb.coax + evals/agentic-ppl/\nValidate rho > +0.75 vs. live TB Pass@1 & audit Qwen4 quantizations"]
    AP1["Wave AP1 (~2.5–4 hrs · M5 Max / 4080 / 1x GPU)\nTrain CopyTikTok-32K (bpe-train.coax) + Q-Inkling-23M from scratch\nAblate DualSurface, 9-role loss, --arg_end_w 1.0, MuonH"]
    AP2["Wave AP2 (~3–6 hrs · M5 Max / 4080)\nTrain Q-Inkling-103M & Agentic-CPT Olmicro-275M\nReplace base_model_chat_refused sidecar + benchmark Qwen4 spec drafter"]
    AP3["Wave AP3 (~3–8 hrs · 8xH100 Tunnel or TPU v6e-8)\nScale Q-Inkling-341M & Q-Inkling-905M + Seam-2 Class-E Exact Cores\nBenchmark sub-2GB sovereign local coding on TB 4.1 & SWE-bench"]
    AP4["Wave AP4 (~4–6 hrs · Spot Cloud TPU v6e-8 / v6e-16)\n32K–64K Agentic Mid-Training on Qwen4-35B-A3B (Frozen 20.48B PLE)\nGate via Rung 0.5 c2_bpb_full -> feed Stage-2 GSPO RLVR"]
    AP5["Wave AP5 (Continuous 24/7 Lab)\nPumpkin-Style Git + git-bug Heterogeneous Speedrun Swarm\nQueue-age preservation + 8-window smoke + FRAC=0.1 knockouts"]

    AP0 --> AP1
    AP0 --> AP2
    AP0 --> AP4
    AP1 --> AP3
    AP2 --> AP3
    AP3 --> AP5
    AP4 --> AP5
```

### Wave `AP0` — Rung 0.5 `q-agentic-eval` Harness & Quantization Audit (`~30 min`, Local `$0.00`)

- **Goal:** Stand up zero-Docker `AgenticPPL` + `AgenticBPB` + `c2_bpb_full` + `Δlog_odds_close` evaluation over `psionic-qwen4-serve` (`/v1/completions` / `/v1/logprobs` prefill mode) and calibrate it against our known live `TB 4.1` / `TB 2.0` checkpoints.
- **Files to Create:**
  - `runtime/tbench/agentic_bpb.coax` (`#authority` byte-span mapper, `2.0`-bit token/range capper, `c2_bpb_full`, `causal_check`, `0` surviving mutants).
  - `evals/agentic-ppl/run-agentic-eval.ts` (builds frozen observation-masked vs. full contrast bank from `tb41_dev` + `tb2_anchor12_dev` `ATIF-v1.8` traces — **never** `tb41_confirm` or `tb41_vault`).
- **Immediate Experiments to Run Locally:**
  1. **Sanity Inversion Test:** Verify on `{Olmicro-275M-base, Qwen4-35B-A3B-UD-IQ2_XS, Qwen4-35B-A3B-Q4_K_M, Qwen4-35B-A3B-Q8_0, Inkling-2-Mini}` that raw full-trace PPL is noisy/inverted while `AgenticPPL` and `c2_bpb_full` rank models monotonically with live coding `Pass@1`.
  2. **`MASTER_SPEC` Research Question `Q1` Fast Sweep (`16 GB` Repack Pareto Knee):** Score `{Q8_0, Q4_K_M, IQ4_XS, IQ3_XXS+Q4_K-trunk, UD-IQ2_XS}` and `{kv_q8, Hadamard q4_0}` on `c2_bpb_full` + `Δlog_odds_close` in **12 minutes total** instead of 12 hours of Docker runs, then promote only the top 2 Pareto candidates to live Rung 2 `tb41_dev` verification!

### Wave `AP1` — From-Scratch `Q-Inkling-23M` Speedrun & Knockout Lab (`~2.5–4 hrs`, Local M5 Max / RTX 4080 or 1× Cloud GPU)

- **Goal:** Reproduce the `22.8M` non-embed (`56.3M` total) coding-agent emergence milestone inside OpenAgents + Psionic and lock our exact recipe before scaling to `103M–905M`.
- **Concrete Steps:**
  1. Train `CopyTikTok-32K` (`32,768` vocab: `256` raw bytes + Agent Q XML special tokens `<think>`, `</think>`, `<tool_call>`, `</tool_call>`, `<exec_call>`, `</exec_call>`, `<epoch_ledger>` + BPE merges) over `1 GB` of decontaminated `Q-Trace-Mix v1` using `vendor/psionic/psionic/lib/bpe-train.coax` (`roundtrip_check == 100%`).
  2. Train `Q-Inkling-23M` (`12` layers, `d = 384`, `DualSurface`, 9-role loss with `C4 = 1.00` closing protection, `ShardedInklingMuonH`, `TF-MTP-2`) at `32,768` sequence length on `~1.0B–1.6B` packed trace tokens.
  3. Run **`FRAC = 0.1` (`15–20 min`) single-factor knockouts** verifying each component beats noise on `c2_bpb_full`:
     - `- DualSurface` (expect `+0.007..+0.009` BPB regression),
     - `C4 closing weight 1.00 -> 0.05` (verify reproduction of the `-2.9 nat` closing log-odds shift and unclosed `<tool_call>` spike),
     - `1-pass (L=1)` vs. `2-pass looped (L=2)` at matched wall-clock time.
  4. Export `fold_surface()` GGUF (`36 MiB` `Q4_K_M`, `108 MiB` `BF16`) and run live end-to-end `/tbench` container smoke on `evals/paper-lab` (`p_ei_01`, `p_fc_01`, `p_sp_01`) + `tb2_anchor12_dev` paired with Agent Q's `Step-0` + `13` Class-E exact cores!

### Wave `AP2` — Trace-Native `Layer 2.5` Sidecar & Speculative Drafter (`~3–6 hrs`, Local M5 Max / `coderos-4080`)

- **Goal:** Replace `Olmicro-275M-base` (`admitStatus="base_model_chat_refused"`, [`baselines/q3-classe-sidecars-receipt.md`](baselines/q3-classe-sidecars-receipt.md)) with a **real trace-trained neural sidecar** and measure its impact on Agent Q's `TB 4.1` speed and `Pass@1`.
- **Two Paired Arms:**
  - **Arm A (`Q-Inkling-103M`, from scratch on `Q-Trace-Mix v1`):** `322 MiB` BF16 / `105 MiB` `Q4_K_M`, `32K` native trace context.
  - **Arm B (`Olmicro-275M-Agentic`, continual mid-training via `olmicro-bwd.coax` + `olmicro-midtrain.coax`):** Starts from `allenai/Olmicro-275M` (`525.5 MiB` BF16, mandatory `FP32` GDN state, exact OLMo-3 pre-tokenizer verified), trained for `1B–2B` tokens on `95%` `Q-Trace-Mix v1` + `5%` S5 Coax/math replay.
  - **Bonus Arm C (`Q-Inkling-103M-QwenVocab` Drafter):** `103M` `Q-Inkling` backbone using `Qwen4`'s frozen `248,320` embedding projection (`d_proj = 768`), trained via top-$K$ sparse KL (`psionic/lib/post-train/distill.coax`) + `Q-Trace-Mix` to draft `K = 4..6` tokens/step for `psionic-qwen4-serve`.
- **Falsifiable Promotion Gate (`LAW-TB-004` / `DEAD-TB-004` Compliant):**
  - Per `DEAD-TB-004`, the sidecar NEVER injects advisory critique prose into `Qwen4`'s prompt. It operates strictly in its typed **`Judgment` algebraic role** (`olmicroCurator.ts`: ranking `Step-0` candidate spans, scoring `Predict-Before-Verify` calibration, and ranking `ObsMask` eviction candidates) or as a **lossless speculative drafter** (`100%` target-verified greedy parity).
  - Must clear Rung 2 (`tb41_dev`) & Rung 3 (`tb41_confirm`) reducing mean `T_agent` or $\mathcal{L}(\pi)$ by $\ge 15\%$ (or lifting `Pass@1` $> 2\sigma$) while keeping `36 GB` Mac wired footprint `< 22.0 GiB` (`MASTER_SPEC` `Q3`).

### Wave `AP3` — Scaling `Q-Inkling-341M` & `Q-Inkling-905M` Sovereign Local Coders (`~3–8 hrs`, `8×H100` E2EE Tunnel or Spot TPU `v6e-8`)

- **Goal:** Train `Q-Inkling-341M` (`270 MiB` Q4) and `Q-Inkling-905M` (`640 MiB` Q4 / `1.98 GiB` BF16) over `10B–20B` multi-epoch tokens (`3–4` epochs over `~5.8B` unique clean trace tokens) and test the **Full-Stack Hybrid Micro-Agent Hypothesis**:
  > *How much of the gap between a `905M` model (`34/91` `SWE-bench` `subset91` in vanilla `mini-swe-agent` bash-only harness) and `35B` models closes when that `905M` model runs inside Agent Q's co-designed harness (`< 250 ms` `Step-0` repo briefing + `QSymbolicStateLedger` + `Qwen4XmlToolDfa` + `13` Seam-2 Class-E `binary64` exact cores + zero-cost `finish`-first `k=2` worktree verification)?*
- **Product Unlock:** Gives OpenAgents iOS (`apps/ios/`), Android (`apps/android/`), browser/WebGPU, and `8–16 GB` laptops an **offline `$0.00` sub-gigabyte coding model** that speaks the exact same XML `<tool_call>` + `<exec_call>` + `<epoch_ledger>` protocol as `Qwen4-35B-A3B`!

### Wave `AP4` — `Qwen4-35B-A3B` 32K–64K Agentic Mid-Training Before `GSPO` on Spot Cloud TPUs (`~4–6 hrs`, `v6e-8` / `v6e-16`)

- **Goal:** Upgrade `psionic/docs/post-training/tpu-qwen4.md` (`#1184` / `#1186`) by inserting a **zero-sandbox, high-MXU-utilization Agentic Continual Pre-Training (`CPT`) stage** between upstream `Qwen/Qwen4-35B-A3B` (`BF16`) and Stage-2 `GSPO` RLVR:
  1. Load `Qwen4-35B-A3B` on Spot `v6e-8` (`Regime A`: `MoE-LoRA` `r_attn=32, r_exp=8` + `blk.40` MTP, `13.3 GiB/dev` HBM) or `v6e-32` (`Regime B`: full `35.9B` trunk).
  2. **Freeze `per_layer_token_embd` (`20.48B` PLE table)** and **freeze `QSA` `indexer.{q_proj,k_proj}`** (per §1.3 & `tpu-qwen4.md` §6.3); enforce `ssm_state_bits == 32` (`FP32` chunkwise-WY GDN backward).
  3. Train on `32K–64K` packed `Q-Trace-Mix v1` (`90%` multi-harness + Agent Q traces with 9-role loss `C4 = 1.00`, `10%` S5 Coax `#authority` + math replay, joint `blk.40.nextn` $\lambda_{\text{mtp}} = 0.15$).
  4. Gate every `100` steps in `< 90 s` using **`q-agentic-eval` (`AgenticPPL` + `c2_bpb_full` + `SF_DRIFT_MAX`)**, then hand the winning checkpoint directly into Stage-2 `GSPO + Keep Routing` multi-turn RLVR and export `Q4_K_M` / `UD-IQ2_XS` GGUF v3 to `psionic-qwen4-serve`!

### Wave `AP5` — `Pumpkin`-Style Git + `git-bug` Autonomous Speedrun Swarm (`8–72` Agents)

Drawing directly from `FrontierCS/Pumpkin` and the `4,921`-agent-hour `SWE-PreTrain` swarm forensics ([`04-pumpkin-and-72-agent-git-swarm.md`](../research/swe-pretrain/04-pumpkin-and-72-agent-git-swarm.md)), Wave `AP5` upgrades how OpenAgents runs parallel research swarms across `Agent Q` (`$0.00` local), `Antigravity` (`Neon` / `Carbon`), `Claude` (`Opus` / `Sonnet`), and `Codex` (`Astra`):

1. **Git + `git-bug` (`refs/bugs/*`) Shared Research Forum:**
   - Every agent pushes candidate branches under `<agent-id>/<exp-slug>` and records structured hypotheses, autopsies, and knockout tables as **`git-bug` issues** stored inside git object refs (`refs/bugs/*` — zero external SaaS tracker, offline/Tailscale syncable via `git fetch origin 'refs/bugs/*:refs/bugs/*'`, zero merge conflicts on shared Markdown files!).
2. **Queue-Age Preservation Across Candidate Hot-Swaps (`70.5%` Queue-Waste Fix):**
   - In `SWE-PreTrain`, `40%` of GPU submissions were `cancelled` (largely self-cancellations where an agent spotted a bug or rebased onto a newer trunk and lost its FIFO queue position, wasting `70.5%` of wall-clock hours waiting!).
   - **Broker Rule (`~/.openagents/tbench/scheduler/gpu-*.queue.json`):** Each agent holds at most `1` pending GPU ticket `{ agentId, firstQueuedAtMs, commitSha, smokeReceiptSha }`. Updating `commitSha` while `state == "queued"` **preserves `firstQueuedAtMs`**!
3. **Mandatory Pre-Queue Fast Smoke Lane (`< 30 s`):**
   - Before any commit is allowed to enter the full GPU training or `TB 4.1` evaluation queue, it must pass an automated `< 30 s` smoke check (`8`-window `256`-row-padded `causal_check` + `1`-turn tool-call parse smoke), eliminating the `10.1%` runtime-crash rate (OOMs, shape typos, compilation errors) before touching scarce shared GPUs.
4. **Role Partitioning: Frozen Trunk for Data/Harness Proposers vs. Parity-Gated Kernel Specialists:**
   - Kernel specialists optimizing Coax Metal 4 / CUDA attention or `sconv` tiles work in a separate lane gated purely by **exact-math parity (`max_abs_logit_diff <= 7.9e-5`, step-1 loss diff `<= 1e-4` vs. FP32 reference)** + wall-clock step speedup (`ms/step`).
   - Data, loss, and harness proposers branch from a **pinned trunk kernel commit** and must validate every multi-knob candidate via **`FRAC = 0.1` (`10%` horizon) single-factor knockouts** (`drop component X -> if metric holds, delete X`) before claiming a promotion.
5. **Credential-Free Worker Isolation (`LoopbackProviderProxy` + `Pumpkin` Env Pinning):**
   - Autonomous swarm workers run inside `world.macos-microvm` / `world.linux-seccomp` / `oa-vmm` talking strictly to `LoopbackProviderProxy` (`oa_lbp_*` RAM tokens, `0` raw API keys in child `process.env`, pinning `GOOGLE_GEMINI_BASE_URL` for `agy` and all `9` `ANTHROPIC_*_MODEL` / `CLAUDE_CODE_SUBAGENT_MODEL` variables for `claude` so subagent calls never leak outside the metered route).

---

## 6. Psionic & Harness Engineering Additions (`vendor/psionic/` + `packages/agent/`)

| Component | Target File(s) | Exact Engineering Contract |
| :--- | :--- | :--- |
| **`#authority` `q-agentic-eval` Scorer & Gate** | `runtime/agent/q_agentic_bpb.coax` *(shipped)* | Observation-gain byte mask admission, `2.0`-bit token/range caps (`AgenticPPL`), UTF-8 `AgenticBPB`, `c2_bpb_full`, `Δlog_odds_close` (`-150` mnat floor), `roundtrip_check`, `offsets_check`, `1e-3` `causal_check`, queue-age preservation; **`93` mutants, `0` survivors** |
| **`CopyTikTok` Agentic BPE Builder** | `vendor/psionic/psionic/lib/bpe-train.coax` + `tools/train-q-bpe.coax` | `32,768`-token exact byte-level BPE with reserved Agent Q XML control IDs (`<think>`, `<tool_call>`, `<exec_call>`, `<epoch_ledger>`) and `PST5` binary export |
| **`Q-Inkling` Forward/Backward & `DualSurface`** | `vendor/psionic/psionic/lib/inkling/{arch,bwd,dual-surface,muonh}.coax` | `5:1` SWA-1024/Full-32K GQA, `EOS`-isolated 4-tap `sconv` (2-pass adaptive register-tiled backward), `1,024`-lag `d_rel=16` relative bias, Block Attention Residuals, `DualSurface` + `fold_surface()`, `ShardedInklingMuonH` (`PE-NorMuonH` + `RowEq-AdamH`), `TF-MTP-{2,3}` (`<= 7.9e-5` parity vs. FP64 oracle) |
| **`256`-Row Prefill Alignment & Closing Bias** | `vendor/psionic/psionic/platform/{qwen4,inkling}-serve.c` | Pad prefill batches to `256`-row multiples (`<= 4.6e-5` prefill/decode parity); add optional `closing_token_bias_nats` active inside open tool argument spans |
| **Shadow-Verified 4-Step Stuck Detector & `finish`-First Selector** | `packages/agent/src/q/stepZeroAndGuards.ts` | Supplement `falsifiedDeadEnds` with deterministic abort/recompile on `4` consecutive identical `(normalized_action, normalized_observation_hash)` pairs (`McNemar p = 1.0`, `0` lost solves across `182` paired runs in `SWE-PreTrain`); when running multi-rollout `Pass@k` / worktree best-of-$N$, rank cleanly verified/`finish`-submitted episodes ahead of horizon-exhausted diffs |

---

## 7. Pre-Registered Anti-Patterns ("Do Not Port" Ledger)

To save hundreds of GPU and agent hours, the following seven plausible ideas — already falsified empirically in `SWE-PreTrain`, `AgenticPPL`, and Agent Q's own `DEAD-TB-*` ledger — are **pre-registered as dead ends**:

| # | Plausible Idea | Empirical Failure in `SWE-PreTrain` / `AgenticPPL` / `Agent Q` | Mandatory Alternative in OpenAgents |
| :---: | :--- | :--- | :--- |
| **1** | **Gate models or quantizations on raw full-trajectory perplexity (`ΔPPL`)** | Ranks `Terminal-Bench` models **backwards ($\rho = -0.88$)** because `58.9%` terminal stdout bits dominate variance with inverted sign | Always gate on **`AgenticPPL` (`obsgain-easy`, 2-bit cap) + `AgenticBPB` + `c2_bpb_full` + `Δlog_odds_close`** |
| **2** | **Add a `100+ GB` static hashed 2/3-gram embedding table (`ANVIL2` / unfrozen `20.48B` `PLE`) for 32K coding** | `130 GB` `ANVIL2` table moved 32K `AgenticBPB` by **`-0.0001` (zero gain)** because `79.8%` of arg bytes are already copied at `0.095` BPB from 32K context | Use **compile-away `DualSurface` (`0` inference bytes, `-0.0087` BPB)** + Agent Q's **dynamic per-session `/v1/workspace-context` drafter**; freeze `Qwen4` `per_layer_token_embd` in TPU CPT |
| **3** | **Train exclusively on `tool_args` (`w = 0` on `<think>`, prose, and tags) or down-weight closing `</tool_call>` / `"}}` tokens** | Argument-only loss degraded BPB by **`+0.05..+0.12`**; `0.05` wrapper weight shifted closing log-odds by **`-2.92 nats`**, tripling unclosed calls and collapsing `subset91` `13/91 -> 5/91` | Use the **9-role schedule (§4.3)** keeping `<think>` at `0.20` and **closing delimiters (`C4`) at `1.00`** (`==` body copy weight) |
| **4** | **Filter training corpus to `resolved == 1` ("successful trajectories only")** | Degraded `AgenticBPB` by **`+0.0026..+0.0072` (`+5.5 SD`)** by discarding valuable error-diagnosis and repo-search transitions | Keep **both `resolved=0` and `resolved=1`** trajectories with an explicit `<trajectory_meta resolved="0\|1"/>` header (`loss_mask = 0` on header) |
| **5** | **Quantize `lm_head` matmul to naive `FP8` during pre-training / mid-training** | Degraded `AgenticBPB` by **`+0.0106` (`+8.2 SD`)** — wiping out multiple architectural wins at once | Keep `embed` and `lm_head` in **`BF16` with `FP32` accumulation** during training |
| **6** | **Online `lm_head` Test-Time Adaptation (TTA) on evaluation trajectories** | Once calibration wall-clock (`~40–60s`) is returned fairly to training steps, online `lm_head` TTA **ties or loses (`+0.0017` BPB)** while breaking stateless `Snapshot B` serving | Put adaptation into **compile-away `DualSurface`**, `Snapshot B` exact KV/GDN prefix caching, and `/v1/workspace-context` copy-drafting |
| **7** | **Use `AgenticPPL` to reject RLVR (`GSPO`) or L3 symbolic harness gains** | RL lifts `TB 2.1` `+10–17 pp` while single-pass teacher-forced `AgenticPPL` stays flat (`2.29 -> 2.31`) | Enforce **`AP-GATE-BOUNDARY` (§2.4)**: `q-agentic-eval` gates L1/L2.5/L4 weights & quantizations; live Rung 1–3 Harbor/Docker rollouts gate RLVR & L3 harness logic |

---

## 8. Quick-Start Experiment Checklist (Where to Begin Today)

If you want to start running experiments immediately on this Mac (`M5 Max 128 GB`) + `coderos-4080` (`16 GB` CUDA):

1. **Step 1 (`Wave AP0`, today, `$0.00`):** Implement `runtime/tbench/agentic_bpb.coax` (`0` mutants) + `evals/agentic-ppl/run-agentic-eval.ts` over `tb41_dev` `ATIF-v1.8` traces; run the 12-minute quantization & KV sweep across `psionic-qwen4-serve` (`Q8_0`, `Q4_K_M`, `UD-IQ2_XS`, `kv_q8`, `q4_0`) and record the first `q-agentic-eval` baseline table in `docs/agent-q/baselines/`.
2. **Step 2 (`Wave AP1`, local overnight or single GPU):** Build `CopyTikTok-32K` with `vendor/psionic/psionic/lib/bpe-train.coax` on a decontaminated `Open-SWE-Traces` + `Agent Q` slice and train `Q-Inkling-23M` (`DualSurface` + 9-role `C4=1.00` + `MuonH`) to watch agentic tool-calling emerge from random weights in ~2.5 hours.
3. **Step 3 (`Wave AP2`, local M5 Max):** Train `Q-Inkling-103M` (and/or agentic-CPT `Olmicro-275M`) to replace `Olmicro`'s `base_model_chat_refused` placeholder in `olmicroCurator.ts` and test `Q-Inkling-103M-QwenVocab` as a trace-native speculative drafter for `Qwen4-35B-A3B`.

---

## 9. Empirical Execution Writeup (`Waves AP0–AP2` Live Apple M5 Max Results & Lessons)

To test the core claims of Sections `1`–`7` directly on OpenAgents hardware (`Apple M5 Max 128 GB`, `$0.00` local MPS compute), we built and ran the standalone **`q-agentic-pretrain`** suite ([`evals/agentic-pretrain/`](../../evals/agentic-pretrain/README.md)) backed by `#authority` [`runtime/agent/q_agentic_bpb.coax`](../../runtime/agent/q_agentic_bpb.coax) (`93` mutants, `0` survivors). Full machine-readable telemetry and per-arm tables live in [`baselines/ap0-ap2-agentic-pretrain-receipt.md`](baselines/ap0-ap2-agentic-pretrain-receipt.md) ([`JSON`](baselines/ap0-ap2-agentic-pretrain-receipt.json)).

### 9.1 Headline Results Across `9` Trained/Evaluated Checkpoints

| Arm (`evals/agentic-pretrain`) | Params (`Non-Embed / Total`) | `Open-SWE` Raw PPL | `Open-SWE` `AgenticPPL` | `Open-SWE` `c2_bpb_full` | Closing Log-Odds (`nats`) | Live `pytest` `Pass@1` (`Tier A`) | Unclosed Calls |
| :--- | :---: | ---: | ---: | ---: | ---: | :---: | :---: |
| **`Q-Inkling-23M-Full`** (`199.5 s`) | `19.69M / 24.20M` | `2.647` | **`1.537`** | **`0.9741`** | **`+5.438`** | **`8 / 16`** (**`7 / 8`**) | **`0.00%`** |
| **`Q-Inkling-23M-Full` + `k=3` `finish`-First** | `19.69M / 24.20M` | `2.647` | `1.537` | `0.9741` | `+5.438` | **`8 / 16`** (`100%` of `Pass@3`, vs `5/16` `k=1`) | **`0.00%`** |
| **`Q-Inkling-7M-Full`** (`102.2 s`) | `6.60M / 9.60M` | `2.933` | `1.601` | `1.0975` | `+4.946` | `7 / 16` (`6 / 8`) | `8.96%` |
| **`Knockout-No-DualSurface`** | `19.69M / 25.98M` | `2.661` | `1.561` | `0.9757` | `+6.284` | `9 / 16` (`7 / 8`) | **`21.43%`** |
| **`Knockout-Closing-C4-0.05`** (`Menon trap`) | `19.69M / 24.20M` | `2.654` | `1.534` | `0.9785` | **`+3.205` (`-2.233`)** | `8 / 16` (`7 / 8`) | `6.15%` (`+40.5%` len) |
| **`Knockout-Closing-C4-0.05` + `+3.0 nat` Bias** | `19.69M / 24.20M` | `2.654` | `1.534` | `0.9785` | *(decode `+3.0`)* | **`8 / 16`** (`7 / 8`) | **`3.12%`** (`-26.5%` len) |
| **`Knockout-Uniform-Loss`** (`w = 1.0`) | `19.69M / 24.20M` | **`2.329` (best raw!)** | `1.590` | `0.9964` | `+5.317` | `7 / 16` (`6 / 8`) | `3.12%` |
| **`Knockout-Resolved1-Only`** | `19.69M / 24.20M` | `2.769` | `1.563` | `1.0050` | `+6.601` | `8 / 16` (`7 / 8`) | `0.00%` |
| **`Knockout-Plain-Code-Only`** (`0%` traces) | `19.69M / 24.20M` | `2.805` | `1.720` | `1.3361` | `-11.640` | **`0 / 16`** (`0 / 8`, `16/16` stuck) | `0.00%` |
| **`Olmicro-275M-Base`** (Web-Pretrained) | `197.9M / 275.0M` | `1.738` | `1.696` | `0.9635` | `n/a` | **`0 / 16`** (`0 / 8`) | **`100.0%` (`644`)** |
| **`Olmicro-275M-Agentic-CPT`** (`72.0 s`) | `197.9M / 275.0M` | `1.448` | **`1.207`** | **`0.3683`** | `n/a` | `0 / 16` (`0 / 8`) | **`0.00%` (`0`)** |

### 9.2 Architectural & Engineering Lessons Learned From Running It Live

1. **Byte Physics & Raw Perplexity Inversion Hold Out-of-the-Box on Multi-Harness Traces:**
   - Across `482` decontaminated 5-harness `nvidia/Open-SWE-Traces` runs (`claudecode`, `openhands`, `sweagent`, `minisweagent`, `opencode`), raw `<tool_response>` stdout (`C9`) is **`62.27%`** of UTF-8 bytes while `<tool_call>` arguments (`C1+C2`) are **`5.46%`**, with **`62.49%`** of argument bytes copied directly from earlier session context (`>= 6`-byte prefix match).
   - Consequently, both `Olmicro-275M-Base` (`Raw PPL = 1.738`) and `Knockout-Uniform-Loss` (`Raw PPL = 2.329`) beat `Q-Inkling-23M-Full` (`2.647`) on naive perplexity by predicting `C9` stdout, yet lose on live `pytest` execution — driving `-Raw Full PPL` Spearman correlation to **`-0.1667`**, whereas `-AgenticPPL` (`obsgain-easy`, `2.0`-bit cap) flips correlation positive to **`+0.5167` (`+0.6834` swing)**.
2. **Two Subtle Training Bugs That Break Packed Micro-Agents Unless Explicitly Handled:**
   - **Per-Document RoPE Position Reset (`_compute_doc_pos_ids`):** Packing variable-length trajectories into dense windows without resetting RoPE positions at `EOS` / `doc_id` boundaries causes every trajectory trained at offset `150..384` to fail at `pos = 0` during live sandbox inference. Resetting `pos_ids` to `0` at every `doc_id` transition (`model.py`) is mandatory alongside `EOS`-isolated `sconv` and block-diagonal attention masks.
   - **Avoid Duplicating File Paths Inside `0.20`-Weighted `<think>` Spans for Sub-`30M` Models:** When `<think>` explicitly echoed file paths before `<tool_call>`, the `0.20`-weighted `<think>` span learned noisy path priors and the `1.00`-weighted `<parameter=path>` copied from `<think>` rather than `<step_zero_briefing>`. Keeping `<think>` conceptual (`hypothesis + strategy`) forced `<parameter=path>` to attend directly to `<step_zero_briefing>`, jumping Tier-A live `pytest` solves to **`7 / 8` (`87.5%`)**.
3. **Menon Closing-Token Trap + Zero-Cost Decode Rescue Confirmed:**
   - Setting `C4 = 0.05` dropped closing-tag log-odds by **`-2.233 nats`**, inflated generated arguments by **`+40.5%`** (`59.8 -> 84.0` bytes/call), and introduced `6.15%` unclosed calls; adding `closing_token_bias_nats = +3.0` (`-ln(0.05)`) inside open `<tool_call>` spans halved unclosed calls (`3.12%`) and restored `61.7`-byte arguments without retraining.
4. **Honest `2.7M`-Token Scale Boundary (`Tier A` `87.5%` vs. `Tier B` `12.5%`–`25.0%`):**
   - At `2.70M` laptop tokens (`199.5 s`), `DualSurface` wins on parameter count (`-1.78M`), throughput (`+9.7%`), `Open-SWE` `AgenticPPL` (`1.537` vs. `1.561`), `c2_bpb_full` (`0.9741` vs. `0.9757`), and XML closure (`0.00%` vs. `21.43%` unclosed calls), while compiling away with `0.00e+00` logit error. However, multi-subword OOD identifier reassembly (`Tier B`: `1/8` on `Full`, `2/8` on `No-DualSurface`) requires multi-billion-token `CopyTikTok-32K` training (`Wave AP3`).
5. **Empirical Confirmation of Psionic `Olmicro` Invariant #1 (`FP32` GDN State) & Atomic XML Vocab Requirement:**
   - PyTorch `torch.autocast("mps", dtype=torch.bfloat16)` silently downcasts `Olmicro`'s `32×32` Chunkwise WY Gated DeltaNet state matmuls unless guarded by an inner `torch.autocast(..., enabled=False)` scope — immediately triggering recurrent `NaN`s on long `Open-SWE` contexts and confirming `psionic/docs/targets/olmicro.md` Invariant #1. With `FP32` GDN enforced, `72 s` (`322K` tokens) of 9-role CPT takes `Olmicro-275M` from `644` unclosed tags (`100%` failure) to **`0` unclosed tags** and `c2_bpb_full = 0.3683` (ready for single-turn `Layer 2.5` `olmicroCurator.ts` scoring), while showing that full multi-turn `Olmicro` patching (`Wave AP2b`) should splice atomic XML control tokens into `Olmicro`'s `100,352` BPE table and train at `seq_len >= 4096`.
