# Small-Model Control Planes and Harness Co-Design for OpenAgents Coding Agents

**Date:** 2026-12-01  
**Anchor evidence:**
- Forensic loop & compaction audit from Antigravity session `7c15601e-372e-4b7f-9f70-b2256098d9c4`: [`docs/audits/2026-12-01-inkling-2-mini-loop-audit.md`](../audits/2026-12-01-inkling-2-mini-loop-audit.md) (session `ses_dcfd6918cffeLUmlyjCY3nA2lD`, follow-up Issues `#14222`–`#14227`)
- Transcript friction baseline: [`docs/audits/2026-11-22-transcript-friction-hillclimb.md`](../audits/2026-11-22-transcript-friction-hillclimb.md)
- Compiler-aware & RLM agent runs: [`docs/research/2026-11-13-compiler-aware-runs.md`](2026-11-13-compiler-aware-runs.md), [`docs/research/2026-11-12-recursive-language-models.md`](2026-11-12-recursive-language-models.md)
- Decision models & Switch loops: [`docs/research/2026-10-29-switch-decision-model-harness.md`](2026-10-29-switch-decision-model-harness.md), [`docs/research/2026-11-13-gemini-decision-1.md`](2026-11-13-gemini-decision-1.md), Psionic Ch 222–225 (`books/psionic/ch223*`–`ch225*`)
- Psionic Olmicro hybrid stack (Part XXIX, Ch 275–284): [`docs/research/2026-11-30-olmicro-assessment.md`](2026-11-30-olmicro-assessment.md), [`docs/verification/psionic-ch276-olmicro-cuda-2026-11-30.md`](../verification/psionic-ch276-olmicro-cuda-2026-11-30.md), [`docs/verification/psionic-ch277-284-olmicro-cuda-2026-11-30.md`](../verification/psionic-ch277-284-olmicro-cuda-2026-11-30.md)

---

## 1. Executive Summary and Core Thesis

In the audited local Desktop coding session `ses_dcfd6918cffeLUmlyjCY3nA2lD` (`psionic/inkling-2-mini`, `ctx=32768`, Apple M5 Max, `$0.00`), the model **found the exact answer to the user's request in the first 25 seconds (12 tool calls)**—locating `cp_turn_info_text` in `apps/openagents-desktop/page/models.coax`, `conversation.coax`, and `web/src/ui/ai/Message.ts`. It then burned **26 minutes and 29 seconds**, **245 LLM requests**, **251 tool calls**, **4,942,813 prompt tokens**, **37 KV prefix cache wipes** (`834.8 s` = `55.7%` of GPU time), and **4 auto-compactions**, never editing `BareApp.ts` and ending in a **13-turn verbatim byte-for-byte infinite loop** until the user manually hit Stop.

The forensic audit in conversation `7c15601e` proved that this collapse was primarily a **control-plane failure**, not a base-model intelligence cliff. Even more importantly, cross-referencing `7c15601e` with our broader transcript audits ([2026-11-22-transcript-friction-hillclimb.md](../audits/2026-11-22-transcript-friction-hillclimb.md), [2026-11-13-compiler-aware-runs.md](2026-11-13-compiler-aware-runs.md)) shows that **frontier models suffer from the exact same failure mechanisms**—read-only paralysis (45–52 calls / `$7.43` with zero edits on `gemini-4-carbon` until a step-12 cue forced an edit on step 13), post-compaction re-read treadmills, scope creep onto dirty repo files, and ungrounded completion claims. Smaller `32K` local models merely hit the wall 5× faster and with zero margin for harness slop.

This leads to a **Three-Layer Coding-Agent Control Architecture** for OpenAgents v1 Desktop (`apps/desktop/`, `web/src/opencode/`, `web/src/server/`, `psionic/`):

1. **Layer 1 — Deterministic `#authority` Control Plane (Zero Stochasticity):** Hard invariants that must *never* rely on LLM compliance: immutable user-goal pinning across nested compactions (`#14222`), bounded compaction budgets and session-scoped working-set filtering (`#14223`), KV-prefix-preserving observation masking and frozen session headers (`#14224`), sliding-window cycle/edit-epoch blocking + `FireLoopMonitor` + read-only spin/step caps (`#14225`), sampler repetition penalties (`#14226`), shell-mutation tracking (`#14227`), git/TCC guards, and deterministic receipt grounding (`FaithCheck`).
2. **Layer 2 — Local Small-Model Semantic Sidecars (`275M–2.7B` Olmicro 64K Hybrids + Calibrated Decision Models):** Fast, `$0.00`-marginal-cost neural controllers running *inside* Layer 1's deterministic guardrails to close the **semantic blind spots** that regexes, hashes, and token counters cannot see: goal drift without exact repeats, scope creep onto unrelated files, goal-conditioned working-set compilation, relevance-aware observation eviction, off-prompt RLM/grep briefing, dynamic local↔frontier escalation, semantic receipt verification, and local FIM / edit-diff drafting.
3. **Layer 3 — Primary Coding Executor (`Inkling 2 Mini` / `Olmicro 2.7B` locally, or Frontier Cloud Model like `Gemini 4 Neon`):** Freed from self-compaction, raw repo-log digestion, dirty-file triage, and loop recovery so its context window and tokens go almost entirely into planning, editing, and running checks.

```mermaid
flowchart TB
    User["User Request (Immutable Goal)"] --> L1Goal["Layer 1: Deterministic Control Plane\n(oaHarnessCore, oaWorkerHarnessPlugin, FireLoopMonitor, Git/TCC Guard, FaithCheck)"]
    L1Goal --> Router["Layer 2a: Calibrated Task & Escalation Router\n(275M Olmicro / System-One Decision Head, Ch 223 & 225)"]

    Router -->|"Bounded local task"| LocalExec["Layer 3a: Local Executor\n(Inkling 2 Mini 32K / Olmicro 2.7B 64K)"]
    Router -->|"Complex / escalated task\n+ distilled working set"| FrontierExec["Layer 3b: Frontier Executor\n(Cloud Neon / Frontier Coder)"]

    LocalExec -->|"Append-only tool calls"| ToolGate["Layer 1 Tool Gate\n(execute.before hard-block, shell->native tracking, MemTrace hashes)"]
    FrontierExec -->|"Append-only tool calls"| ToolGate

    ToolGate -->|"Raw repo/search output"| Scouts["Layer 2b: Off-Prompt RLM Scouts & Async 64K Compactor\n(450M-1.4B Olmicro -> <=1.5K token hash-verified working set)"]
    ToolGate -->|"Incremental step summary"| Supervisor["Layer 2c: Trajectory & Goal-Focus Supervisor\n(275M Olmicro GDN O(1) state -> on_track / scope_creep / spin / escalate)"]

    Scouts -->|"Grounded path:line citations"| L1Goal
    Supervisor -->|"Append-only tail cue or Escalate"| L1Goal
    L1Goal -->|"Final reply + diff + receipts"| Verifier["Layer 1 + Layer 2d: FaithCheck + Semantic Critic\n(Never overrides compiler/tests; catches ungrounded claims)"]
    Verifier --> User
```

