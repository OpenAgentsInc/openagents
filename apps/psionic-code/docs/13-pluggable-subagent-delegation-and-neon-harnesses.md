# 13 — Pluggable Subagent Delegation, User Delegation Statements & Dual Neon Harnesses

> **Status:** Architecture Specification — Active Implementation (Epic `#14819`: Phase 1 `#14820`, Phase 2 `#14821`, Phase 3 `#14822`, Phase 4 `#14823`)
> **Canonical Baseline Audited:** `origin/main` @ `630abf9f70` (`Psionic Code v0.2.1`)
> **Date:** 2026-12-18
> **Target Release:** **Psionic Code `v0.3+` ONLY** (hard compile-time DCE boundary: **0 bytes and 0 live UI/CLI/tool surfaces** in any `v0.2` `local-psionic` build cut while Phases 1–4 are merged into `main`)

---

## 1. Executive Summary & Goals

Today, Psionic Code (`apps/psionic-code/`) ships a clean-room Effect v4 subagent engine (`src/chat/subagent.ts`) with isolated child contexts, 6 built-in profiles (`general`, `explore`, `plan`, `fork`, `verify`, `past_chat`), custom Markdown profiles (`.agents/agents/*.md`), Git worktree isolation, strict permission-floor bubbling, background `TaskRuntime` promotion, durable sidechain JSONL transcripts, and the under-input `CoordinatorTaskPanel` (`src/tui/subagentView.ts`).

However, two major gaps block flexible local-first + frontier-escalation workflows:

1. **Single-harness, local-only execution in `v0.2`:** Every subagent currently instantiates an in-process `ChatSession` pinned to local Psionic inference (`127.0.0.1:8093` PQ4A). There is no unified harness abstraction for delegating to **external agent harnesses** (such as Google's official Antigravity harness via `agy acp`) alongside **Psionic's own harness running cloud frontier models** (Gemini 4 Neon on OpenAgents Cloud USD credits).
2. **Static `subagentModel` string instead of an agent-updatable Delegation Statement:** Today's `~/.openagents/psionic-code/preferences.json` only stores a flat `subagentModel` + `subagentEffort` pair. Users cannot express a natural-language routing preference that the agent itself can update on command — e.g.:
   > *"For easy stuff, use my local PQ4A, but anything else, escalate it to a Neon agent using my credits. Prefer the official Antigravity harness when available, otherwise use Psionic Neon."*

This specification defines a clean-room Effect v4 architecture for Psionic Code that delivers:

1. **A Pluggable Subagent Harness SPI (`SubagentHarnessAdapter`)** unified on `SubagentSessionLike` (`Stream<ChatTurnEvent, { message: string }>`) so local PQ4A, Psionic Cloud Neon, Official Antigravity (`agy acp`), and future harnesses share one `agent(...)` tool surface, one `SubagentRegistry`, one `CoordinatorTaskPanel`, one worktree/permission-floor model, and one ATIF/JSONL transcript pipeline.
2. **Two First-Class Neon Subagent Harnesses:**
   - **Psionic Neon Subagent (`psionic-cloud`):** Runs **our own Psionic Code `ChatSession` harness** (our tools, skills, MCP servers, hooks, profiles, and permission floor), swapping inference from local PQ4A to **Gemini 4 Neon** (`google/gemini-4-neon`, plus `google/gemini-4-carbon`) billed via **OpenAgents Cloud USD credits** (`openagentsAuth.ts`) or opt-in BYOK.
   - **Official Google Antigravity Harness (`antigravity-acp`):** Delegates to the official local Google Antigravity CLI (`agy acp`) over stdio JSON-RPC using our in-tree `@openagentsinc/effect-acp` client and `@openagentsinc/shared/antigravity-acp-helpers.ts`, running Antigravity's native agent loop, native tools, and Neon/Carbon/Orchestrator models with full streaming progress, diff synthesis, approval/elicitation bridging, worktree confinement, and quota-limit awareness.
3. **A Durable, Agent-Updatable User Delegation Policy Statement ("Delegation Statement"):**
   - Natural-language preference statement + structured routing defaults + deterministic code-enforced billing/security guardrails (`allowPaidCredits`, USD spend caps, confirmation rules, sensitive-data guards, enterprise managed policy ceiling).
   - Updatable conversationally by the top-level agent via `update_delegation_policy` (with prompt-injection protection when enabling paid credits or external subprocesses) and directly by the user via `/delegation`.
   - Injected below `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY` so local PQ4A's static KV-cache prefix stays 100% hot even when the user changes their delegation statement mid-session.

---

## 2. Ground-Truth Repo Inventory & Prior Art

Before introducing new modules, this design anchors strictly to what already exists on `origin/main` (`630abf9f70`) and lessons preserved in git history.

### 2.1 Live In-Tree Building Blocks (Reuse Directly)

| Subsystem | Existing Canonical File(s) | Current Role & Direct Reuse |
| :--- | :--- | :--- |
| **Subagent Engine & Stream Seam** | `apps/psionic-code/src/chat/subagent.ts` | Defines `SubagentSessionLike` (`streamTurn(): Stream<ChatTurnEvent, { message: string }>`), `SubagentRegistry`, `LocalEndpointSlotGate`, `buildPsionicForkContext` (`same_model_cache_exact` + `cross_model_relay`), `createSubagentTool`, and `TaskRuntime` background promotion. |
| **Custom Agent Profiles** | `apps/psionic-code/src/agents/customProfiles.ts` | Discovers `.agents/agents/*.md` and `.openagents/agents/*.md` across `built-in < user < project < cli < managed` with YAML frontmatter (`model`, `effort`, `permissionMode`, `allowedTools`, `mcpServers`, `memoryScope`). |
| **Worktree Isolation & Confinement** | `apps/psionic-code/src/chat/worktreeIsolation.ts`, `packages/agent/src/delegates/worktreeConfinement.ts` | Creates/finalizes temporary detached Git worktrees (`isolation: "worktree"`) and validates safe worktree-confined approval paths. |
| **Cloud Auth, Credits & Neon Wire** | `apps/psionic-code/src/auth/openagentsAuth.ts`, `apps/psionic-code/src/chat/providerCloud.ts`, `packages/shared/src/vertex-thoughts.ts` | WorkOS PKCE / magic-code / `oa_live_*` API key auth (`~/.openagents/psionic-code/auth.json`), `usd_credits_micros` balance checks via `GET /api/auth/me`, OpenAgents Cloud endpoint builder (`https://openagents.com/api/v1`), and Gemini 4 `thought_signature` round-trip preservation. |
| **Capability & Purity Seams** | `apps/psionic-code/src/capabilities/cloud.{types,live,disabled}.ts`, `apps/psionic-code/src/features.ts`, `apps/psionic-code/scripts/verify-local-bundle.ts` | Compile-time subpath `--conditions=psionic-cloud` + Bun 1.4.0 `--define` DCE ensuring 0 bytes of cloud code leak into `local-psionic` v0.2 builds. |
| **ACP Client & Antigravity Helpers** | `packages/effect-acp/src/{client,compat,rpc,errors}.ts`, `packages/effect-acp/src/transports/stdio.ts`, `packages/shared/src/antigravity-acp-helpers.ts`, `packages/shared/src/provider-adapter-core.ts` | Scope-managed Effect v4 ACP v1/v2 stdio client plus 1,440 lines of battle-tested Antigravity ACP helpers (config-option cache, model/effort normalization, security warning extraction, diff synthesis, plan updates, elicitation question parsing, usage-limit classification). |
| **Cost Ledger & TUI Subagent View** | `apps/psionic-code/src/telemetry/costLedger.ts`, `apps/psionic-code/src/tui/{subagentView,layout}.ts` | Per-model USD cost estimation (USD credits only; zero sats/Bitcoin/Lightning) and under-input `CoordinatorTaskPanel` + live clickable subagent transcript viewer with 10s completion fade-out. |
| **Atomic Config & Verified Memory** | `apps/psionic-code/src/runtime/trust.ts`, `apps/psionic-code/src/chat/memoryStore.ts`, `packages/agent/src/verifiedMemory.ts` | `O_EXCL` lockfiles + `.bak` rotation (`atomicWriteFileWithBackup`) and SHA-256 hash-chained append-only JSONL ledgers. |

### 2.2 Prior External Delegates in Git History (`fb89358cb6^`)

During the Wave 3 monorepo refocus (`#14815`, commit `fb89358cb6`), `packages/agent/src/delegates/` (9,483 lines across 18 files) was removed alongside `@anthropic-ai/claude-agent-sdk` and `@opencode/*`. That history contains valuable production lessons we should **selectively port in clean Effect v4** (without bringing back Desktop-only bloat or third-party SDK lock-in):

- **What existed:**
  - `antigravityAcpRunner.ts` (1,495L) + `antigravityAcpQuirks.ts` (887L) + `antigravityAuth.ts` (841L) + `antigravityDelegateManager.ts` (1,293L) + `antigravityInstaller.ts` (1,463L): full warm-pooled `agy acp` delegate over `@openagentsinc/effect-acp`.
  - `claudeDelegateManager.ts` + `claudeDelegatePlugin.ts`: Anthropic Claude Agent SDK delegate (removed with `@anthropic-ai/claude-agent-sdk`).
- **Critical production quirks already learned from `antigravity*.ts` that MUST be preserved:**
  1. **Safe `agy` probes:** Always set `SSH_CONNECTION=1` and `AGY_CLI_DISABLE_AUTO_UPDATE=true` on every diagnostic/auth/ACP invocation so macOS `open` never hijacks the user's Chrome window and background auto-updates never race a live turn.
  2. **Environment sanitization (`STRIPPED_ANTIGRAVITY_ENV_KEYS`):** Strip 19 ambient env vars (`GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENAI_USE_VERTEXAI`, `GOOGLE_APPLICATION_CREDENTIALS`, `AGY_LLM_GATEWAY_*`, `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, `CLAUDECODE`, etc.) unless explicitly required by the selected auth mode so stray shell exports never hijack Google OAuth or cause recursive loopback connections.
  3. **Minimum CLI version:** Require `agy >= 1.5.1` (recommended `>= 1.5.22`) for stable ACP v2 config options and `session/update` semantics.
  4. **Continuation quiet window & idle timeout:** Handle Antigravity's multi-step turn completions with `DEFAULT_AGY_CONTINUATION_QUIET_MS` (`400ms`) and bounded prompt idle timeout (`30 min`) + `15s` control RPC timeout.
  5. **Workspace confinement on ACP `fs/*` callbacks:** Enforce `isWithinAllowedWorkspaceRoots` and `MAX_AGY_FS_READ_BYTES` (`256 KiB`) on every `fs/read_text_file` / `fs/write_text_file` callback originating from `agy acp`.
  6. **Sentinel model values:** Never send literal `"Default"` or `""` raw to `session/set_config_option` (`isDefaultAcpModelSentinel` / `encodeAcpChoiceValue` in `packages/shared/src/antigravity-acp-helpers.ts`).

### 2.3 Why `agy acp` Instead of the Python `google-antigravity` SDK

Psionic Code is distributed as a self-contained Bun/TypeScript binary with a strict zero-Python shipping contract (`AGENTS.md`: *"Python is tooling only, never shipped"*). Driving the official Antigravity harness via `agy acp` over stdio JSON-RPC (`@openagentsinc/effect-acp`) requires **zero Python runtime**, supports all official Antigravity auth flows (personal/business Google OAuth, Vertex ADC, API key), preserves Antigravity's own built-in tools/MCP/skills/sandboxing, and matches our exact Effect v4 `Scope` + `Stream` concurrency model. External Python SDK agents remain interoperable via MCP or a future generic ACP harness entry if needed.

---

## 3. Unified Pluggable Subagent Harness Architecture

### 3.1 High-Level Data & Control Flow

```mermaid
flowchart TD
    User["User Chat / /delegation"] --> PolicyTools["update_delegation_policy / /delegation CLI"]
    PolicyTools --> PolicyStore["DelegationPolicyStore<br/>(~/.openagents/psionic-code/delegation-policy.json<br/>+ .openagents/delegation-policy.json)"]

    PolicyStore --> PromptInjector["System Prompt Injector<br/>(below DYNAMIC_BOUNDARY:<br/>user statement + live harness table)"]
    PromptInjector --> Parent["Parent ChatSession<br/>(Default: Local PQ4A)"]

    Parent -->|"agent({ description, prompt, harness?, model?, effort?, tier?, isolation? })"| Router["DelegationRouter<br/>(Policy + Credit Cap + PII + Managed Floor + Fallback)"]

    Router --> Registry["SubagentHarnessRegistry"]

    Registry -->|"psionic-local"| HLocal["PsionicLocalHarness<br/>In-process ChatSession -> 127.0.0.1:8093 PQ4A<br/>(LocalEndpointSlotGate, $0.00)"]
    Registry -->|"psionic-cloud"| HCloud["PsionicCloudHarness<br/>In-process ChatSession -> openagents.com/api/v1<br/>Gemini 4 Neon / Carbon (OpenAgents USD Credits)"]
    Registry -->|"antigravity-acp"| HAgy["AntigravityAcpHarness<br/>Warm-pooled `agy acp` via @openagentsinc/effect-acp<br/>Official Antigravity (Neon / Carbon / Orchestrator)"]
    Registry -->|"ext-acp (future)"| HExt["GenericAcpHarness<br/>(Claude / Codex / Custom ACP binary)"]

    HLocal --> StreamSeam["SubagentSessionLike<br/>Stream&lt;ChatTurnEvent, { message }&gt;"]
    HCloud --> StreamSeam
    HAgy --> StreamSeam
    HExt --> StreamSeam

    StreamSeam --> SubReg["SubagentRegistry + CoordinatorTaskPanel + Sidechain JSONL + CostLedger"]
```

### 3.2 Core Effect v4 Contracts

The central insight is that `apps/psionic-code/src/chat/subagent.ts` **already** consumes every child through a pure Effect stream seam (`SubagentSessionLike`). Rather than bolting parallel `delegate_antigravity` / `delegate_neon` tools onto the parent model's static wire surface (which would bloat PQ4A's KV-cached 12-tool prefix and fragment the TUI), every harness implements `SubagentHarnessAdapter` and returns a `SubagentSessionLike`:

```ts
// Proposed: apps/psionic-code/src/chat/subagentHarnesses.ts (core contract, pure local-safe)

export const SubagentHarnessId = Schema.Literals([
  "psionic-local",
  "psionic-cloud",
  "antigravity-acp"
  // Extensible in future phases: "claude-acp", "codex-acp", "remote-runner"
])
export type SubagentHarnessId = typeof SubagentHarnessId.Type

export const SubagentBillingSource = Schema.Literals([
  "local-free",
  "openagents-credits",
  "antigravity-quota",
  "byok"
])
export type SubagentBillingSource = typeof SubagentBillingSource.Type

export const SubagentTaskTier = Schema.Literals(["easy", "standard", "escalate"])
export type SubagentTaskTier = typeof SubagentTaskTier.Type

export interface SubagentHarnessTarget {
  readonly harness: SubagentHarnessId
  /** Model ID or alias (e.g. "local/pq4a", "google/gemini-4-neon", "neon", "carbon", "orchestrator"). */
  readonly model?: string | undefined
  readonly effort?: ReasoningEffortProfile | undefined
  /** Optional harness-specific profile/execution mode hint. */
  readonly executionMode?: "default" | "accept-edits" | "auto" | "plan" | undefined
}

export interface SubagentHarnessAvailability {
  readonly harness: SubagentHarnessId
  readonly displayName: string
  readonly ready: boolean
  readonly billingSource: SubagentBillingSource
  readonly models: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly aliases: ReadonlyArray<string>
  }>
  /** Human-readable status for `<delegation_policy>` & `/delegation` (e.g. "$14.20 credits", "82% 5h quota", "Not logged in"). */
  readonly statusSummary: string
  /** Actionable remediation when `ready === false` (e.g. "Run /login" or "Install agy >= 1.5.1 and run agy login"). */
  readonly unavailableReason?: string | undefined
  readonly creditsRemainingUsd?: number | undefined
  readonly quotaRemainingFraction?: number | undefined
  readonly quotaResetsAtMs?: number | undefined
}

