# Agent Q: Master Specification

**Date:** 2026-12-06 (v2 — Deep Research, Spatiotemporal Plugin Seam & Effect/Coax Boundary Synthesis)  
**Status:** Master Architecture & Implementation Specification (Living Document — **All Phases Q0–Q5 Shipped**)  
**Baseline:** `origin/main` @ `4c47b4784c` (`v1.0.0-rc10+`)  
**Scope:** Full-stack co-design uniting **Coax GPU compilation (`vendor/coax/`)**, **Psionic local Qwen4 inference (`vendor/psionic/`)**, **Tassadar / Percepta compiled exact-computation weights & rank-8 LoRAs**, a **spatiotemporal "everything is a plugin" harness** (`Effect v4` `Layer`/`Scope` + `@opencode/sdk/effect` + `#authority` Coax in `runtime/`), **post-quantum cryptographic & taint hardening**, **sovereign external cloud-agent delegation**, and **continuous empirical hill-climbing** across OpenAgents Desktop, Web, Mobile, CLI, and OpenAgents OS.

> **Honesty & verification discipline (`AGENTS.md`):** Nothing in this specification is qualified merely by writing it down. Every section below explicitly separates **what is shipped and verified on `origin/main` today** from **what Agent Q specifies to build and prove**. No kernel optimization, weight repack, compiled exact core, LoRA adapter, or harness plugin enters Agent Q's default path without passing falsifiable benchmarks and quarantine gates.

---

## Table of Contents

