# Agent Q: Master Specification

**Date:** 2026-12-05  
**Status:** Master Architecture & Research Specification (Living Document — Phase Q0)  
**Baseline:** `origin/main` @ `40bb4f8680` (`v1.0.0-rc10`)  
**Scope:** Full-stack co-design uniting **Coax GPU compilation**, **Psionic local Qwen4 inference**, **Tassadar / Percepta compiled exact-computation weights & rank-8 LoRAs**, a **plugin-first agent harness** (`@opencode/sdk/effect` + `#authority` Coax), **post-quantum cryptographic hardening**, **external cloud-agent delegation**, and **continuous empirical hill-climbing** inside OpenAgents Desktop, CLI, and OpenAgents OS.

> **Honesty & verification discipline (`AGENTS.md`):** Nothing in this specification is qualified merely by writing it down. Every section below explicitly separates **what is shipped and verified on `origin/main` today** from **what Agent Q specifies to build and prove**. No kernel optimization, weight repack, compiled exact core, LoRA adapter, or harness plugin enters Agent Q's default path without passing falsifiable benchmarks and quarantine gates.

---

## 1. Identity, Thesis & Etymology

### 1.1 The Local-First Bet

**Agent Q** is a **local-first coding agent**. By default, Q runs **100% locally, 100% offline, and for `$0.00`** directly inside OpenAgents Desktop, powered by **Qwen4** (`Qwen4-35B-A3B` and subsequent Qwen4 family checkpoints) running natively on **Psionic** (our custom ML engine compiled through Coax to Apple Silicon Metal 4 and NVIDIA CUDA).

No API keys, no cloud accounts, no per-token billing, and no network round-trips are required for Q to read codebases, edit files, run tools, verify tests, search past sessions, or execute deterministic compiled subroutines.

When—and only when—a user explicitly connects external cloud agents or models (**Google Antigravity**, **OpenAI Codex**, **Claude Code**, or OpenAgents Cloud), **Agent Q acts as the local-first sovereign commander**: it can delegate scoped subtasks to those cloud runtimes, supervise their diffs, verify their work locally, and optionally harvest redacted winning traces so local Q improves over time.

### 1.2 Full-Stack Co-Design (The NVIDIA / Jensen Principle Applied to Agents)

Most coding agents treat the model as a black-box HTTP endpoint and try to patch around its flaws with ever-longer system prompts. Conversely, most ML engines optimize synthetic throughput benchmarks without knowing how multi-turn coding harnesses actually use KV caches, tool grammars, or speculative drafting.

Agent Q applies **Jensen Huang's full-stack co-design philosophy** to local coding intelligence. Because OpenAgents owns **every layer from bare GPU instructions to the user's editor**:

- **Coax Compiler (`OpenAgentsInc/coax`)** emits our Metal 4 and CUDA compute kernels.
- **Psionic (`OpenAgentsInc/psionic`)** owns tensor layouts, quantization, KV/GDN state compression, speculative drafting, prefix snapshots, sampler controls, and compiled weight execution.
- **Tassadar / Percepta (`psionic/lib/`)** compiles deterministic computation directly into frozen exact weights and trains compact routing LoRAs around them.
- **Agent Q Harness (`packages/agent/` + `coax-libs/`)** owns prompt framing, tool partitioning, plugin composition, loop circuit breakers, compaction, and `#authority` safety policies.
- **OpenAgents Desktop & OS (`apps/desktop/`, `oa-signer`, `oa-vmm`, `BEP 52` Swarm)** owns hardware probing, P2P weight distribution, micro-VM isolation, and cryptographic custody.

**Everything evolves together.** If Q hits a thinking spiral in a coding benchmark, we do not write a 500-word prompt begging the model to stop—we add a deterministic `max_thinking_tokens` cutoff directly in Psionic's decode loop. If tool-call framing busts the KV cache on Turn 2, we fix `chat-encode.coax` to hit `100%` `Snapshot B` reuse. If a regex or patch-anchor problem causes stochastic drift, we compile a Class-E exact weight core and route to it with zero KV re-prefills.

### 1.3 Why "Agent Q"

The name **Q** carries three deliberate homages:

1. **Qwen:** Anchored on local **Qwen4** weights as the flagship open-weight substrate.
2. **Quantum:** Anchored on the **post-quantum cryptographic hardening** already shipped across OpenAgents (`SHRINCS`, FIPS 205 `SLH-DSA-SHA2-128s`, FIPS 204 `ML-DSA-44`, BIP-360 `P2MR`, `X25519 + ML-KEM-768` `pqc_envelope` vaults, and hybrid PQ-signed release manifests).
3. ***Star Trek*'s Q:** A nod to an intelligence that operates one layer above the ordinary rules of the sandbox—capable of inspecting, rewiring, and orchestrating other agents—with an intentional air of quiet foreboding.

---

## 2. Audit of Existing Agents in OpenAgents (Lineage & Consolidation)

Before defining Agent Q's architecture, we inventory every agent, harness, and supervisory concept already defined in this repository so Agent Q **unifies proven foundations** rather than creating another disconnected silo.