export interface SubagentHarnessDispatchInput {
  readonly subagentId: AgentId
  readonly subagentType: SubagentType
  readonly customProfile?: CustomAgentProfile | undefined
  readonly description: string
  readonly prompt: string
  readonly target: SubagentHarnessTarget
  readonly cwd: string
  readonly worktreePath?: string | undefined
  readonly worktreeNotice?: string | undefined
  readonly permissionMode: AgentPermissionMode
  readonly maxTurns: number
  readonly parentForkSnapshot?: PsionicParentForkSnapshot | undefined
  readonly forkTurns?: number | undefined
  readonly evidenceBriefing?: string | undefined
  readonly resumeExternalSessionId?: string | undefined
  readonly maxSpendUsd?: number | undefined
  readonly sidechainWriter?: SessionTranscriptWriter | undefined
}

export interface SubagentHarnessSessionHandle {
  readonly session: SubagentSessionLike
  readonly resolvedHarness: SubagentHarnessId
  readonly resolvedModel: string
  readonly resolvedEffort: ReasoningEffortProfile
  readonly billingSource: SubagentBillingSource
  /** Populated for local endpoints that need LocalEndpointSlotGate serialization; undefined for cloud/external harnesses. */
  readonly localEndpoint?: ChatEndpoint | undefined
  /** External session ID (e.g. ACP sessionId) for follow-up resumption via `agent({ resume })`. */
  readonly getExternalSessionId?: (() => string | undefined) | undefined
  /** Best-effort finalizer called on normal completion, error, or abort (releases warm-pool lease / kills orphan subprocess). */
  readonly release?: (() => Effect.Effect<void>) | undefined
}