**Why this is uniquely actionable for OpenAgents right now:** Over November 30–December 1, 2026, we qualified **Part XXIX of the Psionic book (Ch 275–284)**—bringing up Ai2's Apache-2.0 **Olmicro 4:1 Gated DeltaNet + NoPE 64K hybrid suite (`275M–2.7B`)** bit-exact (`0.000000e+00`) across CPU, Apple M5 Max Metal, and NVIDIA RTX 4080 CUDA (`coderos-4080`), complete with:
- **`428 MiB` VRAM at 256 seq** and **`1,456 MiB` VRAM at full `65,536`-token context** for real `allenai/olmicro-275m-base`, with strictly **`8.38 MiB` O(1) FP32 GDN recurrent state** regardless of sequence length;
- **Bit-exact (`0.000000e+00`) `K=4` GDN state snapshot (`0.934 ms`) and rollback (`0.643 ms`)** on RTX 4080 (`Ch 284`);
- **From-scratch CUDA hybrid training (`0.000000e+00` grad parity)**, **live Apple M5 Max + RTX 4080 Tailscale DiLoCo swarm** (`4.9128 -> 2.7768` val loss in `11.00 MiB` WAN under active 1000× Byzantine attack, `Ch 280`), and **live 300-step zero-SFT GRPO RLVR** (`56.2% -> 77.1%` / peak `81.2%` unseen held-out accuracy, `2.37e-7` FP32 drift, `Ch 281`);
- **Three-checkpoint Quarantine promotion (`Ch 274`)**, **shadow-mode rollout (`Ch 224`)**, and **`H2_ROUTING_ONLY` frozen exact-core seams (`Ch 283`)**.

We do not have to imagine small models helping coding-agent harnesses in the abstract: we already own the exact local inference runtime, the exact coding-agent harness (`web/src/opencode/`), the exact transcript-mining corpus (`opencode.db` + `evals/session-history/`), and the exact RLVR + DiLoCo + Quarantine machinery to train, shadow-test, and ship specialized `275M–1.4B` harness controllers ourselves.

---

## 2. Post-Mortem Synthesis of `7c15601e` and the Control-Plane Boundary

### 2.1 What Actually Broke in `ses_dcfd6918cffeLUmlyjCY3nA2lD`

Conversation `7c15601e` reconstructed the entire 26.5-minute session from `opencode.db` and `psionic-inkling-serve.log`. Six compounding defects turned a 25-second solution into a 245-request spiral:

| RC / Issue | Failure Mechanism Observed in `7c15601e` | Measured Damage |
| --- | --- | --- |
| **RC-1 (`#14222`, P0)** | `extractActiveUserGoal()` (`oaHarnessCore.ts:1791`) failed to unwrap `<conversation-checkpoint>` and let `stripRestoredWorkingSetTail()` slice off `Current user request:`. | `hasUserTask=false` on Compactions #2, #3, #4; **final 128 turns (14 minutes) ran with zero user goal in context**. |
| **RC-2 (`#14223`, P0)** | Additive `maxSum` + `wsMaxBytes` produced **18–22 KiB (~6–7K tok)** summaries stuffed with unrelated pre-existing dirty files (`apps/desktop/linux/main.c`, `windows/main.c`). | Post-compaction turn landed at **27.8K–28.3K / 32.8K (85–86%)**, triggering **double-compaction cascades** 1–2 turns later (`#124→#127`, `#194→#196`). |
| **RC-3 (`#14224`, P0)** | `applyStickyBreakEvenObsMask()` (`oaWorkerHarnessPlugin.ts:365`) used `keepM=2`, `epochThresh=8 KiB`, and skipped `obsMaskBreakEven()` for `psionic`; midnight `core/date` update mutated token 0. | **37 full KV prefix wipes** (`36` to token `3,113`, `1` to token `0`); **`834.8 s` (`55.7%` of GPU time)** wasted on cold re-prefills; `sed` ranges re-read **6–9× each**. |
| **RC-4 (`#14225`, P0)** | `ToolPulse` only matched consecutive `A, A, A` and only appended passive text; `FireLoopMonitor` (`web/src/server/FireLoopMonitor.ts`) was unwired; zero per-turn step cap. | **0 firings** across 188 alternating `A-B-C` calls (`30–36%` repeat rate); **13 consecutive firings** in `#242–#253` without blocking `git diff \| grep`. |
| **RC-5 (`#14226`, P1)** | `InkSampleParams` (`inkling-metal.c:8860`) lacked `presence_penalty`/`frequency_penalty`; `inkling-serve.c` only checked intra-turn loops inside `<\|content_thinking\|>`. | Induction-head copying locked `#242–#254` into **13 byte-for-byte identical 274-token turns** (`gen=274, reason=203`) while the model's own thought said *"Let me stop and think."* |
| **RC-6 (`#14227`, P1)** | `239 / 251` (`95.2%`) tool calls ran through `shell` (`sed -n`, `python3 - <<'EOF'`), bypassing `oaWorkerHarnessPlugin` tracking for `read`/`edit`/`write`; ran directly in dirty main checkout. | `st.editEpoch` stayed `0`, `Completed Edits` stayed empty after 2 `python3` edits to `BareConvexSync.ts`, and 15 unrelated dirty files derailed recovery. |

### 2.2 The Wider Empirical Pattern (Why This Is Not Only an Inkling Problem)

Our earlier audits confirm the exact same structural dynamics on **frontier** models:

- **Read-only paralysis on frontier models ([2026-11-13-compiler-aware-runs.md](2026-11-13-compiler-aware-runs.md)):** On real Issue `#13435`, `gemini-4-carbon` ran **52 calls (`$7.43`, 111 views, 25 repeats)** in baseline mode and **45 calls (`$7.34`, 160 views, 43 repeats)** with compiler intel + working memory—making **zero edits** in either run. Adding one simple step-12 transition cue (*"You have taken 12 steps and changed nothing... Make your first edit in the next step"*) triggered the first edit at step 13, passed all `1,594/1,594` checks, and cut cost **63%** (`$7.43 → $2.76`) and wall time **46%** (`635 s → 341 s`).
- **Compaction amnesia & re-reads across wide repos ([2026-11-12-recursive-language-models.md](2026-11-12-recursive-language-models.md)):** On wide multi-file issues, Microcoder's 37K working state viewed 33 files 75 times, re-reading compacted files from call 6 onward and never editing.
- **Systemic friction across real daily usage ([2026-11-22-transcript-friction-hillclimb.md](../audits/2026-11-22-transcript-friction-hillclimb.md)):** Across 109 real OpenAgents Desktop chats (`$578.74` spend) and 89 Antigravity sessions, **56.8%** of top-level Antigravity sessions (**67.7%** of multi-turn) required user rework/corrections, **21.6%** of Desktop follow-ups were verify/ship nudges, and **17.9%** of local Inkling turns ended with empty replies.

### 2.3 The 2×2 Control Responsibility Matrix: Deterministic Harness vs. Small Semantic Models

Fixing `#14222`–`#14227` is **mandatory Phase 0**—no small model should ever be asked to patch around a broken regex or missing hard limit. The real design question is: **once Layer 1 deterministic fixes are 100% solid, what semantic failure modes STILL slip through, and which small models close them?**