| Agent / Harness | Location on `origin/main` | Runtime & Model | Current Status | What Agent Q Inherits / Supersedes |
| :--- | :--- | :--- | :--- | :--- |
| **`oa-worker` Harness (`OpenAgentsEngine`)** | `packages/agent/src/oaWorkerHarnessPlugin.ts`, `OpenAgentsEngine.ts`, `harness/*`, `plugin/*` | `@opencode/sdk/effect` + `@opencode/plugin/effect` (`v2.4.3`); Cloud (`Gemini 4 Neon`, `Fireworks`, `SubQ`) + Local (`Psionic`) | **Active production spine** (`16/16` classic 8-axis suite, `25/25` live probes; Desktop/Web/iOS/Android) | **Direct foundation.** Agent Q evolves `oa-worker` from a monolithic plugin into a strict "everything is a plugin" micro-kernel tuned local-first for Qwen4 + Psionic. |
| **Specialist Subagents & Coordinator** | `packages/agent/src/harness/subagentArchetypes.ts` | `explore`, `past_chat`, `verify`, `worker`, `coordinator` (`FORK_SUBAGENT` KV sharing + git worktrees) | **Shipped** (`#14266`) | **Inherited as Q plugins.** Read-only scouts, isolated worktree workers, and clean-room `verify` subagents become composable Q plugins. |
| **Inky** | `coax-libs/inky/`, `docs/coder/inky-spec.md` | Pure Coax native multi-turn harness for `Inkling-2-Mini` (`inkling2_loop` 5:1 SWA physics) | **Active Coax reference** (`10/10` Dev-9 in `170.2 s` vs. Microcoder `4/9`) | **Design philosophy inherited.** Inky proved that co-designing the harness to exact weight & KV/shortconv physics beats generic wrappers by `>2×`. Q applies this exact discipline to Qwen4's GDN + QSA + MoE + XML tool physics. |
| **Microcoder** | `coax-libs/microcoder/`, `docs/coder/microcoder.md` | Pure Coax single-JSON-blob `next_action` loop | **Deprecated** for local models (`#13978`); retained as historical Terminal-Bench baseline & W2.2 guard proving ground | **Superseded.** Its empirical Terminal-Bench 2.0 lessons (`docs/verification/2026-11-21-microcoder-vs-antigravity-tbench-thesis.md`) directly inform Q's hard thinking caps, Step-0 probes, and Class-E guards. |
| **Foreman** | `docs/coder/foreman-spec.md` | Persistent supervisory meta-chat commanding sidebar threads, cross-chat search, elevated tiers + kill switch | **Design draft** | **Inherited as an optional Q plugin (`q.orchestrator.foreman`).** Multi-thread supervision and cross-chat control plug cleanly into Q. |
| **External Agent Delegates** | `packages/agent/src/delegates/`, `docs/apps/2026-12-03-antigravity-integration-spec.md` | `ClaudeDelegateManager` (`@anthropic-ai/claude-agent-sdk`), `AntigravityDelegateManager` (`@openagentsinc/effect-acp` + `agy acp`), Codex CLI/ACP | **Shipped (Claude) / Spec Ready (Antigravity, Codex)** | **Inherited as Tier-2 Q plugins (`q.delegate.*`).** Zero idle token cost when disabled; gives local Q sovereign command over cloud agents when enabled. |
| **Decision Routers (`Elephant` / `Mammoth`)** | `docs/router/README.md`, `psionic/docs/targets/model-targets.md` | Qwen3.5-9B / 27B `slot_lm` decision models | **Pinned & partial Psionic execution** | **Optional routing plugin.** Can serve as fast local difficulty/escalation classifiers alongside `Olmicro` Layer 2 sidecars. |
| **Project Agent** | `docs/project-agent.md`, `services/api/` | Hosted single-project document + repo agent (1 turn = 1 commit rollback) | **Hosted product surface** | **Distinct hosted role;** Q can target project repositories locally with the same atomic rollback discipline. |
| **Sarah** | `docs/sarah/`, `packages/shared/src/sarah-pqc.ts` | Voice/video avatar & PQC risk advisory funnel | **Active product surface** | **Separate persona.** Shares OpenAgents' PQC knowledge and voice stack (`@openagentsinc/voice`), not a coding harness. |

---

## 3. Full-Stack Co-Design Architecture

Agent Q is organized as **five tightly coupled co-design layers** where telemetry, failure modes, and invariants flow both up and down the stack.