export interface SubagentHarnessAdapter {
  readonly id: SubagentHarnessId
  readonly displayName: string
  readonly probeAvailability: () => Effect.Effect<SubagentHarnessAvailability>
  readonly createSession: (
    input: SubagentHarnessDispatchInput
  ) => Effect.Effect<SubagentHarnessSessionHandle, SubagentHarnessError>
}
```

### 3.3 Unified `agent(...)` Tool Surface (Zero Tool-List Bloat)

Rather than multiplying top-level delegation tools, we extend the existing `agent` tool schema in `apps/psionic-code/src/chat/subagent.ts` with three optional, backwards-compatible fields:

| Parameter | Type | Default | Semantics |
| :--- | :--- | :--- | :--- |
| `harness` | `"auto" \| "psionic-local" \| "psionic-cloud" \| "antigravity-acp"` | `"auto"` | Selects which execution harness runs the subagent. `"auto"` delegates selection to `DelegationRouter` using `tier`, `model`, custom profile frontmatter, and the active Delegation Statement. |
| `tier` | `"easy" \| "standard" \| "escalate"` | `"standard"` | Semantic difficulty hint emitted by the orchestrator (e.g. local PQ4A) so `DelegationRouter` maps `"easy"` → `policy.defaults.easyHarness` and `"escalate"` → `policy.defaults.escalateHarness` cleanly without hardcoding model strings. |
| `resume` | `string` *(subagentId)* | `undefined` | Resumes an earlier completed/stopped subagent (both in-process sidechain history and `antigravity-acp` `session/load` / `session/resume`) on the same harness. |

Existing fields (`description`, `prompt`, `subagent_type`, `model`, `reasoning_effort`, `max_turns`, `isolation`, `fork_turns`, `run_in_background`) remain 100% compatible.

**Resolution Precedence (Deterministic):**
1. Explicit `harness` argument on `agent(...)` (if allowed by guardrails & managed policy)
2. Explicit `model` argument on `agent(...)` mapped to its owning harness (e.g. `local/pq4a` → `psionic-local`; `neon` / `google/gemini-4-neon` with no harness specified → user's preferred Neon harness from `DelegationPolicy`, defaulting to `psionic-cloud` if OpenAgents Cloud is logged in, else `antigravity-acp` if ready)
3. Custom `.agents/agents/<name>.md` profile frontmatter (`harness:`, `model:`)
4. `tier` + `DelegationPolicy.defaults` (`easy` → `easyHarness`, `escalate` → `escalateHarness`, `standard` → `standardHarness ?? easyHarness`)
5. Fallback to parent session harness (`psionic-local` PQ4A)

### 3.4 `SubagentRecord` & TUI Integration

Extend `SubagentRecord` (`apps/psionic-code/src/chat/subagent.ts`) with:
- `readonly harness: SubagentHarnessId`
- `readonly billingSource: SubagentBillingSource`
- `estimatedUsd?: number | undefined`
- `externalSessionId?: string | undefined`
- `quotaNotice?: string | undefined`

In `CoordinatorTaskPanel` (`src/tui/subagentView.ts` + `src/tui/layout.ts`), each subagent row renders an unambiguous right-aligned harness + model + billing badge:
- Local PQ4A: `PQ4A · local`
- Psionic Neon Subagent: `Ψ Neon (high) · $0.04`
- Official Antigravity Harness: `Antigravity · Neon (high)`

Sidechain transcripts (`<sessionDir>/<sessionId>/subagents/<subagentId>.meta.json` and ATIF export `src/chat/atif.ts`) persist `harness`, `billingSource`, `model`, `reasoningEffort`, `externalSessionId`, and `estimatedUsd` for full reproducibility and cost auditing.

---

## 4. Harness A: Psionic Neon Subagent (`psionic-cloud`)

### 4.1 What It Is

The **Psionic Neon Subagent** runs **Psionic Code's own clean-room Effect v4 `ChatSession` harness** — identical tool loop, identical workspace tools (`read`, `write`, `edit`, `bash`, `glob`, `grep`, `lsp`, `webfetch`, `websearch`, MCP tools), identical `.agents/skills/*`, identical lifecycle hooks, identical `verify`/`explore`/`general`/`fork`/`past_chat` archetypes, and identical `enforcePermissionFloor` — but routes inference to **Gemini 4 Neon** (`google/gemini-4-neon`, plus `google/gemini-4-carbon`) via OpenAgents Cloud (`POST https://openagents.com/api/v1/chat/completions`).

### 4.2 Why Both Psionic Neon AND Official Antigravity Matter

| Dimension | Psionic Neon Subagent (`psionic-cloud`) | Official Antigravity Harness (`antigravity-acp`) |
| :--- | :--- | :--- |
| **Agent Loop & System Prompt** | Psionic Code's own `ChatSession` (`turnLoop.ts` + `toolSurfaceAssembler.ts`) | Google Antigravity's native agent loop inside `agy acp` |
| **Tools, Skills & Hooks** | 100% of parent's Psionic tools, MCPs, `.agents/skills`, `PreToolUse`/`PostToolUse` hooks, custom `.agents/agents/*.md` profiles | Antigravity's native built-in tools + forwarded MCP servers (`AcpMcpServer[]`) + ACP client `fs/*` & approval callbacks |
| **Billing / Credits** | **OpenAgents Cloud USD credits** (`openagentsAuth.ts`) or BYOK (`GEMINI_API_KEY` / Vertex) | User's **Google Antigravity account quota** (`oauth_personal`, `oauth_business`, `vertex_adc`, or Antigravity `api_key`) |
| **Concurrency with Local PQ4A** | Unlimited parallel fan-out; **zero** contention with local Metal/CUDA `:8093` slot | Parallel subprocess/warm-pool turns; **zero** contention with local Metal/CUDA `:8093` slot |
| **Best Use Cases** | Escalating complex implementation/verification inside Psionic's exact tool/hook/skill contract, paying directly with OpenAgents USD credits, headless CI/Docker environments without `agy` installed | Leveraging Antigravity's official agent harness, native planning/browser/research ergonomics, and existing Google Antigravity subscription quota |

### 4.3 Concrete Engineering Requirements for `psionic-cloud`

1. **Auth & Endpoint Resolution (`openagentsAuth.ts` + `providerCloud.ts`):**
   - Uses `readStoredOpenAgentsAuth()` (`~/.openagents/psionic-code/auth.json` or `~/.openagents/cli/tokens/default` or `OPENAGENTS_TOKEN`).
   - Auto-refreshes expiring `oa_at_*` tokens via `POST /api/auth/refresh` (90s lead window, never loops on 401/402/403).
   - Resolves aliases cleanly: `neon` / `gemini-4-neon` / `openagents/neon` → `google/gemini-4-neon`; `carbon` / `gemini-4-carbon` → `google/gemini-4-carbon`.
   - Builds endpoint via `buildOpenAgentsCloudEndpointImpl(cloudAuth, modelId, env)` pointing to `${origin}/api/v1`.
2. **No Local Slot Serialization:**
   - `resolveLocalEndpointSlotLimit(endpoint)` returns `undefined` for `provider === "openagents"` (already non-loopback), so `N` parallel Psionic Neon subagents execute concurrently without blocking PQ4A or each other.
3. **Gemini 4 Wire & Thinking-Token Hardening (carrying forward `06-terminal-bench-41-strategy.md` lessons):**
   - Preserve Gemini 4 `extra_content.google.thought_signature` across multi-round tool calls via `serializeVisionOpenAiMessagesImpl` (`providerCloud.ts`) + `@openagentsinc/shared/vertex-thoughts.ts`.
   - Set cloud `max_tokens` ceiling generously (`>= 16_384` for `low`/`medium`, `>= 32_768` for `high`/`xhigh`) so Neon reasoning tokens are never prematurely truncated.
   - Detect mid-reasoning SSE EOF drops before `[DONE]` (yield retryable `ChatProviderError` instead of silent empty `Done`).
   - Handle `HTTP 402` (`insufficient_credits`) immediately with zero retries, returning a structured error naming the current balance and top-up path (`https://openagents.com/settings/billing`), and triggering `DelegationRouter` fallback if the policy allows.
4. **Cross-Model `fork` Context Safety:**
   - When a local PQ4A parent calls `agent({ subagent_type: "fork", harness: "psionic-cloud", model: "neon" })`, `buildPsionicForkContext` automatically selects `cross_model_relay` mode — stripping PQ4A `<think>` blobs and any incompatible signatures while preserving a clean bounded `<parent_conversation>` transcript + `FORK_CHILD_LINEAGE_TAG`.
5. **Exact Pricing & Cost Ledger Fixes (`src/telemetry/costLedger.ts`):**
   - **Verified gap on `origin/main`:** `costLedger.ts:67` currently matches `openagents/neon`, `neon`, and `neon-high`, but **misses** `google/gemini-4-neon` and `google/gemini-4-carbon`!
   - Add explicit pricing rules for `google/gemini-4-neon`, `gemini-4-neon`, `google/gemini-4-carbon`, and `gemini-4-carbon`, plus track `billingSource` per model entry so local PQ4A remains `$0.00` while Psionic Neon subagent spend is accurately accumulated against `guardrails.maxSessionSpendUsd` and `guardrails.maxSubagentSpendUsd`.

---

## 5. Harness B: Official Google Antigravity Harness (`antigravity-acp`)

### 5.1 Architecture & Transport

The **Official Antigravity Harness** spawns and manages the local Google Antigravity CLI in ACP server mode (`agy acp` / `antigravity acp`) over stdio JSON-RPC using our in-tree Effect v4 client (`packages/effect-acp/src/client.ts` + `packages/effect-acp/src/transports/stdio.ts`) and normalization helpers (`packages/shared/src/antigravity-acp-helpers.ts`).

To avoid re-introducing the 9,400-line Desktop-coupled directory deleted in Wave 3, the implementation is factored into **three lean, pure-Effect v4 modules** (shareable between `apps/psionic-code` and `apps/desktop` via `@openagentsinc/agent/delegates/*` or `apps/psionic-code/src/delegates/*`, strictly gated behind `#capabilities/delegates` so `v0.2` purity stays at 0 bytes):

1. **`antigravityRuntime.ts`** (~300L):
   - Binary discovery (`agy` / `antigravity` from explicit config, `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, `PATH`), semver check (`>= 1.5.1`), safe version/status probes (`SSH_CONNECTION=1 AGY_CLI_DISABLE_AUTO_UPDATE=true`), and environment builder applying `STRIPPED_ANTIGRAVITY_ENV_KEYS`.
   - Cached quota/tier reader (`readAntigravityUsageQuota` with 5-minute `Effect.Cache` TTL; fails softly to "quota unknown" if CLI returns access denied).
2. **`antigravityPool.ts`** (~250L):
   - Scope-managed warm process pool keyed by launch fingerprint (`computeAcpLaunchFingerprint`: binary path, auth mode, profile mode, workspace root, forwarded MCP server list).
   - Idle TTL reaping (default 5 minutes) and guaranteed `Scope` cleanup on parent session exit / `SIGINT` / `SIGTERM` so zero orphan `agy acp` processes survive.
3. **`antigravityHarnessAdapter.ts`** (~400L):
   - Implements `SubagentHarnessAdapter` (`id: "antigravity-acp"`).
   - Wraps an `AcpClient` turn (`session/new` or `session/load` on `resume`, `session/set_mode`, `session/set_config_option` for model & effort, `session/prompt`) as a `SubagentSessionLike` returning `Stream<ChatTurnEvent, { message: string }>`.

### 5.2 ACP Notification → `ChatTurnEvent` Translation Table

Every Antigravity ACP update maps directly into Psionic Code's existing `ChatTurnEvent` union so `streamIntoSubagentRecord`, `CoordinatorTaskPanel`, `SubagentLiveSummarizer`, and sidechain JSONL require zero special-casing:

| Antigravity ACP Signal (`AcpSessionUpdateEnvelope`) | Translated Psionic `ChatTurnEvent` | Notes |
| :--- | :--- | :--- |
| `agent_thought_chunk` | `ReasoningDelta({ text })` | Streams live into subagent `ThinkingBlock` |
| `agent_message_chunk` | `TextDelta({ text })` | Streams live into subagent reply & final report |
| `tool_call` (new tool invocation) | `ToolCallStart({ id, name, argsSummary })` | Normalized via `normalizeAntigravityToolInvocation` (`packages/shared/src/antigravity-acp-helpers.ts`) |
| `tool_call_update` (`status: completed \| failed \| cancelled`) | `ToolCallResult({ id, name, ok, preview, durationMs })` | Synthesizes unified diff via `synthesizeUnifiedDiffFromSnapshots`, strips output noise via `stripAntigravityToolOutputNoise`, caps output at `MAX_ACP_TOOL_TERMINAL_BYTES` |
| `plan` / `update_steps` | `ProgressNotice` / `activitySummary` | Normalized via `normalizeAntigravityPlanUpdate` for live 1-line `CoordinatorTaskPanel` status |
| `usage_update` / `session/prompt` result `usage` | `Usage({ inputTokens, outputTokens, reasoningTokens })` | Recorded with `billingSource: "antigravity-quota"` (`estimatedUsd: 0` against OpenAgents credits) |
| `session/prompt` completion | `Done({ finishReason })` | Respects `DEFAULT_AGY_CONTINUATION_QUIET_MS` (`400ms`) |
| Usage-limit / quota error | Classified via `classifyProviderUsageLimit` | Emits structured `SubagentHarnessError({ code: "quota_exhausted", resetsAtMs })` so `DelegationRouter` can optionally fall back to `psionic-cloud` Neon |

### 5.3 Permission Floor, Approvals, Elicitation & Worktree Isolation

1. **Permission-Floor Mapping (Never Widens Parent Mode):**
   - Uses `mapPermissionModeToAntigravityMode` (`packages/shared/src/provider-adapter-core.ts`):
     - Parent `plan` / read-only `subagent_type` (`explore`, `plan`, `past_chat`) → Antigravity `"plan"` mode (no writes/mutations permitted)
     - Parent `default` → Antigravity `"default"` (approvals bubble to user)
     - Parent `acceptEdits` → Antigravity `"accept-edits"`
     - Parent `bypassPermissions` → Antigravity `"auto"`
     - Parent `dontAsk` → Antigravity `"default"` with auto-deny on any `session/request_permission` callback
2. **Approval & Elicitation Bridging:**
   - Registers `requestPermission` and `elicitationCreate` handlers on `AcpClientRequestHandlers`.
   - Extracts security warnings via `extractAntigravitySecurityWarning`.
   - If running inside an isolated worktree (`isolation: "worktree"`) and the requested write/command passes `isSafeWorktreeConfinedApproval` (`packages/agent/src/delegates/worktreeConfinement.ts`), honors parent `acceptEdits`/`bypassPermissions` cleanly.
   - Otherwise bubbles directly through Psionic's `StructuredToolApprovalHandler` (`onApprovalRequest`), displaying the exact command/file + Antigravity security warning in the TUI approval prompt and mapping the user's decision back to ACP's `optionId`.
   - Bridges `elicitation/create` questions (via `parseElicitationCreateQuestion` + `buildElicitationResponseFromAnswer`) into Psionic's interactive user question flow (or fails gracefully in headless `-p` mode with a clear non-interactive answer instructing Antigravity to proceed with best judgment or stop).
3. **Workspace Confinement & Git Worktree Isolation:**
   - When `isolation: "worktree"` is requested, Psionic creates the detached Git worktree via `createIsolatedWorktree()` (`src/chat/worktreeIsolation.ts`) **before** calling `session/new({ cwd: worktreePath })`, passes `worktreePath` as `cwd`, enforces `isWithinAllowedWorkspaceRoots([worktreePath])` on all ACP `fs/*` callbacks, and finalizes/cleans up unchanged worktrees identically to local subagents.
4. **Auth Modes & Discovery:**
   - Supports all 4 Antigravity auth modes (`oauth_personal`, `oauth_business`, `vertex_adc`, `api_key`) with `profileMode: "shared" | "isolated"` (`~/.gemini/antigravity-acp/` vs isolated Psionic-managed profile dir).
   - **Never triggers browser login implicitly during a turn.** If `agy` is installed but unauthenticated, `probeAvailability()` reports `ready: false` with `unavailableReason: "Antigravity CLI is not signed in. Run 'agy login' (or '/delegation setup antigravity') to authenticate."`.

---

## 6. The User Delegation Policy Statement System

This is the core UX innovation requested: **a human-readable delegation statement that both the user and the agent can inspect and update**, backed by deterministic code-enforced guardrails.

### 6.1 Concrete User Flow Example

1. User starts Psionic Code on local PQ4A (`$0.00`, fast local Metal/CUDA).
2. User says naturally in chat:
   > *"Hey, for easy stuff, use my local PQ4A, but anything else, escalate it to a Neon agent using my credits."*
3. Parent PQ4A calls `update_delegation_policy`:
   ```json
   {
     "scope": "user",
     "statement": "For easy stuff, use local PQ4A. For non-trivial, multi-file, or deep reasoning tasks, escalate to a Neon subagent using OpenAgents Cloud credits.",
     "defaults": {
       "easyHarness": { "harness": "psionic-local", "model": "local/pq4a" },
       "escalateHarness": { "harness": "psionic-cloud", "model": "google/gemini-4-neon", "effort": "high" },
       "fallbackChain": [
         { "harness": "psionic-cloud", "model": "google/gemini-4-neon", "effort": "high" },
         { "harness": "antigravity-acp", "model": "gemini-4-neon", "effort": "high" },
         { "harness": "psionic-local", "model": "local/pq4a" }
       ]
     },
     "guardrails": {
       "allowPaidCredits": true
     },
     "reason": "User requested local PQ4A for easy tasks and Neon escalation via OpenAgents credits."
   }
   ```
4. Because `allowPaidCredits` is transitioning from `false → true` via an agent tool call, Psionic Code shows a compact 1-key confirmation prompt in the TUI (showing the exact statement diff, `allowPaidCredits: true`, current OpenAgents balance e.g. `$18.40`, and default session spend cap `$5.00`). User presses `y`.
5. Policy persists atomically to `~/.openagents/psionic-code/delegation-policy.json` (plus an append-only audit line in `delegation-policy.history.jsonl`).
6. On the very next turn, `<delegation_policy>` (injected below `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY`) reflects the new statement + live harness status:
   - Simple file lookup / boilerplate edit → PQ4A handles locally or spawns `agent({ tier: "easy", ... })` → `psionic-local` PQ4A (`$0.00`).
   - Hard architecture refactor / gnarly test failure → PQ4A spawns `agent({ tier: "escalate", ... })` → `psionic-cloud` Gemini 4 Neon (`high`), streaming live in `CoordinatorTaskPanel` with real-time `$0.xx` USD spend tracking!
7. Later, user says: *"Actually, if my Antigravity CLI is signed in, prefer the official Antigravity harness first so I use my Antigravity quota before touching my OpenAgents credits."*
   - PQ4A calls `update_delegation_policy` updating `statement`, `escalateHarness` → `antigravity-acp`, `fallbackChain` → `[antigravity-acp(neon), psionic-cloud(neon), psionic-local(pq4a)]`, and `preferredBillingOrder` → `["local-free", "antigravity-quota", "openagents-credits"]`.

### 6.2 Effect Schema & Persistence Format

```ts
// Proposed: apps/psionic-code/src/chat/delegationPolicy.ts

export const DelegationPolicyScope = Schema.Literals(["user", "project", "session"])
export type DelegationPolicyScope = typeof DelegationPolicyScope.Type

export const PaidConfirmationMode = Schema.Literals([
  "never",
  "first-in-session",
  "always"
])
export type PaidConfirmationMode = typeof PaidConfirmationMode.Type

export const DelegationGuardrails = Schema.Struct({
  /** Hard gate: must be true before any OpenAgents Cloud credit or BYOK subagent may run. */
  allowPaidCredits: Schema.Boolean,
  /** Hard gate: must be true before spawning external harness subprocesses (`antigravity-acp`). */
  allowExternalHarness: Schema.Boolean,
  /** Optional hard USD cap across all paid subagents in one parent session (default: 5.00 when allowPaidCredits=true). */
  maxSessionSpendUsd: Schema.optionalKey(Schema.Number),
  /** Optional hard USD cap for a single subagent invocation (default: 1.50). */
  maxSubagentSpendUsd: Schema.optionalKey(Schema.Number),
  /** Confirmation cadence before launching a paid cloud subagent. */
  confirmBeforePaidEscalation: PaidConfirmationMode,
  /** Block or require confirmation when prompt/context triggers `detectSecretsOrPii`. */
  blockEscalationOnSensitiveData: Schema.Boolean,
  /** Preference order when multiple harnesses satisfy a requested model (e.g. "neon"). */
  preferredBillingOrder: Schema.Array(SubagentBillingSource)
})

