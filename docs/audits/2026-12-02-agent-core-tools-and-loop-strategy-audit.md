# Definitive OpenAgents Agent Core, Tooling & Loop Strategy Audit

**Date:** 2026-12-02  
**Baseline Commit:** `9c9eea2d06` (`origin/main`)  
**Runtime Spine:** `@opencode/sdk/effect` + `@opencode/plugin/effect` (`v2.4.3`) in `web/src/opencode/` across Desktop (`apps/desktop/`), Cloud Sandbox, and Mobile (`apps/openagents-ios/`, `apps/openagents-android/`)  
**Primary Audits Synthesized:**
- **Claude Code (`2.1.88`–`2.1.334`):** [`claude-code/book/README.md`](../../claude-code/book/README.md), [`ARCHITECTURE_MAP.md`](../../claude-code/book/ARCHITECTURE_MAP.md), Chapters `01`–`25`, [`appendix-c-mini-harness-blueprint.md`](../../claude-code/book/appendix-c-mini-harness-blueprint.md)
- **Cursor (`3.31.15`):** [`docs/research/cursor/README.md`](../research/cursor/README.md) and deep dives `01`–`07` (storage DAG, Gemini 4 Neon specialization, dynamic tools, retrieval, caching/compaction, Wave 1 & Wave 2 `daemon.cjs` ablations)
- **Claude Desktop (`18.19841.1`):** [`docs/research/claude-desktop/README.md`](../research/claude-desktop/README.md), deep dives `01`–`07`, and [`2026-11-27-openagents-desktop-vs-claude-desktop-gap-analysis.md`](2026-11-27-openagents-desktop-vs-claude-desktop-gap-analysis.md)
- **OpenAgents Harness, Small-Model Control & Live Ablations:** [`web/src/opencode/`](../../web/src/opencode/), [`evals/paper-lab/opencode-v2-ablation-report.md`](../../evals/paper-lab/opencode-v2-ablation-report.md), [`2026-12-01-inkling-2-mini-loop-audit.md`](2026-12-01-inkling-2-mini-loop-audit.md), and [`docs/research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md`](../research/2026-12-01-small-model-harness-control-and-coding-agent-architecture.md)

---

## Executive Summary

Across Claude Code (`1,884` TypeScript files), Cursor `3.31.15` (`2,478` `__esm` modules in `daemon.cjs` + signed OTA `agent-harness.cjs`), and Claude Desktop `18.19841.1` (`21` isolated preloads + Cowork Linux micro-VM + `app-cu-helper`), the frontier of coding agents has converged on one unmistakable truth: **model intelligence is necessary, but the harness—tool taxonomy, situational routing, prefix-cache physics, loop circuit breakers, compaction fidelity, and sandbox boundaries—determines whether an agent ships working software in 20 seconds or burns 25 minutes in a re-read spiral.**

OpenAgents already chose the right runtime spine: **in-process `@opencode/sdk/effect` + `@opencode/plugin/effect` (`v2.4.3`)**. Unlike Claude Code's 1P Anthropic-coupled CLI loop or Cursor's 3-way split-brain `state.vscdb` storage, `@opencode/sdk` gives OpenAgents an Apache-2.0, Effect v4-native, zero-network-hop engine with Drizzle SQLite persistence, model-aware tool policies, AST shell scanning, `SessionRevert` git snapshots, worktree management, subagent jobs, and Workerd/Cloudflare Durable Object compatibility out of the box—while allowing OpenAgents to own **100% of prompt assembly, tool partitioning, deterministic guardrails, compaction, provider wire transports (`neonProviderPlugin`, `psionicProviderPlugin`), and live Convex sync** cleanly through typed Effect plugin hooks.

However, auditing `@opencode/core@2.4.3` side-by-side with `web/src/opencode/` and our three competitor reverse-engineering books reveals two things simultaneously:
1. **Our Wave 1 & Wave 2 OpenCode harness adaptations are empirically working** (`0/16 -> 16/16` on the classic 8-axis suite, `25/25` total live `google/gemini-4-neon` probes passing, `-44.8%` prompt tokens from two-tier dynamic tools, `-47.6%` effective cost from `12K` disk tool-output spilling, `-42.9%` cost from FTS5 `search_conversations`, `-22.4%` cost from frozen prefixes, and `-18.9%` cost from Wave 2 tool-efficiency budgets).
2. **Our tool surface and harness seam still carry 7 concrete overlaps, silent gaps, and monolith hazards** where OpenAgents custom layers collide with or under-use `@opencode/core@2.4.3`—including stripping `"patch"` for GPT-5/Codex models, exposing duplicate session-search tools (`session.search` vs. `search_conversations`), running two uncoordinated tool-output spillers (`@opencode/ToolOutput` vs. `sessionArtifacts.ts`), leaving `experimental.model.resolve` unwired for cheap subagent/title routing, lacking first-class Tier-2 LSP diagnostics/navigation, and concentrating `510 KB` (`12,838` LOC) across just three TypeScript files.

This document establishes OpenAgents' **definitive, opinionated strategy** for:
- **Part I:** Cross-system comparative audit—what to adopt and what to explicitly reject from Claude Code, Cursor `3.31`, and Claude Desktop.
- **Part II:** Forensic seam audit of `@opencode/sdk` `v2.4.3` vs. `web/src/opencode/` today (including the 7 concrete gaps uncovered).
- **Part III:** Definitive Tool Roster & Situational Routing Playbook—exact Tier 1 vs. Tier 2 tools, model/surface profiles, and crisp decision rules for *which tool to use under exact circumstances*.
- **Part IV:** The Agent Loop ("All the Core Meat")—our 10-stage turn state machine, edit-lint-verify inner loop, anti-thrash circuit breakers, 3-mechanism context survival pipeline, KV-sharing subagent forks, sandbox/VM isolation, and Layer 2 local Psionic sidecars.
- **Part V:** Phased execution roadmap (`Wave 3A`, `Wave 3B`, `Wave 4`) with falsifiable Paper-Lab verification gates.

### The Five Non-Negotiable Laws of the OpenAgents Agent Core

1. **Law 1 — Prefix-Cache Immutability Is Sacred:** Every LLM request orders bytes strictly as `[sorted static Tier-1 tools] -> [frozen session-start system[]] -> [append-only messages[]] -> [tail <context_delta> / <system-reminder>]`. Never mutate `system[]`, `tools[]`, `Today's date`, or historical messages mid-session unless a break-even prefill calculation or compaction epoch boundary proves net win.
2. **Law 2 — One Canonical Tool Per Job, Two-Tier Schema Budget (`<= 5,000` Static Tokens):** Keep Tier 1 to `8–10` unambiguous core primitives covering ~90% of coding steps; offload all secondary OpenAgents tools and external MCP servers behind `get_dynamic_tools` + `call_dynamic_tool` (`<dynamic_tool_catalog>` + `<session>/mcps/` disk projection). Never expose two tools that solve the same problem.
3. **Law 3 — Model-Adaptive & Context-Scaled Profiles:** Frontier cloud models (`Gemini 4 Neon`, `Claude`), patch-trained models (`GPT-5 / Codex`), and local `8K–64K` Psionic models (`Inkling 2 Mini`, `Ergo`, `Olmicro`) have fundamentally different failure modes and context economics. Adapt edit schemas (`edit`+`write` vs. `patch`), inline spill previews (`12K` vs. `1.8K–6K`), prompt sizes (`~1.6K` tok vs. `< 2.2 KB`), and spin budgets per model profile—never one-size-fits-all.
4. **Law 4 — Deterministic `#authority` Layer 1 First; Calibrated Local Sidecars Second:** Hard safety, CWD/TCC confinement, file locks, goal preservation, cycle blocking, and `FaithCheck` exit-code grounding live in 100% deterministic code. Local `275M–1.4B` Psionic Olmicro neural sidecars may raise append-only tail cues, compile hash-verified compaction drafts, or route tiers *only* inside Layer 1's envelope after passing Shadow Mode + 4-Gate Quarantine.
5. **Law 5 — Falsifiable Leave-One-Out Ablation Before Default-On:** As proven when `#14258` killed unconditional workspace-tree prompt injection (`+9.0%` cost, `0` tool calls saved) and `#14255` fixed `36K -> 12K` spill previews (`150s` timeout -> `24.3s` pass), every new prompt rule, tool, or loop heuristic must beat `no_<mechanism>` on `evals/paper-lab` (`Pass@1`, `effectiveCostTokens`, `wallMs`) before shipping enabled by default.

---

## Part I — Cross-System Comparative Audit

### 1.1 Architectural Matrix: Claude Code vs. Cursor `3.31` vs. Claude Desktop vs. OpenAgents