```mermaid
flowchart TB
    subgraph L4["Layer 4 — Desktop, OS & P2P Surface (apps/desktop, OpenAgents OS, BEP 52 Swarm)"]
        UI["OpenAgents Desktop (@effect/ui + 3D Inference HUD)"]
        SWARM["BEP 52 + PirateFace + NIP-PYLON Weight & Module Swarm"]
        OS["OpenAgents OS Bridge (oa-signer, oa-compositor, oa-vmm, Micro-VM)"]
    end

    subgraph L3["Layer 3 — Agent Q Micro-Kernel & Plugin Bus (packages/agent + #authority Coax)"]
        KERN["Q Micro-Kernel (Turn State Machine, Prefix Invariants, #authority Safety Wall, ATIF-v1.8 Recorder)"]
        P_CORE["Core Coding Plugins (fs, shell, lsp, memory, speculative compaction)"]
        P_GUARD["Guard Plugins (hard thinking cap, loop breaker, FaithCheck, edit grounding)"]
        P_DEL["Opt-In Delegation Plugins (Antigravity ACP, Codex, Claude SDK, Foreman)"]
        P_PQ["Post-Quantum Security Plugin (executor-release.v2, sealed-file.v2)"]
    end

    subgraph L2["Layer 2 — Hybrid Weights & Tassadar Exact Cores (psionic/lib/)"]
        QWEN["Qwen4-35B-A3B Base Weights (35B total / 3B active MoE, 30L GDN + QSA + PLE)"]
        LORA["Rank-8 H2_ROUTING_ONLY LoRA Adapters (21s local train, hot-swappable)"]
        CLASSE["Frozen Class-E Compiled Weight Cores (exec-vm-v1 / module-v2, O(log t) hull attention)"]
    end

    subgraph L1["Layer 1 — Psionic Inference & Training Engine (OpenAgentsInc/psionic)"]
        SERVE["psionic-qwen4-serve (Metal 4 / CUDA, kv_q8 / Hadamard q4_0, BF16 GDN)"]
        SPEC["Co-Designed Acceleration (40.9K dvocab Top-2 Tree, Workspace AST Drafter, XML Skip)"]
        SNAP["Prefix Physics (Disk-mmap Snapshot A <120ms, 100% Snapshot B <25ms, <5ms Steer Abort)"]
        SAMP["Deterministic Sampler (max_thinking_tokens cutoff, Ch 53 DFA Tool Grammar)"]
    end

    subgraph L0["Layer 0 — Coax Language & GPU Compute Compiler (OpenAgentsInc/coax)"]
        COAX["Coax Metal 4 & CUDA Emitters (bounds hoisting, fmad, dp4a, shfl_xor, #authority 0-mutant)"]
    end

    UI <--> KERN
    SWARM --> QWEN
    SWARM --> CLASSE
    OS <--> KERN
    KERN <--> P_CORE
    KERN <--> P_GUARD
    KERN <--> P_DEL
    KERN <--> P_PQ
    KERN <--> SERVE
    P_GUARD -. "hard cap & grammar" .-> SAMP
    P_CORE -. "active file buffers" .-> SPEC
    KERN -. "<exec_call> / <exec_return> (0 KV re-prefill)" .-> CLASSE
    SERVE <--> QWEN
    SERVE <--> LORA
    SERVE <--> SPEC
    SERVE <--> SNAP
    SERVE <--> SAMP
    L1 --> COAX
    L2 --> COAX
```

### 3.1 Layer 0 & Layer 1: Coax + Psionic Qwen4 Physics

Agent Q's local inference target is **`Qwen4-35B-A3B`** (35B total / 3B active MoE, 30-layer Gated DeltaNet + QSA + PLE, `256K` default context / `1M` max context), already running end-to-end in packaged OpenAgents Desktop (`v1.0.0-rc10`) and governed by [`docs/desktop/2026-12-04-qwen4-psionic-acceleration-spec.md`](../desktop/2026-12-04-qwen4-psionic-acceleration-spec.md).

**Concrete Co-Design Contracts Between Psionic and Agent Q:**

| Co-Design Mechanism | Engine Side (Psionic / Coax) | Harness Side (Agent Q) | Measured / Target Impact |
| :--- | :--- | :--- | :--- |
| **Disk-Mmap `Snapshot A` Boot Prewarm** | Persists static system+tools prefix (`30 MiB` `BF16` GDN + `36.4 MiB` `kv_q8` KV + PLE conv = `~68–100 MiB`) to `~/.openagents/cache/psionic/prefix-<sha256>.bin` | Byte-freezes `[sorted Tier-1 tools] -> [session-start system[]]` at boot; triggers prewarm in `bootAndPrewarm.ts` | Cold Turn-1 TTFT: `5.6–7.3 s` → **`< 120 ms`** |
| **`100%` `Snapshot B` Multi-Turn Reuse** | Exact `<think>\n...\n</think>\n\n` framing in `psionic/lib/qwen4/chat-encode.coax` | Strictly append-only `messages[]`; dynamic updates only as tail `<context_delta>` / `<system-reminder>` | Turn-2+ tool response TTFT: **`< 25 ms`** |
| **GPU-Only Sampling & `40.9K` `dvocab` Tree** | Lossless Top-2 GPU tree verification (`use_dv = 1`) + 2-stage GPU `top_k <= 64` sparse penalty kernel (`< 25 µs`) | Default coding turns use `temperature = 0.0, repeat_penalty = 1.0` (`0` CPU `248K` `qsort` stalls) | Eliminates `15–25 ms`/step CPU stalls and `4.8×` draft-head fallback |
| **Workspace AST & `O(1)` 3/4-Gram Drafter** | In-server `O(1)` 3/4-gram hash drafter + deterministic XML `<tool_call>` scaffolding skip (`12–22` free tokens/call) | `qwen4WorkspaceContext.ts` streams active `read`/`edit` file spans directly to Psionic | M5 Max coding spec: **`350–420` tok/s**; RTX 4080: **`520–640` tok/s**; RTX 5090: **`980–1,180` tok/s** |
| **Memory-Tier Adaptive `256K` Context** | Default `kv_q8` (`26 MB/1K`) + `BF16` GDN (`30 MiB`); auto-switches to Walsh-Hadamard `q4_0` KV (`14 MB/1K`) on `<= 16 GB` GPUs + `16 GB` trunk repack (`B_step = 1.58 GB`) | `hardware.ts` & `psionicProviderPlugin.ts` admit full `256K` context and scale tool-output spill thresholds to active context | `256K` fits in **`15.1 GiB` VRAM** (`16 GB` RTX 4080, `0` PCIe spill) and **`21.1 GiB` wired** (`36 GB` Mac, `0` swap) |
| **Instant `< 5 ms` Mid-Stream Steer Abort** | Checks `send_sse_event() < 0` + non-blocking `MSG_PEEK` every decode step; preserves valid `live_tokens` prefix | Mid-stream user steering (`IdleModelSamplePreempter` / composer steer) cancels stale decode immediately | Steer latency: up to `16K` wasted tokens → **`< 5 ms`** |
| **Sampler-Level Hard `max_thinking_tokens`** | *(Phase Q1 target)* When reasoning channel hits budget, deterministically injects `</think>\n\n` and transitions decoder into `<tool_call>` or answer text | Q's `q.guard.thinking-cap` plugin sets per-turn & retry-stepped thinking budgets (e.g., `512` normal → `128` retry) | Eliminates unbounded thinking spirals (the #1 empirical failure mode on Terminal-Bench `regex-log`) by construction |
| **Constrained Tool-Call Grammar (`Ch 53` DFA)** | *(Phase Q1 target)* Bitmask DFA over Qwen4 XML `<tool_call>` & parameter schemas inside the GPU logits pass | Auto-generates grammar from Q's active Tier-1 + loaded Tier-2 plugin schemas | `0%` malformed tool calls and zero wasted syntax-retry turns |

