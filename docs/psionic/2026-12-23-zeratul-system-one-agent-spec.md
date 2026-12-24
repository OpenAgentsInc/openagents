# Psionic Agent `Zeratul`: System-One-First Co-Designed Coding Agent Specification

**Date:** 2026-12-23  
**Status:** Canonical Architecture & Implementation Specification (`ZRT-01` → `ZRT-06`)  
**Product Surface:** First-class selectable agent in **Psionic Code** (`apps/psionic-code`: `Shift+Tab` primary cycle, **default when local `PQ4A` is installed**, `/agent zeratul`, `--agent zeratul`, and primary agent/model selector)  
**Implementation Delegation Brief:** [`docs/psionic/delegation/zeratul-v0-psionic-code-brief.md`](./delegation/zeratul-v0-psionic-code-brief.md) (`PsionicEngine` integration, `Shift+Tab`, PQ4A default, Zealot + `ZCT1` auto-download)  
**Default Base Executor:** **`PQ4A`** (`Qwen4-35B-A3B` MoE + `psionic-surgical-lora` + `DFlash2` drafter), backed by heterogeneous local, mesh/Pylon, external-harness, and cloud System Two escalation  
**Companion Specifications:**
- [Episode 313 — Introducing Psionic Zealot 96M](../../docs/psionic/2026-12-23-stackable-zealot-cartridges-plain-english.md) · [System One, Zealot & Full Model Fleet](./2026-12-23-system-one-zealot-vision-and-model-fleet.md)
- [Ironwood TPU7x 168-Hour (7-Day) Master Compute Plan](./2026-12-23-ironwood-7d-168h-compute-plan.md)
- [Modular Models, `ZCT1` Cartridges & Organism Stack](./2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md)
- [Recursive Language Models in Coax (`#13367`)](../research/2026-11-12-recursive-language-models.md) · [Compiler-Aware Runs & Working Memory (`#13444`/`#13445`)](../research/2026-11-13-compiler-aware-runs.md)
- [Small-Model Harness Control Planes (`#14222`–`#14227`)](../research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md)
- [Unified Local + Cloud Collective Architecture (Episode 242 *Khala* lineage)](../architecture/2026-12-08-openagents-unified-local-cloud-spec.md) · [Tassadar & Distributed Mesh Audit](./2026-12-11-distributed-inference-training-mesh-tassadar-audit.md)

---

## 1. Thesis: One Co-Designed Organism, Not a Generic Prompt Around an LLM

Most coding agents today — including Psionic Code's standard raw-model mode (`Neon` or `PQ4A` + tools) — treat the language model as a fixed external black box and bend the entire harness around **preserving one giant append-only KV-cache prefix**.

**Psionic Agent `Zeratul`** is a deliberately different first-class selectable agent inside Psionic Code (`apps/psionic-code`). Rather than chatting with a single monolithic model holding a bloated 80K-token transcript, the user selects **`Zeratul`**: a vertically co-designed package uniting:

1. **System One neural reflexes & stackable 2 MB cartridges (`Zealot-96M` + `Zealot-Large-350M` + `ZEG1` Engrams)** as the primary cognitive fabric;
2. **Ephemeral, manually crafted micro-contexts** compiled per call from an external deterministic **Working Memory + Recursive Language Model (`RLM`) environment** — deliberately **not** constrained by append-only KV-cache preservation;
3. **Deterministic exact execution (`Tassadar` `exec-vm-v1` `<exec_call>` + `Class-E` Wasm weight cores)** for operations LLMs hallucinate (diff offsets, AST checks, regex/glob, schema/DAG validation, arithmetic);
4. **Mechanical micro-specialists (`Dragoon-Draft` `DFlash2`, `Dragoon-Compact`, `Dragoon-Apply`)** so the base model never wastes FLOPs on log summarization or full-file rewrites;
5. **`PQ4A` (`Qwen4-35B-A3B`)** as the default local reasoning/synthesis engine, paired with **heterogeneous System Two subagent escalation** across local models, connected **Psionic/Pylon swarm devices** (the Episode 242 *Khala* collective mesh lineage), external harnesses (**Antigravity** via `antigravity-acp`, generic ACP), and cloud frontier models (`Neon`, `Carbon` via `https://openagents.com/api/v1`); and
6. **Closed-loop performance-driven training:** every Zeratul failure, hesitation, abstention, or escalation directly dictates what our Ironwood TPU7x and Pylon mesh train next.

