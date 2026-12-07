# Symbolic Reasoning, Causal World Models & Deterministic Control Planes: Architectural Lessons for Agent Q

**Date:** 2026-12-06 (v2 — Multi-Stage Pure-Symbolic Causal Synthesis, Planner Co-Design & Cross-Plane Ledger Continuity)  
**Companion Specifications:** [`MASTER_SPEC.md`](MASTER_SPEC.md) · [`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](TERMINAL_BENCH_HILLCLIMBING_SPEC.md) · [`SPLIT_INFERENCE_EXECUTION_SPEC.md`](SPLIT_INFERENCE_EXECUTION_SPEC.md) · [`ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md`](ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md) · [`PROGRAMMATIC_CONTROL.md`](PROGRAMMATIC_CONTROL.md)  
**Primary Empirical Anchors:**
- **Public Interactive Novelty Benchmarks (ARC-AGI-3, Mar–Nov 2026):** Stateless Standard harness vs. stateful Provider Adapter trajectories, program-synthesizing world models (`Tufa Labs`, `OPINE-World`, `Astra`), and Epoch AI's metric critique.
- **Zero-LLM Causal Induction & Deterministic Planning:** Our internal pure-software symbolic solver research on unseen turn-based environments (zero LLM calls, zero post-training, zero per-environment hardcoding, `0` surviving `#authority` mutants, strict untouched holdout gate), alongside OpenAgents' **W3.1 / W3.2 Tassadar Exact-Computation Laws** ([`executor-distill-h1-h3-h5.md`](../verification/executor-distill-h1-h3-h5.md), [`executor-w31-hybrid-exec.md`](../verification/executor-w31-hybrid-exec.md)).
- **"System One" & Coder One Coding-Agent Experiments:** [`Episode 286`](../transcripts/286.md) (*KV-Cache Tyranny, Relevance-Scored Context & Agentic Registries*) and [`Episode 287`](../transcripts/287.md) (*Coder One's Four-Role Control Loop, Step-0 Probes & Live Terminal-Bench Wins over Stock Harnesses*).

> **Verification & scope note (`AGENTS.md`):** Empirical figures cited below record where they were measured (public ARC-AGI-3 leaderboards, pure-symbolic solver benches, Coder One's Terminal-Bench runs, and Agent Q's live local `psionic-qwen4-serve` + Docker receipts). Concrete `q.*` contracts defined here span **Phases Q1–Q8** and distinguish standalone module/`#authority` proofs from live `OpenAgentsEngine` runtime defaults and active companion specs in §6 and [`MASTER_SPEC.md`](MASTER_SPEC.md).

---

## 1. The Core Thesis: Why Raw Model Scaling Thrash-Loops Without Symbolic State & Deterministic Control

Across interactive puzzle benchmarks, formal symbolic solvers, and live container coding benchmarks, the exact same failure mode dominates when a raw language model is wired into a naive `while (tool_call)` loop: **the agent acts before it understands the transition rules of its environment, loses confirmed invariants across context compactions, and spends 80% of its tokens re-discovering facts that deterministic code could extract or verify in milliseconds.**

Three independent lines of evidence now converge on a single architectural law for **Agent Q**:

### 1.1 Evidence Line 1 — Public Interactive Novelty Benchmarks (ARC-AGI-3)

ARC-AGI-3 drops an agent into 135 unseen turn-based environments (`64×64`, 16-color grid, zero instructions, zero stated goal) and scores each level against median first-time human action efficiency:

$$
\text{RHAE} = \min\!\left(1.15,\; \left(\frac{A_{\text{human}}}{A_{\text{agent}}}\right)^{\!2}\right)
$$

Taking $2\times$ the human action count collapses a solved level's score to $25\%$; scoring $100\%$ requires solving every level of every environment near human efficiency. Between March 25 and November 2026, frontier scores rose from **`<= 0.5%` to `99.9%–100.0%`**. Three structural findings drive Agent Q's design:

1. **Cross-Turn Working Memory Was the Primary Bottleneck (`+37.2 pp` with Identical Weights):** On September 3, the exact same `GPT-6 Astra` checkpoint scored **`62.7%`** under the **Standard** harness (which discards reasoning traces after every action) and **`99.9%`** under the **Provider Adapter** harness (which preserves cross-turn reasoning state and compacts history cleanly; `GPT-6.2` subsequently hit `100.00%`, while `Claude Fable 5.2` reached `81.2%` on Standard). **Harness state continuity moved capability by nearly 40 percentage points without touching a single weight.**
2. **Every Winning System Synthesizes an Explicit Symbolic World Model:** No top entry plays reactively from raw observations. `Astra` maintains a dense symbolic shorthand for object identities, inferred laws, and open plans; **Tufa Labs** (ARC Prize 2026 open-source winner at `72.56%` under strict compute caps) synthesizes an executable code emulator of each environment and simulates candidate plans before committing real moves; **OPINE-World** maintains an explicit causal Python model and triggers immediate program revision whenever an observed state contradicts its prediction.
3. **Bimodal Discovery vs. Execution:** Once an agent induces the true mechanics of an environment, its action count immediately falls inside the human efficiency band. Almost all failures are **premise/rule-discovery failures**—committing to a flawed mental model at Step 0 and burning hundreds of actions attempting repairs inside the wrong hypothesis.

### 1.2 Evidence Line 2 — Pure-Code Causal Induction vs. Neural-Symbolic Synthesis ("Software-First Before RLVR")

Our internal work building a **100% deterministic, zero-LLM symbolic causal synthesizer and multi-core portfolio planner** for unseen interactive environments (strictly `0` LLM calls, `0` neural post-training, `0` per-environment rules, `0` surviving `#authority` mutants, bit-identical `2×` consecutive `SHA-256` ledger parity, and an unbypassable untouched holdout suite) establishes **both** how far pure compositional software reaches and the exact seam where neural synthesis enters:

- **Compositional Symbolic Solvers Reach Far Higher Than Naive Baselines Suggest (`> 190×` RHAE Lift, `0` GPU/TPU Hours):** Iterating purely in deterministic native Coax (`< 5 ms` Minimum-Description-Length AST sketch synthesis + `> 150M` transitions/sec multi-core `BFS` / `IW(1)` / `IW(2)` / `Serialized Iterated Width` / `Weighted A*`) drove unseen multi-level benchmark performance from **`0.28%` to `> 53%` suite RHAE**—solving **`~60%` of all unseen levels** and **`40%` of entire multi-level unseen environments to `100.00%` RHAE** while holding **`100.0%` (`200/200` environments, `1,002/1,002` levels)** on untouched procedural holdout.
- **Why "Software-First Before RLVR" Is a Mandatory Gate:** Launching SFT or RLVR (`GRPO`) on top of an unhardened `0.28%` runtime would have drowned policy gradients in `99.7%` zero-reward rollouts caused by **systems bottlenecks masquerading as reasoning failures**: streaming parser overflows on multi-thousand-subframe episodes, stale compiled `.dylib` cache collisions when standard libraries evolved, `48`-segment planner horizon caps truncating `60–200`-step solutions, and action-pool starvation across hybrid modalities. Eliminating those bottlenecks deterministically in `< 10 s` single-environment / `< 110 s` suite inner loops solved `40%` of unseen environments at `$0.00` and isolated crisp, exact residual diffs on the rest.
- **Where Pure Hand-Authored Grammars Still Meet Neural Synthesis:** Even a rich library of algebraic combinators (finite-field $\mathbb{Z}_K$ CSPs, greedoid overwrite peeling, dihedral mirror involutions, conserved 1D hydraulic Wasserstein flows, recursive macro tree unification, spacetime co-op tape replay) advances one compositional operator family at a time when a genuinely novel visual/domain primitive appears. Pairing an open-ended LLM proposer (`Qwen4`) with a **100% historical-replay transition gate** lets the neural model propose compact DSL patches *only* when deterministic synthesis reports `has_exact == false`—never hallucinating unverified plans.
- **Unified with OpenAgents' W3.1 & W3.2 Laws:** In [`executor-distill-h1-h3-h5.md`](../verification/executor-distill-h1-h3-h5.md), training neural weights via gradient descent to simulate exact symbolic execution scored **`0.0%` held-out** across `4.9M` tokens; in [`executor-w31-hybrid-exec.md`](../verification/executor-w31-hybrid-exec.md), pairing a neural router (`rank-8` LoRA) with frozen `binary64` Class-E exact cores scored **`100.0%` (`48/48`)** with `0` KV re-prefills.

> **The Synthesis Law for Agent Q:** Never launch expensive RLVR post-training to paper over deterministic parser, cache, or planner bugs; never ask stochastic Qwen4 weights to mentally simulate exact execution (`0.0%` ceiling); and never expect a fixed grammar to replace open-ended synthesis on novel domains. **Harden the deterministic substrate first, let Qwen4 propose compact candidate patches/programs where deterministic rules lack coverage, and gate every action through exact Coax / Class-E verification.**

### 1.3 Evidence Line 3 — "System One" & Coder One on Terminal-Bench ([`Episode 286`](../transcripts/286.md), [`Episode 287`](../transcripts/287.md))

In **Coder One** ([`Episode 287`](../transcripts/287.md)), we placed a deterministic probe loop and fast typed judgments (`< $0.01` across 30 steps, `1–5 s` latency) directly in front of the coding model:

- **Eliminating Blind Exploration (`-61%` Cost, `-37%` Agent Time):** Across an 8-task × 3-trial Terminal-Bench development slice, deterministic read-only Step-0 probes + small-model evidence selection handed the coding executor a pre-digested repo briefing. The executor issued **zero exploratory shell commands**, started directly on the fix, held pass rate constant, cut compute cost by **`61%`**, and cut agent wall time by **`37%`**.
- **Beating Stock Frontier Harnesses Head-to-Head:** Deployed overnight against the broader Terminal-Bench suite, Coder One **outscored stock Claude Code on identical tasks (`+2` additional passes at `-42%` lower total dollar cost)**.
- **Evidence Curation Beats Advisory Hints:** Passing small-model judgments to the main model as *advisory text hints* barely moved pass rates; using those judgments in deterministic code to **select which files and command outputs enter the main model's prompt** produced the breakthrough.
- **Cross-Lab Routing Headroom (`15×`) & `NIP-OPT` Network Effects:** Post-run oracle analysis across heterogeneous models showed a **`15×` cost reduction** (`~$0.07` vs. `~$1.05`) from picking the cheapest verified `{model, effort, toolset, probe_profile}` per task class—a neutral cross-model control plane that no single closed model lab will ever build for its competitors' weights.

---

## 2. Resolving the Central Silicon Paradox: "No-KV-Cache" Context Rebuilding vs. Psionic `GDN + QSA` Prefix Immutability

[`Episode 286`](../transcripts/286.md) poses a deliberately provocative design question: *"How would you design a coding agent if LLMs had no KV cache?"* Without cache lock-in, an ideal harness would re-score every historical chunk (`tool_input`, `tool_output`, `reasoning`, `dialogue`) on every step along a 4-level fidelity dial (`omit` | `one_line` | `summary` | `verbatim`), assembling a fresh, noise-free prompt tailored strictly to the next action.

At first glance, [`MASTER_SPEC.md`](MASTER_SPEC.md) appears to mandate the exact opposite: **100% byte-immutable `Snapshot B` prefixes** so Turn-2+ tool responses hit `< 25 ms` TTFT on local hardware.

On **`Qwen4-35B-A3B` running on Psionic**, both principles are physically true—on **two different timescales**. Mutating a single token at index $i < N_{\text{tail}}$ invalidates both the QSA KV pages (`26 MB/1K` in `kv_q8`) and the **`30 MiB` recurrent `BF16` Gated DeltaNet (`GDN`) state** from $i$ to $N_{\text{tail}}$, incurring a deterministic re-prefill penalty:

$$
\Delta t_{\text{reprefill}}(i) = \frac{N_{\text{tail}} - i}{R_{\text{pp4096}}}
$$

Paying $\Delta t_{\text{reprefill}}$ on *every* shell call destroys interactive throughput; **never** paying it lets dead ends, stale file reads, and falsified hypotheses rot the active window until attention degrades. Agent Q resolves this via **Epoch-Compiled Context**:

```mermaid
flowchart LR
    subgraph E0["Phase 0 — Pre-Freeze Deterministic Briefing (< 1.0 s, 0 Qwen4 Tokens)"]
        P0["Parallel Native Probes\n(git, tree, target symbols, test runner)"] --> J0["Olmicro Sidecar Ranker\n(omit | 1-line | excerpt | full)"]
    end

    subgraph E1["Intra-Epoch Execution (100% Snapshot B Hit, < 25 ms TTFT)"]
        SNAP["Frozen Snapshot A + Epoch Briefing + Symbolic State Ledger"] --> STEP["Append-Only Steps (Predict -> Tool -> Verify)"]
    end

    subgraph E2["Epoch Boundary Checkpoint (Subgoal Locked | Hypothesis Falsified | 0.75 Pressure)"]
        STEP --> COMP["Compile Updated QSymbolicStateLedger\n+ Drop Exploratory Debris (1 Amortized pp4096 Re-Prefill)"]
    end

    J0 --> SNAP
    COMP -->|"Fresh Clean Epoch Prefix"| SNAP
```

1. **Before Token 1 (`Epoch 0`):** Spend cheap parallel native CPU probes + `Olmicro` (`275M–450M`) chunk scoring *up front* so the initial prefix Q freezes is already dense, relevant, and noise-free.
2. **Inside an Epoch (`Intra-Epoch`):** Keep `[0..N_{\text{tail}}]` **100% byte-immutable** (`Snapshot B` `< 25 ms` TTFT). Never mutate mid-prefix tokens for minor tidy-ups.
3. **At Landmark / Falsification Checkpoints (`Epoch Boundary`):** When a subgoal flips green, a key hypothesis is falsified, or context crosses `0.75` pressure, pay **one** fast local `pp4096` re-prefill (`~150–300 ms` on Metal 4 / CUDA for a `12K` recompiled context) to **rebuild the context from scratch out of the Typed Symbolic State Ledger + active file buffers**, vaporizing every dead-end trace from the previous epoch.

---

## 3. Eight Concrete Architectural Contracts for Agent Q

### Contract 1 — Compact Into a Typed Symbolic State Ledger, Never Lossy Prose Alone (`q.compaction.symbolic-ledger`)

On ARC-AGI-3, every `97%+` agent maintained structured symbolic working state (verified object invariants, candidate causal laws, open plan steps, and falsified actions)—whereas free-form prose summaries blur line numbers, invert negations, and forget *why* a previous approach failed, triggering the post-compaction re-read treadmills documented in [`small-model-harness-control`](../research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md). Likewise, [`Episode 286`](../transcripts/286.md) notes that generic LLM summarization attempts an ill-posed compression problem unless anchored to an explicit task schema—and that subdirectory gotchas and safety invariants must be **compaction-immune**.

In Agent Q, `q.compaction.three-stage` compiles history into a Schema-validated **`QSymbolicStateLedger`** carried verbatim across every epoch boundary:

```ts
export interface QSymbolicStateLedger {
  /** Immutable user objective + acceptance criteria (never paraphrased across nested compactions). */
  readonly goalContract: {
    readonly verbatimPrompt: string
    readonly acceptanceChecks: ReadonlyArray<string>
  }
  /** Directory-scoped gotchas, INVARIANTS.md rules & loaded skill constraints immune to pruning (Ep 286). */
  readonly compactionImmuneConstraints: ReadonlyArray<{
    readonly scopePath: string
    readonly rule: string
  }>
  /** Repo facts proven by a concrete observation (cited by SessionSeq so Q can re-read on demand). */
  readonly confirmedInvariants: ReadonlyArray<{
    readonly id: string
    readonly fact: string
    readonly witnessSeq: number
  }>
  /** Active candidate explanations for unresolved bugs/behaviors (version space; k >= 1). */
  readonly activeHypotheses: ReadonlyArray<{
    readonly id: string
    readonly claim: string
    readonly distinguishingProbe?: string
  }>
  /** Falsified approaches + exact counterexample seq — hard-blocked from blind repetition. */
  readonly falsifiedDeadEnds: ReadonlyArray<{
    readonly approachSignature: string
    readonly counterexampleSummary: string
    readonly witnessSeq: number
  }>
  /** Monotonic subgoal DAG where each node locks in only when its check command exits 0. */
  readonly subgoals: ReadonlyArray<{
    readonly id: string
    readonly title: string
    readonly verifyCommand: string
    readonly status: "pending" | "in_progress" | "verified_locked"
    readonly lockedAtSeq?: number
  }>
}
```

### Contract 2 — The Four-Kind Step Algebra: Code Owns Control (`Operation | Judgment | Session | Controller`)

[`Episode 287`](../transcripts/287.md) establishes Coder One's foundational invariant: **code owns control; the small model judges; the executor generates; and a probability never executes a command, grants authority, or declares completion.** Symbolic solvers obey the identical separation—once state transitions are modeled, a deterministic controller drives execution without stochastic drift in the loop header.

Every plugin and step transition in `packages/agent/src/q/` must declare its exact algebraic role:

| Step Role | Substrate in Agent Q | Allowed Inputs & Outputs | Hard Prohibition |
| :--- | :--- | :--- | :--- |
| **`Operation`** | Deterministic Effect TS / native Coax (`q.probe.*`, `q.spill.*`, `q.exec.*`) | `State -> Observation` (probes, AST/symbol outlines, Class-E `binary64` verification, model-free `toolResultPruner`) | Zero stochastic LLM calls; deterministic output for identical workspace + seed |
| **`Judgment`** | Local `Olmicro` (`275M–1.4B`) or `Elephant` (`q.sidecar.olmicro`) | `State -> TypedScore` (`boolean \| enum \| [0,1]` chunk relevance, drift score, task complexity class in `< 50 ms` locally) | **Never** runs tools, **never** mutates files, **never** bypasses `#authority`, **never** injected as rambling prose |
| **`Session`** | `Qwen4-35B-A3B` on Psionic (or opt-in Sovereign Cloud Delegate) | `(EpochBriefing, SymbolicLedger, TailSteps) -> StructuredToolCall \| Reply` via native Ch 53 DFA / function-call wire | **Never** asked to output brittle JSON-in-raw-text strings (the exact Gemini failure mode caught in Ep 287 `[39:30]`) |
| **`Controller`** | `#authority` Coax (`runtime/`) + `QBootstrapSpine` | `(State, Observation, TypedScore) -> NextTransition` (`continue`, `recompile_epoch`, `probe_distinguish`, `escalate`, `halt`) | **100% deterministic (`0` surviving mutants)**; owns step ceilings, taint transitions, and completion gates |

### Contract 3 — Step-Zero Deterministic Probe Battery & `Olmicro` Evidence Curation (`q.probe.step-zero`)

Both ARC-AGI-3 and Microcoder's historical Terminal-Bench traces show that **early blind mutations destroy entire runs**. On local hardware, an exploratory LLM round-trip costs `1–4 seconds` of GPU decode, whereas 8 parallel native OS/Coax probes complete in **`< 250 ms` for `$0.00`**.

Before `Qwen4` generates its first token on a coding task, `q.probe.step-zero` runs a bounded read-only probe wave in parallel:
1. Resolve every file/symbol/directory path named in the user's prompt (`stat`, line count, top-level AST/CTags symbol outline).
2. Capture `git status -sb`, `git log -n 5 --oneline`, active worktree state, and nearest `AGENTS.md` / `INVARIANTS.md` / directory gotchas.
3. Fingerprint workspace build/test entrypoints (`package.json`, `coax.toml`, `Cargo.toml`, `pyproject.toml`, `Makefile`).
4. Score all probe chunks through `Olmicro` (`omit | one_line | excerpt | full`) and pack the winning spans directly into the frozen `Epoch 0` briefing—targeting **`0` exploratory shell calls** before Q's first hypothesis or edit on explicit-target tasks.

### Contract 4 — Counterexample-Driven Version Spaces & Minimum-Cost Distinguishing Probes (`q.guard.hypothesis-check`)

In causal program synthesis, two failure modes recur constantly: (a) retrying an action after an observation already falsified its premise, and (b) **premature commitment** when a single observation fits $k \ge 2$ distinct candidate rules (e.g., an HTTP `200` stream truncation fitting *either* a client parser bug *or* a 300-second server deadline).

Agent Q imports both synthesis disciplines into its coding loop:
- **Predict-Before-Verify:** Each verification tool call (`coax test`, `pnpm test`, reproduction command) records a lightweight structured expectation (`expectedExit`, `expectedSignalSubstring`, `testsHypothesisId`) in the session log.
- **Immediate Counterexample Revision:** When actual output contradicts the expectation, the hypothesis moves into `falsifiedDeadEnds` at the next step. Re-issuing an edit or command with the same normalized signature after a falsifying counterexample is blocked by `Controller` policy.
- **Distinguishing-Probe Rule:** Whenever a failure matches $\ge 2$ plausible root causes in `activeHypotheses`, Q must execute the **cheapest read-only distinguishing probe** (`git grep`, log timestamp diff, `sqlite3` query, minimal repro) that separates Hypothesis A from Hypothesis B *before* touching production source files.
- **Session Prediction Calibration:** The fraction of verification steps whose `expectedExit` / `expectedSignalSubstring` matched reality is tracked per session. A falling calibration curve signals **"model of the repo is wrong"** far earlier than raw step ceilings.

### Contract 5 — Monotonic Subgoal Landmarks & Reversibility-Ordered Execution (`q.guard.landmarks`)

Symbolic planners tame deep search horizons by decomposing plans into short hops separated by **landmarks** whose completion counter moves monotonically upward, while testing action **reversibility** before shrinking the reachable state space.

- **Monotonic Landmark Counter:** Every multi-step task decomposes into `2–6` `subgoals` in `QSymbolicStateLedger`, each tied to an objective check (`tsc --noEmit`, `coax test FILE --only X`, `coax mutate`). Once `verified_locked`, any subsequent edit that regresses a locked landmark check triggers an immediate warning and rollback option. Stall detection triggers on **`N` steps with zero upward landmark delta**, rather than crude tool-name repetition counts.
- **Reversibility Hierarchy:** `Controller` orders candidate actions along a strict reversibility lattice:
  1. *Pure read-only probes* (`0` state change)
  2. *Worktree-isolated edits & local tests* (`100%` `git checkout` / `SessionRevert` reversible)
  3. *Dry-run / `--replay` simulations* (`prepush --replay HEAD`, `--dry-run` migrations)
  4. *Irreversible external effects* (`git push`, DB migrations, external messages, paid cloud delegation — gated by `#authority` + landmark green status).

### Contract 6 — Synthesize Micro-Models Only Where the Real Compiler/Test Oracle Is Slow or Destructive

A crucial distinction separates ARC-AGI-3 from everyday coding: in an unknown puzzle game, every exploratory probe costs RHAE score, so `Tufa Labs` *must* synthesize a private emulator to test plans cheaply. In software engineering, **the repository already ships with a fast, exact, free world simulator: the compiler (`coax check`, `tsc`), unit tests, and APFS copy-on-write git worktrees.**

Agent Q therefore **uses the real compiler/test oracle directly** for ordinary code edits, and reserves explicit **micro-model / formal harness synthesis** for the four regimes where direct trial-and-error is slow, nondeterministic, or destructive:
1. **Concurrent & Distributed Protocol Races:** Synthesizing a bounded Coax `#forall` property test or Effect `Story.explore` schedule explorer to exhaustively test interleavings in milliseconds.
2. **Algebraic / Cryptographic & Financial Invariants:** Modeling bit/field bounds or conservation laws in `#authority` Coax (`0` surviving mutants) before touching production custody or wire code.
3. **High-Latency Substrates (`> 60 s` Docker/VM/GPU Loops):** Extracting a `< 1 s` standalone unit/replay harness (`q.inference.replay-fixture`) before running full container verification.
4. **Irreversible Production / Schema Migrations:** Testing against an in-memory SQLite/Postgres shadow clone before touching live state.

### Contract 7 — Sub-Minute Bit-Exact Replay Loops, Setup-Tax Accounting & Experiment Ledgers (`q.eval.fast-loop`)

Both our symbolic solver program and [`Episode 287`](../transcripts/287.md) converged independently on the same operational law: **iteration velocity collapses the moment your feedback loop crosses ~60 seconds.** In Coder One's Terminal-Bench runs, **container setup averaged `273 s` against just `52 s` of actual agent execution** (`84%` infrastructure overhead).

Agent Q enforces a two-tier engineering loop for harness and plugin development:
- **Inner Loop (`< 45 s`, Bit-Identical, `$0.00`):** `q.inference.replay-fixture` replays recorded `ATIF-v1.8` / `.jsonl.zstd` trajectories deterministically through the real `QProfileManifest` loader, testing `Step-0` probes, `QSymbolicStateLedger` compaction, `Controller` transitions, and `#authority` mutation gates (`0` survivors) in seconds with zero container spin-up.
- **Append-Only Experiment Ledger (`experiment_ledger.jsonl`):** Every harness/kernel/LoRA experiment records `{ timestamp, hypothesis, changedSurface, innerLoopDelta, holdoutVerdict, committedOrRolledBack }`—including **failed** experiments so agents across sessions never re-run falsified ideas.
- **Outer Promotion Loop (Harbor Docker / Live Silicon):** Full container Terminal-Bench runs exist strictly to **confirm and quarantine-gate (`Ch 274`)** candidates that already won on the `< 45 s` inner loop—always reporting `T_setup` separately from `T_agent`.

### Contract 8 — Orthogonal Metrics, Expected-Total-Cost Decision Loss & `NIP-OPT` Network Effects

Epoch AI's sharpest critique of ARC-AGI-3's RHAE metric is that **compressing task completion and action efficiency into one nonlinear scalar destroys interpretability**—while never informing the agent in its prompt whether speed, action count, or accuracy is being optimized.

1. **Separate Columns Always:** Every Agent Q scorecard reports **`Pass@1`**, **`Turns`**, **`Prompt / Decode Tokens`**, **`T_agent` (s)**, **`T_setup` (s)**, **`Prediction Calibration (%)`**, and **`Compute Cost ($ USD)`** as separate unblended columns, and explicitly states the active budget mode (`thorough` vs. `fast` vs. `minimal-actions`) in Q's `<context_delta>`.
2. **Explicit Expected-Total-Cost Objective (for Routing & Promotion):** When `Controller` or `q.evolve` ranks competing configurations $\pi = (\text{model}, \text{effort}, \text{profile}, \text{probes})$ on a task class, it minimizes Episode 287's explicit operational loss:

$$
\mathcal{L}(\pi) = C_{\text{compute}}(\pi) + \lambda_t \cdot T_{\text{agent}}(\pi) + \bigl(1 - P_{\text{pass}}(\pi)\bigr) \cdot C_{\text{fallback}}
$$

   For Tier-0 local Qwen4 (`C_compute = $0.00`), $\mathcal{L}(\pi)$ reduces cleanly to $\lambda_t T_{\text{agent}}(\pi) + (1 - P_{\text{pass}}(\pi)) C_{\text{fallback}}$—quantifying *precisely* when spending `200 ms` on Step-0 probes or escalating a stalled task to a cloud delegate reduces total expected user cost.
3. **Signed `NIP-OPT` Optimization Records (Compounding Network Effect):** Following [`Episode 287`](../transcripts/287.md) `[02:33:00]`, every Ch 274-verified configuration win (which `{profile, LoRA, Class-E core, probe_set, model_tier}` won on which workload fingerprint, with reproducible benchmark receipts and `executor-release.v2` PQ signatures) can be published as an open **`NIP-OPT`** record—turning every operator's verified hill-climb into a shared cross-lab routing advantage no closed model vendor can replicate.

---

## 4. Six Deep-Synthesis Laws from Scaling Symbolic Causal Engines (`> 53%` Zero-LLM RHAE)

Pushing deterministic causal program synthesis from single-level toy mechanics across deep (`60–300`-step), partially observable, multi-entity environments surfaced **six non-obvious systems and reasoning laws** that transfer directly to Agent Q's coding harness, benchmark evaluation, split routing, and external delegation:

### 4.1 Transitive Dependency Salting for Content-Addressed Caches (`The // auto_salt Law`)

- **Failure Discovered:** Caching compiled native models (`libworld_<hash>.dylib`) by hashing only the synthesized leaf program (`body_src`) silently served stale machine code whenever an imported transitive standard-library procedure changed—causing valid fixes to appear broken and broken models to pass cached checks.
- **Agent Q Architectural Rule:** Every content-addressed cache in Agent Q—Psionic `Snapshot A` prefix files (`~/.openagents/cache/psionic/prefix-<sha256>.bin`), Class-E `exec-vm-v1` module receipts (`~/.openagents/modules/<sha256>/`), `Qwen4XmlToolDfa` compiled grammars, and `replayFixture` artifacts—**must fold the cryptographic digest of its transitive runtime dependencies** (serializer/encode version, tool schema set, and execution-world contract) into the cache key, while scoping invalidation strictly to entries that import the modified layer so untouched holdout caches stay `100%` warm.

### 4.2 Verifier-Exported Minimal Action Quotients & Modality-Safe Pruning

- **Failure Discovered:** Enumerating raw syntactic candidates (`50+` connected components or overlapping boundary coordinates) flooded search with dead no-ops and ambiguous multi-entity targets; conversely, adding an aggressive mid-search click refresher optimized for *hybrid* (`directional + click`) environments accidentally collapsed *pure-click* environments to a 1-action pool on segment $\ge 1$ (`dropping a solved environment from 100% to 50%` until caught by full-suite regression gating).
- **Agent Q Architectural Rule:**
  1. **Co-Design Action Discovery with the Verifier:** Where a deterministic analyzer, LSP index, or compiled model knows the **minimal causal action quotient** (deduplicating actions that produce identical post-state hashes and preferring self-identifying interior anchors over shared boundaries), export that noise-free action set directly (`cutting branching factors 3×–5×`).
  2. **Modality-Safe Fail-Open Invariant:** Any dynamic action/context pruner conditioned on a specific modality (`has_dir`, `has_git`, `has_lsp`, `isMicroLocalContext` in [`ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md`](ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md) §4.1) **must preserve the full base candidate pool whenever its precondition is absent**, verified by full-suite cross-domain regression gates before every push.

### 4.3 One Surgical Intermediate Trace (`subframes` / `first_bad_seq`) Beats Ten Rounds of Aggregate Guessing

- **Failure Discovered:** Inferring hidden environment rules from aggregate episode scores repeatedly seduced iteration into **plausible false ontologies**—such as modeling rising-edge toggle latches as cross-episode persistent state, missing transient mid-tick entity-crush transitions, or assuming static bounds on environments whose camera dynamically panned only when a *loaded* carrier approached the viewport border. Every single `100%` breakthrough came the instant we stopped tweaking heuristics and inspected **one surgical intermediate trace** (`first_bad_seq`, intermediate subframes, and the exact first mismatch tuple `sample0`).
- **Agent Q Architectural Rule:** Enforces [`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](TERMINAL_BENCH_HILLCLIMBING_SPEC.md) §3.2 & §5.1:
  - Never tune prompts, caps, or plugins from aggregate `Pass@1` tables alone.
  - Always inspect raw Turn 1–2 wire envelopes (`request-dump-sample.json`) and pinpoint `first_bad_seq` + exact state delta (`expected` vs. `observed`) in the `ATIF-v1.8` trace before writing a single line of candidate code.

### 4.4 Persistent World-Coordinate Stitching Under Partial Observability (`Viewport & Split-Host Continuity`)

- **Failure Discovered:** When an environment is larger than its `64×64` observation window—and shifts its viewport dynamically as an agent climbs or ferries state across borders—treating each frame in local screen coordinates causes immediate verification failures (`> 1,600` "mismatched" pixels whenever newly revealed border strips enter view).
- **Agent Q Architectural Rule:** Large codebases (`> 100K` LOC), paginated `read` slices (`FileStateCache.isPartialView`), and split `(QLlmRoute, QExecutionWorld)` sessions ([`SPLIT_INFERENCE_EXECUTION_SPEC.md`](SPLIT_INFERENCE_EXECUTION_SPEC.md) §2.2 & §8) are **partially observable viewports over a larger persistent world**:
  - Anchor facts in canonical world coordinates (`repo-relative canonical path + content SHA-256 + execution hostId`), never ephemeral line-window offsets or inference-host OS paths.
  - When a partial view expands or `execution` switches hosts (`<context_delta kind="execution_host_changed">`), merge newly observed slices into `QSymbolicStateLedger` + `FileStateCache` and verify invariants over the **known overlapping domain** rather than invalidating unaffected invariants.
  - When delegating a subtask into an isolated worktree ([`ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md`](ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md) §6.1–6.2), project the parent's uncommitted dirty-tree overlay and `<agent_q_delegation_brief>` (`confirmedInvariants` + `falsifiedDeadEnds`) so the delegate starts inside the exact same stitched world state.

### 4.5 Goal-Regression Peeling, Involutive Bitsets & Non-Parametric State Over Brittle Templates

- **Failure Discovered:** Forward search over idempotent overwrite operations (`last-write-wins` masks across $K$ colors, $b \approx 84$) explodes exponentially, while hand-parameterized shape templates (`cross`, `box`, `bar`) shatter on the first asymmetric or concave exception. Reversing time (**greedoid backward peeling** from target postconditions), precomputing involutive bitset preimages (`55×` speedup), and replacing parametric templates with **lossless bit-packed occupancy sets** collapsed intractable levels into `< 1 ms` exact plans.
- **Agent Q Architectural Rule:**
  - Reason **backward from exact target postconditions** (`goalContract.acceptanceChecks`, failing assertion line, required wire schema in `protocols/proto/registry.json`) to isolate the minimal set of causal edits before forward execution.
  - Prefer **lossless structural representations** (AST spans, real unified-diff hunk headers verified per-hunk through Class-E `oa-exec-diff-verify`, exact `SHA-256` file pre-images) over brittle regex templates or fabricated aggregate heuristics.

### 4.6 Survivorship Paradox in Step-Weighted Auxiliary Metrics (Contract 8 Corollary)

- **Failure Discovered:** When suite solve rate jumped from `34.75%` (`52` levels) to `53.11%` (`67` levels) and `100%`-completed environments doubled, the step-weighted aggregate `% of exploratory transitions explained` **dropped from `62.5%` to `33.9%`**. Why? Solved environments now finished in `3–21` exploration steps (`95%+` planned moves, contributing almost zero denominator weight) instead of grinding `350` verified steps on a stuck mid-level—concentrating `90%+` of all exploratory steps onto brand-new, previously unreachable frontier levels!
- **Agent Q Architectural Rule:** Never optimize or gate promotions on **step-pooled / token-pooled auxiliary ratios** (mean cache-hit `%` pooled across unequal turn counts, tool-success ratio, or per-step calibration pooled without task stratification), which exhibit Simpson's paradox whenever easy/medium tasks collapse from `7` turns to `2` turns (`LAW-TB-001`). Always stratify metrics **per task** on identical paired splits (`Pass@1`, paired $\Delta \text{Turns}$, paired $\Delta T_{\text{agent}}$, and expected total cost $\mathcal{L}(\pi)$ per [`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](TERMINAL_BENCH_HILLCLIMBING_SPEC.md) §4.1).

---

## 5. Boundary of Transfer: What Agent Q Explicitly Leaves Behind

Not everything from puzzle-grid symbolic reasoning belongs in a coding agent. Agent Q explicitly **rejects** four false analogies:

1. **Grid Perception & 2D Spatial Physics Induction:** Connected-component pixel segmentation, sprite underlays, color-wheel transforms, and rigid-body cellular automata are domain-specific to 2D grid games and have zero overlap with ASTs, type systems, or POSIX processes.
2. **Zero-Prior Tabula Rasa Assumptions:** Puzzle benchmarks deliberately strip human language, standard libraries, and conventions to test raw fluid induction. Real software repositories are **saturated with high-leverage priors**—type signatures, `AGENTS.md`/`INVARIANTS.md`, git blame history, idiomatic framework patterns—and Agent Q should exploit every one of them aggressively at Step 0.
3. **Compiling General Search / Constraint Solvers into Neural Weights:** Per [`MASTER_SPEC.md`](MASTER_SPEC.md) §3.2, standalone native Coax CPU code executes combinatorial search ~`1,300×` faster than `exec-vm-v1` weight matrices. Class-E compiled weight cores are reserved strictly for **compact (`<= 4 KiB`) in-stream exact verification subroutines** (`diff-verify`, `regex-nfa`, `conf-lint`, `edit-anchor`) that avoid breaking KV/GDN decode streams.
4. **"Determinism Instead of the Model":** Pure hand-coded symbolic induction plateaus without a neural synthesizer to propose new abstractions. Determinism in Agent Q exists to **amplify, ground, and verify** Qwen4—never to straitjacket open-ended engineering judgment into brittle regex heuristics.

---

## 6. Direct Integration Map into Agent Q (`Q1` → `Q8` & Companion Specs)

| Contract | Target Agent Q Module / Seam | Module & `#authority` Proof Verified | Live `OpenAgentsEngine` Runtime Default |
| :--- | :--- | :--- | :--- |
| **Epoch-Compiled Context & `QSymbolicStateLedger`** | `symbolicLedger.ts` + `liveSymbolicHarness.ts` + `promptAndContextHooks.ts` (`#14376`) | **Q2 Verified:** `tests/agent-q-q2-spine.test.ts` (`< 5 ms` `toolResultPruner`, `100%` `goalContract` & `compactionImmuneConstraints` retention) | **Q6.1 Default ON:** Live `agent-q` context hook preserves `100%` intra-epoch `Snapshot B` immutability (`prefixInvalidations === 0`), emits `<context_delta>` budget modes (`thorough \| fast \| minimal-actions`), and persists `q-symbolic-ledger.json` (`tests/agent-q-q6-1-epoch-ledger.test.ts`) |
| **Four-Kind Step Algebra & Judge Channel-Break** | `QBootstrapSpine` + `#authority runtime/agent/{q_authority,q_pqc_evolution}.coax` + `packages/shared/src/goal-verification.ts` (`#14380`) | **Q2/Q4/Q5 Verified:** **`0` surviving `#authority` mutants** (`125` `q_authority` + `86` `q_pqc_evolution`) proving `Judgment` never executes/authorizes effects | **Q6.2/Q6.5 Default ON:** `executeOlmicroStepZeroJudgment` enforces `QA_ROLE_JUDGMENT`; `buildGoalReopenPrompt` across `SessionHub` & `ProjectLifecycle` leaks `0` chars of Stage-B subjective rubric prose (`GoalVerification.test.ts` `9/9`) |
| **Step-Zero Deterministic Probe + `Olmicro` Curator** | `stepZeroAndGuards.ts` + `olmicroCurator.ts` + `promptAndContextHooks.ts` (`#14377`) | **Q2/Q3 Verified:** `147.86 ms` monorepo probe + `< 50 ms` `Olmicro` scorer (`16/36/128 GB` co-residency tiers; base `olmicro-275m-base` checkpoint guarded honestly until SFT head lands) | **Q6.2 Default ON:** Freezes `<step_zero_briefing>` onto `Epoch 0` `messages[0]` before Token 1 (`0` exploratory calls before first edit; `6.16 -> 2.08` mean turns across 25 Docker tasks in [`q6-docker-25task-ab-receipt.md`](baselines/q6-docker-25task-ab-receipt.md)) |
| **Predict-Before-Verify & Distinguishing Probes** | `QHypothesisTracker` + `q_ledger` + `toolHooks.ts` (`#14378`) | **Q2 Verified:** `tests/agent-q-q2-spine.test.ts` (`falsifiedDeadEnds` & `k >= 2` distinguishing-probe guard) | **Q6.3 Default ON:** Live `execute.before` / `execute.after` hooks block `falsifiedDeadEnds` retries, enforce distinguishing probes on `>= 2` hypotheses, and emit `qPredictionCalibrationPct` (`tests/agent-q-q6-3-tool-guards.test.ts`) |
| **Monotonic Subgoal Landmarks & Reversibility Lattice** | `QLandmarkAndReversibilityGuard` + `#authority q_authority.coax` + `toolHooks.ts` (`#14378`) | **Q2/Q6.3 Verified:** `q_auth_reversibility_landmark_gate` (`25/25` mutants killed, `0` survived) | **Q6.3 Default ON:** Re-verifies locked subgoals on overlapping file edits, blocks `irreversible` effects until landmarks pass, and narrows `"Always Allow"` to `ask` on `tainted` `critical`/`send` calls |
| **In-Stream Class-E Exact Cores (`<exec_call>`)** | `classERouter.ts` + `agentQProviderPlugin.ts` + `vendor/psionic` `qwen4-serve.c` (`#14379`) | **Q3 Verified:** `13/13` `exec-vm-v1` `binary64` cores (`100%` Ch 234 LE32 SHA-256 replay, `1`-bit tamper refusal) | **Q6.4 Default ON:** Live SSE/JSON `agentQProviderPlugin` + native Seam-2 `qwen4-serve.c` (`9b990411`) slot prefill (`1` vs `4` HTTP turns, `4.38×` faster, `4.14×` fewer prompt tokens in `tests/agent-q-q6-4-live-classe.test.ts`) |
| **`< 45 s` Bit-Exact Replay, $\mathcal{L}(\pi)$ & `NIP-OPT` Records** | `replayFixture.ts` + `pqcPylonAndNipOpt.ts` + `agent-q-nip-opt-v1.json` (`#14381`) | **Q1/Q4/Q5 Verified:** `1.07 s` `2×` `ATIF-v1.8` bit-identical replay + hybrid `SLH-DSA-128s` / `ML-DSA-65` `NIP-OPT` (`wire-check` clean) | **Q6.6 Promoted:** 25-task Ch 247-clean Docker paired A/B (`25/25` `Pass@1`, `<= 3`-turn `0% -> 100%`, `-48.0%` decode tokens, $\mathcal{L}(\pi)$ `16,800 -> 16,050`, Ch 274 `promoted`, [`q6-docker-25task-ab-receipt.md`](baselines/q6-docker-25task-ab-receipt.md)) |
| **Out-of-Distribution Symbolic Memory Stress Test *(Axis 6)*** | `evals/symbolic-grid-ood/run-ood-bench.mjs` (`q-sdk-minimal`, `#14381`) | **Q6.6 Verified:** 5 unseen zero-instruction causal state-transition environments on live `Qwen4-35B-A3B` (`$0.00`) | **Q6.6 Verified:** `Standard` stateless **`3/5` (`60%`)** vs. `Stateful QSymbolicStateLedger` + Contract 6 causal synthesizer **`5/5` (`100%`, `+40.0 pp` lift)**, calibration `23.8% -> 40.5%` ([`q6-axis6-ood-symbolic-receipt.md`](baselines/q6-axis6-ood-symbolic-receipt.md)) |
| **Split `(QLlmRoute, QExecutionWorld)` Continuity *(Waves S0–S5)*** | [`SPLIT_INFERENCE_EXECUTION_SPEC.md`](SPLIT_INFERENCE_EXECUTION_SPEC.md) (`q_split_routing.coax`, `host-infer.coax`, `remoteExecutionWorld.ts`) | **Spec v1.0:** `#authority` tailnet `infer` grant + `X-OA-Session-Key` `Snapshot A/B` & drafter isolation | Anchors `Step-0` & `<epoch_ledger>` strictly to the **execution** host (`§4.4` world-coordinate stitching), emitting `<context_delta kind="execution_host_changed">` on host switch with `0` cross-OS path hallucinations |
| **Sovereign Worktree Delegation Brief & Per-Hunk Verify *(Waves D0–D5)*** | [`ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md`](ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md) (`q_auth_delegate_gate`, `QSovereignDelegateOrchestrator`) | **Spec v1.0:** `#authority` `QA_CAP_SEND` taint narrowing + dirty-tree worktree overlay + real per-hunk `oa-exec-diff-verify` | Projects `<agent_q_delegation_brief>` (`confirmedInvariants` + `falsifiedDeadEnds`) into `agy acp` / Claude SDK worktrees (`0` repeated dead ends) and folds verified patches back into `<epoch_ledger>` |
| **5-Rung `TB 4.1` Scientific Hillclimb & `LAW-TB-*` / `DEAD-TB-*` Registry** | [`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](TERMINAL_BENCH_HILLCLIMBING_SPEC.md) + [`lessons/tbench-lessons-log.md`](lessons/tbench-lessons-log.md) | **Q7 Operational Standard:** Sealed Ch 247 `24 / 15 / 12` `v4.1.0` splits + paired `ABBA` McNemar & task-cluster bootstrap | Enforces `first_bad_seq` (`F1`–`F10`) trace autopsies (`§4.3`), per-task unpooled scoring (`§4.6`), and mandatory negative-result logging (`experiment_ledger.jsonl`) across 24/7 multi-agent shifts |