### 3.2 Layer 2: Tassadar / Percepta Compiled Exact Computation & Hybrid Weights

Agent Q directly integrates OpenAgents' **Tassadar / Percepta ("LLM as a Computer")** program (`psionic/docs/executor-network-master-spec.md`, `psionic/docs/exact-computation.md`).

This integration is governed by **two empirically proven laws** already established in this repository:

1. **The W3.2 Falsification Law (`docs/verification/executor-distill-h1-h3-h5.md`):** Training a neural student backbone via gradient descent to simulate exact symbolic execution scored **`0.0%` held-out** across `4,915,200` live Metal 4 exact-execution tokens (`H1` SFT, `H3` parabolic-init + max-margin, `H5` aux-state + RL)—confirming pre-reset Tassadar's `103.6M`-token finding. **Agent Q never burns training FLOPs trying to make stochastic weights approximate exact execution.**
2. **The W3.1 Hybrid Breakthrough Law (`docs/verification/executor-w31-hybrid-exec.md`):** Keeping **compiled exact Class-E `binary64` weight cores frozen and digest-pinned** (parabolic `(2k, -k²)` `O(log t)` Li Chao convex-hull attention + ReLU/ReGLU exact arithmetic, `exec-vm-v1` / `module-v2`) and training **only a compact rank-8 `H2_ROUTING_ONLY` LoRA interface adapter** (`21.2 s` on Apple M5 Max Metal 4, **`0` KV cache re-prefills** across `<exec_call>`/`<exec_return>`) lifted exact held-out verification from **`22.9%` (`11/48`) to `100.0%` (`48/48`)** with **`0` silent hallucinations** and clean typed `<exec_refuse>` on out-of-range inputs.

**How Compiled Exact Cores Live Inside Agent Q ("Agentic npm"):**

- Compiled modules are stored at `~/.openagents/modules/<sha256>/` (`manifest.pb`, `weights.safetensors`, `conformance.json`), verified on load against their SHA-256 digest, conformance suite, and verification class (`E_EXACT_REPLAY` | `D_DETERMINISTIC_TEST` | `S_STATISTICAL` | `N_UNVERIFIED`).
- **Existing 8 Class-E Modules (`W2.2`):** `oa-exec-diff-verify`, `oa-exec-json-schema`, `oa-exec-dep-sched`, `oa-exec-arith-budget`, `oa-exec-patch-rebase`, `oa-exec-glob-match`, `oa-exec-semver-solve`, `oa-exec-wire-bounds` (+ linked composites).
- **Priority Wave 3 Class-E Modules for Agent Q Coding Loops:**
  1. `oa-exec-regex-nfa` — bounded NFA regex compilation, capture-group validation, and counterexample generation inside compiled weights.
  2. `oa-exec-conf-lint` — deterministic Nginx / YAML / TOML / JSON quoting & delimiter validator.
  3. `oa-exec-edit-anchor` — linked `diff-verify → patch-rebase` composite eliminating multi-hunk edit drift in one turn.
- **Honesty invariant (from `exact-computation.md`):** Native CPU execution is always faster for standalone batch loops (~`1,300×` faster in pre-reset benchmarks); compiled weight cores exist for **zero-cost Ch 234 replay verification, composable weight-space software modules, and exact subroutines native to neural KV streams**. Every benchmark reports native CPU speed beside compiled-weight speed.