---

## 2. The Core Paradigm Flip: Crafted Micro-Contexts vs. KV-Cache Monolithism

Psionic Code keeps its KV-cache-optimized raw-model mode for direct frontier chats (`Neon`, `PQ4A`), while **Zeratul** unlocks a fundamentally different operating regime:

| Dimension | Standard Psionic Code (`Neon` / `PQ4A` + Tools) | **Psionic Agent `Zeratul` (System-One-First)** |
| --- | --- | --- |
| **Primary optimization target** | Preserve one byte-stable append-only KV-cache prefix across turns | Maximize signal-to-noise per call via **manually crafted, minimal contexts** (`~1K–4K` tok) |
| **Where working state lives** | Inside the append-only LLM conversation transcript (prone to compaction amnesia `RC-2`/`RC-3`) | Outside the LLM in a **deterministic Working Memory + RLM Environment** (`recall`, compiler intel, typed evidence graph) |
| **Who selects context** | Raw history + periodic lossy compaction | **System One (`Zealot-Evidence`, `Zealot-Span`, `Zealot-Select`, `Zealot-MetaAttn`, `Zealot-Embed-Code`)** in `< 5 ms` |
| **Cost of a bespoke call** | High on cloud APIs if prefix breaks | Near-zero locally (`PQ4A` + `DFlash2` `B=8..16` @ `100–300+ tok/s`, `$0.00`; `Zealot` @ `0.96–2.0 ms`, `4,418+/s` packed) |
| **Large repos / logs (> 32K tok)** | Truncate, dump into prompt, or re-read repeatedly | **RLM programmatic map/reduce** using `Zealot` (`15K–35K lines/sec` parallel scans) instead of slow LLM sub-calls |
| **Exact arithmetic / offsets / schemas** | LLM guesses in prose | **Tassadar `<exec_call>`** (`exec-vm-v1` / `Class-E` Wasm) with Ch. 234 `SHA-256` replay receipts |
| **Quality amplification** | Single-shot generation | **Best-of-N (`4×`/`8×`) local `PQ4A` candidates** reranked in `< 5 ms` by **`Zealot-PRM`** + real compiler/test oracles |
| **System Two subagents** | Optional delegation | First-class escalation (`Antigravity`, `Neon`, connected **Pylon/Swarm** devices) — **delegated System Two subagents MAY keep warm KV caches** for bounded deep tasks |

---

## 3. System Architecture & First-Class Primitives