1. [Identity, Thesis & Etymology](#1-identity-thesis--etymology)
2. [Lineage Audit, Seven-Harness Research Synthesis & Postmortem Lessons](#2-lineage-audit-seven-harness-research-synthesis--postmortem-lessons)
3. [Five-Layer Full-Stack Co-Design Architecture](#3-five-layer-full-stack-co-design-architecture)
4. ["Everything Is a Plugin": Spatiotemporal Composability & Capability Seams](#4-everything-is-a-plugin-spatiotemporal-composability--capability-seams)
5. [The Effect v4 vs. Coax Language & Runtime Boundary](#5-the-effect-v4-vs-coax-language--runtime-boundary)
6. [Local-First Default & Sovereign Cloud-Agent Control Plane](#6-local-first-default--sovereign-cloud-agent-control-plane)
7. [Post-Quantum Hardening, Taint Isolation & Sandboxing](#7-post-quantum-hardening-taint-isolation--sandboxing)
8. [Relentless Benchmarking, Judge Channel-Break & Ch 274 Quarantine](#8-relentless-benchmarking-judge-channel-break--ch-274-quarantine)
9. [Phased Implementation Roadmap (Q0 → Q5)](#9-phased-implementation-roadmap-q0--q5)
10. [Open Research Questions & Engineering Theses (Q1–Q10)](#10-open-research-questions--engineering-theses-q1q10)

---

## 1. Identity, Thesis & Etymology

### 1.1 The Local-First Bet

**Agent Q** is a **local-first coding agent**. By default, Q runs **100% locally, 100% offline, and for `$0.00`** directly inside OpenAgents Desktop, powered by **Qwen4** (`Qwen4-35B-A3B` and subsequent Qwen4 family checkpoints) running natively on **Psionic** (our custom ML engine compiled through Coax to Apple Silicon Metal 4 and NVIDIA CUDA).

No API keys, no cloud accounts, no per-token billing, and no network round-trips are required for Q to read codebases, edit files, run tools, verify tests, search past sessions, or execute deterministic compiled subroutines.

When—and only when—a user explicitly connects external cloud agents or models (**Google Antigravity**, **OpenAI Codex**, **Claude Code**, or OpenAgents Cloud), **Agent Q acts as the local-first sovereign commander**: it delegates scoped subtasks to those cloud runtimes, supervises their diffs in isolated git worktrees, verifies their work locally, and optionally harvests redacted winning traces so local Q improves over time.

### 1.2 Full-Stack Co-Design (The NVIDIA / Jensen Principle Applied to Agents)

Most coding agents treat the model as a black-box HTTP endpoint and try to patch around its flaws with ever-longer system prompts. Conversely, most ML engines optimize synthetic throughput benchmarks without knowing how multi-turn coding harnesses actually use KV/recurrent caches, tool grammars, or speculative drafting.

Agent Q applies **Jensen Huang's full-stack co-design philosophy** to local coding intelligence. Because OpenAgents owns **every layer from bare GPU instructions to the user's editor**:

- **Coax Compiler (`vendor/coax/` — `OpenAgentsInc/coax`)** emits our Metal 4 and CUDA compute kernels and checks `#authority` safety policies to zero surviving mutants.
- **Psionic (`vendor/psionic/` — `OpenAgentsInc/psionic`)** owns tensor layouts, quantization, KV/GDN state compression, speculative drafting, prefix snapshots, sampler controls, and compiled weight execution.
- **Tassadar / Percepta (`vendor/psionic/psionic/lib/`)** compiles deterministic computation directly into frozen exact weights and trains compact routing LoRAs around them.
- **Agent Q Harness (`packages/agent/` + `runtime/`)** owns spatiotemporal plugin composition, capability seams, two-tier tool partitioning, compaction projections, and `#authority` safety policies.
- **OpenAgents Desktop, Web, Mobile & OS (`apps/{desktop,web,ios,android,cli,daemon}/` + `BEP 52` Swarm)** owns `@effect/ui` presentation, hardware probing, P2P weight distribution, micro-VM isolation, and cryptographic custody.

**Everything evolves together.** If Q hits a thinking spiral in a coding benchmark, we do not write a 500-word prompt begging the model to stop—we add a deterministic `max_thinking_tokens` cutoff directly in Psionic's decode loop. If tool-call framing busts the KV cache on Turn 2, we fix `chat-encode.coax` to hit `100%` `Snapshot B` reuse. If a regex or patch-anchor problem causes stochastic drift, we compile a Class-E exact weight core and route to it with zero KV re-prefills.

### 1.3 Why "Agent Q"

The name **Q** carries three deliberate homages:

1. **Qwen:** Anchored on local **Qwen4** weights as the flagship open-weight substrate.
2. **Quantum:** Anchored on the **post-quantum cryptographic hardening** already shipped across OpenAgents (`SHRINCS+`, FIPS 205 `SLH-DSA-SHA2-128s`, FIPS 204 `ML-DSA-44`/`ML-DSA-65`, BIP-360 `P2MR`, `X25519 + ML-KEM-768` `pqc_envelope` vaults, and hybrid PQ-signed release manifests).
3. ***Star Trek*'s Q:** A nod to an intelligence that operates one layer above the ordinary rules of the sandbox—capable of inspecting, rewiring, and orchestrating other agents—with an intentional air of quiet foreboding.

---

## 2. Lineage Audit, Seven-Harness Research Synthesis & Postmortem Lessons

### 2.1 Internal OpenAgents Agent Lineage (`origin/main`)

Agent Q unifies proven foundations across the canonical repository layout ([`docs/REPO-MAP.md`](../REPO-MAP.md)) rather than creating another disconnected silo:

| Agent / Subsystem | Canonical Location on `origin/main` | Runtime & Model | Current Status | What Agent Q Inherits / Supersedes |
| :--- | :--- | :--- | :--- | :--- |
| **`oa-worker` Harness (`OpenAgentsEngine`)** | `packages/agent/src/{OpenAgentsEngine,oaWorkerHarnessPlugin}.ts`, `engine/*`, `harness/*`, `plugin/*` | Effect v4 + `@opencode/sdk/effect` + `@opencode/plugin/effect` (`v2.4.3`); Cloud & Local (`Psionic`) | **Active production spine** (`16/16` classic 8-axis suite, `25/25` live probes; Desktop/Web/iOS/Android) | **Direct runtime foundation.** Agent Q decomposes `oaWorkerHarnessPlugin`'s monolithic hooks into discrete, ablatable `q.*` peer plugins and capability seams tuned local-first for Qwen4 + Psionic. |
| **Specialist Subagents & Coordinator** | `packages/agent/src/harness/subagentArchetypes.ts` | `explore`, `past_chat`, `verify`, `worker`, `coordinator` (`FORK_SUBAGENT` KV sharing + git worktrees) | **Shipped** (`#14266`) | **Inherited behind the `q.seam.subagent` activation contract.** Read-only scouts, isolated worktree writers, and clean-room `verify` subagents become composable presets. |
| **Inky** | `runtime/inky/`, [`docs/coder/inky-spec.md`](../coder/inky-spec.md) | Pure Coax native multi-turn harness for `Inkling-2-Mini` (`inkling2_loop` 5:1 SWA physics) | **Active Coax reference** (`10/10` Dev-9 in `170.2 s` vs. Microcoder `4/9`) | **Co-design discipline inherited.** Inky proved that matching prompt/turn physics to exact KV/shortconv hardware beats generic wrappers by `>2×`. Q applies this directly to Qwen4's `GDN + QSA + MoE + PLE` physics. |
| **Coax Agent Runtime & Host** | `runtime/agent/`, `runtime/cloud/`, `apps/daemon/host.coax`, `apps/cli/` | Pure Coax `#authority` policies, `mcworker-wire`, environment broker, `openagents` CLI | **Active native systems core** | **Inherited as Q's Coax authority & host plane** (`permissions`, `git-guard`, `oa-signer` custody, detached host daemon, cloud sandbox bridge). |
| **Microcoder** | `runtime/microcoder/` | Pure Coax single-JSON-blob `next_action` loop + `git-guard.coax` | **Loop deprecated** (`#13978`); `git-guard.coax` **active** | **Loop superseded; `git-guard.coax` retained.** Terminal-Bench failure analyses (`regex-log` thinking spirals, Step-0 blind edits) directly drive Q's sampler caps and Class-E modules. |
| **Olmicro Layer 2 Sidecars & Decision Routers** | `packages/agent/src/sidecars/olmicroLayer2Sidecars.ts`, `vendor/psionic/` (Ch 275–284) | `275M–2.7B` Olmicro 64K hybrids + `Elephant`/`Mammoth` `slot_lm` routers | **Shadow telemetry & CUDA/Metal kernels verified** | **Inherited as opt-in `q.sidecar.olmicro` & `q.router.elephant` plugins** for `$0.00` semantic drift detection, compaction drafting, and escalation gating. |
| **Foreman** | [`docs/coder/foreman-spec.md`](../coder/foreman-spec.md) | Persistent supervisory meta-chat commanding sidebar threads + global kill switch | **Design draft** | **Inherited as opt-in `q.orchestrator.foreman`** atop Q's unified `SubagentActivation` and session query seams. |
| **External Agent Delegates** | `packages/agent/src/delegates/`, `packages/effect-acp/`, [`docs/apps/2026-12-03-antigravity-integration-spec.md`](../apps/2026-12-03-antigravity-integration-spec.md) | `ClaudeDelegateManager`, `AntigravityDelegateManager` (`@openagentsinc/effect-acp` + `agy acp`), Codex CLI/ACP | **Shipped (Claude, Effect ACP) / Active (`agy`, Codex)** | **Inherited as Tier-2 opt-in `q.delegate.*` plugins** (`0` prompt tokens when disabled; local Q commands and locally verifies cloud agents when enabled). |
| **Project Agent & Sarah** | `runtime/project/`, `packages/voice/` | Hosted 1-turn=1-commit repo/doc agent; PQC voice advisory funnel | **Active product surfaces** | **Sibling product personas.** Q reuses Project Agent's atomic 1-turn rollback semantics and Sarah's `@openagentsinc/voice` + PQC libraries without coupling their UX flows. |

### 2.2 Seven-Harness External & Repository Research Synthesis

Before freezing Agent Q's architecture, we audited seven production agent codebases—six reverse-engineered inside this repository plus DeepSeek AI's newly released open-source `deepseek-harness` (`dsh`):

| Source System & Reference | Load-Bearing Mechanisms Adopted into Agent Q | What Agent Q Explicitly Rejects / Replaces |
| :--- | :--- | :--- |
| **DeepSeek Harness (`dsh`)** (`deepseek-ai/deepseek-harness`, Cordis spatiotemporal composability, `arXiv:2608.25512`) | **1. Zero-privileged-core peer plugins:** even the loop driver (`agent-loop`), prompt assembler, compaction, spill policy, PTC, and subagents are peer plugins.<br>**2. Three-role Capability Seams** (`Definition + Provider + Consumer`) sharing one **Execution World** (`fs + subprocess + sandbox + pty + lsp` move together across local/Micro-VM/SSH/cloud).<br>**3. Ordered Profile + Patch Bundles** (`desktop`, `web`, `headless`, `sdk`, `sdk-minimal`, `acp`) inspectable via `--dump-config`.<br>**4. "Model-visible means logged" + Pure Message Projections:** `assistant/attempt` logs aborted/stream-error attempts without polluting `deriveMessages()`; `ObsMask` and `image/offload` register pure projections.<br>**5. Compaction bracket lock** (`compaction/start..end` where a crash leaves a detectable orphan lock) + model-free `toolResultPruner` run *before* LLM summarization.<br>**6. Unified `SubagentActivation`** + strict `agent-message` vs. `subagent-settled` attribution.<br>**7. Sandboxed PTC + Dynamic Workflows** (`tools.*` null-prototype lossless-JSON bindings, orthogonal failure kinds, `WorkflowError.fatal` re-thrown across `parallel`/`pipeline`).<br>**8. Full-stack UI `SlotMap`** (`single \| list \| keyed \| chain` × `root \| session-maybe \| session`). | **Rejects dynamic untyped Cordis fiber/YAML footguns:** `dsh` Postmortem `0001` (`export default` silently stripped `inject`, and reading optional services across a foreign shadow threw at runtime despite 100% unit line coverage) and Postmortem `0002` (`disabled: !!js ...` evaluated to a truthy object, silently disabling all FS tools). Agent Q compiles plugin dependencies statically via **Effect v4 `Layer<ROut, E, RIn>`** and validates overlays via **`Effect.Schema`** (zero `!!js` YAML eval). |
| **Claude Code (`2.1.88`–`2.1.334`)** ([`docs/books/claude-code/`](../books/claude-code/README.md), [`Appendix C`](../books/claude-code/appendix-c-mini-harness-blueprint.md)) | **1. Fail-closed tool defaults** (`isReadOnly: false`, `isConcurrencySafe: false` unless explicitly proven).<br>**2. Cache-stable partitioned tool sorting** (static Tier-1 tools form an immutable prefix; dynamic/MCP tools never interleave alphabetically).<br>**3. Concurrent-read / serial-write batching** with deterministic context-modifier replay.<br>**4. `tool_use`-keyed turn loop** (never trusting `stop_reason` alone) + withheld `max_output_tokens` recovery.<br>**5. Byte-weighted `FileStateCache`** with `isPartialView` staleness guard before `edit`.<br>**6. Bypass-immune `deny > ask > allow` arbitration** (`bypassPermissions` and plugin `allow` hooks never override explicit `deny`/`ask` rules).<br>**7. Root-wired subagent task lifetimes** (preventing orphaned `PPID=1` child processes). | **Rejects 1P Anthropic lock-in & terminal React overhead:** Q runs local-first on Qwen4 + Psionic and uses `@effect/ui` across Desktop/Web/Mobile rather than a custom Ink terminal React reconciler. |
| **Cursor (`3.31.15`)** ([`docs/research/cursor/06`](../research/cursor/06-openagents-takeaways.md), [`07`](../research/cursor/07-wave2-adaptations-and-ablation-learnings.md)) | **1. Two-tier tool partitioning:** `~10` static core tools (`<= 5,000` tokens) + `<dynamic_tool_catalog>` one-liners (`-44.8%` prompt tokens in live OpenAgents ablations).<br>**2. Frozen Turn-0 prefix + tail `<context_delta>`:** mid-session MCP/subagent/env changes append tail `<system-reminder>` blocks (`0` prefix invalidations, `+25.9 pp` cache hit).<br>**3. Static `ack_notification`** for async wakeups (`-26.1%` wall time, eliminates 0-token/invented-work wakeup bugs).<br>**4. Model-tagged `thought_signature` lineage replay** across mid-session model switches.<br>**5. Two-threshold (`0.75` start / `0.92` cutover) speculative background compaction** (`< 50 ms` cutover).<br>**6. Per-canonical-path FIFO `FileOperationLockManager` + `RipwalkTtlCache`**. <br>**7. `<session>/mcps/` disk catalog + Two-Step Smart Mode retry** (returning an inline retry reminder before blocking on a modal dialog).<br>**8. Write-confined coordinator/worker swarms** with `escapeToken` + live **8-category `promptTokenBreakdown`**. | **Rejects 3-way split-brain `state.vscdb` storage & cloud-mandatory indexing:** Q uses a single local SQLite source of truth (`opencode.db`) + local Merkle/SimHash `workspace_map` (`< 600 ms`, zero mandatory cloud code upload). |
| **Claude Desktop (`18.19841.1`)** ([`docs/research/claude-desktop/07`](../research/claude-desktop/07-full-recreation-blueprint-and-openagents-roadmap.md)) | **1. Five least-privilege Electron preloads** (`main`, `quick`, `find`, `artifact`, `mcp-app`, `<= 256 KiB` string-only untrusted bridges).<br>**2. Schema-generated typed IPC** (`$eipc_message$` pattern via `Effect.Schema`).<br>**3. Worker-isolated `pty-host` & `file-index-worker`** + `opacity: 0` anti-flash boot.<br>**4. Zero-SCC chunk graph** (no circular ESM init bugs).<br>**5. Apple `Virtualization.framework` Linux Micro-VM** (`VirtioFS` + unprivileged `gvisor-tap-vsock`).<br>**6. Five kernel Computer-Use refusals** (`secure_input_active`, `user_actively_typing`, foreign-PID occlusion, Space containment, visible `sessionHalo`). | **Rejects cloud-only inference & static `214 MB` `ion-dist.asar` split:** Q ships native local Psionic inference and one unified `@openagentsinc/ui` bundle across Desktop, Web, iOS, and Android. |
| **Conductor (`0.103.0`)** ([`docs/research/conductor/08`](../research/conductor/08-openagents-takeaways-and-agy-roadmap.md)) | **1. Detached sidecar `QuitScope` (`"restart"` vs. `"quit"`) + event outbox:** Electron UI updates reload the window without interrupting active local Q or cloud delegate turns.<br>**2. `LoopbackProviderProxy` (`oa_lbp_*` RAM-only ephemeral tokens):** real API keys/OAuth tokens never enter child `process.env`.<br>**3. Per-repo MCP exclusions & harness tool-name collision filtering**.<br>**4. Out-of-process `frame.processId !== appPage.processId` assertion** for untrusted HTML artifacts.<br>**5. Battle-tested `agy` ACP quirks** (`httpMcp: true`, sanctioned `agy usage --json` 5m quota cache, soft-quota `end_turn` regex, auto-resume timer). | **Rejects primary-runner-only ACP limitation & raw env secret injection:** Q runs ACP delegates on both Plane A (worktree subagents under Q's command) and Plane B (primary session) while keeping secrets strictly in `LoopbackProviderProxy`. |
| **T3Code** ([`docs/research/t3code/07`](../research/t3code/07-openagents-path.md)) | **1. Four-entity domain separation:** Execution Environment ≠ Provider Instance ≠ Native Session Binding ≠ Application Conversation.<br>**2. Honest capability metadata:** explicitly advertise `nativeResume`, `fork`, `rollback`, `activeSteer`, and `structuredOutput`, refusing unsupported operations cleanly rather than faking client switches.<br>**3. Durable command identity + operation-owned outbox** across mobile sleep and network drops.<br>**4. Structured transcript items** (tools, plans, questions, approvals never flattened into raw Markdown strings) + T3-style replay-through-real-orchestration qualification tests. | **Rejects importing a parallel third-party wire vocabulary:** all wire/stored shapes live in `protocols/proto/` + `registry.json` (`wire-check`). |
| **Pine** ([`docs/research/pine/10`](../research/pine/10-openagents-takeaways-and-adaptation-roadmap.md)) | **1. Session `clean` vs. `tainted` permission state:** ingesting untrusted web/MCP/repo text automatically narrows `"Always Allow"` grants on `critical` / `send` capabilities.<br>**2. IPv6-complete SSRF + connect-time DNS-rebinding guard**, `10`-instruction BPF `AF_UNIX` seccomp filter, and git filter/merge-driver neutralization in worktrees.<br>**3. `SlotBook` KV-cache slot affinity** and disk KV paging in Psionic.<br>**4. `/goal` strict Judge Channel Break:** post-turn verifier reasons are shown to the user, *never* injected back into the agent's continuation prompt where the model games the judge rubric.<br>**5. Coalescing SQLite `Bus`** (`debounce`/`throttle` zero-drop batches, weakest-trust inheritance) + zero-trust **P2P WebRTC Desktop↔Mobile pairing**. | **Rejects open TCP relays:** remote Desktop↔Mobile pairing uses Ed25519 challenge-response over P2P WebRTC DataChannels + authenticated OpenAgents signaling. |

### 2.3 Postmortem-Driven Anti-Patterns Explicitly Eliminated

Empirical failures from real OpenAgents coding transcripts ([`docs/research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md`](../research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md) and the Dec 5 `ses_db65ba6b2ffejxCE4ySIIpB5kt` postmortem, Issues `#14373`–`#14375`) establish four non-negotiable harness guardrails for Agent Q:

1. **Permanent Removal of `FireLoop` (`#14373`) & Orthogonal Failure Taxonomy:**
   - **What went wrong:** In session `ses_db65ba6b2ffejxCE4ySIIpB5kt`, `Gemini 4 Carbon` (`6.2 tok/s`) tried 5 times to stream an oversized single-shot `write` tool call across a 300-second HTTP SSE deadline. Each truncated SSE stream threw `"OpenAI Chat stream ended without finish_reason"`, which `@opencode/sdk` recorded against the half-opened `write` tool header (`input: {}`), causing `FireLoopMonitor` to misdiagnose a transport stream cutoff as `3` "repeated identical `write(write)` tool failures" and kill the user's 33-minute turn.
   - **Agent Q's rule:** `FireLoop` is removed from the codebase (`#14373`). Agent Q adopts `deepseek-harness`'s **orthogonal failure taxonomy**: a transport/SSE cutoff (`stream_interrupted`), an abort (`abort`), a budget expiry (`timeout`), a substrate crash (`worker_exit`), and an actual tool execution error (`tool_execution_error`) are **disjoint variants**. Transport/stream cutoffs record an `assistant/attempt` event and never increment tool-failure counters.
2. **Incremental Edit Discipline & Truncated-Stream Steering (`#14374`):**
   - When an LLM output stream truncates mid-tool-JSON (`stream_interrupted` / `incomplete-stream`) or hits `max_output_tokens`, `q.guard.stream-recovery` injects an explicit non-destructive recovery cue: *never re-emit a monolithic multi-hundred-line `write` in a single JSON string; scaffold `<= 150` lines first and append/patch sections incrementally via `edit`*. On hosted SSE routes (`/api/v1/inference`), premature upstream EOF without `finish_reason` MUST emit an explicit `stream_interrupted` SSE error frame plus periodic `: keepalive` comments rather than closing HTTP 200 silently.
3. **Zero High-Entropy IDs in Model-Facing Paths (`#14375`):**
   - **What went wrong:** Naming spilled tool outputs `call_10390297284950717341.txt` forced the LLM to copy 20-digit random integers split across ~7 BPE tokens, causing trailing-digit transpositions (`call_10390297284950725797.txt` → `File not found`).
   - **Agent Q's rule:** Every model-visible handle generated by the harness—spilled tool outputs (`out-0001.txt`), subagent tickets (`sub-01`), checkpoint refs (`chk-01`), and DOM refs (`[ref=e12]`)—MUST use **short, deterministic, low-token sequential identifiers** (`<= 12` ASCII chars, `<= 4` consecutive digits).
4. **Unpack-Once Dev Isolation (`--use-mock-keychain`):**
   - Unpackaged dev instances of OpenAgents Desktop (`!app.isPackaged`) MUST isolate `XDG_CONFIG_HOME` / `userData` and avoid probing macOS Keychain items owned by signed `/Applications/OpenAgents.app`, preventing modal OS Keychain popups during live development and agent E2E verification.

---

## 3. Five-Layer Full-Stack Co-Design Architecture

Agent Q is organized as **five tightly coupled co-design layers** where telemetry, failure modes, and invariants flow both up and down the stack:

```mermaid
flowchart TB
    subgraph L4["Layer 4 — Surfaces, OS & P2P Mesh (apps/{desktop,web,ios,android,cli,daemon} + BEP 52 Swarm)"]
        UI["Unified @effect/ui + SlotMap Registry + 3D Inference HUD (packages/ui, packages/effect-3d)"]
        SWARM["BEP 52 + PirateFace + NIP-PYLON Weight & Module Swarm"]
        OS["Detached Host QuitScope + Sandboxes (openagents-host, Mac Micro-VM, oa-signer, oa-vmm)"]
    end

    subgraph L3["Layer 3 — Agent Q Spatiotemporal Plugin Graph (Effect v4 Layer/Scope + #authority Coax)"]
        SPINE["Q Bootstrap Spine (~400 LOC: Profile Loader, Effect Scope Bus, #authority Bridge, Session Log)"]
        SEAMS["Capability Seams (ExecutionWorld: fs/shell/pty/lsp/sandbox, LLM, Compaction, Subagent, PTC)"]
        P_GUARD["Deterministic Guards (max_thinking_tokens, SingleMessageLoopDetector, StreamRecovery, TaintGate)"]
        P_SIDECAR["Layer 2.5 Local Semantic Sidecars (Olmicro 275M-1.4B + Elephant Router, $0.00)"]
        P_DEL["Opt-In Sovereign Delegates (Antigravity ACP, Codex, Claude SDK, Foreman)"]
    end

    subgraph L2["Layer 2 — Hybrid Weights & Tassadar Exact Cores (vendor/psionic/psionic/lib/)"]
        QWEN["Qwen4-35B-A3B Base Weights (35B total / 3B active MoE, 30L GDN + QSA + PLE)"]
        LORA["Rank-8 H2_ROUTING_ONLY LoRA Adapters (21s local Metal 4 train, hot-swappable)"]
        CLASSE["Frozen Class-E Compiled Weight Cores (exec-vm-v1 / module-v2, O(log t) hull attention)"]
    end

    subgraph L1["Layer 1 — Psionic Inference & Training Engine (vendor/psionic/)"]
        SERVE["psionic-qwen4-serve (Metal 4 / CUDA, kv_q8 / Hadamard q4_0, BF16 GDN, SlotBook)"]
        SPEC["Co-Designed Acceleration (40.9K dvocab Top-2 Tree, Workspace AST Drafter, XML Skip)"]
        SNAP["Prefix Physics (Disk-mmap Snapshot A <120ms, 100% Snapshot B <25ms, <5ms Steer Abort)"]
        SAMP["Deterministic Sampler (max_thinking_tokens cutoff, Ch 53 DFA Tool Grammar)"]
    end

    subgraph L0["Layer 0 — Coax Language, Policy Verifier & GPU Compiler (vendor/coax/)"]
        COAX["Coax Metal 4 & CUDA Emitters + #authority 0-Surviving-Mutant Verifier + Wire Codec Check"]
    end

    UI <--> SPINE
    SWARM --> QWEN
    SWARM --> CLASSE
    OS <--> SEAMS
    SPINE <--> SEAMS
    SPINE <--> P_GUARD
    SPINE <--> P_SIDECAR
    SPINE <--> P_DEL
    SEAMS <--> SERVE
    P_GUARD -. "hard cap & DFA grammar" .-> SAMP
    SEAMS -. "active read/edit spans" .-> SPEC
    SEAMS -. "<exec_call> / <exec_return> (0 KV re-prefill)" .-> CLASSE
    SERVE <--> QWEN
    SERVE <--> LORA
    SERVE <--> SPEC
    SERVE <--> SNAP
    SERVE <--> SAMP
    L1 --> COAX
    L2 --> COAX
```

### 3.1 Layer 0 & Layer 1: Coax + Psionic Qwen4 Physics

Agent Q's primary local substrate is **`Qwen4-35B-A3B`** (35B total / 3B active MoE, 30-layer Gated DeltaNet + QSA + PLE, `256K` default context / `1M` max context), running end-to-end in packaged OpenAgents Desktop and governed by [`docs/desktop/2026-12-04-qwen4-psionic-acceleration-spec.md`](../desktop/2026-12-04-qwen4-psionic-acceleration-spec.md).

| Co-Design Mechanism | Engine Side (`vendor/psionic/` + `vendor/coax/`) | Harness Side (`packages/agent/` + `runtime/`) | Measured / Target Impact |
| :--- | :--- | :--- | :--- |
| **Disk-Mmap `Snapshot A` Boot Prewarm** | Persists static system+tools prefix (`30 MiB` `BF16` GDN + `36.4 MiB` `kv_q8` KV + PLE conv = `~68–100 MiB`) to `~/.openagents/cache/psionic/prefix-<sha256>.bin` | Byte-freezes `[sorted Tier-1 tools] -> [session-start system[]]` per profile; triggers prewarm in `bootAndPrewarm.ts` | Cold Turn-1 TTFT: `5.6–7.3 s` → **`< 120 ms`** |
| **`100%` `Snapshot B` Multi-Turn & `SlotBook` Affinity** | Exact `<think>\n...\n</think>\n\n` framing in `chat-encode.coax` + `SlotBook` multi-slot KV/GDN affinity across parent & subagent turns | Strictly append-only `messages[]`; pure message projections; volatile updates only as tail `<context_delta>` | Turn-2+ tool response TTFT: **`< 25 ms`** |
| **GPU-Only Sampling & `40.9K` `dvocab` Tree** | Lossless Top-2 GPU tree verification (`use_dv = 1`) + 2-stage GPU `top_k <= 64` sparse penalty kernel (`< 25 µs`) | Default coding turns use `temperature = 0.0, repeat_penalty = 1.0` (`0` CPU `248K` `qsort` stalls); escalates penalty only on verified cycle retry | Eliminates `15–25 ms`/step CPU stalls and `4.8×` draft-head fallback |
| **Workspace AST & `O(1)` 3/4-Gram Drafter** | In-server `O(1)` 3/4-gram hash drafter + deterministic XML `<tool_call>` scaffolding skip (`12–22` free tokens/call) | `q.drafter.workspace-ngram` streams active `read`/`edit` file spans directly to Psionic | M5 Max coding spec: **`350–420` tok/s**; RTX 4080: **`520–640` tok/s**; RTX 5090: **`980–1,180` tok/s** |
| **Memory-Tier Adaptive `256K` Context** | Default `kv_q8` (`26 MB/1K`) + `BF16` GDN (`30 MiB`); auto-switches to Walsh-Hadamard `q4_0` KV (`14 MB/1K`) on `<= 16 GB` GPUs + `16 GB` trunk repack (`B_step = 1.58 GB`) | `hardware.ts` & `q.inference.psionic-qwen4` admit full `256K` context and scale spill/pruning thresholds dynamically | `256K` fits in **`15.1 GiB` VRAM** (`16 GB` RTX 4080, `0` PCIe spill) and **`21.1 GiB` wired** (`36 GB` Mac, `0` swap) |
| **Instant `< 5 ms` Mid-Stream Steer Abort** | Checks `send_sse_event() < 0` + non-blocking `MSG_PEEK` every decode step; preserves valid `live_tokens` prefix | Mid-stream user steering cancels Effect fiber & HTTP stream immediately; logs clean `assistant/attempt` | Steer latency: up to `16K` wasted tokens → **`< 5 ms`** |
| **Sampler-Level Hard `max_thinking_tokens`** | *(Phase Q1 target)* When reasoning channel hits budget, deterministically injects `</think>\n\n` and transitions decoder into `<tool_call>` or answer text | `q.guard.thinking-cap` sets task-adaptive & retry-stepped budgets (e.g., `512` normal → `128` retry) | Eliminates unbounded thinking spirals (the #1 Terminal-Bench `regex-log` failure mode) by construction |
| **Constrained Tool-Call Grammar (`Ch 53` DFA)** | *(Phase Q1 target)* Bitmask DFA over Qwen4 XML `<tool_call>` & parameter schemas inside the GPU logits pass | Auto-compiles DFA masks from active Tier-1 + admitted Tier-2 plugin schemas | `0%` malformed tool calls and zero wasted syntax-retry turns |

### 3.2 Layer 2 & Layer 2.5: Tassadar Compiled Exact Cores, Rank-8 LoRAs & Olmicro Sidecars

Agent Q unites OpenAgents' **Tassadar / Percepta ("LLM as a Computer")** program ([`vendor/psionic/psionic/docs/executor-network-master-spec.md`](../../vendor/psionic/psionic/docs/executor-network-master-spec.md), [`exact-computation.md`](../../vendor/psionic/psionic/docs/exact-computation.md)) with **Olmicro Layer 2 semantic sidecars** ([`docs/research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md`](../research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md)):

1. **The W3.2 Falsification Law ([`docs/verification/executor-distill-h1-h3-h5.md`](../verification/executor-distill-h1-h3-h5.md)):** Gradient-trained neural students scored **`0.0%` held-out** on exact multi-step symbolic execution across `4,915,200` Metal 4 tokens (`H1` SFT, `H3` parabolic-init + max-margin, `H5` aux-state + RL). **Agent Q never trains stochastic weights to imitate exact symbolic algorithms.**
2. **The W3.1 Hybrid Breakthrough Law ([`docs/verification/executor-w31-hybrid-exec.md`](../verification/executor-w31-hybrid-exec.md)):** Keeping **compiled exact Class-E `binary64` weight cores frozen and digest-pinned** (`exec-vm-v1` / `module-v2`, parabolic `(2k, -k²)` `O(log t)` Li Chao convex-hull attention + ReLU/ReGLU exact arithmetic) and training **only a compact rank-8 `H2_ROUTING_ONLY` LoRA adapter** (`21.2 s` on M5 Max Metal 4, **`0` KV cache re-prefills** across `<exec_call>`/`<exec_return>`) lifted exact held-out verification from **`22.9%` (`11/48`) to `100.0%` (`48/48`)** with **`0` silent hallucinations** and typed `<exec_refuse>` on out-of-range inputs.
3. **"Agentic npm" Module Registry (`~/.openagents/modules/<sha256>/`):**
   - **Shipped W2.2 Class-E Cores (8):** `oa-exec-diff-verify`, `oa-exec-json-schema`, `oa-exec-dep-sched`, `oa-exec-arith-budget`, `oa-exec-patch-rebase`, `oa-exec-glob-match`, `oa-exec-semver-solve`, `oa-exec-wire-bounds`.
   - **Wave 3 Coding Cores (3):** `oa-exec-regex-nfa` (bounded NFA regex + counterexample synthesis), `oa-exec-conf-lint` (Nginx/YAML/TOML/JSON delimiter validator), and `oa-exec-edit-anchor` (linked `diff-verify → patch-rebase` multi-hunk anchor resolver).
   - **Honesty invariant:** Standalone native Coax CPU code is ~`1,300×` faster for bulk batch loops; Class-E cores exist specifically for **zero-KV-reprefill in-stream neural execution and Ch 234 bit-exact replay receipts**, and every benchmark reports native CPU time beside compiled-weight time.
4. **Layer 2.5 Calibrated Small-Model Sidecars (`Olmicro 275M–1.4B` + `Q-Inkling 103M` + `Elephant`):**
   - Between `#authority` Coax deterministic rules (which cannot see semantic goal drift) and the `35B` primary model (whose KV window should not be polluted by meta-bookkeeping), optional `$0.00` local sidecars handle **goal-drift scoring**, **relevance-ranked observation pruning**, **compaction working-set drafts**, and **taint/escalation classification** (`yesno`/`choice`/`score` with zero `{{` prompt-injection templates).
5. **Layer 1.5 / 2.5 Agentic Pre-Training & `Q-Inkling` Specialist Ladder ([`AGENTIC_PRETRAINING_SPEC.md`](AGENTIC_PRETRAINING_SPEC.md)):**
   - Pre-training from random initialization **exclusively on 32K–64K decontaminated multi-harness + Agent Q trajectories** (`0%` `FineWeb-Edu`, retaining both `resolved=0` and `resolved=1` traces with outcome headers, compile-away **`DualSurface` lexical slice sharing**, and 9-role loss weighting with `C4 = 1.00` closing-delimiter protection) produces working repository coding capability starting at **`22.8M` non-embed (`56.3M` total)** through **`103M`, `341M`, and `905M`** (`SWE-PreTrain`, [`docs/research/swe-pretrain/`](../research/swe-pretrain/README.md)).
   - Rather than competing with W3.1/W3.2 Class-E exact cores, agentic trace pre-training owns the complementary stochastic/copying regime (`79.8%` in-session identifier copying at `0.095` BPB, repo navigation, and `<tool_call>`/`<exec_call>` routing), resolves `Olmicro-275M`'s web-only `base_model_chat_refused` gap ([`baselines/q3-classe-sidecars-receipt.md`](baselines/q3-classe-sidecars-receipt.md)) with trace-native `Judgment` & speculative-drafting sidecars, and confirms that static hashed $n$-gram tables (`ANVIL2` / `Qwen4`'s `20.48B` `per_layer_token_embd`) should stay frozen at 32K+ while dynamic per-session `/v1/workspace-context` drafters carry out-of-prefix file copy-drafting.

---

## 4. "Everything Is a Plugin": Spatiotemporal Composability & Capability Seams

Auditing `deepseek-ai/deepseek-harness` (`dsh` + Cordis, `arXiv:2608.25512`) alongside OpenAgents' Effect v4 runtime (`effect@4.2.0` + `@opencode/sdk/effect` + `@opencode/plugin/effect`) gives Agent Q a deeply principled plugin model: **spatiotemporal composability with compile-time Effect `Layer` guarantees**.

### 4.1 From Cordis to Effect v4 `Layer` + `Scope` (Why Static Algebraic DI Wins)

In `deepseek-harness`, every part of the product—model adapter, tool registry, session log, compaction, PTC, UI slots, and even `agent-loop` itself—is a peer plugin contributing services, typed events, and reversible disposers (`ctx.effect()`) to a shared runtime context. However, because Cordis resolves injections and shadow contexts dynamically at runtime (`vendor/cordis/src/reflect.ts`) and parses `!!js` expressions inside YAML configs, real production failures escaped `100%` unit-test coverage (`dsh` Postmortems `0001` and `0002`).

Agent Q preserves **100% of DeepSeek Harness's architectural modularity** while replacing dynamic proxy reflection with **Effect v4 primitives**:

| Spatiotemporal Concept (`deepseek-harness` / Cordis) | Agent Q Realization (`Effect v4` + `@openagentsinc/agent`) | Concrete Safety Upgrade |
| :--- | :--- | :--- |
| `Service` + `static inject = ['sessions', 'tools']` | `Context.Service<Id, Api>()` + `Layer<ROut, ConfigError, RIn>` | Missing dependencies fail at **`tsc` compile time** (`RIn` mismatch), never at runtime on `session/new` (`dsh` PM-0001 Bug #1). |
| Opportunistic sibling read (`ctx.get('sessionPersistence')`) | `Effect.serviceOption(SessionPersistence)` | Explicit `Option<Api>` in code & types; impossible to crash via foreign shadow ancestor walks (`dsh` PM-0001 Bug #2). |
| Reversible registration (`ctx.effect(() => register(), dispose)`) | `Effect.acquireRelease(register, release)` bound to `Scope` | Structured fiber-safe LIFO teardown across plugin reloads, child subagents, and cancellation races (`Story.explore`). |
| Per-agent scoped overlays (`ScopedLayers<L>` + `ScopeKey`) | Child `Scope.fork` + `FiberRef` / per-session `Layer` overlay | Subagent presets shadow tools, CWD, or model selection in O(1) without mutating global registries or leaking handles on crash. |
| `cordis.patch.yml` + `!!js` config interpolation | Typed `QProfileManifest` + `Effect.Schema` JSON/TS patch overlays | Every profile, bundle, and `--patch` overlay is Schema-decoded before boot; zero truthy-expression `disabled` traps (`dsh` PM-0002). |
| Event dispatch modes (`emit`, `waterfall`, `parallel`, `serial`, `bail`) | Typed `QEventBus` (`PubSub` for `emit`, Effect middleware chain for `waterfall`, `Effect.forEach` for `parallel`/`serial`) | Explicit `@mode` contract per event; observer errors are isolated (`Effect.catchAllCause`) so a broken telemetry listener never aborts a turn. |

### 4.2 The ~400-LOC Q Bootstrap Spine vs. Peer Plugins

There is no `12,000`-line privileged harness monolith. The **Q Bootstrap Spine** (`packages/agent/src/q/spine.ts`) owns **only four minimal responsibilities**:

1. **Profile & Patch Resolver:** Resolves a named profile (`q-desktop`, `q-web`, `q-cli`, `q-headless-eval`, `q-sdk-minimal`, `q-acp-server`), applies ordered bundle patches and `--disable-plugin <id>` overrides, verifies `openagents.executor-release.v2` digests on external bundles, and supports `--dump-composition` to print the exact resolved plugin DAG and token budget.
2. **Scoped `Layer` & Event Lifecycle Runner:** Builds the root Effect `Scope`, mounts enabled `QPlugin` layers in topological dependency order, and exposes per-session child `Scope` creation with deterministic quiescence (`dispose()`).
3. **Unbypassable `#authority` Policy Gate (`inc-4788` Law):** Invokes the Coax `#authority` wall (`deny > ask > allow`, workspace CWD confinement, `clean` vs. `tainted` session state, `git-guard`, no global TCC walks) around every `ExecutionWorld` effect. **No plugin can disable, reorder, or short-circuit this gate.**
4. **Canonical Session Log & Reconstructability Invariant:** Enforces *"Model-visible means logged"*—every prompt section, admitted tool schema, message projection, and failed attempt is reconstructable from `opencode.db` + `.jsonl.zstd` mirrors.

Everything else—including the **Turn/Step Loop Driver (`q.loop.driver`)**, **Prompt Assembler (`q.prompt.assembler`)**, **Compaction (`q.compaction.three-stage`)**, **Tool Spiller (`q.spill.local`)**, **Subagent Manager (`q.subagent.manager`)**, and **Psionic Qwen4 Adapter (`q.inference.psionic-qwen4`)**—is a replaceable, testable peer plugin.

### 4.3 Three-Role Capability Seams & Shared Execution Worlds

Following `deepseek-harness`'s seam discipline, every swappable capability in Agent Q is split into three explicit roles—**Service Definition** (pure interface + `Effect.Schema` types), **Service Provider** (replaceable backend), and **Consumer** (model-facing tool, command, or UI surface):

| Capability Seam (`Context.Service`) | Service Definition | Interchangeable Providers | Primary Consumers |
| :--- | :--- | :--- | :--- |
| **`QExecutionWorld`** *(atomic world seam)* | Coordinated `{ fs, subprocess, pty, lsp, sandbox, worktrees }` | `world.local-host` · `world.macos-microvm` (`Virtualization.framework`) · `world.linux-seccomp` · `world.oa-vmm` (OpenAgents OS) · `world.cloud-boat` · `world.p2p-webrtc` | `q.tools.fs`, `q.tools.shell`, `q.tools.lsp`, `q.tools.worktree`, `q.ptc.node` *(swapping 1 world moves all 5 tools together with zero forks)* |
| **`QLlmRoute`** | Streaming model call + prefix snapshot + grammar/cap controls | `q.inference.psionic-qwen4` (`$0.00` default) · `q.inference.psionic-ergo` · `q.inference.openagents-cloud` · `q.inference.byok` · `q.inference.replay-fixture` | `q.loop.driver`, `q.compaction.three-stage`, `q.session.title` |
| **`QCompactionEngine`** | `compactIfNeeded(pressure \| overflow)`, `compactNow()`, `compactRegion()` | `q.compaction.three-stage` (`toolResultPruner` → `ObsMask` → `0.75/0.92` speculative summary) · `q.compaction.olmicro-draft` | `q.loop.driver`, `/compact` human command |
| **`QSubagentManager`** | Unified `startActivation` (`spawn`, `fork`, `external`) + `sendMessage` | `q.subagent.in-process-spawn` · `q.subagent.in-process-fork` (`ContinuableCreateSpec.seed` data) · `q.delegate.{antigravity,codex,claude}` | `q.tools.subagent`, `q.workflow.script`, `q.orchestrator.foreman` |
| **`QPtcRuntime`** | Sandboxed `run({ program, bindings, cwd, timeoutMs, sandboxPolicy, signal })` | `q.ptc.sandboxed-node` · `q.ptc.coax-script` | `q.tools.execute` (PTC fan-out), `q.workflow.script` (`parallel`/`pipeline` multi-agent scripts) |
| **`QClassEExecutor`** | `<exec_call>`/`<exec_return>` exact `binary64` module runner | `q.exec.psionic-weights` (in-stream GPU/CPU `exec-vm-v1`) · `q.exec.coax-native-verify` (reference parity checker) | `q.loop.driver` mid-stream interceptor, `q.subagent.verify` |

### 4.4 Event Domains, Reconstructable Session Log & Compaction Lock Protocol

Agent Q adopts and tightens `deepseek-harness`'s event-sourced session discipline:

1. **Three Strictly Separated Event Domains:**
   - **Durable `SessionEvent`s:** Persisted facts (`turn/start`, `step/start`, `system/message`, `user/message`, `assistant/message`, `assistant/attempt`, `tool/call`, `tool/result`, `compaction/*`, `image/offload`, `subagent/settled`, `step/end`, `turn/end`).
   - **Live `AgentEvent`s (`waterfall` & `serial`):** In-flight hooks (`agent/pre-step`, `agent/request`, `llm/stream`, `tools/pre-execute`, `tools/post-execute`, and serial `agent/turn-stopping`). Waterfall listeners receive `(payload, next)` around-middleware.
   - **Observe-Only Data Snapshots (`emit`):** `workflow/*`, `subagent/*`, and HUD telemetry emit **defensively cloned data snapshots**—never live `Agent` or `WorkflowRun` handles—so observers cannot accidentally call `cancel()`/`dispose()` or mutate shared state.
2. **`assistant/message` vs. `assistant/attempt`:**
   - Only settled model turns become `assistant/message` nodes in `deriveMessages()`. Cancelled turns, retried 429/5xx calls, and mid-stream SSE cutoffs (`stream_interrupted`, `#14374`) settle as log-only `assistant/attempt` records—preserving full forensic auditability and token accounting without polluting future LLM context or triggering false tool-failure streaks.
3. **Pure Message Projections (Zero Destructive History Mutation):**
   - Plugins that mask old tool outputs (`ObsMask`), offload inline images (`image/offload`), or prune verbose logs register **pure projection functions** over immutable log events, preserving `100%` `Snapshot B` prefix stability up to the projection boundary and allowing exact replay.
4. **Crash-Safe Compaction Bracket + Pre-Summary `toolResultPruner`:**
   - Compaction writes `compaction/start` *first*, runs **model-free `toolResultPruner`** (`tokenMeter` re-checks pressure; if deterministic pruning drops tokens below threshold, compaction succeeds in `< 5 ms` with **zero LLM calls**!), otherwise runs speculative summarization (`0.75` start / `0.92` persist), validates `toolPairingBalancedBefore/After` on positional surface spans (`shadowedSeqs`), commits `compaction/summary` + replacement `user/message` (`compactCheckpointSource`), and writes `compaction/end` *last* so a mid-crash leaves an explicit orphaned lock rather than silent corruption.
5. **Distinct Subagent Settlement Attribution (`agent-message` vs. `subagent-settled`):**
   - Words authored by a child agent carry `source: { kind: "agent-message", senderSessionId }`; lifecycle outcomes reported by the runtime carry `source: { kind: "subagent-settled", form: "notice" }` so transcripts and distillation pipelines never attribute harness error strings to the model.

### 4.5 Canonical `q.*` Plugin Taxonomy & Full-Stack `@effect/ui` Slots

Every capability in Agent Q declares its **tier** (`Core`, `Tier 1` static `<= 5,000` combined tokens, `Tier 2` zero-idle-token `<dynamic_tool_catalog>`, or `Opt-In`), **safety predicates** (`isReadOnly: false`, `isConcurrencySafe: false` default), **ablation flag** (`--disable-plugin <id>`), and **optional UI slot registrations**:

| Category | Plugin ID | Tier | Responsibility |
| :--- | :--- | :---: | :--- |
| **Loop & Prompt Spine** | `q.loop.driver` | Core | `tool_use`-keyed step/turn state machine, concurrent-read / serial-write batching, `< 5 ms` steer preemption |
| | `q.prompt.assembler` | Core | Partition-sorted `[Tier-1 tools] -> [frozen system[]] -> [messages[]] -> [tail <context_delta>]` + 8-bucket `promptTokenBreakdown` |
| **Local Inference & Drafters** | `q.inference.psionic-qwen4` | Core | Local `psionic-qwen4-serve` lifecycle, `Snapshot A/B`, `SlotBook` affinity, `$0.00` default |
| | `q.drafter.workspace-ngram` | Core | Streams active `read`/`edit` buffers into Psionic's `O(1)` 3/4-gram drafter + XML `<tool_call>` skip |
| | `q.sidecar.olmicro` | Opt-In | Local `275M–1.4B` Olmicro sidecars (goal-drift check, observation ranking, compaction working-set draft) |
| **Exact Weight Cores** | `q.exec.class-e-router` | Core | `<exec_call>`/`<exec_return>` router to `~/.openagents/modules/` with Ch 234 LE32 SHA-256 receipts (`0` KV re-prefill) |
| | `q.exec.{diff-verify,regex-nfa,conf-lint,edit-anchor,arith-budget}` | Tier 2 / Inline | Digest-pinned frozen Class-E `binary64` modules ("Agentic npm") |
| **Core Coding Tools** | `q.tools.fs` | Tier 1 | `read` (`Infinity` spill opt-out), `edit`, `write`, `glob`, `grep` + FIFO `FileOperationLockManager` + `RipwalkTtlCache` + `FileStateCache` |
| | `q.tools.shell` | Tier 1 | AST-guarded `shell` (`bash` canonicalized alias, never duplicate schema), mandatory timeouts, `ShellOutputWatchdog` |
| | `q.tools.wakeup-ack` | Tier 1 | Zero-arg `ack_notification` for quiet termination of no-op async wakeups (`#14251`) |
| | `q.tools.dynamic-gateway` | Tier 1 | `get_dynamic_tools` + `call_dynamic_tool` (omitted on `<= 32K` micro-profiles; enabled on `256K` Qwen4) |
| **Dynamic Capabilities** | `q.tools.lsp` | Tier 2 | Lazy `diagnostics`, `definition`, `references`, `symbols` (TS + `coax` compiler daemon bridge) |
| | `q.tools.workspace-map` | Tier 2 | On-demand `< 600 ms` Merkle + 256-bit SimHash architectural landmark map (never Turn-0 prompt bloat) |
| | `q.tools.mcp` | Tier 2 | Per-repo filtered MCP client + `<session>/mcps/` disk catalog + Two-Step Smart Mode approval retry |
| | `q.tools.worktree` | Tier 2 | APFS CoW / git worktree lifecycle with neutralized git filters/hooks (`pine` hardening) |
| | `q.ptc.workflow` | Opt-In | Sandboxed PTC `execute` (`tools.*` lossless JSON) + dynamic multi-agent `workflow` scripts (`WorkflowError.fatal`) |
| **Memory, Spill & Compaction** | `q.spill.local` | Core | Short sequential `out-0001.txt` tool-output spills (`#14375`) + `50 MiB` LRU quota |
| | `q.compaction.three-stage` | Core | `toolResultPruner` → break-even `ObsMask` → `0.75/0.92` speculative compaction with crash-safe `compaction/*` lock |
| | `q.memory.verified-ledger` & `q.memory.fts5` | Tier 2 | Gitleaks-scanned hash-chained memory + SQLite FTS5 `search_conversations` over `.jsonl` mirrors |
| **Deterministic Guards** | `q.guard.thinking-cap` | Core | Sampler-level hard `max_thinking_tokens` + retry budget step-down |
| | `q.guard.stream-and-loop` | Core | `SingleMessageLoopDetector` SSE abort, truncated-stream incremental-edit recovery (`#14374`), `FaithCheck` exit-code grounding *(replaces deleted `FireLoop` `#14373`)* |
| | `q.guard.taint-and-ssrf` | Core | Session `clean`→`tainted` grant narrowing (`pine`) + IPv6/DNS-rebinding SSRF wall |
| **Subagents & Sovereign Delegation** | `q.subagent.specialists` | Tier 2 | `explore`, `past_chat`, `verify`, `worker` (`FORK_SUBAGENT` KV+GDN prefix sharing + isolated worktrees) |
| | `q.orchestrator.foreman` | Opt-In | Cross-session supervisor, write-confined grind-swarms (`escapeToken`), global kill switch |
| | `q.delegate.{antigravity,codex,claude}` | Opt-In | Sovereign external delegation (`@openagentsinc/effect-acp`, Codex, Claude SDK) behind `LoopbackProviderProxy` |
| **Security & UI Slots** | `q.security.pq-verify` | Core | Hybrid `executor-release.v2` (`BIP-340 + SLH-DSA / ML-DSA`) + `sealed-file.v2` (`X25519 + ML-KEM-768`) |
| | `q.ui.slots` | Surface | Typed `@effect/ui` `SlotMap` (`conversation.header.actions`, `composer.controls`, `tool.call.view`, `sidebar.right.tab`, `hud.telemetry`) |

---

## 5. The Effect v4 vs. Coax Language & Runtime Boundary

A central architectural question for Agent Q is **where Effect v4 (TypeScript) ends and where Coax begins**, and how the two languages compose without duplication, FFI friction, or split-brain drift.

### 5.1 The Core Principle (`AGENTS.md` `#14260`, `#14277`)

OpenAgents is neither a pure-TypeScript wrapper around cloud APIs (which cannot own GPU kernels, compiled `binary64` weights, or 0-mutant `#authority` crypto/policy proofs) nor a pure-Coax UI monolith (which retired legacy Coax desktop/mobile UI shells in `#14260`/`#14277`).

Instead, **each language owns the exact computational regime it was built for**:

- **Coax (`vendor/coax/`, `vendor/psionic/`, `runtime/`, `protocols/`, `apps/{cli,daemon}/`) owns the *Physics, Silicon, Proofs & Custody Plane*:** deterministic native binaries, Metal 4 & CUDA GPU kernels, `psionic-qwen4-serve`, Tassadar `exec-vm-v1` compiled weight cores, `#authority` policies mutated to **`0` surviving mutants**, post-quantum cryptography (`SHRINCS+`, `SLH-DSA`, `ML-DSA`, `ML-KEM`), Bitcoin/Spark/Nostr protocols, and `BEP 52` / `NIP-PYLON` P2P networking.
- **Effect v4 TypeScript (`packages/@openagentsinc/{shared,ui,agent,voice,effect-acp,effect-3d}`, `apps/{desktop,web,ios,android}/`) owns the *Spatiotemporal Composition, Orchestration, Streaming I/O & Product UI Plane*:** compile-time `Layer`/`Scope` plugin assembly, fiber-safe concurrent turn/tool/subagent orchestration, SQLite (`opencode.db`) + Convex live sync projections, multi-wire provider/ACP/MCP bridges, and one unified `@effect/ui` component system across Desktop, Web, iOS (`Generated/WebUI/` with zero `.wasm`), and Android.

### 5.2 The Five-Question Placement Rule

Before writing any new Agent Q module, apply these five questions in order:

1. **Does it touch GPU compute, tensor/KV/GDN layouts, tokenizers, sampler logits/DFA masks, LoRA gradients, or `exec-vm-v1` weight execution?**
   → **100% Coax** in `vendor/psionic/` (compiled by `vendor/coax/`). Never write tokenizers, KV compressors, or matrix/sampler loops in TypeScript or Python.
2. **Is it a safety, sandbox-admission, taint-escalation, money/credit, cryptographic, post-quantum signature, or quarantine-promotion invariant where a single logic bug compromises custody or security?**
   → **100% `#authority` Coax** in `runtime/{agent,microcoder,cloud,pay,tbench}/` or `protocols/`, verified with `./vendor/coax/coax/bin/coax mutate FILE --changed origin/main` to **zero surviving mutants**. Effect TS *calls* the Coax policy verdict; it never re-implements a divergent copy.
3. **Must it ship as a zero-Node standalone native daemon, OS service, or CLI (`openagents` CLI, `openagents-host`, `oa-signer`, `oa-vmm`, headless `ios-app.coax`)?**
   → **100% Coax** in `apps/{cli,daemon}/` or `runtime/`.
4. **Is it product UI, `SlotMap` view composition, plugin `Layer`/`Scope` wiring, multi-step async tool/subagent/PTC orchestration, ACP/MCP client protocol handling, or SQLite/Convex session state projection?**
   → **100% Effect v4 TypeScript** under `@openagentsinc/*` (`packages/` + `apps/{desktop,web}/`). Never build parallel Coax UI shells (`AGENTS.md`: zero Coax frontend UI in this repo).
5. **Is it a stored record, IPC envelope, or network message crossing between Effect TS and Coax?**
   → **Defined once in `protocols/proto/` + `protocols/proto/registry.json`**, verified on the Coax side by `./vendor/coax/coax/web/tool.sh wire-check` and decoded on the TypeScript side by `Effect.Schema`.

### 5.3 Subsystem-by-Subsystem Ownership Matrix

| Subsystem | Canonical Repo Path | Owner | Why This Language Owns It | Forbidden Anti-Pattern |
| :--- | :--- | :---: | :--- | :--- |
| **GPU Kernels & DFA Bitmasks** | `vendor/coax/`, `vendor/psionic/psionic/` | **Coax** | Direct Metal 4 / CUDA PTX emission, bounds hoisting, zero host-language overhead | Hand-written CUDA/Metal outside Coax or JS sampler hacks |
| **Local Qwen4 / Olmicro / Ergo Serving** | `vendor/psionic/` (`psionic-qwen4-serve`) | **Coax (C11/Coax)** | Mmap `Snapshot A`, `BF16` GDN, `kv_q8`/`q4_0` KV, `< 5 ms` `MSG_PEEK` abort | Wrapping Python `vLLM`/`llama.cpp` in Desktop |
| **Class-E Exact Cores & Ch 234 Replay** | `vendor/psionic/psionic/lib/` | **Coax** | Bit-exact IEEE-754 `binary64` reproducibility across CPU/Metal/CUDA | Approximating exact cores in JS floats or SFT weights |
| **`#authority` Safety, Git & Taint Policies** | `runtime/agent/`, `runtime/microcoder/git-guard.coax`, `runtime/tbench/` | **`#authority` Coax** | Exhaustive `#test`/`#forall` + `0`-surviving-mutant guarantee | Re-coding `git-guard` or quarantine promotion math solely in TS |
| **PQC, Nostr, Bitcoin/Spark & BEP 52 Swarm** | `protocols/{bitcoin,nostr,proto}/`, `runtime/pay/` | **Coax** | Constant-time/verified `SHRINCS+`, `SLH-DSA`, `ML-DSA`, `ML-KEM`, `NIP-PYLON` | Third-party npm crypto for custody or v1 UI `sats` leaks |
| **CLI & Detached Host Daemon** | `apps/cli/`, `apps/daemon/host.coax` | **Coax** | Instant cold start, tiny RSS, survives Electron restarts (`QuitScope`) | Requiring Electron to run headless `openagents` CLI |
| **Q Plugin Graph, Seams & Turn Driver** | `packages/agent/src/q/` | **Effect v4 TS** | Static `Layer<ROut,E,RIn>` DI, `Scope` lifecycles, fiber cancellation, `@opencode/sdk/effect` | Dynamic untyped proxy DI (`Cordis` shadow traps) or 10K-LOC single file |
| **Coding Tools, LSP, MCP & PTC** | `packages/agent/src/{plugin,mcp,lsp*}/` | **Effect v4 TS** (+ Coax `git-guard`) | Rich Node/Effect ecosystem (`@openagentsinc/effect-acp`, MCP 2026, AST/TS LSP) | Bypassing `QExecutionWorld` or `#authority` pre-exec check |
| **External Cloud Delegates (`agy`, Codex, Claude)** | `packages/agent/src/delegates/`, `packages/effect-acp/` | **Effect v4 TS** | Typed ACP v1/v2 streams, `LoopbackProviderProxy`, OAuth/quota timers | Leaking raw API keys into child `process.env` |
| **Desktop, Web, iOS & Android UI** | `packages/ui/`, `packages/effect-3d/`, `apps/{desktop,web,ios,android}/` | **Effect v4 TS** (`@effect/ui`) | Single shared reactive UI + `Story.explore` concurrency tests + 3D HUD | React/third-party UI bloat or legacy Coax UI shells |

### 5.4 The Four Typed Interop Seams Connecting Effect v4 and Coax

Effect v4 and Coax never share mutable in-process heaps or brittle Node C++ N-API addons (`AGENTS.md`: zero native Node GPU addons). They communicate strictly across **four clean, typed, crash-isolated seams**:

```mermaid
flowchart LR
    subgraph EffectPlane["Effect v4 TypeScript Plane (packages/agent, packages/ui, apps/desktop, apps/web)"]
        UI["@effect/ui + SlotMap"]
        Q["Agent Q Plugin Graph (Layer + Scope)"]
    end

    subgraph CoaxPlane["Coax Native Plane (vendor/psionic, vendor/coax, runtime/, apps/daemon)"]
        PSI["psionic-qwen4-serve (Metal 4 / CUDA)"]
        EXEC["Class-E Weight Cores (exec-vm-v1)"]
        AUTH["#authority Policy & PQC Verifier (runtime/ + oa-signer)"]
        HOST["openagents-host Daemon & BEP 52 Swarm"]
    end

    UI <-->|"Effect Schema IPC"| Q
    Q <-->|"Seam 1: Loopback HTTP/UDS SSE\n(OpenAI+Qwen4 wire, <5ms socket abort,\nactive workspace drafter spans)"| PSI
    PSI <-->|"Seam 2: In-Stream <exec_call>/<exec_return>\n(0 KV re-prefill + Ch 234 SHA-256 receipt)"| EXEC
    Q <-->|"Seam 3: Framed JSON/Protobuf over UDS/stdio\n(#authority allow/ask/deny + PQC verify)"| AUTH
    Q <-->|"Seam 4: Registry-Checked Wire (protocols/proto/registry.json)\nQuitScope session survival + Swarm weight staging"| HOST
```

1. **Seam 1 — Inference & Drafter Loopback (`Q ↔ psionic-qwen4-serve`):** Loopback `127.0.0.1` / `AF_UNIX` HTTP+SSE speaking OpenAI-compatible Chat Completions extended with typed Qwen4 controls (`max_thinking_tokens`, `dfa_tool_grammar`, `snapshot_a_key`, `workspace_draft_spans`, `active_lora_id`). Closing or aborting the Effect `HttpClient` fiber immediately triggers Psionic's `< 5 ms` `MSG_PEEK` decode stop.
2. **Seam 2 — Zero-Reprefill Exact Weight Execution (`psionic-qwen4-serve ↔ Class-E Cores`):** When Qwen4 emits `<exec_call module="oa-exec-diff-verify">...</exec_call>`, Psionic intercepts the span *inside* the native server process, executes the digest-pinned `exec-vm-v1` weights in `binary64`, appends `<exec_return receipt="sha256:...">...</exec_return>` directly into the active KV/GDN slot (`0` HTTP round-trips, `0` KV re-prefills), and emits a structured telemetry event to Effect.
3. **Seam 3 — `#authority` Policy & Post-Quantum Custody Bridge (`Q ↔ runtime/ / oa-signer`):** Before executing mutating shell commands, mounting external plugin/LoRA/Class-E bundles, or escalating a session to cloud delegates, Effect calls the Coax `#authority` verifier over framed `AF_UNIX`/stdio (or WASM reactor in pure-cloud serverless contexts per [`docs/effect/full-architecture.md`](../effect/full-architecture.md)), receiving a deterministic `{ decision: "allow" | "ask" | "deny", taintNext, reason }` verdict backed by `0`-mutant Coax proofs.
4. **Seam 4 — Detached Host `QuitScope` & `protocols/proto/registry.json` (`Desktop/Web/Mobile ↔ openagents-host`):** All persisted events, Pylon training windows, and remote Desktop↔Mobile sync frames are registered in `protocols/proto/registry.json` (`wire-check`), allowing Electron UI restarts (`QuitScope: "restart"`) and mobile reconnects to reattach to live turns with zero lost tokens.

---

## 6. Local-First Default & Sovereign Cloud-Agent Control Plane

Agent Q enforces a strict two-tier operating model so local sovereignty is never compromised:

```mermaid
flowchart LR
    USER["User in OpenAgents Desktop / CLI"] --> Q["Agent Q (Local Psionic Qwen4-35B-A3B · $0.00 · Offline)"]
    Q --> LOCAL["Local Seams: fs, shell, lsp, Class-E Exact Cores, Local Worktree Subagents"]
    Q -. "User-Granted Delegation Only\n(/agy, /codex, /claude or clean-taint #authority escalation)" .-> DEL["External Cloud Delegates\n(behind LoopbackProviderProxy)"]
    DEL --> AGY["Antigravity (agy acp --stdio)"]
    DEL --> CDX["Codex (CLI / ACP)"]
    DEL --> CLD["Claude Code (Agent SDK)"]
    DEL -. "Isolated Worktree Diffs + Artifacts" .-> VER["Q Local Verify Preset + Class-E diff-verify"]
    VER -. "Opt-In Ch 247 Redacted ATIF-v1.8 Trace" .-> LORA["Local Rank-8 LoRA Improvement Loop"]
```

### 6.1 Tier 0 — Sovereign Local-Only Mode (Default)

- **Zero external dependencies:** Works immediately after downloading Qwen4 weights (via `BEP 52` P2P Swarm / PirateFace / Hugging Face) — or even before weights finish downloading via the instant loopback `agent-q` scaffold mode.
- **Zero cost (`$0.00`):** Unlimited local turns, worktree subagents, compaction, Olmicro sidecars, and Class-E exact verification.
- **Air-gap clean:** With no cloud delegates enabled, `q.delegate.*` plugins remain unmounted (`0` tokens in prompt) and zero outbound inference requests are made.

### 6.2 Tier 1 — Sovereign Cloud Delegation (Opt-In)

When the user explicitly configures an external runtime (Antigravity, Codex, Claude Code, or BYOK/OpenAgents Cloud models):

1. **Direct user command:** User invokes `/agy`, `/codex`, `/claude`, or instructs Q: *"Have Antigravity refactor this subsystem in a worktree while you write the property tests locally."*
2. **Taint-aware `#authority` escalation:** If enabled by the user, Q starts every task locally (`$0.00`) and escalates to a connected cloud delegate **only** when (a) a deterministic Coax `#authority` trigger fires (e.g., `2×` consecutive `max_thinking_tokens` hits or `3×` stuck identical non-zero test exit code) **and** (b) the session is `clean` (or the user explicitly approves sending `tainted` untrusted external content out-of-machine). Q passes its already-gathered Step-0 orientation, target files, and failing check output so zero exploration is repeated.
3. **Secret isolation (`LoopbackProviderProxy`):** Delegated child processes receive ephemeral in-memory `oa_lbp_*` loopback tokens (`conductor` / OpenAgents sandbox pattern)—raw `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` / OAuth refresh tokens never enter child `process.env`.
4. **Local verification supremacy:** Every patch produced by an external cloud delegate runs in an isolated git worktree (`neutral()` git filters/hooks) and is verified locally by Q's `verify` subagent + `oa-exec-diff-verify` before Q merges or reports success.
5. **Closing the local loop:** On opt-in sessions, winning cloud trajectories (secret-redacted via gitleaks and held-out checked via Ch 247) feed Q's local rank-8 `H2_ROUTING_ONLY` LoRA training pipeline so Q steadily absorbs frontier problem-solving patterns into its `$0.00` local weights.

---

## 7. Post-Quantum Hardening, Taint Isolation & Sandboxing

Agent Q operationalizes OpenAgents' shipped post-quantum stack ([`docs/protocol/2026-12-04-post-quantum-bitcoin-master-spec.md`](../protocol/2026-12-04-post-quantum-bitcoin-master-spec.md)) alongside the host-isolation rules from our Claude Desktop, Conductor, and Pine audits:

1. **Post-Quantum Signed Artifacts (`openagents.executor-release.v2`):** Every promoted Qwen4 repack manifest, rank-8 LoRA adapter, Class-E compiled weight module, and external `q.*` plugin bundle is verified via dual **`BIP-340 + SLH-DSA-SHA2-128s / ML-DSA-65`** signatures with `ER_POLICY_REQUIRE_HYBRID_V2` downgrade refusal.
2. **Harvest-Now-Decrypt-Later (HNDL) Closure (`openagents.sealed-file.v2`):** Local encrypted memories, session archives, and private replay witnesses use **`hybrid-x25519-mlkem768-xchacha20poly1305`** (`pqc_envelope`) with chunk-index AAD binding, refusing classical `secp256k1` NIP-44 downgrades by default.
3. **Dynamic Session Taint Tracking (`clean` → `tainted`):** When a session reads untrusted external inputs (`webfetch`, `websearch`, unverified 3P MCP payloads, or untrusted cloned repos), `q.guard.taint-and-ssrf` transitions the session to `tainted`, automatically narrowing `"Always Allow"` grants on `critical` (shell mutation, credential reads) and `send` (outbound network / cloud delegation) capabilities back to explicit `ask`.
4. **Hardware-Isolated Execution Worlds & Preload Containment:**
   - **OpenAgents OS:** Signing and capability proofs stay in `oa-signer` over `AF_UNIX`; autonomous runs execute inside `oa-vmm`.
   - **macOS & Linux Desktop:** Untrusted repos and overnight `/goal` runs target `world.macos-microvm` (`Virtualization.framework` + `VirtioFS` + unprivileged `gvisor-tap-vsock`) or `world.linux-seccomp` (Landlock + `10`-instruction BPF `AF_UNIX` filter, reporting partial Landlock enforcement honestly per `dsh` Postmortem `0004`).
   - **Electron Renderer Isolation:** Five least-privilege preloads + `frame.processId !== appPage.processId` assertion for untrusted `oa-artifact://` and `oa-mcp-app://` frames.
5. **Product UI Invariant (`AGENTS.md`):** OpenAgents v1.0 UI displays **USD credits only** (local Q displays `$0.00`). Post-quantum custody and Bitcoin/Spark Pylon settlement remain strictly in `protocols/` and `runtime/pay/`.

---

## 8. Relentless Benchmarking, Judge Channel-Break & Ch 274 Quarantine

Agent Q operates under a **closed-loop empirical hill-climbing discipline**. Every kernel, repack, Class-E module, rank-8 LoRA, and `q.*` plugin is tested through **real boot/loader paths** (preventing `dsh` Postmortem `0001`/`0002` hand-mounted test blind spots) and gated by **Ch 274 4-Gate Quarantine**.

### 8.1 The Five-Axis Benchmark Battery

| Axis | Suite / Harness | Primary Metrics | Target / Guardrail |
| :--- | :--- | :--- | :--- |
| **1. Silicon & Serving Physics** | Psionic Qwen4 Bench (`psionic#1173`–`#1177`) | `T=1` decode tok/s, coding spec tok/s, `pp4096` prefill tok/s, cold mmap TTFT, warm `Snapshot B` TTFT, `256K` VRAM/RAM, steer abort ms | M5 Max `195–210` / `350–420` tok/s; RTX 4080 `285–315` / `520–640` tok/s (`15.1 GiB` @ `256K`); `< 120 ms` cold / `< 25 ms` warm TTFT; `< 5 ms` steer |
| **2. Profile Loader & Plugin Ablations** | `evals/paper-lab/` + Real Profile E2E (`--profile q-desktop`, `--disable-plugin <id>`) | Leave-one-out `Pass@1`, `effectiveCostTokens`, `wallMs` per plugin; semantic assertion of zero `UNKNOWN_TOOL` in snapshots (`dsh` PM-0002) | Every default-on `q.*` plugin must beat `no_<plugin>` on held-out probes and boot through the real `QProfileManifest` loader |
| **3. Live Container Coding** | `evals/terminal-bench/` + `/tbench` (`TB 4.1 v4.1.0` & `TB 2.0` via [`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](TERMINAL_BENCH_HILLCLIMBING_SPEC.md) & [`splits/tb41-splits.json`](splits/tb41-splits.json)) | Train (`tb41_dev`) vs. blind `tb41_confirm` (`15 × 3`) & `tb41_vault` (`12`) `Pass@1` (strict Ch 247 exposure ledger), wall time, turn count, `$0.00` local vs. frontier cloud (`Antigravity`, `Codex`, `Claude`) | Beat baseline Q champion above `2σ` noise floor on blind `tb41_confirm` split; steadily close gap to frontier cloud at `$0.00` |
| **4. Exact Computation & `#authority` Proofs** | Psionic Ch 230 / Ch 234 / Ch 239–241 + `coax mutate` | `100%` LE32 SHA-256 bit-exact replay across CPU/Metal/CUDA, `0` silent hallucinations, typed `<exec_refuse>`, CPU speed alongside weight speed | `100.0%` exact replay; **`0` surviving `#authority` mutants** |
| **5. Real Workflow, Concurrency & Regression** | `evals/session-history/` + Effect `Story.explore` + T3 Orchestration Replay | Compaction recall, `FaithCheck` grounding, steer/cancel/reconnect races, lost-ack outbox replay, Judge Channel-Break integrity | `0` regressions on 8-axis, `Story.explore` race checks, and real packaged `/Applications/OpenAgents.app` smoke |

### 8.2 `/goal` Judge Channel-Break Law (`pine` Invariant)

When Agent Q runs in autonomous `/goal` or multi-round benchmark verification mode, any post-turn completion judge (`GoalVerifier` / `q.subagent.verify`) MUST enforce a **strict channel break**:
- If verification fails via deterministic command output (compiler error, failing test assertion), the **objective command output** returns to Q.
- Subjective LLM-judge rubric commentary is displayed **only to the human UI / eval ledger**—never injected verbatim into Q's continuation prompt, preventing reward-hacking and rubric-gaming loops.

### 8.3 Ch 274 4-Gate Quarantine Promotion Law

No candidate change (kernel, repack, LoRA, Class-E module, or plugin) promotes to Q's canonical champion unless it clears all four gates (`vendor/psionic/psionic/lib/peer/quarantine-opt.coax` + `#authority runtime/tbench/policy.coax`):

1. **Gate 1 (`decision-v1`):** Held-out coding `Pass@1` improvement exceeds the **`2σ` bootstrap noise floor** (`noise.coax`) with zero contamination in the Ch 247 exposure ledger.
2. **Gate 2 (`probability-v2` — `q-agentic-eval` & Calibration):** Non-regressing `Prediction Calibration (%)` (`Predict-Before-Verify`), QSA top-512 block overlap (`>= 99.5%`), and **zero-rollout `q-agentic-eval` fidelity** ([`AGENTIC_PRETRAINING_SPEC.md`](AGENTIC_PRETRAINING_SPEC.md) §2: **`AgenticPPL` `obsgain-easy` 2-bit cap**, UTF-8 **`AgenticBPB`**, **`c2_bpb_full` (`Tool args + 0.1 thinking` BPB)** within `< 0.003` BPB, `KL < 0.0015`, and closing-delimiter log-odds shift `Δlog_odds_close >= -0.15 nats` for L1/L2.5/L4 pre-train, mid-train, LoRA, and quantization changes — replacing raw full-trajectory `ΔPPL`, which correlates $\rho = -0.88$ with `Terminal-Bench` due to noisy terminal stdout, while never using teacher-forced BPB alone to reject RLVR/`GSPO` gains).
3. **Gate 3 (`Ch 234 Exactness`):** `100%` bit-exact replay on all linked Class-E modules and `100%` typed `<exec_refuse>` on out-of-range tamper fixtures.
4. **Gate 4 (`ext-eval-v2` Envelope):** Meets latency, TTFT, and VRAM/RAM ceilings across all three reference hardware tiers (`16 GB` CUDA GPU, `36 GB` Apple Silicon laptop, `128 GB` Apple Silicon workstation).

Any failed candidate is quarantined with its full receipt and atomic rollback (`qo_rollback`)—never silently merged.

---

## 9. Phased Implementation Roadmap (Q0 → Q6)

| Phase | Name | Concrete Deliverables | Verification / Exit Gate |
| :--- | :--- | :--- | :--- |
| **Q0** | **Charter, Scaffold & Baseline Ledger** *(Shipped)* | Landed v2 `docs/agent-q/MASTER_SPEC.md` & [`symbolic-reasoning-lessons.md`](symbolic-reasoning-lessons.md); removed legacy `FireLoop` (`#14373`) & shipped stream/spill fixes (`#14374`, `#14375`); landed `openagents.provider.agent-q` Desktop/Web/Engine vertical slice (`ModelPicker` OpenAgents diamond mark, `$0.00` badge, zero-auth local loopback, unpackaged dev Keychain suppression); recorded pinned `Qwen4-35B-A3B` baseline ledger ([`baselines/q0-baseline-ledger.md`](baselines/q0-baseline-ledger.md), `70.0 tok/s` `T=1`, `274.7 ms` Turn-2 TTFT, `2422.8 MB` RSS, `2/3` coding probe slice on Apple M5 Max + Docker `python:3.12-slim`; RTX 4080 tracked separately). | Verified: `tests/agent-q-scaffold.test.ts` (`4/4` offline `OpenAgentsEngine` E2E with `requireAuth=true`) + committed [`baselines/q0-baseline-ledger.{json,md}`](baselines/q0-baseline-ledger.md). |
| **Q1** | **Co-Designed Qwen4 Engine + Core Loop** *(Shipped)* | Routed `agent-q/agent-q` directly to local `psionic-qwen4-serve` (`agentQProviderPlugin.ts`); shipped sampler-capped `reasoning_effort="low"` (`256` thinking tokens) + `q.guard.thinking-cap` (`512 -> 256 -> 128`, `thinkingCap.ts`), Ch 53 constrained XML `<tool_call>` GBNF compiler & DFA validator (`qwen4ToolDfa.ts`), `Snapshot A` `/v1/prefix-prewarm` + `Snapshot B` `cache_prompt: true` (`86.3 ms` Turn-2 TTFT), `2.62 ms` steer abort, `/v1/workspace-context` drafter sync, and `1.07 s` bit-identical `ATIF-v1.8` replay harness (`replayFixture.ts`). | Verified: `tests/agent-q-q1.test.ts` + live [`baselines/q1-engine-loop-receipt.md`](baselines/q1-engine-loop-receipt.md) (`Pass@1` **`2/3 -> 3/3` (`100%`)** on live M5 Max + Docker `python:3.12-slim`, solving `p_sp_01` in `81.48 s` vs. `90.22 s` Q0 timeout). |
| **Q2** | **Spatiotemporal Plugin Spine, Capability Seams & UI Slots** *(Shipped)* | Built `packages/agent/src/q/{schema,seams,events,symbolicLedger,stepZeroAndGuards,spine}.ts` (`QProfileManifest`, `QExecutionWorld`, `assistant/attempt` vs `assistant/message` separation, pure projections, `< 5 ms` zero-LLM `toolResultPruner` + crash-safe `compaction/*` bracket lock, `QSymbolicStateLedger`, `< 250 ms` `q.probe.step-zero` (`147.86 ms` on OpenAgents monorepo), `QHypothesisTracker`, `QLandmarkAndReversibilityGuard`, `--disable-plugin <id>`, `--dump-composition`, detached `QuitScope`) + `@effect/ui` `QSlotRegistry` (`packages/ui/src/slots/SlotRegistry.ts`). | Verified: `tests/agent-q-q2-spine.test.ts` + `SlotRegistry.test.ts` + [`baselines/q2-plugin-spine-receipt.md`](baselines/q2-plugin-spine-receipt.md) (`6/6` profiles & `22/22` leave-one-out ablations pass with `0` `UNKNOWN_TOOL` and `3,265 / 5,000` Tier-1 tokens). |
| **Q3** | **Tassadar Class-E Native Modules & Olmicro Sidecars** *(Shipped)* | Compiled & installed Wave 3 coding cores (`oa-exec-regex-nfa` `45f200857f0b…`, `oa-exec-conf-lint` `acb8d7f1dd3c…`, `oa-exec-edit-anchor` `5f23d84593a9…`) via `runtime/agent/q_exec_wave3.coax` + `materialize-wave3.coax`; mounted all 13 `exec-vm-v1` `binary64` `weights.safetensors` modules into `packages/agent/src/q/classE/` (`<exec_call>`/`<exec_return>`/`<exec_refuse>`, Ch 234 LE32 SHA-256 receipts, `0` external round-trips); wired `olmicroCurator.ts` (`16/36/128 GB` co-residency planner + calibrated Step-0 scorer). | Verified: `coax test runtime/agent/q_exec_wave3.coax --library` (`75/75`) + `tests/agent-q-q3-classe.test.ts` + [`baselines/q3-classe-sidecars-receipt.md`](baselines/q3-classe-sidecars-receipt.md) (`13/13` Class-E exact replay, `2.64–10.36 µs` weight eval vs `0.05 µs` native CPU, `2/2` live probes PASS at `$0.00`). |
| **Q4** | **Local Rank-8 LoRA + Taint-Guarded Sovereign Delegation** *(Shipped)* | Authored `#authority runtime/agent/q_authority.coax` (`100` mutants, `0` survivors: dynamic `clean -> tainted` grant narrowing, Four-Kind Step Algebra, Two-Gate sovereign cloud escalation, expected-total-cost routing $\mathcal{L}(\pi)$, Ch 247 held-out decontamination); shipped `rank8LoraAndQuarantine.ts` (Gitleaks-redacted `ATIF-v1.8` harvester, `H2_ROUTING_ONLY` rank-8 LoRA AdamW trainer, Ch 274 4-Gate Quarantine + `atomicRollback`) and `sovereignDelegates.ts` (`LoopbackProviderProxy` `oa_lbp_*` RAM tokens + `q.delegate.{antigravity,codex,claude}` isolated worktree verification). | Verified: `coax mutate runtime/agent/q_authority.coax --changed origin/main --library` (`0` survivors) + `tests/agent-q-q4-lora-delegates.test.ts` + [`baselines/q4-lora-delegates-receipt.md`](baselines/q4-lora-delegates-receipt.md) (`48/48` held-out `H2_ROUTING_ONLY` promoted; `3/3` worktree delegates verified). |
| **Q5** | **Pylon Mesh, Micro-VM & PQ-Signed Evolution** *(Shipped)* | Authored `#authority runtime/agent/q_pqc_evolution.coax` (`86` mutants, `0` survivors) + `q-pqc-rollout.coax` (`openagents.executor-release.v2` `ER_POLICY_REQUIRE_HYBRID_V2` dual `BIP-340 + SLH-DSA-SHA2-128s` & `BIP-340 + ML-DSA-65` promotion + `openagents.sealed-file.v2` `X25519 + ML-KEM-768` chunk-AAD archive); registered `openagents.agent-q.nip-opt.v1` in `protocols/proto/registry.json`; shipped `pqcPylonAndNipOpt.ts` (4-node Pylon W5 DiLoCo Byzantine-trimmed aggregation, live `BEP 52` `openagents-swarm` P2P delivery, P2P Desktop↔Mobile PQ root trust gate) and `worldsAndChannelBreak.ts` (`world.macos-microvm` `oa-cowork-vz` + `VirtioFS` secret masking, `world.oa-vmm`, `/goal` Judge Channel-Break). | Verified: `coax mutate runtime/agent/q_pqc_evolution.coax --changed origin/main --library` (`86/86` killed, `0` survivors) + `tests/agent-q-q5-evolution.test.ts` (`5/5`) + [`baselines/q5-pqc-mesh-desktop-receipt.md`](baselines/q5-pqc-mesh-desktop-receipt.md) (`32/32` DiLoCo held-out promoted, `27 ms` live `BEP 52` Swarm delivery, `557 ms` live `Linux aarch64` Micro-VM boot, `4.96 s` `68.6 tok/s` live Qwen4 turn at `$0.00`). |
| **Q6** | **Live Symbolic Control-Plane Cutover & Axis 6 / 25-Task Docker Promotion** *(Shipped, `#14376`–`#14382`)* | Wired Epoch-Compiled `QSymbolicStateLedger` (`q-symbolic-ledger.json`, `<context_delta>` budget modes, `0` intra-epoch `Snapshot B` invalidations), Turn-1 `< 250 ms` Step-0 probes + `Olmicro` `Judgment` curation, live `q_ledger` + `execute.before`/`after` `Predict-Before-Verify`, `falsifiedDeadEnds`, distinguishing probes, `#authority` `q_auth_reversibility_landmark_gate` (`25/25` mutants killed) & dynamic taint narrowing, live SSE + native `qwen4-serve.c` (`9b990411`) Seam-2 Class-E `<exec_call>`, and `GoalVerifier` Stage-B channel-break closure across `SessionHub` & `ProjectLifecycle`. | Verified: `tests/agent-q-q6-{1..4}*.test.ts` + `GoalVerification.test.ts` (`9/9`) + [`baselines/q6-axis6-ood-symbolic-receipt.md`](baselines/q6-axis6-ood-symbolic-receipt.md) (`Standard` `60%` -> `Stateful QSymbolicStateLedger` **`100%` `+40.0 pp`**) + [`baselines/q6-docker-25task-ab-receipt.md`](baselines/q6-docker-25task-ab-receipt.md) (`25/25` `Pass@1`, mean turns **`6.16 -> 2.08`**, `-48.0%` decode tokens, $\mathcal{L}(\pi)$ `16,800 -> 16,050`, Ch 274 `promoted`, PQ-signed `nip-opt-q6-docker25-m5max-01`). |

---

## 10. Open Research Questions & Engineering Theses (Q1–Q10)

Below are the ten primary research questions governing Phases Q0–Q5, paired with our **current working hypotheses and falsifiable experimental designs** so engineering and benchmarking start from sharp predictions rather than open-ended guesswork.

### Q1. Quantization-vs-`Pass@1` Pareto Frontier per Hardware Tier (`16 GB` vs. `36 GB` vs. `128 GB`)
- **Question:** On `16 GB` GPUs, where is the exact Pareto knee between `IQ2_XS` routed experts + `IQ4_XS`/`Q4_K` trunk (`B_step = 1.58 GB`) vs. `IQ3_XXS` routed experts on multi-file coding `Pass@1` (not merely WikiText perplexity)?
- **Working Hypothesis:** In `35B-A3B` MoE + GDN/QSA models, **shared trunk layers, router gates, QSA projections, and `embed`/`lm_head` dominate exact identifier and line-number fidelity**, whereas cold routed FFN experts tolerate aggressive `2.3–2.6 bpw` importance-matrix quantization provided router top-$k$ flip rate stays `< 1.5%`. However, `IQ2_XS` without code-calibrated importance matrices risks degrading rare syntax (Rust lifetimes, Coax `#authority` pragmas, regex escapes).
- **Falsifiable Experiment (Q0/Q1):** Sweep `{Q4_K_M, IQ3_XXS+Q4_K-trunk, IQ2_XS+Q4_K-trunk}` (calibrated on Ch 247-clean multi-language code + tool-call traces) across Gate 2 (`QSA top-512 overlap >= 99.5%`, router top-8 agreement) and Gate 1 (`evals/paper-lab` multi-hunk edit suite + TB diagnostic slice) at fixed `256K` context (`q4_0` Hadamard KV on `16 GB`). Promote the lowest-bytes/step repack whose multi-hunk edit `Pass@1` sits within `0.5%` of `Q4_K_M`.

### Q2. Exact Boundary Between Class-E Compiled Weights, `#authority` Coax Tools, and Qwen4 Stochastic Reasoning
- **Question:** Which recurring coding failure modes belong in compiled `exec-vm-v1` weights (`<exec_call>`) vs. deterministic Coax Tier-1 tools vs. stochastic Qwen4 `<think>` tokens?
- **Working Hypothesis (The Token-Latency-Replay Rule):**
  1. **Use Class-E compiled weights (`<exec_call>`)** when the check operates on **small bounded inputs already inside the active generation stream** (`<= 4 KiB`: hunks, JSON/YAML/Nginx snippets, regexes, arithmetic/token budgets, semver/wire bounds) where shelling out would break decoding, burn a full Turn-`N+1` tool round-trip, and forfeit Ch 234 weight-level replay receipts.
  2. **Use deterministic Coax tools / `QExecutionWorld`** when the check touches **external filesystem/repo/process state** (`git diff`, `coax test`, `pnpm check:packages`, `rg` across `10,000` files) where native OS I/O and `1,300×` faster bulk CPU execution dominate.
  3. **Use Qwen4 stochastic reasoning** strictly for **architectural synthesis, hypothesis ranking, semantic code comprehension, and API design**—capped by `max_thinking_tokens` so Qwen4 never burns 2,000 tokens mentally simulating a regex or counting patch line offsets.
- **Falsifiable Experiment (Q3):** Run a 3-way ablation on Terminal-Bench `regex-log`, `nginx-conf`, and multi-hunk refactor tasks: (A) pure Qwen4 `<think>`, (B) Qwen4 + shell CLI verifiers, (C) Qwen4 + in-stream Class-E `regex-nfa` / `conf-lint` / `edit-anchor`. Measure `Pass@1`, total turn count, KV re-prefill ms, and wall-clock time.

### Q3. Single-Model Full Wired Budget vs. Co-Resident `Olmicro` (`275M–450M`) Sidecar on `36 GB` Unified Memory
- **Question:** On `36 GB` Apple Silicon laptops (`~24–27 GiB` safe wired ceiling), is end-to-end coding quality higher when `Qwen4-35B-A3B` holds 100% of the wired budget, or when `~450–700 MiB` is reserved for a co-resident `Olmicro` 64K hybrid sidecar (`q.sidecar.olmicro`)?
- **Working Hypothesis:** An `Olmicro-450M` (`Q8_0`) sidecar occupies only `~520 MiB` (`< 2.5%` of `21.1 GiB` wired Qwen4 @ `256K`), yet running off-prompt observation ranking, goal-drift detection, and speculative compaction drafting on `Olmicro` can prevent **even a single `256K` self-compaction stall or read-only spin loop** on `Qwen4-35B-A3B`—saving `10–40×` its memory footprint in avoided KV churn. Conversely, co-residing a larger `9B` `Elephant` model (`~6 GiB`) on `36 GB` would force Qwen4 down from `kv_q8` to `q4_0` KV or shrink context, which is **net negative** on `36 GB` (reserve `>= 9B` co-residency for `64 GB+` / `128 GB` workstations).
- **Falsifiable Experiment (Q2/Q3):** Replay 30 long (`> 80K`-token) multi-file trajectories from `evals/session-history/` on a `36 GB` Mac comparing `Qwen4-only` vs. `Qwen4 + Olmicro-450M` vs. `Qwen4 (q4_0 KV) + Elephant-9B` on peak wired memory, pageouts (`vm_stat`), TTFT, and compaction-survival `Pass@1`.

### Q4. Taint-Safe `#authority` Cloud Escalation Without Eroding `$0.00` Local Discipline
- **Question:** What `#authority` escalation policy maximizes `$0.00` local solve rate (`target >= 80%`) while catching the hardest `15–20%` of frontier tasks when a user has Antigravity/Codex/Claude connected—without leaking untrusted `tainted` data or prematurely punting?
- **Working Hypothesis:** Never escalate on Turn 1 based on a naive prompt-length heuristic (which trains users and routers to treat local Q as a toy). Instead, use a **Two-Gate `#authority` Escalation Policy**:
  - *Fast Pre-Turn Gate (Opt-In):* Only tasks explicitly tagged by the user (`/agy`, `/claude`, `/codex`) or cross-repo architectural sweeps exceeding `> 200K` initial token footprint propose immediate delegation.
  - *Progress-Stall Gate:* Local Q always takes the first swing (`$0.00`), gathers exact file spans and failing test outputs, and triggers delegation **only** upon an objective progress stall (`2` consecutive `max_thinking_tokens` caps without an edit, or `3` edit-test cycles with unchanged failing test count) **AND** `session.taint === "clean"` (if `tainted`, require explicit user `ask` confirmation).
- **Falsifiable Experiment (Q4):** Evaluate mixed local+cloud cost/solve Pareto curves on 50 Terminal-Bench tasks (`Pass@1` vs. `$ USD / cloud quota` spent per task) across threshold settings.

### Q5. Bounded Self-Improvement (`q.evolve`) Under Profile Patch Isolation & Ch 274 Quarantine
- **Question:** How should Agent Q propose, benchmark, ablate, and open candidate PRs against its own `q.*` plugins, Psionic kernels, and rank-8 LoRAs while keeping human sign-off and Ch 274 quarantine unbypassable?
- **Working Hypothesis:** Combine `deepseek-harness`'s **declarative patch overlays** (`--patch candidate.json`) with OpenAgents' **worktree + Ch 274 Quarantine Optimizer**:
  1. `q.evolve` mines friction clusters from `evals/session-history/run.sh friction` (train-split transcripts only; held-out eval IDs blocked by `#authority runtime/tbench/policy.coax`).
  2. It authors candidate changes strictly inside an isolated worktree + `QProfileManifest` overlay—**never mutating the running Desktop profile or `~/.openagents/modules/` champion symlink**.
  3. It executes the full 5-axis battery (`coax mutate` `0` survivors + leave-one-out ablation + Gate 1–4 quarantine receipt) and emits a signed candidate PR/bundle into `NEEDS_OWNER.md` / review queue for 1-click human promotion.

### Q6. Incremental Chunked Edits vs. PTC Script Synthesis on Large (`> 300`-Line) File Generation
- **Question:** What is the most reliable, highest-tok/s mechanism for Qwen4 (and cloud delegates) to author or refactor large (`300–1,500` line) specifications and modules without hitting stream-timeout cutoffs (`#14374`), max-token cliffs, or multi-hunk anchor mismatches?
- **Working Hypothesis:** Single-shot `write` JSON strings `> 250` lines suffer quadratic attention/escaping overhead and catastrophic all-or-nothing loss on mid-stream interruption (`#14374`). Enforcing a **Skeleton-Then-Append/Section-Edit protocol** (`write` skeleton `<= 150` lines, then `write(append=true)` or `oa-exec-edit-anchor`-verified section edits `<= 200` lines)—with DFA grammar enforcing chunk ceilings—raises large-file completion reliability to `~100%` while preserving partial progress on disk after every step.

### Q7. `FORK_SUBAGENT` State Cloning on Hybrid Recurrent `GDN + QSA` Architectures
- **Question:** Unlike pure Transformer KV caches (where parallel `FORK_SUBAGENT` children can mmap/share read-only parent KV pages directly), `Qwen4-35B-A3B` maintains `30 MiB` of **recurrent `BF16` Gated DeltaNet (`GDN`) state + PLE conv state** at the fork point. How should Psionic snapshot and share `Snapshot B` across `4–8` parallel `explore`/`worker` subagents?
- **Working Hypothesis:** Because `30 MiB` `BF16` GDN state is tiny (`4` parallel children = `120 MiB` total RAM/VRAM) whereas `128K` `kv_q8` QSA pages are `~3.3 GiB`, Psionic's `SlotBook` should **copy-on-write share the read-only QSA KV page blocks** up to `fork_seq` across all children while **cloning only the `30 MiB` recurrent `GDN + PLE` state vector per child slot**—giving `O(30 MiB)` fork overhead in `< 2 ms` instead of `3.3 GiB` duplication or full re-prefill.

### Q8. Pure Message Projections vs. Eager Context Mutation for `Snapshot B` Cache Hit Rate
- **Question:** In `deepseek-harness`, `toolResultPruner` and `image/offload` replace old surface nodes via pure projections. On local Psionic (`GDN + QSA`), modifying *any* token at `seq < tail` invalidates the recurrent `GDN` state from `seq` onward, forcing a re-prefill of `[seq..tail]`. Where is the exact break-even point?
- **Working Hypothesis:** Unlike stateless cloud prefix caches with 5-minute TTLs, local Psionic's `GDN` recurrence makes mid-prefix edits strictly negative unless **batched at explicit checkpoint boundaries** (`tokens_saved_across_future_steps × decode_step_cost > reprefill_ms(seq..tail)`). Therefore `q.compaction.three-stage` must keep `[0..tail]` **100% byte-immutable** on ordinary steps (`100%` `Snapshot B` `< 25 ms` TTFT) and execute `toolResultPruner` + `ObsMask` **only in bulk** when crossing the `0.75` speculative threshold (immediately amortizing a single re-prefill over the next `50+` steps).

### Q9. Detached Host `QuitScope` vs. In-Process Electron Hosting Across Live Desktop Updates
- **Question:** Today `OpenAgentsEngine` runs in-process inside Electron `main`, meaning an `electron-updater` relaunch interrupts in-flight local turns. Should Agent Q host `QBootstrapSpine` inside `openagents-host` / a detached Node-Effect daemon (`QuitScope: "restart"` vs. `"quit"`, as in `conductor` and `dsh`)?
- **Working Hypothesis:** Yes—moving the live session owner into a detached local host process speaking typed `Effect.Schema` RPC over `AF_UNIX` (sharing `opencode.db` single-writer ownership) lets the Electron window hot-reload or update in `< 400 ms` while `psionic-qwen4-serve` and active `/goal` or worktree subagent turns run uninterrupted.

### Q10. Post-Quantum Capability Attestation Across P2P Desktop↔Mobile & Pylon Delegation
- **Question:** When a user drives local Desktop Agent Q remotely from iOS/Android over P2P WebRTC (`pine` pattern) or delegates a training/eval window over `NIP-PYLON`, should session capability grants (`allow` on `critical`/`send` tools) also require hybrid PQ (`ML-DSA-44` / `SLH-DSA`) device attestation?
- **Working Hypothesis:** Classical Ed25519/Schnorr suffices for ephemeral interactive WebRTC transport framing (since active MITM requires a real-time quantum computer, which does not exist today), **except** for (a) long-lived stored transcripts/backups (`sealed-file.v2` `X25519 + ML-KEM-768` required against HNDL) and (b) root release/module/key-rotation trust anchors (`executor-release.v2` hybrid PQ signatures required so an offline-compromised root key can never push malicious weights or plugins).

### Q11. From-Scratch Agentic Pre-Training (`Q-Inkling 23M–905M`) + Frozen Class-E Exact Cores vs. General-Web Small Models
- **Question:** How far can sub-gigabyte local models (`Q-Inkling 23M / 103M / 341M / 905M`, `36 MiB–640 MiB` in `Q4_K_M`) push `Terminal-Bench 4.1` and `SWE-bench Verified` `Pass@1` on mobile and `8–16 GB` laptops when pre-trained from scratch exclusively on 32K multi-harness + Agent Q coding trajectories (`0%` `FineWeb-Edu`) and paired with Agent Q's `< 250 ms` `Step-0` briefing, `QSymbolicStateLedger`, and `13` Seam-2 Class-E `binary64` exact cores?
- **Working Hypothesis:** General-web pre-training (`FineWeb-Edu` / `Dolma`) starves sub-1B models by spending >90% of weights on closed-book world trivia, whereas 32K coding-agent turns are `79.8%` in-session copying (`0.095` BPB) plus multi-turn repo navigation and tool routing. Combining single-pass `Inkling 2` (`5:1` SWA-1024/Full-32K + `EOS`-isolated `sconv` + `1,024`-lag relative bias), compile-away `DualSurface` lexical slice sharing (`0` inference bytes), 9-role loss weighting with `C4 = 1.00` closing-delimiter protection, and Agent Q's deterministic `Step-0` + Class-E exact cores should deliver `2–3×` higher coding `Pass@1` per active parameter than `1B–4B` web-pretrained models while replacing `Olmicro-275M-base` (`base_model_chat_refused`) as Q's trace-native `Judgment` & speculative-drafting sidecar.
- **Falsifiable Experiment (`Waves AP0–AP3`, [`AGENTIC_PRETRAINING_SPEC.md`](AGENTIC_PRETRAINING_SPEC.md)):** Train `Q-Inkling-{23M,103M,341M,905M}` on Ch 247-decontaminated `Q-Trace-Mix v1`, screen via Rung 0.5 (`AgenticPPL` + `c2_bpb_full` + `Δlog_odds_close`), and run paired ablations (vanilla `mini-swe-agent` bash loop vs. full Agent Q `Step-0 + QSymbolicStateLedger + Class-E` loop) on `tb41_dev` and blind `tb41_confirm`.