| Failure Class | What Layer 1 Deterministic Harness MUST Own (`#authority` / TS / C) | Residual Blind Spot That Deterministic Rules Cannot Solve | How a Layer 2 Small Model (`275M–2.7B`) Closes It |
| --- | --- | --- | --- |
| **Goal loss & scope creep** | Immutable `originalUserGoal` pinned at byte 0 of every compaction (`#14222`); session-start dirty-path snapshot (`#14223`). | **Semantic drift without goal erasure:** In `7c15601e` Phase 0 (`hasUserTask=true`!), Inkling found `cp_turn_info_text` at turn `#18`, then spent 100 turns over-engineering `BareConvexSync.ts` / `turnEvents.ts` instead of editing `BareApp.ts`. | **Role 1 (`275M` Trajectory Supervisor):** Compares `(pinned_goal, recent_actions, edited_files)` incrementally in O(1) GDN state; flags `scope_creep` or `read_only_paralysis` 4+ turns before hard caps trip. |
| **Compaction bloat & information loss** | Unified per-window byte budget (`<= 6,000` chars on 32K), post-compaction target `<= 12K`, cooldown, `MemTrace` live disk hashes (`#14223`). | **Heuristic truncation drops key discoveries:** `shrinkHeadTail()` and anchor regexes cannot tell that turn `#18`'s 10-line `cp_turn_info_text` snippet is the golden clue while turn `#70`'s 80-line `turnEvents.ts` dump is a dead end. | **Role 2 (`450M–1.4B` Async 64K Compactor):** Runs off-critical-path on the full `32K–64K` history to compile a goal-conditioned `<= 1.5K`-token working set, then Layer 1 verifies every cited file hash via `MemTrace`. |
| **Observation masking & wide-repo digestion** | `keepM=6`, `0.80` pressure, `24 KB` epoch, `10`-turn cooldown, prefill break-even gate, frozen `core/date` (`#14224`). | **Recency ≠ relevance & prompt pollution:** Pure recency masking can evict the one compiler error trace from turn 2 while keeping 6 noisy `rg` dumps; raw multi-file reads rapidly fill a `32K` KV cache. | **Role 3 (`275M` Relevance Scorer + `450M–1.4B` RLM `grep_briefing` Scouts):** Digest raw files *outside* the primary KV cache and rank older observations by goal utility at epoch boundaries. |
| **Loops, thrashing & model exhaustion** | Sliding-window exact/periodic cycle hard-block in `execute.before`, `FireLoopMonitor`, step/read-only caps (`#14225`), sampler penalties (`#14226`). | **Non-identical semantic thrashing & knowing when to escalate:** Varying `sed` ranges (`600,720p` → `605,725p` → `610,730p`) or trying 6 slightly different broken approaches evades signature hashes; hard-stopping leaves the user stranded instead of recovering. | **Role 1 + Role 4 (`275M` Calibrated Escalation Router):** Detects semantic non-progress across distinct commands and decides `refocus_local` vs. `escalate_to_frontier` (handing frontier a distilled `<= 2K` brief). |
| **Tool bypass & malformed actions** | `git status` diff tracking for `shell` edits into `editEpoch` / `Completed Edits`, TCC/git-guard path blocks (`#14227`). | **Shell-vs-native steering & complex script intent:** Models still emit raw `python3` heredocs or subtle mutating pipelines; regex allowlists struggle with arbitrary bash semantics. | **Role 5 (Grammar-Constrained Decode + `275M` Shell Intent Classifier):** Enforces valid native tool schemas at logit time and classifies ambiguous shell commands before execution. |
| **Ungrounded completion claims & sloppy patches** | `FaithCheck` (`oaHarnessCore.ts:1208`) deterministic test/commit/push/edit receipt checks; `EditGround` `.json`/`.py` syntax checks; `DepSync` symbol grep. | **Paraphrased hallucinations & partial goal completion:** Saying *"I added model name and tok/s under messages as requested"* when only a Convex type was edited slips past substring checks. | **Role 6 (`275M–450M` Semantic `FaithCheck` & Diff Critic):** Scores `(pinned_goal, actual_git_diff, tool_receipts, draft_reply)` in `< 150 ms` local prefill to catch missing goal parts before finishing. |

**Principle:** *Layer 1 makes failure impossible to hide; Layer 2 makes success fast, focused, and cheap.*

---

## 3. Why Olmicro Hybrids and Calibrated Decision Models Change the Economics

Earlier attempts to put "critic" or "supervisor" LLMs inside coding harnesses failed in practice for three reasons:
1. **Cloud round-trip latency and cost:** Calling a cloud model on every turn to supervise or compress context adds `500–2,000 ms` per step and burns extra API budget.
2. **VRAM contention and KV explosion on local machines:** Loading a second pure-attention 7B–8B model alongside a primary coding model consumes `6–10 GiB` of weights plus `5–8 GiB` of KV cache at 64K context—unusable on 16–32 GB Macs or 16 GB RTX GPUs.
3. **Uncalibrated free-text chatter:** Asking a generative small model *"is the agent doing well?"* yields verbose, overconfident prose that causes more false alarms than rescues.

OpenAgents now has **two complementary small-model primitives** that eliminate all three bottlenecks simultaneously:

### 3.1 Calibrated Decision Models (System One / Switch Pattern)
- **Existing stack:** `coax/lib/systemone/` (`gemini-decision-1`, `elephant-1`, `mammoth-1`), `psionic/lib/distill.coax` (`Ch 223`), `psionic/lib/shadow.coax` (`Ch 224`), `psionic/lib/route.coax` (`Ch 225`), and the Switch MDP pattern analyzed in [2026-10-29-switch-decision-model-harness.md](2026-10-29-switch-decision-model-harness.md).
- **Why it fits harness control:** A decision model emits **zero output tokens**—only calibrated probabilities over typed questions (`noul` yes/no, `choice` over `2..255` code-enumerated options, `score` over ordinal levels). Code enumerates the legal control actions; the model only picks among them, with explicit calibration thresholds and replayable traces.
- **Measured receipts in this repo:**
  - `coder/tui/route-door-eval.coax`: `44/44` (`100%`) accuracy on engine routing (`gemini-decision-1` and `mammoth-1`), `~520` input tokens (`$0.00005`/route on paid Gemini Decision 1).
  - `books/psionic/ch222`–`ch223`: tiny local encoder answers in `~12 ms` on CPU.
  - `books/psionic/ch225`: learned cost-aware router achieves `0.7663` expected utility vs. `0.6675` static rule and `0.6979` always-large (`94.2%` agreement with oracle), with doubly-robust off-policy evaluation (`0.0075` mean error) directly from logged routing traces.

### 3.2 Olmicro 4:1 GDN + NoPE 64K Hybrids (Psionic Part XXIX, Ch 275–284)
Olmicro fills the exact gap that pure decision encoders cannot cover (long `32K–64K` trajectories and structured text synthesis like compaction, grep briefings, FIM, and patch drafting) while remaining tiny enough to co-reside on a developer laptop:

| Olmicro Scale | Total Params | Layers (GDN / NoPE Attn) | BF16 Weights | Q4 Weights (est.) | 64K Context Mem (Hybrid BF16 KV + FP32 GDN) | Target Harness Sidecar Role |
| --- | ---: | --- | ---: | ---: | ---: | --- |
| **275M** | `275.5M` | `10` (`8` / `2`) | `0.51 GiB` | `~0.17 GiB` | `0.51 GiB` (`8 MiB` GDN + `512 MiB` KV) | Incremental trajectory supervisor, `obsMask` relevance scorer, task/escalation router, `2.7B` speculative drafter, semantic `FaithCheck` |
| **450M** | `454.2M` | `15` (`12` / `3`) | `0.85 GiB` | `~0.28 GiB` | `0.76 GiB` (`12 MiB` GDN + `768 MiB` KV) | Async 64K working-set compactor, `grep_briefing` / RLM read scout, shell-intent classifier |
| **810M** | `810.4M` | `15` (`12` / `3`) | `1.51 GiB` | `~0.48 GiB` | `0.77 GiB` (`24 MiB` GDN + `768 MiB` KV) | Local 64K FIM autocomplete, fast edit-diff applier, parallel codebase scout |
| **1.4B** | `1.42B` | `20` (`16` / `4`) | `2.65 GiB` | `~0.83 GiB` | `1.03 GiB` (`32 MiB` GDN + `1.00 GiB` KV) | High-accuracy offline compactor, local RLM synthesizer, bounded refactor worker on 8–16 GB laptops |
| **2.7B** | `2.69B` | `30` (`24` / `6`) | `5.01 GiB` | `~1.55 GiB` | `1.55 GiB` (`48 MiB` GDN + `1.50 GiB` KV) | Standalone 64K local coding agent for 8–16 GB laptops (where ~20 GB Inkling 2 Mini cannot fit) |

