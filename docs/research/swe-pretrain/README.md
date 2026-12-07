# SWE-PreTrain, AgenticPPL & Pumpkin: Agentic Pre-Training and 72-Agent Git Swarms

**Research date:** December 6, 2026  
**Primary author studied:** Wenhao Chai ([@wenhaocha1](https://x.com/wenhaocha1), Princeton CS / Recursive SI) and collaborators  
**Local reference clones (`~/work/projects/repos/`):** `swe-pretrain`, `AgenticPPL`, `Pumpkin`, `nanoswe`, `NextTransformer`, `slowrun`, `modded-nanogpt`

---

## 1. Executive Summary

Across two companion studies published in late November and early December 2026 — [**AgenticPPL: Perplexity (on what?) is intelligence**](https://wenhaochai.com/blogs/agentic-ppl.html) (Nov 25, 2026) and [**SWE-PreTrain: Solving SWE-bench Tasks with a 22.8M Model**](https://wenhaochai.com/blogs/swe-pretrain.html) (Dec 6, 2026) — Wenhao Chai demonstrates an end-to-end shift in how coding-agent models, architectures, optimizers, and kernels can be discovered and trained:

1. **Plain trajectory perplexity ranks coding agents backwards; action/argument perplexity recovers capability.** On 1,401 `Terminus-2` trajectories, standard full-trajectory bits-per-byte (BPB) correlates **negatively** with `Terminal-Bench 2.1` ($\rho = -0.29$ on 20 dev models, $\rho = -0.88$ on 9 held-out 21–37B models) because terminal output accounts for 58.9% of perplexity and 87% of cross-model variance, where weak models copy surface strings and strong models predict their own next reasoning/command turn. Scoring only the **0.30% of bytes** where a reference model's (`Flint` or `Inkling 2 Mini`) command-token loss drops $>0.5$ bits upon seeing earlier terminal output — and capping per-token misses at 2 bits — flips rank correlation to **$\rho = +0.920$** on dev and **$\rho = +0.733 / +0.788$** (non-reasoning / reasoning) on strictly held-out models and tasks (**`AgenticPPL`**).
2. **Agentic pre-training from scratch — zero web pre-training, zero teacher distillation — lets a 22.8M model solve real `SWE-bench Verified` tasks.** Trained from random initialization in a single 32,768-token-context pass over **1,756,559 decontaminated coding-agent trajectories** (254.97 GB UTF-8 text; 64.65B Llama-3 tokens / 62.88B CopyTikTok tokens across 21 sources and 5 harnesses), a **22.8M non-embedding (`56.3M` total)** model solves **3 / 91** `SWE-bench Verified` `subset91` tasks (including a 25-call fix on `pydata__xarray-4629` where the 22.8M model uses `git stash` to verify pre-existing test failures). Scaling the same recipe to **103M, 341M, and 905M non-embedding parameters** solves **8, 23, and 34 of 91** (`27 / 484` = `5.58%` at 341M and **`43 / 484` = `8.88%`** overall / **`9.49%`** on the 453 zero-patch-overlap offline tasks at 905M), beating a parameter-matched dense `Qwen3` baseline ladder (`0, 5, 15, 25 / 91`) at every scale.
3. **Natural web text (`FineWeb-Edu`) neither substitutes for nor helps agentic pre-training.** A 130M model trained on `FineWeb-Edu` alone scores `2.26` BPB on held-out agent turns vs `0.347` when trained on agent traces; mixing 50% or 90% `FineWeb-Edu` into batches lands at the exact BPB of a trace-only run that has seen the same number of agent-trace tokens. Meanwhile, **63.3%** of held-out tool-argument bytes lie inside $\ge 32$-byte verbatim copies (`80.1%` inside $\ge 16$-byte copies) from earlier in the ~43K-token session — making long-context in-session retrieval, not memorized factual world knowledge or static $n$-gram tables, the dominant regime.
4. **Thinking Machines Lab's `Inkling 2` backbone wins a 16-architecture iso-parameter shootout (`22.8M` non-embedding, `2.60B` tokens) even without recurrence.** Looped 3-pass `Inkling 2 Mini` leads all 32 tested configurations at **`0.1670` Dev AgenticBPB** (vs `0.2048` for `Qwen3`, `0.2050` for `Olmicro`, `0.1962` for `DeepSeek V4.1-Flash`, and `0.2410` for `DeepSeek-V3`), and **single-pass `Inkling 2` (`0.1759`)** still beats every non-Inkling architecture (`GAU++ + DualSurface` `0.1822`, `SenseNova-Loop` `0.1935`).
5. **A 72-agent multi-model swarm (`Neon`, `Carbon`, `Opus`, `Astra`) orchestrated on `FrontierCS/Pumpkin` via Git branches and `git-bug` issues discovered the training recipe and exact-math Hopper kernels.** Over 122.8 hours (Nov 30 – Dec 5, 2026), 71 active agents pushed **2,589 `<agent>/<slug>` branches**, opened **1,632 `git-bug` issues**, and completed **556 valid host-verified GPU runs** on `8xH100` nodes, driving `Dev AgenticBPB` from `0.1538` down to `0.1198` under 1 hour (`sr-40`, Gemini 4 Neon) and **`0.1026`** in 5.8 hours (`sr-66`, Gemini 4 Neon) — within `0.0026` of `Qwen3.6-35B-A3B` (`0.1003`). Host single-factor knockouts distilled four durable wins (single-pass `Inkling 2`, 9-category role-and-copy loss weighting, `CopyTikTok` 32K BPE + compile-away `DualSurface` lexical slice sharing, and `ShardedInklingMuonH` + `PE-NorMuonH` / `RowEq-AdamH` + detached MTP) plus exact-math Triton and Hopper Gluon kernels that sped up 905M training **1.90×** (`5.00s` → `2.63s`/step).

---

## 2. Ecosystem Architecture & Document Index

```mermaid
flowchart TD
    subgraph Metrics["1. Proxy Metrics Without Rollouts"]
        APPL["AgenticPPL (Nov 25, 2026)<br/>0.30% output-conditioned command bytes<br/>2-bit cap · ρ = +0.92 dev / +0.79 held-out TB2.1"]
        ABPB["AgenticBPB (bpb_tool_args)<br/>UTF-8 bits/byte on tool-call JSON arguments<br/>Tokenizer-invariant · 32K/64K causal windows"]
        C2["Tool Args + 0.1 Thinking BPB<br/>Repairs prose/closing-token blind spot<br/>Cross-ladder logit fit ρ = -0.85 to -0.93"]
        APPL --> ABPB --> C2
    end

    subgraph Data["2. Open Agent-Trace Corpora & Evals"]
        OST["nvidia/Open-SWE-Traces v1.1/v2.0<br/>5 harnesses · Scale-SWE + SWE-rebench-V2"]
        NEM["nvidia/Nemotron-SFT-Agentic-v4<br/>634.6K tool_calling + knowledge_agent"]
        CORP["Full Corpus: 1,756,559 sessions<br/>21 sources · 254.97 GB · 64.65B tok"]
        SWEB["SWE-bench Verified (484 offline / subset91)<br/>nanoswe Apptainer closed-loop harness"]
        OST --> CORP
        NEM --> CORP
        CORP --> SWEB
    end

    subgraph Swarm["3. Autonomous Research Infrastructure"]
        PUMP["FrontierCS/Pumpkin (Rust + Starlark)<br/>Deterministic core · sandboxd · closed MODEL_URL<br/>Harnesses: agy (Neon/Carbon), Claude Code (Opus), Codex (Astra)"]
        FORUM["Shared Git + git-bug Forum<br/>72 agents · 2,589 branches · 1,632 issues<br/>556 valid 8xH100 runs + host single-factor knockouts"]
        PUMP --> FORUM
    end

    subgraph Priors["4. Architectural & Optimization Priors"]
        INK["Thinking Machines Inkling 2 Mini<br/>5:1 SWA-1024/Full-32K · 4-tap sconv<br/>Input-cond rel-bias · Block AttnRes"]
        NT["NextTransformer<br/>Iso-FLOPs zoo & Inkling REL"]
        MNG["modded-nanogpt & slowrun<br/>93 speedrun + 39 slowrun 32K ports<br/>MuonH, NorMuon, MTP, SWA"]
        INK --> RECIPE
        NT --> RECIPE
        MNG --> RECIPE
        FORUM --> RECIPE["Validated Swarm Recipe + Exact-Math Kernels<br/>22.8M (3/91) -> 103M (8/91) -> 341M (23/91) -> 905M (34/91)<br/>1.90x faster steps (5.00s -> 2.63s)"]
    end

    ABPB --> FORUM
    CORP --> RECIPE
    RECIPE --> SWEB
```

### Deep-Dive Chapters in This Suite

| Chapter | Focus | Key Contents |
| --- | --- | --- |
| [**01 — AgenticPPL**](./01-agentic-ppl.md) | Zero-rollout agent evaluation via contrastive token perplexity | Why plain trajectory BPB inverts `Terminal-Bench 2.1` rankings; span variance breakdown; 2-agent Carbon search (`Flint` & `Inkling 2 Mini` evaluators); `agenticppl` code/math walkthrough; 2-bit capping; why RL post-training lifts TB2.1 `+10–17` pts without moving `AgenticPPL`. |
| [**02 — SWE-PreTrain Benchmark, Data & Metrics**](./02-swe-pretrain-benchmark-data-and-metrics.md) | Corpus engineering, decontamination, judge invariants, and metric coupling | Upstream dataset schemas (`Open-SWE-Traces`, `Nemotron-SFT-Agentic-v4`, `Scale-SWE`, `SWE-rebench-V2`, `SWE-bench_Verified`); 21-source 254.97 GB table; repo-key leak & DSML hygiene bugs; `judge.py`/`score.py`/`bpb.py`/`clock.py` audit gates; 40 open-weight model zero-shot table; closing-token `-2.92 nat` logit shift & `+2.5 nat` decode fix. |
| [**03 — Architectures, Swarm Recipe & Kernels**](./03-architectures-recipes-and-kernels.md) | 32-entry architecture shootout, speedrun/slowrun 32K ports, scaling ladder, and GPU kernels | Full 32-row `22.8M` architecture table; code-level math of `Inkling 2 Mini` (`inkling_2_mini_p1`) and `GAU++ + DualSurface` (`gau_pp_ds`); why 130 GB hashed $n$-gram tables fail at 32K; `modded-nanogpt` / `slowrun` / `NextTransformer` / `nanoswe` transfers; 4-tier scaling curves (`22.8M`–`905M`); stuck-rule & temperature audits; Triton & Hopper Gluon `1.90×` exact-math kernels. |
| [**04 — Pumpkin & the 72-Agent Git Swarm**](./04-pumpkin-and-72-agent-git-swarm.md) | Sandboxed multi-agent orchestration and decentralized git-forum research | Crate-by-crate architecture of `FrontierCS/Pumpkin` (Starlark IR, pure `decision::Core`, `sandboxd`, credential-free `route`, Docker/EC2/Modal providers, built-in `agy` / `claude_code` / `codex` / `pi` / `qwen_code` / `zcode` layers); forensic audit of the 32-agent pilot (`CLOCK-GAP` & TTA violations); 72-agent `git` + `git-bug` speedrun swarm dynamics & queue-age fixes. |

---

## 3. Primary Sources & Local Clones Audited

> [!NOTE]
> Per OpenAgents untrusted-code policy (`AGENTS.md`), all seven external repositories were cloned with `core.hooksPath=/dev/null` into `/Users/christopherdavid/work/projects/repos/` and inspected strictly via static source reading — zero scripts from external clones were executed on this machine.

### 3.1 Blogs & Experiment Logs

| Source | Published | Canonical URL | Scope |
| --- | --- | --- | --- |
| **SWE-PreTrain Blog** | 2026-12-06 | <https://wenhaochai.com/blogs/swe-pretrain.html> | Main paper-style narrative, 4-tier `Inkling 2` vs `Qwen3` scaling ladder (`22.8M`–`905M`), `pydata__xarray-4629` trace, 72-agent swarm summary, metric coupling, closing-token analysis, and appendix tables. |
| **SWE-PreTrain Experiment Log** | 2026-11-29 (updated through 2026-12-06) | <https://wenhaochai.com/exps/swe-pretrain.html> | Complete lab notebook: 32K `FineWeb-Edu` mixing runs, 136 reproduced `modded-nanogpt`/`slowrun` ports, 31-run $n$-gram control study, 32-entry architecture shootout, 10-entry non-arch ablation, 32-agent GAU audit, 40 open-weight model leaderboard, 72-agent speedrun campaign, `Main Line v2` knockouts, and `SWE-chat` OOD transfer. |
| **AgenticPPL Blog** | 2026-11-25 | <https://wenhaochai.com/blogs/agentic-ppl.html> | Perplexity inversion on `Terminal-Bench 2.1`, span breakdown, 2-agent auto-research (`Flint` & `Inkling 2 Mini`), 2-bit capping, held-out model validation, and RL middle-checkpoint analysis. |
| **AgenticPPL Experiment Log** | 2026-11-21 (updated 2026-11-29) | <https://wenhaochai.com/exps/pretrain-ppl-eval.html> | Nine structured research questions (`Q1`–`Q9`), pre-registered commit `8392775` bootstrap intervals, `Flint` vs `Inkling 2 Mini` byte-Jaccard overlap (`0.21` / `0.065`), and `GPT-6.2 Astra` / `Carbon` rerun spread. |

### 3.2 Cloned GitHub Repositories (`~/work/projects/repos/`)

| Repository | Upstream URL | Audited HEAD | Files | License | Role in Ecosystem |
| --- | --- | --- | ---: | --- | --- |
| **`swe-pretrain`** | <https://github.com/wenhaochai/swe-pretrain> | `c24841d` (`main`) | 1,021 | MIT (+ Apache-2.0 / Llama-3 notices) | `swe_pretrain/{judge,score,bpb,clock}.py`, `data/` builders, `qwen3_130m` trainer, 9 `baselines/arch/*` ports (`inkling_2_mini_p1`, `gau_pp_ds`, etc.), 93 `speedrun` + 39 `slowrun` 32K ports. |
| **`AgenticPPL`** | <https://github.com/wenhaochai/AgenticPPL> | `f6b5ee6` (`main`, `v0.3.0`) | 17 | Apache-2.0 | Single-pass vLLM prompt-logprob scorer (`agenticppl/{cli,data,measure,render}.py`), placeholder span mapper, `capped_bits` & `prob_mean` reducers. |
| **`Pumpkin`** | <https://github.com/FrontierCS/Pumpkin> | `a6f8889` (`main`) | 740 | Open source (FrontierCS) | Rust + Starlark multi-agent sandbox orchestrator (`crates/{decision,gateway,route,runtime,sandboxd,lang,...}`, Docker/EC2/Modal providers, `agy`/`claude_code`/`codex`/`pi`/`qwen_code`/`zcode` harnesses) that ran the 72-agent swarm. |
| **`nanoswe`** | <https://github.com/nanosweb/nanoswe> | `e70bf71` (`main`) | 179 | MIT | Community `SWE-bench Verified` speedrun (12 / 192 B200-h tracks, fork of `karpathy/nanochat`); contributed `subset91` (`eval/ids/v091_ids.json`), `v483_ids.json`, and the offline Apptainer `mini-swe-agent` grading pipeline. |
| **`NextTransformer`** | <https://github.com/Interactive-Active-AI/NextTransformer> | `25138b6` (`main`) | ~600+ | MIT | Compute-matched (`4.672 GFLOPs/tok`, 49.152B ClimbMix tokens) architecture observatory & Arena v2 MCP `gym/`; provided the `inkling_rel` reference implementation given to the SWE-PreTrain swarm. |
| **`slowrun`** | <https://github.com/qlabs-eng/slowrun> | `c6f0fa1` (`main`) | 21 | MIT | Q Labs fixed-data (100M FineWeb tokens), multi-epoch benchmark (`tiny` 15m, `limited` 1h, `two_hour` 2h, `unlimited`); 39 world records ported to 32K in `swe-pretrain`. |
| **`modded-nanogpt`** | <https://github.com/KellerJordan/modded-nanogpt> | `4ea6b93` (`master`) | 2,041 | MIT | Keller Jordan's 8×H100 FineWeb `<=3.28` val-loss speedrun (`45 min` → `0.665 min` in Record `#92` ANVIL2); 93 historical records ported to 32K in `swe-pretrain`. |

### 3.3 Upstream HuggingFace Datasets

| Dataset | License | Scale & Splits | Role in SWE-PreTrain / AgenticPPL |
| --- | --- | --- | --- |
| [`nvidia/Open-SWE-Traces`](https://huggingface.co/datasets/nvidia/Open-SWE-Traces) | CC BY 4.0 | `v1.0` (151K cleaned), `v1.1` (`DeepSeek-V4-Flash-0731`, `Qwen3.6-27B`), `v1.2` (`Qwen3.8-27B`), `v2.0` (`Qwen3.8-Flash-Next` across 5 harnesses) | Primary public `Flash` `train` (`48,035` sessions, `3,447` repos) & `dev` (`495` resolved sessions, `66` repos) splits (`v1.1`), plus major share of the 21-source full ladder corpus. |
| [`nvidia/Nemotron-SFT-Agentic-v4`](https://huggingface.co/datasets/nvidia/Nemotron-SFT-Agentic-v4) | OpenMDW-1.1 | `634,562` records (`549,605` `tool_calling` + `84,957` `knowledge_agent`, 18.88 GB JSONL, synthesized with `Qwen3.5-397B-A17B` & `GLM-5.2`) | Contributed 2 general tool-use sources (`631,962` decontaminated sessions, `4.43B` Llama-3 tokens) to the 1.76M-session corpus. |
| [`AweAI-Team/Scale-SWE`](https://huggingface.co/datasets/AweAI-Team/Scale-SWE) | CC BY 4.0 | `100K` executable task instances across `5,200` repos (`20K` public + `71K` `DeepSeek-V3.2` trajectories, `arXiv:2602.09892`) | Underlying task/environment source for `Open-SWE-Traces` (note: separate `user`/`repo` fields with mixed casing required lowercased `owner_repo` normalization to prevent >50% split leakage). |
| [`nebius/SWE-rebench-V2`](https://huggingface.co/datasets/nebius/SWE-rebench-V2) | CC BY 4.0 | `32,079` tasks (`2.56 GB`) across 20 languages (Python, Go, TS/JS, Rust, Java, C/C++, etc., `arXiv:2602.23866`) | Multilingual GitHub PR task & Docker environment source for `Open-SWE-Traces` (contributed 9 languages in `Flash`). |
| [`princeton-nlp/SWE-bench_Verified`](https://huggingface.co/datasets/princeton-nlp/SWE-bench_Verified) | MIT | `500` human-validated Python GitHub issue-PR pairs across 12 repos (`484` offline-gradable, `453` zero-patch-overlap, `91` in `subset91`) | Downstream closed-loop container evaluation benchmark; strictly excluded from all 21 training sources. |
| [`wchai/AgenticPPL`](https://huggingface.co/datasets/wchai/AgenticPPL) | Apache-2.0 | `2,361` Terminus-2 trajectories (`1,401` dev + `960` held-out) from `Terminal-Lego-Traj-8k` & `terminal-wrench` + precomputed `Flint` byte picks | Zero-rollout single-pass predictor of `Terminal-Bench 2.1` ranking. |

---

## 4. Strategic & Engineering Takeaways for OpenAgents & Psionic

### 4.1 `Inkling 2 Mini` Is Validated as an Exceptional Agentic Backbone — Even Unlooped
OpenAgents already ships local `Inkling 2 Mini` inference in Desktop via Psionic ([`2026-11-30-electron-psionic-inkling-2-mini-spec.md`](../../desktop/2026-11-30-electron-psionic-inkling-2-mini-spec.md)). SWE-PreTrain's controlled 32-entry architecture ablation provides independent, apples-to-apples proof of **why** Inkling 2 punches so far above its parameter count on coding-agent trajectories:
- At `22.77M` non-embedding parameters (`d_model=512`, 12 layers), **3-loop `Inkling 2 Mini` (`0.1670`)** beats dense `Qwen3` (`0.2048`) by **`-0.0378` BPB** (~24 standard deviations) and `Llama 3` (`0.2203`) by **`-0.0533` BPB**.
- Crucially, **single-pass `Inkling 2` (`loop_num_passes=1`, `0.1759`)** at `0.729 GFLOPs/tok` (36% *fewer* FLOPs/tok than `Qwen3`'s `1.135`) still beats every non-Inkling architecture tested. Dropping Inkling's **input-conditioned 1,024-lag relative attention bias** (`inkling_2_mini_p1_nope`) degrades BPB from `0.1759` to `0.1877` (`+0.0118` BPB), proving that input-conditioned relative lag bias + 4-tap causal K/V short convolutions + Block Attention Residuals form a premier local-copying circuit for code and tool calls.
- **Psionic kernel priority:** Unoptimized eager relative-bias attention ran 5× slower than FlashAttention-3 RoPE, which initially masked Inkling's advantage under wall-clock caps. Once `sr-72` and `sr-71` wrote register-tiled Triton and Hopper Gluon band-attention + fused 2-pass short-convolution kernels, 905M step time fell **1.90×** (`5.00s` → `2.63s`). Porting these exact-math relative-bias + 4-tap `sconv` fusion patterns into `vendor/psionic` (CUDA & Metal) directly accelerates both training and long-context prefill for Inkling-family models.

### 4.2 Harness Alignment & Serving Fidelity Make or Break Small Agentic Models
Both `SWE-PreTrain` and `nanoswe` independently corroborate what OpenAgents observed in our own [`2026-12-01-inkling-2-mini-loop-audit.md`](../../audits/2026-12-01-inkling-2-mini-loop-audit.md):
- **Five container-to-training mismatches had to be closed** in SWE-PreTrain before small trace-trained models worked reliably: exact mount path (`/workspace/org__repo__1.0`), persistent interactive shell (matching error/cwd state), resampling invalid tool-call turns up to 3× instead of injecting out-of-distribution format-error prompts, matching mid-session sliding-window stride (`16,384` with `8,192`-token warmup), and stripping git refs/tags at `base_commit`.
- **Train/serve attention & state parity (`nanoswe`):** Fixing two vLLM serving bugs in `nanoswe` — enforcing `SSSL` 8,192-token sliding windows (instead of serving all layers as full 32K attention) and preserving the 1-token `smear` state across CUDA-graph decode — jumped `SWE-bench Verified` `pass@1` from **`11.93%` to `15.65%`** on the exact same checkpoint weights.
- **Per-turn full-window prefill vs bf16 row-padding drift:** Unpadded bf16 logits shift by up to `0.375` across varying row counts; SWE-PreTrain's 256-row-padded CUDA-graph generator achieved `0.0` bit-identical logit match against padded reference and `<= 4.6e-5` against IEEE fp32 across 30K-token multi-turn rollouts.
- **Closing-token logit adjustment (`"}}`):** Down-weighting wrapper tokens (`0.054`) relative to tool-argument tokens (`1.0`) shifts optimal closing-token log-odds by $\ln(0.054 / 1.0) = -2.92\text{ nats}$, doubling bash command lengths and tripling unclosed tool calls (`4.7%` vs `1.5%`). Adding `+2.5 nats` decode bias on the 20 closing tokens cuts unclosed calls by `72–93%` without retraining.
- **4-step identical `(action, observation)` stuck rule + `finish`-first best-of-N:** SWE-PreTrain's paired shadow-stop audit (`182` episodes) proved that stopping after **4 identical `(action, observation)` steps** loses **zero** solves compared to continuing to 8 steps (`McNemar p = 1.0`), and a zero-cost harness selector (`finish` called $\succ$ non-empty diff $\succ$ valid-call exit) lifts `341M` `T=0.3` from `28.0` single-draw to **`40.2 / 91`** across just `K=3` draws.

### 4.3 `AgenticPPL` vs RL Post-Training for `Agent Q` (`Terminal-Bench` Hillclimbing)
- **Fast base/mid-train model screening:** `AgenticPPL` ranks unseen base/instruct models on `Terminal-Bench 2.1` in **2–9 minutes on 1 H100** (single vLLM prompt-logprob pass over `6.2M` held-out tokens, zero Docker containers) with $\rho = 0.79$. In Psionic / Agent Q model-selection pipelines, `AgenticPPL` and `Tool args + 0.1 thinking BPB` (`c2_bpb_full`) are dramatically sharper architectural and data-mixture filters than `FineWeb-Edu` or `all-bytes BPB` (which ranks TB2.1 models **backwards** at $\rho = -0.88$).
- **Crucial limitation on RL / post-training checkpoints:** Across intermediate RL checkpoints of `9B`, `35B`, and `122B` models, `Terminal-Bench 2.1` climbs **+10 to +17 points** while `AgenticPPL` stays flat or slightly worsens. Thus, for OpenAgents' `agent-q-tbench-hillclimb` LoRA/RLVR and harness loops, `AgenticPPL` / `AgenticBPB` should gate **pre-training / mid-training / SFT data & architecture**, while live containerized rollouts remain mandatory for **RL and harness** hillclimbing.

### 4.4 `Pumpkin` & Git-Native Swarm Patterns for OpenAgents Multi-Agent Runs
- **Capability-confined sandboxes with credential-free `MODEL_URL` routing:** `Pumpkin` never injects model provider API keys (`GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`) into agent containers; harnesses (`agy`, `claude_code`, `codex`, `pi`, `qwen_code`, `zcode`) talk to local `sandboxd` using dummy token `"pumpkin"`, while the host `route` enforces allowed models, strips provider-side tools/state, and meters micro-USD budgets.
- **Git + `git-bug` as a lock-free stigmergic research forum:** Having 72 heterogeneous agents (`Neon`, `Carbon`, `Opus`, `Astra`) push code to `<agent>/<slug>` branches and structured experiment notes/hypotheses to `git-bug` (stored inside git objects/refs, zero external DB) while an authoritative host updates `main`'s `README` leaderboard scaled cleanly to `2,589` branches and `1,632` issues.
- **Preventing bundled-diff superstition & queue thrash:** Agents naturally bundle 4–6 speculative tricks per submission and burn >70% of wall time queued on scarce GPUs. Freezing a clean reference trunk (`data_ref v2`), splitting kernel specialists (exact-math parity gated at $\le 7.9 \times 10^{-5}$) from data/optimizer agents, adding a 30-second 8-window pre-queue smoke lane, preserving queue-age across job replacements, and requiring **host single-factor knockouts** turned noisy swarm exploration into a clean, scale-transferable recipe.
