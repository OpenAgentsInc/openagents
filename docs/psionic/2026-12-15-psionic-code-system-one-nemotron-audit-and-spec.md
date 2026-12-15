# Psionic Code — System One Architecture Audit & Specification (`NVIDIA-Nemotron-3.5-Decision-8B`)

> **Date:** 2026-12-15
> **Sources audited:** [Episode 286 (`docs/transcripts/286.md`)](../transcripts/286.md), [Episode 287 (`docs/transcripts/287.md`)](../transcripts/287.md), `OpenAgentsInc/psionic` (`8fd88083`), `OpenAgentsInc/openagents` (`apps/psionic-code/` + `packages/agent/` at `f883270d16` / `e8a6f9bb0c`), and [`nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16`](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16) / [`NVFP4`](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Decision-8B-NVFP4).
> **Status:** Architectural Audit & Implementation Specification (Phase 0 already shipped; Phases 1–5 specified below).

---

## 1. Executive Summary

Episodes 286 and 287 established a decisive empirical finding for coding agents: **frontier coding agents waste most of their time and money acting as their own exploration, routing, and context-management loop inside a single append-only KV-cached conversation.** When those frequent, bounded judgments are moved out of the autoregressive generator into a **System One decision model** (`openagents.systemone.v1`: `choice` / `noul` / `score`) orchestrated by deterministic code:

- **Same pass rate, dramatically lower cost and latency:** On 8 Terminal-Bench tasks (3 trials each), putting deterministic read-only host probes + System One evidence selection + a **lean 6-tool surface** in front of an executor kept 24/24 passes at **61% lower cost and 37% less wall time** than Claude Code on Opus 5.5 alone, and cut GPT-6 Luna's cost by **42% vs. unprobed Luna** (**30× cheaper** than Opus direct on passing tasks).
- **Per-task configuration routing is the single largest remaining lever:** An oracle chooser picking the cheapest reliable executor/effort arm per task passed **24/24 trials for \$0.07 vs. \$1.09 for Opus alone (15× headroom)**.
- **Information beats instruction; completion claims require observed checks:** Prompt-wording tweaks failed to transfer across models (and slowed Opus by 50% on one task), whereas surfacing missing evidence (`git reflog`, exact log slices) flipped failing runs to 100% pass, and asking narrow requirement-coverage questions over real check outputs eliminated blind self-reported completion (`F6_premature_finish`).

We have **already shipped Phase 0** of native `NVIDIA-Nemotron-3.5-Decision-8B` support across both `OpenAgentsInc/psionic` (`8fd88083`: `#authority nemotron-decision.coax` with 647/647 mutants killed, native Apple Silicon Metal / CPU / CUDA `psionic-decision-serve` verified to `1.61e-7` GPU-vs-CPU parity) and `OpenAgentsInc/openagents` (`f883270d16`: Effect v4 `SystemOneDecisionClient`, `decisionGate.ts`, `/decision` command, mutating tool safety gate, and consecutive-error escalation).

