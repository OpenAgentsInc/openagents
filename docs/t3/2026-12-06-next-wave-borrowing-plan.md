# Next-Wave T3 Code Borrowing Plan (`a86e3007ef` × `Agent Q` + `OpenAgents Pro`)

- **Date:** 2026-12-06
- **Status:** Active Architectural & Execution Plan (Supersedes the 2026-11-22 Next-Steps Queue)
- **T3 Code baseline:** `~/work/projects/repos/t3code` (`pingdotgg/t3code`, `origin/main` @ [`a86e3007ef`](https://github.com/pingdotgg/t3code/commit/a86e3007ef), `v0.1.15-nightly.20261206.5838` / server `0.1.14` — **+4,050 commits** since the 2026-11-22 `18850a5eeb` reference)
- **OpenAgents baseline:** `origin/main` @ `355decc741` (Post-`#14260`/`#14277` unified `@effect/ui` + Electron + Coax workspace, **Agent Q Phases Q0–Q7** shipped, **OpenAgents Pro Waves 1–5 & Slack Agent v1** shipped)
- **Companion Specifications:**
  - **T3 Hub & Policy:** [`README.md`](README.md) · [`2026-11-22-t3code-borrowing-theory.md`](2026-11-22-t3code-borrowing-theory.md) · [`reference.md`](reference.md) · [`antigravity-quirks.md`](antigravity-quirks.md)
  - **OpenAgents Pro:** [`../pro/README.md`](../pro/README.md) · [`../pro/SLACK_AGENT_SPEC.md`](../pro/SLACK_AGENT_SPEC.md)
  - **Agent Q:** [`../agent-q/MASTER_SPEC.md`](../agent-q/MASTER_SPEC.md) · [`../agent-q/ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md`](../agent-q/ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md) · [`../agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md`](../agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md) · [`../agent-q/CLOUD_GPU_TUNNEL_SPEC.md`](../agent-q/CLOUD_GPU_TUNNEL_SPEC.md) · [`../agent-q/PROGRAMMATIC_CONTROL.md`](../agent-q/PROGRAMMATIC_CONTROL.md) · [`../agent-q/symbolic-reasoning-lessons.md`](../agent-q/symbolic-reasoning-lessons.md)
- **Audit Method:** Direct source and commit-log inspection of `pingdotgg/t3code` (`18850a5eeb..a86e3007ef`) and `OpenAgentsInc/openagents` (`origin/main`). Zero upstream scripts, binaries, or installers were executed; zero credential files were opened.

---

## 1. Executive Summary & Architectural Recalibration (`Nov 22 → Dec 6, 2026`)

Both repositories moved dramatically in the fourteen days since [`2026-11-22-t3code-borrowing-theory.md`](2026-11-22-t3code-borrowing-theory.md):

1. **OpenAgents Rebuilt Its Product Surface & Shipped Agent Q + OpenAgents Pro:**
   - **Frontend & Orchestration Unification (`#14260`, `#14277`):** OpenAgents retired the legacy Coax Metal/Vulkan desktop/mobile UI shells (`apps/openagents-desktop/`, `coax/native/`, 29-flag `flags.coax`) and unified Desktop (`apps/desktop/`), Web (`apps/web/`), iOS (`apps/ios/`), and Android (`apps/android/`) onto **Effect v4 (`4.2.0`) + `@effect/ui` + Electron + `@openagentsinc/{shared,ui,agent,voice,effect-acp,effect-3d}`**, while keeping **Coax** canonical for GPU compilation (`vendor/coax/`), **Psionic** ML kernels (`vendor/psionic/`), `#authority` zero-surviving-mutant policies (`runtime/`), post-quantum/Nostr/Bitcoin protocols (`protocols/`), and standalone native CLI/daemons (`apps/cli/`, `apps/daemon/`).
   - **Agent Q (`docs/agent-q/`, Phases Q0–Q7 Shipped):** Local-first `$0.00` coding intelligence on `psionic-qwen4-serve` (`Qwen4-35B-A3B`, `262K` ctx, `Snapshot A/B`, `SlotBook` KV/GDN), 13 Tassadar Class-E `binary64` exact weight cores (`exec-vm-v1`), `QSymbolicStateLedger` (`+40.0 pp` on Axis 6 OOD; `25/25` Docker A/B cutting mean turns `6.16 → 2.08`), `< 250 ms` Step-0 probes + `Olmicro` sidecar, 5-surface programmatic control (`desktop-control.json`), and active specs for **Sovereign External Delegation** (`Waves D0–D5`), **Split `(QLlmRoute, QExecutionWorld)`** (`Waves S0–S5`), and **Ephemeral E2EE Cloud GPU Tunnels** (`Waves C0–C4`).
   - **OpenAgents Pro & `@OpenAgents` in Slack (`docs/pro/`, Waves 1–5 & `S0–S1` Shipped, `S2–S8` Specified):** Six irreducible primitives under `Project` (`prj_`) and `Scope` (`session -> project -> user -> team`)—`Interaction` (`ixn_`), `Context & Memory` (`memstore_` + `ACL-Before-Rank` `contextChunks`), `Capability/Grant/DisclosurePolicy` + encrypted `Vault` (`vlt_`), `Revisioned Resource & MCP Apps` (`artv_`), `Work Graph` (`work_`), and `Projection & ActivitySummary`—plus full `/v1` Managed Agents parity and multiplayer Slack team agents.
2. **T3 Code Merged +4,050 Commits (`18850a5eeb → a86e3007ef`, `v0.1.14` / `v0.1.15-nightly`):**
   - Upgraded to **Effect `4.2.0`** (`#47767`) and **ACP `schema-v1.35.0`** (`#46397`); consolidated from 11 to **10 built-in drivers** (folding Grok into Cursor/Grok Build `#46363`); grew SQLite to **133 top-level migrations**; and distilled `docs/internals/00..17`.
   - Shipped major engineering upgrades that directly intersect our active Agent Q and Pro roadmaps: **60+ new Antigravity (`agy >= 1.5.1`, rec `>= 1.5.22`) & `effect-acp` fixes**, a **Last-Hop Loopback MCP Gateway (`/mcp/up/<name>`) + secret-safe local agent MCP importer**, the **`[NBR]` wire/cold-open/sync performance architecture** (`-80%` active turn & shell bytes, `-72.5%` cold thread open, `CommandOutputHub`, ordinal timeline gaps), **cross-machine Git-bundle thread handoff (`HandoffGit.ts`)**, **turn-end checkpoint lane & `Edit from here` task/plan retirement**, **rich workflow questions & concurrency pools**, and **kernel process-identity (`TASK_AUDIT_TOKEN` / `pidfd`) & worktree-script approval guards**.

### Updated Selective-Borrowing Rule for the Effect v4 + Coax Era

In Nov 2026, [`2026-11-22-t3code-borrowing-theory.md`](2026-11-22-t3code-borrowing-theory.md) rejected Electron and Effect-TS because UI widgets had to be hand-built in custom Coax Metal/Vulkan shaders. Today, **both codebases share Effect `4.2.0`, Electron, and `effect-acp`**, dropping the mechanical translation cost of TypeScript/ACP/wire patterns from `10x` to `~1x`.

**That makes architectural discipline *more* important, not less:**
- **Steal (Layer 1 & Layer 2):** Protocol quirks (`agy`, `claude`, `codex`, `effect-acp` `v1.35.0`), last-hop MCP credential brokering, `[NBR]` wire/projection byte budgets, checkpoint/rewind coordination, git-bundle workspace handoff, and kernel process-identity safety—translating every security/admission rule into **`#authority` Coax (`0` surviving mutants)** and **`protocols/proto/registry.json` (`wire-check`)**.
- **Compose, Never Silo (OpenAgents Pro Law):** Never import T3's standalone `workflows`, `issues`, or `pullRequests` server silos. Fold rich question semantics, concurrency pools, and subject deduplication directly into OpenAgents Pro's existing **`Interaction` (`ixn_`)** and **`Deployment` (`depl_`)** primitives ([`../pro/README.md`](../pro/README.md) §1).
- **Reject Permanently (Layer 4 & Layer 5):** Never dilute Agent Q's `$0.00` local-first co-design moat to maintain 10 external CLI drivers, 8 Git forges, Jira/GitCafe trackers, `.dmg`/EPUB/image-drawing viewers, 11-locale i18n, or Clerk/Cloudflare centralized `T3 Connect` lock-in.

---

## 2. Fresh Audit: What T3 Code Added Since Nov 22 (`18850a5eeb..a86e3007ef`, +4,050 Commits)

| Cluster | Upstream Evidence (`pingdotgg/t3code` @ `a86e3007ef`) | Why It Matters to OpenAgents Today |
| :--- | :--- | :--- |
| **1. `effect-acp` `v1.35.0` & Antigravity `1.5.22+` Hardening** | `packages/effect-acp` (`#46397` `schema-v1.35.0`, `#40426`, `#48917`), `provider-acp` (`#49863`, `#49409`, `#46652`, `#41243`, `#43233`, `#48334`, `#48427`), `Antigravity*` & `model-manifest.json` (`>=1.5.1 <2` rec `>=1.5.22` `#43087`; `agy usage` only `#43026`/`#47750`/`#48546`/`#48745`; `/swarm` & revived native subagents `#42649`/`#46929`/`#48923`/`#48952`/`#44099`; `update_steps` `#41923`; steer ordering & 404 resume `#49057`/`#46283`; `PATH`-first `agy` + managed fallback `VendorCliInstallation.ts` `#47244`; missing Node.js diagnostic `#50130`; `"Default"` model sentinel `#48754`; effort discovery `#48039`; Turn-1 HTTP MCP `#47463`/`#48019`). | Directly hardens `@openagentsinc/effect-acp` (currently on older `272`-def `schema.unstable.json`) and closes real edge cases for **Agent Q Sovereign Delegation (`Waves D0–D5`)** in [`ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md`](../agent-q/ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md). |
| **2. Claude Agent SDK & Codex Adapter Fixes** | `ClaudeAdapterV2.ts`, `ClaudeAuth.ts`, `CodexAdapterV2.ts`, `CodexCliAuth.ts`: follow-ups during auto-compaction steer into turn (`#50129`); idle-released missing-conversation recovery (`#50227`, `#48683`); fresh session on pre-init exit (`#48908`); resume after stopped steered turn (`#47447`); never mark stopped thinking (`#45599`) or cut-off replies (`#45621`) as completed; queue mid-turn `$skill` mentions instead of steering (`#48547`); stop child daemons/subagents on exit/rollback (`#47123`, `#46957`). | Directly hardens `ClaudeDelegateManager` (`@anthropic-ai/claude-agent-sdk@0.3.335`), `OpenAgentsEngine` compaction/steer races, and Pro Slack `$skill` invocation (`SLACK_AGENT_SPEC.md` §12). |
| **3. Last-Hop MCP Gateway & Secret-Safe Config Importer** | `apps/server/src/mcp/{McpGateway,McpGatewayHttp,mcpGatewayPolicy,AgentMcpServers,McpClientOAuth}.ts` (`#47943`, `#47948`, `#46510`, `#45306`, `#45175`): host proxies signed-in HTTP MCP servers at `/mcp/up/<name>` using thread-scoped session bearers + `Deferred` revocation on policy/sign-out change; `AgentMcpServers.ts` imports `~/.claude` / `~/.codex` / `~/.gemini` MCP configs read-only, keeping plain `${ENV_VAR}` refs while blanking literal secrets and `${VAR:-secret}` fallbacks. | Unifies Desktop `SessionMcpHost` (`packages/agent/src/mcp/sessionMcpHost.ts`), Agent Q `LoopbackProviderProxy` (`oa_lbp_*`), and Pro's Zero-Secret Placeholder Proxy (`SLACK_AGENT_SPEC.md` §6 & §14) so delegated `agy` / `claude` runs never see raw MCP OAuth tokens. |
| **4. `[NBR]` Wire, Sync, Memory & Cold-Open Campaign** | `docs/internals/16_performance-regressions.md`, `ShellChangeLog.ts` (`#48467`), `CommandOutputHub.ts` (`#48441`), `threadSnapshotBody.ts` (`#48506`, `#48522`), `133_StripStoredToolOutputImageBytes.ts` (`#49136`), `threadHistoryMerge.ts` (`#48561`, `#49827`), `#47191` search subagent filter, `scripts/metrics/{core,wire,web,server,mobile}` (`#48543`, `#42606`, `#42975`). | Cuts cold thread load by `72.5%` and active streaming/shell wire by `60–80%`. Directly applies to OpenAgents Desktop/Web/Mobile transcript loading, Convex `streamDeltas`/`turnEvents`, `openagents-host` Tailscale/tunnel sync, and Slack/Web `around` pagination (`SLACK_AGENT_SPEC.md` §17.3). |
| **5. Cross-Machine Thread + Git Bundle Handoff** | `apps/server/src/peer/handoff/{ThreadHandoff,HandoffGit,HandoffImport}.ts`, `ThreadImportService.ts` (`#44773`–`#44775`, `#49005`, `#49963`, `#49968`, `#50112`, `#50135`): packages unpushed commits (relative to any upstream remote) + `tip` + staged Git index + untracked working-tree `snapshot` into a bounded git bundle; checks `< 1 KiB` blobs for LFS pointers; refuses dirty target checkouts; strips executable slash commands on history import; fences untrusted peer links until `adopt`ed. | Solves the missing workspace-state transfer seam when switching `QExecutionTarget` across machines ([`SPLIT_INFERENCE_EXECUTION_SPEC.md`](../agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md) §2.2) or handing off between local Desktop Agent Q and Cloud/Slack `ManagedSession`s (`[Continue here]`, [`SLACK_AGENT_SPEC.md`](../pro/SLACK_AGENT_SPEC.md) §17.1). |
| **6. Turn-End Checkpoint Lane & `Edit from here` Cleanup** | `docs/internals/01_architecture.md`, `CheckpointStore.ts`, `CheckpointRestoreSafety.ts` (`#49964`, `#49246`, `#49138`, `#48912`, `#46957`): turn completes immediately while checkpoint captures asynchronously on the thread's effect lane; steers/follow-ups/rewinds line up behind capture (with timeout fallback `#48912`); stopped turns keep their own diff (`#49138`); `Edit from here` retires discarded turns' tasks, subagents, and plans (`#49964`). | Upgrades our existing `packages/agent/src/checkpoints/gitCheckpointer.ts` (`refs/openagents-checkpoints/`) from a standalone Git helper into a safe, race-free session/ledger rewind system integrated with `QSymbolicStateLedger`. |
| **7. Durable Workflows Wave 2 & Rich Human Questions** | `apps/server/src/workflows/`, migrations `113..131` (`#42008`, `#42506`, `#42515`, `#42517`, `#42518`, `#48616`, `#50333`): workflow questions add described choices, required reasons, links, `answeredBy`, unknown-`questionId` refusal, and **question withdrawal without cancelling the run**; workflows add **named concurrency pools with queueing** and **`subject` lookup/dedupe**. | Maps 1-to-1 onto OpenAgents Pro's existing **`Interaction` (`ixn_`)** and **`Deployment` (`depl_`)** tables (`docs/pro/README.md` §3–§6) without introducing a parallel workflow silo. |
| **8. Host Process Identity, Worktree Script Gate & Load Backpressure** | `MacProcessAuditToken.ts` (Mach `TASK_AUDIT_TOKEN`), `LinuxProcessIdentity.ts`, `112_LayoutCommandApprovals.ts` (`#42386`), machine CPU/RAM/disk overload warnings + telling agents host load (`#44713`, `#44714`), protocol-signaled `startupPhase` (`03_providers.md`, `#41928`). | Prevents PID-reuse kill races on `psionic-qwen4-serve` / `agy` / `claude` / `pty-host`, blocks unapproved repo worktree setup scripts, and gives Agent Q deterministic RAM/VRAM backpressure before spawning subagents. |

---

## 3. Alignment Matrix: How Next-Wave T3 Borrows Map Into OpenAgents

Every item in this plan plugs directly into an existing OpenAgents seam—never creating a parallel stack:

```mermaid
flowchart LR
    subgraph T3["Upstream T3 Code Deltas (18850a5eeb -> a86e3007ef)"]
        C1["1. effect-acp v1.35 + agy 1.5.22 + Claude/Codex Fixes"]
        C2["2. Last-Hop /mcp/up Gateway + Read-Only MCP Importer"]
        C3["3. [NBR] CommandOutputHub, Snapshot Strip, ShellChangeLog & Gaps"]
        C4["4. Async Checkpoint Lane, Rewind Retirement & HandoffGit Bundle"]
        C5["5. Rich Questions, Withdraw, Pools, AuditToken & Script Gate"]
    end

    subgraph OA["OpenAgents Target Planes (origin/main)"]
        DEL["Agent Q Sovereign Delegation (Waves D0-D5)\npackages/effect-acp + packages/agent/src/delegates"]
        MCP["Loopback & Pro Zero-Secret Proxy (Phase S5)\npackages/agent/src/mcp + runtime/cloud/agent-proxy-policy.coax"]
        PERF["Engine, Web, Desktop & Mobile Sync\npackages/agent + apps/web + packages/ui + apps/daemon"]
        SPLIT["Agent Q Checkpoints & Split/Cloud Handoff (Waves S0-S5, C0-C4)\ngitCheckpointer.ts + QSymbolicStateLedger + openagents-host"]
        PRO["OpenAgents Pro & Slack Agent (Phases S2-S8)\nInteraction (ixn_) + Deployment (depl_) + #authority Coax"]
    end

    C1 --> DEL
    C2 --> MCP
    C3 --> PERF
    C4 --> SPLIT
    C5 --> PRO
```

---

## 4. Detailed Technical Plan: Five Scoped Tracks

### Track T3-W1 — `@openagentsinc/effect-acp` `v1.35.0` & Layer-1 Provider Hardening
**Aligns with:** [`ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md`](../agent-q/ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md) (Waves D0–D5)  
**Target paths:** `packages/effect-acp/`, `packages/shared/src/provider-adapter-core.ts`, `packages/agent/src/delegates/{antigravity*,claude*}`, `runtime/agent/engine/antigravity.coax`

1. **Upgrade `@openagentsinc/effect-acp` to ACP `schema-v1.35.0` & Harden Transport Lifecycle:**
   - Regenerate `packages/effect-acp/src/_generated/schema-v1.gen.ts` & `schema-v2.gen.ts` against **`schema-v1.35.0`** (T3 `#46397`).
   - **Stdio & child exit ordering (`#40426`, `#48917`):** In `packages/effect-acp/transports.ts` and `client.ts`, ensure a broken-pipe/write error on stdin never masks the child process's real exit code/stderr, and distinguish pre-`initialize` process death (`agent_exited_before_init`) from user cancellation (`interrupted`).
   - **Terminal settlement & memory caps (`#49863`, `#49409`, `#46652`, `#41243`, `#41256`):** In `antigravityAcpRunner.ts`, every terminal transition (`completed`, `Stop`/`session/cancel`, runtime error, child exit) must deterministically settle all in-flight tool rows, background holds, and pending permission/question deferreds; disconnect any session left half-open by an aborted MCP `initialize`; cap retained ACP terminal output per call at `1.25 MiB` (spilling full output to `out-0001.txt` per `#14375`); and evict settled turn records from live session memory.
   - **ACP `elicitation/create` Form Completeness (`#43233`, `#43380`, `#43251`, `#46667`, `#46727`, `#46733`, `#48334`, `#48427`):** Update `parseElicitationCreateQuestion` and `buildElicitationResponseFromAnswer` in `packages/shared/src/provider-adapter-core.ts` to: (a) fold `<id>_other` single-underscore free-text companion fields into the choice question, (b) allow skipping optional boolean/choice/number/integer/non-empty-string fields by omitting keys rather than sending `""`, (c) disambiguate duplicate choice titles with their option keys/values, (d) enforce `minItems`/`maxItems` choice counts before submit, and (e) keep empty `""` distinct from sentinel `_empty` config values.
2. **Harvest Post-`v0.1.11` Antigravity (`agy >= 1.5.1`, rec `>= 1.5.22`) Quirks:**
   - **Minimum version & `PATH`-first installer (`#43087`, `#47244`, `#50130`):** Raise minimum supported `agy` floor from `1.5.0` to **`>= 1.5.1 < 2`** (recommended `>= 1.5.22`, matching `model-manifest.json`). Prefer a healthy user-installed `agy` on `PATH` (updating only through its provably owning installer) with automatic fallback to OpenAgents' SHA-512 managed runtime (`antigravityInstaller.ts`), and surface a clear *"Node.js is required by this Antigravity MCP/plugin"* error on `ENOENT node` instead of misclassifying as missing API key (`#50130`).
   - **ToS-Clean Quota & Reset Parsing (`#43026`, `#47750`, `#48546`, `#48745`, `#47723`, `#42339`):** Keep quota probing strictly on official `agy usage --json` (never internal `cloudcode-pa` HTTP endpoints), skip quota probes when auth/access is currently denied (`#48546`), fix cached refresh skipping (`#48745`), and parse both JSON-structured reset timestamps and `"Resets in ..."` strings (`#47723`, `#42339`) for Agent Q's pre-flight `q_auth_delegate_gate` (`quota_exhausted`).
   - **Native `/swarm`, Subagents, `update_steps` & Steer Ordering (`#42649`, `#46929`, `#48923`, `#48952`, `#44099`, `#41923`, `#49057`, `#46283`, `#48973`, `#47152`):**
     - Map Antigravity `update_steps` tool calls directly into OpenAgents' structured checklist state rather than noisy raw tool rows (`#41923`).
     - Surface `/swarm` workers and revived (`send_message` / post-restart) subagents in `EngineSubagentActivityItem`, extract each subagent's executed model from its transcript (`#48952`), and mark mid-turn reporting subagents settled as soon as they report (`#44099`).
     - Order mid-reply `session/prompt` steers strictly *after* the first settled reply segment (`#49057`), auto-resume sessions that hit transient `404` after a mid-turn steer (`#46283`), and mark non-zero shell exit codes (`#48973`) and failed file edits (`#47152`) as `status: "failed"` so Agent Q's verification loop never mistakes a failed tool for success.
     - Treat `"Default"` as a model-selection sentinel (never passing literal `"Default"` to `session/set_model`, `#48754`), probe effort levels across non-default models when default advertises none (`#48039`), resolve relative `fs/read_text_file` paths against session `cwd` + `additionalDirectories` (`#40454`, `#48738`), and ensure Turn-1 delegated sessions receive HTTP MCP servers (`#47463`, `#48019`).
3. **Harvest Claude Agent SDK & Codex Lifecycle Fixes:**
   - In `claudeDelegateManager.ts` and `OpenAgentsEngine`: steer follow-ups arriving *during* automatic compaction into the post-compaction turn (`#50129`); recover expired/missing Claude session IDs cleanly after idle unload without firing an empty background turn (`#50227`, `#48683`); start a fresh session if `claude` exits before initialization (`#48908`); preserve `resume` integrity after stopping a steered turn (`#47447`); record interrupted thinking/cut-off streams as `incomplete`/`attempt` rather than `completed` (`#45599`, `#45621`); and queue mid-turn `$skill` invocations for the next turn boundary instead of injecting them mid-stream (`#48547`).

---

### Track T3-W2 — Last-Hop Loopback MCP Gateway (`/mcp/up/<id>`) & Secret-Safe Config Discovery
**Aligns with:** [`ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md`](../agent-q/ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md) §5.2 & §7, [`../pro/SLACK_AGENT_SPEC.md`](../pro/SLACK_AGENT_SPEC.md) §6 & §14 (`Phase S5`)  
**Target paths:** `packages/agent/src/mcp/{sessionMcpHost,localMcpDiscovery,mcpTypes}.ts`, `runtime/cloud/agent-proxy-policy.coax`

1. **Last-Hop Loopback MCP Gateway (`/mcp/up/<serverId>` in `SessionMcpHost`):**
   - Today `SessionMcpHost` (`packages/agent/src/mcp/sessionMcpHost.ts`) serves `/mcp/openagents` and validates PKCE OAuth, but passing external HTTP MCP servers to child harnesses (`agy`, `claude`, `codex`) risks exposing upstream OAuth bearer tokens in child config/env.
   - Adopt T3 `McpGateway.ts` (`#47943`) + custom OAuth client ID support (`#46510`) + Pro CIMD (`SLACK_AGENT_SPEC.md` §14.2):
     - `SessionMcpHost` exposes `http://127.0.0.1:<port>/mcp/up/<serverId>` authenticated solely by a **session- and delegate-scoped `oa_mcp_<random>` bearer token** (`timingSafeEqual`).
     - `SessionMcpHost` attaches the real upstream OAuth / `Vault` credential **on the last hop**, governed by `#authority` host/destination matching (`agent-proxy-policy.coax`) and an Effect `Deferred` revocation handle that immediately severs open SSE/HTTP relays when the turn ends, the user signs out of that MCP server, or per-repo MCP exclusions change.
     - Add per-conversation MCP & skill overrides on top of workspace defaults (`#45175`), delivered via append-only `<context_delta>` mid-session so `Snapshot B` KV cache is never invalidated.
2. **Read-Only, Secret-Scrubbing Local MCP Config Importer (`localMcpDiscovery.ts`):**
   - Translate T3's `AgentMcpServers.ts` (`#47948`, `#45306`) into `packages/agent/src/mcp/localMcpDiscovery.ts`:
     - Scans `~/.claude.json`, `~/.codex/config.toml`, `~/.gemini/settings.json`, `~/.cursor/mcp.json`, and repo `.mcp.json` **strictly read-only** (OpenAgents never mutates another tool's config file).
     - Enforces the `#authority`-grade reference regex `/^(?:(?:Bearer|Basic|Token) )?\$\{(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}$/`: plain `${ENV_VAR}` references carry across, whereas **literal secret strings and `${VAR:-sk-...}` fallback defaults are stripped** and surfaced as `valuesToEnter` prompts backed by Electron `safeStorage` / Pro `Vault` (`vlt_`).

---

### Track T3-W3 — `[NBR]` Wire, Sync, Cold-Open & Search Hygiene
**Aligns with:** [`MASTER_SPEC.md`](../agent-q/MASTER_SPEC.md) §8.1, [`../pro/SLACK_AGENT_SPEC.md`](../pro/SLACK_AGENT_SPEC.md) §17.3 (`Phase S8`)  
**Target paths:** `packages/agent/src/{OpenAgentsEngine,conversationSearch}.ts`, `packages/agent/src/engine/eventProjector.ts`, `apps/web/src/{server,client}/`, `packages/ui/`, `runtime/agent/environment/remote-reliability.coax`

1. **Out-of-Event-Store Live Command Output (`CommandOutputHub` Law, `#48441`):**
   - Never persist high-frequency shell/PTY/Docker stdout deltas as durable `turnEvents` / `opencode.db` updates. Route live stdout chunks through an in-memory/loopback `CommandOutputStream` subscribed **only while the user has that tool row expanded**; commit only the final exit code, head/tail preview (`<= 4 KiB`), and sequential `out-0001.txt` spill reference (`#14375`) at tool completion.
2. **Zero Inline Base64 Tool Images & Preview-Compacted Cold Snapshots (`#49136`, `#48506`, `#48522`):**
   - Strip base64 image/PDF bytes from stored tool-output rows whenever a local `filePath` or `/v1/files` `file_` reference exists (`#49136`).
   - On initial thread open (Web, Desktop, iOS), load only active/recent uncollapsed turns with compact summaries behind settled `Worked for Xs` / Epoch boundaries (`-70%+` payload reduction), fetching full historical reasoning, subagent logs, and unified diffs on demand when expanded.
3. **`ShellChangeLog` Bounded Cursor Catch-Up & Subagent-Churn Isolation (`#48467`):**
   - Extend `runtime/agent/environment/remote-reliability.coax` and `apps/web/src/server/SessionHub.ts` so sidebar and Pro `Projection` (`GET /api/projections/attention`) cursors ignore internal child-subagent token/tool churn (updating the parent row only on `treeState` transitions: `needs_input > failed > working > idle > done`), retaining a `50`-aggregate sequence ring before falling back to a trimmed snapshot (`25` newest settled + all open/attention rows).
4. **Ordinal Gap-Aware `around` / `unreadCursor` Timeline Merging (`#48561`, `#49827`):**
   - Implement ordinal gap slices in `@openagentsinc/ui` & `apps/web` when opening a long thread via `around: unreadCursor`, a `conversationSearch` hit, or a Slack unfurl link—rendering skipped spans as explicit `[Load N earlier turns]` gap markers rather than fetching from turn 0.
5. **Subagent & Delegate Search De-Flooding (`#47191`):**
   - Update `packages/agent/src/conversationSearch.ts` and Pro `context.select` to exclude child subagent/delegate transcripts (`parentSessionId != null`, `ext_agy_*`, `ext_claude_*`) by default unless `includeSubagents: true` is requested.
6. **Alternating `A/B/B/A` Wire + UI Switch + Leak Soak Harness (`evals/wire-bench/`):**
   - Adopt T3's `16_performance-regressions.md` methodology: deterministic replay-seeded RX+TX wire byte budgets (compressed & uncompressed), cold/warm thread-switch latency, and multi-iteration heap/DOM/listener slope checks.

---

### Track T3-W4 — Async Checkpoint Lane, Coordinated Rewind & Git-Bundle Workspace Handoff
**Aligns with:** [`SPLIT_INFERENCE_EXECUTION_SPEC.md`](../agent-q/SPLIT_INFERENCE_EXECUTION_SPEC.md) §2.2, [`ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md`](../agent-q/ANTIGRAVITY_AND_CLAUDE_DELEGATION_SPEC.md) §6, [`../pro/SLACK_AGENT_SPEC.md`](../pro/SLACK_AGENT_SPEC.md) §17.1  
**Target paths:** `runtime/agent/checkpoint-policy.coax` (new `#authority` module), `packages/agent/src/checkpoints/gitCheckpointer.ts`, `packages/agent/src/q/symbolicLedger.ts`, `apps/daemon/host-exec.coax`, `protocols/proto/`

1. **Ordered Turn-End Checkpoint Lane & `#authority` `CheckpointRestoreSafety`:**
   - Extend `packages/agent/src/checkpoints/gitCheckpointer.ts` (`refs/openagents-checkpoints/`) and add `#authority runtime/agent/checkpoint-policy.coax` (`0` surviving mutants):
     - **Separate turn completion from checkpoint capture:** Mark the model turn settled immediately (preserving accurate tok/s and wall-clock telemetry), enqueue hidden-ref checkpoint capture on the session's ordered effect lane, capture partial working-tree diffs on explicit `Stop` (`#49138`), and serialize subsequent steers, queued follow-ups, or rewinds behind capture completion (with a `15 s` timeout fallback so a wedged git repo never blocks follow-ups forever, `#48912`).
     - **`#authority` Restore Preflight (`cp_auth_can_restore`):** Refuse filesystem restore before touching any file if: (a) another active session or delegate shares `workTreeRoot`, (b) `checkGitBusyState` reports rebase/merge/unmerged index (`101`/`102`), or (c) the target conversation/provider binding cannot roll back or fork to `targetSeq`.
     - **Coordinated State Retirement on `Edit from here` / Rewind (`#49964`, `#46957`):** Rewinding to `targetSeq` must atomically (1) stop and retire any running native/external subagents spawned after `targetSeq`, (2) withdraw open `Interaction` (`ixn_`) requests created after `targetSeq`, and (3) roll back `QSymbolicStateLedger` entries whose `witnessSeq > targetSeq` or `lockedAtSeq > targetSeq` so Q never hallucinates reverted edits as `confirmedInvariants`.
2. **Portable `HandoffPackage` Git Bundle for Split-Execution & Cloud/Slack Session Moves:**
   - Register **`openagents.workspace.handoff.v1`** in `protocols/proto/` (`wire-check`) inspired by T3's `HandoffGit.ts` (`#44773`–`#44775`, `#49963`–`#50135`):
     - Packages `(commits ahead of upstream remote + branch tip + staged Git index tree + untracked working-tree snapshot)` into a bounded (`<= 64 MiB`), secret-scanned git bundle.
     - Scans `< 1 KiB` candidate blobs for Git LFS pointers (`#49963`), refuses dirty destination checkouts (`#50112`) or conflicting checked-out branches, strips executable leading slash commands from imported transcript messages (`#49005`), and preserves `QSymbolicStateLedger` across **Laptop ↔ Enrolled Host (`QExecutionTarget` switch)** and **Desktop Agent Q ↔ Cloud/Slack `ManagedSession` (`[Continue here]`)** handoffs.

---

### Track T3-W5 — Pro Primitive Enrichments (`ixn_` / `depl_`) & Host Process/Resource Safety
**Aligns with:** [`../pro/README.md`](../pro/README.md) §3–§8, [`../pro/SLACK_AGENT_SPEC.md`](../pro/SLACK_AGENT_SPEC.md) §11–§17 (`Phases S2–S8`)  
**Target paths:** `apps/web/confect/tables/{interactions,deployments}.ts`, `runtime/cloud/action-review-policy.coax`, `apps/desktop/src/main/psionic/`, `apps/daemon/host.coax`, `packages/agent/src/harness/`

1. **Enrich OpenAgents Pro `Interaction` (`ixn_`) & `Deployment` (`depl_`)—Zero New Backend Silos:**
   - **Additive `Interaction` (`ixn_`) capabilities (`#42515`, `#42506`, `#50333`):**
     - Support optional per-choice `description`, `requireReason: boolean` (mandatory rationale text on high-risk `Ask` overrides, taint escalations, or spend-cap approvals), `contextLinks[]`, and verified `resolvedByAccountId` attribution.
     - Enforce `#authority` validation refusing any resolution payload referencing an unknown `questionId` / `optionId` (`#50333`).
     - Ensure `POST /api/projects/:id/interactions/:id/withdraw` (`#42506`) resumes a suspended agent/workflow fiber cleanly with `{ outcome: "withdrawn" }` *without* cancelling the parent `ManagedSession` or `DeploymentRun`.
   - **Additive `Deployment` (`depl_`) Concurrency Pools & `subject` Indexing (`#42518`, `#42517`, `#42008`):**
     - Add optional `concurrencyPoolKey` + `maxConcurrentRuns` (queueing bursty PR/incident webhook runs cleanly instead of either stampeding sandboxes or tripping the `10/min` hard error breaker) and `subjectKey` (`pr:owner/repo#482`, `incident:INC-91`) on `deploymentRuns` for `O(1)` deduplication and lookup.
     - Ensure Global Attention Inbox (`GET /api/projections/attention`) supports filtering by `Interaction` kind (`approval | question | custom_tool | disclosure_signoff | cap_increase`, `#42008`).
2. **Unforgeable Kernel Process Identity (`TASK_AUDIT_TOKEN` / `pidfd`), Worktree Script Gate & Resource Backpressure:**
   - **PID-Reuse-Immune Signaling (`MacProcessAuditToken.ts` / `LinuxProcessIdentity.ts`):** Capture macOS Mach `TASK_AUDIT_TOKEN` (8 × `uint32`) or Linux `(pid, /proc/<pid>/stat starttime)` / `pidfd` inside `apps/daemon/` and `apps/desktop/src/main/` whenever spawning `psionic-qwen4-serve`, `agy acp`, `claude`, `pty-host`, or `host-exec` jobs, verifying identity before `SIGTERM`/`SIGKILL`.
   - **`#authority` Worktree Setup Command Approval (`#42386`):** Never auto-execute repo-supplied worktree setup commands (`.coder/worktree.json`, post-checkout setup scripts) unless `(canonicalRepoRoot, sha256(scriptText))` holds an explicit user approval grant; invalidate automatically on any byte edit to the script.
   - **Host RAM/VRAM/Disk Overload Backpressure (`#44713`, `#44714`) & Signal-Driven `startupPhase` (`#41928`):** Feed `hardware.ts` / `openagents-host` free-RAM, free-VRAM, and free-disk telemetry into (a) UI health banners, (b) Agent Q's subagent/worktree concurrency cap + `<context_delta>` host-load warning when memory/disk is critical, and (c) strictly signal-driven `startupPhase` badges (`launching_sidecar`, `loading_weights`, `attaching_mcp`) that clear on Token 1 with zero synthetic timers.

---

## 5. Explicit Non-Goals: What to Leave Behind in T3's +4,050 Commits

| T3 Code Addition (`18850a5eeb..a86e3007ef`) | Disposition | Why OpenAgents Rejects It |
| :--- | :---: | :--- |
| **Standalone `workflows`, `pullRequests`, & `issues` server silos** (`113..131` SQLite tables, `_chat.workflows`, Jira Cloud `#38003`, JSM `#39942`, GitCafe `#39158`, TanStack Source `#49105`) | **Hard No** | Violates `docs/pro/README.md` §1 (*Primitives Over Workflow Silos*). OpenAgents composes these in user-space over the 6 Confect primitives + `/v1` Managed Agents + GitHub App + MCP connectors. |
| **10-Driver Horizontal Maintenance Matrix** (`Cursor 1.5.5`, `Fx`, `Kiro`, `Pi`, `Muse` as peer first-class engines) | **Hard No** | OpenAgents' primary engine is **Agent Q** (`$0.00` local Qwen4 + Psionic + Class-E exact cores), with **Antigravity (`agy acp`)**, **Claude Agent SDK**, **Codex**, and generic **`@openagentsinc/effect-acp`** as clean sovereign delegates. |
| **T3 Connect Default-Connect-Every-Machine Mesh & Clerk Relay** (`#49797`, `#49448`, `#42285`, `#43858`) | **Hard No** | OpenAgents uses sovereign keys (`NIP-HOST`), zero-config same-owner Tailscale (`:47109`/`:47110`), and stateless zero-DB PQC `oat1_...` E2EE tunnels (`CLOUD_GPU_TUNNEL_SPEC.md`). |
| **In-Chat Media/Document Bloat & 11-Locale i18n** (`.dmg` previewer `#48518`, EPUB read-along `#44015`, password-protected preview unlock `#44008`, image arrow-drawing `#45251`, Polish i18n `#41463`, read-aloud TTS `#35910`) | **Hard No** | High maintenance surface with zero leverage on coding/team-agent velocity; interactive rich views belong in sandboxed `MCP Apps` (`io.modelcontextprotocol/ui`). |
| **`apps/mobile-nitro` Parallel Mobile Port** (`#49141`, `#49508`) | **Hard No** | OpenAgents iOS (`apps/ios/`) and Android (`apps/android/`) already share `@openagentsinc/ui` (`pnpm build:mobile` → `Generated/WebUI/`, zero `.wasm`) over headless native shells. |

---

## 6. Sequenced Execution Roadmap & End-to-End Verification Gates

Each wave ships as focused, rebased commits directly to `origin/main` with `#authority` zero-survivor mutation proofs and live packaged E2E verification (`AGENTS.md`):

| Wave | Scope & Primary Files | Concrete Verification Gate ("Done Means the Real Thing Works") |
| :--- | :--- | :--- |
| **Wave T3-N1 — `@openagentsinc/effect-acp` `v1.35.0` + Layer-1 `agy` / `claude` Quirks** *(Pairs with Agent Q Waves D0–D3)* | • Sync `packages/effect-acp` to `schema-v1.35.0` + exit-before-init / write-error / cancel-tool-cleanup / `1.25 MiB` terminal cap<br>• Update `provider-adapter-core.ts` (`elicitation` 7 form fixes, `"Default"` sentinel)<br>• Update `antigravity{AcpRunner,DelegateManager,Installer}.ts` + `claudeDelegateManager.ts` (`>=1.5.1` gate, `PATH`-first `agy` + fallback, `agy usage` reset JSON, `update_steps`, `/swarm` + subagent model/revival, steer order + 404 recovery, compaction-steer `#50129`) | • `pnpm check:packages && pnpm test:packages`<br>• `packages/effect-acp/acp-tck.test.ts` (`v1.35.0` schema + elicitation + exit/cancel race tests)<br>• Live `SSH_CONNECTION=1` E2E run against real `agy acp` (`>= 1.5.22`) and `claude` (`>= 2.1.326`) verifying mid-turn steer, `update_steps`, quota pre-check, and clean child tool teardown on `Stop` |
| **Wave T3-N2 — Last-Hop `/mcp/up` Loopback Gateway + Read-Only Local MCP Importer** *(Pairs with Agent Q Wave D3 & Pro Phase S5)* | • Add `/mcp/up/<serverId>` scoped bearer proxy + `Deferred` revocation to `packages/agent/src/mcp/sessionMcpHost.ts` (+ custom `clientId` PKCE `#46510`)<br>• Add `packages/agent/src/mcp/localMcpDiscovery.ts` (`${ENV_VAR}` allowlist, literal/`${VAR:-secret}` stripping)<br>• Wire `#authority` destination/header policy in `runtime/cloud/agent-proxy-policy.coax` | • `./vendor/coax/coax/bin/coax test` + `coax mutate` on `agent-proxy-policy.coax` → **`0` surviving mutants**<br>• Integration test proving delegated `agy` / `claude` child `process.env` and `argv` contain `0` upstream MCP OAuth tokens, revoked sessions drop `/mcp/up` in `< 10 ms`, and `${TOKEN:-sk-secret}` is scrubbed on import |
| **Wave T3-N3 — `[NBR]` Wire, Cold-Open, `CommandOutputHub`, Search Filter & `around` Gaps** *(Pairs with Pro Phase S8)* | • Split live stdout into ephemeral `CommandOutputStream` (`packages/agent/src/engine/`)<br>• Strip base64 tool images & preview-compact settled turn items (`apps/web/`, `packages/ui/`)<br>• Add `ShellChangeLog` `50`-aggregate cursor catch-up + subagent-churn filter<br>• Filter child subagents out of default `conversationSearch.ts`<br>• Add ordinal gap timeline slices + `evals/wire-bench/` `A/B/B/A` byte budget check | • `pnpm --dir apps/web verify` & `pnpm --dir apps/desktop test`<br>• `evals/wire-bench/` before/after receipt proving `>= 60%` cold-open byte reduction on a 100-turn tool-heavy session, `0` base64 image blobs in snapshot JSON, and live stdout streaming only while expanded |
| **Wave T3-N4 — Async Checkpoint Lane, Coordinated Rewind & `HandoffGit` Bundle** *(Pairs with Split Execution Waves S3–S5)* | • Add `#authority runtime/agent/checkpoint-policy.coax` (`cp_auth_can_restore`, shared-checkout & rollback preflight)<br>• Wire `gitCheckpointer.ts` onto post-turn effect lane + `Edit from here` retirement of post-`targetSeq` subagents, `Interaction`s, and `QSymbolicStateLedger` facts<br>• Register `protocols/proto/coder/workspace-handoff-v1.json` (`wire-check`) & implement bounded `HandoffPackage` git bundle (`tip` + staged index + untracked snapshot + `< 1 KiB` LFS guard) | • `coax mutate runtime/agent/checkpoint-policy.coax --changed origin/main` → **`0` surviving mutants** + `./vendor/coax/coax/web/tool.sh wire-check`<br>• Live E2E test: run multi-turn edit + subagent → `Edit from here` rewind → verify files restored, child subagent killed, and `QSymbolicStateLedger` rewound; plus live git-bundle handoff preserving staged + untracked files across two workspaces |
| **Wave T3-N5 — Pro `ixn_` / `depl_` Enrichments + Kernel Process Identity & Worktree Script Gate** *(Pairs with Pro Phases S2–S4 & Desktop Hardening)* | • Add `choiceDescriptions`, `requireReason`, `contextLinks`, unknown-`questionId` `#authority` refusal, and non-cancelling `withdraw` resume to `InteractionService` (`ixn_`)<br>• Add `concurrencyPoolKey` + `subjectKey` to `deployments` / `deploymentRuns`<br>• Add Mach `TASK_AUDIT_TOKEN` (macOS) & `(pid, starttime)`/`pidfd` (Linux) verification before process kill, `#authority` `(repoRoot, sha256(script))` worktree-script approval gate, and RAM/VRAM/disk backpressure + signal-only `startupPhase` | • `coax mutate` on touched `#authority` policies → **`0` surviving mutants**<br>• `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test`, `pnpm --dir apps/web verify`, and `apps/desktop/build.sh`<br>• Live packaged `/Applications/OpenAgents.app` verification (`Contents/Info.plist` checked) exercising unapproved worktree-script block, `Interaction` withdraw-and-resume, and clean sidecar termination |