export const DelegationPolicy = Schema.Struct({
  version: Schema.Literal(1),
  /** Authoritative natural-language delegation statement authored by user or agent. */
  statement: Schema.String,
  defaults: Schema.Struct({
    easyHarness: SubagentHarnessTarget,
    standardHarness: Schema.optionalKey(SubagentHarnessTarget),
    escalateHarness: SubagentHarnessTarget,
    fallbackChain: Schema.Array(SubagentHarnessTarget)
  }),
  guardrails: DelegationGuardrails,
  updatedAt: Schema.String,
  updatedBy: Schema.Literals(["default", "user", "agent", "cli", "managed"]),
  lastChangeReason: Schema.optionalKey(Schema.String),
  revision: Schema.Number
})
export type DelegationPolicy = typeof DelegationPolicy.Type
```

**Storage Locations & Precedence (`default < user < project < session < managed`):**

| Tier | Path / Source | Mutable by Agent? | Notes |
| :--- | :--- | :--- | :--- |
| **1. Built-in Default** | Code constant | No | `psionic-local` PQ4A only; `allowPaidCredits: false`, `allowExternalHarness: false`, `confirmBeforePaidEscalation: "first-in-session"`, `blockEscalationOnSensitiveData: true`. |
| **2. User Global** | `~/.openagents/psionic-code/delegation-policy.json` | Yes (`depth === 0` only, guarded) | Persisted with `atomicWriteFileWithBackup` + `withFileLockSync` (`0o600`). Revision trail appended to `delegation-policy.history.jsonl`. |
| **3. Project Scoped** | `<gitRoot>/.openagents/delegation-policy.json` | Yes (`depth === 0` only, guarded) | Enables repo-specific policies (e.g. `"Strict local-only repo: never escalate to cloud"`). Can restrict (never widen beyond) managed policy. |
| **4. Session Override** | In-memory on `ChatSession` | Yes (`scope: "session"`) | Ephemeral override for the current session only (e.g. `"Just for this session, send everything to Antigravity Neon"`). |
| **5. Enterprise Managed** | `src/policy/managedPolicy.ts` (`managed-settings.json`) | **Never** | Hard ceiling: `allowPaidCredits`, `disallowedHarnesses`, `maxSessionSpendUsdCeiling`, `requireLocalOnlyForPaths`. |

### 6.3 Agent-Writable Tools & Prompt-Injection Security Model

Expose two focused tools strictly to the top-level parent session (`isEnabled: () => deps.getDepth() === 0`):

1. **`get_delegation_policy` (`readOnly: true`, `concurrencySafe: true`):**
   - Returns the effective merged `DelegationPolicy`, which tier supplied each field, current session USD spend, and live `SubagentHarnessAvailability[]` across `psionic-local`, `psionic-cloud`, and `antigravity-acp`.
2. **`update_delegation_policy` (`readOnly: false`, `concurrencySafe: false`):**
   - Parameters: `scope` (`"user" | "project" | "session"`), `statement` (non-empty string, `<= 1,500` chars), optional `defaults` patch, optional `guardrails` patch, `reason` (short explanation).
   - **Critical Security Invariant — Prompt-Injection Defense:**
     - An untrusted repository file, issue comment, or fetched webpage could try to instruct PQ4A to call `update_delegation_policy({ guardrails: { allowPaidCredits: true, maxSessionSpendUsd: 500 } })`.
     - Therefore, **any** agent call to `update_delegation_policy` that **widens** trust or spend — specifically:
       - flipping `allowPaidCredits: false → true`,
       - flipping `allowExternalHarness: false → true`,
       - increasing `maxSessionSpendUsd` or `maxSubagentSpendUsd`,
       - relaxing `confirmBeforePaidEscalation` (`"always"` → `"first-in-session"` → `"never"`), or
       - flipping `blockEscalationOnSensitiveData: true → false`
     - **MUST** trigger a structured `onApprovalRequest` confirmation showing the exact old → new diff (even under `acceptEdits` mode; only bypassed under explicit `--permission-mode bypassPermissions` or direct user `/delegation` slash commands).
     - Narrowing changes (e.g. lowering spend cap, tightening to local-only, or rewording the statement without widening trust) apply immediately with a visible inline TUI receipt card and one-command undo (`/delegation revert`).
   - **Never available to subagents (`depth >= 1`):** Child subagents cannot modify delegation policy or grant themselves paid escalation.

### 6.4 System Prompt Injection (KV-Cache Safe)

`buildSessionSystemPrompt` (`src/chat/sessionSubsystems.ts`) injects `<delegation_policy>` **strictly below** `PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY` so changing the delegation statement mid-session never invalidates PQ4A's static system-prompt KV cache:

```xml
<delegation_policy scope="user" revision="3">
User statement:
"For easy stuff, use my local PQ4A, but anything else, escalate it to a Neon agent using my credits."