**Verified hardware receipts already on `origin/main` (`allenai/olmicro-275m-base`, strict IEEE FP32 `--fmad=false`):**
- **Bit-exact cross-backend parity:** `0.000000e+00` max abs logit diff across all `100,352` logits between Coax-C CPU, Apple M5 Max Metal (`51.6 tok/s`), and NVIDIA RTX 4080 CUDA (`60.9 tok/s`, `428 MiB` VRAM @ 256 seq).
- **Live 64K-context residency on RTX 4080 (`Ch 279`):** Full `65,536`-token residency consumes **`1,456.00 MiB` VRAM** (`402.66 MiB` BF16 weights + `1,024.00 MiB` FP32 KV on 2 NoPE layers + **`8.38 MiB` O(1) FP32 GDN recurrent state**), `4,096`-token prefill runs at **`301.4 tok/s`**, and decode at `pos = 65,535` produces finite logits.
- **Live bit-exact speculative GDN rollback on RTX 4080 (`Ch 284`):** Snapshotting all 8 FP32 GDN states + conv history (`8.38 MiB`) takes **`0.934 ms`**, restoring on rejection takes **`0.643 ms`**, and replays **`0.000000e+00`** bit-exact logits across all `100,352` vocab entries.

> **Honest engineering constraint (must be cleared in Phase 1 before shipping active sidecars):** Today's `Ch 276` Olmicro kernels use exact scalar `dv_matvec` and 1-thread-per-head `om_attn_causal_gated` (`298 ms/tok` decode at `pos=4096` and `4,816 ms/tok` at `pos=65535` on RTX 4080) to prove strict IEEE parity. Shipping live `<100 ms` sidecars at `8K–64K` context requires adding (1) split-K FlashDecoding on the 2–6 NoPE layers, (2) tiled GEMM / tensor-core prefill, and (3) Q4/Q8 weight quantization while preserving **mandatory FP32 GDN recurrent state** (`OlmicroShipStatus.narrow_ssm_state_refused` in `psionic/lib/olmicro-ship.coax`). Furthermore, Ai2's released Olmicro weights are **base checkpoints only** (`OlmicroShipStatus.base_model_chat_refused`)—every product role below requires targeted post-training (distillation or RLVR) and Quarantine promotion.

### 3.3 Why 4:1 GDN + NoPE Is Uniquely Suited to Harness Sidecars