**The Tassadar Rank-8 LoRA & Pylon Flywheel:**
- **Local fast-path (Phase Q4):** Train rank-8 `H2_ROUTING_ONLY` LoRA adapters locally on Apple Silicon / NVIDIA GPUs in seconds from Ch 247 secret-redacted train-split `ATIF-v1.8` traces—teaching Qwen4 **only** (a) compound-turn script discipline, (b) `<exec_call>` routing to frozen Class-E cores, and (c) verify-before-finish checklists.
- **Network scale-path (Phase Q5):** Fan out immutable Ch 247-decontaminated train shards across Pylon mesh nodes (`NIP-PYLON` bounded `TrainingWindow` leases, `TW_MAX_INNER_STEPS = 500`, `TW_MAX_BYTES_OUT = 64 MiB`) via DiLoCo, settling verified work only after independent multi-device replay and promoting updates strictly through the **Ch 274 4-Gate Quarantine Optimizer**.

---

## 4. "Everything Is a Plugin" Harness Architecture

Drawing directly from the **DeepSeek harness "everything is a plugin"** architecture and built natively on OpenAgents' Effect v4 plugin spine (`@opencode/sdk/effect` + `@opencode/plugin/effect`), Agent Q splits the harness into an **ultra-thin, immutable micro-kernel** and a **fully composable plugin graph**.

### 4.1 The Immutable Q Micro-Kernel

The Q Micro-Kernel contains **zero** model-specific hacks, **zero** hardcoded tool prompts, and **zero** cloud provider lock-in. It owns exactly four invariants:

1. **Turn State Machine & Prefix-Cache Law:** Enforces strict byte ordering `[sorted static Tier-1 plugin tools] -> [frozen session-start system[]] -> [append-only messages[]] -> [tail <context_delta> / <system-reminder>]`.
2. **Typed Plugin Lifecycle Bus:** Loads, dependency-orders, isolates, and hot-toggles plugins (`onBoot`, `onPreTurn`, `onPromptAssemble`, `onBeforeTool`, `onAfterTool`, `onStreamToken`, `onCompaction`, `onIdle`, `onShutdown`).
3. **Bypass-Immune `#authority` Safety Wall (`inc-4788` Law):** Enforces `deny > ask > allow`, workspace CWD confinement, zero global macOS TCC scans, `.git/hooks` / bare-repo guards, and file-operation locking. No plugin may weaken or bypass the wall.
4. **Canonical Ledger & `ATIF-v1.8` Recorder:** Single SQLite source of truth (`opencode.db`) + opt-in redacted `ATIF-v1.8` trajectory emitter for benchmarking and distillation.

### 4.2 Canonical Agent Q Plugin Taxonomy

Every capability in Agent Q is a versioned plugin with a declared **tier** (`Tier 1` static `<= 5,000` total tokens vs. `Tier 2` zero-idle-token dynamic), **safety predicate** (`isReadOnly`, `isConcurrencySafe`, fail-closed by default), **ablation switch** (`--disable-plugin <id>`), and **cryptographic digest**.

| Category | Plugin ID | Tier | Responsibility |
| :--- | :--- | :---: | :--- |
| **Inference & Acceleration** | `q.inference.psionic-qwen4` | Core | Local `psionic-qwen4-serve` lifecycle, `Snapshot A/B`, telemetry, `< 5 ms` steer abort (`$0.00` default) |
| | `q.drafter.workspace-ngram` | Core | Feeds live `read`/`edit` file spans into Psionic's `O(1)` 3/4-gram drafter |
| | `q.sidecar.olmicro` | Opt-In | Layer 2 calibrated `275M–1.4B` local Psionic sidecars (compaction drafts, tail cues, tier routing) |
| **Exact Weight Cores** | `q.exec.class-e-router` | Core | Marshals `<exec_call>`/`<exec_return>` to frozen `~/.openagents/modules/` with Ch 234 LE32 SHA-256 receipts |
| | `q.exec.diff-verify` / `regex-nfa` / `conf-lint` / `arith-budget` | Tier 2 / Inline | Individual digest-pinned Class-E compiled weight modules ("Agentic npm") |
| **Core Coding Tools** | `q.tools.fs` | Tier 1 | `read`, `edit`, `write`, `glob`, `grep` + FIFO `FileOperationLockManager` + prior-read edit grounding |
| | `q.tools.shell` | Tier 1 | AST-guarded shell execution, hard timeouts, `ShellOutputWatchdog`, head+tail output compaction |
| **Dynamic Capabilities** | `q.tools.lsp` | Tier 2 | Semantic `definition`, `references`, `symbols`, incremental `diagnostics` |
| | `q.tools.workspace-map` | Tier 2 | On-demand Merkle codebase landmark map (never eagerly injected into Turn-1 `system[]`) |
| | `q.tools.mcp` | Tier 2 | Universal MCP bridge (`get_dynamic_tools` + `call_dynamic_tool` + `.mcpb` bundles + `<session>/mcps/` disk projection) |
| | `q.tools.browser` | Tier 2 | Headless browser inspection, screenshots, network/console/DOM tools |
| | `q.tools.os` | Tier 2 | OpenAgents OS bridge (`oa-signer`, `oa-compositor`, `oa-vmm`, `oa-update`) |
| **Memory & Compaction** | `q.memory.verified-ledger` | Tier 2 | Hash-chained, secret-scanned persistent memory (`memory_remember/revise/forget/search`) |
| | `q.memory.fts5-transcripts` | Tier 2 | SQLite FTS5 `search_conversations` + sanitized `.jsonl` mirrors |
| | `q.compaction.three-stage` | Core | Unified 3-stage context survival: `12K` disk tool spill → break-even `ObsMask` → `0.75/0.92` speculative compaction + `50K` growth guard |
| **Loop Guards & Verification** | `q.guard.thinking-cap` | Core | Sampler-level hard `max_thinking_tokens` + truncated-draft carry-forward |
| | `q.guard.loop-breaker` | Core | `SingleMessageLoopDetector` (SSE abort), `FireLoopMonitor`, `FaithCheck` exit-code grounding |
| **Orchestration & Delegation** | `q.subagent.specialists` | Tier 2 | Local `explore`, `past_chat`, `verify`, `worker` (`FORK_SUBAGENT` KV sharing + git worktrees) |
| | `q.orchestrator.foreman` | Opt-In | Persistent cross-chat supervisor, sidebar chat spawning, elevated permission tiers + global kill switch |
| | `q.delegate.antigravity` | Opt-In | Google Antigravity delegation via `@openagentsinc/effect-acp` (`agy acp --stdio`) |
| | `q.delegate.codex` | Opt-In | OpenAI Codex CLI / ACP delegation |
| | `q.delegate.claude` | Opt-In | Claude Code delegation via `@anthropic-ai/claude-agent-sdk` |
| **Security & Custody** | `q.security.pq-verify` | Core | Hybrid `openagents.executor-release.v2` signature verification, `sealed-file.v2` `pqc_envelope` encryption, downgrade refusal |