```mermaid
flowchart TD
    User["User in Psionic Code (/agent zeratul)"] --> L0["Layer 0: Deterministic #authority Harness (Safety, Egress, Permissions, Budgets, Compiler/Test Oracles)"]
    L0 --> WM["External Working Memory & RLM Environment (Files, AST/Compiler Intel, recall(), Evidence Graph, ATIF Trace)"]

    subgraph S1["Tier 1: System One Reflex Engine (95–350 MB · 1–5 ms · $0)"]
        Z96["Zealot-96M (Metal 4/3.1 W8A8 · MatFormer 640/1280 · 8x Packing)"]
        Z350["Zealot-Large-350M (Conformal Abstention Escalation · ~4.5 ms)"]
        ZCT["10x Stackable ZCT1 Cartridges (89-90 deg Null(U) Superposition): Route, Evidence, MetaAttn, Verify, Flag-Sec/Bug/Lint, Select, Span, ExecRoute"]
        ZEG["ZEG1 0-VRAM Engram Tables + Zealot-Embed-Code + Zealot-PRM Critic"]
        Z96 <--> ZCT
        Z96 -. "conformal abstain" .-> Z350
        Z96 <--> ZEG
    end

    subgraph S2["Tier 2: Exact Execution & RLM"]
        RLM["RLM Environment (Programmatic Slicing + Zealot 35K lines/s Map/Reduce)"]
        TASS["Tassadar (exec-vm-v1 <exec_call> + Class-E Wasm Cores + Ch.234 Receipts)"]
    end

    subgraph S3["Tier 3: Mechanical Micro-Dragoons"]
        DDR["Dragoon-Draft (DFlash2 B=8..16 · 2.5-4x Lossless PQ4A Speedup)"]
        DCO["Dragoon-Compact-300M (<40ms Evidence-Preserving Summarizer)"]
        DAP["Dragoon-Apply-300M (1000+ tok/s AST-Verified Diff Merger)"]
    end

    subgraph S4["Tier 4: Base Executor & Heterogeneous System Two Federation"]
        PQ4A["Default Base: Local PQ4A (Qwen4-35B-A3B + v25 LoRA + Tassadar-Interface)"]
        PYLON["Connected Swarm / Pylon Mesh (Home GPU/Mac Pylons · NIP-PYLON)"]
        EXT["External Harnesses (Antigravity ACP, Generic ACP · KV-Warm Subagents)"]
        CLOUD["Cloud Frontier via openagents.com/api/v1 (Neon, Carbon · Redacted + Capped)"]
    end

    WM <--> S1
    S1 --> S2
    S1 -->|"Crafted 1K-4K Micro-Context"| PQ4A
    DDR --> PQ4A
    TASS <--> PQ4A
    PQ4A -->|"Edit Sketch"| DAP
    WM -->|"Long Logs"| DCO
    S1 -->|"Zealot-PRM Best-of-N / Route Escalate"| PYLON
    S1 -->|"Deep Architecture / Hard Synthesis"| EXT
    S1 -->|"Conformal Frontier Escalation"| CLOUD
    L0 -->|"zeratul.trace.v1 Attribution"| TRAIN["Closed-Loop Daily Training (Ironwood TPU7x + Pylon DiLoCo)"]
    TRAIN -->|"StackQuarantineGate + ABBA Promote"| S1
    TRAIN -->|"PQ4A v25+ / DFlash2 Promote"| S4
```

### 3.1 Layer 0 — Deterministic `#authority` Control Plane (Always Dominates)

Inherited directly from Psionic Code's existing `Layer 1` architecture (`apps/psionic-code/src/systemone/router.ts`, `decisionGate.ts`, `delegationRouter.ts`):
- **Monotone dominance:** `Layer 1` (`block > prompt > allow`) can never be downgraded by Zealot, Dragoon, PQ4A, or any subagent.
- **Zero-egress walls:** Secret/PII detection (`Zealot-Redact` 7-tag BIO + deterministic regex) scrubs all text before any cloud or remote Pylon call, and blocks cloud egress entirely when workspace policy requires local-only execution.
- **Worktree isolation & real verification:** Enforces the repo contract (`AGENTS.md`): real compiler/test/lint commands act as ground-truth oracles; premature stop attempts without executed verification are structurally refused.
- **Zero read-only paralysis:** Carries forward the empirically proven step-transition rules from `#13444`/`#13445` and `2026-12-01-small-model-harness-control-and-coding-agent-architecture.md` (no silent read-only loops, strict `A-B-C` cycle detection, mandatory edit/test progression).

### 3.2 Tier 1 — System One Reflex Engine (`Zealot` + `ZCT1` + `ZEG1` + `Zealot-PRM`)

Every turn invokes **Superposed `ZCT1` cartridges** in **one ~1–2 ms local forward pass** (with MatFormer `m_g = 640` at `0.96 ms` solo or `4,418–4,737 /s` packed `8×` on M5 Max, and `~11 ms` / `89.5+/s` offline on iPhone):