| Axis | Claude Code (`2.1.88`–`2.1.334`) | Cursor `3.31.15` (`daemon.cjs` + OTA `agent-harness.cjs`) | Claude Desktop `18.19841.1` (Electron Multi-Surface) | OpenAgents Strategy (`@opencode/sdk` `v2.4.3` + `web/src/opencode/`) |
|---|---|---|---|---|
| **Runtime Spine** | Custom 1,884-file Bun/Node `AsyncGenerator` (`QueryEngine` -> `queryLoop`), deeply coupled to 1P Anthropic wire/betas. | Client-side `LocalLoopAgentClient` (`daemon.cjs`) + Ed25519-signed OTA `agent-harness.cjs` over HTTP/2 `RunInference`. | Electron `45` + `21` preloads + `5` Code workers + bundled `claude-code` (`2.1.334`) on host & inside Linux VM. | **In-process `@opencode/sdk/effect` (`OpenCode.layer` / `OpenCodeWorkerd`) + Effect v4 plugins (`oaWorkerHarnessPlugin`, provider & Convex plugins).** |
| **Static Tool Footprint** | `~18–25` built-ins + deferred `ToolSearch` (`defer_loading: true` server overlay); two-partition sort `[builtIns, mcp]`. | **`11` Tier-1 static tools (`4,867` tokens)**; `35+` native & MCP tools offloaded to `<dynamic_tool_catalog>` (`2,959` tok). | Chat: Artifacts + MCP + Skills. Code/Cowork: `claude-code` toolset + iOS Sim / VM mounts / Computer Use. | **`8–10` Tier-1 static tools (`<= 5,000` tokens)** on Cloud; `6–8` direct tools on Local Psionic; all else in Tier-2 `DynamicToolRegistry`. |
| **Deferred / MCP Discovery** | `ToolSearch` (`select:X` or keyword) returning Anthropic-specific `tool_reference` blocks; breaks on 3P/Haiku without scrubbing. | Provider-agnostic `GetDynamicTools` (5 modes) + `CallDynamicTool` + `<project>/mcps/<ns>/` disk projection + 3 repair shims. | `nodeHost.js` + `directMcpHost.js` + `.dxt`/`.mcpb` one-click bundles + `claude-mcp-app://` (`1.1 KB` preload, `256 KiB` cap). | **Provider-agnostic `get_dynamic_tools` (5 modes) + `call_dynamic_tool` + self-healing shims + `<session>/mcps/<ns>/` disk projection + `.mcpb` support.** |
| **File Editing Contract** | Universal `Edit` (`old_string`/`new_string`, mandatory prior `Read`, 2-phase TOCTOU mtime guard) + `Write` + `NotebookEdit`. | **Model-adaptive:** `ApplyPatch` ONLY for GPT-5/Codex; `StrReplace` + `Write` for Neon/Claude/Grok (`EditNotebook` hidden on Gemini). | `Edit`/`Write` in Code Mode; versioned `v1..vN` frames in Artifacts; guest Python/LibreOffice scripts in Cowork VM. | **Model-adaptive via OpenCode `modelTools`:** `patch` for GPT-5/Codex; `edit` + `write` for Neon/Claude/Psionic + FIFO `FileOperationLockManager`. |
| **Codebase Search** | **100% Lexical + Subagents + Lazy LSP:** `Glob` + `Grep` (`rg`) + cheap `Explore` subagent + deferred 9-op `LSPTool`. Zero vector DB. | Hybrid Rust Merkle + 256-bit SimHash + Tree-sitter cloud vectors (`cursor-retrieval`), **dynamically hidden** when unindexed/private. | Off-thread `fileIndexWorker.js` (`content-search`) + `transcriptSearchWorker.js` + `claude-code` `Glob`/`Grep`. Zero vector DB. | **Lexical-first (`glob` + `grep` + on-demand Merkle `workspace_map` + fast `explore` subagents + Tier-2 `lsp`). Zero mandatory cloud vector DB.** |
| **Turn Loop & Streaming** | Flat `while(true)` `queryLoop` keyed on `toolUseBlocks` (never `stop_reason`), `StreamingToolExecutor` read-parallel/write-serial, 4-stage withheld 413/`max_tokens` recovery. | Managed local loop + `IdleModelSamplePreempter` (mid-thinking steer abort) + character-level `SingleMessageLoopDetector` SSE abort. | Host/VM `claude-code` loop + background `wakeScheduler` / `midnightOwl` scheduled executions. | **OpenCode `SessionRunner` + `< 400 ms` `IdleModelSamplePreempter` + SSE `SingleMessageLoopDetector` + 16-call `FireLoop` + `FaithCheck` idle gate.** |
| **Prompt & Prefix Cache** | `SYSTEM_PROMPT_DYNAMIC_BOUNDARY`, `DANGEROUS_uncachedSystemPromptSection`, frozen `gitStatus`, tail `date_change` & `deferred_tools_delta`. | `1,590`-tok `blob[0]`, frozen `blob[1]` with `deferUserInfoCatalogRerender` -> tail `<user_info_catalog_update>`, model-tagged `thoughtSignature`. | Inherits `claude-code` prompt cache boundaries in Code/Cowork modes. | **Byte-frozen `event.system`, session-frozen `Today's date` & git snapshot, `2%` MRU skill/rule cap, tail `<context_delta>`, model-tagged `thought_signature`.** |
| **Context Compaction** | Evolved from 7 synchronous stages (`2.1.88`) -> dropped `CONTEXT_COLLAPSE`/`CACHED_MICROCOMPACT`/`SessionMemory` in `2.1.331` for background precomputed + idle compact + 3-failure breaker. | **Two-threshold speculative background compaction** (`Start` ~75% / `Persist` ~92%) + `50K` `SummarizationGrowthGuard` + anti-role-spoofing. | Inherits `claude-code` compaction inside Code & Cowork sessions. | **Unified 3-stage survival:** (1) `12K` disk tool spill (`Infinity` on Cloud `read`), (2) break-even `ObsMask`, (3) `0.75/0.92` speculative Compact-Bench + `MemTrace` + `50K` growth guard. |
| **Memory & Recall** | `CLAUDE.md` hierarchy (lazy subdir `paths:`), `MEMORY.md` (`200` lines / `25 KB`), background `extractMemories` fork, 24h/5-session `autoDream`. | `4 KiB` `context-card.json` semantic invariants, SQLite FTS5 `SearchConversations` + sanitized `.jsonl` mirrors, quota-pinned stores. | Shared `CLAUDE.md`/projects + `transcriptSearchWorker.js` across local sessions. | **Hash-chained `VerifiedMemoryLedger` (secret-scanned) + SQLite FTS5 `search_conversations` + `.jsonl` mirrors + quota-pinned session/personal stores + `.library/` recall.** |
| **Subagents & Swarms** | `Explore`/`Plan` (strip `CLAUDE.md`+`gitStatus`), `FORK_SUBAGENT` (byte-exact KV-cache sharing!), `worktree` isolation, `Workflow` JS scripts, 4-tool Coordinator Mode (`TeamCreate` deleted `2.1.178`). | Fast-tier `explore` & `past-conversation-explorer`, `subagent-fork.js` (`forkTurns`), write-confined `grind-swarm-subagent` (`idleThreshold: 3, maxLoops: 100`). | Repo-grouped worktree session trees (`git-worktrees.json`) in Code Mode. | **OpenCode `subagent` + `experimental.model.resolve` fast-tier routing (`explore`, `past_chat`, `verify`, `worker`) + `forkTurns` KV sharing + APFS/git worktrees + Coordinator Mode.** |
| **Sandbox & Isolation** | `@anthropic-ai/sandbox-runtime` (macOS Seatbelt `sandbox-exec`, Linux `bwrap`+`seccomp`), pure-TS tree-sitter Bash AST, 8-source `deny > ask > allow` wall. | Host execution + `1–2 ms` Smart Mode shell classifier + **two-step `requestSmartModeApproval` retry** (avoids modal fatigue). | **Apple `Virtualization.framework` Linux Micro-VM** (`VirtioFS` `hideJson` + unprivileged gVisor `usernet.node`), `lol-html` `cowork-artifact://`, 5-refusal `app-cu-helper`. | **OpenCode AST `ShellPermissions` + TCC/CWD guard + Two-Step Smart Mode approval + Cloud Linux Sandbox & Desktop `Virtualization.framework` Micro-VM parity.** |

---

### 1.2 What We Explicitly Adopt vs. What We Explicitly Reject

#### Adopt (Proven High-Leverage Patterns)
1. **From Cursor `3.31.15`:**
   - **Provider-agnostic Two-Tier Dynamic Tools (`get_dynamic_tools` + `call_dynamic_tool`)** over Anthropic-only `defer_loading`/`tool_reference` wire extensions (which break non-Anthropic providers and smaller models on mid-session model switches).
   - **Model-family edit specialization:** `patch` (`ApplyPatch`) for GPT-5/Codex; `edit` + `write` (`StrReplace` + `Write`) for Gemini 4 Neon, Claude, Grok, and local Psionic.
   - **Gemini 4 Neon specializations:** Static `ack_notification`, model-tagged `geminiThoughtSignature` replay, `<no_reverts>`, `Gemini38ToolEfficiencySection` upfront call budgets + batch-edit-before-lint discipline, `< 400 ms` `IdleModelSamplePreempter`, and character-level SSE `SingleMessageLoopDetector`.
   - **Two-threshold (`Start` / `Persist`) speculative compaction + `50K` `SummarizationGrowthGuard` + Two-Step Smart Mode approval escalation.**
2. **From Claude Code (`2.1.88`–`2.1.334`):**
   - **Input-sensitive safety predicates (`isConcurrencySafe(input)`, `isReadOnly(input)`)** and **fail-closed defaults** (`false` until proven safe).
   - **`maxResultSizeChars: Infinity` on `Read`** (for large-window models) so reading a file never spills into a second file that triggers an infinite `Read -> spill -> Read` loop.
   - **The `inc-4788` Bypass-Immune Permission Wall:** Hooks and convenience modes (`acceptEdits`, auto classifiers) may skip redundant prompts, *never* explicit `deny` rules, `ask` rules, `.git/hooks` / bare-repo safety checks, or workspace confinement.
   - **Subagent token trimming & KV-exact `FORK_SUBAGENT`:** Stripping `CLAUDE.md`/`AGENTS.md` bloat and `gitStatus` on one-shot read-only `explore` scouts (saving 6–20 Gtok/week at fleet scale), while locking `(system, tools, model, thinking, messages_prefix)` when forking parallel context-dependent children.
   - **4-Phase Coordinator Mode (`Research -> Synthesis -> Implementation -> Verification`)** with anti-lazy-delegation prompts and reactive `<background-result>` wakeups instead of polling.