### 4.3 Plugin Composition & Ablation Contract

Because **everything is a plugin**, Agent Q treats plugins as **scientific hypotheses**:
- Every non-kernel plugin MUST run cleanly when disabled via `--disable-plugin <id>`.
- Adding a new plugin to Q's default bundle requires a **leave-one-out ablation** on `evals/paper-lab` proving net positive `Pass@1`, `wallMs`, or `effectiveCostTokens` (Law 5 of `docs/audits/2026-12-02-agent-core-tools-and-loop-strategy-audit.md`).
- Plugins that regress latency or accuracy without compensating Pass@1 gain are **demoted to opt-in or deleted**—never left on by inertia.

---

## 5. Local-First Default & Cloud-Agent Control Plane

Agent Q enforces a strict two-tier operating model so local sovereignty is never compromised:

```mermaid
flowchart LR
    USER["User in OpenAgents Desktop / CLI"] --> Q["Agent Q (Local Psionic Qwen4-35B-A3B · $0.00 · Offline)"]
    Q --> LOCAL["Local Plugins: fs, shell, lsp, Class-E Exact Cores, Local Subagents"]
    Q -. "User-Granted Delegation Only\n(/agy, /codex, /claude or #authority escalation)" .-> DEL["External Cloud Delegates"]
    DEL --> AGY["Antigravity (agy acp)"]
    DEL --> CDX["Codex (CLI / ACP)"]
    DEL --> CLD["Claude Code (Agent SDK)"]
    DEL -. "Returned Diffs + Artifacts" .-> VER["Q Local Verify Plugin + Class-E diff-verify"]
    VER -. "Opt-In Redacted ATIF-v1.8 Trace" .-> LORA["Local Rank-8 LoRA Improvement Loop"]
```

### 5.1 Tier 0 — Sovereign Local-Only Mode (Default)

- **Zero external dependencies:** Works immediately after downloading Qwen4 weights (via `BEP 52` P2P Swarm / PirateFace / Hugging Face).
- **Zero cost (`$0.00`):** Unlimited local turns, subagents, compaction, and Class-E exact verification.
- **Air-gap clean:** With no cloud delegates enabled, `external_agents` plugins are disconnected (`0` tokens in prompt) and zero outbound inference requests are made.

### 5.2 Tier 1 — Sovereign Cloud Delegation (Opt-In)

When the user explicitly configures an external runtime (Antigravity, Codex, Claude Code, or BYOK/OpenAgents Cloud models):

1. **Direct user command:** User invokes `/agy`, `/codex`, `/claude`, or instructs Q: *"Have Antigravity refactor this subsystem while you write the tests locally."*
2. **Optional `#authority`-gated escalation:** If enabled by the user, Q starts every task locally (`$0.00`) and escalates to a connected cloud delegate **only on an explicit deterministic trigger** (e.g., `2×` consecutive `max_thinking_tokens` hits, `3×` stuck identical non-zero exit code, or explicit user-configured difficulty threshold)—passing Q's already-gathered Step-0 orientation, file context, and failing test output so zero work is repeated.
3. **Local verification supremacy:** Any patch produced by an external cloud delegate is inspected and verified locally by Q's `q.subagent.specialists` (`verify`) and `oa-exec-diff-verify` before Q declares completion.
4. **Closing the local loop:** On opt-in sessions, successful cloud delegate trajectories (strictly secret-redacted and held-out checked via Ch 247) feed Q's local rank-8 LoRA training pipeline so Q steadily absorbs frontier patterns into its `$0.00` local weights.

---

## 6. Post-Quantum Hardening & Security Model

Agent Q inherits and operationalizes OpenAgents' shipped Phases 1–3 post-quantum stack (`docs/protocol/2026-12-04-post-quantum-bitcoin-master-spec.md`):