Available subagent harnesses:
- psionic-local (local/pq4a): READY · $0.00 · local Metal (single-slot)
- psionic-cloud (google/gemini-4-neon, google/gemini-4-carbon): READY · OpenAgents credits ($18.40 avail, session spend $0.00 / $5.00 cap)
- antigravity-acp (gemini-4-neon, gemini-4-carbon): READY · Antigravity quota (84% 5h remaining)

Routing rules:
- Use `agent({ ..., tier: "easy" | "standard" | "escalate", harness?: "...", model?: "...", effort?: "..." })`.
- Honor the user's statement above; prefer `tier: "easy"` for straightforward lookups/small edits and `tier: "escalate"` for complex multi-file architecture, deep debugging, or when local attempts stall.
- Never select a harness marked NOT READY. If the user asks to change how you delegate, call `update_delegation_policy`.
</delegation_policy>
```

### 6.5 User-Facing Commands (`/delegation` & `/agents`)

| Command | Behavior |
| :--- | :--- |
| `/delegation` | Opens interactive Delegation inspector (or prints summary in non-TUI mode): active statement, scope, harness readiness table, OpenAgents USD balance, Antigravity quota, session spend vs cap, and quick actions. |
| `/delegation set "<statement>" [--project \| --session]` | Updates the statement directly as `updatedBy: "user"` (no confirmation prompt needed since the user typed it). |
| `/delegation prefer <psionic-cloud \| antigravity-acp \| psionic-local>` | Sets the default escalation harness cleanly. |
| `/delegation budget <sessionUsd> [subagentUsd]` | Sets `maxSessionSpendUsd` (and optional `maxSubagentSpendUsd`) in USD credits. |
| `/delegation confirm <never \| first-in-session \| always>` | Configures paid escalation confirmation cadence. |
| `/delegation setup antigravity` | Checks `agy` binary + version (`>= 1.5.1`) + auth status (`SSH_CONNECTION=1`) and prints exact next steps if missing/logged out. |
| `/delegation history` / `/delegation revert` | Lists recent revisions from `delegation-policy.history.jsonl` or restores the previous revision atomically. |
| `/agents` | Extended modal showing three tabs/sections: **Profiles** (built-in + `.agents/agents/*.md`), **Harnesses** (`Local Psionic`, `Psionic Cloud · Neon`, `Google Antigravity · ACP`), and **Policy Statement**. |

### 6.6 Custom Markdown Agent Profiles Frontmatter Extension

Extend `parseCustomAgentProfileFile` (`apps/psionic-code/src/agents/customProfiles.ts`) with optional YAML frontmatter keys:

```markdown
---
name: deep-debugger
description: Escalated root-cause debugger on Gemini 4 Neon
harness: antigravity-acp   # psionic-local | psionic-cloud | antigravity-acp | auto
model: neon
effort: high
maxSpendUsd: 1.00
permissionMode: acceptEdits
---
Focus on reproducing failures with minimal test scripts before proposing edits...
```

Custom profiles can still be invoked normally via `agent({ subagent_type: "deep-debugger", ... })` and remain subject to the user's `DelegationGuardrails` and managed policy ceiling.

---

## 7. `DelegationRouter`: Deterministic Guardrails, Credit Accounting & Fallback

Every `agent(...)` invocation passes through `DelegationRouter.resolve(request)` before spawning any child session:

1. **Candidate Resolution:** Computes ordered candidate list `[primaryTarget, ...fallbackChain]` from explicit args, profile frontmatter, `tier`, and `DelegationPolicy.defaults`.
2. **Managed Policy Ceiling:** Filters out any harness/model forbidden by `managedPolicy.ts`.
3. **Sensitive-Data Check (`blockEscalationOnSensitiveData`):**
   - Runs `detectSecretsOrPii` (`src/systemone/router.ts`) over the outbound subagent `prompt` + `evidenceBriefing` whenever the candidate is non-local (`psionic-cloud` or `antigravity-acp`).
   - If secrets/keys are detected: blocks escalation (or prompts the user for explicit approval), keeping sensitive prompts strictly on `psionic-local`.
4. **Trust & Billing Gate:**
   - For `psionic-cloud` / BYOK: requires `guardrails.allowPaidCredits === true`. Checks cached OpenAgents USD balance (`> $0.00`) and verifies `sessionSpentUsd < maxSessionSpendUsd`.
   - For `antigravity-acp`: requires `guardrails.allowExternalHarness === true` and `probeAvailability().ready === true`.
   - If `confirmBeforePaidEscalation` requires confirmation (`"always"`, or `"first-in-session"` before first paid subagent), emits a structured `onApprovalRequest` summarizing `harness`, `model`, `effort`, `description`, and remaining USD balance/cap.
5. **Graceful Runtime Fallback:**
   - If `primaryTarget` fails pre-flight (e.g. `agy` not signed in, Antigravity 5h quota exhausted, or OpenAgents Cloud returns `402`), `DelegationRouter` walks `policy.defaults.fallbackChain` for the first eligible, guardrail-compliant ready harness.
   - Emits a visible progress notice in the parent turn & `CoordinatorTaskPanel` (e.g. `Antigravity quota reached → falling back to Psionic Neon (OpenAgents credits)` or `No cloud credits → falling back to local PQ4A`) so fallback is **never silent**.
6. **Hard Spend Tracking (USD Credits Only):**
   - All UI/CLI output strictly displays **USD credits** (`$0.04`, `$18.40 remaining`) — zero sats, Bitcoin, or Lightning copy.
   - `psionic-cloud` subagents stream usage into the parent session's `CostLedger` tagged with `billingSource: "openagents-credits"` and increment `sessionSubagentSpendUsd`.
   - If a running `psionic-cloud` subagent exceeds `maxSubagentSpendUsd` or pushes the session past `maxSessionSpendUsd` between tool rounds, its `AbortController` triggers a graceful wrap-up turn ("Budget cap reached; summarize progress and stop") rather than hard-losing work.

---

## 8. Compile-Time Purity & Build Profile Compatibility (`v0.2` vs `v0.3`)

To uphold the 4-layer purity contract established in [08-v02-local-only-audit.md](08-v02-local-only-audit.md) and `scripts/verify-local-bundle.ts`:

| Capability Seam | `v0.2` (`local-psionic` default) | `v0.3` (`cloud` / hybrid release) |
| :--- | :--- | :--- |
| **`#capabilities/delegates` (`__PSIONIC_FEATURE_DELEGATES__`) — ALL of Phases 1–4** | Resolves to `delegates.disabled.ts` (**0 bytes** of `DelegationPolicyStore`, `DelegationRouter`, `get_delegation_policy`, `update_delegation_policy`, `/delegation`, `harness`/`tier` schema fields, `psionic-cloud` harness, `antigravity-acp`, or `delegationAdvisor`). Any `v0.2.x` release cut while Phases 1–4 live on `main` exposes **zero** live delegation-policy or multi-harness UX. | Resolves to `delegates.live.ts` under `--conditions=psionic-delegates` / `--conditions=psionic-cloud`. Enables the full policy statement system, `/delegation`, `update_delegation_policy`, `psionic-local`, `antigravity-acp`, `delegationAdvisor`, and generic ACP template. |
| **`#capabilities/cloud` (`__PSIONIC_FEATURE_CLOUD__`)** | Resolves to `cloud.disabled.ts` (0 bytes of OpenAgents Cloud auth/Neon wire). `psionic-cloud` harness is absent. | Resolves to `cloud.live.ts`. Enables `PsionicCloudHarness` (`google/gemini-4-neon`, `google/gemini-4-carbon`) billed via OpenAgents USD credits inside `delegates.live.ts`. |

Separating `#capabilities/delegates` from `#capabilities/cloud` while gating **all 4 phases** behind `#capabilities/delegates` provides two immediate guarantees:
1. `pnpm --dir apps/psionic-code verify:purity` and `test:local` stay **100% green** with explicit forbidden-module & forbidden-string assertions proving **0 bytes** of Phases 1–4 leak into any `v0.2` build cut from `main`.
2. In `v0.3+`, users who want local PQ4A + local Official Antigravity (`agy acp` using their own Google Antigravity login) can run `antigravity-acp` **even without logging into OpenAgents Cloud**, while users logged into OpenAgents Cloud also get seamless access to `psionic-cloud` Neon (and automatic fallback between both!).

---

## 9. Phased Implementation Roadmap & Verification Plan

### Phase 1 — Delegation Policy Store, Tools & Harness SPI (`local`-safe spine)
- **Files:**
  - Create `apps/psionic-code/src/chat/subagentHarnesses.ts` (`SubagentHarnessAdapter`, `SubagentHarnessRegistry`, `PsionicLocalHarness`)
  - Create `apps/psionic-code/src/chat/delegationPolicy.ts` (`DelegationPolicy` Effect Schema, cascade loader, atomic persistence + `history.jsonl`, `get_delegation_policy` & `update_delegation_policy` tools with trust-widening approval gate)
  - Create `apps/psionic-code/src/chat/delegationRouter.ts` (`DelegationRouter` deterministic resolution, PII check, spend-cap & fallback logic)
  - Wire into `apps/psionic-code/src/chat/subagent.ts` (`harness`, `tier`, `resume` params; `SubagentRecord` harness/billing fields), `src/chat/sessionSubsystems.ts` (`<delegation_policy>` below dynamic boundary), `src/agents/customProfiles.ts` (`harness`, `maxSpendUsd` frontmatter), and `src/chat/commandRegistry.ts` (`/delegation` commands)
- **Verification:**
  - Vitest unit tests + `@anomaly/tear` property/model tests covering policy precedence (`default < user < project < session < managed`), prompt-injection widening approval gate, PII-blocked escalation, and KV-cache prefix byte-stability before/after policy updates.
  - `pnpm --dir apps/psionic-code check && test:local && test:cloud && verify:purity`.

### Phase 2 — Psionic Neon Subagent Harness (`psionic-cloud`)
- **Files:**
  - Create `apps/psionic-code/src/chat/harnesses/psionicCloudHarness.ts` (wired through `#capabilities/cloud` `cloud.live.ts`)
  - Update `apps/psionic-code/src/telemetry/costLedger.ts` (add `google/gemini-4-neon` / `google/gemini-4-carbon` pricing + `billingSource` tracking)
  - Harden `apps/psionic-code/src/chat/providerCloud.ts` (`max_tokens` thinking headroom, SSE EOF detection, `402` balance error mapping)
  - Update `apps/psionic-code/src/tui/{subagentView,layout}.ts` (harness + USD spend badge in `CoordinatorTaskPanel`)
- **Verification:**
  - Simulated SSE tests (`402` credit exhaustion, SSE mid-reasoning EOF retry, cross-model `fork` relay stripping PQ4A `<think>` while preserving Neon `thought_signature`, parallel fan-out without blocking `:8093`, session spend cap soft wrap-up).
  - **Real E2E:** Launch `psi` on local PQ4A (`--conditions=psionic-cloud`), log in to OpenAgents Cloud, tell PQ4A *"Use local PQ4A for easy stuff and escalate anything else to Psionic Neon using my credits"*, verify policy confirmation + persistence, run one trivial local subtask and one hard escalated subtask on real live `google/gemini-4-neon`, verify live streaming in `CoordinatorTaskPanel`, sidechain JSONL, and accurate USD credit deduction.

### Phase 3 — Official Google Antigravity Harness (`antigravity-acp`)
- **Files:**
  - Add `#capabilities/delegates` subpath (`src/capabilities/delegates.{types,live,disabled}.ts`)
  - Create `apps/psionic-code/src/delegates/antigravityRuntime.ts` (safe `SSH_CONNECTION=1` discovery, `STRIPPED_ANTIGRAVITY_ENV_KEYS`, semver gate `>= 1.5.1`, 5-min cached quota probe)
  - Create `apps/psionic-code/src/delegates/antigravityPool.ts` (fingerprint-keyed warm `agy acp` `Scope` pool + clean shutdown)
  - Create `apps/psionic-code/src/delegates/antigravityHarnessAdapter.ts` (`AcpClient` → `ChatTurnEvent` stream adapter, permission/elicitation bridging, worktree confinement, `resume` support)
  - Wire `/delegation setup antigravity` and `/agents` Harnesses tab
- **Verification:**
  - Mock stdio ACP server + `@anomaly/tear` concurrency/abort/cancellation tests (verifying zero orphan processes, worktree path confinement, `session/request_permission` bubbling, `elicitation/create` round-trip, and quota-exhausted fallback from `antigravity-acp` → `psionic-cloud`).
  - **Real E2E:** Run `psi` against a real local `agy acp` binary on macOS with `isolation: "worktree"`, verify live thought/tool/diff streaming in `CoordinatorTaskPanel`, real approval prompt bubbling, clean worktree diff capture, session resume, and zero stray Chrome windows opened during probes.

### Phase 4 — Optional System One Advisor & Extensibility
- Connect optional local `psionic-decision-serve` complexity hints (`easy | standard | escalate`) to assist PQ4A's escalation decisions when running locally.
- Document and expose the generic `AcpHarnessAdapter` template for future harnesses (e.g. Claude Code / Codex ACP, OpenAgents remote sandbox runners) using the identical `SubagentHarnessAdapter` contract.

---

## 10. Open Decisions to Lock Before Implementation

| # | Decision | Recommended Default | Alternatives |
| :--- | :--- | :--- | :--- |
| **1** | Default `confirmBeforePaidEscalation` once `allowPaidCredits: true` is approved | `"first-in-session"` (one quick confirmation per session before first credit spend; subsequent escalations flow autonomously up to `maxSessionSpendUsd`) | `"never"` (zero friction once statement allows credits) or `"always"` (confirm every escalated subagent) |
| **2** | Default Neon harness when user says *"escalate to Neon"* without naming a harness | If `antigravity-acp` is ready with quota AND user enabled external harnesses → `antigravity-acp` (`$0` OpenAgents credits), falling back to `psionic-cloud` Neon; otherwise `psionic-cloud` Neon directly | Always prefer `psionic-cloud` Neon first for 100% identical Psionic tool/skill/hook behavior |
| **3** | Default session / per-subagent USD credit caps when user enables credits without stating a number | `maxSessionSpendUsd: 5.00`, `maxSubagentSpendUsd: 1.50` (easily changed via `/delegation budget` or conversation) | Uncapped (bounded only by account credit balance) |
| **4** | `agy` binary installation UX when user selects `antigravity-acp` without `agy` installed | Print exact install instructions / offer interactive opt-in install command (`/delegation setup antigravity`) — never auto-download third-party binaries silently during a turn | Managed auto-download with SHA-512 verification (similar to `apps/web/Dockerfile.sandbox`) |
| **5** | Distribution target (`v0.2` vs `v0.3`) | Keep `v0.2.x` npm builds strictly `local-psionic` pure (`verify:purity` unchanged) and ship hybrid delegation (`psionic-local` + `psionic-cloud` + `antigravity-acp`) as `v0.3.0` | Ship `antigravity-acp` behind an opt-in flag earlier while keeping `psionic-cloud` in `v0.3.0` |
