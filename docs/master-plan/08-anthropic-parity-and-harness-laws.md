# 08 — Full Anthropic Stack Parity, Frontier Harness Laws & Anti-Patterns

**Core Objective:** Achieve **100% functional parity with — and structural superiority over — the entire Anthropic developer & enterprise stack** (API, CLI harness, Desktop, Cowork/sandboxes, Projects/Artifacts, signed plugins, memory/compaction, voice, mobile, and enterprise compliance) while keeping Psionic Code's core permanently **thin, fast, open source, and vendor-independent**.

*(Companion strategy: [The Declaude Initiative](../anthropic/declaude-initiative.md) · [Budgeted Specialized Agent Plugins (`openagents/issue-closer`)](../plugins/05-budgeted-specialized-agents-and-issue-closer-spec.md) · [Pillar 1: Zeratul](./01-intelligence-and-zeratul.md) · [Pillar 2: Coalesce Surfaces](./02-surfaces-and-coalesce.md).)*

---

## 1. Ten-Domain Anthropic Parity Matrix

Businesses do not replace a coding-agent vendor just for a model endpoint — they switch when **every workflow their teams rely on** works identically or better on day one:

| # | Parity Domain | Full-Stack Target Capability | OpenAgents Native Implementation | Status / Milestone |
| :-: | :--- | :--- | :--- | :--- |
| **1** | **Wire & Inference API** | `POST /v1/messages` (SSE, tool use, thinking blocks, structured outputs), `/count_tokens`, `/batches`, `/models`, `/files` | OpenAgents Cloud & local daemon Anthropic-wire compatibility adapter (`DC-2`/`DC-3`) routing strictly **off Anthropic** to `Zeratul`, local `Psionic`, `--zdr` TEEs, or OpenAgents API Gemini 4 | `DC-2` / `DC-3` |
| **2** | **Coding Harness (CLI + Daemon)** | Hierarchical instructions, rules, custom agents, slash commands, hooks, MCP, worktree isolation, headless JSON streaming | `apps/psionic-code` (`psi`) + `PsionicEngine`: zero-config `CLAUDE.md` / `.claude/{agents,rules,commands}` / `.mcp.json` / `SKILL.md` support + `psi declaude audit\|migrate` (`DC-1`), `bypassPermissions` default | `DC-1` + Live |
| **3** | **Programmatic `Code Mode` & Batched Tools** | Multi-step sandboxed JS/TS tool batching replacing $O(N)$ single-file loops; resilient diff editing | Confined `execute_batch` with worker-isolated taint-valuation dry-run preflight, inner permission/hook checks (automatic de-opt if admin hooks target inner tools), unsettled-Promise deadlock guard, array-batched file/AST reads & edits, and **net-new LSP lint diffs** | Active Core Law |
| **4** | **Compaction, Continuity & Persistent Memory** | Zero-stall background compaction, cache-TTL preservation, bounded persistent memory, background consolidation, resilient reconnect | Background **prepare-ahead compaction** (`~0.1 s` swap surviving restarts) + 50–54 min pre-TTL warm compaction; **6-hour offline-wait turn pause** across laptop sleep/Wi-Fi drops; two-phase bounded index memory (`AGENTS.md` / `MEMORY.md` `<= 200` lines / `25 KB`) + async background consolidation | Active Core Law |
| **5** | **Desktop, Diffs & Interactive Artifacts** | Multi-pane workbench, fast code/diff review, interactive preview frames, instant launch | **Coalesce Tier-3 Pure-GPU Desktop** (`apps/psionic-desktop`: `0` Electron, `0` WebKit, `0.0%` idle CPU/GPU, `#15119` `< 50 ms` returning boot) + lightweight `DiffView` / Shiki / tree-sitter (**zero 15 MB Monaco bundle**) + zero-preload `'null'`-origin `MessageChannel` MCP App frames | Shipped + `#15122` |
| **6** | **Projects, Knowledge & Chat History** | Revisioned project instructions, indexed knowledge collections, shared team spaces, export/import | **Effuse + Coalesce** Projects & Knowledge on PostgreSQL 17 (`khala-sync-pg`, `#15140` `EC-M2b`/`M2d`) + `psi declaude import` preview-first Claude export importer (`ATIF-v2.0` + `OA3E v3` E2EE) | `#15140` + `DC-3` |
| **7** | **Signed Plugins, Mods & Eval Harness** | Signed plugin bundles, multi-realm hook isolation, CLI OAuth shims, automated plugin evals | `openagents-plugin.json` v2 (`Ed25519 + ML-DSA-65` + per-file SHA-256, fail-closed `verifyAndDemote`), `FenixNS` sandbox (`#15125`), host-refreshed OAuth CLI shims (`LastHopCredentialProxy`, zero refresh tokens inside sandboxes), and **`psi plugin eval`** (`--ablation with-without`, paired Wald CIs) gating `70/20/10` royalties | `#15124` + `#15125` |
| **8** | **Cowork Sandboxes, Cloud Agents & Computer Use** | Isolated Linux micro-VMs, persistent cloud workspaces, multi-step GUI/browser automation | Scale-to-zero Cloud Agents (`#15124`, `RFC 8693` passes) + `Fenix × Tassadar` (`FTE-v1.1` `<1 ms` `cowfs` + `/dev/tassadar`) + `Dockerfile.sandbox` + zero-key Managed Sandboxes & Browser + multi-step Computer Use with pre-click control verification | `#15124` + `#15125` |
| **9** | **Low-Latency Voice & Mobile Continuity** | Fast conversational voice, paired workstation control, mobile approvals, offline capability | Coalesce Mobile (`apps/psionic-mobile`): physical `iPhone 17 Pro Max` `120 Hz` on-device voice (`63.5 ms` Parakeet / `20.2 ms` causal Nemotron streaming) + `1.2–2.2 s` cloud voice, 3-path Cloud / Paired Host / Offline `PsionicService`, `#15036` E2EE lock-screen push, and bidirectional ACP (`@openagentsinc/effect-acp`) | Shipped + `#15127` |
| **10** | **Enterprise Governance, Identity & ZDR** | Workspaces, SSO/OIDC, per-agent identity, usage/cost analytics, ZDR, CMEK | Effuse Teams (`EC-M2a`), Enterprise `GET /api/v1/policy/self`, dedicated agent identity (**"Coworker, Not Impersonator"**), **zero per-seat tax (`#15123`)**, SQL `daily_credit_rollups` analytics (`EC-M2d`), hardware-attested `--zdr` Confidential H100/Blackwell TEEs, and `OA3E v3` / CMEK | `#15123` + `#15140` |