1. **Post-Quantum Signed Artifacts (`openagents.executor-release.v2`):** Every promoted Qwen4 repack manifest, rank-8 LoRA adapter, Class-E compiled weight module, and signed Q plugin bundle is verified via dual **`BIP-340 + SLH-DSA-SHA2-128s / ML-DSA-65`** signatures with `ER_POLICY_REQUIRE_HYBRID_V2` downgrade refusal.
2. **Harvest-Now-Decrypt-Later (HNDL) Closure (`openagents.sealed-file.v2`):** Local encrypted memories, session archives, and private replay witnesses use **`hybrid-x25519-mlkem768-xchacha20poly1305`** (`pqc_envelope`) with chunk-index AAD binding, refusing classical `secp256k1` NIP-44 downgrades by default.
3. **Hardware-Isolated Execution & Signing:**
   - On **OpenAgents OS**, Q delegates signing and capability checks over AF_UNIX to `oa-signer` and runs isolated autonomous workloads inside `oa-vmm`.
   - On **macOS Desktop**, autonomous `/goal` and untrusted repo runs target Apple `Virtualization.framework` Linux Micro-VMs (`VirtioFS` + unprivileged `gvisor-tap-vsock`), matching OpenAgents Cloud Linux sandbox semantics without root helpers or broad `~/` host exposure.
4. **Product UI Invariant (`AGENTS.md`):** OpenAgents v1.0 UI displays **USD credits only** (local Q displays `$0.00`). Post-quantum custody and Bitcoin/Spark Pylon settlement remain strictly in protocol libraries, CLI/daemon custody, and Pylon settlement contracts.

---

## 7. Relentless Benchmarking & Hill-Climbing Discipline

> *"We're gonna be benchmarking the hell out of everything to make sure that any changes that we make are definitive improvements. We're gonna hill-climb every aspect of this."*

Agent Q operates under a **closed-loop empirical hill-climbing discipline**. Every layer—Coax GPU codegen, Psionic kernels, quantization/repacking, Class-E compiled cores, rank-8 LoRAs, and Q plugins—is benchmarked on real workloads and gated by **Ch 274 4-Gate Quarantine**.

### 7.1 The Five-Axis Benchmark Battery

| Axis | Suite / Harness | Primary Metrics | Target / Guardrail |
| :--- | :--- | :--- | :--- |
| **1. Silicon & Serving Physics** | Psionic Qwen4 Bench (`psionic#1173`–`#1177`) | `T=1` decode tok/s, coding spec tok/s, `pp4096` prefill tok/s, cold mmap TTFT, warm `Snapshot B` TTFT, `256K` VRAM/RAM, steer abort ms | M5 Max `195–210` / `350–420` tok/s; RTX 4080 `285–315` / `520–640` tok/s (`15.1 GiB` @ `256K`); `< 120 ms` cold / `< 25 ms` warm TTFT; `< 5 ms` steer |
| **2. Harness Plugin Ablations** | `evals/paper-lab/` (`ab_run.py`) | Leave-one-out `Pass@1`, `effectiveCostTokens`, `wallMs` per plugin (`--disable-plugin <id>`) | Every default-on plugin must beat `no_<plugin>` on held-out probes |
| **3. Live Container Coding** | `evals/terminal-bench/` (TB 2.0 / 2.1 / 4.1 via Harbor Docker + `coax-libs/tbench/`) | Train vs. held-out Pass@1 (strict Ch 247 exposure ledger), wall time, turn count, tokens, `$0.00` local vs. frontier cloud (`Antigravity`, `Codex`, `Claude`) | Beat baseline Q champion above `2σ` noise floor on untouched held-out split; close gap to frontier cloud at `$0.00` |
| **4. Exact Computation & Replay** | Psionic Ch 230 / Ch 234 / Ch 239–241 | `100%` LE32 SHA-256 bit-exact replay across CPU/Metal/CUDA, `0` silent hallucinations, typed `<exec_refuse>`, CPU speed reported alongside model speed | `100.0%` exact replay; `0` surviving `#authority` mutants (`coax mutate`) |
| **5. Real Workflow & Regression** | `evals/session-history/`, `evals/antigravity-workflow/` | Compaction recall fidelity, `FaithCheck` exit-code grounding, edit-integrity, mid-stream steer recovery, `0` permission bypasses | `0` regressions on classic 8-axis & real workflow gates |

### 7.2 Ch 274 4-Gate Quarantine Promotion Law

No candidate change (kernel, repack, LoRA, Class-E module, or plugin) promotes to Q's canonical champion unless it clears all four gates (`psionic/lib/peer/quarantine-opt.coax` + `#authority coax-libs/tbench/policy.coax`):

1. **Gate 1 (`decision-v1`):** Held-out coding Pass@1 improvement exceeds the **`2σ` bootstrap noise floor** (`psionic/lib/noise.coax`) with zero contamination in the Ch 247 exposure ledger.
2. **Gate 2 (`probability-v2`):** Non-regressing calibration and numerical fidelity (`ΔPPL < 0.005`, `KL < 0.0015`, `>= 99.5%` QSA top-512 block overlap for KV/quantization changes).
3. **Gate 3 (`Ch 234 Exactness`):** `100%` bit-exact replay on all linked Class-E modules and `100%` typed `<exec_refuse>` on out-of-range tamper fixtures.
4. **Gate 4 (`ext-eval-v2` Envelope):** Meets latency, TTFT, and VRAM/RAM ceilings across all three reference hardware tiers (`16 GB` CUDA GPU, `36 GB` Apple Silicon laptop, `128 GB` Apple Silicon workstation).