| Component | Latency | Role Inside Zeratul |
| --- | ---: | --- |
| **`Zealot-Gate` + `Watchdog` + `Redact`** | `~1.0 ms` | Pre-exec destructive/injection guard, thrash/spin detector, 7-tag BIO secret scrubber |
| **`Zealot-Route` (`ZCT1`)** | fused (`0 ms` extra) | Routes each micro-step (`FAST_LOCAL` / `EXACT_VM` / `PQ4A_CRAFTED` / `PQ4A_BEST_OF_N` / `SWARM_PYLON` / `SYSTEM2_SUBAGENT`) |
| **`Zealot-Evidence` + `Zealot-Span` + `Zealot-Embed-Code`** | `~2–5 ms` | Ranks candidate repo files (`state_sees_no_questions` `<|cand|>`) and extracts exact `[start_line, end_line]` symbol spans for the crafted context |
| **`Zealot-Select` (`ZCT1`)** | `~1.0 ms` | Matryoshka + SPLADE top-K retrieval over tools, skills, MCP schemas, and workspace gotchas (only injects relevant tools per call — zero 20K-token tool-schema tax!) |
| **`Zealot-MetaAttn` (`ZCT1`)** | fused | Line-level pruning of verbose test/build/CI logs (`KEEP_ERROR` / `KEEP_HEADER` / `OMIT`) before entering Working Memory |
| **`Zealot-Flag-{Sec,Bug,Lint}` (`ZCT1`)** | `15K–35K lines/s` | Parallel per-line static/semantic flagging on every generated diff and touched file (SQLi, CMDI, auth gaps, Effect fiber/timer leaks, Coax pitfalls) |
| **`Zealot-Verify` (`ZCT1`)** | fused | Detects masked failures (`|| true`), skipped assertions, and fake `"Done!"` claims |
| **`Zealot-ExecRoute` (`ZCT1`)** | fused | Routes deterministic sub-problems directly to Tassadar `exec-vm-v1` / `Class-E` Wasm cores |
| **`Zealot-Large-350M`** | `~4.5 ms` | Local conformal-abstention escalation whenever `Zealot-96M` outputs uncertain probability (`0.35 < p < 0.75`) |
| **`Zealot-PRM`** | `~2–4 ms` | Scores candidate actions/diffs from **Best-of-4 / Best-of-8** local `PQ4A` rollouts before touching disk or running expensive suites |
| **`ZEG1` Engrams** | `0 VRAM` mmap | Instant N-gram lookup for Coax error codes (`E0105..E0942`), Effect v4 APIs, CLI flags, and OWASP sinks |

### 3.3 Tier 2 — Recursive Language Model (`RLM`) Environment & `Tassadar` Exact VM

Zeratul directly resurrects and upgrades two battle-tested primitives from OpenAgents' research history:

1. **System-One-Accelerated `RLM` Environment (`#13367`, `#13444`, `#13445`):**
   - In our [2026-11-12 OOLONG RLM benchmark](../research/2026-11-12-recursive-language-models.md), RLM cut counting error from `291` (whole-context Argon) down to **`8.7`** — proving that keeping massive inputs *outside* the prompt as a queryable environment beats dumping them into a single context window. Its only weakness was speed/cost (`427 s`, `\$0.76`, `30–76` cloud Flash sub-calls).
   - **Zeratul solves that weakness structurally:** for map/filter/classify/count sweeps over repositories, build logs, or traces, Zeratul's RLM runtime dispatches **packed `8×` `Zealot` sweeps (`15,000–35,000 lines/sec` locally, `\$0.00`)** as the leaf worker instead of calling a cloud LLM! Only reduced, high-signal evidence slices ever reach `PQ4A`.
   - Preserves our proven `#13444`/`#13445` Working Memory primitives: `recall(path, a, b)` (zero re-read waste), compiler-aware queries (`checks(name)`, `deps`, `outline`), hash-verified replacements (`replace_by_hash`), and refusal to finish if a check or `#authority` guard was weakened.