---

## 2. The Eight Frontier Harness Engineering Laws

Independent audits of modern coding harnesses converge on eight hard systems laws. Psionic Code enforces every one of them by construction:

1. **Dual-Regime Context Architecture (KV-Cache Prefix Immutability + `Zeratul` Micro-Contexts):**
   - In direct frontier-model sessions, **never** mutate Turn-0 or `system` prefix bytes mid-session on `/perm`, `cwd`, `/model`, `/mcp`, or plan-mode toggles — emit append-only tail deltas and assert prefix-hash continuity in CI (`prefixFingerprint.ts`).
   - In **`/agent zeratul`** sessions, break append-only bloat altogether by storing state in external deterministic Working Memory + `RLM` and compiling fresh `1K–4K` System-One contexts in `< 5 ms`.
2. **Thin Core, Static ~10-Tool Spine & Lazy 2-Tool Meta-Discovery:**
   - Keep static core tool schemas compact (`< 5,000` tokens). Route all MCP servers, vertical SaaS integrations, and third-party plugins behind two static meta-tools (`search_tool` + `use_tool`) — eliminating `10K–40K` tokens of idle schema bloat (`-44.8%` tokens in multi-MCP ablations) while never exposing raw OAuth tokens to child processes.
3. **Collapse $O(N)$ Single-File Turns into $O(1)$ Batched & Scripted Execution:**
   - On high-effort reasoning turns, round-trip count dominates cost and wall-clock time. Combine array-batched file/AST tools (`paths[]`, `files[]`) with worker-isolated programmatic `execute_batch` scripts, spilled-output `ref_id` search/slice, and pre-edit LSP snapshots that report **only net-new diagnostics**.
4. **Background Prepare-Ahead Compaction & 6-Hour Offline-Wait Resilience:**
   - Pre-compute compaction summaries asynchronously so context rollover swaps in `~0.1 s` (surviving restarts), compact proactively before 1-hour cloud KV-cache expiry (`50–54 min` idle), pause turns cleanly across laptop sleep or Wi-Fi drops for up to `6 hours`, and distinguish explicitly between tools that never started vs. tools that may have had side effects on interruption.