Three structural properties of Olmicro directly serve coding-agent control loops:
1. **Incremental O(1) state stepping:** When supervising a coding agent turn-by-turn, 80% of the sidecar's layers update a fixed `8.38 MiB` recurrent matrix per step. Together with append-only KV on just 2 NoPE layers (and no RoPE frequency drift thanks to NoPE!), stepping a `275M` supervisor forward by 150 tokens of new tool summary is practically instantaneous and never triggers mid-prefix wipes.
2. **2× larger native window than Inkling 2 Mini:** A `450M` Olmicro compactor has a native `64K` context window (2× Inkling 2 Mini's `32K` window) in `< 1.1 GiB` quantized memory—meaning it can ingest an entire overflowing `32K` Inkling session *in one pass without truncation* to produce a surgical `1.5K`-token working set.
3. **Zero-copy weight sharing across sidecar roles:** Because every role (`trajectory_health`, `obs_relevance`, `compaction_compile`, `faith_verify`, `grep_briefing`, `router`) can share a single frozen or lightly adapted `275M`/`450M` Olmicro backbone with tiny task-specific classification heads or LoRA adapters (under `Ch 283` base-digest verification), **one `~250–500 MB` local model resident in RAM/VRAM can power the entire Layer 2 harness suite simultaneously**.

---

## 4. Eight Concrete Roles Where Small Models Supercharge the Coding-Agent Harness

Each role below maps directly onto existing OpenAgents Desktop / `oa-worker` integration seams.

### Role 1: Goal-Focus & Semantic Trajectory Supervisor ("Semantic `FireLoop`")

- **Integration seam:** `web/src/server/FireLoopMonitor.ts`, `web/src/opencode/oaWorkerHarnessPlugin.ts`, and `web/src/shared/hybrid-offload.ts` (add `trajectory_health` to `SYSTEM_ONE_TASK_KINDS`).
- **Problem solved:** Deterministic `FireLoopMonitor` catches identical failures, exact `A→B→A→B` cycles, and raw token velocity. It *cannot* detect **semantic scope creep** (finding the answer at turn `#18` and spending 100 turns designing an unrequested Convex schema in `BareConvexSync.ts`), **semantic thrashing** (shifting `sed` line ranges by 5 lines each turn), or **read-only analysis paralysis** when the model already holds enough evidence to write the first edit.
- **How it works:**
  - Triggered asynchronously every 3 tool steps (or whenever a non-edit streak hits 6+ steps, or after any compaction).
  - Input: strictly bounded structured state (`immutable_user_goal`, `files_touched_so_far`, `last_6_tool_summaries`, `current_edit_epoch`, `elapsed_steps`, `ctx_fill_pct`)—fed incrementally into a `275M` Olmicro backbone with a calibrated System-One decision head (`Ch 223`).
  - Output: calibrated probabilities over 5 Switch-style typed states (zero free-text generation):
    1. `on_track` → no intervention.
    2. `ready_to_edit` (high confidence model already located target symbols/files and is over-reading) → Layer 1 injects the proven edit-start transition cue ([2026-11-13-compiler-aware-runs.md](2026-11-13-compiler-aware-runs.md)) at the **tail** of the latest tool result (preserving 100% of KV prefix cache!).
    3. `scope_creep` (editing/reading subsystems outside the pinned goal) → Layer 1 appends a crisp 2-line refocus cue quoting the exact pinned user goal and listing the out-of-scope files touched.
    4. `semantic_loop` (varying commands without advancing toward the goal) → Layer 1 tightens `ToolPulse` / `FireLoop` tolerance and forces a strategy pivot or plan summary.
    5. `escalate_to_frontier` (local model demonstrably out of depth after a refocus cue failed) → hands off to Role 4.
- **Why this would have saved `ses_dcfd6918cffeLUmlyjCY3nA2lD`:** At turn `#24`—two minutes in, right after finding `cp_turn_info_text` and pivoting into `turnEvents.ts` / `BareConvexSync.ts`—a calibrated `ready_to_edit` / `scope_creep` signal would have redirected Inkling straight to `BareApp.ts` 24 minutes before Compaction #1 ever fired.

### Role 2: Asynchronous 64K Working-Set Compiler & Goal-Conditioned Compactor

- **Integration seam:** `buildCompactBenchSummary()` and `buildPostCompactWorkingSetSection()` in `web/src/opencode/oaHarnessCore.ts` (`lines 1511–1910`), called from `OpenAgentsEngine.ts`.
- **Problem solved:** Even after `#14222`–`#14223` fix goal amputation and impose a `6,000`-char cap on 32K windows, deterministic heuristics (`shrinkHeadTail`, `extractHighValueAnchors`) cannot separate **verified goal-relevant discoveries** from **abandoned dead ends**. Worse, asking the primary 32K model to summarize itself steals its context window and stalls the turn while waiting on cold prefills.
- **How it works:**
  - When primary context crosses `65%` (long before the `85%` compaction trigger), a background `450M–1.4B` 64K Olmicro sidecar receives the full session transcript + Layer 1's immutable user goal + `MemTrace` file table.
  - Because the sidecar runs **asynchronously** while the primary model is executing tools/thinking, the compiled working set is ready with **zero user-visible pause** when compaction triggers.
  - The sidecar emits a strict, schema-constrained checkpoint (`<= 1,500` tokens on 32K windows):
    - `Verified Findings`: exact `path:line-range` + 1-line summary of confirmed evidence directly relevant to the pinned goal.
    - `Discarded Paths (Do Not Re-Check)`: files/hypotheses already ruled out (directly preventing post-compaction re-read loops!).
    - `Next Concrete Edit`: exact target file + symbol + intended change.
  - **Layer 1 deterministic envelope (non-negotiable):** Layer 1 prepends `## Active User Goal (Immutable)` verbatim, attaches deterministic `[Completed Edits (DONE)]` from `git status` diff vs. session start, validates every file path mentioned by the sidecar against `MemTrace` live disk hashes (dropping any hallucinated path!), and enforces the hard `6,000`-char budget so the post-compaction prompt always lands `<= 10–12K` tokens (`<= 35%` of 32K).

### Role 3: Relevance-Aware Observation Eviction & Off-Prompt RLM `grep_briefing` Scouts

- **Integration seam:** `applyStickyBreakEvenObsMask()` (`web/src/opencode/oaWorkerHarnessPlugin.ts`), `HybridOffloadRouter.ts` (which already defines `grep_briefing` and `summary_compress` in `web/src/shared/hybrid-offload.ts:14-23`), and `coax/lib/rlm/` (`ask` action proposed in [2026-11-12-recursive-language-models.md](2026-11-12-recursive-language-models.md)).
- **Problem solved:**
  1. **Append-only prefix protection vs. context exhaustion:** `7c15601e` proved that mid-prefix observation masking destroys local KV prefix caches (`36` wipes, `13.9 minutes` lost). The best way to keep a `32K` local context clean without wiping KV caches is to **never dump 15 KB of raw `rg`/`sed` noise into the primary prompt in the first place**.
  2. **Recency-blind eviction:** When an epoch boundary or compaction *does* occur, recency alone (`keepM=6`) throws away early high-signal discoveries (like turn `#18`'s `cp_turn_info_text` location or an initial failing stack trace) while retaining recent filler.
- **How it works (two complementary mechanisms):**
  - **Off-prompt `ask` / `grep_briefing` tool (`450M–1.4B` Olmicro):** When the agent searches across multiple files or reads >250 lines to answer a specific question (*"how did the legacy desktop app render model name and tok/s under messages?"*), the harness keeps the raw files in an **off-prompt environment** (exactly the RLM pattern in `coax/lib/rlm/`) and runs a local `450M–1.4B` 64K Olmicro scout over them. Only a crisp, hash-checked `300–500`-token briefing with exact `file:line` citations enters the primary model's append-only KV cache.
  - **Epoch-boundary relevance scoring (`275M` Olmicro):** Only when compaction or a break-even-approved epoch eviction runs, a `275M` scorer grades each past tool observation (`0..3` relevance to the pinned goal + unresolved errors) so critical early stack traces and discoveries survive while noisy logs become 1-line stubs.

### Role 4: Calibrated Multi-Tier Routing & Stateful Local↔Frontier Escalation

- **Integration seam:** `web/src/server/HybridOffloadRouter.ts`, `coax/lib/agent/engine/route.coax`, `psionic/lib/route.coax` (`Ch 225`), `psionic/lib/distill.coax` (`Ch 223`), and `OpenAgentsEngine.ts`.
- **Problem solved:** Today's routing is static: either a user picks local Inkling (and suffers when a task exceeds 32K local reasoning) or picks cloud Neon (and pays frontier prices + cloud latency for trivial repo lookups, titles, prompt suggestions, and single-file tweaks).
- **How it works (bidirectional cascade):**
  1. **Turn-0 cost-utility routing (`Ch 225`):** A calibrated `275M` router predicts `P(success)` per candidate tier (`local_olmicro`, `local_inkling`, `cloud_frontier`) and selects `argmax_k [P(success_k | x) - λ_cost * cost_k - λ_lat * latency_k]`, respecting offline/local-only user preferences and consent ledgers (`coax/lib/agent/engine/route.coax`).
  2. **Mid-turn graceful escalation (Local → Frontier):** If a local coding run trips either Layer 1 `FireLoop` (2 consecutive hard blocks or read-only spin cap) or Role 1 Supervisor (`escalate_to_frontier` above calibrated threshold) AND the user allows hybrid cloud fallback, OpenAgents does **not** dump 245 noisy turns into the cloud model. Instead, it hands Cloud Neon a **Layer-1 + Role-2 distilled rescue brief (`<= 2K` tokens)**: immutable goal, verified `file:line` discoveries, actual `git diff` of any partial edits, and the exact blocker. A 26-minute local death spiral turns into a 15-second, `$0.02` frontier finish!
  3. **Frontier → Local sub-task offload:** When running primarily on a frontier model, `HybridOffloadRouter` routes high-volume auxiliary calls (`grep_briefing`, `summary_compress`, `slop_score`, `conversation_title`, `prompt_suggestion`, `intent_classify`, `btw_question`—already typed in `SYSTEM_ONE_TASK_KINDS`!) to the local `$0.00` `275M–450M` Olmicro server, freeing `psionic-inkling-serve` and saving real cloud USD credits.

### Role 5: Grammar-Constrained Tool Calling & Shell-Intent Normalization

- **Integration seam:** `psionic/platform/inkling-serve.c`, future `psionic/platform/olmicro-serve.c`, `oaWorkerHarnessPlugin.ts` (`tool.hook("execute.before")`), and `coax/lib/microcoder/git-guard.coax`.
- **Problem solved:** In `7c15601e`, Inkling sent `239/251` (`95.2%`) calls through raw `shell` (`sed -n`, `python3`), blinding `MemTrace` and `Completed Edits`; in RLM runs ([2026-11-12-recursive-language-models.md](2026-11-12-recursive-language-models.md)), a single `MALFORMED_FUNCTION_CALL` wasted `$0.65` and aborted an entire run.
- **How it works:**
  - **Deterministic grammar mask at decode time (`Ch 270`):** Enforce strict JSON tool-call grammar in the local C/Metal/CUDA sampler so local models *cannot* emit malformed tool JSON or invalid tool names.
  - **Deterministic `shell` → `read` canonicalization + `275M` shell risk classifier:** Deterministically intercept pure read-only shell commands like `sed -n '600,720p' path` into tracked `MemTrace` file-slice records, and use a tiny `275M` classifier on complex scripts (`python3 -c`, chained pipes) to flag hidden file mutations, destructive git ops, or out-of-worktree writes *before* `execute.before` runs them (complementing `checkBroadOrTccScan` and `git-guard.coax`).

### Role 6: Semantic `FaithCheck` & Pre-Submission Diff Critic

- **Integration seam:** `evaluateFaithCheckReply()` in `web/src/opencode/oaHarnessCore.ts` (`lines 1208–1265`) and `oaWorkerHarnessPlugin.ts` end-of-turn hook.
- **Problem solved:** Deterministic `FaithCheck` uses literal phrase lists (`"all tests pass"`, `"pushed to main"`). It cannot catch subtle semantic unfaithfulness (*"I updated the desktop UI to show tok/s"* when `git diff --name-only` only shows `BareConvexSync.ts`, never `BareApp.ts`) or multi-part requests where part 2 of 3 was silently forgotten.
- **How it works:**
  - Before emitting a final turn reply that claims work was completed, a `275M–450M` Olmicro verifier scores 4 typed decision questions over `(immutable_user_goal, git_diff_stat_and_hunks, tool_exit_receipts, draft_reply)` in `< 150 ms`:
    - `goal_requirements_covered` (`noul` + calibrated prob)
    - `reply_supported_by_diff_and_receipts` (`noul`)
    - `unrequested_files_modified` (`noul`)
    - `missing_verification_step` (`noul`)
  - **Strict guardrail:** The semantic critic can **never** override a failing deterministic check (`FaithCheck`, compiler error, or failing test). It can only *trigger* one bounded self-check turn (capped at `1` retry per user turn so it can never cause a loop!) or attach an honest warning banner when confidence exceeds the Quarantine-calibrated threshold.

### Role 7: 64K Local FIM, Fast Patch Applier & Bit-Exact Speculative Drafting (`Ch 284`)

- **Integration seam:** `psionic/lib/olmicro-ship.coax` (`Ch 284`), `apps/desktop/` editor/diff pipeline, and local `Olmicro 2.7B` / `Inkling 2 Mini` inference servers.
- **Problem solved:** Local coding UX needs instant inline completions on 8–16 GB laptops, fast whole-file diff application without waiting on slow frontier output tokens, and higher decode tok/s without degrading output quality.
- **How it works:**
  - **64K-context local FIM (`810M / 1.4B` Olmicro):** Post-trained on `code_fim` + `swallowcode` + Coax/TypeScript repos using Olmicro's reserved OLMo 3 FIM sentinels (`<|fim_prefix|>`, `<|fim_suffix|>`, `<|fim_middle|>`), verified by `olmicro_fim_boundary_check()` (`Ch 284`).
  - **Fast local patch applier (`810M / 1.4B` Olmicro):** Frontier model outputs a concise semantic diff sketch (`~150` output tokens instead of `2,000`); the local Olmicro applier merges it cleanly into the target file at `$0.00`, validated immediately by `EditGround` / compiler checks.
  - **Bit-exact same-tokenizer speculative drafting (`275M` → `2.7B` Olmicro, plus edit-prefix drafting):** Because all five Olmicro scales share the identical `100,352`-token vocab, `275M` drafts `K` tokens for `2.7B` using our verified `0.934 ms` / `0.643 ms` bit-exact FP32 GDN rollback (`0.000000e+00`), enabled **strictly** when `olmicro_spec_speedup_gate()` (`Ch 76` / `Ch 284`) proves wall-clock speedup `> 1.0×` on the user's actual hardware.

### Role 8: Parallel Read-Only Codebase Scouts (Swarm Exploration Without Context Bloat)

- **Integration seam:** `OpenAgentsEngine.ts` subagent telemetry (`EngineSubagentSnapshot`), `coax/lib/rlm/`, and multi-slot local Psionic inference.
- **Problem solved:** Large coding tasks require answering 3–5 orthogonal discovery questions (*"Where is legacy tok/s formatted?"*, *"How does `BareApp.ts` receive turn usage events?"*, *"What tests cover `BareApp.ts`?"*). Doing these serially in one `32K` context causes immediate context saturation and re-read loops.
- **How it works:**
  - The primary executor spawns 2–4 bounded read-only scouts backed by a single resident `450M–810M` Olmicro model. Because weights are shared in VRAM and each scout's GDN state is only `12–24 MiB`, running 4 parallel scouts over distinct file sets adds negligible memory overhead.
  - Each scout returns a strictly schema-bounded JSON card (`{question, citations: [{path, lines, sha256}], answer_under_250_tokens}`), verified by Layer 1 against live disk hashes before entering the primary executor's prompt.

---

## 5. Hard Boundaries: Where Small Models MUST NOT Be Used

Adding small models recklessly to an agent harness makes reliability *worse*, not better. Every Layer 2 component in OpenAgents MUST obey five non-negotiable engineering boundaries:

1. **Never delegate a hard safety, permission, money, or loop invariant to a stochastic model.**
   - Goal preservation (`#14222`), compaction byte caps (`#14223`), exact/periodic duplicate tool blocking (`#14225`), TCC/git-worktree guards (`git-guard.coax`), `#authority` money/billing rules, and deterministic `FaithCheck` exit-code receipts MUST stay 100% deterministic Coax/TypeScript code. A neural sidecar may *raise* an earlier warning or *propose* a summary, never *disable* or *weaken* a Layer 1 guard.
2. **Never mutate prefix history to inject sidecar cues.**
   - `7c15601e` lost `13.9 minutes` of GPU time to 36 mid-prefix KV wipes. Every Layer 2 cue (Supervisor refocus, `ready_to_edit`, Semantic `FaithCheck` retry) MUST be **strictly append-only at the tail** of the conversation, leaving tokens `0..N` byte-identical for `97–99%` prefix cache hits.
3. **Never ship an uncalibrated or unshadowed controller.**
   - Following `psionic/docs/decisions.md` and `Ch 223–225`, raw softmax probabilities are never permission. Every Layer 2 classifier/router must first run in **silent shadow mode (`Ch 224`)** joined against real session outcomes, fit temperature/thresholds on held-out traces, and pass **all four gates of the Quarantine Optimizer (`Ch 274`)**:
     - **Gate 1 (`decision-v1`):** Task-metric gain strictly exceeds the `2σ` noise floor with zero retained-task regression.
     - **Gate 2 (`probability-v2`):** Log loss and confident-error rate do not regress (accuracy gains never excuse overconfident miscalibration).
     - **Gate 3 (`Ch 234 Exactness`):** `100%` bit-exact replay and `100%` typed `<exec_refuse>` / fallback preservation.
     - **Gate 4 (`Ch 76 / 284 Cost & Latency`):** End-to-end wall-clock latency and VRAM stay strictly inside budget (a sidecar that adds `400 ms/step` to save `200 ms` is automatically refused).
4. **Never expose raw base checkpoints as interactive or control models.**
   - Enforced at the manifest boundary by `OlmicroShipStatus.base_model_chat_refused` (`psionic/lib/olmicro-ship.coax`).
5. **Keep exact logic bit-exact via `H2_ROUTING_ONLY` (`Ch 283`).**
   - Whenever a specialist combines neural routing with deterministic state transitions, arithmetic, or policy tables, isolate the deterministic core behind the `Ch 283` `olmicro-surgery-v1` frozen-core seam so training can never drift a single ULP of exact logic.

---

## 6. The Closed-Loop Self-Improving Coding-Agent Flywheel

This is the strategic payoff connecting our **OpenAgents Desktop coding agent** directly to **Psionic Part XXIX (Ch 275–284)**.

Most coding-agent teams can only prompt-tune frontier models or hand-write brittle regexes when an agent loops. OpenAgents owns **every layer of the loop**: the Desktop app + SQLite session logs (`opencode.db`), the forensic trace exporter (`.oa-trace.json`, `#14220`), the transcript-friction hillclimber (`evals/session-history/`), the deterministic `#authority` verifiers (`coax check/test/mutate`, `vitest`, `tsc`), and a bit-exact, zero-SFT RLVR + Byzantine-hardened Tailscale DiLoCo training stack for `275M–2.7B` hybrid models.

```mermaid
flowchart LR
    Prod["1. Production Coding Sessions\n(OpenAgents Desktop opencode.db,\n.oa-trace.json, serve logs)"] --> Mine["2. Trace Mining & Friction Audit\n(evals/session-history/run.sh\nfriction / ingest / mine)"]
    Mine --> Envs["3. Deterministic Verifiable RLVR\n& Calibration Datasets\n(loop outcome labels, compaction replay,\ncoax check/test/mutate, vitest)"]
    Envs --> Train["4. Zero-SFT GRPO RLVR (Ch 281)\n+ Tailscale Mac+RTX DiLoCo Swarm (Ch 280)\n(275M-1.4B Olmicro specialists)"]
    Train --> Shadow["5. Shadow Mode (Ch 224)\n+ 4-Gate Quarantine Promotion (Ch 274)\n(2sigma gain, logloss, exactness, breakeven)"]
    Shadow -->|"Refused -> Discard & Exclude Window"| Envs
    Shadow -->|"Promoted -> Atomic CAS"| Ship["6. Local Psionic Sidecar Ship\n(Desktop Metal/CUDA + Pylon,\n$0.00 marginal cost)"]
    Ship --> Prod
```

### How Real Coding Failures Become Self-Supervised & Verifiable Training Signals (Zero Manual Labeling)

Every failure mode uncovered in `7c15601e` and `transcript-hillclimb` produces an **automatically verifiable** training environment for Layer 2 Olmicro models:

| Specialist Model | Training Data Source (Already Logged!) | Deterministic Ground-Truth Verifier / Reward | Training Primitive |
| --- | --- | --- | --- |
| **Trajectory Supervisor (`275M`)** | Prefixes of real `opencode.db` / ATIF transcripts (e.g., turns `1..k` of `ses_dcfd6918cffeLUmlyjCY3nA2lD` and passing sessions) | **Outcome-joined label:** Did turns `k+1..end` hit a `FireLoop` halt, user abort, rework correction, or `>15` zero-edit turns? | Supervised calibration + `Ch 223` distillation from frontier retrospective judge + `Ch 224` shadow join |
| **Async 64K Compactor (`450M–1.4B`)** | Real pre-compaction histories from long Desktop sessions + mined `evals/session-history` tasks | **Replay verifier (RLVR):** Feed compiled `<= 1.5K`-token checkpoint into a frozen executor on the remaining sub-task; reward = `+1` if `MemTrace` hashes valid AND byte budget met AND downstream edit/test passes, `0` otherwise. | `Ch 281` zero-SFT GRPO (`G=4..8`, FP32 drift `< 1e-3`, `k3` KL) |
| **Multi-Tier Task & Escalation Router (`275M`)** | Logged `(task_prefix, chosen_tier, propensity, pass_or_fail, usd_cost, wall_ms)` from `HybridOffloadRouter` | **Doubly-robust off-policy utility (`Ch 225`):** `reward = solved - λ_cost * $ - λ_lat * s`. | `Ch 225` DR estimator + `Ch 223` distilled encoder/Olmicro head |
| **Local `grep_briefing` / RLM Scout (`450M–810M`)** | Real repo questions paired with ground-truth edited files/lines from committed PRs & `git log` | **Exact citation recall + precision:** Every returned `path:line` exists on disk, covers the actually-edited target lines in the ground-truth commit, and stays `< 400` tokens. | `Ch 281` GRPO RLVR over git history (thousands of free verifiable tasks inside this repo alone!) |
| **Local FIM & Patch Applier (`810M–1.4B`)** | Historical commits across OpenAgents (`coax/`, `web/`, `psionic/`, `apps/`) | **Compiler + test suite reward:** `coax check`, `coax test`, `pnpm typecheck`, `vitest` (`exit 0` = `+1`, syntax/type error = `0`). | `Ch 281` compiler-guided GRPO + `Ch 280` Mac + RTX 4080 Tailscale DiLoCo |
| **Semantic `FaithCheck` Verifier (`275M`)** | Real final replies paired with `git diff` + tool exit codes + user rework follow-ups from `transcript-hillclimb` | **Rework / ungrounded-claim oracle:** Did the user's next turn report *"you didn't actually edit X"* / *"tests still fail"* (21.6% verify/ship nudge corpus!)? | Calibrated binary/choice decision training (`Ch 223` + `Ch 274` Gate 2 log-loss guard) |

**Why DiLoCo (`Ch 280`) matters here:** Because these specialist models are `275M–1.4B` parameters (`1.1–5.6 GB` FP32; even smaller with LoRA/head updates), heterogeneous machines—Apple M5 Max (`128 GiB` unified memory) paired over Tailscale with NVIDIA RTX 4080 (`coderos-4080`) and future Pylon nodes—can run overnight RLVR/calibration training rounds with **tens of megabytes of WAN traffic per round** and mathematical Byzantine tolerance (`olmicro_trimmed_mean_nesterov`), never exposing private repo code to third-party training clouds.

---

## 7. Concrete Phased Engineering Roadmap

This roadmap connects directly to OpenAgents v1 Desktop (`apps/desktop/`, `web/src/opencode/`, `web/src/server/`, `psionic/`) with explicit, falsifiable promotion gates between phases.

### Phase 0 (In Flight — `#14222`–`#14227`): Deterministic Layer-1 Harness Hardening
- **Scope:** Finish and merge all 6 P0/P1 deterministic fixes from [`docs/audits/2026-12-01-inkling-2-mini-loop-audit.md`](../audits/2026-12-01-inkling-2-mini-loop-audit.md) into `oaHarnessCore.ts`, `oaWorkerHarnessPlugin.ts`, `OpenAgentsEngine.ts`, `FireLoopMonitor.ts`, `psionicProviderPlugin.ts`, `inkling-metal.c`, and `inkling-serve.c`.
- **Exit gate:** Replay the exact prompt from `ses_dcfd6918cffeLUmlyjCY3nA2lD` live on Apple M5 Max (`psionic/inkling-2-mini`, `ctx=32768`) in a fresh worktree and observe:
  - Prefix cache hit rate `>= 95%` (0 mid-trajectory 20K obsMask wipes);
  - `<= 1` compaction, landing `<= 12K` tokens with immutable user goal intact;
  - Real edit to `BareApp.ts`, passing checks, and honest completion in `< 30` tool calls and `< 3` minutes.

### Phase 1 (Psionic Sidecar Runtime Readiness): Fast Quantized 64K Olmicro Loopback Server
- **Scope:**
  - Add split-K FlashDecoding on Olmicro's 2–6 NoPE attention layers + tiled GEMM prefill in `psionic/lib/device/olmicro-kernels.coax` / `olmicro-cuda.c` / `olmicro-metal.c`.
  - Add Q4/Q8 weight quantization while enforcing **mandatory FP32 GDN recurrent state** (`Ch 284`).
  - Ship a lightweight loopback sidecar server (`psionic-olmicro-serve`, managed alongside or inside `apps/desktop/src/main/psionic/`) exposing:
    - `POST /v1/chat/completions` (for compactor, RLM scout, FIM, patch applier),
    - `POST /v1/systemone` (`noul`/`choice`/`score` typed calibrated outputs with zero generated text, matching `coax/lib/systemone/`),
    - Incremental GDN state handle/checkpoint endpoints (`0.934 ms` snap / `0.643 ms` restore class) so supervisors step turn-by-turn without re-prefilling.
- **Exit gate:** `allenai/olmicro-275m-base` (and a post-trained `275M` prototype) runs on both Apple M5 Max Metal and RTX 4080 CUDA at `< 50 ms` per incremental 200-token supervisor step at `pos=8192`, `< 500 MiB` quantized VRAM/RAM at 16K–32K context, and `0` regressions on `Ch 276` bit-exact reference checks.

### Phase 2 (Shadow-Mode Supervisor & Telemetry Mining — Zero Production Risk)
- **Scope:**
  - Extend `SYSTEM_ONE_TASK_KINDS` in [`web/src/shared/hybrid-offload.ts`](../../web/src/shared/hybrid-offload.ts) with `trajectory_health`, `obs_relevance`, `compaction_compile`, and `faith_verify`.
  - Extend `evals/session-history` to export labeled trajectory prefixes (from `opencode.db`, `.oa-trace.json`, and Antigravity/OpenAgents transcripts) for offline calibration and shadow replay.
  - Train initial `275M` `trajectory_health` + `faith_verify` heads (`Ch 223` distillation from retrospective frontier labels + `Ch 281` RLVR) and deploy strictly in **silent shadow mode (`Ch 224`)** inside `OpenAgentsEngine` alongside `FireLoopMonitor` and `FaithCheck`.
- **Exit gate (Quarantine `Ch 274`):** Across `>= 200` real joined coding sessions (or replay corpus), shadow supervisor predicts `FireLoop`/abort/rework **>= 4 turns earlier** than deterministic `FireLoopMonitor` with `>= 0.85` AUROC, `< 5%` false-positive rate on clean sessions, ECE `<= 0.05`, and `< 100 ms` p95 latency.

### Phase 3 (Active Layer-2 Sidecars in OpenAgents Desktop)
- **Scope:** Promote shadow-validated sidecars one at a time via atomic CAS (`Ch 224` + `Ch 274`):
  1. **Active Supervisor refocus cues** (append-only tail cue on `ready_to_edit` / `scope_creep`, hard-capped at `<= 2` cues per turn).
  2. **Async 64K Working-Set Compactor (`450M`)** wrapped in Layer 1's immutable goal + `MemTrace` hash validator + `6,000`-char cap.
  3. **Local `grep_briefing` / RLM `ask` scout (`450M–810M`)** routed through `HybridOffloadRouter` so wide codebase searches keep raw files out of Inkling's `32K` KV cache.
  4. **Stateful Local → Frontier escalation handoff** (opt-in hybrid mode: when local hits a hard loop block or calibrated escalation threshold, pass the `<= 2K` verified working set cleanly to Cloud Neon).
- **Exit gate:** A/B benchmark over `>= 30` real mined OpenAgents coding tasks (`evals/session-history`) proving:
  - `>= +15 pp` task pass rate on `32K` local Inkling 2 Mini sessions;
  - `>= 25%` reduction in total tokens/wall-clock time on wide multi-file tasks;
  - Reduction in `transcript-hillclimb` KPIs (rework rate, verify/ship nudges, empty replies) with zero latency regressions (`Ch 76` breakeven gate).

### Phase 4 (Self-Improving RLVR + Tailscale DiLoCo Flywheel & 8–16 GB Laptop Local Coding)
- **Scope:**
  - Automate weekly/milestone `evals/session-history/run.sh mine` → deterministic RLVR dataset refresh → Mac + `coderos-4080` Tailscale DiLoCo (`Ch 280`) + GRPO (`Ch 281`) training of `275M–1.4B` Olmicro specialists → automated `Ch 274` Quarantine promotion.
  - Ship `810M / 1.4B` 64K local FIM + fast patch applier + `275M → 2.7B` bit-exact speculative drafting (`Ch 284`) so 8–16 GB MacBook Air and Linux/Windows laptops get a fast, `$0.00`, offline-capable coding companion even where 20 GB Inkling 2 Mini cannot fit.
- **Exit gate:** Every promoted specialist clears all 4 Quarantine gates + `olmicro_spec_speedup_gate()` wall-clock speedup `> 1.0×` on real target hardware.

---

## 8. Evaluation Scorecard and Evidence Status

### 8.1 Unified Coding-Agent Harness Scorecard

Every future harness or small-model change should be judged against this single falsifiable table (combining `7c15601e` telemetry, `transcript-hillclimb`, `Ch 224–225`, and `Ch 274 / 284`):

| Metric | `7c15601e` Baseline (Local 32K) | Phase 0 Target (Layer 1 Fixed) | Phase 3–4 Target (Layer 1 + Layer 2 Sidecars) | Measurement Source |
| --- | --- | --- | --- | --- |
| **Goal retention across N compactions** | `0%` after Compact #2 (`hasUserTask=false`) | **`100%`** (hard invariant) | **`100%`** (hard invariant) | Unit tests + `opencode.db` |
| **KV prefix cache hit rate (local `<=32K`)** | `84.5%` (`37` wipes, `834.8 s` lost) | **`>= 95%`** (`<= 1` wipe) | **`>= 97%`** (append-only + off-prompt scouts) | `psionic-inkling-serve.log` |
| **Post-compaction prompt fill (`32K`)** | `85–86%` (`27.8K–28.3K` → double cascade) | **`<= 40%`** (`<= 12K`, `0` cascades) | **`<= 30%`** (`<= 10K` async compiled) | `psionic-inkling-serve.log` |
| **Median turns to first edit (edit tasks)** | `113` turns (`#119`, wrong file) | **`<= 12` turns** | **`<= 8` turns** (early `ready_to_edit` cue) | `opencode.db` / `.oa-trace.json` |
| **Repeated tool-call ratio** | `30–41%` (`14×` identical tail loop) | **`< 8%`** (`0` loops `> 2×`) | **`< 5%`** (semantic cycle catch) | `session_part` |
| **Early drift warning lead time** | `0` turns (never caught) | Deterministic halt only | **`>= 4` turns** before `FireLoop` halt | `Ch 224` shadow join log |
| **Verify / ship nudge rate** | `21.6%` Desktop baseline | `< 15%` | **`< 8%`** (Semantic `FaithCheck`) | `evals/session-history/run.sh friction` |
| **Calibration (ECE / Gate 2 log-loss)** | N/A | N/A | **ECE `<= 0.05`**, `0` log-loss regression | `Ch 274` Quarantine report |
| **End-to-end wall-clock breakeven** | `26m 29s` (aborted) | **`< 3m`** on replay task | **Strictly `> 1.0×`** faster or higher pass@1 at equal wall time | `Ch 76 / 284` breakeven gate |

### 8.2 Honest Separation: What Is Verified Today vs. What Is Proposed

| Area | Verified on `origin/main` Today | Proposed / Open Work |
| --- | --- | --- |
| **Forensic failure diagnosis** | Full telemetry of `ses_dcfd6918cffeLUmlyjCY3nA2lD` ([audit](../audits/2026-12-01-inkling-2-mini-loop-audit.md)), 109-chat Desktop friction baseline ([hillclimb](../audits/2026-11-22-transcript-friction-hillclimb.md)), step-12 cue effect on `#13435` ([compiler-aware-runs](2026-11-13-compiler-aware-runs.md)). | Live replay validation after Issues `#14222`–`#14227` merge (Phase 0). |
| **Harness scaffolding** | `oaHarnessCore.ts`, `oaWorkerHarnessPlugin.ts`, `OpenAgentsEngine.ts`, `FireLoopMonitor.ts`, `HybridOffloadRouter.ts`, `SYSTEM_ONE_TASK_KINDS`, `coax/lib/rlm/`, `coax/lib/systemone/`, `evals/session-history/`. | Wiring `FireLoopMonitor` into `OpenAgentsEngine` (`#14225`), adding `trajectory_health` / `compaction_compile` / `faith_verify` task kinds and shadow joiner (Phases 2–3). |
| **Olmicro runtime & training** | Bit-exact `0.000000e+00` execution of real `allenai/olmicro-275m-base` on CPU, Apple M5 Max Metal (`51.6 tok/s`), RTX 4080 CUDA (`60.9 tok/s`, `1,456 MiB` @ 64K, `8.38 MiB` GDN state, `0.934 ms / 0.643 ms` bit-exact `K=4` rollback); live RTX 4080 backward parity (`0.000000e+00`), NaN-safe pretraining, Mac+RTX Tailscale DiLoCo (`11.00 MiB` WAN under 1000× Byzantine attack), and 300-step zero-SFT GRPO RLVR (`56.2% → 77.1%` / peak `81.2%`). | Split-K FlashDecoding on NoPE layers, tiled GEMM prefill, Q4/Q8 quantization with FP32 GDN state, `psionic-olmicro-serve` loopback server, and post-training actual `275M–1.4B` harness specialist checkpoints (Phases 1–4). |
| **Decision calibration & promotion** | `#authority` libraries & tests for distillation (`Ch 223`), shadow promotion (`Ch 224`), DR routing (`Ch 225`), Quarantine 4-gate promotion (`Ch 274`), `H2_ROUTING_ONLY` surgery (`Ch 283`), and speculative breakeven gating (`Ch 284`). | End-to-end training and Quarantine promotion of the first live `275M` trajectory supervisor and `450M` async compactor on real OpenAgents Desktop session traces. |