2. **Tassadar Deterministic Exact Execution (`OO-06` `psionic#1241` + `Class-E` Wasm):**
   - `PQ4A` runs with `Tassadar-Interface` + `qwen4-serve`'s in-engine `<exec_call>...</exec_call>` pause/resume hook.
   - Whenever a step needs exact unified-diff hunk offsets, AST/brace balancing, regex/glob matching, JSON/schema/semver checks, dependency DAG sorting, or budget/index arithmetic, `PQ4A` (or `Zealot-ExecRoute` directly) invokes `exec-vm-v1` / `Class-E` Wasm and receives a bit-exact `<exec_result>` stamped with a Ch. 234 `SHA-256` commitment.

### 3.4 Tier 3 — Mechanical Micro-Specialists (`Dragoons`)

- **`Dragoon-Draft` (`DFlash2` `B=8..16`):** Attached to `PQ4A` for `2.5×–4×` lossless local decode acceleration on TypeScript, Coax, Rust, Python, shell, and JSON tool calls.
- **`Dragoon-Compact-300M`:** Always-resident (`< 300 MB` RAM, `< 40 ms`) query-aware summarizer compressing raw multi-file outputs and subagent transcripts into concise evidence briefs verified by `Zealot-Verify` retention.
- **`Dragoon-Apply-300M`:** `1,000+ tok/s` fast-apply diff merger that lets `PQ4A` (and escalated cloud models) emit tiny edit sketches instead of burning output tokens re-emitting entire files.

### 3.5 Tier 4 — Base Executor (`PQ4A`) & Heterogeneous System Two Federation

- **Default Base Model (`PQ4A`):** Local `Qwen4-35B-A3B` (`Q4_K_M` / `Q8_0`) + `PQ4A v25` Surgical LoRA + `Tassadar-Interface` + `Dragoon-Draft`. Because Zeratul hands `PQ4A` a laser-focused `1K–4K` crafted context (plus `Best-of-N` reranking via `Zealot-PRM` when uncertainty is moderate), local `PQ4A` handles the vast majority of coding turns completely offline for `\$0.00`.
- **Heterogeneous System Two Escalation (via `apps/psionic-code/src/chat/subagentHarnesses.ts` + `delegationRouter.ts`):**
  Zeratul seamlessly delegates deep architectural planning, cross-repo refactors, or hard debugging sub-tasks — handing the subagent a `Zealot-Evidence`-curated, `Zealot-Redact`-scrubbed briefing — across four target pools in user-configured priority order:
  1. **Local Machine (`psionic-local`):** `PQ4A`, `Inkling-2-Mini`, or any local OpenAI-compatible/Ollama model the user has installed.
  2. **Connected Swarm / Mesh Pylons (`psionic-pylon`):** User's own paired desktop/workstation/GPU Pylons or authenticated `NIP-PYLON` peer compute nodes (realizing the Episode 242 *Khala* collective routing vision inside OpenAgents Mesh & Cloud — e.g., an iPhone or MacBook Air offloading `PQ4A` `Best-of-8` or `Q8_0` synthesis to a home M5 Max / RTX 6000 / H100 Pylon!).
  3. **External Agent Harnesses (`antigravity-acp`, generic ACP):** Delegates bounded deep System Two sub-tasks to harnesses like Antigravity (which retain their own KV cache internally for multi-step exploration) and validates their returned patch through Zeratul's local `Zealot-Flag` + `Zealot-Verify` + real test oracle!
  4. **Cloud Frontier (`psionic-cloud` via `https://openagents.com/api/v1`):** `google/gemini-4-neon`, `google/gemini-4-carbon`, etc., strictly gated by Layer-1 zero-egress checks, `Zealot-Redact`, and user USD credit ceilings.

---

## 4. The `Zeratul` Turn Lifecycle (Step-by-Step)