5. **Subagent Verification Receipts & Non-Blocking `async_rewake` Hooks:**
   - Subagents attach structured, machine-verified test-run receipts (commands, exit codes, scopes) so parent agents skip redundant full-suite reruns (`~3×` faster post-return completion).
   - Post-edit lint/typecheck shell hooks marked `async_rewake` run asynchronously off the critical path (`6.2 s → 0.1 s`) and wake an idle session **only** on failure.
6. **Autonomous PR/CI Loops with Dynamic Prompt-Injection Fencing:**
   - Background PR, CI, and review watchers track moving heads with bounded retry nudges, skip noise on cancelled checks, and wrap all untrusted external webhook/issue/PR payloads inside dynamically widened delimiter fences (`O(n)` fence escaping + out-of-fence actor provenance `owner | member | other`) so external content can never hijack tool or skill execution.
7. **Two-Phase Bounded Memory & Shared Team Skill Qualification:**
   - Cap always-loaded index memory strictly (`<= 200` lines / `25 KB`) with 2-stage manifest recall and async background consolidation. Team-shared skills pass automated credential scanning, immutable SHA-256 pre-share/pre-install review, local-edit archival on update, and separate setup-command approval.
8. **Zero-Drop Daemon Decoupling & Push Boundaries Down:**
   - Decouple thin UI clients from persistent `PsionicDaemonServer` / ACP hosts with lease pooling, stall watchdogs (`15 m` silent-turn recovery), and crash-safe journals — pushing safety, serialization, token-ID grammar constraints, and UI layout physics down into `#authority` Coax C11 and OS/GPU primitives.

---

## 3. Architectural Anti-Patterns We Explicitly Reject

Just as important as what we build is what we **refuse to pull into core**:

| Anti-Pattern Rejected | Why It Fails | OpenAgents Rule |
| :--- | :--- | :--- |
| **Omni-Channel Monolith Gravity ("Put everything in core")** | Absorbing 20 chat platforms, lifestyle gadgets, and vertical SaaS adapters into core causes `40×` repo bloat (`6M–16M` LOC), `12K–14K` Turn-1 boilerplate tokens, dozens of conflicting config stores, and 90-second cold starts. | **Thin Core, Monetized Edges:** Core owns only the coding/execution spine. Slack, Linear, media, trading, and vertical connectors live **outside core as eval-gated plugins** earning `70/20/10` royalties. |
| **Stacking Default-ON Hidden Background LLM Loops** | Turning on 3–4 hidden LLM loops by default (background review + prompt autopredict + LLM approval + eager 50% compression) silently burns user credits and saturates local GPU slots. | Millisecond **`Zealot` (`~2 ms`, `$0`)** handles reflex gating locally; any background generative loop is strictly opt-in, budget-capped, and visible in telemetry. |
| **Heavy UI & Runtime Bloat (`Monaco`, `Electron`/`WebKit` on Native Desktop, `Bun`, `v86` on Mobile)** | `15+ MB` Monaco bundles, multi-hundred-MB WebView wrappers, GPU-kit display-link freezes, vendor-captured runtimes, and `512 MB–1 GB` x86 emulators wreck cold boot, idle battery, and mobile Jetsam budgets. | **Coalesce Tier-3 Pure-GPU Desktop** (`0` WebKit, `0.0%` idle CPU/GPU), lightweight `DiffView`, Node `>= 24` + Effect `4.2.0` + Coax, and native `Fenix × Tassadar` (`~6 MiB` `OARP1` + C11 `/dev/tassadar`) on Mobile. |
| **Cleartext Relays, Client-Claimed IPC Ceilings & Unsandboxed Plugin Memory** | Cleartext LAN listeners, edge-terminated tunnels that buffer SSE and see plaintext prompts, fail-open IPC ceilings, and guest-writable Wasm allocator headers create catastrophic security breaks. | Mandatory **`OA3E v3` E2EE** across LAN and cloud relays, host-enforced `#authority` Coax admission, `LastHopCredentialProxy`, and `FenixNS` deny-by-default capability isolation. |
| **Python DSPy/GEPA Bridges & Unguarded Free-Text Prompt Optimization** | Nine historical free-text prompt-optimization attempts in this repo produced `0/9` verified wins (`b3662b64d6`), failed to transfer across models, and dragged dead Python optimizer stacks into production. | Keep typed Signatures, separated `DecisionSettings`, `$0` **`ReAnchor` 5-fold group-CV** (`reanchor.ts`), and `BinnedCalibrationMapV1` 100% native in Effect `4.2.0` + Coax, escalating to structural levers (`L-C`/`L-E`/`L-F`) under sealed holdouts ([dspy-jev](../research/dspy-jev/README.md)). |
