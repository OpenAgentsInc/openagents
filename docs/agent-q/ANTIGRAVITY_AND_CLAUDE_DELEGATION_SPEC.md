# Agent Q Sovereign External Delegation Specification: Google Antigravity & Claude Agent SDK

**Date:** 2026-12-06  
**Status:** Architecture & Implementation Specification (`v1.0`, targeting `v1.0.0-rc12+`)  
**Baseline:** `origin/main` @ `3d901a5b5e`  
**Scope:** End-to-end architecture, `#authority` policy proofs, tool & XML grammar wiring, streaming `LoopbackProviderProxy`, isolated git worktree verification & patch landing, bidirectional MCP context sharing, and unified Desktop / Web / CLI / SDK / MCP control enabling **Agent Q (`agent-q/agent-q`)** to delegate real coding, planning, debugging, and verification subtasks to **Google Antigravity (`agy acp` via `@openagentsinc/effect-acp`)** and **Anthropic Claude Code (`@anthropic-ai/claude-agent-sdk`)**.

**Companion Specifications:**
- [`MASTER_SPEC.md`](MASTER_SPEC.md) — Agent Q 5-layer full-stack architecture, `QSubagentManager` capability seam (§4.3), Effect v4 / Coax boundary (§5), Sovereign Cloud-Agent Control Plane (§6), and Two-Gate `#authority` Escalation (Q4)
- [`symbolic-reasoning-lessons.md`](symbolic-reasoning-lessons.md) — Epoch-Compiled Context, `QSymbolicStateLedger`, Four-Kind Step Algebra (`Operation | Judgment | Session | Controller`), Step-0 probes, Reversibility Lattice, and Expected-Total-Cost $\mathcal{L}(\pi)$
- [`PROGRAMMATIC_CONTROL.md`](PROGRAMMATIC_CONTROL.md) — Unified two-way Desktop UI ↔ Programmatic Control (`AgentQClient`, `oa-desktop agent-q`, `/v1/*` REST+SSE, OpenAI `/v1/chat/completions`, `/mcp/openagents`) and `/tbench`
- [`SPLIT_INFERENCE_EXECUTION_SPEC.md`](SPLIT_INFERENCE_EXECUTION_SPEC.md) — Decoupled `(QInferenceTarget, QExecutionTarget)` routing and `secretMasker` egress rules
- [`TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](TERMINAL_BENCH_HILLCLIMBING_SPEC.md) — Ch 247 exposure firewall, Ch 274 4-Gate Quarantine, and strict separation of `$0.00` local-only vs. hybrid cloud-delegated benchmark rows
- [`../apps/2026-12-03-antigravity-integration-spec.md`](../apps/2026-12-03-antigravity-integration-spec.md) & [`../antigravity/README.md`](../antigravity/README.md) — `agy` `1.5.22+` ACP JSON-RPC 2.0 wire reference, SHA-512 installer, OAuth/API-key/Vertex auth modes, and ToS compliance boundaries

> **Honesty & verification discipline (`AGENTS.md`):** OpenAgents already ships substantial Antigravity ACP and Claude Agent SDK plumbing on `origin/main`, **plus** a standalone Phase Q4 `QSovereignDelegateCommander` proof. However, **Agent Q (`agent-q/agent-q`) cannot actually delegate to Antigravity or Claude end-to-end in live sessions today** because nine concrete wiring, grammar, worktree, proxy, and `#authority` seams are either blocked or disconnected. Section 1 documents every shipped piece and every exact line-numbered blocker; Sections 2–9 specify the complete engineering plan and live E2E verification gates to make real delegation work.

---

## Table of Contents

1. [Ground-Truth Audit: What Exists Today vs. Why Agent Q Cannot Actually Delegate](#1-ground-truth-audit-what-exists-today-vs-why-agent-q-cannot-actually-delegate)
2. [Substrate Architecture: Antigravity (`agy acp` vs. Python SDK) & Claude Agent SDK](#2-substrate-architecture-antigravity-agy-acp-vs-python-sdk--claude-agent-sdk)
3. [Sovereign Commander Control Plane & Three Delegation Modes](#3-sovereign-commander-control-plane--three-delegation-modes)
4. [Unblocking Agent Q Tool Discovery, XML `<tool_call>` DFA & `Snapshot B` Cache Physics](#4-unblocking-agent-q-tool-discovery-xml-tool_call-dfa--snapshot-b-cache-physics)
5. [`#authority` Policy Wall, Taint Narrowing, Two-Gate Escalation & Streaming `LoopbackProviderProxy`](#5-authority-policy-wall-taint-narrowing-two-gate-escalation--streaming-loopbackproviderproxy)
6. [Structured Ledger Briefing, Hardened Worktree Lifecycle, Class-E Verification & Patch Landing](#6-structured-ledger-briefing-hardened-worktree-lifecycle-class-e-verification--patch-landing)
7. [Adapter Upgrades: Warm Antigravity ACP Router Pool, Claude Agent SDK Parity & Loop Guards](#7-adapter-upgrades-warm-antigravity-acp-router-pool-claude-agent-sdk-parity--loop-guards)
8. [Unified UX, Programmatic Control (`AgentQClient` / CLI / HTTP / MCP) & Benchmark Flywheel](#8-unified-ux-programmatic-control-agentqclient--cli--http--mcp--benchmark-flywheel)
9. [Wire Contracts (`protocols/proto/`) & Phased Implementation Roadmap (Waves D0–D5)](#9-wire-contracts-protocolsproto--phased-implementation-roadmap-waves-d0d5)

---

## 1. Ground-Truth Audit: What Exists Today vs. Why Agent Q Cannot Actually Delegate

### 1.1 Shipped Antigravity, Claude Agent SDK & Agent Q Delegate Assets (`origin/main @ 3d901a5b5e`)

| Subsystem | Canonical Path(s) | What Already Works on `origin/main` |
| :--- | :--- | :--- |
| **Effect ACP v1/v2 Client** | `packages/effect-acp/` | Full Effect v4 JSON-RPC 2.0 ACP client (`initialize`, `authenticate`, `session/{new,load,resume,list,fork,close,setConfigOption,setMode,prompt,cancel}`) + client handlers (`fs/*`, `session/request_permission`, `elicitation/create`) over stdio and HTTP. |
| **Antigravity ACP Runner, Auth & Managed Installer** | `packages/agent/src/delegates/antigravity{AcpRunner,Auth,DelegateManager,DelegatePlugin,DelegateTypes,Installer}.ts` | Streaming SHA-512 `agy` (`>= 1.5.10`) installer with `chmod -R a-w` prefix lock & PID leases; 19-var env sanitizer + `SSH_CONNECTION=1`; `agy acp --login` OAuth URL capture & code paste; lazy `-32000` `authenticate`; `agy usage --json` 5m quota cache; soft-quota `end_turn` regex + auto-resume scheduler; `ExternalSubagentAdapter` (`ext_agy_*`, `extperm_agy_*`). |
| **Claude Agent SDK Delegate** | `packages/agent/src/delegates/claudeDelegate{Manager,Plugin,Types}.ts` (`@anthropic-ai/claude-agent-sdk@0.3.335`) | `claude` binary discovery (`>= 2.1.326` `mcpServersDelivery: "initialize"` check); `~/.claude` `local_cli` OAuth & `api_key` modes; nested `CLAUDECODE` env stripping; `sdk.query()` streaming `SDKMessage` projection; `canUseTool` interactive approval bridge (`ext_claude_*`, `extperm_claude_*`); multi-turn `resume` & `interrupt()`. |
| **Tier-2 `external_agents` Dynamic Namespace** | `packages/agent/src/delegates/externalDelegatesNamespace.ts` | Co-registers `external_agents.delegate_claude` and `external_agents.delegate_antigravity` via `engine.connectDynamicNamespace(...)` without clobbering, disconnecting `"external_agents"` (`0` tokens) when both are disabled. |
| **Desktop Settings, Composer & Host MCP** | `apps/desktop/src/main/{desktop.ts,runtimeFactory.ts,ipc/antigravityAndMcpIpc.ts,ipc/desktopMessageRouter.ts,mcp/desktopHostControlBackend.ts}`, `packages/shared/src/composer-delegates.ts` | Settings UI for installing/logging into Antigravity & configuring Claude SDK; `/agy`, `/claude`, `/delegate`, `@agy`, `@claude` parser; `delegateDirect` IPC in Electron; `SessionMcpHost` (`CreateSession` for `agent-q`, `antigravity`, `claude`). |
| **Phase Q4 `#authority` & Worktree Prototype** | `runtime/agent/q_authority.coax`, `packages/agent/src/q/delegates/sovereignDelegates.ts` | `0`-mutant Coax proofs for `q_auth_taint_gate`, `q_auth_two_gate_escalation`, `q_auth_expected_loss_units`, `q_auth_admit_training_trace`, and `q_auth_reversibility_landmark_gate`; prototype `createLoopbackProviderProxy` (`oa_lbp_*`) and `QSovereignDelegateCommander`. |

### 1.2 Nine Concrete Blockers Preventing Real Agent Q Delegation Today

Despite all of the components above existing in the repository, **if you select Agent Q (`agent-q/agent-q`) today and ask it to delegate a task to Antigravity or Claude—or try to use `QSovereignDelegateCommander` in production—it fails across nine specific seams**:

| ID | Blocker Summary | Exact Location on `origin/main` | Concrete Failure Mode |
| :--- | :--- | :--- | :--- |
| **B1** | **Agent Q (`isLocalQwen`) hard-deletes dynamic & subagent tools from `event.tools` and omits `<dynamic_tool_catalog>`** | `packages/agent/src/plugin/promptAndContextHooks.ts:453, 510, 718-730`; `toolHooks.ts:363` | `isLocalQwen = isPsionic \|\| isAgentQ` treats `262K`-context `Qwen4-35B-A3B` identically to `8K–32K` Inkling models: it omits `<dynamic_tool_catalog>`, strips `get_dynamic_tools`, `call_dynamic_tool`, and `subagent` from `event.tools`, and disables the `resolveDirectOffloadedTool` shim in `execute.before`. Even worse, when a user types inline `@agy` or `@claude` (`authAndConversationHandlers.ts:371-373`), the UI injects `<delegation_hint>...discoverable via get_dynamic_tools({ namespace: "external_agents" })</delegation_hint>`—instructing Agent Q to call tools that were deleted from its schema and blocked by `Qwen4XmlToolDfa`! |
| **B2** | **`QSovereignDelegateCommander` is disconnected from `OpenAgentsEngine` AND destroys every worktree edit in `finally`** | `packages/agent/src/q/delegates/sovereignDelegates.ts:260-386` | `QSovereignDelegateCommander` is imported *only* in `agent-q-q4-lora-delegates.test.ts` and `bench-agent-q-q4.mjs`. Worse, its `finally` block (`lines 377-385`) unconditionally executes `git worktree remove --force wtDir` **without** exporting a patch, keeping a branch, or applying the verified diff back to Agent Q's working tree—instantly vaporizing all changes written by the delegate. |
| **B3** | **Invalid Antigravity env vars (`AGY_PROXY_URL` / `AGY_AUTH_TOKEN`) & non-streaming `LoopbackProviderProxy`** | `packages/agent/src/q/delegates/sovereignDelegates.ts:108-159, 210-220` | `buildSanitizedDelegateEnv` sets `AGY_PROXY_URL` and `AGY_AUTH_TOKEN`, neither of which exists in the `agy` CLI (`agy` uses `GOOGLE_GEMINI_BASE_URL` + `GEMINI_API_KEY` + isolated `GEMINI_HOME/antigravity-cli/settings.json` `{ "modelProvider": "gemini" }`, or `~/.gemini` OAuth with `GEMINI_API_KEY` stripped). Meanwhile `createLoopbackProviderProxy` buffers full responses via `await upstreamRes.arrayBuffer()` with a `60s` timeout and only forwards `Authorization: Bearer`, breaking SSE streaming (`text/event-stream`), Anthropic `x-api-key` headers (`/v1/messages`), and Gemini `x-goog-api-key` headers (`streamGenerateContent?alt=sse`). |
| **B4** | **Synthetic Class-E `oa-exec-diff-verify` vector instead of real unified diff hunk parsing** | `packages/agent/src/q/delegates/sovereignDelegates.ts:320-329` | Invokes `oa-exec-diff-verify` once with fabricated aggregate numbers `[1, deletedLines, 1, addedLines, Math.max(1, deletedLines + 100), 1, 1]` instead of parsing actual unified diff `@@ -oldStart,oldCount +newStart,newCount @@` hunks against each file's true pre-image line count. |
| **B5** | **`#authority` tool classification mislabels delegates in `liveSymbolicHarness.ts`** | `packages/agent/src/q/liveSymbolicHarness.ts:658-671`; `runtime/agent/q_authority.coax:153-175` | `classifyToolCapabilityAndReversibility` tests `call_dynamic_tool` against `/(?:send\|post\|create\|...)/i`, which misses `delegate_antigravity` and `delegate_claude`—misclassifying outbound cloud delegation as `capability: "read", reversibilityTier: 1` (bypassing `QA_CAP_SEND` taint narrowing on tainted sessions!) while simultaneously setting `taintSource: "mcp:external_agents"` (falsely tainting clean sessions when Q calls its own delegate!). Conversely, classifying worktree-isolated delegation as `QA_REV_IRREVERSIBLE` (`4`) would cause `q_auth_reversibility_landmark_gate` to `DENY` delegation whenever `unlocked_subgoals > 0`—the exact moment Q needs to delegate an unsolved subgoal. |
| **B6** | **Zero `QSymbolicStateLedger` / Step-0 briefing into delegates & dropped `AcpAgentRunner` / `ClaudeSdkOptions` fields** | `packages/agent/src/delegates/antigravityDelegateManager.ts:700-715`; `claudeDelegateManager.ts:1007, 1139-1153` | Neither delegate receives Agent Q's Step-0 briefing, `confirmedInvariants`, `compactionImmuneConstraints`, or `falsifiedDeadEnds` (causing delegates to re-explore from scratch and repeat falsified approaches). Furthermore, `AntigravityDelegateManager` never passes `capabilityOverrides: { httpMcp: true }` or `systemPromptAppend` to `AcpAgentRunner`, and `ClaudeDelegateManager` computes `mcpServersDelivery` (`line 1007`) without ever passing `mcpServers`, `systemPrompt` append, `effort`, or `additionalDirectories` into `sdkOptions`! |
| **B7** | **Cold `agy acp` process per turn & Claude permission `sessionId` mismatch** | `packages/agent/src/delegates/antigravityDelegateManager.ts:700-775`; `claudeDelegateManager.ts:916` | `AntigravityDelegateManager.runTask` spawns a fresh `AcpAgentRunner` and calls `runner.close()` in `finally` on every turn—defeating `--process-per-session` warm router multiplexing and killing post-turn background subagents. `ClaudeDelegateManager` emits `permission_asked` with `sessionId: run.id` (`ext_claude_*`) rather than `run.parentSessionId`. |
| **B8** | **Missing git hook/filter neutralization on worktrees, dirty-tree blindness & `waitForIdleTree` spin** | `antigravityDelegateManager.ts:88`; `claudeDelegateManager.ts:87`; `sessionOperations.ts:621-639` | Both managers run `git worktree add -b` without `-c core.hooksPath=/dev/null -c filter.lfs.process=` (`pine` untrusted-repo hardening) and without carrying uncommitted parent working-tree changes into the worktree. Meanwhile `waitForIdleTree` calls `oc.sessions.wait({ sessionID: "ext_agy_..." })`, which fails/ignores in `0 ms` instead of awaiting active external subagent runs. |
| **B9** | **Headless, CLI, SDK, REST/SSE & MCP Agent Q surfaces have zero delegate wiring** | `packages/agent/src/q/programmaticClient.ts:462-485`; `programmaticControl.ts:779-807`; `oa-desktop/agent-q.ts` | `createProgrammaticAgentQ()` mounts neither `AntigravityDelegateManager` nor `ClaudeDelegateManager`. `AgentQControlCoordinator.runTurn()` only intercepts `/tbench`—sending `/agy` or `/claude` prompts via CLI, `AgentQClient`, or `/v1/chat/completions` feeds the literal slash string straight into Qwen4 instead of dispatching the delegate, and Desktop `delegateDirect` bypasses `AgentQControlCoordinator` + `QSymbolicStateLedger` completely. |

---

## 2. Substrate Architecture: Antigravity (`agy acp` vs. Python SDK) & Claude Agent SDK

Agent Q commands both external ecosystems through pure **Effect v4 TypeScript** adapters in `packages/agent/` (`MASTER_SPEC.md` §5.2 Question 4), speaking each vendor's officially sanctioned machine protocol without shipping Python or scraping private tokens.

### 2.1 Google Antigravity Substrate (`@openagentsinc/effect-acp` + `agy acp` vs. `google-antigravity` Python SDK)

Google exposes two official programmatic surfaces for Antigravity:
1. **Antigravity ACP Server (`agy acp --stdio --process-per-session`)** inside the official Go `agy` (`antigravity`) binary (`>= 1.5.10`, managed target `1.5.22+`), speaking **Agent Client Protocol (ACP) JSON-RPC 2.0**.
2. **`google-antigravity` Python SDK (`pip install google-antigravity`, `v0.1.24+`)**, wrapping a compiled `localharness` wheel binary behind `from google.antigravity import Agent, LocalAgentConfig, CapabilitiesConfig`.

**Architectural rule for Agent Q:**
- **All shipped OpenAgents runtimes** (`packages/agent/`, `apps/desktop/`, `apps/cli/`, `oa-desktop agent-q`, `createProgrammaticAgentQ`, and Cloud Sandboxes) **MUST use `@openagentsinc/effect-acp` driving `agy acp --stdio --process-per-session`**:
  - Complies with `AGENTS.md` (*"Python is tooling only, never shipped"*).
  - Supports **all four** Antigravity auth modes: Google Personal OAuth (`oauth_personal` — Google AI Pro / Ultra tiers), Gemini Enterprise SSO (`oauth_business`), Vertex AI / Gemini Enterprise Agent Platform (`vertex_adc` / `agent-platform`), and Gemini Developer API Key (`api_key` / `gemini-api-key`). By contrast, the Python SDK does *not* support consumer Google OAuth.
  - Supports native bidirectional `session/request_permission`, `elicitation/create` (`ask_question` forms), mid-turn `session/prompt` steering, per-session HTTP & stdio MCP servers, structured `type: "diff"` blocks, and live context-window `usage_update` telemetry.
  - Strictly obeys Google ToS: **never** wraps consumer `agy -p` headless print mode for interactive sessions, and **never** extracts OAuth tokens from `~/.gemini` or Keychain to call `cloudcode-pa.googleapis.com` directly.
- **Role of `google-antigravity` Python SDK (`evals/` only):** Permitted strictly inside optional developer evaluation scripts under `evals/antigravity-workflow/` (e.g., comparing `LocalAgentConfig` / `LiteRTAgentConfig` trajectories against `agy acp` and Agent Q on `tb41_dev`). Never added to `package.json` or Electron bundles.

### 2.2 Anthropic Claude Code Substrate (`@anthropic-ai/claude-agent-sdk`)

- **All shipped OpenAgents runtimes** drive the user's local `claude` executable (`>= 2.1.326`) through `@anthropic-ai/claude-agent-sdk` (`packages/agent/package.json`):
  - Uses `query({ prompt, options })` with `includePartialMessages: true` for real-time token/thought deltas (`stream_event` → `thinking_delta` / `text_delta`), tool call tracking, `total_cost_usd` accounting, and session `resume` / `forkSession`.
  - Uses `canUseTool` to enforce `#authority` path confinement and bridge interactive user approvals (`extperm_claude_*`) across Desktop UI, Web/Mobile, and `AgentQClient`.
  - Supports both **`local_cli`** (`~/.claude` Claude Pro / Max / Team / Enterprise subscription login with `ANTHROPIC_API_KEY` & `ANTHROPIC_BASE_URL` stripped so shell env vars never hijack subscription billing) and **`api_key`** (secret held in Electron `safeStorage` / headless `SecretProvider` and brokered via `LoopbackProviderProxy` `oa_lbp_*` ephemeral tokens).
  - Injects Agent Q's workspace MCP servers (`mcpServersDelivery: "initialize"`) and appends Agent Q's sovereign delegation brief via `systemPrompt: { type: "preset", preset: "claude_code", append }`.

### 2.3 Side-by-Side Capability & Normalization Contract

| Capability | Google Antigravity (`agy acp`) | Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) | Unified Agent Q Normalization |
| :--- | :--- | :--- | :--- |
| **Model-Facing Handle** | `sub-01` (maps internally to `ext_agy_<hex>`) | `sub-02` (maps internally to `ext_claude_<hex>`) | Short sequential `sub-NN` handle (`#14375`, `<= 8` chars, `0` BPE digit transpositions) |
| **Session Resume** | `session/resume` → `session/load` → `session/new` (`agySessionId`) | `options.resume: claudeSessionId` (`forkSession` optional) | `delegate_agent({ target, sessionId: "sub-01", prompt })` |
| **Mid-Turn Steer** | Concurrent `session/prompt` (`AcpAgentRunner.steer`) | `activeQuery.interrupt()` + resumed follow-up turn | `AgentQControlCoordinator.steerSubagent("sub-01", text)` |
| **Execution Modes** | `default`, `accept-edits`, `auto`, `plan` | `default`, `acceptEdits`, `plan` | Unified `mode: "patch_worktree" \| "read_only_advise" \| "in_place"` |
| **Reasoning Effort** | `thought_level`: `low`, `medium`, `high`, `xhigh`, `max` (clamped per model) | `effort`: `low`, `medium`, `high`, `max` | Unified `effort?: "low" \| "medium" \| "high" \| "xhigh" \| "max"` |
| **Budget / Quota Guard** | `agy usage --json` (`5h` & `weekly` buckets) + soft-quota `end_turn` regex | `maxBudgetUsd` + `maxTurns` + `total_cost_usd` | Pre-flight `#authority` budget/quota check + structured `usageLimit` outcome |
| **Interactive Questions** | ACP `elicitation/create` + multi-allow `ask_question` | `AskUserQuestion` via `canUseTool` / form bridge | Unified `question_asked` (`extperm_*`) across UI & `AgentQClient.replyQuestion` |

---

## 3. Sovereign Commander Control Plane & Three Delegation Modes

In Agent Q's local-first philosophy (`MASTER_SPEC.md` §1.1 & §6), **Agent Q is never demoted to a dumb router**. Local `Qwen4-35B-A3B` on Psionic (`$0.00`) remains the session owner, memory keeper (`QSymbolicStateLedger`), and final verifier. External delegates act as **bounded specialist contractors** operating inside isolated git worktrees.

```mermaid
flowchart TB
    USER["User (Desktop UI · CLI · AgentQClient · MCP)"] --> COORD["AgentQControlCoordinator + OpenAgentsEngine"]
    COORD --> Q["Agent Q (Local Psionic Qwen4-35B-A3B · $0.00)\nStep-0 Briefing + QSymbolicStateLedger + Class-E Cores"]

    Q -->|"1. delegate_agent tool OR\nTwo-Gate #authority escalation\nOR direct /agy · /claude"| ORCH["QSovereignDelegateOrchestrator\n(packages/agent/src/q/delegates/)"]

    ORCH --> AUTH["#authority q_auth_delegate_gate\n(clean vs tainted · budget/quota · worktree confinement)"]
    AUTH --> BRIEF["Ledger Brief Compiler + secretMasker\n(<agent_q_delegation_brief> + dead-end blocklist)"]
    BRIEF --> WT["Hardened Git Worktree\n(core.hooksPath=/dev/null + dirty-tree overlay)"]
    WT --> PROXY["Streaming LoopbackProviderProxy v2\n(oa_lbp_* RAM token · SSE pass-through)"]

    PROXY --> AGY["AntigravityDelegateManager\n(Warm agy acp --process-per-session Pool)"]
    PROXY --> CLD["ClaudeDelegateManager\n(@anthropic-ai/claude-agent-sdk query/startup)"]

    AGY & CLD -. "Live thoughts, tool calls, diffs,\npermissions & questions (sub-01)" .-> COORD
    AGY & CLD --> VERIFY["Local Sovereignty Gate (in Worktree)\n1. Real per-hunk Class-E oa-exec-diff-verify\n2. Deterministic verifyCommand / Q verify preset\n3. Judge Channel-Break on repair retry"]
    VERIFY -->|"PASS: git apply --3way + update QSymbolicStateLedger"| REPO["User Active Workspace + <epoch_ledger>"]
    VERIFY -->|"FAIL: preserve wt branch + record falsifiedDeadEnd"| Q
```

### 3.1 Three First-Class Invocation Modes

1. **Mode A — Model-Invoked Scoped Delegation (`delegate_agent` tool during an Agent Q turn):**
   - Example user prompt: *"Write property tests for the auth token refresh race locally, and have `@agy` refactor `tokenStore.ts` in a worktree to pass them"* (or *"Use Claude to audit `q_authority.coax` edge cases and propose a patch"*).
   - Agent Q runs `< 250 ms` Step-0 locally (`$0.00`), writes or inspects tests, and invokes `delegate_agent({ target: "antigravity", mode: "patch_worktree", description: "...", prompt: "...", verifyCommand: "pnpm --dir packages/agent test" })`.
   - `QSovereignDelegateOrchestrator` runs Antigravity in an isolated worktree, verifies the patch locally, applies the verified diff cleanly (`git apply --3way`) under `FileOperationLockManager`, updates `QSymbolicStateLedger`, and returns a compact structured receipt (`<= 1,200` tokens; full transcript spilled to `out-0001-delegate.txt`) so Qwen4 finishes the turn with near-zero KV bloat.
2. **Mode B — Direct User Slash / Leading Mention (`/agy`, `/claude`, `/delegate agy|claude`, leading `@agy`, `@claude`):**
   - Handled uniformly inside **`AgentQControlCoordinator`** (not only browser-side renderer IPC!), so `/agy --worktree --effort high Fix parser.ts` and `/claude --plan Audit auth.ts` work identically in Desktop UI, `oa-desktop agent-q run`, `AgentQClient.streamTurn`, `/v1/chat/completions`, and MCP.
   - Upon completion, `QSovereignDelegateOrchestrator` records a durable `SessionEvent` (`subagent/settled`), updates `QSymbolicStateLedger` (`confirmedInvariants` for verified files/commands), and queues the concise `<delegated_agent_result>` delta so the very next `$0.00` local Agent Q turn has 100% continuity without re-reading the repo.
3. **Mode C — Taint-Guarded Two-Gate Stall Escalation (`q_auth_two_gate_escalation`, Opt-In):**
   - Controlled by `agentQAutoEscalateMode: "off" | "ask" | "auto_clean"` (**default `"off"`** so `$0.00` local sovereignty is never eroded silently).
   - When set to `"ask"` or `"auto_clean"`, local Qwen4 always attempts the task first (`$0.00`). Only if `q_auth_two_gate_escalation` triggers (`2` consecutive `max_thinking_tokens` caps without an edit, or `3` edit-verify cycles with unchanged failing check count, or `> 200K` initial tokens) does the controller either prompt the user (`"ask"`, or mandatory `"ask_taint"` when `sessionTainted === true`) or dispatch the configured preferred delegate (`"antigravity"` or `"claude"`) with Q's accumulated `QSymbolicStateLedger` + `falsifiedDeadEnds`.

---

## 4. Unblocking Agent Q Tool Discovery, XML `<tool_call>` DFA & `Snapshot B` Cache Physics

### 4.1 Separating `262K` Agent Q From `<= 32K` Micro-Context Psionic (`B1` Fix)

In `packages/agent/src/plugin/promptAndContextHooks.ts` and `packages/agent/src/plugin/toolHooks.ts`, replace the conflated `isLocalQwen` tool-stripping check with an explicit context-capability split:

```ts
const isMicroLocalContext = isPsionic && active.contextTokens <= 32_768
const supportsDynamicAndDelegateTools =
  !isMicroLocalContext && (!isLocalQwen || isAgentQ || active.contextTokens >= 65_536)
```

1. **Zero Idle Tokens When Disabled (`MASTER_SPEC.md` §6.1 Invariant):**
   - When `antigravity.enabled === false` AND `claude.enabled === false`, `delegate_agent` is **not** added to `event.tools` and `external_agents` is disconnected (`0` prompt tokens added; existing `3,265`-token `q-desktop` baseline preserved byte-for-byte).
2. **First-Class `delegate_agent` Tool When Enabled (~185 Tokens, 1-Step Qwen4 Execution):**
   - On `Qwen4-35B-A3B`, requiring a 2-turn `get_dynamic_tools` → `call_dynamic_tool` dance just to invoke a user-enabled sovereign delegate wastes one full GPU decode + prefill round-trip (`1–3 s`).
   - Whenever **at least one** external delegate (`antigravity` or `claude`) is enabled in Settings or `ProgrammaticAgentQOptions`, `q.delegate.sovereign` exposes a single static-sorted tool **`delegate_agent`** (budget: `185` tokens → `3,450 / 5,000` Tier-1 ceiling, keeping `1,550` tokens of headroom!) **and** enables `get_dynamic_tools` + `call_dynamic_tool` + `resolveDirectOffloadedTool` on `isAgentQ` so both direct `delegate_agent(...)` calls and `external_agents.delegate_antigravity` / `external_agents.delegate_claude` calls succeed seamlessly:

```ts
export const DELEGATE_AGENT_TOOL_NAME = "delegate_agent"

export const DelegateAgentInputSchema = Schema.Struct({
  target: Schema.Literals(["antigravity", "claude"] as const),
  description: Schema.String, // Short 3-8 word summary shown in Subagent Drawer
  prompt: Schema.String,      // Scoped task instructions & acceptance criteria
  mode: Schema.optionalKey(
    Schema.Literals(["patch_worktree", "read_only_advise", "in_place"] as const)
  ),                          // Default: "patch_worktree"
  verifyCommand: Schema.optionalKey(Schema.String), // Optional local verification command run before patch apply
  sessionId: Schema.optionalKey(Schema.String),     // Optional "sub-01" handle to resume an existing delegate session
  model: Schema.optionalKey(Schema.String),         // Optional model override (e.g. "gemini-4-carbon", "claude-sonnet-4-6")
  effort: Schema.optionalKey(
    Schema.Literals(["low", "medium", "high", "xhigh", "max"] as const)
  ),
  maxBudgetUsd: Schema.optionalKey(Schema.Number)   // Optional per-task USD ceiling (Claude / API-key mode)
})
```

3. **Short Sequential Subagent Handles (`sub-01`, `#14375` Invariant):**
   - `QSovereignDelegateOrchestrator` maintains a per-conversation bidirectional map `sub-01 <-> ext_agy_a8f91c2b3d4e` / `sub-02 <-> ext_claude_7b2e19c401fa`.
   - Model-facing tool results and `<delegated_agent_result>` blocks expose `handle: "sub-01"` (accepting either `"sub-01"` or the raw `ext_*` ID on `sessionId` resume so Qwen4 never transposes 12-char hex suffixes).

### 4.2 `Qwen4XmlToolDfa` Grammar Compilation & `Snapshot B` Prefix Stability

1. **XML `<tool_call>` Grammar (`packages/agent/src/q/grammar/qwen4ToolDfa.ts`):**
   - Because `agentQProviderPlugin.ts` compiles its `Qwen4XmlToolDfa` and `Qwen4ToolParamSchemaMap` dynamically from the `tools[]` array on the outgoing `/v1/chat/completions` request, admitting `delegate_agent` (and `get_dynamic_tools` / `call_dynamic_tool`) into `event.tools` automatically compiles `<tool_call><function=delegate_agent><parameter=target>antigravity</parameter>...` into the DFA mask—guaranteeing `0%` malformed XML tool calls.
2. **Preserving `100%` Intra-Epoch `Snapshot B` Hit Rate (`LAW-TB-003`):**
   - At session start (`Turn 1`), if external delegates are already enabled, `delegate_agent` sits in the deterministic alphabetically sorted `event.tools` list and `<step_zero_briefing>` freezes normally (`Snapshot A` + `Snapshot B` `0` invalidations).
   - If the user enables or disables Antigravity or Claude **mid-conversation** while an Agent Q session is already warm:
     - Do **not** mutate `event.system[0]` or reorder existing `event.tools` mid-epoch! Instead, hold the `event.tools` schema addition until the next Epoch Recompile (or keep `call_dynamic_tool` active) and emit an append-only tail `<context_delta>` (`<dynamic_tool_catalog_update>`) on the latest user message (`prefixInvalidations === 0`), routing `external_agents.delegate_antigravity` / `delegate_claude` via `call_dynamic_tool` immediately and promoting `delegate_agent` into the static prefix at the next epoch checkpoint.

---

## 5. `#authority` Policy Wall, Taint Narrowing, Two-Gate Escalation & Streaming `LoopbackProviderProxy`

### 5.1 `#authority` Coax Policy Extension (`runtime/agent/q_authority.coax` — `0` Surviving Mutants)

To close **B5** without weakening `q_auth_reversibility_landmark_gate`, we add a dedicated `#authority` procedure **`q_auth_delegate_gate`** in `runtime/agent/q_authority.coax` (paired with `#test` checks and mutated via `./vendor/coax/coax/bin/coax mutate runtime/agent/q_authority.coax --changed origin/main` to **`0` surviving mutants**):

```coax
// Delegate execution isolation modes
QA_DEL_MODE_READ_ONLY      :: 1; // Plan / audit only (0 file mutations)
QA_DEL_MODE_WORKTREE_PATCH :: 2; // Isolated git worktree + mandatory local verify before apply
QA_DEL_MODE_IN_PLACE       :: 3; // Direct CWD edits (requires explicit user allow / ask)

// 7. Sovereign External Delegate Admission Gate:
//    - Fails closed (`QA_DECISION_DENY`) if delegate is not enabled+ready, outside workspace,
//      mode/decision out of range, budget exceeded, or known quota exhausted (`quota_exhausted`).
//    - Treats all external cloud delegation as `QA_CAP_SEND` (prompt & repo snippets cross
//      process/network boundary), so `tainted == true` ALWAYS narrows `QA_DECISION_ALLOW`
//      to `QA_DECISION_ASK` (never silently exfiltrating untrusted web/MCP/repo text!).
//    - `QA_DEL_MODE_WORKTREE_PATCH` and `QA_DEL_MODE_READ_ONLY` are reversible on the host
//      even when `unlocked_subgoals > 0` (allowing Q to delegate an unsolved subgoal!),
//      whereas `QA_DEL_MODE_IN_PLACE` narrows `ALLOW` to `ASK` unless explicitly pre-approved.
q_auth_delegate_gate :: (
  delegate_ready: bool,
  del_mode: int,
  configured_decision: int,
  tainted: bool,
  inside_workspace: bool,
  projected_cost_cents: int,
  max_budget_cents: int,
  quota_exhausted: bool
) -> int #effects(all) {
  if !delegate_ready || !inside_workspace || quota_exhausted {
    return QA_DECISION_DENY;
  }
  if del_mode < QA_DEL_MODE_READ_ONLY || del_mode > QA_DEL_MODE_IN_PLACE {
    return QA_DECISION_DENY;
  }
  if max_budget_cents < 0 || projected_cost_cents < 0 || projected_cost_cents > max_budget_cents {
    return QA_DECISION_DENY;
  }
  base_dec := ifx del_mode == QA_DEL_MODE_IN_PLACE && configured_decision == QA_DECISION_ALLOW
    then QA_DECISION_ASK
    else configured_decision;
  return q_auth_taint_gate(base_dec, QA_CAP_SEND, tainted, inside_workspace);
}
```

And in `packages/agent/src/q/liveSymbolicHarness.ts` (`classifyToolCapabilityAndReversibility`):
- Recognize `delegate_agent`, `delegate_antigravity`, `delegate_claude`, and `call_dynamic_tool({ namespace: "external_agents", ... })` explicitly:
  - `capability: "send"` (so `tainted` sessions narrow `"Always Allow"` → `"ask"`, requiring explicit user confirmation or `q_ledger(approve_tainted_once)` before sending tainted context to Google or Anthropic),
  - `reversibilityTier: 2` (`QA_REV_EDIT`) for `patch_worktree` and `1` (`QA_REV_PROBE`) for `read_only_advise`,
  - **`taintSource: null`** when reading verified local diffs/summaries produced inside the confined worktree (while marking `sessionTainted = true` *only* if the delegated agent itself invoked an untrusted external `websearch`/`webfetch`/3P MCP tool during its run!).

### 5.2 Streaming Protocol-Aware `LoopbackProviderProxy` v2 (`B3` Fix)

Evolve `createLoopbackProviderProxy` in `packages/agent/src/q/delegates/sovereignDelegates.ts` from a buffered JSON toy into a zero-buffering multi-provider streaming broker:

1. **Zero-Buffering SSE & Chunked Streaming:**
   - Pipe `upstreamRes.body` (`ReadableStream<Uint8Array>`) chunk-by-chunk directly into `res.write(chunk)` with `socket.setNoDelay(true)`, `cache-control: no-cache`, and an activity-reset idle timer (`30` minutes max idle, `15 s` initial connect timeout)—eliminating `await upstreamRes.arrayBuffer()` and the `60 s` wall-clock cutoff that truncated long Claude Opus/Sonnet and Gemini 4 Carbon thinking turns.
2. **Protocol-Aware Upstream Route & Header Rewriting:**
   - Mints per-run `oa_lbp_<36-hex>` RAM tokens bound to `{ delegate: "antigravity" | "claude" | "codex", expiresAtMs, abortController }` and revokes them immediately in `finally`.
   - Routes `/anthropic/*` → `https://api.anthropic.com/*`: validates `x-api-key: oa_lbp_*` or `Authorization: Bearer oa_lbp_*`, strips the ephemeral token, preserves `anthropic-version` / `anthropic-beta` headers, and injects real `x-api-key: <safeStorage claude_delegate.apiKey>` strictly inside the parent process.
   - Routes `/gemini/*` → `https://generativelanguage.googleapis.com/*`: validates `x-goog-api-key: oa_lbp_*` or `?key=oa_lbp_*` or `Authorization: Bearer oa_lbp_*`, strips the ephemeral token, and injects real `x-goog-api-key: <safeStorage antigravity_delegate.apiKey>`.
3. **Exact Per-Auth-Mode Subprocess Wiring (No Fake `AGY_PROXY_URL`):**
   - **Antigravity + `authMode: "api_key"`:** Materializes an isolated `0700` `GEMINI_HOME` (`<profilesDir>/agy-lbp-<runId>/antigravity-cli/settings.json` with `{ "modelProvider": "gemini", "showTips": false }`), sets `GOOGLE_GEMINI_BASE_URL = "${proxyBaseUrl}/gemini"`, `GEMINI_API_KEY = ephemeralToken`, `SSH_CONNECTION = "1"`, `AGY_CLI_DISABLE_AUTO_UPDATE = "true"`, and passes `authenticate({ methodId: "gemini-api-key" })` on `-32000`.
   - **Antigravity + `authMode: "oauth_personal" | "oauth_business" | "vertex_adc"`:** Uses `buildAntigravitySubprocessEnv` directly—**never** injecting `GEMINI_API_KEY` (which would override Google OAuth) while stripping all 19 ambient env keys (`STRIPPED_ANTIGRAVITY_ENV_KEYS` + `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GITHUB_TOKEN`, `*SECRET*`, `*MNEMONIC*`, `*NSEC*`).
   - **Claude Agent SDK + `authMode: "api_key"`:** Sets `ANTHROPIC_BASE_URL = "${proxyBaseUrl}/anthropic"` and `ANTHROPIC_API_KEY = ephemeralToken` (raw `sk-ant-*` key never enters child `claude` `process.env`!). When `req.model` is pinned (or inside metered `git-bug` speedrun swarms per [`AGENTIC_PRETRAINING_SPEC.md`](AGENTIC_PRETRAINING_SPEC.md) §5.5 & [`docs/research/swe-pretrain/04-pumpkin-and-72-agent-git-swarm.md`](../research/swe-pretrain/04-pumpkin-and-72-agent-git-swarm.md)), also pin `ANTHROPIC_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL`, `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL`, and `CLAUDE_CODE_SUBAGENT_MODEL` so internal Haiku/Explore subagent spawns cannot escape the metered model route.
   - **Claude Agent SDK + `authMode: "local_cli"`:** Strips `ANTHROPIC_API_KEY` and `ANTHROPIC_BASE_URL` so `claude` authenticates via local `~/.claude` OAuth credentials while stripping all non-Claude secrets from child `process.env`.

---

## 6. Structured Ledger Briefing, Hardened Worktree Lifecycle, Class-E Verification & Patch Landing

### 6.1 Deterministic `<agent_q_delegation_brief>` Compiler (`B6` Fix, `< 5 ms`, `0` LLM Calls)

Following `symbolic-reasoning-lessons.md` Contract 2 (`Operation` code curates context; never dump raw chat history), `compileSovereignDelegationBrief()` projects Agent Q's live `QSymbolicStateLedger` and Step-0 state into a compact (`<= 1,500` tokens), secret-scrubbed (`secretMasker`) briefing prepended to the delegate's prompt and system-prompt append:

```xml
<agent_q_delegation_brief>
  <workspace root="/path/to/isolated-worktree" parent_repo="/path/to/repo" mode="patch_worktree" />
  <invariants>
    - [INVARIANTS.md] Never edit outside workspace root; run targeted unit tests before finishing.
    - [confirmed] file:packages/agent/src/tokenStore.ts (sha256=8a41f90c22b1)
  </invariants>
  <falsified_dead_ends_do_not_repeat>
    - shell:pnpm test --filter auth -> counterexample: token refresh race reproduces only under concurrent 401 responses (seq 4)
  </falsified_dead_ends_do_not_repeat>
  <target_acceptance_check>pnpm --dir packages/agent test tokenStore.test.ts</target_acceptance_check>
</agent_q_delegation_brief>
```

**Why this matters:** In Coder One (`LAW-TB-001`), handing the executor pre-curated repo context cut cost by `61%` and wall time by `37%` with zero exploratory shell turns. Passing `falsifiedDeadEnds` guarantees Antigravity and Claude never burn 10 turns retrying an approach local Qwen4 already proved false.

### 6.2 Hardened Git Worktree Isolation + Dirty Working-Tree Overlay (`B2` & `B8` Fix)

When `mode === "patch_worktree"` (the default for all mutating `delegate_agent` calls):

1. **Neutralized Worktree Creation (`pine` Invariant):**
   ```sh
   git -c core.hooksPath=/dev/null \
       -c filter.lfs.process= \
       -c filter.lfs.smudge= \
       -c filter.lfs.clean= \
       worktree add --detach <wtDir> HEAD
   ```
   Worktrees are created under `~/.openagents/worktrees/<repoSlug>/q-<delegate>-<subHandle>-<ts>` (outside the main repo tree so parent `glob`/`rg` watchers never double-index in-flight delegate files, while passing `projectConfigRoot: parentCwd` to Claude SDK / `additionalDirectories` as needed).
2. **Uncommitted Parent Working-Tree Sync:**
   - Real coding sessions almost always have uncommitted edits in Agent Q's working directory (for example, new failing unit tests Q just wrote locally!).
   - Before launching the delegate in `<wtDir>`, `QSovereignDelegateOrchestrator` captures `git diff --binary HEAD` plus untracked workspace files (`<= 2 MiB` cap, excluding `node_modules/`, `.env*`, build dirs) from `parentCwd`, applies that baseline state into `<wtDir>`, and records a **pre-delegate baseline tree snapshot** (`baselineCommit` or git index tree SHA inside `<wtDir>`) so the delegate sees Q's exact working tree and `git diff <baselineTree>` isolates **strictly the delta authored by the delegate**!

### 6.3 Real Per-Hunk Class-E `oa-exec-diff-verify` + Local Verification Gate (`B4` Fix)

Once Antigravity or Claude finishes its turn inside `<wtDir>`:

1. **Extract Exact Delegate Delta:** Run `git -c core.hooksPath=/dev/null add -N .` + `git -c core.hooksPath=/dev/null diff --unified=3 <baselineTree>` inside `<wtDir>` to obtain the exact unified patch authored by the delegate.
2. **Per-Hunk Class-E Exact Verification (`oa-exec-diff-verify`):**
   - Parse every `@@ -oldStart,oldCount +newStart,newCount @@` hunk header across every modified file, look up the true pre-image line count of that file in `<baselineTree>`, and invoke `classEExecutor.invoke("oa-exec-diff-verify", [oldStart, oldCount, newStart, newCount, baselineFileLines, 1, 1])`.
   - Record all Ch 234 LE32 SHA-256 receipts (`classEDiffReceipts[]`). Any malformed or out-of-bounds hunk fails closed with `class_e_diff_verify_refused`.
3. **Critical-File & Path-Confinement Audit:**
   - Reject any patch touching `.git/`, symlinks escaping `<wtDir>`, secret files (`.env`, `*.pem`), or truncating protected files (`AGENTS.md`, `INVARIANTS.md`, `contexts.txt`) unless explicitly requested by the user.
4. **Local Verification Command + Single Bounded Repair Turn (`Judge Channel-Break`):**
   - If `verifyCommand` is provided (or inferred from active `QSymbolicStateLedger.subgoals`), run it inside `<wtDir>` under a hard OS timeout (`default 120 s`) with `SSH_CONNECTION=1` and sanitized env.
   - If `verifyCommand` exits non-zero and `maxRepairAttempts >= 1` (`default: 1`), resume the *same* `agySessionId` / `claudeSessionId` once with **only** the objective exit code and truncated stdout/stderr tail (`<= 8 KiB`)—never subjective LLM judge prose (`MASTER_SPEC.md` §8.2 Judge Channel-Break).

### 6.4 Three Explicit Patch Landing Outcomes (Zero Lost Work)

| Outcome Case | Worktree & Patch Action | `QSymbolicStateLedger` Update |
| :--- | :--- | :--- |
| **1. `patch_worktree` + Verification `PASS`** *(Default)* | Writes immutable patch artifact `~/.openagents/sessions/<sid>/delegates/<subHandle>.patch`, acquires `FileOperationLockManager` locks on touched parent paths, applies cleanly to `parentCwd` via `git apply --3way --whitespace=nowarn`, verifies post-apply file hashes, and **only after confirmed apply** removes `<wtDir>`. | Records `confirmedInvariants` (`file:<relPath> sha256=... via <delegate>`) + `cmd_ok` for `verifyCommand`; marks matching `subgoal` `verified_locked`. |
| **2. `patch_worktree` + Verification `FAIL` (or 3-way apply conflict, or `--keep-worktree`)** | **Preserves `<wtDir>`** on branch `oa-delegate/<subHandle>` (never `--force` deletes unmerged work!) and saves `<subHandle>.patch`. Returns `admitted: false`, `worktreePath`, `patchPath`, and exact failing check output to Agent Q. | Appends normalized delegate patch/test failure to `falsifiedDeadEnds` (`witnessSeq`) so neither Q nor a second delegate repeats the broken approach. |
| **3. `read_only_advise` (`--plan`)** | Runs Antigravity (`executionMode: "plan"`) or Claude (`permissionMode: "plan"`, `disallowedTools: ["Edit", "Write", "NotebookEdit"]`), asserts `0` dirty files, removes `<wtDir>`, and returns structured findings. | Appends candidate hypotheses (`activeHypotheses`) if proposed; `0` file mutations. |

---

## 7. Adapter Upgrades: Warm Antigravity ACP Router Pool, Claude Agent SDK Parity & Loop Guards

### 7.1 `AntigravityDelegateManager` Upgrades (`packages/agent/src/delegates/antigravityDelegateManager.ts`)

1. **Warm `--process-per-session` Router Pool (`B7` Fix):**
   - Key warm `AcpAgentRunner` router processes by `launchFingerprint` (`binaryPath`, `authMode`, `profileMode`, `enableSandbox`, `cwd` root).
   - Because `agy acp --stdio --process-per-session` spawns an isolated `agy acp --worker` child per `session/new` while sharing one lightweight Go router, keeping the router alive across turns eliminates `~600–1,200 ms` cold startup on multi-turn follow-ups (`sendSubagentMessage` / `sessionId: "sub-01"`), keeps background subagents alive until `continuation_settled`, and cleans up after an idle TTL (`10 minutes` default) or `close()`.
   - Enforce Conductor's crash circuit breaker: max `3` automatic router restarts within `10` minutes with jittered backoff; fail fast on non-retriable `SIGILL` / auth `401`.
2. **Pass Missing `AcpAgentRunner` Capabilities (`B6` Fix):**
   - Pass `capabilityOverrides: { httpMcp: true }` whenever `--process-per-session` is active (fixing `agy` `1.5.22`'s omitted `mcpCapabilities.http` advertisement so `SessionMcpHost` HTTP MCP servers attach reliably).
   - Pass `systemPromptAppend` containing the compiled `<agent_q_delegation_brief>` + worktree hygiene rules (delivered via `_meta.antigravity.systemPrompt.append`).
3. **Pre-Flight Quota Check & Model/Effort Discovery:**
   - Before dispatching to Antigravity in OAuth mode, consult `AntigravityQuotaCache` (`5m` TTL `agy usage --json`). If the requested model family (`gemini` or `claude` group in `agy`) has `remainingFraction === 0` or `disabled === true`, return an immediate typed `quota_exhausted` error (with `resetsAtMs`) in `< 5 ms` rather than spawning a turn that soft-fails with `end_turn`—allowing Agent Q to either finish locally on Qwen4 or route to `ClaudeDelegateManager` if enabled!
4. **Read-Only `openagents-q-context` Loopback MCP Endpoint (Optional Zero-Bloat Pull):**
   - Expose a read-only scoped route `/mcp/q-context?session=<sid>&depth=1` on `SessionMcpHost` offering three read-only tools (`GetQSymbolicLedger`, `GetStepZeroBriefing`, `ListFalsifiedDeadEnds`)—explicitly **excluding** `CreateSession` / `DelegateToExternalAgent` when `depth >= 1` so `Antigravity -> Agent Q -> Antigravity` infinite recursion is structurally impossible!

### 7.2 `ClaudeDelegateManager` Upgrades (`packages/agent/src/delegates/claudeDelegateManager.ts`)

1. **Fix `permission_asked` Parent Session Routing (`B7` Fix):**
   - Emit `permission_asked` with `sessionId: run.parentSessionId` (carrying `subagentId: run.id` in metadata), matching `AntigravityDelegateManager` (`line 657`) and `OpenAgentsEngine.replyPermission` routing.
2. **Wire `mcpServers`, `systemPrompt` Append, `effort`, `additionalDirectories` & Loop Block (`B6` Fix):**
   - Populate `sdkOptions` completely in `ClaudeDelegateManager.runTask`:
     ```ts
     const sdkOptions: ClaudeSdkOptions = {
       pathToClaudeCodeExecutable: binaryPath,
       cwd: effectiveCwd,
       ...(projectConfigRoot ? { projectConfigRoot } : {}),
       ...(req.additionalDirectories?.length ? { additionalDirectories: [...req.additionalDirectories] } : {}),
       env,
       abortController,
       permissionMode,
       ...(req.effort ? { effort: req.effort === "xhigh" ? "max" : req.effort } : {}),
       maxBudgetUsd,
       maxTurns,
       includePartialMessages: true,
       mcpServersDelivery,
       ...(mcpServers ? { mcpServers } : {}),
       systemPrompt: {
         type: "preset",
         preset: "claude_code",
         append: compiledDelegationSystemAppend
       },
       disallowedTools: [
         "mcp__openagents__CreateSession",
         "mcp__openagents__DelegateToExternalAgent",
         ...(permissionMode === "plan" ? ["Edit", "Write", "NotebookEdit"] : [])
       ],
       ...(model ? { model } : {}),
       ...(resumeClaudeSessionId ? { resume: resumeClaudeSessionId } : {}),
       canUseTool: this.createCanUseToolHandler(run)
     }
     ```
3. **Unified Diff Synthesis for Claude File Edits:**
   - Capture pre-edit file snapshots inside `createCanUseToolHandler` / `projectSdkMessage` for `Edit` and `Write` tool calls (reusing `synthesizeUnifiedDiffFromSnapshots`), emitting structured diffs into `EngineSubagentActivityItem` so Desktop's Review Pane and Class-E `oa-exec-diff-verify` treat Claude Agent SDK runs and Antigravity ACP runs identically.
4. **External Subagent Settlement Barrier in `waitForIdleTree` (`B8` Fix):**
   - Update `packages/agent/src/engine/sessionOperations.ts` (`waitForIdleTree`) to check `adapter.awaitIdle?.(subagentId)` on `ctx.externalSubagentAdapters` whenever `sub.id` matches an adapter's `idPrefix` (`ext_agy_*`, `ext_claude_*`), instead of calling `oc.sessions.wait` on non-OpenCode IDs.

---

## 8. Unified UX, Programmatic Control (`AgentQClient` / CLI / HTTP / MCP) & Benchmark Flywheel

### 8.1 Desktop & Web `@effect/ui` Experience (`packages/ui/` + `apps/web/`)

- **Zero-Cloud Local Sovereignty Preserved:** A signed-out user in `localOnlyMode` running `$0.00` local Agent Q (`psionic-qwen4-serve`) with local `agy` (`oauth_personal` / `api_key`) or local `claude` (`~/.claude` / `api_key`) can use `/agy`, `/claude`, `@agy`, `@claude`, and autonomous `delegate_agent` **without signing into OpenAgents Cloud**.
- **Live Subagent Drawer & Diff Review Integration:**
  - Delegated runs appear in real time with short sequential badges (`sub-01 · Google Antigravity · Gemini 4 Carbon` / `sub-02 · Claude Code · Sonnet 4.6`), live streaming thoughts, tool executions, interactive permission cards (`Allow once` / `Always allow` / `Reject`), and ACP `elicitation` question forms.
  - When a `patch_worktree` run finishes with `admitted: true`, the assistant card shows a compact verified badge (`Verified & applied +42 / -11 lines across 2 files · Class-E sha256:7ed1c1… · 1-click Undo`). When `admitted: false` (`keep_worktree`), it renders `[Inspect Worktree Diff]`, `[Retry Verification]`, and `[Discard Worktree]` actions.
- **v1.0 Billing Display Compliance (`AGENTS.md`):** OpenAgents Managed credits remain strictly USD (`$0.00` for local Agent Q). External delegate cards report USD cost (`$0.12` from Claude SDK `total_cost_usd`) or Antigravity quota window (`5h window: 14% used`), with zero crypto/`sats` strings anywhere in v1 UI.

### 8.2 Full Parity Across All Five Programmatic Surfaces (`B9` Fix)

1. **Standalone Headless Factory (`createProgrammaticAgentQ` in `packages/agent/src/q/programmaticClient.ts`):**
   - Extend `ProgrammaticAgentQOptions` with optional `delegates?: { antigravity?: Partial<AntigravityDelegateConfig> & { apiKey?: string }; claude?: Partial<ClaudeDelegateConfig> & { apiKey?: string } }` (plus `autoDiscoverLocalDelegates?: boolean`).
   - Instantiates `AntigravityDelegateManager` + `ClaudeDelegateManager`, registers `externalSubagentAdapters`, mounts `QSovereignDelegateOrchestrator`, and syncs `delegate_agent` / `external_agents`—enabling 100% headless Node, CI, and benchmark delegation without Electron!
2. **`AgentQControlCoordinator` Unified Routing (`packages/agent/src/q/programmaticControl.ts`):**
   - `runTurn()` parses `parseComposerDelegateCommand(prompt)` alongside `parseTBenchSlashCommand(prompt)`. Direct `/agy`, `/claude`, `/delegate`, and leading `@agy`/`@claude` commands execute through `QSovereignDelegateOrchestrator`, stream `subagent_*` SSE frames to subscribers, and update `QSymbolicStateLedger`.
   - Desktop `desktopMessageRouter.ts` routes `delegateDirect` through `rt.agentQControl.runDirectDelegate(...)` instead of bypassing `AgentQControlCoordinator`, eliminating the UI-vs-programmatic split brain.
3. **Standalone CLI (`oa-desktop agent-q`):**
   ```sh
   # Inspect installed/authenticated status, models, and quota buckets for Antigravity & Claude SDK
   oa-desktop agent-q delegates status [--json]

   # Dispatch a verified worktree task directly to Antigravity or Claude (synced to UI or --headless)
   oa-desktop agent-q delegate agy "Refactor parser.ts error recovery" \
     --worktree --effort high --verify "pnpm --dir packages/agent test" --stream

   oa-desktop agent-q delegate claude "Audit q_authority.coax boundary tests" \
     --mode read_only_advise --max-budget-usd 1.50 --headless --json

   # Or let Agent Q orchestrate delegation inside a normal Agent Q turn
   oa-desktop agent-q run "Write failing race tests locally, then have @agy fix tokenStore.ts" --stream --sync-ui
   ```
4. **Loopback REST + SSE (`/v1/agent-q/*`) & MCP (`/mcp/openagents`):**
   - `GET /v1/agent-q/delegates` — Live readiness, detected versions (`agy`, `claude`), auth modes, discovered Antigravity models/modes/quota buckets, and active `sub-NN` runs.
   - `POST /v1/agent-q/sessions/:id/delegate` — Programmatic `QSovereignDelegateOrchestrator` invocation (`stream: true` SSE or JSON await).
   - MCP tools `GetExternalDelegatesStatus` and `DelegateToExternalAgent` (guarded by `X-OA-Delegate-Depth: 1` loop prevention).

### 8.3 Terminal-Bench 4.1 Leaderboard Hygiene & Ch 247 Rank-8 LoRA Distillation

1. **Strict Leaderboard Separation (`TERMINAL_BENCH_HILLCLIMBING_SPEC.md` §1.3 L5 & §3.2):**
   - Canonical Agent Q leaderboard rows (`agent-q/agent-q`, `$0.00` local Qwen4) MUST run with `q.delegate.sovereign` disabled (`0` external calls).
   - Hybrid sovereign-delegation evaluations (`agent-q + antigravity` or `agent-q + claude`) are recorded under an explicit separate `policyId` (`"agent-q-hybrid-agy"`, `"agent-q-hybrid-claude"`), metering exact `costUsd`, escalation rate (`%` of tasks escalated), and $\mathcal{L}(\pi)$ (`computeExpectedTotalCostLossUnits`), using dedicated API keys rather than shared interactive OAuth sessions during batch sweeps.
2. **Closing the Local Improvement Flywheel (`MASTER_SPEC.md` §6.2.5):**
   - When opted in on development/interactive repos, winning `ATIF-v1.8` trajectories from Antigravity and Claude delegates pass through `harvestDecontaminatedAtifTraces` (`packages/agent/src/q/lora/rank8LoraAndQuarantine.ts` + `#authority q_auth_admit_training_trace`):
     - Redacts all Gitleaks-class secrets,
     - Hard-blocks every `tb41_confirm`, `tb41_vault`, and `tb2_vault10_holdout` task ID (`splits/tb41-splits.json`),
     - Feeds local `H2_ROUTING_ONLY` rank-8 LoRA training gated by **Ch 274 4-Gate Quarantine** so local `$0.00` Agent Q steadily absorbs frontier decomposition patterns.

---

## 9. Wire Contracts (`protocols/proto/`) & Phased Implementation Roadmap (Waves D0–D5)

### 9.1 Wire Registry Addition (`protocols/proto/`)

Per `AGENTS.md`, Wave D0 registers **`openagents.agent-q.delegation.v1`** at `protocols/proto/coder/agent-q-delegation-v1.json` and adds it to `protocols/proto/registry.json` (verified by `./vendor/coax/coax/web/tool.sh wire-check`), covering:
- `QDelegationBrief`, `QDelegateTaskRequest`, `QDelegatePatchArtifact`, `QDelegateVerificationReceipt` (`classEDiffReceipts[]`, `verifyExitCode`, `landingOutcome`), and `QDelegatesStatusSnapshot`.

### 9.2 Implementation Waves & Real End-to-End Verification Gates

| Wave | Scope & Touched Files | Falsifiable Verification Gate |
| :--- | :--- | :--- |
| **Wave D0 — `#authority` Delegate Gate, Classification Fix & Wire Schema** *(Fixes B5)* | • Add `q_auth_delegate_gate` + `#test` suite to `runtime/agent/q_authority.coax`<br>• Fix `classifyToolCapabilityAndReversibility` in `packages/agent/src/q/liveSymbolicHarness.ts` (`capability: "send"`, `reversibilityTier: 1\|2`, `taintSource: null` for worktree-verified sovereign delegates)<br>• Register `protocols/proto/coder/agent-q-delegation-v1.json` in `protocols/proto/registry.json` | • `./vendor/coax/coax/bin/coax test runtime/agent/q_authority.coax --library`<br>• `./vendor/coax/coax/bin/coax mutate runtime/agent/q_authority.coax --changed origin/main --library` → **`0` surviving mutants**<br>• `./vendor/coax/coax/web/tool.sh wire-check`<br>• `pnpm --dir packages/agent test` |
| **Wave D1 — Streaming `LoopbackProviderProxy` v2 & `QSovereignDelegateOrchestrator`** *(Fixes B2, B3, B4, B8)* | • Upgrade `createLoopbackProviderProxy` (`sovereignDelegates.ts`) for zero-buffering SSE, `/anthropic/*` (`x-api-key`) & `/gemini/*` (`x-goog-api-key` + isolated `GEMINI_HOME` `modelProvider: "gemini"`), and proper OAuth passthrough<br>• Build `QSovereignDelegateOrchestrator` (`compileSovereignDelegationBrief`, neutralized `core.hooksPath=/dev/null` worktree + uncommitted parent diff overlay, real per-hunk `oa-exec-diff-verify`, `verifyCommand` + 1-shot Judge Channel-Break repair, `git apply --3way` landing, and `keep_worktree` on failure) | • Unit + integration tests verifying: (1) SSE streaming chunks arrive `< 20 ms` without buffering, (2) `0` raw API keys in child `process.env`, (3) uncommitted parent files appear inside `<wtDir>`, (4) verified delegate edits land in `parentCwd` via `git apply --3way`, (5) failing `verifyCommand` preserves `<wtDir>` and records `falsifiedDeadEnds`, and (6) real per-hunk Class-E `oa-exec-diff-verify` rejects tampered line counts |
| **Wave D2 — Agent Q Tool Gateway, XML DFA & `Snapshot B` Continuity** *(Fixes B1, B8)* | • Update `promptAndContextHooks.ts`, `toolHooks.ts`, and `toolRegistration.ts` to expose `delegate_agent` (~185 tokens when ≥1 delegate enabled; `0` tokens when disabled) + `get_dynamic_tools` / `call_dynamic_tool` on `262K` `agent-q`<br>• Verify `Qwen4XmlToolDfa` compiles `delegate_agent` XML calls cleanly<br>• Wire mid-session toggle `<context_delta>` (`0` intra-epoch `Snapshot B` invalidations)<br>• Fix `waitForIdleTree` (`sessionOperations.ts`) to await external subagent adapters | • `pnpm check:packages && pnpm test:packages`<br>• Profile composition check (`--dump-composition` `< 5,000` Tier-1 tokens, `0` `UNKNOWN_TOOL`)<br>• Live `psionic-qwen4-serve` test proving `prefixInvalidations === 0` across multi-step `delegate_agent` turns and `@agy` / `@claude` `<delegation_hint>` prompts |
| **Wave D3 — Warm `AntigravityDelegateManager` Pool & `ClaudeDelegateManager` Full Parity** *(Fixes B6, B7)* | • Upgrade `AntigravityDelegateManager`: warm `--process-per-session` `AcpAgentRunner` pool keyed by `launchFingerprint`, `capabilityOverrides: { httpMcp: true }`, `systemPromptAppend`, `5m` quota pre-check, and read-only `/mcp/q-context` (`depth=1` recursion guard)<br>• Upgrade `ClaudeDelegateManager`: `permission_asked` `sessionId: run.parentSessionId`, `mcpServers` + `systemPrompt` preset append + `effort` + `disallowedTools` loop guard + synthesized unified file diffs | • `packages/agent/tests/antigravity-delegate.test.ts` & `apps/desktop/src/main/delegates/claudeDelegate.test.ts` covering warm session resume (`sub-01`), HTTP MCP attachment, permission/elicitation round-trip, unified diff synthesis, and depth-1 loop refusal |
| **Wave D4 — Headless SDK, CLI, REST/SSE, MCP & `@effect/ui` Surfaces** *(Fixes B9)* | • Wire `delegates` into `createProgrammaticAgentQ` (`programmaticClient.ts`) & `AgentQControlCoordinator` (`programmaticControl.ts`)<br>• Route Desktop `delegateDirect` (`desktopMessageRouter.ts`) through `agentQControl`<br>• Add `oa-desktop agent-q delegates` & `oa-desktop agent-q delegate <agy\|claude>`, `/v1/agent-q/delegates`, `/v1/agent-q/sessions/:id/delegate`, and MCP tools<br>• Add `Apply / Discard Worktree` & `sub-NN` verified diff badges in `@openagentsinc/ui` & `apps/web/` | • `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test`<br>• `pnpm --dir apps/web verify`<br>• Programmatic parity suite (`agent-q-programmatic-control.test.ts`) exercising `/agy`, `/claude`, `delegate_agent`, and permission/question replies over SDK, CLI, REST+SSE, and MCP |
| **Wave D5 — Live End-to-End Silicon & Packaged `OpenAgents.app` Verification** | • Build packaged `/Applications/OpenAgents.app` (`apps/desktop/build.sh`)<br>• Execute live E2E smoke (`SSH_CONNECTION=1`, hard OS `timeout` + watchdog):<br>  1. Local `psionic-qwen4-serve` Agent Q autonomously invokes `delegate_agent(target: "antigravity")` against real `agy acp`, verifies in isolated worktree, applies diff, and updates `<epoch_ledger>`<br>  2. Local Agent Q invokes `delegate_agent(target: "claude")` against real `@anthropic-ai/claude-agent-sdk` (`claude`), bridges a tool permission, verifies tests locally, and applies diff<br>  3. Direct `/agy` and `/claude` in signed-out `localOnlyMode` UI + `oa-desktop agent-q delegate` CLI | • Real packaged `OpenAgents.app` (`Contents/Info.plist` verified) + live `psionic-qwen4-serve` + live `agy acp` + live `claude` E2E receipts committed under `docs/agent-q/baselines/q8-external-delegation-receipt.{json,md}` (`0` `Snapshot B` invalidations, `0` leaked env secrets, `100%` Class-E diff receipt match) |