```text
Step 0 — Intake & Safety (Layer 0 + Zealot-Gate/Redact, ~1 ms)
  ├─ Layer-1 deterministic policy + Zealot-Gate safety/injection check
  └─ Parse goal into Working Memory GoalSpec (acceptance checks, touched files, budgets)

Step 1 — Reflex Triage & Environment Discovery (Superposed ZCT1 + RLM, ~2–15 ms)
  ├─ Superpose 4x+ pass: Route + ExecRoute + Watchdog
  ├─ If large repo/log: RLM programmatic slice + packed-8x Zealot-Evidence / Embed-Code / Span
  └─ Zealot-Select picks ONLY the 3–6 tools/skills needed for this exact micro-step

Step 2 — Bespoke Context Compilation (No Append-Only Transcript Bloat, < 5 ms)
  ├─ Assemble fresh 1K–4K token prompt:
  │    [GoalSpec] + [Exact Zealot-Span code slices] + [Compiler intel / ZEG1 facts]
  │    + [Compressed Dragoon-Compact / MetaAttn failure lines] + [Minimal selected tools]
  └─ Zero stale tool noise, zero repeated file reads (tracked via Working Memory recall())

Step 3 — Execution (Route-Dispatched)
  ├─ EXACT_VM       → Tassadar exec-vm-v1 / Class-E Wasm core (0 LLM tokens!)
  ├─ FAST_LOCAL     → Single-shot PQ4A (+ DFlash2) → Dragoon-Apply diff merge
  ├─ PQ4A_BEST_OF_N → 4x–8x short PQ4A candidates → Zealot-PRM picks winner → Dragoon-Apply
  └─ SYSTEM2_DELEG  → Dispatch scrubbed briefing to Pylon / Antigravity / Neon subagent

Step 4 — Local Audit & Real Verification (Layer 0 + Zealot Flag/MetaAttn/Verify)
  ├─ Run Zealot-Flag-{Sec,Bug,Lint} across the exact diff (~2 ms, 15K–35K lines/s)
  ├─ Execute real compiler / typecheck / unit / E2E command (Layer 0 oracle)
  ├─ Prune verbose output via Zealot-MetaAttn (+ Dragoon-Compact if > 2K tok)
  ├─ Run Zealot-Verify + Zealot-Gate stop check (refuses fake "Done!" / skipped tests)
  └─ Update Working Memory; emit ZeratulTelemetryFrame (`zeratul.trace.v1`)
```

---

## 5. Closed-Loop Training Feedback: Zeratul Performance Drives Daily Training

**Core Mandate:** We do not train models in a vacuum. **Zeratul's measured real-world and benchmark performance directly selects each day's training jobs on Ironwood TPU7x (`oa-rsi-tpu7x-1t-s-168h-my0wv0ak`) and Pylon `DiLoCo` nodes.**

### 5.1 Structured Telemetry (`zeratul.trace.v1`)

Every Zeratul session (local dev runs, nightly Terminal-Bench 4.1 & TB 2.0 suites, and opt-in secret-scrubbed `/earn` trajectories in `ATIF-v1.8`) emits a compact `ZeratulTelemetryFrame` recording:
- `stackPin` (`ZeratulStackPin`: exact SHA-256 hashes of trunk, all mounted `ZCT1`/`ZEG1` cartridges, `Dragoon` checkpoints, `PQ4A` LoRA, and `DFlash2` drafter)
- Per-step `Zealot` decisions, confidence margins, conformal abstentions, and latencies
- Crafted context token count vs. final edited file overlap (`evidenceRecallAtK`)
- `Best-of-N` candidate scores vs. actual compiler/test pass outcome (`prmInversion`)
- `Tassadar <exec_call>` invocations, traps, and replay digests
- System Two escalations (why escalated, target harness, cost, and whether System Two succeeded where `PQ4A` failed)
- Ground-truth outcome (`passed`, `failed`, `reworkRequired`, `wallMs`, `localTokens`, `cloudUsd`)

### 5.2 Failure-to-Training Attribution Matrix

Every morning (and continuously on Ironwood), an automated failure-histogram aggregator ranks Zeratul's **#1 real bottleneck** and triggers the exact corresponding training job:

| Observed Zeratul Failure / Bottleneck | Automatic Data Harvest | Training Target Triggered | Promotion Gate |
| --- | --- | --- | --- |
| **Edited file missed by `Zealot-Evidence` top-K** | `(query, edited_files=+, ranked_distractors=-)` triplets | `oa.zealot.evidence` `ZCT1` (`96M` & `350M`) | Recall@5 lift + `MM-05` `StackQuarantineGate` |
| **Bug or vulnerability shipped past `Flag-Sec`/`Flag-Bug`** | Real diff lines + test/review label | `oa.zealot.flag-{sec,bug,lint}` `ZCT1` | Precision/Recall lift + `0` regression on benign lines |
| **False stop or masked test failure slipped past `Verify`** | Failing trace + raw log | `oa.zealot.verify` + `Zealot-Gate` hard negatives | `0` F6 escapes on Rung -1 + 50k unseen `ECE <= 0.01` |
| **`Zealot-PRM` picked a failing diff over a passing one** | `(context, passing_diff > failing_diff)` pair | `Zealot-PRM` pairwise critic (`350M` & `96M`) | Higher Best-of-4 pass@1 on held-out TB 4.1 |
| **Over-escalation (cloud spent when `PQ4A` passed) or under-escalation (`PQ4A` spun)** | Counterfactual paired `(PQ4A vs System Two)` outcome | `oa.zealot.route` + conformal thresholds (`ReAnchor`) | Pareto improvement on `(pass_rate, cloud_usd, wall_ms)` |
| **Deterministic offset/AST/schema error or `<exec_call>` trap** | Replay-verified `exec-vm-v1` correction trace | Tassadar `W4` corpus + `Tassadar-Interface` + `ExecRoute` | `100%` Ch. 234 replay match + lower trap rate |
| **`Dragoon-Apply` parse error or `Dragoon-Compact` lost key error line** | `(input, gold_merge / verified_summary)` | `Dragoon-Apply-300M` / `Dragoon-Compact-300M` SFT | `>= 99%` AST-clean apply / `>= 99%` assertion retention |
| **`PQ4A` failed on crafted context where `Neon`/`Antigravity` passed** | Verified `(crafted_context → passing_step)` distillation | **`PQ4A v25+` Bounded-IPO Surgical LoRA** + `DFlash2` | Blind ABBA win on TB 4.1 + `0%` general regression |

### 5.3 Promotion Rule (Zero Regression Guarantee)

No newly trained cartridge, Dragoon, Tassadar adapter, or PQ4A LoRA is ever silently swapped into Zeratul. Every candidate must clear:
1. **`< 20s` `StackQuarantineGate` (`MM-05`):** Rung -1 safety/redaction/invariance + `LOCO` Shapley positive marginal contribution + `Null(U)` mutual orthogonality (`|cos| < 0.02`).
2. **Paired Blind ABBA Eval (`TB 4.1` dev/confirm + TB 2.0 `anchor12`):** Must strictly improve or hold pass rate while reducing wall time or cloud USD, with `0` safety escapes.
3. **Atomic `ZeratulStackPin` Update:** Ships signed via `BEP-52` swarm / GitHub release manifest so Psionic Code users upgrade cleanly with instant rollback.

---

## 6. Integration into Psionic Code (`apps/psionic-code`)

### 6.1 User-Facing Selection UX

- **Agent Selector:** Selecting **`Zeratul`** in Psionic Code (`/agent zeratul`, `--agent zeratul`, or the primary model/agent switcher) launches `ZeratulAgentLoop` instead of the default append-only chat loop.
- **Zero-Config Default Stack:** Automatically binds `~/.openagents/models/zealot-gate-96m-q8-v1` + pinned `ZCT1` cartridges + local `PQ4A` (auto-provisioned via `openagents-swarm` if missing), and discovers available System Two escalation pools (`psionic-pylon`, `antigravity-acp`, `psionic-cloud`).
- **Transparent Telemetry Strip (Darklit v2 compliant, compact):** Shows active tier (`S1 1.1ms` / `Tassadar` / `PQ4A+DF2` / `Pylon` / `S2 Escalated`), crafted context size (`e.g. 2.1K tok`), and `Best-of-N` / `Verify` verdict without cluttering the chat stream.