Any failed candidate is quarantined with its full receipt and atomic rollback (`qo_rollback`)—never silently merged.

---

## 8. Phased Implementation Roadmap (Q0 → Q5)

| Phase | Name | Concrete Deliverables | Verification / Exit Gate |
| :--- | :--- | :--- | :--- |
| **Q0** | **Charter & Baseline Ledger** *(Now)* | Land `docs/agent-q/MASTER_SPEC.md`; establish pinned `v1.0.0-rc10` baseline scores for local `Qwen4-35B-A3B` across `evals/paper-lab` and the Terminal-Bench diagnostic + held-out slices; record baseline tok/s, TTFT, and RSS on M5 Max + RTX 4080. | Committed baseline JSON/Markdown ledger with real Harbor Docker & Psionic receipts. |
| **Q1** | **Co-Designed Qwen4 Engine + Core Loop** | Complete Psionic Qwen4 acceleration Phases 1–5 (`#14357`, `psionic#1178`, `coax#4`); ship sampler-level hard `max_thinking_tokens` cutoff, Ch 53 DFA constrained XML tool-call grammar, `100%` `Snapshot B` hit rate, `< 120 ms` disk-mmap `Snapshot A`, `< 5 ms` steer abort, and Workspace AST drafter. | Live packaged `/Applications/OpenAgents.app` E2E + Terminal-Bench held-out Pass@1 and wall-time improvement over Q0 baseline. |
| **Q2** | **"Everything Is a Plugin" Micro-Kernel** | Refactor `oaWorkerHarnessPlugin` into the immutable Q Micro-Kernel + modular `q.*` plugins with declared token budgets, fail-closed safety predicates, PQ manifest pinning, and `--disable-plugin <id>` CLI/eval support. | `100%` of default-on `q.*` plugins pass leave-one-out ablation on `evals/paper-lab`; `pnpm check:packages && pnpm test:packages` clean. |
| **Q3** | **Tassadar Class-E Native Modules** | Mount `~/.openagents/modules/` (`diff-verify`, `json-schema`, `dep-sched`, `arith-budget`, `patch-rebase`, plus Wave 3 `regex-nfa`, `conf-lint`, `edit-anchor`) directly into Q's `<exec_call>`/`<exec_return>` stream with `0` KV re-prefills and Ch 234 replay receipts. | `100%` Ch 234 exact replay across CPU/Metal/CUDA; measurable edit-failure & constraint-task Pass@1 jump on Terminal-Bench. |
| **Q4** | **Local Rank-8 LoRA + Sovereign Cloud Delegation** | Wire local `H2_ROUTING_ONLY` rank-8 LoRA training (`psionic/lib/hybrid-lora.coax`) on Ch 247 redacted `ATIF-v1.8` traces; ship unified opt-in `q.delegate.{antigravity,codex,claude}` + `q.orchestrator.foreman` with local verification & optional `#authority` escalation. | Local rank-8 LoRA clears Ch 274 4-Gate Quarantine on held-out TB 2.0/2.1; end-to-end local Q delegating to & verifying Antigravity/Codex/Claude live in Desktop. |
| **Q5** | **Pylon Mesh & PQ-Signed Autonomous Evolution** | Connect Q's opt-in trace & LoRA pipeline to Pylon W5 DiLoCo (`NIP-PYLON`), Ch 274 Quarantine Optimizer, `openagents.executor-release.v2` PQ-signed shadow-to-promote rollouts, and `BEP 52` Swarm distribution. | Real multi-device Pylon window verified, PQ-signed, quarantined, promoted, and auto-delivered to Desktop Q with zero regressions. |

---

## 9. Open Research Questions (To Drive Next Thinking)

1. **Optimal Quantization-vs-Pass@1 Frontier per Hardware Tier:** On `16 GB` GPUs, where is the exact Pareto knee between `IQ2_XS` routed experts + `IQ4_XS`/`Q4_K` trunk (`1.58 GB/step`) vs. `IQ3_XXS` on multi-file coding accuracy (`Pass@1`), not just perplexity?
2. **Exact Boundary Between Class-E Weights, Native Coax Tools, and Stochastic Reasoning:** Which recurring coding failure modes belong in compiled `exec-vm-v1` weights (zero-cost replayable neural subroutines) versus deterministic Coax Tier-1 tools versus learned Qwen4 reasoning?
3. **Single-Model vs. Local Multi-Model Residency:** On `36 GB` laptops, is total coding quality higher with `Qwen4-35B-A3B` holding the entire wired budget, or reserving `~1–2 GB` for a co-resident `Olmicro` sidecar + `Elephant` router?
4. **Escalation Calibration Without Eroding Local-First Discipline:** What `#authority` escalation policy maximizes `($0.00 local solve rate)` while seamlessly catching the hardest ~15–25% of tasks when a user has Antigravity/Codex/Claude connected?
5. **Bounded Self-Improvement:** How should Agent Q propose, benchmark, ablate, and open candidate PRs against its own `q.*` plugins, Psionic kernels, and rank-8 LoRAs while keeping human sign-off and Ch 274 quarantine unbypassable?