3. **From Claude Desktop (`18.19841.1`):**
   - **Unprivileged Apple `Virtualization.framework` Linux Micro-VM + `gvisor-tap-vsock` networking** for autonomous Cowork / `/goal` execution on macOS—giving Desktop autonomous runs the exact same Linux container semantics as OpenAgents Cloud sandboxes without root `vmnet` helpers or broad `~/` host exposure.
   - **Worker-isolated `pty-host`, `shell-path` login env harvesting, and sandboxed `oa-artifact://` (`lol-html` WASM) + `oa-mcp-app://` (`<= 256 KiB` string-only `postMessage`) frames.**
   - **The 5 Hard Safety Refusals in `app-cu-helper`** (`secure_input_active`, `user_actively_typing`, foreign-PID occlusion hit-test, off-Space containment, isolated OS consent) before ever enabling Desktop Computer Use.

#### Reject (Proven Anti-Patterns & Dead Ends)
1. **Reject Polling Tools (`TaskOutput`, `BashOutput`, `sleep N` loops) & JSON Lockfile Swarms (`TeamCreate`/`TeamDelete`):** Anthropic deprecated and deleted both (`2.1.178` and `2.1.277`) after lockfile races leaked raw permission JSON into prompts and 292-teammate UI state mirrors caused `36.8 GB` RSS OOMs. OpenCode's reactive `<background-result>` inbox + bounded Effect `Stream` projections replace both cleanly.
2. **Reject Default-On Static `TodoWrite`:** Both Cursor (`exclude-tools.js`) and Claude Code (`2.1.233`) demoted `TodoWrite` out of the default static loop because frontier models reflexively call `TodoWrite` on trivial 2-step edits, adding `6–15s` of extra turn latency and thousands of prefill tokens. Keep `todowrite` strictly in **Tier 2** for `>= 4`-deliverable or `/goal` runs.
3. **Reject 7-Layer Synchronous Compaction Sprawl:** Claude Code's overlapping `HISTORY_SNIP` + time-based microcompact + `CACHED_MICROCOMPACT` + `apiMicrocompact` + `CONTEXT_COLLAPSE` + `SessionMemory` + `autoCompact` caused stale token counters and 20% false cache-break alerts, leading Anthropic to delete three of those layers by `2.1.331`. Keep our clean 3-stage pipeline.
4. **Reject Triple Split-Brain Persistence (`bubbleId` + `CoreMessage` DAG + `Turn` Protobuf):** Cursor's 3-way persistence in `state.vscdb` requires `composerRootWriterDiagnostic` sequence numbers just to debug renderer vs. daemon writer races. OpenCode's single SQLite source of truth (`opencode.db`) + Confect/Convex live projection + read-only `.jsonl` mirrors eliminates split-brain drift.
5. **Reject Eager Workspace File-Tree / All-Rules System Injection:** Cursor's `f8a2ab8d` trace burned `28,960` tokens (`29%` of context) on turn 1 injecting every rule file, and our `#14258` ablation proved that injecting a workspace landmark map into `system` saved `0` tool calls while increasing cost `+9.0%` and latency `+12.6%`. Rules stay budgeted (`<= 2%` context, lazy conditional pointers) and `workspace_map` stays an on-demand Tier-2 tool.

---

## Part II — Audit of `@opencode/sdk` `v2.4.3` vs. `web/src/opencode/` Today

### 2.1 Exact Ownership Seam: Keep `@opencode/sdk`, Sharpen the Boundary

`@opencode/sdk` (`v2.4.3`, backed by `@opencode/core@2.4.3`) is **not** a thin API client—it is a full Effect v4 agent host. Clear architecture requires knowing exactly what OpenCode owns natively versus what OpenAgents owns in `web/src/opencode/`:

```mermaid
flowchart TB
    subgraph Surfaces["OpenAgents Product Surfaces (100% Effect UI)"]
        Desktop["apps/desktop/ (Electron + Local Psionic Sidecars + Future Cowork VM)"]
        WebCloud["web/ (BareApp + Control Plane + Cloud Linux Sandbox / Workerd)"]
        Mobile["apps/openagents-ios/ & apps/openagents-android/ (Thin WebUI Clients)"]
    end

    subgraph OAPlugins["OpenAgents Plugin & Control Layer (web/src/opencode/)"]
        Engine["OpenAgentsEngine\nScoped Effect Layer, Steer Preempter (<400ms),\nSubagent & Background Job Projection, Diagnostics"]
        Harness["oaWorkerHarnessPlugin (@opencode/plugin/effect)\n- Tier-1/Tier-2 DynamicToolRegistry + Self-Healing Shims\n- Frozen Prefix + 2% MRU Skill/Rule Budget + Tail <context_delta>\n- FileOperationLockManager + TCC/CWD Guard + 2-Step MCP Gate\n- Sliding-Window Loop Breaker + FireLoop + ToolPulse + PMCoder\n- Speculative Compaction (0.75/0.92) + Compact-Bench + MemTrace\n- VerifiedMemoryLedger + FTS5 search_conversations + FaithCheck"]
        Providers["Provider & Sync Plugins\n- neonProviderPlugin (/api/v1/inference, Zstd >=32KiB, thoughtSignature, SSE LoopGuard)\n- psionicProviderPlugin (Local Metal/CUDA Ergo & Inkling, Repeat Bump, Telemetry)\n- convexSyncPlugin (Live Cross-Device Turn/Part Sync)"]
        Sidecars["Layer 2 Local Semantic Sidecars (HybridOffloadRouter + Psionic Olmicro 275M-1.4B)\nShadow-Mode & 4-Gate Quarantine Gated: Router, Trajectory Supervisor, Async Compactor"]
    end

    subgraph OpenCodeCore["Kept Upstream Spine: @opencode/sdk/effect + @opencode/core v2.4.3"]
        OCLoop["SessionRunner & State Machine\nStreaming tool dispatch, Retry/OutputLimit recovery,\n<background-result> inbox, SessionRevert git snapshots"]
        OCTools["Built-In Native Tool Implementations\nread, edit, write, patch (modelTools), glob, grep,\nshell (AST ShellPermissions + PersistentPty), question,\nsubagent, skill, todowrite, webfetch, websearch,\nartifact_*, automation_*, worktree_*, execute (codemode)"]
        OCStore["Drizzle SQLite (opencode.db) + Workerd DO Storage + Effect Bus"]
    end

    Surfaces --> Engine
    Engine --> OAPlugins
    OAPlugins -->|"Plugin.define({ effect })\ntool.transform / tool.hook\nsession.hook / permission.hook"| OpenCodeCore
```

### 2.2 Seven Concrete Gaps, Collisions & Risks Found in `web/src/opencode/`

Inspecting `@opencode/core/dist/*` (`v2.4.3`) against `web/src/opencode/*` at `9c9eea2d06` surfaced seven concrete architectural issues that should be resolved immediately in Wave 3:

| # | Severity | Exact Location | Finding & Mechanism | Definitive Fix |
|---:|---|---|---|---|
| **G1** | **P0 Bug** | [`dynamicTools.ts:24-36`](../../web/src/opencode/dynamicTools.ts#L24-L36), [`oaWorkerHarnessPlugin.ts:2602`](../../web/src/opencode/oaWorkerHarnessPlugin.ts#L2602) | **`"patch"` is missing from `TIER1_STATIC_CORE_TOOLS`.** Upstream `@opencode/core` (`src/tool/model-policy.ts`: `usesPatch`) hides `edit` and `write` and exposes `patch` whenever `model.id` matches `gpt-5*` / non-`gpt-4` OpenAI models. Because `TIER1_STATIC_CORE_TOOLS` only lists `edit` and `write` (not `patch`), `oaWorkerHarnessPlugin` strips `patch` too—leaving GPT-5/Codex sessions with **zero static file-mutation tools**! | Add `"patch"` to `TIER1_STATIC_CORE_TOOLS`. OpenCode's native `modelTools()` already hides `patch` on Gemini/Claude/Psionic and hides `edit`+`write` on GPT-5, so static schema tokens never double-count. |
| **G2** | **P0 Overlap** | `@opencode/core` `tool/plugin/session-search.js` vs. [`conversationSearch.ts`](../../web/src/opencode/conversationSearch.ts) | **Duplicate past-chat search tools in `<dynamic_tool_catalog>`.** OpenCode `v2.4.3` registers built-in `session` namespace tools (`search`, `read`) backed only by local `opencode.db`, while OpenAgents registers `openagents.search_conversations` indexing *both* local sessions AND Convex cloud-synced threads + sanitized `.jsonl` mirrors (`-68.5%` prompt tokens in `#14256`). Exposing both confuses tool selection and misses cloud history when the model picks `session.search`. | In `ctx.tool.transform`, remove/suppress redundant built-in `session_search` / `session_read` (or bind OpenCode's `session-search` plugin seam to `ConversationSearchIndex`) so **`openagents.search_conversations` + `read` on `.jsonl` mirrors** is the single canonical recall path. |
| **G3** | **P0 Bug / Overlap** | `@opencode/core` `tool-output.js` (`MAX_LINES=2000`, `MAX_BYTES=50KiB`) vs. [`oaWorkerHarnessPlugin.ts:1634,1999`](../../web/src/opencode/oaWorkerHarnessPlugin.ts#L1999) | **Two uncoordinated tool-output spillers + confined-read permission hole.** `oaWorkerHarnessPlugin` spills outputs `> 40,000` chars to `<sessionsDir>/<sid>/tool-outputs/<callId>.txt`. However, a `< 40,000`-char output with `> 2,000` short lines triggers OpenCode's internal `@opencode/ToolOutput` spiller first, writing to `<global.data>/tool-output/tool_<id>`—a directory **not** listed in `allowedReadDirs` (`oaWorkerHarnessPlugin.ts:1634`), causing `OA_AGENT_CONFINE_CWD=1` or external-dir permissions to block reading the spilled output! | Unify on one spill contract: enforce both char (`40K` cloud / `2.5K–8K` local) and line (`<= 1,800` lines) thresholds inside `replaceOversizedToolResult`, stamp `metadata.truncated = true` so OpenCode's `ToolOutput.truncate` no-ops (`if (result.metadata?.truncated !== undefined) return result`), keep `read` exempt on Cloud (`Infinity`), and whitelist OpenCode's `tool-output` dir as defense-in-depth. |
| **G4** | **P1 Cost / Latency** | `@opencode/plugin/effect/session.d.ts:72` (`experimental.model.resolve`) vs. [`OpenAgentsEngine.ts`](../../web/src/opencode/OpenAgentsEngine.ts) | **Unwired `experimental.model.resolve` hook.** OpenCode `v2.4.3` fires `experimental.model.resolve` with `{ sessionID, agent, kind: "primary" | "compaction" | "title" | "generate", model }` *before* building each request. Today, auxiliary `title` requests and read-only `explore` subagents inherit the session's heavy `gemini-4-neon-high` model unless manually overridden. | Wire `ctx.session.hook("experimental.model.resolve")` to route `kind === "title"` and read-only `explore` / `past_chat` subagents to fast/low-cost tiers (`gemini-4-neon-low` or local Psionic `Olmicro`), cutting subagent/auxiliary cost by `5x–10x`. |
| **G5** | **P1 UX / Safety** | [`oaWorkerHarnessPlugin.ts:1609,1697`](../../web/src/opencode/oaWorkerHarnessPlugin.ts#L1697) | **Missing degenerate `question` guard & two-step Smart Mode MCP escalation.** Models trained on older harnesses occasionally emit placeholder `question` calls when looking for offloaded tools (`todowrite`), or trigger immediate blocking permission modals on ambiguous MCP calls when a read-only alternative exists. | Add Cursor's `ask_question.degenerate` interceptor in `execute.before` (redirecting tool-hunt placeholders to `get_dynamic_tools` with zero UI modal) and two-step `<system_reminder>` retry (`requestApproval: true` + `blockReason`) before surfacing non-allowlisted MCP approval cards. |
| **G6** | **P1 Capability** | [`oaHarnessCore.ts:1040`](../../web/src/opencode/oaHarnessCore.ts) (`checkEditIntegrity`) | **Syntax/lint grounding only covers `.json` and `.py`; no Tier-2 `lsp` tool.** `EditGround` catches broken JSON/Python ASTs at zero LLM cost, but TypeScript (`web/`, `apps/desktop/`) and Coax (`coax/`, `psionic/`) have no Tier-2 `lsp` symbol/diagnostic tool (`diagnostics`, `goToDefinition`, `findReferences`), forcing broad `grep` or full `tsc` runs during symbol tracing. | Expose a lean Tier-2 `lsp` namespace (`lsp.diagnostics`, `lsp.definition`, `lsp.references`, `lsp.symbols`) backed by lazy workspace language servers / `coax check --json`, while keeping `Gemini38ToolEfficiencySection`'s rule: check diagnostics **once after an edit batch**, never after every single hunk. |
| **G7** | **P2 Maintainability** | `OpenAgentsEngine.ts` (`5,346` LOC), `oaHarnessCore.ts` (`4,413` LOC), `oaWorkerHarnessPlugin.ts` (`3,079` LOC) | **`510 KB` monolith concentration across 3 files.** Mirroring Claude Code's fragile `messages.ts` (`5,512` LOC) and `claude.ts` (`3,419` LOC), packing prompt builders, compaction, loop guards, store sync, subagent projection, and permission hooks into 3 giant files increases merge friction and cognitive load. | Decompose `web/src/opencode/` into focused Effect sub-modules (`prompts/`, `guards/`, `compaction/`, `tools/`, `permissions/`, `subagents/`, `telemetry/`) while keeping `index.ts` public exports 100% backward-compatible. |

---

## Part III — Definitive Tool Strategy: What Tools We Use & Exact Circumstances

### 3.1 The Canonical Two-Tier Tool Roster

OpenAgents enforces **strict single-tool ownership**: every action class maps to **one** canonical tool, partitioned into **Tier 1 (Static Core)** and **Tier 2 (Dynamic On-Demand)**.

#### Tier 1: Static Core Tools (`<= 5,000` Schema Tokens, Sorted Deterministically, 0 Cache Invalidations)

| Tool ID | Source | Concurrency & Mutability | Spill Policy | Active Profiles | Canonical Purpose |
|---|---|---|---|---|---|
| **`read`** | OpenCode built-in | **Parallel-safe**, Read-only | **Cloud:** `Infinity` (self-bounded slice/bytes; never spilled to disk)<br>**Local `<=32K`:** `1.8K–6K` chars | All | Read source files, line ranges (`offset`/`limit`), images, PDFs, video (up to `1 GiB` on Gemini), spilled `tool-outputs/*.txt`, live `terminals/*.txt`, `.jsonl` transcripts, and `mcps/*/INSTRUCTIONS.md`. |
| **`glob`** | OpenCode built-in | **Parallel-safe**, Read-only | `12K` preview + disk spill (`40K` threshold) | All | Fast path/filename pattern discovery (`**/*.ts`, `src/**/auth*`) respecting ignore rules. |
| **`grep`** | OpenCode built-in (`rg`) | **Parallel-safe**, Read-only | `12K` preview + disk spill (`40K` threshold) | All | Fast ripgrep regex/literal content search across files (`pattern`, `path`, `include`). |
| **`edit`** | OpenCode built-in | **Path-serialized** (`FileOperationLockManager`), Mutating | `12K` preview | Non-GPT-5 (`Neon`, `Claude`, `Grok`, `Psionic`) | Surgical exact-substring (`oldString` -> `newString`) modification of an already-`read` file. |
| **`write`** | OpenCode built-in | **Path-serialized** (`FileOperationLockManager`), Mutating | `12K` preview | Non-GPT-5 (`Neon`, `Claude`, `Grok`, `Psionic`) | Creating new files or intentionally replacing a complete small file (`<= 100` lines) already read in full. |
| **`patch`** | OpenCode built-in | **Path-serialized** (`FileOperationLockManager`), Mutating | `12K` preview | **GPT-5 / Codex ONLY** (via OpenCode `usesPatch`) | Multi-hunk / multi-file unified patch application (`edit` & `write` automatically hidden by `modelTools`). |
| **`shell`** | OpenCode built-in (`bash` alias) | **Input-dependent** (parallel for verified RO commands; serial for builds/mutations) | `12K` preview (`40%` head + `60%` error tail + `L_start..L_end` disk spill) | All (Coordinator excluded) | Compilers, test suites, linters, package managers, `git`, concise verification scripts, and background dev servers/daemons. |
| **`question`** | OpenCode built-in | **Interactive barrier** (`requiresUserInteraction`) | N/A | Cloud + Local `>= 16K` (omitted `<= 8K`, stripped in subagents) | Upfront structured multiple-choice user disambiguation (`2–4` options, `(Recommended)` first) on genuine material ambiguity. |
| **`ack_notification`** | OpenAgents static plugin tool | **Zero-side-effect terminator** | N/A | Cloud Google/Gemini models (statically present on all turns) | Quietly terminates an autonomous `<background-result>` wakeup turn when zero user output and zero follow-up work are needed. |
| **`get_dynamic_tools`** | OpenAgents static gateway | **Parallel-safe**, Read-only | `12K` preview | Cloud `>= 64K` (omitted on `<= 32K` Local Psionic) | 5-mode lazy schema & description lookup across `openagents` and connected MCP namespaces. |
| **`call_dynamic_tool`** | OpenAgents static gateway | **Inherits target tool's** locks, permissions & hooks | Inherits target spill budget | Cloud `>= 64K` (omitted on `<= 32K` Local Psionic) | Unified `{ namespace, toolName, arguments }` dispatcher with wrong-namespace & flattened-arg self-healing shims. |

> [!IMPORTANT]
> **Why `"bash"` Is an Alias, Never a Second Schema:** `TIER1_STATIC_CORE_TOOLS` permits `"bash"` only if an upstream config aliases it, never alongside `"shell"`. Exposing both `shell` and `bash` wastes ~700 schema tokens and splits `ToolPulse` call-signature tracking unless canonicalized. `canonicalizeToolCallInput` maps both to `"shell"`.

---

#### Tier 2: Offloaded Dynamic Tools (`<dynamic_tool_catalog>` One-Liners, Zero Turn-1 JSON Schema Tax)

| Namespace & Tool(s) | Underlying Implementation | Concurrency / Isolation | Exact Role |
|---|---|---|---|
| **`openagents.subagent`** | OpenCode `subagent` + `experimental.model.resolve` + `forkTurns` | Async background or parallel child sessions; `worktree` for concurrent writers | Spawns typed specialists: `explore` (fast RO codebase scout), `past_chat` (fast transcript archaeologist), `verify` (independent clean-room E2E verifier), or `worker` (isolated implementation slice). |
| **`openagents.todowrite`** | OpenCode `todowrite` | Session-scoped state | Structured live task checklist for complex multi-phase work (`>= 4` deliverables or `/goal` mode). Kept out of Tier 1 to eliminate 2-step checklist chatter. |
| **`openagents.skill`** | OpenCode `skill` + `2%` MRU catalog budget | Inline prompt injection or forked execution | Loads domain-specific `SKILL.md` playbooks (`coax-pitfalls`, `arxiv`, `desktop-ship-verify`, etc.) on demand when task triggers match. |
| **`openagents.search_conversations`** | OpenAgents SQLite FTS5 + `.jsonl` mirrors (`conversationSearch.ts`) | **Parallel-safe**, Read-only | Searches local `opencode.db` + cloud-synced Convex threads via boolean `AND` keywords; returns `.jsonl` paths + line numbers for targeted `read`/`grep`. *(Replaces duplicate `session.search`/`session.read`.)* |
| **`openagents.memory_remember` / `revise` / `forget` / `search`** | Hash-chained `VerifiedMemoryLedger` (`verifiedMemory.ts`) | Serialized append-only JSONL + gitleaks secret scan | Durable cross-session facts (`user`, `project`, `session` scopes) with explicit revision provenance (`correction`, `update`, `resolve`). |
| **`openagents.workspace_map`** | Merkle + 256-bit SimHash (`workspaceIndex.ts`, `< 600 ms`) | **Parallel-safe**, Read-only | Returns top ranked architectural landmarks (routers, schemas, entrypoints) on cold unfamiliar-repo entry without paying a permanent system-prompt tax. |
| **`lsp.diagnostics` / `definition` / `references` / `symbols`** | Lazy workspace LSP / `coax` compiler bridge *(Wave 3B)* | **Parallel-safe**, Read-only | Exact type-resolved symbol definitions, call-site references, and post-batch compiler/linter diagnostics without shell startup overhead. |
| **`openagents.webfetch` & `websearch`** | OpenCode `webfetch` (HTML->MD) & `websearch` | **Parallel-safe**, Read-only (domain policy gated) | External documentation, live URLs, library changelogs, and web research when answer is not in repo/vendored `.d.ts`. |
| **`artifact.create` / `read` / `update` / `delete`** | OpenCode `artifact` + Desktop/Web `oa-artifact://` | Session-scoped versioned (`v1..vN`) | Standalone interactive HTML/SVG/Mermaid/Chart previews and extensive persistent visual reports. |
| **`automation.create` / `list` / `pause` / `resume` / `delete`** | OpenCode `automation` | Persistent cron / event triggers | User-requested recurring background automations (`/schedule`, `/automation`). |
| **`opencode.worktree_create` / `list` / `remove`** | OpenCode `worktree` (`git worktree` / APFS CoW) | Repo-isolated directory | Creating/cleaning isolated git worktrees when branching parallel experiments mid-session. |
| **`openagents.execute` *(Opt-in / Ablation-Gated)*** | OpenCode `@opencode/codemode` (`execute`) | Sandboxed Bun/JS runner; inner calls hit `execute.before` | Programmatic multi-tool fan-out/aggregation script when `>= 8` structured MCP/API calls would otherwise require sequential LLM turns. |
| **`<mcp-server-id>.*` + `list_mcp_resources` / `read_mcp_resource`** | `DynamicToolRegistry` + `<session>/mcps/<ns>/` disk projection | Two-Step Smart Mode approval gate | Connected 1P/3P MCP tools (GitHub, Linear, Figma, Chrome DevTools, Desktop Computer Use `app-cu-helper`). |

---

### 3.2 Situational Tool-Routing Playbook ("What Tool to Use in What Circumstances")

Every system prompt, tool description, and eval rubric in OpenAgents must reinforce the **exact same situational routing boundaries** below—zero mixed signals.

#### A. Codebase Discovery, Search & Reading

| Circumstance | USE THIS TOOL | DO NOT USE | Exact Operational Rule |
|---|---|---|---|
| **Known file path** (small/medium file `<= 400` lines) | **`read`** (full file, 1 call) | `shell` (`cat`, `head`, `tail`, `sed -n`), multiple 50-line `read` slices | *"Read once, read enough."* Reading 1 contiguous range costs 1 round-trip; 5 micro-slices cost 5 round-trips + `5x` thinking overhead. |
| **Known large file** (`> 400` lines) | **`grep`** (on that `path`) -> **`read`** (`offset`, `limit` `200–350` lines) | Blindly paging `read` `1..100`, `101..200`, `201..300` | Locate the exact symbol/section line numbers via `grep` first, then read one contiguous window covering the function and its types. |
| **Finding files by name, extension, or folder layout** | **`glob`** (`1–2` parallel calls) | `shell` (`find`, `ls -laR`, `tree`), `workspace_map` on known dirs | `glob` returns clean workspace-relative paths, honors `.gitignore`, and never triggers macOS TCC prompts. |
| **Finding exact symbols, strings, imports, or error text** | **`grep`** (batch `2–4` independent queries in parallel) | `shell` (`rg`, `grep`), `subagent` for 1–3 simple queries | Scope `path` / `include` whenever the package (`web/src/`, `psionic/`) is known. Never spawn a `6–12s` subagent for a `60 ms` `grep`. |
| **Tracing overloaded method definitions, interface implementers, or exact type usages** | **`lsp.definition` / `lsp.references`** *(when available)* -> fallback `grep` | Guessing among 40 identically named `.get()` / `.update()` matches | Lexical `grep` excels at unique identifiers; `lsp` wins on common method names (`execute`, `render`, `parse`), re-exports, and type aliases. |
| **Cold start in a large, unfamiliar repo with no `AGENTS.md` / obvious layout** | **`openagents.workspace_map`** (1 call via `call_dynamic_tool`) + `glob` | Reading 15 random files or injecting trees into `system` | Gives top Merkle+SimHash landmarks (routers, DB schemas, entrypoints) in `< 600 ms` with zero permanent system-prompt tax. |
| **Open-ended, multi-hop exploration across `>= 5` unfamiliar subsystems** (*"How does auth flow from iOS -> Convex -> WorkOS -> Neon?"*) | **`openagents.subagent`** (`agent: "explore"`, fast model tier) | Dumping `30–60 KB` of exploratory `grep`/`read` dead ends into the main context | Keeps raw search noise inside a cheap disposable child window; returns a compact `< 1,000`-token `file:line`-cited brief to the parent. |
| **Inspecting oversized spilled tool output (`tool-outputs/<id>.txt`) or live terminal (`terminals/<id>.txt`)** | **`grep`** on the spill file -> **`read`** (`offset`, `limit`) | Re-running the slow `shell` command hoping for shorter output | Spill previews already include `40%` head + `60%` tail + omitted `lines L_start..L_end`; inspect only the omitted middle lines you actually need. |

#### B. Editing, Creating & Refactoring Files

| Circumstance | USE THIS TOOL | DO NOT USE | Exact Operational Rule |
|---|---|---|---|
| **Modifying an existing file (1 to ~8 hunks)** on Gemini / Claude / Psionic | **`edit`** (after `read` in current session) | `write` (full overwrite), `shell` (`sed -i`, `awk`, `python3`, `cat <<EOF`) | Group related changes to the same file cleanly; **never call `read` right after `edit` just to check if `edit` worked**—the tool output + `EditGround` already confirm it. |
| **Modifying files on GPT-5 / Codex models** | **`patch`** | `shell` `git apply <<EOF` / `python3` | OpenCode's `modelTools` exposes `patch` natively to patch-RL-trained models; `FileOperationLockManager` serializes target paths safely. |
| **Creating a brand-new file** (or rewriting a tiny `< 100`-line config already read in full) | **`write`** | `shell` (`cat <<'EOF' > file`, `echo >`) | `write` tracks `MemTrace` hashes, reconciles mounted persistent stores, runs `EditGround` + secret checks, and records `SessionRevert` snapshots. |
| **Mechanical, identical rename/codemod across `>= 15` files** (e.g., renaming an import specifier across 40 test files) | **`shell`** (bounded deterministic script / `sd` / `node -e`) **FOLLOWED IMMEDIATELY by `git diff --stat` + typecheck** | 40 sequential `edit` turns burning 40 LLM prefill rounds | **The sole approved exception for `shell` file mutation.** Because `oaWorkerHarnessPlugin` snapshots `git status --porcelain` around `shell` (`#14227`), all modified files still register in `MemTrace` and `editEpoch`. |

#### C. Shell Execution, Builds, Tests & Background Processes

| Circumstance | USE THIS TOOL | DO NOT USE | Exact Operational Rule |
|---|---|---|---|
| **Running builds, typechecks, targeted tests, linters, or `git`** | **`shell`** (foreground, explicit timeout, `&&`-chained) | Running `tsc`, `vitest`, and `git status` as 3 separate serial turns | Finish all coupled edits across files **first**, then run verification **once** per edit batch (`pnpm --dir web check && pnpm --dir web test <target>`). |
| **Starting a dev server, watcher, or >2-minute build/benchmark** | **`shell`** (background / async mode; let `<background-result>` wake you) | `shell` (`sleep 5 && cat build.log` polling loops!) | **Zero polling.** Never run `sleep N` to wait on background work. Either do orthogonal parallel work or end the turn and wait for reactive `<background-result>`. |
| **Woken by `<background-result>` that succeeded cleanly with nothing to report** | **`ack_notification`** (sole call) | Writing filler chat (*"Background task finished!"*) or inventing unrequested work | Prevents empty-reply errors and notification spam while keeping tool schemas 100% cache-stable. |
| **Non-trivial arithmetic, byte-offset math, hash verification, or CSV/JSON aggregation** | **`shell`** (`python3 -c "..."` or `node -e "..."`, `< 5s`) | Mental LLM arithmetic | Deterministic 1-liner verification eliminates off-by-one and checksum hallucinations. |
| **Fan-out orchestration over `>= 8` structured dynamic/MCP tool calls** | **`openagents.execute`** (`@opencode/codemode`, when enabled) | 10+ back-and-forth LLM turns copying JSON IDs from tool A into tool B | Runs a single typed JS/TS block inside OpenCode's Code Mode sandbox while still routing every inner tool call through `execute.before` permissions. |

#### D. Planning, Clarification, Memory & Multi-Agent Delegation

| Circumstance | USE THIS TOOL | DO NOT USE | Exact Operational Rule |
|---|---|---|---|
| **Genuine material requirement ambiguity** (multiple valid product behaviors, destructive tradeoff) | **`question`** (upfront, `2–4` concrete options, `(Recommended)` first) | Guessing silently, or appending *"Would you like me to also...?"* at the end | Never ask what 1 `grep`/`read` in the repo can answer. Clarify upfront, then execute completely. |
| **Multi-phase project (`>= 4` distinct deliverables or `/goal` session)** | **`openagents.todowrite`** (via `call_dynamic_tool`) | Calling `todowrite` on Q&A or 1–3 file bugfixes | Keeps long-horizon progress visible in UI without taxing simple coding turns. |
| **Recalling prior chats / user decisions from earlier days or devices** | **`openagents.search_conversations`** (`1–3` keywords) -> **`read`** `.jsonl` slice | `shell` `sqlite3` / `rg ~/.openagents` archaeology | Proven `-68.5%` fewer prompt tokens and `-41.3%` faster wall time on live Neon (`#14256`). |
| **Saving durable user preferences, repo invariants, or corrections** | **`openagents.memory_remember` / `memory_revise`** | Stuffing transient task notes into Verified Memory, or editing `AGENTS.md` unasked | Hash-chained, secret-scanned, and injected cleanly via `<context_delta>` without busting turn-0 cache. |
| **Parallel independent implementation across disjoint modules (`2–4` slices)** | **`openagents.subagent`** (`agent: "worker"`, `worktree` isolation or disjoint path locks) | Editing overlapping files concurrently in one checkout | Parent synthesizes exact `file:line` specs first (never *"based on your findings"*), launches workers in parallel, and runs unified verification after merge. |
| **Verifying `/goal` completion before `[GOAL_COMPLETE]`** | **`openagents.subagent`** (`agent: "verify"`, read + `shell` only) | Author agent grading its own homework from memory | Independent clean-context verifier re-reads every acceptance criterion and executes real E2E checks. |

---

### 3.3 Model-Family & Execution-Surface Profiles

OpenAgents resolves one of **six explicit capability profiles** at session/request start (`oaWorkerHarnessPlugin` + `experimental.model.resolve`):

| Profile | Target Models / Context | Static Tier-1 Tools | Dynamic Tier-2 (`get/call_dynamic_tool`) | System Prompt Budget | Inline Spill Preview | Read-Only Spin Cue | Compaction Mode |
|---|---|---|---|---|---|---|---|
| **1. Cloud Frontier Standard** | `gemini-4-neon` (`200K–300K`), `claude-opus/sonnet` (`200K`), `grok` (`256K`) | `read`, `glob`, `grep`, `edit`, `write`, `shell`, `question`, `[ack_notification on Google]`, `get_dynamic_tools`, `call_dynamic_tool` (`9–10` tools, `~4.8K` tok) | **ON** (`openagents.*`, `lsp.*`, `artifact.*`, `automation.*`, MCPs) | `~1,600–2,400` tok (byte-frozen + `2%` MRU skill/rule cap) | `12,000` chars (`40%` head / `60%` tail + `L_start..L_end`); `read = Infinity` | `24` steps (or Layer-2 `ready_to_edit` cue) | **Speculative** (`Start 0.75` / `Persist 0.92`, `50K` growth guard) |
| **2. Cloud Patch Family** | `gpt-5*` / OpenAI Codex (`200K–400K`) | Same as Profile 1 **except `patch` replaces `edit` + `write`** (`8` tools, `~4.5K` tok) | **ON** | Same as Profile 1 | `12,000` chars; `read = Infinity` | `24` steps | **Speculative** (`0.75` / `0.92`) |
| **3. Local Psionic 32K–64K** | `psionic/inkling-2-mini` (`32K`), `psionic/olmicro-2.7b` (`64K`), `ergo` | **Direct-only (`7` tools):** `read`, `glob`, `grep`, `edit`, `write`, `shell`, `question` *(zero `execute`, `subagent`, `dynamic_tools` overhead)* | **OFF** (`memory_*` direct only at `> 16K`) | **Strictly `< 2,200` UTF-8 bytes** (`buildCompactLocalCodingSystemPrompt`, SWA-friendly) | `6,000` chars (`8,000` threshold) across **all** tools incl. `read` | **`18` steps** (`PSIONIC_READ_ONLY_SPIN_CUE_STEPS`) | **Synchronous 10% buffer** (`keep: 2048` tok, post-compact target `<= 12K` tok) + async Olmicro sidecar |
| **4. Local Psionic Constrained (`8K–16K`)** | Small/quantized laptop profiles (`8K` / `16K`) | **Minimal (`6` tools at `8K`):** `read`, `glob`, `grep`, `edit`, `write`, `shell` (`question` added at `16K`) | **OFF** | **`< 1,400` bytes** (omits git/multi-repo dumps) | `1,800` chars (`8K`) / `3,000` chars (`16K`) | **`12` steps** | Tight `<= 3,000`-char summary + cooldown guard |
| **5. Fast Subagent Scout (`explore` / `past_chat`)** | `gemini-4-neon-low` / Flash or local `Olmicro 450M–1.4B` | **Read-only (`3–4` tools):** `read`, `glob`, `grep` (+ `search_conversations` on `past_chat`) | **OFF** (`preserveTaskTool: false` — zero recursive subagent spawns) | Ultra-slim (`< 800` tok; **strips `AGENTS.md`, skills, and `gitSnapshot`**) | `8,000` chars | Hard cap `15–25` steps, then summarize | Single-pass (returns `< 1,000`-tok cited report before filling window) |
| **6. Coordinator Leader (`/teamwork`)** | `gemini-4-neon-high` / `claude-opus` | **Orchestration-only (`5–6` tools):** `subagent`, `question`, `todowrite`, `read`, `glob`, `grep` *(zero direct `edit`/`write`/`shell`)* | Scoped (`search_conversations`, `artifact.*`, PR/issue MCPs) | 4-Phase Coordinator Rubric (`Research -> Synthesis -> Implementation -> Verification`) | `12,000` chars | N/A | Speculative (`0.75` / `0.92`) |

---

## Part IV — The Agent Loop ("All the Core Meat")

### 4.1 End-to-End 10-Stage Turn Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Stage0_Admit: User Prompt / Steer / <background-result>
    Stage0_Admit: 0. Admission, Steer Preemption & Model Resolve\n- Pin originalUserGoal & initialDirtyPaths\n- Preempt thinking stream (<400ms) on user steer\n- Route model tier via experimental.model.resolve

    Stage0_Admit --> Stage1_Context
    Stage1_Context: 1. Frozen Prefix & Tail Delta Assembly (session.hook context)\n- Partition-sort Tier-1 tools (<=5K tok)\n- Freeze system[] + Today's date + session-start git snapshot\n- Budget skills/rules (<=2% window, 50% MRU)\n- Append <context_delta> & delayed LongReasoningReminder at tail only

    Stage1_Context --> Stage2_Survival
    Stage2_Survival: 2. Pre-Call Context Survival\n- Hold ObsMask if speculative snapshot active\n- Apply break-even Epoch ObsMask (Cloud >=65%/200K, Local >=80%+25% reclaim)\n- Speculative Compaction: async Start @ 0.75, <50ms Persist cutover @ 0.92\n  (Compact-Bench + MemTrace SHA-256 + <=5 Working-Set files + 50K GrowthGuard)

    Stage2_Survival --> Stage3_Stream
    Stage3_Stream: 3. Provider Transport & In-Stream Guards\n- Zstd >=32KiB uplink compression (entropy <=0.72)\n- Replay model-tagged geminiThoughtSignature\n- SingleMessageLoopDetector (<500ms SSE period-p abort)\n- Psionic dynamic repeat-penalty escalation (Level 0/1/2)

    Stage3_Stream --> HasToolCalls: Stream Complete (keyed on tool_call blocks, NEVER stop_reason)
    HasToolCalls --> Stage4_PreTool: tool_call blocks > 0
    HasToolCalls --> Stage8_IdleGate: 0 tool_call blocks (or ack_notification)

    Stage4_PreTool: 4. Validation, Permissions, Locks & Loop Gate (execute.before)\n- Self-heal direct Tier-2 calls, wrong namespaces & flattened args\n- Intercept degenerate placeholder question -> get_dynamic_tools\n- Enforce TCC/CWD guard, OpenCode AST ShellPermissions & 2-Step MCP Gate\n- Sliding-window 16-call check (#2 warn, #3 hard-block w/ cached output, #5 FireLoop)\n- Acquire FIFO per-path mutexes (FileOperationLockManager) for edit/write/patch

    Stage4_PreTool --> Stage5_Exec: Parallel RO Batch / Locked Serial Mutation
    Stage5_Exec: 5. Native Tool / Dynamic MCP / Subagent Execution\n- Parallel read/glob/grep/lookup; FIFO-locked file writes\n- Subagents run async w/ reactive <background-result> inbox

    Stage5_Exec --> Stage6_PostTool
    Stage6_PostTool: 6. Post-Tool Grounding & Spill (execute.after)\n- Release file locks; diff git status around shell (#14227)\n- Unified 12K head+tail disk spill (L_start..L_end, metadata.truncated)\n- Append zero-LLM cues: Blind-Edit, EditGround, DepSync,\n  Failure Inertia, PMCoder BACKTRACK, Read-Only Spin, Step Wrap-Up

    Stage6_PostTool --> Stage7_Rollover
    Stage7_Rollover: 7. Post-Batch Queue Drain & Step Budget\n- Drain user steer / <background-result> notifications between steps\n- Check maxTurnSteps (80 standard; unbounded /goal w/ evaluateGoalContinuation)
    Stage7_Rollover --> Stage1_Context: Next Step in Turn

    Stage8_IdleGate: 8. End-of-Turn FaithCheck & Indexing (experimental.idle)\n- Quiet exit if ack_notification accepted\n- Verify reply claims vs deterministic receipts (tests, edit-after-test, commit, push, cloud sandbox)\n- 1-shot synthetic resume retry if ungrounded; else write .jsonl mirror & FTS5 index
    Stage8_IdleGate --> Stage1_Context: FaithCheck Retry (max 1)
    Stage8_IdleGate --> [*]: Turn Complete (Emit Convex Sync & Diagnostics)
```

---

### 4.2 Deep Specifications of Each Core Loop Subsystem

#### 1. Streaming Dispatch & Concurrency Scheduling
- **Continuation Truth:** Never rely on provider `stop_reason === "tool_use"` (which drifts across gateways, drops on partial streams, and misreports mixed `tool_use` + `max_tokens` cutoffs). A turn continues if and only if one or more tool-call parts were emitted and not halted by `FireLoop` or user abort.
- **Parallel-Read / Locked-Write Batching:**
  - Read-only calls (`read`, `glob`, `grep`, `get_dynamic_tools`, `search_conversations`, `workspace_map`, `lsp.*`) execute concurrently in a single step.
  - File mutations (`edit`, `write`, `patch`) acquire canonical-path locks in FIFO `BigInt` arrival order via `FileOperationLockManager` (`oaHarnessCore.ts`), wired to `AbortSignal` cleanup so aborted calls splice cleanly out of the wait queue without deadlocking sibling calls or concurrent subagents.
  - Mutating `shell` commands run serially with `git status --porcelain` before/after snapshots (`captureShellMutationSnapshot` -> `detectShellModifiedFiles`) so script-driven file changes update `MemTrace` and `editEpoch` identically to `edit`/`write`.

#### 2. The Inner Edit–Lint–Verify Loop
Our audits of Cursor `3.31` (`Gemini38ToolEfficiencySection`), Claude Code (`FileEditTool` + `LSPDiagnosticRegistry`), and our own Neon/Carbon traces (`#13435`, `#14258`) establish the exact optimal inner loop:
1. **Bounded Locate (`1–3` steps):** Parallel `glob` + `grep` (plus `lsp.references` if needed) -> contiguous `read` of target files and direct callers.
2. **Read-Before-Edit Enforcement:** Editing an unread file triggers OpenCode's staleness check / `ToolPulse` Blind-Edit warning; files modified externally on disk since last `read` are flagged by `MemTrace` SHA-256 checks.
3. **Batched Edits, Zero Confirmation Re-Reads:** Combine related hunks per file and complete coupled edits across files before running `shell` builds/tests. Never waste a step calling `read` right after `edit`.
4. **Instant Zero-LLM Post-Edit Cues (`execute.after`):**
   - `EditGround` validates syntax immediately (`.json`, `.py`, plus fast incremental TypeScript/Coax diagnostics when available) and appends errors directly to the `edit` tool result.
   - `DepSync` greps untouched sibling files when an edited hunk changes exported function/type signatures, surfacing downstream consumers before running a slow full build.
5. **Single Chained Verification Command:** Run targeted typecheck + unit/E2E tests once via `shell` (`&&` chaining, bounded timeout). If `>= 2` consecutive test runs fail or the same file is patched `>= 3` times (`sameFileChurn >= 2`), `PMCoder BACKTRACK` injects `<system-reminder>[PMCoder Phase: BACKTRACK]` instructing the model to inspect `git diff` across all coupled invariants instead of local symptom patching.

#### 3. Five-Layer Deterministic Anti-Thrash & Loop Defense
Every runaway failure mode observed across `ses_dcfd6918cffeLUmlyjCY3nA2lD` (`245` requests) and frontier Neon traces is blocked by a dedicated deterministic breaker:

| Layer | Mechanism | Trigger | Deterministic Action |
|---:|---|---|---|
| **1. Mid-Stream** | **`SingleMessageLoopDetector`** (`neonProviderPlugin`, `psionicProviderPlugin`) | Character-level period-$p$ single-line or multi-line block repetition during SSE (`>= 5` text frames / `>= 12` `tool_json` frames; exempts code fences, box drawing, `minPeriod < 4` padding) | Aborts HTTP stream in **`< 500 ms`** (`streamLoopsAborted++`) before burning `32K–64K` `4x`-billed output tokens. |
| **2. Intra-Window Call Cycle** | **16-Call Sliding-Window Loop Breaker** (`oaHarnessCore.ts` `evaluateToolCallLoopWindow`) | Keyed on `(tool, canonicalInput, editEpoch)` across both exact repeats and periodic `A-B-A-B` / `A-B-C-A-B-C` cycles | **#2:** Appends `ToolPulse` warning in `execute.after`.<br>**#3:** **Hard-blocks in `execute.before`** and quotes the cached `420`-char result from the earlier call so the model already has the output!<br>**#5** (or `3` consecutive hard-blocks): Trips **`FireLoop` turn halt**. |
| **3. Analysis Paralysis** | **Read-Only Spin Transition Cue** (`oaWorkerHarnessPlugin.ts`) | `18` consecutive zero-edit steps on Local Psionic (`24` on Cloud) | Appends `[Harness: Read-Only Spin Budget]` cue forcing first edit or direct user answer (proven `-63%` cost on `#13435`). |
| **4. Reasoning Bloat** | **Delayed `LongReasoningReminder`** (`oaHarnessCore.ts`) | Per-step `reasoningTokens > 8,000` (coalesced across `delayCalls = 1`) | Appends tail `<system_reminder>` nudging concise reasoning without mutating `event.system` (`-18.9%` Neon cost in Wave 2). |
| **5. Induction-Head Degeneracy** | **Dynamic Sampler Repeat Escalation** (`psionicProviderPlugin.ts`) | Normalized reasoning SHA-256 repeat or post-`FireLoop` turn carryover on local models | Escalates sampler to Level 1 (`temp=0.85, pres=0.8, freq=0.25`) or Level 2 (`temp=1.0, pres=1.4, freq=0.5`) to break deterministic induction copying. |

#### 4. Three-Stage Context Survival & Compaction Pipeline
Instead of 7 brittle synchronous stages, OpenAgents runs three orthogonal, cache-aware stages:
1. **Stage A — Unified Execution-Time Disk Spilling (`sessionArtifacts.ts`):**
   - Non-`read` outputs exceeding `40,000` chars or `1,800` lines on Cloud (`2.5K–8K` chars on all tools for `<= 32K` Psionic) write atomically (`0600`, `50 MiB` LRU session quota) to `<sessionsDir>/<sessionId>/tool-outputs/<callId>.txt`, set `metadata.truncated = true` (suppressing duplicate `@opencode/ToolOutput` truncation), and return a **`12,000`-char inline preview** (`40%` head + `60%` error-preserving tail + exact 1-based omitted `lines L_start..L_end`).
2. **Stage B — Break-Even Epoch Observation Masking (`obsMask`):**
   - Never masks on low context utilization (`< 65%` / `< 200K` on Cloud; `< 80%` on Psionic).
   - Enforces prefill break-even math (`obsMaskBreakEven` on Cloud 0.1x cache pricing; `>= 25%` prefix reclaim `psionicObsMaskBreakEven` + `10`-turn cooldown on Local) and **freezes new mask epochs whenever a speculative compaction snapshot is in flight** so the warm prefix cache survives until cutover.
3. **Stage C — Two-Threshold Speculative Compaction (`speculativeCompaction.ts` + `oaHarnessCore.ts`):**
   - At `startRatio = 0.75`, snapshots `[0..K]` (`rawPrefixDigest`) in the background while live steps `K+1..N` keep streaming against the hot KV cache.
   - At `persistRatio = 0.92`, verifies prefix digest continuity and cuts over in **`< 50 ms`** to `[<conversation-checkpoint>, ...verbatimTail(K+1..N)]`, shifting `stickyContextDeltas` indices cleanly.
   - **Compaction Checkpoint Invariants:**
     - Byte-0 immutable `Active User Goal` (unwrapping nested `<conversation-checkpoint>` wrappers so Compactions #2..#N never drop the goal, `#14222`).
     - Verbatim `User Security & Scope Constraints` + `sanitizeNonUserTextForCompaction` (stripping quoted `User:`/`Human:` role-spoofing inside assistant/tool outputs).
     - `MemTrace` live SHA-256 disk-drift table (`ALIGNED`, `EDITED & DONE`, `STALE ON DISK`, `CMD SUPERSEDED`).
     - Scored Working-Set restoration (`<= 5` session-touched or newly-dirtied files, strictly excluding pre-existing `initialDirtyPaths`, landing `<= 12K` tokens on `32K` windows).
     - `50,000`-token `SummarizationGrowthGuard` + 3-consecutive-failure circuit breaker preventing compaction thrash loops.

#### 5. Subagent Orchestration, KV-Sharing Forks & Worktrees
- **Four Canonical Subagent Archetypes (`openagents.subagent`):**
  1. **`explore`:** Fast/cheap model tier via `experimental.model.resolve`; tools = `[read, glob, grep]`; `AGENTS.md` & `gitSnapshot` omitted; `subagent` tool stripped (`maxDepth = 1`); returns concise `path:line` citations.
  2. **`past_chat`:** Fast/cheap model tier; tools = `[search_conversations, read, grep]` confined to `<projectsDir>` `.jsonl` mirrors; distills cross-session history without bloating parent context.
  3. **`verify`:** Same or frontier tier; tools = `[read, glob, grep, shell]` (read-only + test execution; `edit`/`write`/`patch` denied); used at `/goal` milestones to independently run real E2E verification commands before `[GOAL_COMPLETE]`.
  4. **`worker`:** Frontier build tier; full Tier-1 coding tools; when `>= 2` workers mutate files concurrently, each runs in an **isolated Git/APFS CoW worktree** (`opencode.worktree_create`) with an appended `<worktree_notice>` translating parent repo paths to the child worktree root.
- **KV-Cache-Preserving Context Forks (`forkTurns`):**
  - When a parent spawns `N` parallel subagents that *need* the parent's in-flight architectural context and share the parent's exact model, `fork` mode preserves `(frozen system[], sorted Tier-1 tools[], model, messages[0..first], messages[end-forkTurns..end])` with identical placeholder tool-result blocks up to the final child directive—achieving near-100% prompt-cache hits across all `N` children (Claude Code Ch 18 + Cursor `subagent-fork.js`).

#### 6. Security, Permissions & Desktop/Cloud Execution Parity
1. **Bypass-Immune Ordering (`permission.hook("evaluate")` + `execute.before`):**
   - Explicit deny rules, macOS TCC / broad home-walk blocks (`checkBroadOrTccScan`), cross-session `.sync/` isolation, read-only system artifact dirs (`tool-outputs/`, `terminals/`, `mcps/`), and `.git/hooks` / bare-repo protections (`#29316`) **always evaluate first** and cannot be overridden by permissive modes or hooks.
2. **Two-Step Smart Mode Approval for Ambiguous Dynamic/MCP Calls:**
   - First ambiguous/mutating non-allowlisted MCP call returns an instant `<system_reminder>` tool error offering: *(a)* use a lower-privilege read-only path, or *(b)* re-invoke with `requestApproval: true` and `approvalReason`. Only explicit step *(b)* interrupts the human with an approval card.
3. **Three Execution Environments, One Agent Contract:**
   - **Interactive Local Code Mode (`apps/desktop/`):** Runs directly on the developer's workspace/worktree with OpenCode `ShellPermissions` AST scanning + per-path locks + `SessionRevert` checkpoints for zero-latency local `coax`/`pnpm`/`cargo` builds.
   - **Autonomous Desktop Cowork Mode (`apps/desktop/` Wave 4):** Boots an unprivileged Apple `Virtualization.framework` arm64 Linux micro-VM mounting *only* user-selected folders via `VirtioFS` (`hideJson` masking `.env`/SSH/credentials) over user-space `gvisor-tap-vsock` egress filtering.
   - **Cloud Sandbox / Hosted Mode (`web/` + `OpenCodeWorkerd`):** Runs inside ephemeral Linux containers with explicit `FaithCheck` git-push grounding (warning whenever a sandbox commit has not been pushed to GitHub).

#### 7. End-of-Turn `FaithCheck` Receipt Grounding (`experimental.idle`)
- Tracked per-turn deterministic receipts (`hasEdited`, `ranTest`, `lastTestOk`, `editedAfterTest`, `failedEditPath`, `gitCommitted`, `gitPushed`, `gitCommitFailed`, `gitPushFailed`) cross-check the assistant's final prose before the session goes idle.
- Claiming *"all tests pass"* after editing a file post-test (or after a non-zero exit code), claiming *"pushed to main"* without an exit-0 `git push`, or committing in an ephemeral Cloud Sandbox without pushing triggers **at most 1** automatic synthetic continuation (`ctx.session.synthetic({ resume: true })`) to run the missing check or report failure honestly.

#### 8. Layer 2 Local Semantic Sidecars (`HybridOffloadRouter` + Psionic Olmicro `275M–1.4B`)
Once fast quantized decode + FlashDecoding land on Psionic's bit-exact 64K Olmicro 4:1 GDN+NoPE runtime (`0.934 ms` state snapshot, `8.38 MiB` O(1) recurrent state), Layer 2 sidecars plug into `web/src/opencode/` under **strict Shadow Mode (`Ch 224`) + 4-Gate Quarantine (`Ch 274`)**:
- **Role A (`experimental.model.resolve` + `HybridOffloadRouter`):** Calibrated cost-utility tier routing (`local_olmicro` vs. `local_inkling` vs. `cloud_neon`) + `<= 2K`-token distilled Local -> Frontier rescue escalation when a local run hits `FireLoop`.
- **Role B (`execute.after` tail cue):** `275M` O(1)-state Trajectory Supervisor detecting semantic `scope_creep` or `ready_to_edit` 4+ turns before hard caps fire (strictly append-only at tail; zero prefix wipes).
- **Role C (`speculativeCompaction` background worker):** `450M–1.4B` 64K Olmicro compiling goal-conditioned working sets (`Verified Findings` + `Discarded Paths`), hash-checked by Layer 1 `MemTrace`.
- **Role D (`experimental.idle` pre-idle critic):** `275M` Semantic `FaithCheck` catching paraphrased partial-completion claims missed by regexes (capped at `1` retry; never overrides failing Layer 1 exit codes).

---

## Part V — Prioritized Implementation Roadmap & Verification Gates

Every item below maps to exact files in `web/src/opencode/` and `apps/desktop/` and carries a mandatory regression/ablation gate.

### Wave 3A — Immediate Seam & Tool-Routing Fixes (`web/src/opencode/`, 1–2 Days)

1. **Add `"patch"` to `TIER1_STATIC_CORE_TOOLS` (`dynamicTools.ts`):**
   - Restore native `patch` static availability for GPT-5/Codex models while keeping `edit`+`write` for Gemini/Claude/Psionic via OpenCode's `modelTools`.
   - *Gate:* Unit test verifying `event.tools` exposes `patch` (and not `edit`/`write`) on `openai/gpt-5*` and `edit`+`write` (and not `patch`) on `openagents/gemini-4-neon` with `<= 5,000` static tokens.
2. **Deduplicate Conversation Search (`oaWorkerHarnessPlugin.ts` `ctx.tool.transform`):**
   - Suppress/remove OpenCode's local-only `session.search` / `session.read` from `DynamicToolRegistry` so `openagents.search_conversations` is the single past-session search tool in `<dynamic_tool_catalog>`.
   - *Gate:* Assert `<dynamic_tool_catalog>` contains zero duplicate session-search entries; `cross_session_recall` (`p_csr_01`) passes with `0` regressions.
3. **Unify Tool-Output Spilling & Confined-Read Permissions (`sessionArtifacts.ts`, `oaWorkerHarnessPlugin.ts`):**
   - Enforce both `40,000`-char and `1,800`-line thresholds in `replaceOversizedToolResult`, set `metadata.truncated = true` so `@opencode/ToolOutput` does not double-spill, keep `read` `Infinity` on Cloud, and include OpenCode's `tool-output` dir in `allowedReadDirs` under `OA_AGENT_CONFINE_CWD=1`.
   - *Gate:* Vitest test with a `2,500`-line, `15 KB` output under `OA_AGENT_CONFINE_CWD=1` verifying spill + `read` follow-up succeeds with `0` permission denials.
4. **Wire `experimental.model.resolve` Tiered Model Routing (`oaWorkerHarnessPlugin.ts`, `OpenAgentsEngine.ts`):**
   - Route `kind === "title"` and read-only `explore` / `past_chat` subagents to fast/low-cost model tiers (`gemini-4-neon-low` or local Psionic when healthy) unless `inheritParentModel` is explicitly requested.
   - *Gate:* Live Paper-Lab subagent probe measuring `effectiveCostTokens` and `wallMs` delta (`OFF -> ON`).
5. **Add Degenerate `question` Interceptor & Two-Step Smart Mode MCP Approval (`oaWorkerHarnessPlugin.ts`):**
   - Bounce tool-discovery placeholder `question` calls back to the model with a `get_dynamic_tools` hint, and require explicit `requestApproval: true` retry on ambiguous non-allowlisted MCP mutations before prompting the user.
   - *Gate:* Vitest suite covering placeholder `question` interception + two-step MCP escalation.

### Wave 3B — Specialist Subagents, Tier-2 LSP & Modular Decomposition (`web/src/opencode/`, 3–5 Days)

1. **First-Class Specialist Subagent Profiles (`explore`, `past_chat`, `verify`, `worker`) + `forkTurns`:**
   - Enforce per-role tool allowlists, `AGENTS.md`/`gitSnapshot` stripping on one-shot scouts, `worktree` path-translation notices on parallel `worker` spawns, and byte-exact prefix preservation on same-model `fork` spawns.
2. **Tier-2 `lsp` Namespace (`lsp.diagnostics`, `lsp.definition`, `lsp.references`, `lsp.symbols`):**
   - Expose lazy TypeScript + Coax language-server / `coax check` queries via `DynamicToolRegistry` (`0` static Tier-1 schema tokens) and ablate on multi-file refactor probes.
3. **Modularize `web/src/opencode/` (Target `< 900` LOC per file):**
   - Split `oaHarnessCore.ts` (`4,413` LOC), `oaWorkerHarnessPlugin.ts` (`3,079` LOC), and `OpenAgentsEngine.ts` (`5,346` LOC) into `prompts/`, `guards/`, `compaction/`, `tools/`, `permissions/`, `subagents/`, and `telemetry/` while keeping `web/src/opencode/index.ts` exports unchanged.
   - *Gate:* `pnpm --dir web verify` (`tsc`, architecture checks, public-boundary checks, all Vitest suites) + `25/25` Paper-Lab non-regression.

### Wave 4 — Desktop Isolation Parity & Layer 2 Calibrated Local Sidecars (`apps/desktop/`, `psionic/`, `web/`)

1. **Sandboxed `oa-artifact://` (`lol-html` WASM) & `oa-mcp-app://` (`<= 256 KiB` string-only `postMessage`) in `apps/desktop/`** with tiered Electron preloads and worker-isolated `pty-host` / `shell-path` harvesting.
2. **Unprivileged macOS Cowork Linux Micro-VM (`Virtualization.framework` + `VirtioFS` `hideJson` + `gvisor-tap-vsock`)** giving autonomous local `/goal` sessions full parity with OpenAgents Cloud sandboxes.
3. **Out-of-Process Computer Use Safety Helper** enforcing all 5 `app-cu-helper` refusal invariants + `sessionHalo` border indicator before enabling OS GUI automation.
4. **Quantized `< 100 ms` Psionic Olmicro `275M–450M` Sidecars** promoted through `Ch 224` Shadow Mode + `Ch 274` 4-Gate Quarantine for `HybridOffloadRouter` escalation, O(1) Trajectory Supervision, and async 64K Working-Set Compaction.