### 6.2 Concrete Code Layout (`apps/psionic-code/`)

| File / Module | Responsibility |
| --- | --- |
| `apps/psionic-code/src/agents/zeratul/stackPin.ts` | Effect `Schema` for `ZeratulStackPin` (`zeratul.stack.v1`) & artifact SHA-256 verification |
| `apps/psionic-code/src/agents/zeratul/workingMemory.ts` | External persistent Working Memory (`GoalSpec`, `recall(path, a, b)`, file hash ledger, compiler intel cache, edit/test epoch tracking) |
| `apps/psionic-code/src/agents/zeratul/rlmRuntime.ts` | Bounded programmatic RLM environment dispatching packed `8×` `Zealot` map/reduce sweeps (`15K–35K lines/s`) |
| `apps/psionic-code/src/agents/zeratul/contextCompiler.ts` | Ephemeral bespoke `1K–4K` context builder driven by `Zealot-Evidence`, `Zealot-Span`, `Zealot-Select`, `Zealot-MetaAttn`, `ZEG1`, and `Dragoon-Compact` |
| `apps/psionic-code/src/agents/zeratul/zeratulLoop.ts` | Main Effect v4 `Zeratul` turn state machine (`Intake → S1 Triage → Craft → Tassadar/PQ4A/Best-of-N/S2 → Flag+Verify → Telemetry`) |
| `apps/psionic-code/src/agents/zeratul/telemetry.ts` | `ZeratulTelemetryFrame` (`zeratul.trace.v1`) writer + failure-attribution exporter for daily Ironwood/Pylon training loops |
| `apps/psionic-code/src/chat/subagentHarnesses.ts` | Add `psionic-pylon` (connected Swarm/Pylon mesh harness) alongside `psionic-local`, `psionic-cloud`, and `antigravity-acp` |

### 6.3 Phased Implementation Milestones (`ZRT-01` → `ZRT-06`)

| Milestone | Scope | Acceptance Gate (Real E2E) |
| --- | --- | --- |
| **`ZRT-01`** | `ZeratulStackPin`, Working Memory store (`recall`, hash-replace, compiler intel), and `/agent zeratul` selector in `apps/psionic-code` | Tear PBT/DST (`*.tear.ts`, 0 leaked timers) + live `/agent zeratul` session executing real file edits & tests |
| **`ZRT-02`** | `contextCompiler.ts` (ephemeral `1K–4K` crafted contexts using `Zealot-Evidence` v3, `Span`, `Select`, `MetaAttn`, `Flag-Sec`) + `PQ4A` default loop | Beat standard `PQ4A` append-only loop on TB 4.1 local subset with `>= 40%` lower average prompt tokens & zero compaction cascades |
| **`ZRT-03`** | `rlmRuntime.ts` (packed `8×` `Zealot` leaf sweeps) + `Tassadar` `<exec_call>` integration | Sub-second RLM whole-repo audit + `100%` exact Ch. 234 replay receipts on diff-offset/schema tasks |
| **`ZRT-04`** | `Dragoon-Draft` (`DFlash2`), `Dragoon-Compact`, `Dragoon-Apply`, and `Zealot-PRM` Best-of-4/8 local reranking | `>= 2.5×` local `PQ4A` tok/s speedup + measurable TB 4.1 pass-rate jump from Best-of-4 + `Zealot-PRM` |
| **`ZRT-05`** | Heterogeneous System Two federation (`psionic-pylon` connected Swarm/Pylon devices + `antigravity-acp` + `psionic-cloud` `Neon`) | Live cross-device offload from laptop/mobile to paired Pylon + clean Antigravity/Neon escalation with verified `Zealot-Redact` scrubbing |
| **`ZRT-06`** | Automated `zeratul.trace.v1` failure histogram → nightly Ironwood/Pylon training trigger → `StackQuarantineGate` + blind ABBA auto-promotion | First full automated week-over-week TB 4.1 improvement loop with published receipts |