**The forensic audit gap is stark:** Phase 0 only wired **reactive** mid-turn safety and post-failure escalation hooks. It has **not yet** implemented the **four structural mechanisms that drove the actual 61% / 37% / 15× wins in Episodes 286–287**:
1. **Zero-LLM pre-turn host probe battery + Nemotron packed evidence briefing** ("eyes before hands").
2. **Lean 6-tool default surface + dynamic MCP/skill/gotchas routing** (cutting fixed per-turn schema bloat without busting PQ4A's prefix cache).
3. **Per-task & security-aware executor/effort router** across local `PQ4A`, local `Inkling-2-Mini`, Cloud `Neon`/`Carbon`, and Cloud TPU specialists (`Ergo-1.1T` / `DeepSeek-V4.1-Flash`).
4. **Observation-backed requirement verification + single bounded repair pass + concurrent event-loop monitor + offline trace-replay optimizer** (`ATIF-v1.8` → `NIP-OPT` + `ch140`/`ch241` Brier-gated LoRA post-training).

This document audits our current codebase against Episodes 286–287 and specifies the complete **System One Psionic Code** architecture powered by native `NVIDIA-Nemotron-3.5-Decision-8B`.

---

## 2. Distilled Principles & Empirical Lessons from Episodes 286 & 287

### 2.1 Breaking the "Tyranny of the KV Cache" (Episode 286)

Episode 286 identifies six pathologies caused by treating a coding agent as one static, append-only chat thread:

| Pathology in Conventional Agents | Why It Happens Under Append-Only KV Caching | System One Fix in Psionic Code |
| --- | --- | --- |
| **1. Routing breaks** | Switching from a large model to a small model and back forces full KV re-prefill, costing more than staying on the large model. | Route **before** Turn 1 using zero-LLM probes + Nemotron task profiling; escalate **in-place** on local `PQ4A` (keeping `anchor_effort` fixed for 100% GDN+QSA prefix hit) and hand off across models **only at explicit compaction/briefing boundaries**. |
| **2. Tool-calling bloat (8–20 tool ceiling)** | All tool/MCP JSON schemas must sit upfront in the system message; high cardinality degrades argument quality and burns 16K–20K tokens/turn. | Keep the executor's static tool surface **lean (6 core tools: `bash`, `read`, `edit`, `write`, `glob`, `grep`)** and let Nemotron dynamically surface specific MCP tools, `SKILL.md` bodies, or registry packages on demand. |
| **3. Lossy blind compaction** | Summarizing an entire conversation without knowing the next query destroys key line numbers and invariants. | **Query-aware meta-attention compaction:** score each context chunk with Nemotron (`noul` or 4-level `score`: omit / terse / medium / verbatim) relative to the active objective, while keeping programmatic `AGENTS.md` / subdirectory `gotchas.md` rules compaction-immune. |
| **4. Clumsy subagents** | Parent agents guess what context to pass down and what to merge back, causing overlap and redundant exploration. | Deterministic code + Nemotron builds an explicit **scoped evidence packet** for each child subagent and runs read-only subagents concurrently over shared state. |
| **5. Corrupted long sessions** | Stateful threads accumulate stale tool outputs and dead-end hypotheses until users manually restart. | Re-synthesize clean state from explicit workspace variables (`git diff`, active files, failing test output, requirements) rather than dragging dead turns forever. |
| **6. Batteries-excluded UX** | Preloading dozens of skills/MCPs poisons the prompt, forcing power-user manual gluing. | "Single box" UX: discover all workspace/global skills, MCP servers, and subdirectory gotchas invisibly; Nemotron pulls in only what matches the current state. |

### 2.2 Hard-Won Engineering Rules from Building Coder One (Episode 287)

Episode 287 ran live Terminal-Bench trials through Harbor comparing Claude Code (Opus 5.5), Codex (GPT-6 Astra / Sol / Luna), and four iterations of Coder One (`v0` Gemini loop → `Probe v1` → `v2` → `v3` → `v4` design). Seven non-negotiable engineering rules emerged:

1. **Code owns control; System One judges; executors generate.** A Nemotron probability informs a decision made by deterministic TypeScript/Coax code. It **never** executes commands, grants security authority, or declares a task complete by itself.
2. **Replace the explorer, not just a step.** Feeding Jev hints into a step-by-step Gemini Flash loop (`Coder One v0`) was slow (69s generation vs. 3.7s Jev) and barely beat baseline. Removing the LLM explorer entirely and replacing it with **parallel read-only host probes (0.4–2.5s) + packed System One file/probe judging (0.2–2.4s) + deterministic briefing assembly (2.5K–12K chars)** drove the breakthrough.
3. **Information beats instruction.** GPT-6 Luna failed 0/3 on `log-summary` not because the prompt lacked `"be careful"`, but because the briefing omitted the concrete log lines the decision model had picked. On `git recovery`, Luna went from merging the wrong commit to 3/3 pass solely because the host probe surfaced `git reflog`.
4. **Structural levers beat prompt wording.** Cutting Claude Code's tool surface to 6 tools, skipping exploration, tuning reasoning effort, and setting cache lifetime transferred across models. By contrast, `Probe v3`'s added text check instructions helped Luna on one task while making Opus **50% slower** on the exact same task.
5. **A completion claim needs an observation.** Asking `"Is it done?"` over the executor's final prose is unreliable (`F6_premature_finish`). Code must run concrete artifact/test checks and ask Nemotron **narrow requirement-coverage questions** (`does observed output O prove requirement R?`), followed by at most **one bounded repair pass** when evidence is missing.
6. **Move from "two-ends straight pass" to a concurrent event loop.** Calling System One only at start and end misses mid-turn stalls, thrashing, and missing-evidence requests. Subscribing a concurrent System One monitor to the live executor event stream enables in-place steering, on-demand evidence fetching, and mid-task escalation.
7. **Optimize the policy, not one fixed configuration — and measure every component.** Price every action in one common objective:
   $$\text{effective\_cost} = \text{cost\_usd} + \lambda \cdot \text{wall\_time\_s} + P(\text{fail}) \cdot \text{cost\_of\_recovery}$$
   Record exact `(component_id, impl_digest, input_hash, output, latency_ms, cost)` on every trace step so candidates are screened **cheapest-first** (offline replay over retained traces with Nemotron only → 1-trial screen → 3-trial measurement → held-out confirmation).

---

## 3. Why `NVIDIA-Nemotron-3.5-Decision-8B` Unlocks This Locally & Privately

In Episode 287, hosted Jev calls took `200–800 ms` over WAN and incurred per-token API fees (plus data egress on proprietary repos). Running **`NVIDIA-Nemotron-3.5-Decision-8B`** natively through Psionic changes four fundamental constraints:

| Property | Hosted Decision API (Ep 287) | Native Psionic `Nemotron-3.5-Decision-8B` (`psionic-decision-serve`) |
| --- | --- | --- |
| **Architecture & Inference** | Remote proprietary / hosted | OpenMDW-1.1 **Ministral 3 8.49B dense bidirectional Transformer**, single forward pass (`is_causal: false`, `use_cache: false`), sparse `<= 256`-row `lm_head` readout. |
| **Packed Multi-Question Throughput** | Separate calls or server-defined batching | Native **`state_sees_no_questions`** layout: encodes `state` **once** and evaluates up to **512 questions / 1,024 candidate options** in a single forward pass with restarted `position_ids` and **zero cross-question leakage** (proven to `< 1e-6` in `#authority nemotron-decision.coax` and Metal tests). |
| **Context Window** | Smaller default caps | **131,072 tokens (128K)** per read (`YaRN` `theta=5e6`, `factor=16`, Llama 4 query scaling) — large enough to score an entire git diff, 12 probe outputs, or 20 file excerpts in one pass. |
| **Cost & Privacy** | Per-request WAN API spend + data egress | **\$0.00 marginal cost** locally on Apple Silicon Metal / local CUDA; **zero code/secret egress** (enables Episode 286's security-aware routing). Hosted Cloud Pylons run **NVFP4 (7.09 GB)** on Blackwell. |
| **Agentic Calibration** | Fixed black-box weights | Strong out-of-the-box scores (**BFCL 98.05%**, **When2Call 95% / 0.04 Brier**, **API-Bank 92.32%**, **CRUXEval 88.25%**, **RouterBench 79.73**, **RAGTruth 80.31**, **EvalSafe 83**) AND **post-trainable in BF16** via LoRA on our exported `ATIF-v1.8` trajectories under `ch140`/`ch241` Brier + cross-entropy gates. |

---

## 4. Forensic Audit: What Exists Today vs. Episode 286–287 Target

### 4.1 Already Shipped (Verified on `origin/main`)

| Layer | Canonical Files | Verified Status |
| --- | --- | --- |
| **Psionic `#authority` Decision Core** | `psionic/lib/nemotron-decision.coax`, `psionic/lib/nemotron-decision-cpu.coax` (`OpenAgentsInc/psionic` `8fd88083`) | **Shipped & verified:** Pinned BF16 (4 shards, 16.98 GB) & NVFP4 (1 shard, 7.09 GB), 256 Tekken label IDs (`1065..60305`), all 3 attention layouts, YaRN `theta=5e6` split-half RoPE + Llama 4 query scaling, `choice`/`noul`/`score` up to 256 levels. **647/647 mutants killed (0 survived)**; `< 1e-6` vs Python float64 oracle. |
| **Native Metal/CPU/CUDA Server** | `psionic/platform/decision-{serve.c,metal.metal,metal-host.m,cuda-kernels.h,build.sh}`, `psionic/tests/check_nemotron_decision.py` | **Shipped & staged** at `~/.openagents/bin/psionic-decision-serve`: zero-Python `POST /v1/systemone` & `/v1/decisions`, `/health`, `/props`, `/v1/models`, sharded safetensors `mmap`, Tekken BPE control-token sanitization. **Metal vs CPU parity: `1.61e-7` max diff.** |
| **Escalation & Calibration Policies (Psionic)** | `psionic/lib/agent-escalate.coax`, `psionic/lib/decision-calibration.coax`, `psionic/lib/pylon/decision.coax` | **Shipped:** Cache-preserving Stage 1→2→3 escalation policy (`anchor_effort` preservation for PQ4A GDN+QSA cache), Brier + log-loss calibration gates, NIP-DEC Pylon decision protocol. |
| **Effect v4 SystemOne Client & Specs** | `packages/agent/src/providers/systemOneDecision.ts`, `packages/agent/src/sidecars/catalog.ts` (`f883270d16`) | **Shipped:** Full Effect v4 Schemas, priority endpoint discovery (`explicit` → `OA_PSIONIC_DECISION_URL` → `:8094` local → Cloud gateway), pinned BF16/NVFP4 catalog specs. |
| **Psionic Code Phase 0 Control Hooks** | `apps/psionic-code/src/chat/{decisionGate,session,localPsionic,atif}.ts`, `contracts/command.ts`, `tui/{autocomplete,chatApp}.ts`, `tests/decision-gate.test.ts` | **Shipped & verified (83/83 tests + live Metal E2E):** Mutating tool safety/injection gate, consecutive-error in-place escalation, `/decision` slash command, `DecisionAuditStore` → `ATIF-v1.8` `extra.decision_receipts`, plus helper functions `selectRelevantSkillsDecision`, `evaluateGoalCompletionDecision`, and `classifyRsiFailureDecision` (written & unit-tested, **not yet wired into live loops**). |

### 4.2 Exact Gap Matrix (What Is Missing to Realize Episodes 286–287)

| Episode 286/287 Capability | Current State in `apps/psionic-code` | Gap & Severity |
| --- | --- | --- |
| **Pre-turn zero-LLM host probe battery + Nemotron evidence briefing** | Absent. Turn 1 sends the raw user prompt + full system prompt; the coding model spends 3–8 expensive tool rounds running `list`/`glob`/`grep`/`read`/`git status`. | **P0 — Biggest latency & cost lever** (drove the 61% cost / 37% time win in Ep 287). |
| **Lean 6-tool default surface + dynamic MCP/skill schema injection** | `session.ts` exposes all built-ins + all connected MCP tools every turn; `selectRelevantSkillsDecision` exists in `decisionGate.ts` but is not invoked during prompt assembly. | **P0 — Eliminates 8K–12K tokens/turn of fixed schema bloat** while preserving prefix cache via dynamic boundary partitioning. |
| **Per-task & security-aware executor/effort router** | Static user-selected `--model` / `/model` and static `resolveAutoEffort` heuristic in `session.ts`; no sensitivity classification or per-task portfolio choice. | **P0 — 15× cost headroom** (Ep 287 oracle) + keeps secret-touching tasks strictly on local `PQ4A`. |
| **Conditional `AGENTS.md` / subdirectory `gotchas.md` (compaction-immune)** | `instructions.ts` loads only ancestor `AGENTS.md`/`CLAUDE.md` linearly up to 8K chars; no subdirectory gotchas discovery or Nemotron relevance filtering; skills get compacted away. | **P1 — Prevents premise drift (`F1`) & epoch memory loss (`F5`)**. |
| **Query-aware meta-attention compaction & subagent context slicing** | `compaction.ts` uses an LLM summarization call or naive extractive tail (`slice(-6)`/`slice(-8)`); `subagent.ts` passes only the raw `prompt` string with zero Nemotron evidence packing. | **P1 — Replaces lossy compaction & makes parallel subagents cheap and accurate.** |
| **Observation-backed requirement verification + bounded repair (Probe v4)** | `evaluateGoalCompletionDecision` exists in `decisionGate.ts` but is not wired into `evaluatePostTurnContinuation` in `session.ts`, and currently asks a broad `goal_verified` question over prose instead of checking extracted requirements against deterministic command/artifact outputs. | **P1 — Closes `F6_premature_finish` and Luna-class partial completions.** |
| **Concurrent event-loop monitor** | `decisionGate.ts` only runs synchronously before mutating tools and after 2 consecutive tool errors — not concurrently over `Stream<ChatTurnEvent>`. | **P2 — Enables mid-turn stall steering & on-demand evidence injection.** |
| **Shared-evidence background workers** | Absent. No read-only background cross-model review, auto-eval extraction, or automatic `/rsi` failure classification (`classifyRsiFailureDecision` is unwired). | **P2 — Multiplies leverage of every pre-turn evidence pass.** |
| **Digested `PolicyManifest` + component trace spans + offline trace-replay optimizer** | `ATIF-v1.8` records flat `decision_receipts`, not per-component `(component_id, impl_digest, input_hash, cost, latency_ms)` spans; no offline Nemotron-only trace replay or `NIP-OPT` export. | **P1 (Prerequisite for disciplined hillclimbing & LoRA training).** |
| **Local Q4_K / Q8_0 GGUF + CUDA NVFP4 in `psionic-decision-serve`** | `psionic-decision-serve` currently maps BF16/F32 safetensors (17 GB for 8B BF16). Needs Q4_K/Q8_0 Metal path (~5–9 GB) for 24–36 GB Mac co-residency alongside `PQ4A`, plus native FP8/NVFP4 CUDA linear dispatch for 7.09 GB Blackwell Pylons. | **P1 — Unlocks 32 GB Mac local co-residency and cheap Cloud Pylons.** |

---

## 5. System One Architecture Specification for Psionic Code

### 5.1 Event-Loop Architecture (5 Stages, 4 Component Kinds)

Following Episode 287's flow-based component discipline, Psionic Code's turn lifecycle decomposes into **four strictly typed component kinds**:

- **Operation (`op`):** Deterministic TypeScript / Coax code — milliseconds, zero inference (git/tree probes, ripgrep candidate discovery, requirement parsing, artifact/test execution, briefing packing, prefix-cache boundary preservation).
- **Judgment (`judge`):** One packed `POST /v1/systemone` call to `NVIDIA-Nemotron-3.5-Decision-8B` (`state_sees_no_questions` by default; `state_sees_own_question` for high-stakes single questions) returning calibrated `choice` / `noul` / `score` probabilities.
- **Session (`exec`):** Autoregressive coding executor (`local/pq4a`, `local/psionic-inkling-2-mini`, Cloud `openagents/neon` / `openagents/carbon`, Cloud TPU `Ergo-1.1T` / `DeepSeek-V4.1-Flash`, or BYOK).
- **Controller (`ctrl`):** Deterministic Effect v4 policy state machine driven by a digested `PolicyManifest` that maps `(state, judgments, budget)` → next component.

```mermaid
flowchart LR
    U["User Prompt / Issue"] --> P1["1. Understand (Op + Judge): Parse Requirements, Sensitivity & Task Profile"]
    P1 --> P2["2. Gather Evidence (Op + Packed Judge): 12 Parallel Probes + <=100 File Survey -> Deterministic Briefing"]
    P2 --> R["3. Route & Assemble (Ctrl + Judge): Pick Executor, Effort, Lean 6 Tools + Dynamic Skills/MCP/Gotchas"]
    R --> E["4. Execute (Session): Stream ChatTurnEvent (Prefix-Cache Preserved)"]
    E --> M["Concurrent System One Monitor (Judge): Safety, Injection, Stall/Thrash, In-Place Effort Escalation"]
    M -->|"Steer / Block / Escalate / Fetch Evidence"| E
    E --> V["5. Observation-Backed Verify (Op + Judge): Run Artifact/Test Checks -> Narrow Requirement Coverage"]
    V -->|"Missing Evidence (<=1 Bounded Repair)"| E
    V -->|"Verified"| BG["Shared-Evidence Background Workers: Review, Auto-Eval, ATIF-v1.8 + Component Spans -> /rsi & NIP-OPT"]
```

### 5.2 The 17 Separately Tunable Components (Mapped to Psionic Code)

Every component has a fixed Effect v4 `Schema` input/output contract, a stable `componentId`, and a SHA-256 `implDigest` over its parameters/questions/thresholds so `ATIF-v1.8` traces credit every component independently:

| Stage | # | `componentId` | Kind | Inputs → Outputs | Implementation Home |
| --- | --- | --- | --- | --- | --- |
| **Understand** | 1 | `understand.requirements` | `op` | `(prompt, issueBody)` → `Requirement[]` (checkboxes, explicit paths, acceptance verbs) | `apps/psionic-code/src/systemone/requirements.ts` |
| | 2 | `understand.task_profile` | `judge` | `(prompt, repoSummary, requirements)` → `{complexity: score(0..4), domain: choice, sensitivity: choice(public\|internal\|secret), needs_write: noul}` | `apps/psionic-code/src/systemone/profile.ts` |
| | 3 | `understand.gotchas` | `op+judge` | `(cwd, touchedDirs, discoveredGotchas)` → compaction-immune `RuleSnippet[]` | `apps/psionic-code/src/chat/instructions.ts` |
| **Gather Evidence** | 4 | `evidence.probe_battery` | `op` | `(cwd, promptPaths)` → `ProbeOutput[<=12]` in parallel (`0.4–2.5s`, read-only, hard timeout) | `apps/psionic-code/src/systemone/probeBattery.ts` |
| | 5 | `evidence.probe_judge` | `judge` | `(prompt, ProbeOutput[])` → `noul` per probe (`keep >= 0.50`, max 6 probes / 14K chars) | `apps/psionic-code/src/systemone/probeJudge.ts` |
| | 6 | `evidence.file_survey` | `op+judge` | `(rgHits + gitLsFiles + touchedFiles <= 100)` → packed batches of 20 with 2 `noul`s each (`relevant`, `likely_to_edit`) | `apps/psionic-code/src/systemone/fileSurvey.ts` |
| | 7 | `evidence.brief_pack` | `op` | `(requirements, keptProbes, topFiles, gotchas)` → deterministic `EvidenceBriefing` (`2.5K–12K` chars, verbatim slices of selected evidence — **never omits selected lines**) | `apps/psionic-code/src/systemone/briefPack.ts` |
| **Execute** | 8 | `exec.tool_surface` | `judge+op` | `(prompt, briefing, allSkills, allMcpTools)` → **Lean 6 core tools** + only Nemotron-selected skills/MCP schemas (injected after `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY`) | `apps/psionic-code/src/chat/decisionGate.ts` + `session.ts` |
| | 9 | `exec.profile_select` | `ctrl` | `(taskProfile, sensitivity, hardware, budget)` → `{executor, effort, maxTurns, cachePolicy}` | `apps/psionic-code/src/systemone/router.ts` |
| | 10 | `exec.system_prompt` | `op` | `(mode: interactive\|headless, leanTools, gotchas)` → minimal cache-stable system prompt (strips interactive-only confirmation fluff in headless `/goal` & CI runs) | `apps/psionic-code/src/chat/provider.ts` |
| | 11 | `exec.session_driver` | `exec` | `(systemPrompt, briefing, history)` → `Stream<ChatTurnEvent>` (preserves `anchor_effort` on local `PQ4A`) | `apps/psionic-code/src/chat/session.ts` |
| **Control** | 12 | `ctrl.safety_gate` | `judge+ctrl` | `(toolCall, toolOutput, permMode)` → `allow \| prompt_user \| block` + indirect injection check | `apps/psionic-code/src/chat/decisionGate.ts` *(Shipped)* |
| | 13 | `ctrl.concurrent_monitor` | `judge` | Live `Stream<ChatTurnEvent>` window → `{on_track: noul, thrashing: noul, missing_evidence: noul, action: choice}` | `apps/psionic-code/src/systemone/monitor.ts` |
| | 14 | `ctrl.handoff_and_compact` | `judge+op` | `(history, activeGoal, monitorVerdict)` → in-place effort bump, query-aware chunk scoring (`score 0..3`), or clean diagnostic brief handoff to specialist | `apps/psionic-code/src/chat/compaction.ts` + `agent-escalate.coax` |
| **Verify** | 15 | `verify.artifact_checks` | `op` | `(requirements, gitDiff, detectedToolchain)` → concrete observed check outputs (file existence, test exit codes, `tsc`/`coax test`, diff hunks) | `apps/psionic-code/src/systemone/verifyChecks.ts` |
| | 16 | `verify.requirement_judge` | `judge` | `(Requirement[], CheckOutput[])` → narrow `noul` per requirement: *"Does observed output O demonstrate requirement R?"* | `apps/psionic-code/src/systemone/verifyJudge.ts` |
| | 17 | `verify.bounded_repair` | `ctrl` | `(uncoveredRequirements, missingEvidence)` → at most 1 targeted repair turn with concrete failure evidence, then close or pause | `apps/psionic-code/src/chat/goalMode.ts` + `session.ts` |

### 5.3 Exact Packed `/v1/systemone` Question Specifications

All multi-question judgments default to **`state_sees_no_questions`** (throughput packed mode) so Nemotron encodes `state` once and evaluates all questions in one forward pass with zero cross-question contamination:

#### A. Pre-Turn Host Probe Battery (`evidence.probe_battery` + `evidence.probe_judge`)
Deterministic host runs up to 12 read-only commands in parallel (each capped at `1500 ms` and `4000` chars, strictly confined to workspace root):
1. `top_listing`: root directory entries
2. `file_tree`: depth-3 tracked file tree (`git ls-files` / bounded walk)
3. `readme_head`: first 120 lines of `README.md`
4. `instructions_head`: `AGENTS.md` / `CLAUDE.md` index
5. `toolchain`: detected `package.json`, `Cargo.toml`, `coax.toml`, `pyproject.toml`, runtime versions
6. `test_files`: discovered test filenames
7. `git_status`: `git status --short -b`
8. `git_log`: `git log -n 10 --oneline`
9. `git_reflog`: `git reflog -n 10 --oneline` *(specifically fixes git-recovery failures observed in Ep 287)*
10. `git_diff_stat`: `git diff --stat`
11. `named_paths`: head/listing of every path explicitly mentioned in the user prompt
12. `rg_seed`: top `rg` hits for extracted identifiers/error codes from the prompt

Nemotron scores all 12 in **one packed read** (`state = { user_prompt, requirements }`, 12 `noul` questions: *"Does probe output `<id>` contain concrete information needed to complete this task?"*). Outputs with `noul >= 0.50` are kept (top 6, hard cap 14,000 chars).

#### B. Parallel File Survey (`evidence.file_survey`)
Deterministic code gathers up to 100 candidate paths (`rg` identifier hits + `git ls-files` path-token matches + recently touched files) with a short excerpt (first 25 lines or matching hunk). Batched into **5 packed reads of 20 files** (40 `noul` questions per read — well under Nemotron's 512-question / 1024-candidate per-read cap):
- `rel_<idx>` (`noul`): *"Would reading `<path>` help solve the task?"*
- `edit_<idx>` (`noul`): *"Will `<path>` likely need to be modified?"*

Top-ranked files (`rel >= 0.55` or `edit >= 0.50`) are packed **verbatim** (exact relevant hunks/lines, never dropped) into the 2.5K–12K char `EvidenceBriefing`.

#### C. Security-Aware & Cost-Aware Per-Task Router (`understand.task_profile` + `exec.profile_select`)
One packed read before Turn 1:
- `complexity` (`score`: `["trivial_lookup", "small_local_edit", "multi_file_feature", "hard_debug_or_formal", "frontier_architecture"]`)
- `domain` (`choice`: `general | typescript_effect | coax_formal | c11_gpu_kernel | git_ops | shell_devops`)
- `sensitivity` (`choice`: `public_code | internal_repo | secrets_or_pii`)
- `executor_tier` (`choice`: `local_fast | local_pq4a_low | local_pq4a_medium | local_pq4a_high | cloud_specialist`)

Deterministic controller enforces **hard security walls first** (from Ep 286):
- If `sensitivity === "secrets_or_pii"` or touched paths match secret/key/wallet patterns → **forbid external cloud egress**, clamp to local `PQ4A` / `Inkling-2-Mini`.
- Otherwise, select the minimum `effective_cost = cost + λ·time + P(fail)·recovery_cost` arm from the active `PolicyManifest` (preserving user `--model` pin when explicitly locked, and enabling automatic portfolio routing under `/mode auto`!).

#### D. Query-Aware Meta-Attention Compaction (`ctrl.handoff_and_compact`)
Instead of blind summarization when context exceeds the compaction threshold (or when spawning a subagent):
- Partition conversation history into numbered chunks (`user_turn`, `tool_io`, `diff`, `error`, `decision`).
- One packed Nemotron read scores every chunk with a 4-level `score`:
  - `0`: `omit` (superseded read / stale grep)
  - `1`: `one_line_note`
  - `2`: `short_summary`
  - `3`: `keep_verbatim` (active error, edited file slice, unmet requirement)
- Deterministic code rebuilds the compacted history directly from chunk scores while pinning compaction-immune `AGENTS.md` / subdirectory `gotchas.md` rules at the top.

#### E. Observation-Backed Requirement Verification (`verify.artifact_checks` + `verify.requirement_judge`)
When `/goal`, `/persistent`, `/rsi`, or headless CLI completes a turn:
1. Deterministic code executes concrete checks (modified files exist & parse, `git diff --stat`, detected test/typecheck command if not already observed in the last round).
2. One packed Nemotron read evaluates each extracted requirement `R_i` (`noul`: *"Do the observed command outputs and file diffs below directly demonstrate that requirement `R_i` holds?"*) plus `repair_needed` (`choice`: `verified_complete | bounded_repair | blocked_needs_user`).
3. If any requirement scores `< 0.70`, deterministic code constructs a terse repair prompt naming **only the uncovered requirement and the exact observed check output** and permits **at most one bounded repair turn** before stopping/pausing.

#### F. Shared-Evidence Background Workers (Episode 286)
Because `EvidenceBriefing` + `git diff` is already computed and cached as a typed immutable object in memory, optional read-only background fibers (`Effect.forkDaemon` in a bounded scope) can reuse that **exact same evidence packet** at near-zero marginal cost:
- **Cross-model diff review:** Nemotron scores `{risk_bug, missing_test, invariant_violation, style_drift}` on the finished diff; only high-probability flags (`>= 0.75`) escalate to a secondary reviewer or TUI notice.
- **Automatic eval & gotcha harvesting:** Nemotron scores whether a completed turn revealed a reusable repo gotcha or regression test case (`noul >= 0.80`), proposing an entry for subdirectory `gotchas.md` or an `ATIF-v1.8` eval seed.
- **Automatic `/rsi` failure autopsy:** Wire `classifyRsiFailureDecision` (`F1..F8`) automatically on failed shifts/goals.

### 5.4 Effect v4 Core Contracts

```ts
export const PolicyComponentPin = Schema.Struct({
  componentId: Schema.NonEmptyString,
  kind: Schema.Literals(["op", "judge", "exec", "ctrl"]),
  implDigest: Schema.NonEmptyString, // sha256 of params + question templates + thresholds
  enabled: Schema.Boolean,
  params: Schema.Record(Schema.String, Schema.Json)
})

export const PolicyManifest = Schema.Struct({
  schemaVersion: Schema.Literal("openagents.policy-manifest.v1"),
  manifestDigest: Schema.NonEmptyString,
  objectiveLambdaSecToUsd: Schema.Number, // lambda in effective_cost = cost + lambda*time + P(fail)*recovery
  recoveryCostUsd: Schema.Number,
  defaultDecisionLayout: DecisionAttentionLayout,
  leanToolSurface: Schema.Array(Schema.NonEmptyString), // default: ["bash","read","edit","write","glob","grep"]
  components: Schema.Array(PolicyComponentPin)
})

export const ComponentTraceSpan = Schema.Struct({
  spanId: Schema.NonEmptyString,
  componentId: Schema.NonEmptyString,
  kind: Schema.Literals(["op", "judge", "exec", "ctrl"]),
  implDigest: Schema.NonEmptyString,
  inputHash: Schema.NonEmptyString,
  verdict: Schema.String,
  probabilities: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  costUsd: Schema.Number,
  latencyMs: Schema.Number,
  fallback: Schema.Boolean,
  timestamp: Schema.NonEmptyString
})
```

All `ComponentTraceSpan` entries persist directly inside `ATIF-v1.8` exports (`extra.policy_manifest_digest`, `extra.component_spans`) alongside existing `extra.decision_receipts`.

---

## 6. Offline Replay Optimizer, LoRA Calibration & Open Protocols (`NIP-OPT`)

Following Episodes 286–287 and our existing `/rsi` + `psionic` calibration infrastructure:

1. **Cheapest-first 4-stage screening funnel:**
   - **Stage A — Offline Nemotron-only trace replay (\$0 executor spend, seconds):** Replay candidate probe/file-survey/router/verifier `PolicyManifest` changes over retained `ATIF-v1.8` episodes (`~/.openagents/exports/`) where the ground-truth edited files, passing checks, and winning executor arms are already known. Measure file recall@K, router regret vs. oracle, and Brier score before spending a single executor token.
   - **Stage B — 1-trial live screen:** Run surviving Pareto candidates on a fixed Terminal-Bench / `oa-desktop-bench` dev slice (`psionic/tools/oa-desktop-bench.coax`).
   - **Stage C — 3-trial paired measurement:** Exact McNemar + paired task-cluster bootstrap (`@openagentsinc/shared/rsi-shift-policy.ts`), reporting exact denominators and confidence intervals.
   - **Stage D — Held-out confirmation & promotion:** Promote only candidates that dominate on the `(pass_rate, effective_cost, wall_time)` Pareto frontier.
2. **Specialist LoRA post-training (`ch140` + `ch241`):**
   - Convert retained `ATIF-v1.8` `ComponentTraceSpan` outcomes into `(state, question, ground_truth_option)` rows bound to base digest `23d5cfcfa6df559b92b1d4be81c7d980055f829e`.
   - Train a compact BF16 LoRA adapter with **cross-entropy + Brier loss** (using NVIDIA's open `NeMo AutoModel` recipe or Psionic's LoRA trainer).
   - Gate adapter promotion strictly through `psionic/lib/decision-calibration.coax`: **both** accuracy gain beyond noise floor **and** lower log-loss / fewer confident errors (never promote an adapter that improves argmax accuracy while degrading probability calibration!).
3. **Open Shared Optimization Records (`NIP-OPT`):**
   - Publish promoted `PolicyManifest` digests + workload/task-set receipts + exact `(pass_rate, cost, wall_time, brier)` measurements as signed open records so improvements compound across every Psionic Code operator (Episode 286–287 network effect: neutral cross-lab router + open verified policies).

---

## 7. Hardware Co-Residency, Quantization & Latency Plan

Honest memory budgeting for running `psionic-decision-serve` alongside Psionic Code's local coding models:

| Target Hardware | Coding Executor | Recommended Nemotron-3.5-Decision Format | Combined Footprint | Expected Packed Latency (1K–2K tok read) |
| --- | --- | --- | --- | --- |
| **Apple Silicon 64–128 GB Mac** | `local/pq4a` (~21 GB) | **Native BF16** (`16.98 GB`, already supported by `psionic-decision-serve` Metal) | ~38 GB | ~60–140 ms |
| **Apple Silicon 24–36 GB Mac** | `local/pq4a` (~21 GB) or `Inkling-2-Mini` (~13–17 GB) | **Q4_K / Q8_0 GGUF repack** (~5.0 GB Q4 / ~8.9 GB Q8 — Phase 2 addition to `decision-serve.c` + `decision-metal.metal`, Brier-verified against BF16 oracle) | ~26–30 GB (Q4) | ~35–90 ms |
| **16 GB Mac / Thin Laptop** | Cloud `Neon`/`Carbon` or `Inkling IQ3_S` | Remote **OpenAgents Cloud Gateway / Blackwell Pylon** (`/api/v1/systemone`) or local Q4_K | ~0–5 GB | ~40–120 ms (Pylon) |
| **Local CUDA (24 GB+) / Cloud GPU Pylon** | Local or Pylon fleet | **Native NVFP4 (`7.09 GB`)** (`NVIDIA-Nemotron-3.5-Decision-8B-NVFP4`, FP8+NVFP4 CUDA kernels in `decision-serve.c`) | 7.09 GB VRAM | ~15–35 ms |

**Prefix-Cache Safety Rule:** Because `psionic-decision-serve` runs out-of-band on `:8094`, **zero** System One judgments touch `PQ4A`'s resident GDN + QSA prefix cache. Dynamic briefings, selected skills, and on-demand MCP schemas are injected strictly **after** `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY` (`apps/psionic-code/src/chat/provider.ts`) so Turn-1..N static system prefixes stay 100% cache-hot.

---

## 8. Phased Implementation & Measurement Roadmap

| Phase | Scope & Concrete Deliverables | Primary Files | Acceptance & Measurement Gate |
| --- | --- | --- | --- |
| **Phase 0 *(Shipped)*** | `#authority nemotron-decision.coax` (0 surviving mutants), native Metal/CPU/CUDA `psionic-decision-serve` (`1.61e-7` parity), Effect v4 `SystemOneDecisionClient`, tool safety gate, post-error escalation, `/decision`, ATIF `decision_receipts`. | `psionic/lib/nemotron-decision*.coax`, `psionic/platform/decision-*`, `packages/agent/src/providers/systemOneDecision.ts`, `apps/psionic-code/src/chat/decisionGate.ts` | **Done** (`psionic` `8fd88083`, `openagents` `f883270d16`, 83/83 tests + live Metal E2E). |
| **Phase 1 — Instrumentation & Policy Manifest** | Add `PolicyManifest` + `ComponentTraceSpan` Effect Schemas, emit per-component spans into `ATIF-v1.8` exports, add `/decision trace` & headless JSON telemetry, and establish baseline Terminal-Bench / `oa-desktop-bench` receipts before tuning. | `apps/psionic-code/src/systemone/manifest.ts`, `apps/psionic-code/src/chat/atif.ts`, `apps/psionic-code/src/modes/headless.ts` | Every turn exports reproducible `manifestDigest` + component spans; 0 overhead when `/decision off`; baseline pass rate, tokens, cost, and wall time recorded. |
| **Phase 2 — Zero-LLM Probe Battery + Evidence Briefing + Lean 6-Tool Surface** | Implement parallel 12-probe host battery (`0.4–2.5s`), packed `evidence.probe_judge` + `evidence.file_survey` (batches of 20), deterministic verbatim `brief_pack`, lean 6-tool default surface with Nemotron-driven dynamic skill (`selectRelevantSkillsDecision`) + MCP schema loading, and Q4_K/Q8_0 Metal + NVFP4 CUDA kernels in `psionic-decision-serve`. | `apps/psionic-code/src/systemone/{probeBattery,probeJudge,fileSurvey,briefPack}.ts`, `apps/psionic-code/src/chat/session.ts`, `psionic/platform/decision-{serve.c,metal.metal,cuda-kernels.h}` | Paired Terminal-Bench shootout shows **>= 25% reduction in executor turns / wall time / cost** at equal or higher pass rate vs. Phase 1 baseline; Q4_K/Q8_0 Brier drift vs. BF16 `< 0.01`. |
| **Phase 3 — Per-Task Security-Aware Router, Conditional Gotchas & Query-Aware Compaction** | Implement `understand.task_profile` + `exec.profile_select` optimizing `effective_cost` across local `PQ4A` (low/med/high), `Inkling`, and Cloud specialists with hard `secrets_or_pii` local-only walls; add subdirectory `gotchas.md` conditional loader (compaction-immune); upgrade `compaction.ts` and `subagent.ts` to Nemotron chunk scoring (`score 0..3`). | `apps/psionic-code/src/systemone/{profile,router}.ts`, `apps/psionic-code/src/chat/{instructions,compaction,subagent}.ts` | Security wall tests prove 0 cloud egress on secret-tagged paths; router closes >= 50% of gap toward per-task oracle cost; query-aware compaction beats naive tail on multi-turn recall tests. |
| **Phase 4 — Observation-Backed Verification & Bounded Repair (Probe v4)** | Implement `understand.requirements`, deterministic `verify.artifact_checks`, narrow `verify.requirement_judge`, and 1-pass `verify.bounded_repair` wired into `/goal`, `/persistent`, `/rsi`, and headless CLI. | `apps/psionic-code/src/systemone/{requirements,verifyChecks,verifyJudge}.ts`, `apps/psionic-code/src/chat/{goalMode,session}.ts` | Eliminates unverified `F6_premature_finish` in `/goal` & headless runs; bounded repair rescues partial completions without infinite loops (max 1 repair turn). |
| **Phase 5 — Concurrent Event-Loop Monitor, Background Workers & Offline Replay / LoRA Calibration** | Subscribe `ctrl.concurrent_monitor` to `Stream<ChatTurnEvent>` for mid-turn steering & on-demand evidence fetch; add shared-evidence background diff review + auto-`/rsi` `F1..F8` autopsy; ship offline Nemotron-only `ATIF-v1.8` trace replayer (`psionic-code replay-policy`), `ch140`/`ch241` Brier-gated LoRA training pipeline, and signed `NIP-OPT` policy records. | `apps/psionic-code/src/systemone/{monitor,background,replayOptimizer}.ts`, `apps/psionic-code/src/chat/rsiMode.ts`, `psionic/lib/decision-calibration.coax` | Offline trace replay screens candidate policies in seconds with \$0 executor spend; promoted specialist LoRA passes **both** accuracy floor and Brier/log-loss gates on held-out traces. |

---

## 9. Non-Negotiable Guardrails

1. **Deterministic authority boundary:** Nemotron probabilities **never** directly execute shell commands, bypass `plan` mode, override `secrets_or_pii` local-only rules, or certify completion without an observed check artifact.
2. **Never drop selected evidence:** When `evidence.file_survey` or `evidence.probe_judge` selects an output above threshold, `brief_pack` must include its concrete lines/hunks verbatim within budget — never replace selected evidence with vague prose instructions (the Episode 287 `log-summary` lesson).
3. **Graceful offline parity:** If `psionic-decision-serve` is not running and no `OA_PSIONIC_DECISION_URL` is configured, every System One component degrades cleanly to deterministic local heuristics with `fallback: true` logged in `ComponentTraceSpan` — Psionic Code remains 100% usable with zero hard dependency on a running decision sidecar.
4. **Honest denominator & calibration reporting:** Every benchmark comparison reports exact `(passes / trials)`, held-out confirmation splits, setup time alongside agent time, and USD credits only (no crypto/sats in v1 UI).
