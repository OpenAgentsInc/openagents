# DSPy + Jev (System One Decision Models): Video Synthesis, Repo History & Next-Step Architecture for Coax / Psionic / Agent Q / Pro

**Date:** 2026-12-08  
**Reference Video:** [Fire Your Prompts: DSPy + Jev Hit a New Cost/Latency Frontier — Isaac Miller](https://www.youtube.com/watch?v=k81M_NzNXHM) (Global AI Community / AI Show & Tell, 14m43s, uploaded 2026-10-28, slide deck dated 2026-09-28)  
**Product Architecture Context:** [`docs/architecture/2026-12-08-openagents-unified-local-cloud-spec.md`](../../architecture/2026-12-08-openagents-unified-local-cloud-spec.md) — Users talk to **`OpenAgents`** across **`Local`** (**Agent Q**) and **`Cloud`** (Routed Collective, Ep. 289 + Ep. 242); the System One + ReAnchor decision plane below powers both Local micro-routing/escalation and Cloud One Router dispatch.  
**Scope:** Full breakdown of Isaac Miller's talk, archaeological audit of all four eras of DSPy/Jev/SystemOne/ReAnchor/GEPA work in this repository's git history, and a concrete plan for selectively bringing the highest-value pre-Nuke mechanisms back into our current Coax, Psionic, Agent Q (`docs/agent-q/`), OpenAgents Pro (`docs/pro/`), One Router (`docs/router/`), and RSI (`docs/rsi/`) stack.

---

## 1. Video Breakdown: *Fire Your Prompts: DSPy + Jev Hit a New Cost/Latency Frontier*

### Core Thesis
Isaac Miller (lead maintainer of DSPy, co-founder of cmpnd) opens with a wall of AI buzzwords—prompt engineering, CoT, ReAct, MCP, LoRA, GRPO, RLHF, context engineering, KV cache, speculative decoding, MCTS—and stamps a single label across all of them: **"These are all implementation tactics."**

Because models and techniques churn every few weeks, maintainable AI software must be structured **declaratively around typed input/output contracts** (`def triage(email) -> needs_response: bool`), treating everything behind the boundary (prompts, agents, tools, loops, models, code) as replaceable.

### Act I — DSPy Recap (00:00–03:42)
DSPy is a Python library (not a model) built on three abstractions:
1. **Signatures:** Typed task specifications (`Inputs -> Outputs`), e.g. `EmailTriage(dspy.Signature)` taking `sender`, `subject`, `body`, `history` and returning `needs_response: bool`. Zero coupling to prompt text or backend model.
2. **Modules:** Composable execution units (`dspy.Predict`, `dspy.ReAct`, Python control flow).
3. **Optimizers:** Metric-driven compilers that improve programs from labeled examples.

### Act II — Jev: A "System One" Decision Model (03:42–06:43)
- **What Jev is:** A non-generative "System One" decision model from **TypeSafe AI** (~40M views on X at launch). It **cannot** generate free-form text, summaries, replies, code, SQL, arbitrary ints, Pydantic objects, or open-ended JSON/lists.
- **3 constrained primitives only:**
  1. `bool` (Yes/No — e.g., *"Needs a reply?"*)
  2. `Literal["A", "B", ...]` (fixed multi-class choice — e.g., *"Which answer?"*)
  3. `Score` (ordered levels — e.g., *Poor / OK / Great*)
- **Why it matters:** Constraining the output space makes Jev **10–100x cheaper** and orders of magnitude faster (**~100–200 ms**) than a comparable generative LLM, while natively returning **confidence probabilities** for every decision.
- **1-line swap in DSPy 3.1.7:** Because Signatures decouple task from backend, swapping from `dspy.LM("openai/gpt-5.6-luna")` to `TypeSafe("jev-latest")` is a single `triage.set_lm(...)` line, with DSPy adapters bridging chat-message LLMs vs. Jev's structured field API.
- **`ReAnchor` Threshold Optimizer (slide 10/21):** Jev's default `0.50` probability cutoff is rarely optimal for asymmetric real-world metrics. DSPy 3.1.7 introduced `ReAnchor(metric)`, a hyperparameter search over decision thresholds/cuts on recorded answers.
  - On `EmailTriage`, calibrating `needs_response` from `0.50 -> 0.24` lifted F1 from **0.774 -> 0.818**, catching **151/156** replies instead of **108/156** (cutting missed replies **48 -> 5**, trading off false alarms **15 -> 62**).

### Act III — Jev as a Component & Benchmark Results (06:43–11:57)
Very few products are pure classification; Jev's real leverage is **decomposing fast decision triggers and routers out of generative pipelines**:
- **Glean (offline eval):** Routing user requests to specialist models/pipelines — **8.1x faster** median selection across 40 handoffs.
- **OpenRouter (live API):** Routing conversations to model + reasoning effort while accounting for prompt-cache costs.
- **Polylane (production AI SRE):** Deciding whether a Slack message or PR comment should wake the agent (`respond` vs `stay quiet`) *before* spending generative tokens.

**JudgeBench Cascade Demo (`Jev -> gpt-5.6-luna`, slide 13–15/21):**
On pairwise judging (`JudgeChoice`: `question`, `response_A`, `response_B` -> `winner: A | B`) over **JudgeBench** (`n = 160` test pairs, threshold tuned on `n = 30` validation pairs)—a *reasoning-heavy* benchmark where Jev alone is noticeably weaker—a 12-line `Cascade(dspy.Module)` runs Jev first and escalates to Luna only when `max(result.winner.probabilities.values()) <= 0.78`:
- **Jev only:** ~78% accuracy at ~\$0.01 / 1,000 pairs
- **Live cascade (`tau = 0.78`):** **88.5% accuracy** at **\$0.555 / 1,000 pairs**
- **Standalone Luna:** **92.5% accuracy** at **\$0.790 / 1,000 pairs**
- **Latency:** **43% of requests finish in < 1 second** (~0.1–0.2 s via Jev) instead of 2–20 s on Luna.

### Act IV — `dspy.Flex` + `GEPA` & Production Scale (11:57–14:43)
- **Direction:** Move from hand-wired `Task -> Jev -> decision` to treating Jev as a **compiler building block** (`Signature + metric + constraints -> compile -> Jev + LMs + tools + code`).
- **`dspy.Flex` + `dspy.GEPA` demo (slide 17/21):** Given `triage = dspy.Flex(EmailTriage, tools=tools)` and `dspy.GEPA(metric=metric, reflection_lm=dspy.LM("openai/gpt-5.6-sol"), auto="light")`, GEPA hill-climbs on the dataset and synthesizes a two-stage `EmailSorter(dspy.Module)` that runs fast `dspy.Predict` first and only escalates to `dspy.ReAct(EmailTriage, tools=tools)` when `result.needs_response` is true.
- **Scale citations (slide 18/21):** Dropbox (10–100x more data), Shopify (550x cheaper), Databricks (90x cheaper), Nubank (chatbot for 134M users), Microsoft AI (pre-training data curation).

---

## 2. Repo History Audit: Four Eras of DSPy, Jev & System One in `openagents`

Before designing anything new, we audited the full commit history across both pre-Nuke (`0b401561a0^`, 2026-10-27) and post-Nuke `origin/main`. OpenAgents has already built—and learned hard lessons from—**four distinct eras** of DSPy and Jev systems.

### Era 1: Early Rust DSPy (`crates/dsrs`, Autopilot, Manatap, Arrow) — Dec 2025 – Feb 2026
- **HillClimber / TestGen (Dec 2025):** First prompt/hint optimizer on Terminal-Bench. Ran 202 runs (0 passes; *"Best configs are the original ones (no hints)"*) + 317 validation runs (1 pass, 0.3%).
- **`crates/dsrs` (42,408 LOC, Jan–Feb 2026):**
  - `6656001af7` (5-signature code-change pipeline wired into `crates/arrow`), `815d2e0417` (issue suggestion), `e16bb1a160` / `2add157002` (real-time DSPy chain visualizer in `manatap`), `e76065e452` (`CodexLM` adapter, 266 LOC), `60fc75efe1` / `9d4b82419c` (Full Auto DSPy loop on a dedicated runtime thread), `8704d6cc02` (production stub cleanup).
  - **Fatal flaw (documented in `b3662b64d6`):** Shipped 4 optimizers including a 534-line GEPA port, **none reachable** (`bail!("Unknown optimizer: {}. Currently supported: mipro")`), while the reachable MIPRO path wrote `Scorecard::new(0.0)` by construction.

### Era 2: Effect-TS (`@openagentsinc/dse` v1 & v2, GEPA Standing Loop) — Feb – Jul 2026
- **DSE v1 (`@openagentsinc/dse`, 53 files, 9,678 LOC, Feb 2026):** Audited in `944e3c89df` (`docs/dspy/2026-07-20-dspy-in-effect-git-history-audit.md`, 1,155 lines across 52,743 commits).
  - Built real Effect-native infrastructure: Effect Schema typed signatures, canonical-JSON hashed Prompt IR, immutable compiled policy artifacts, receipts, budgets, canary bucketing, rollback, and an overnight compile-canary-promote loop.
  - Actually ran deterministic grid search + greedy few-shot (`instruction_grid.v1`, `fewshot_greedy_forward.v1`, `knobs_grid.v1`)—**not** MIPROv2 or GEPA.
  - Died from whole-app deletion during a temporary Rust-only mandate, not quality regression.
- **GEPA Standing Loop & Python-vs-Effect Audits (Jun–Jul 2026):** `b76fa98023` (#6704), `b460237a99` (`probe-gepa-standing-optimization-loop.ts`—later audited as a status-projection runner with zero live rollouts), `2ee47fb71a` (Khala Code fleet-delegation audit), `6e82cadbf8` (Apple FM DSE v2, orphaned when its consumer was deleted).

### Era 3: Pre-Nuke Rust Coder, Native Jev/ReAnchor, NIP-DEC/NIP-OPT & Clef — Aug – Oct 2026
This era produced our sharpest empirical findings and cleanest native decision-model code:
- **`b3662b64d6` (2026-09-19) — `docs/text-optimization.md`: *"Text optimization here: nine attempts, no wins"*** (268 lines). Canonical post-mortem proving that 9/9 free-text prompt optimization attempts produced zero verified wins (5 died as unrun machinery, 1 ran and lost, `bench/optimize/` scored the unmutated seed tree even under `--live`, and prompts failed to transfer across models while structural levers did).
- **`626c6b9c63` (2026-09-21) — Semantic Agent Programs & `NIP-OPT`:** Separated Application Contract / Implementation / Measurement & Optimization / Host & Deployment.
- **`08875cf405` (2026-09-22) & `183d995ff4` / `f227761c83` (2026-09-30):** Ported the decision model to Rust serving `POST /v1/systemone` (#9486) and specified `NIP-DEC` (`openagents.systemone.v1`, Nostr kinds `25910`/`26910`/`27010`, NIP-44 v2 encrypted).
- **`47eb72e916` (2026-09-25) — Native Port Over Python Bridge:** Explicitly dropped `OPT-03` (Python DSPy/GEPA bridge) in favor of porting DSPy 3.4.0's two highest-value Jev ideas directly into native code:
  1. **`4c11210f57` (`crates/jev/src/decision.rs`, 648 LOC):** Separated `decision` settings (`Threshold(f64)`, strictly ascending `Cuts(Vec<f64>)`, Choice weights, `DECISION_KEY = "decision"`, and `split()`) from question wording before sending/digesting, so refitting thresholds **never invalidates recorded answers or triggers new Jev API calls**.
  2. **`3a0806f429` (`crates/coder-one/src/decision.rs`, 374 LOC, 31 files):** Named threshold registry (`Setting::new(name, default)`) centralizing every Coder One Jev cutoff (`system.select`, `stall.next`, `grade.faithful`, `issue_turn.*`, `micro.*`) with `policy.jev.decision` digesting.
  3. **`e7c9a1f3b3` (`crates/coder-one/src/study/reanchor.rs`, 1,317 LOC + `decisions.rs`, 1,085 LOC):** Full native Rust implementation of **ReAnchor** (`coder-one study run decision-fit`):
     - Coordinate-wise midpoint candidate search (<= 40 rank-spaced candidates/param; Noul probs, Score probability-weighted means, Choice log-scale flip weights `1/16..16`), tie-breaking by widest gap then lowest value.
     - Gated by strict fit-partition improvement **and** 5-fold group-grouped held-out CV (SHA-256 of `openagents.decision-fit.fold:<group>`).
     - Real benchmark results (`docs/terminal-bench/2026-09-25-decision-fit.md`): on `control.stall` (`recall@80% precision`, 327 fit / 102 eval), moved `stall.progress` `0.5 -> 0.97` (`+0.18` eval, F1 `+0.148 [+0.014, +0.243]`); on `checks.verdict` (`recall@90% precision`, 132 fit / 185 eval), 5-fold CV correctly **rejected** an overfitting candidate whose pooled precision fell to 84% (< 90% floor), while F1 showed `+0.129 [+0.044, +0.222]`.
- **Clef, Router Calibration & Haunted House (Oct 2026):**
  - `3168c986aa` / `007916f222` (Clef-Flash native `/v1/systemone` on Psionic CPU/CUDA with chunked prefill + exact logit cache).
  - `f49de34cd0` / `d215fa2325` (per-model binned calibration maps cut held-out ECE on `route` `0.050 -> 0.029` and `answer` `0.131 -> 0.062`).
  - `ada255c328` (Base Labs `mammoth-1` & `elephant-1` research, 633 lines).
  - `c02e8ce945` (**Haunted House typed Jev decisions**): replaced **201.7 s** Pylon coding-agent turns with 4 Choice questions in one `jev-1.14.0` call — **226–311 ms end-to-end** (13.6 ms scene edit, strict confidence floor & stale cancellation).

### Era 4: Post-Nuke Coax / Psionic System One & Gemini Decision 1 — Oct – Nov 2026
After the Nuke (`0b401561a0`, 2026-10-27), the System One substrate was rebuilt natively in Coax and Psionic:
- **`17f99d3c5b` (2026-10-29):** Condensed pre-Nuke Jev/REAX/`s1-llm-auto-router` research into Psionic Book Part XXII (ch 156–164): `s1-llm-auto-router` (119.4M mmBERT-small) ran in `0.50 ms` on Psionic CUDA vs `1.27 ms` ONNX Runtime (`max logit error 5.25e-6`); warm-up cut cold latency `382 ms -> 206 ms`.
- **`33c70d0235` (2026-10-29) — Psionic Ch 12 (`ch12-are-the-probabilities-any-good.md`):**
  - Built 3 `#authority` Coax units with **100% mutation kill rate**: `decision-calibration.coax` (425/425), `decision-json.coax` (2,527/2,527), `decision-quality.coax` (545/545).
  - Verified pinned `elephant-1` (`b3f8a934`) & `mammoth-1` (`61cec44c`) ship 63-byte `readout.json` (`slot_lm`, `head_dim: 256`, `n_slots: 256`) with **no `calibration.json`** (`temperature = 1.0`; calibration comes from Brier loss in training).
  - Byte-for-byte Starlette/OneJev JSON serialization (`round(x, 6)` half-to-even); `heldout-v1.json` Elephant CPU: 12/12 accuracy, Brier `0.000056`, 15-bin ECE `0.003476`.
- **`846bae8fc7`..`ba712863db` (2026-10-29..30):** Served `POST /v1/systemone` + `openagents.decision.v1alpha1` protobuf: Elephant RTX 4080 (~148 ms), L4 (239 ms P50), Metal (~400 ms); Mammoth fully resident on RTX PRO 6000 (265 ms/decision).
- **`73eeb61c85`..`8d1d08318d` (2026-11-13, #13469/#13473):** Added Google **Gemini Decision 1** (`gemini-decision-1`) Coax codec (`@coax/systemone/google.coax`, `gemini.coax`) and `/api/v1/systemone` Gemini door with automatic fallback order: `gemini-decision-1` -> local `elephant-1` (`127.0.0.1:8793/v1/systemone`) -> Baseten `mammoth-1`.

### What Already Survives on `origin/main` vs. What Was Nuked
| Status | Artifacts |
| :--- | :--- |
| **Survives on `origin/main`** | • Wire contracts: `protocols/proto/openagents/decision/v1alpha1/systemone.proto`, `protocols/proto/psionic/systemone-json-v1.json`, `protocols/nostr/nips/openagents/{NIP-DEC,NIP-OPT}.md`<br>• Coax System One client & router: `@coax/systemone/{systemone,google,gemini}.coax` (via `vendor/coax`), `runtime/agent/engine/{route,route-policy}.coax`, `runtime/agent/router/{decide,ask,mock,policy,station,wire,words}.coax`, `runtime/agent/q_split_routing.coax`<br>• Psionic decision runtime & `#authority` units: `vendor/psionic/psionic/lib/` (`elephant-1`/`mammoth-1` `slot_lm`, `decision-calibration.coax`, `decision-json.coax`, `decision-quality.coax`)<br>• Docs: `docs/router/README.md`, `docs/protocol/systemone-public-mesh.md`, `docs/research/2026-11-13-gemini-decision-1.md`, `docs/research/baselabs-decision-models/README.md`, `docs/books/nostr/ch081-*.md`, `docs/books/coder/ch013-*.md` |
| **Nuked in `0b401561a0` (Worth Selective Recovery)** | 1. **Separated `decision` settings & `split()` hashing** (`4c11210f57`, `crates/jev/src/decision.rs`)<br>2. **Named threshold registry** (`3a0806f429`, `crates/coder-one/src/decision.rs`)<br>3. **Native ReAnchor coordinate-wise 5-fold CV fitter** (`e7c9a1f3b3`, `crates/coder-one/src/study/reanchor.rs`)<br>4. **Consumer-side binned calibration & drift pinning** (`f49de34cd0`, `17f99d3c5b` ch 156–158)<br>5. **DSE's 6 acceptance invariants** (`944e3c89df` / `b3662b64d6`: full-artifact compiled ID, fail on missing holdout, train never silently becomes holdout, honest optimizer naming, immutable dataset revision binding, cost/budget evidence required) |

### Hard-Won Laws We Must Not Forget
1. **A probability is never permission.** `#authority` Coax owns safety, taint, money, and hard ceilings; decision models only supply calibrated probabilities within the allowed set.
2. **Code transfers; free-text prompts do not.** Across 9/9 attempts (`b3662b64d6`), structural levers (probes, tool lists, reasoning effort, cache lifetime, passing Jev-selected evidence directly to executors) drove every real gain.
3. **Never build a Python DSPy bridge.** Our runtime is Coax + Psionic + Effect v4 TypeScript. ReAnchor, separated decision settings, and typed signatures are small, deterministic algorithms that belong natively in Coax (`#authority`) and Effect v4 (`Effect.Schema`).
4. **Avoid raw floor metrics for optimization.** `recall@precision:0.80` has huge bootstrap variance when a resample crosses the floor; use smooth cost-weighted expected loss $\mathcal{L}(\pi)$ or F1, and pin calibration maps to `(model_identity, question_set_digest)`.

---

## 3. How This Fits Our Current Stack (`docs/agent-q/`, `docs/pro/`, `docs/router/`, `docs/rsi/`)

Across our current specs, **the architecture is already shaped for System One decision models and ReAnchor calibration—almost every major subsystem currently has hand-guessed static probability thresholds waiting to be calibrated**:

- **Agent Q (`docs/agent-q/`):** Built on the **Four-Kind Step Algebra** (`symbolic-reasoning-lessons.md` §3): `Operation` (deterministic TS/Coax) | `Judgment` (small model `State -> TypedScore`, never runs tools or injects advisory prose) | `Session` (`Qwen4-35B-A3B` / delegate) | `Controller` (`#authority` Coax, `0` mutants). `Q0`–`Q8`, Fast-Path `R0–R1`, Split Inference, Cloud GPU Tunnel, and Agentic Pretraining `AP0–AP2` are shipped and verified. Open gaps explicitly call for:
  - **Fast-Path Cycle 4 (`FAST_PATH_RESPONSE_SPEC.md`, `fastpath-scorecard.md`):** Opt-in **R2 `Judgment` micro-classifier** to close the remaining `11.43%` blind `fp_confirm` paraphrase misses (`QFP_R2_MIN_CONFIDENCE_BPS = 9200` is currently a static constant).
  - **Step-0 `Olmicro` Curator (`symbolic-reasoning-lessons.md`, `AGENTIC_PRETRAINING_SPEC.md` AP2):** `Olmicro-275M-Agentic-CPT` (`c2_bpb_full 0.9635 -> 0.3683`) & `Q-Inkling` scoring candidate chunks `omit | one_line | excerpt | full`.
  - **Sovereign External Delegation (`ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md`):** Currently uses fixed stall counters (`2` cap hits, `3` failed edit-verify cycles, `> 200K` tokens) for Mode C escalation under `#authority q_auth_delegate_gate`.
  - **TB 4.1 Hillclimbing (`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`):** 5-rung funnel (`R0` replay -> `R0.5` `q-agentic-eval` -> `R1` `Canary-8` SPRT -> `R2` `Dev-24` -> `R3` blind `Confirm-15 x 3`), currently unblocking L1 `thinkingCap.ts` in Cycle 4.
- **One Router (`docs/router/README.md`):** Already runs 10 typed System One questions via `gemini-decision-1` (`$0.00005`/route, 0 output tokens) over `runtime/agent/engine/route.coax`, logging `coder.route.v3`—and **explicitly states: *"Until measured, treat the 0.5 threshold as a guess."***
- **OpenAgents Pro (`docs/pro/`):**
  - **Slack Agent `S2` (`SLACK_AGENT_SPEC.md` §11):** Two-layer Pre-Execution Action Review (`#authority action-review-policy.coax` + semantic `ActionReviewer` `Olmicro`/`AI_GUARDIAN_MODEL` returning `Allow | Ask | Deny`) and pre-publish PR description `DecisionFunction` quality gate (`S3`).
  - **Company-Aligned Operators (`COMPANY_ALIGNED_OPERATORS_SPEC.md`):**
    - Stage-1 `0`-token ambient Slack triage (`SlackAmbientTriage.ts` + `#authority operator-triage-policy.coax`) using `gemini-decision-1` / local `Olmicro`/`Elephant` `slot_lm` against static `0.45` / `0.78` / `0.92` thresholds + `ignoredAmbientStreak` backoff.
    - `ColleagueModeCritic` (`<= 1,500 ms` pre-send lint) and bidirectional `ColleagueJudge` (`>= 70%` agreement with blind human votes).
    - `MemoryApplicabilityPredicate` scope-generalization gate (`confidence < 0.70` fails closed) and Two-Tier Ambient Room Voice wake gate (`p >= 0.85`, cutting room cost `~$24/day -> ~$0.50–$1.50/day`).
- **RSI-as-a-Service (`docs/rsi/MASTER_SPEC.md`):** Shipped `R0–R5` (`Explorer`, `Proposer`, `Judge`, `Refinery`, `403` physical holdout isolation, `#authority rsi-loop-policy.coax` 171/171 mutants killed) with a 6-Lever Escalation Ladder (`L-A` prompts/predicates -> `L-B` skills -> `L-C` code -> `L-D` operator policies/triage thresholds -> `L-E` Class-E/`#authority` -> `L-F` LoRAs).

---

## 4. What We Should Build Next: Concrete Plan

### A. Four Surgical Ports from Pre-Nuke History (No Python Bridge, No Wholesale Rust Restore)

1. **Separated `decision` Settings & Named Threshold Registry (`@coax/systemone/decision.coax` + `runtime/agent/decision_settings.coax`)**
   - Port `4c11210f57` (`Threshold`, strictly ascending `Cuts`, `ChoiceWeights`, `split()` digesting) and `3a0806f429` (`Setting::new(name, default)`) into `#authority` Coax (100% mutation-tested) with a mirrored `Effect.Schema` contract in `packages/shared/` (`protocols/proto/registry.json`).
   - Every static threshold across `route.coax`, `q_fastpath.coax`, `q_authority.coax`, `operator-triage-policy.coax`, `action-review-policy.coax`, `ambientController.ts`, and `memory-distillation.ts` becomes a named, versioned setting stripped before question hashing so offline refits cost **$0.00 in API calls**.

2. **Native ReAnchor Fitter (`runtime/agent/reanchor.coax` or Effect CLI `oa reanchor fit`)**
   - Port `e7c9a1f3b3` (`crates/coder-one/src/study/reanchor.rs`): coordinate-wise midpoint candidate search (<= 40 rank-spaced candidates/param) over recorded System One answer logs (`coder.route.v3`, `operatorTriageLogs`, `FastPathBench v1`, `PausedActionCheckpoint`, `ATIF-v1.8`), optimizing smooth cost-weighted expected loss $\mathcal{L}(\pi)$ or F1 (not brittle raw floors) with **5-fold SHA-256 group CV** and task-cluster bootstrap intervals.
   - Outputs a signed, immutable `decision-settings.v1` artifact pinned to `(model_identity, question_set_digest, dataset_rev)` that feeds directly into Ch 274 4-Gate Quarantine.

3. **Consumer-Side Calibration & Drift Pinning (Wired to Psionic Ch 12 `#authority decision-calibration.coax`)**
   - Port `f49de34cd0` + `17f99d3c5b` ch 156–158: log `(raw_probs, calibrated_probs, threshold, model_identity, question_set_digest, outcome)` on every System One decision.
   - Fit per-model binned calibration maps offline and **fail closed (refuse map)** on any `(model_identity, question_set_digest)` mismatch.

4. **Enforce DSE's 6 Acceptance Invariants inside RSI `L-A` / `L-D` & Ch 274**
   - Compile ID covers the full artifact (questions + settings + calibration map); missing holdout fails closed; train never silently substitutes for holdout; optimizer names strictly match the executed algorithm (`reanchor_coord_cv.v1`, never mislabeled "GEPA"); immutable dataset revision binding; explicit cost/latency ($\mathcal{L}(\pi)$) evidence required for promotion.

---

### B. Prioritized Integration Phases (P1 -> P4)

| Phase | Target Subsystem & Files | Concrete Change | Expected Win |
| :--- | :--- | :--- | :--- |
| **P1** *(Immediate, $0 training)* | **1. One Router** (`docs/router/README.md`, `runtime/agent/engine/route.coax`)<br>**2. Agent Q Fast-Path Cycle 4** (`FAST_PATH_RESPONSE_SPEC.md`, `runtime/agent/q_fastpath.coax`)<br>**3. Pro Ambient Triage & Guardian `S2`** (`COMPANY_ALIGNED_OPERATORS_SPEC.md` §4.2, `SLACK_AGENT_SPEC.md` §11) | • Replace `route.coax`'s `0.5` guess with ReAnchor-fitted thresholds from `coder.route.v3` + user override corrections.<br>• Wire Fast-Path **R2 `Judgment`** (`Olmicro-275M-Agentic-CPT` / `Elephant`) with per-rule ReAnchor cutoffs on `FastPathBench v1` (`fp_dev` -> blind `fp_confirm`).<br>• Fit Slack/Operator `0.45`/`0.78`/`0.92` wake cutoffs and `Allow \| Ask \| Deny` Action Review bands from `operatorTriageLogs` + `PausedActionCheckpoint` human approvals/rejections. | Closes the `11.43%` blind Fast-Path paraphrase gap at `0` hijacks; eliminates static-threshold guesswork in Router, Slack wake gating, and Action Review. |
| **P2** *(Cascades & Curation)* | **4. Step-0 `Olmicro` Curator** (`symbolic-reasoning-lessons.md`, `packages/agent/src/q/olmicroCurator.ts`)<br>**5. External Delegation Escalation** (`ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md`, `q_authority.coax`)<br>**6. Voice Wake & Memory Predicate** (`COMPANY_ALIGNED_OPERATORS_SPEC.md` §7.1, §10.2) | • Batch-score candidate Step-0 files/chunks (`omit \| one_line \| excerpt \| full`) in a single zero-output-token System One pass; ReAnchor cutoffs against `Epoch 0` token budget + `Pass@1`.<br>• Replace fixed delegation stall counters (`2` cap hits / `3` failed edits) with a Jev/Elephant confidence cascade choosing `Qwen4` vs `Antigravity`/`Claude` via calibrated $\mathcal{L}(\pi_{\text{cloud}}) < \mathcal{L}(\pi_{\text{local}})$ under `#authority q_auth_delegate_gate`.<br>• Calibrate ambient voice `p >= 0.85` wake and memory `confidence < 0.70` scope-generalization gates from user mute/narrow/broaden feedback. | Cuts `Epoch 0` prefill overhead while preserving `5/5` Axis-6 symbolic accuracy; routes easy/medium turns at `$0.00` locally and escalates hard turns earlier; keeps room voice at `~$0.50–$1.50/day`. |
| **P3** *(Verifier Cascades & RSI `L-A`/`L-D`)* | **7. TB 4.1 Hillclimbing** (`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`)<br>**8. `ColleagueJudge` & `ColleagueModeCritic`** (`COMPANY_ALIGNED_OPERATORS_SPEC.md` §5, §8.3)<br>**9. RSI Levers `L-A`/`L-D`** (`docs/rsi/MASTER_SPEC.md`) | • Deploy a 3-stage verifier cascade: deterministic `R0` / `q-agentic-eval` -> local `Olmicro`/`Elephant` `Judgment` (`<= 200 ms`) -> frontier bidirectional `ColleagueJudge` / Docker `R3` only in the uncertain confidence band (mirroring Isaac's JudgeBench cascade).<br>• ReAnchor `ColleagueJudge` win probabilities against the `20%` held-out blind human vote slice and calibrate `R1` `Canary-8` SPRT futility bounds.<br>• Run bounded reflection (`GEPA`-style) **only** inside RSI `L-A`/`L-D` (`Explorer -> Proposer -> Blind Judge -> Refinery`), escalating to `L-C` (code), `L-E` (Class-E/`#authority`), and `L-F` (LoRA) once prompt/threshold levers plateau. | Slashes judge/eval latency and token burn (40%+ resolved in `< 1 s`) while preventing the 9-attempts prompt-drift failure mode via RSI escalation and Ch 274 quarantine. |
| **P4** *(Compiled Step-Algebra Pipelines — Our Native `dspy.Flex`)* | **10. Four-Kind Step Algebra + Class-E + Hot-Loaded LoRAs** (`MASTER_SPEC.md`, `COMPANY_ALIGNED_OPERATORS_SPEC.md` §8.3) | • Instead of arbitrary Python `dspy.Flex` codegen, let the RSI `Proposer` compose typed **Four-Kind Step Algebra** graphs (`Operation` / `Judgment` / `Session` / `Controller`) over Effect Schema / Coax signatures.<br>• Add a pre-Turn-1 System One dispatcher selecting `(activeLoraId, activeClassESet, thinkingCapBudget)` from `(taskKind, audience, surface, workloadFingerprint)` using signed `NIP-OPT` receipts and `qwen4_lora_load_file()`. | Achieves `dspy.Flex`'s vision ("let the optimizer pick `Jev + LMs + tools + code`") while keeping `#authority` 0-mutant safety, `0` KV-cache invalidation, and `$0.00` local execution. |

---

### C. What We Explicitly Should **Not** Bring Back
- **No Python DSPy/GEPA runtime bridge** (`47eb72e916`): keep decision settings, ReAnchor fitting, and System One adapters native in Coax + Effect v4.
- **No wholesale restoration of `crates/dsrs` or `bench/optimize/`** (`0b401561a0`, `b3662b64d6`): both were dead optimizer stacks with unreachable or unmutated eval paths.
- **No unguarded free-text prompt optimization (`GEPA` without holdout / Ch 274):** text prompts alone failed 9/9 times here; always pair with ReAnchor numeric fitting, structural levers (`L-C`/`L-E`/`L-F`), and blind holdout gating.
- **No unverified probabilities as authority:** System One probabilities inform routing and cascades, never bypass `#authority` taint, credential, or spend walls.
