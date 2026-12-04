# Google Antigravity (`agy`) Integration Specification

- **Date:** 2026-12-03
- **Status:** Proposed — Ready for Implementation
- **Scope:** `packages/shared`, `packages/effect-acp`, `packages/agent`, `packages/ui`, `apps/desktop`, `apps/web`, `apps/ios`
- **Builds on:**
  - `#14282`–`#14285` (Claude Agent SDK External Delegate, Tier-2 `external_agents` Dynamic Namespace, `/claude` & `@claude` Composer Routing)
  - `#27`–`#28` (Provider Accounts, Zero-Secret `LoopbackProviderProxy`, & `SandboxDriverHandle` Harnesses)
  - `#43`–`#45` (`@openagentsinc/effect-acp` v1/v2 Client, Official ACP Registry, & Connected Runtimes MCP Control Plane)
  - [`docs/antigravity/`](../antigravity/README.md) (`agy` CLI & ACP JSON-RPC 2.0 Reference, Compliance Audit, & Python SDK Reference)
  - [`docs/research/conductor/`](../research/conductor/README.md) (Conductor `0.103.0` Three-Tier Architecture, Detached `sidecar-v2`, & `antigravity` `1.5.22` ACP Audit)

---

## 1. Executive Summary & Architectural Decision

OpenAgents already integrates Anthropic's Claude Code across two complementary execution planes:
1. **Desktop External Delegate (`@openagentsinc/agent` + `apps/desktop`):** Opt-in local delegation via `@anthropic-ai/claude-agent-sdk` (`ClaudeDelegateManager`), exposed to OpenAgents' primary coordinator as a zero-idle-token Tier-2 dynamic tool (`external_agents.delegate_claude`) and to users directly via `/claude`, `/delegate claude`, and `@claude`, streaming live thoughts, tool calls, approvals, and optional git worktree isolation into the Subagent Drawer.
2. **Primary Session Runtime (`apps/web` + `packages/shared`):** Full-session cloud and paired-host execution via `createClaudeCodeDriver` (`claude --print --output-format stream-json`) behind `SandboxBridge`, `SessionHub`, and `LoopbackProviderProxy`.

We will add first-class **Google Antigravity (`agy`)** support across **both** planes — delivering local 1-click install + Google sign-in in *Settings → Antigravity*, cloud workspace execution via Gemini API key or Vertex AI credentials, centralized per-repo MCP sharing, non-disruptive app updates/restarts, and paired iOS remote plan/question/mode controls:

1. **Plane A — Desktop External Agent Delegate (`AntigravityDelegateManager`):**
   - Lives in `@openagentsinc/agent/delegates/antigravityDelegateManager.ts` and implements `ExternalSubagentAdapter` (`idPrefix: "ext_agy_"`, `permissionPrefix: "extperm_agy_"`, `runtime: "antigravity-acp"`).
   - Exposes `external_agents.delegate_antigravity` in the shared Tier-2 `external_agents` dynamic namespace alongside `delegate_claude`, plus direct composer triggers `/agy`, `/antigravity`, `/delegate agy`, `@agy`, and `@antigravity`.
2. **Plane B — Primary Session Runtime (`antigravity-acp` in Local Desktop, Paired Mobile, & Cloud Workspaces):**
   - Lets users run an entire chat thread directly on Google Antigravity (`agy acp --stdio --process-per-session`) — locally on Desktop (and remotely controlled from paired iOS/Web) using Google OAuth, Gemini Enterprise SSO, Vertex AI ADC, or a Gemini API key, and in OpenAgents Cloud sandboxes using a BYOK Gemini API key or Vertex AI credentials brokered through `LoopbackProviderProxy`.

### 1.1 Why `@openagentsinc/effect-acp` + `agy acp` (Not `google-antigravity` Python SDK or `agy -p`)

Unlike Anthropic — which ships an npm TypeScript wrapper (`@anthropic-ai/claude-agent-sdk`) over `claude`'s proprietary NDJSON stdio protocol — Google ships **two** programmatic surfaces for Antigravity:
- **Antigravity ACP Server (`agy acp --stdio`)** built directly into the official Go `agy` CLI (`v1.5.0+`, current upstream `v1.5.22`), speaking standard **Agent Client Protocol (ACP) JSON-RPC 2.0**.
- **`google-antigravity` Python SDK (`pip install google-antigravity`, `v0.1.24`)**, wrapping a platform-wheel `localharness` binary in Python 3.10+.

OpenAgents **MUST** integrate Antigravity via **`@openagentsinc/effect-acp` driving the official unmodified `agy acp` binary**, and **MUST NOT** embed the Python SDK or wrap `agy -p` headless print mode:

| Evaluation Axis | `agy acp --stdio` + `@openagentsinc/effect-acp` **(Chosen)** | `google-antigravity` Python SDK (`v0.1.24`) | `agy -p --output-format stream-json` | `Antigravity.app` `language_server` |
|---|---|---|---|---|
| **Runtime & Packaging** | Pure TypeScript / Effect v4 (`@openagentsinc/effect-acp` already in monorepo) + single signed `agy` binary | Violates `AGENTS.md` (*"Python is tooling only, never shipped"*); requires bundling Python 3.10+ + wheel binary in Electron | Single `agy` binary, but headless print-only | Closed-source 197 MB Electron sidecar with pinned TLS + CSRF |
| **Google OAuth (`oauth-personal` / `oauth-business`)** | **Supported** (`agy acp --login` & ACP `authenticate`) | **Not supported** (API key, Vertex ADC, LiteRT, or local OpenAI only) | Prohibited for 3rd-party apps under consumer ToS | Internal to `Antigravity.app` |
| **Gemini API Key & Vertex AI (Cloud + Local)** | **Supported** (`gemini-api-key` & `agent-platform` auth methods + custom base URL) | Supported (`LocalAgentConfig`) | Supported for CI scripts only | Not designed for headless cloud sandboxes |
| **Google Terms of Service Compliance** | **Explicitly sanctioned** (same architecture used by Conductor `0.103.0`, T3 Code, Zed, JetBrains, Xcode) | Sanctioned for Python apps with API key / Vertex | **Explicitly prohibited** for 3rd-party agent wrappers (`faq.md`) | Unsupported private IPC |
| **Interactive Approvals & `ask_question` Forms** | **Native bidirectional RPC** (`session/request_permission` + `elicitation/create`) | Python callback hooks only | **None** (auto-settles questions, soft-denies tools) | Proprietary Connect-RPC |
| **Mid-Turn Steering & Background Subagents** | **Native** (`session/prompt` steers active turn in `v1.5.0+`; out-of-turn wakeups & clean subagent kill in `v1.5.10+`) | Cancel + new turn only | Rejects control frames in `stream-json` (exits `2`) | Proprietary `Cascade` RPC |
| **Dynamic MCP Server Injection** | **Native per-session stdio & HTTP MCP** (`session/new` `mcpServers[]` with `--process-per-session`) | Static at `Agent()` init | Global `mcp_config.json` mutation required | Loopback Connect-RPC |
| **Structured File Diffs & Context Window Telemetry** | **Native** (`content: [{ type: "diff", path, oldText, newText }]`, `usage_update`) | Raw tool output only | Text deltas + cumulative turn usage only | Proprietary protobufs |

> [!NOTE]
> **Optional Python SDK Role (Eval & Research Harnesses Only):** In `evals/` or developer-only benchmark scripts where Python tooling is permitted, `google-antigravity` may be used for standalone SDK benchmark comparisons, but shipped OpenAgents Desktop, Web, iOS, Android, CLI, and Cloud Sandbox runtimes use `@openagentsinc/effect-acp` + `agy acp` exclusively.

---

## 2. Ground-Truth Audit: How OpenAgents Integrates Claude Agent SDK Today

Before specifying the Antigravity additions, this section documents the exact architecture of OpenAgents' existing Claude integration in `origin/main` (`76d60e0fcb`) and the six concrete codebase seams/gaps that must be generalized or fixed.

```mermaid
flowchart LR
    subgraph UI["@effect/ui Renderer (packages/ui + apps/web/src/client)"]
        COMP["OAComposer.ts\n/claude, /delegate, @claude"]
        SET["settingsPaneView.ts &\nConnectedRuntimesSection.ts"]
        DRAW["Subagent Drawer &\nPermission Banner"]
    end

    subgraph DESK["Electron Main (apps/desktop/src/main)"]
        ROUTER["desktopMessageRouter.ts\nsubmit & delegateDirect"]
        PROV["ipc/providers.ts &\nipc/session.ts"]
        STORE["storage.ts (desktop.db)\n+ safeStorage secrets"]
        ENG["OpenAgentsEngine\n(@opencode/sdk/effect)"]
    end

    subgraph AGENT["@openagentsinc/agent"]
        DYN["DynamicToolRegistry\nTier-2: external_agents"]
        CDM["ClaudeDelegateManager\n(ExternalSubagentAdapter)"]
        SDK["@anthropic-ai/claude-agent-sdk\nquery() + startup() + canUseTool"]
    end

    subgraph CLOUD["Cloud & Sandbox (apps/web/src/server + sandbox)"]
        SHUB["SessionHub +\nSandboxBridge"]
        PDRV["provider-drivers.ts\nclaude-code / antigravity-acp"]
        LBP["LoopbackProviderProxy\nZero-secret RAM broker"]
    end

    COMP --> ROUTER
    SET --> PROV
    PROV --> STORE
    ROUTER --> ENG
    ROUTER -- "delegateDirect" --> CDM
    ENG --> DYN
    DYN -- "delegate_claude" --> CDM
    CDM --> SDK
    CDM -- "ExternalSubagentEvent\n(ext_claude_* / extperm_claude_*)" --> ENG
    ENG --> DRAW
    SHUB --> PDRV
    PDRV --> LBP
```

### 2.1 Layer-by-Layer Inventory of Existing Claude Integration

1. **Package Dependency & Runtime Manager (`packages/agent/`):**
   - `packages/agent/package.json` & `apps/desktop/package.json` pin `"@anthropic-ai/claude-agent-sdk": "0.3.335"`.
   - `packages/agent/src/delegates/claudeDelegateTypes.ts` defines `CLAUDE_DELEGATE_SUBAGENT_PREFIX = "ext_claude_"`, `CLAUDE_DELEGATE_PERMISSION_PREFIX = "extperm_claude_"`, `CLAUDE_DELEGATE_API_KEY_SECRET_NAME = "claude_delegate.apiKey"`, `CLAUDE_DELEGATE_DYNAMIC_NAMESPACE = "external_agents"`, `CLAUDE_DELEGATE_TOOL_NAME = "delegate_claude"`, `ClaudeDelegateConfig`, `ClaudeDelegateStatus`, `ClaudeDelegateRunRequest`, and `ClaudeDelegateRunOutcome`.
   - `packages/agent/src/delegates/claudeDelegateManager.ts` (`ClaudeDelegateManager implements ExternalSubagentAdapter`):
     - Resolves the user's login-shell `PATH` (`resolveLoginShellEnv` in `shellEnv.ts`) and locates `claude` (`resolveClaudeBinaryPath`).
     - Strips nested session env vars (`CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SSE_PORT`), sets `CLAUDE_AGENT_SDK_CLIENT_APP = "openagents-desktop/<version>"`, sets telemetry opt-outs when `disableNonessentialTraffic` is true, and either injects `ANTHROPIC_API_KEY` (`authMode === "api_key"`) or strips `ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL` so `claude` uses `~/.claude` local login (`authMode === "local_cli"`).
     - Runs health checks via `claude --version` (enforcing `>= 2.1.326` for `mcpServersDelivery: "initialize"`) plus an optional live `sdk.startup({ initializeTimeoutMs: 12_000 })` probe (`delegateClaudeTest`).
     - Optionally creates a sibling git worktree (`<repo>-wt-<slug>` via `git worktree add -b <branch> <targetDir>`) while passing `projectConfigRoot: baseCwd`.
     - Streams `SDKMessage`s (`system`, `stream_event`, `tool_progress`, `assistant`, `user`, `result`) into `EngineSubagentActivityDelta` (`thought`, `reply`, `view`, `ask`, `command`, `status`) and `subagent_update` snapshots.
     - Bridges tool approvals via `canUseTool` → `permission_asked` (`extperm_claude_<seq>`) → `replyPermission("once" | "always" | "reject")`.
     - Supports multi-turn follow-ups (`sendMessage` passing `resume: existing.claudeSessionId`) and cancellation (`activeQuery.interrupt()` + `abortController.abort()`).

2. **OpenCode Effect Plugin & Tier-2 Dynamic Namespace (`packages/agent/src/delegates/claudeDelegatePlugin.ts`):**
   - Registers `external_agents.delegate_claude` via `engine.connectDynamicNamespace(...)` when `enabled === true`, and calls `engine.disconnectDynamicNamespace("external_agents")` when `enabled === false` so disabled delegates add **zero** tokens to Tier-1 prompts (`#14273`).
   - Formats direct-run completions as `<delegated_agent_result runtime="claude-sdk" ...>` context notes queued onto the parent `OpenAgentsEngine` conversation (`queueConversationContextNote`) so follow-up turns in the main chat have full awareness of what the delegated agent changed.

3. **Electron Main Wiring, SQLite Prefs & Trusted IPC (`apps/desktop/`):**
   - `apps/desktop/src/main/storage.ts`: Persists non-secret `claudeDelegate*` fields in `DesktopPrefs` (`~/.config/openagents/desktop.db`) and encrypts `claude_delegate.apiKey` via OS Keychain / DPAPI / libsecret (`electron.safeStorage`).
   - `apps/desktop/src/main/runtimeFactory.ts` & `desktop.ts`: Instantiates `claudeDelegate`, passes `externalSubagentAdapters: [claudeDelegate]` to `OpenAgentsEngine` (which routes `getSubagentDetail`, `stopSubagent`, `sendSubagentMessage`, and `replyPermission` by `idPrefix` / `permissionPrefix`), and syncs the dynamic namespace at startup and on config save.
   - `apps/desktop/src/main/ipc/providers.ts` & `session.ts`: Handles `delegateClaudeGetStatus`, `delegateClaudeSetConfig`, `delegateClaudeSetApiKey`, `delegateClaudeClearApiKey`, `delegateClaudeTest`, and includes `claudeDelegateStatus` in `ideGetState`.
   - `apps/desktop/src/main/ipc/desktopMessageRouter.ts`: Handles `case "delegateDirect"` for user-invoked `/claude` and leading `@claude` turns.

4. **Composer & Settings UI (`packages/shared/`, `packages/ui/`, `apps/web/src/client/`):**
   - `packages/shared/src/composer-delegates.ts`: Parses `/claude`, `/delegate claude`, leading `@claude`, and inline `@claude` mentions along with `--worktree`, `--no-worktree`, `--model`, `--plan`, and `--accept-edits` flags.
   - `packages/ui/src/ai/OAComposer.ts` & `apps/web/src/client/app/views/mainShellView.ts`: Populates `externalDelegates` in the `/` and `@` autocomplete menus when enabled on Electron Desktop.
   - `apps/web/src/client/app/views/settingsPaneView.ts`: Renders the *External Delegates — Claude Code (Agent SDK)* configuration card.

5. **Cloud & Sandbox Multi-Harness Infrastructure (`packages/shared/`, `packages/effect-acp/`, `apps/web/`):**
   - `packages/effect-acp/` already provides a complete Effect v4 `AcpClient` (`initialize`, `authenticate`, `logout`, `authStatus`, `session/{new,load,resume,list,fork,close,setTitle,setConfigOption,setMode,prompt,promptUntilIdle,cancel}`, plus client handlers for `session/request_permission`, `elicitation/create`, `mcp/message`, `fs/*`, and `terminal/*`).
   - `packages/shared/src/provider-adapter-core.ts` already defines `"antigravity-acp"` in `PROVIDER_HARNESSES` and `createAcpNormalizer("antigravity-acp")`.
   - `apps/web/src/sandbox/provider-drivers.ts` already includes `createAcpSandboxDriver("antigravity-acp", opts)`.

### 2.2 Eight Concrete Gaps & Quirks Found in `origin/main` & `agy` `1.5.22` That This Spec Resolves

| # | Gap / Quirk | Exact File & Lines | Required Resolution |
|---|---|---|---|
| **G1** | **Tier-2 `external_agents` namespace clobber:** `syncClaudeDelegateDynamicNamespace` disconnects or overwrites the entire `"external_agents"` namespace based solely on `claudeDelegate.getConfig().enabled`. | `packages/agent/src/delegates/claudeDelegatePlugin.ts:175-184` | Introduce `syncExternalAgentDelegatesNamespace(engine, delegates)` aggregating tools from all enabled adapters (`delegate_claude`, `delegate_antigravity`) and disconnecting `"external_agents"` only when **zero** adapters are enabled. |
| **G2** | **Hardcoded `"claude"` union in Composer & IPC router:** `ParsedComposerDelegateCommand.delegateId` only allows `"claude"`, `ComposerSlashCommandName` lacks `"agy"` / `"antigravity"`, and `desktopMessageRouter.ts` (`delegateDirect`) unconditionally calls `rt.claudeDelegate`. | `packages/shared/src/composer-delegates.ts:10,32-48`; `apps/desktop/src/main/ipc/desktopMessageRouter.ts:392-475` | Generalize `ExternalDelegateId = "claude" \| "antigravity"`, add `/agy` & `/antigravity` + `@agy` & `@antigravity` + `--effort` & `--auto` flag parsing, and dispatch `delegateDirect` by `body.delegateId` (defaulting to `"claude"` for backward compat). |
| **G3** | **Cloud `antigravity-acp` auth fails with `-32000 Authentication required`:** `createAcpSandboxDriver` sets `GEMINI_API_KEY` + `GOOGLE_GEMINI_BASE_URL` in child env, but `agy` ignores `GEMINI_API_KEY` unless `modelProvider: "gemini"` is set in `settings.json` or `client.authenticate({ methodId: "gemini-api-key" })` is called. | `apps/web/src/sandbox/provider-drivers.ts:1478-1485, 1616-1640` | Materialize an isolated per-session `0700` `GEMINI_HOME` containing `antigravity-cli/settings.json` (`{ "modelProvider": "gemini" }` for API key, or `gcp: { project, location }` + `AGY_ADC_AUTH=true` for Vertex) **and** implement lazy `-32000` `client.authenticate({ methodId: "gemini-api-key" })` retry on `session/{resume,load,new}`. |
| **G4** | **Missing `--process-per-session`, dropped `model` / `effort` / `permissionMode` / `attachments`, and 15s prompt timeout in `createAcpSandboxDriver`:** Spawns `agy acp` without `--process-per-session` (breaking HTTP MCP servers passed in `session/new`), never calls `session/set_config_option` / `session/set_mode`, applies `DEFAULT_RPC_TIMEOUT_MS` (`15_000 ms`) to `promptUntilIdle`, and drops image attachments. | `apps/web/src/sandbox/provider-drivers.ts:1418-1423, 1707-1737` | Spawn `agy acp --stdio --process-per-session --disable-telemetry`; apply `model`, `mode` (`accept-edits`, `auto`, `plan`, `default`), and `thought_level` via `setConfigOption`/`setMode`; use activity-reset turn timeouts (`>= 30m` cap, `15s` control RPC timeout); encode `image` & `embeddedContext` blocks in `session/prompt`. |
| **G5** | **Incomplete capability & control-plane metadata for Antigravity:** `PROVIDER_HARNESS_CAPABILITIES["antigravity-acp"]` sets `planCard: false` and omits `"plan"` mode; `KNOWN_AGENT_EXTENSIONS`, `BUILTIN_RUNTIME_PRESETS`, `KNOWN_PROBE_CLIS`, and `DEFAULT_AUTH_META_BY_RUNTIME` all omit `antigravity` / `agy`. | `packages/shared/src/provider-adapter-core.ts:166-174`; `packages/shared/src/agent-runtimes.ts:408-611`; `apps/web/src/server/RuntimeHealthProbe.ts:29-44`; `apps/web/src/mcp/RuntimesControlPlane.ts:214-296` | Enable `planCard: true` + `"plan"` mode on `antigravity-acp`, register `antigravity` preset & known extension, add `agy` to host CLI probing, and register `GEMINI_API_KEY` + `agy acp --login` auth metadata in `RuntimesControlPlane.ts`. |
| **G6** | **Dual-ACP Registry split (`agy_acp_server` `1.5.2` vs `agy acp` `1.5.22+`) & tarball binary name (`antigravity` vs `agy`):** `acp-registry-snapshot.json` points to legacy `agy_acp_server` `1.5.2`, and Google's official `cli_<os>_<arch>.tar.gz` release archives name the extracted binary **`antigravity`** rather than `agy`. | `apps/web/src/server/acp-registry-snapshot.json:47-97` | Prefer official unified `agy` CLI (`>= 1.5.10`, managed target `1.5.22+`) via OpenAgents' SHA-512-verified manifest installer, resolving `<versionDir>/antigravity` (+ `agy` symlink) and locking the version prefix read-only (`chmod -R a-w`). |
| **G7** | **`agy acp` `initialize` omits `mcpCapabilities.http: true`:** Even with `--process-per-session`, `agy` `1.5.22` omits `http: true` from `agentCapabilities.mcpCapabilities`, causing `agentSupportsMcpOverAcp` to drop HTTP MCP servers. | `apps/web/src/sandbox/provider-drivers.ts:1679` | Apply `capabilityOverrides: { httpMcp: true }` for `antigravity-acp` whenever `--process-per-session` is active so HTTP MCP servers attach reliably. |
| **G8** | **`agy acp` soft quota exhaustion resolves with `stopReason: "end_turn"`:** When a user hits a 5-hour or per-model quota wall, `agy` emits a single-line `⚠️ Individual quota reached` / `⚠️ You have exhausted your quota|capacity on this model ... resets in 2h 14m` message and finishes normally with `end_turn` — which `classifyProviderUsageLimit` ignores because `ending === "end_turn"`. | `packages/shared/src/provider-adapter-core.ts:522` | Match Antigravity's soft-quota warning regex even on `end_turn`, parse compound reset durations (`2h 14m` → `resetsAt`), pause queued follow-up messages, and support optional automatic turn continuation when the window resets. |

---

## 3. Non-Negotiable Invariants & Compliance Boundaries

1. **Official `agy acp` Binary Only — Zero `cloudcode-pa` Token Scraping & Zero Consumer `agy -p` Wrapping:**
   - All Antigravity inference, session management, OAuth login, model discovery, and quota/context reporting MUST execute through the official unmodified `agy`/`antigravity` binary (`agy acp` JSON-RPC 2.0, `agy models --output-format json`, and `agy usage --json`).
   - Subscription quota inspection (`5h` and `weekly` buckets) MUST use `<agy> usage --json` (5-minute TTL cache, Google OAuth mode only) and `_meta.antigravity.tier` (validating `upgradeUri` strictly against `https://*.google.com` or `https://*.google`). OpenAgents MUST NEVER read OAuth bearer tokens out of `~/.gemini/*/antigravity-oauth-token` or OS Keychain to make direct HTTP calls to `cloudcode-pa.googleapis.com` or `daily-cloudcode-pa.googleapis.com`, and MUST NEVER wrap `agy -p` headless print mode for interactive consumer sessions.
2. **Safe Diagnostic & Background Spawns (`SSH_CONNECTION=1`):**
   - Every non-interactive spawn of `agy` (`--version`, `models`, `acp`, health probes, and login URL capture) MUST set `SSH_CONNECTION=1`, `GIT_TERMINAL_PROMPT=0`, and `AGY_CLI_DISABLE_AUTO_UPDATE=1` so macOS `open` never hijacks the user's foreground browser and `agy`'s background self-updater never mutates the binary mid-RPC. Browser navigation happens exclusively via Electron `shell.openExternal` when the user explicitly clicks **Sign in with Google**.
3. **Zero-Secret Storage & Transport:**
   - Local API keys live exclusively in Electron `safeStorage` (`antigravity.apiKey`). Cloud API keys and Vertex credentials live exclusively in encrypted `ProviderAccountService` storage and in-RAM `LoopbackProviderProxy` (`oa_lbp_*` session proxy tokens), never in `DesktopPrefs`, Convex tables, client state, logs, or ATIF transcripts.
4. **Tier-2 Zero-Token Disabled Law (`#14273`):**
   - When `antigravityDelegateEnabled === false`, `delegate_antigravity` contributes **0 bytes / 0 tokens** to `OpenAgentsEngine` prompts. Enabling or disabling in Settings hot-swaps the `external_agents` namespace immediately without restarting OpenCode.
5. **Non-Disruptive App Updates & Restarts:**
   - Managed `agy` installations use immutable versioned directories (`~/.openagents/runtimes/antigravity/<version>/`) with PID lease files so updating `agy` or restarting/updating OpenAgents Desktop never unlinks an in-use binary or kills active local workspace agents unless explicitly requested.
6. **Dynamic Model & Capability Negotiation (Zero Hardcoded Model Locks):**
   - `agy` ships every ~1.4 days and rotates default models every 2–5 weeks (`Gemini 4 Neon`, `Gemini 4 Carbon`, `Gemini 4 Argon`, `Gemini 4 Hydrogen`, `Orchestrator`, `Gemini 3.8 Flash`, `Claude Sonnet/Opus 5.5`). OpenAgents MUST populate models, effort levels (`thought_level`: `low`, `medium`, `high`, `xhigh`, `max`), and execution modes (`default`, `accept-edits`, `auto`, `plan`) dynamically from ACP `session/new` / `config_option_update` responses, never hard-locking slugs to `gemini-4-*` or capping `agy` versions at `< 2.0.0`.
7. **OpenAgents v1.0 Branding & Billing Rules:**
   - OpenAgents Managed accounts show USD credits only (`$10.00`). Vendor-specific `Google Antigravity` labels and plan tier badges (`_meta.antigravity.tier`, e.g. `Google AI Pro`, `Google AI Ultra`, `Gemini Enterprise`) appear strictly inside explicit user-configured Antigravity Settings and active Antigravity runtime/delegate pills.

---

## 4. Binary Discovery, Managed 1-Click Installer & Update Lifecycle

New module: `packages/agent/src/delegates/antigravityInstaller.ts` (pure Node/Effect, zero Electron imports so CLI, Desktop, and tests share one implementation).

### 4.1 Binary Resolution Precedence & Tarball Naming (`resolveAntigravityBinaryPath`)

> [!IMPORTANT]
> **Tarball Binary Name vs. `$PATH` Alias (Verified in `1.5.22-5241614164164608`):** Inside Google's `cli_<os>_<arch>.tar.gz` archives (`cli_mac_arm64.tar.gz`, `cli_linux_amd64.tar.gz`, etc.), the unpacked executable is named **`antigravity`** (`antigravity.exe` on Windows), **not** `agy` (only Google's shell installer creates the `agy` symlink on `$PATH`). Managed installations MUST resolve `<versionDir>/antigravity` and create a sibling `agy -> antigravity` symlink so both names work uniformly.

1. **Explicit Custom Path:** `config.binaryPath` (expanding leading `~/`), failing closed if configured but non-executable.
2. **OpenAgents Managed Active Binary:** `~/.openagents/runtimes/antigravity/active.json` → `{ version, binaryPath, sha512, installedAtMs }` (pointing to `~/.openagents/runtimes/antigravity/<version>/antigravity`, verifying executable bit **and** exact `<binaryPath> --version === version` match on resolve; if mutated, wipe and re-extract).
3. **Official Antigravity Locations:**
   - macOS / Linux: `~/.local/bin/agy`, `~/.gemini/bin/agy`, `/opt/homebrew/bin/agy`, `/usr/local/bin/agy`
   - Windows: `%LOCALAPPDATA%\agy\bin\agy.exe`, `%USERPROFILE%\.gemini\bin\agy.exe`
4. **Augmented Login-Shell `PATH`:** Resolved via `resolveLoginShellEnv()` + `buildAugmentedDeveloperPath()` (`packages/agent/src/delegates/shellEnv.ts`).

### 4.2 Version Gate (`isAntigravityVersionSupported`)

- **Minimum Supported Version:** `1.5.10` (`MIN_ANTIGRAVITY_ACP_VERSION = "1.5.10"`).
  - *Why `1.5.10`:* Includes 3rd-party model availability over ACP (`1.5.1`), `auto` mode & second-approval hang fix (`1.5.4`), live context-window `usage_update` (`1.5.8`), `--login` fallback & diff trailing-newline fix (`1.5.9`), and out-of-turn background subagent wakeups + orphan subagent/daemon termination on `session/cancel` & `session/close` (`1.5.10`).
- **Recommended / Managed Target:** Latest upstream manifest version (`>= 1.5.22` as of 2026-12-03, e.g. `1.5.22-5241614164164608`).
- **Forward Compatibility:** Any `>= 1.5.10` (including `2.x+` and date-stamped preview builds) passes the version gate; runtime features are negotiated via ACP `initialize` (`protocolVersion` 1 or 2 via `@openagentsinc/effect-acp`). If a detected system binary is `< 1.5.10`, status reports `ready: false` with a 1-click **Update Antigravity CLI** action that installs the latest managed binary under `~/.openagents/runtimes/antigravity/` without clobbering the user's global `~/.local/bin/agy`.

### 4.3 Streaming SHA-512 Managed Installer & Read-Only Prefix Lock (`installOrUpdateAntigravityCli`)

Matches Conductor `0.103.0`'s fast streaming unpack + immutable prefix lock and Google's official VS Code extension SHA-512 discipline:

- **Manifest Endpoint:** `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/<target>.json`
  - Platform targets: `darwin_arm64`, `darwin_amd64`, `linux_amd64`, `linux_arm64`, `linux_amd64_musl`, `linux_arm64_musl`, `windows_amd64`, `windows_arm64` (detecting Alpine/musl via `/etc/alpine-release` or `ldd --version` before defaulting to glibc).
- **Artifact Origin Allowlist:** `https://storage.googleapis.com/antigravity-public/antigravity-cli/...` (enforced HTTPS + host check, `{ redirect: "error" }`).
- **Streaming Download + Unpack + SHA-512 + `chmod -R a-w` Lock:**
  1. Acquire cross-process lock `~/.openagents/runtimes/antigravity/.install.lock` (stale-PID recovery after 5 minutes).
  2. Read current `active.json`; refuse accidental cross-window downgrades unless `forceDowngrade: true`.
  3. Stream response body through a `crypto.createHash("sha512")` transform while piping directly into `zlib.createGunzip()` + tar extraction into `~/.openagents/runtimes/antigravity/<version>.staging-<uuid>/` (emitting `{ phase: "downloading", bytesReceived, totalBytes }` progress events to the Settings UI).
  4. Verify the 128-hex SHA-512 digest **before** marking `<staging>/antigravity` executable (`0o755`), creating `<staging>/agy -> antigravity` symlink, renaming staging to `~/.openagents/runtimes/antigravity/<version>/`, and locking the entire version directory **read-only (`chmod -R a-w`, `0o555` dirs / `0o555` binaries / `0o444` files)** so `agy`'s internal self-updater can never overwrite the managed binary even if an env var were stripped. On SHA-512 mismatch, delete staging immediately and fail with `checksum_mismatch`.
  5. Atomically write `active.json` (`writeFile` temp + `rename`).
- **PID-Leased Garbage Collection:**
  - Every spawned `agy acp` process writes `~/.openagents/runtimes/antigravity/leases/<pid>.json` (`{ pid, version, startedAtMs }`) and removes it on exit.
  - Old version directories (keeping the active version + 1 previous rollback version) are pruned only when zero live PIDs (`isProcessAlive(pid)`) hold a lease (restoring `chmod -R u+w` immediately prior to `fs.rm`).

---

## 5. Authentication, Profile Isolation & Credential Architecture

Antigravity supports different credential models in local vs. cloud workspaces. OpenAgents exposes both cleanly and truthfully:

### 5.1 Authentication Matrix

| Auth Mode (`AntigravityAuthMode`) | ACP `methodId` | Supported Scope | Credential Storage & Launch Wiring |
|---|---|---|---|
| **`oauth_personal`** *(Desktop Default)* | `"oauth-personal"` | **Local Desktop & Paired Mobile** (`local_only`) | Managed by `agy` in `~/.gemini` (`profileMode: "shared"`) or `~/.openagents/profiles/antigravity/<id>` (`profileMode: "isolated"`, `AGY_ACP_FORCE_FILE_STORAGE=1`, `0600` token file). Initiated via `SSH_CONNECTION=1 agy acp --login` URL capture + browser redirect / code paste. |
| **`oauth_business`** *(Gemini Enterprise)* | `"oauth-business"` | **Local Desktop & Paired Mobile** (`local_only`) | Enterprise SSO + `gcp: { project, location }` in profile `settings.json`. Automatically hides `auto` mode when Enterprise policy disables it. |
| **`vertex_adc`** *(GCP Pay-As-You-Go / Vertex)* | `"agent-platform"` | **Local Desktop & Cloud Workspaces** (`cloud_and_local`) | Local: `gcloud` ADC (`AGY_ADC_AUTH=true`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`). Cloud: short-lived GCP access token / workload credentials brokered by `ProviderAccountService`. |
| **`api_key`** *(Gemini Developer API)* | `"gemini-api-key"` | **Local Desktop & Cloud Workspaces** (`cloud_and_local`) | Local: encrypted in `safeStorage` (`antigravity.apiKey`). Cloud: encrypted in `ProviderAccountService` + proxied via `LoopbackProviderProxy` (`GOOGLE_GEMINI_BASE_URL` + ephemeral `GEMINI_API_KEY` + `modelProvider: "gemini"`). |

### 5.2 Clean Subprocess Environment Sanitization (`buildAntigravitySubprocessEnv`)

When spawning `agy acp` in isolated or API-key mode, OpenAgents strips all 19 ambient variables that could leak across accounts or trigger unwanted side effects, then injects only explicit session overrides:

- **Always set:**
  - `SSH_CONNECTION = "1"` (prevents `agy` from calling macOS `open` / `xdg-open` on its own)
  - `GIT_TERMINAL_PROMPT = "0"`
  - `AGY_CLI_DISABLE_AUTO_UPDATE = "1"`
  - `NO_COLOR = "1"`
- **Stripped unless explicitly configured for the active `authMode`:**
  - `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GEMINI_BASE_URL`, `GOOGLE_GENAI_USE_VERTEXAI`, `GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_QUOTA_PROJECT`, `GOOGLE_CLOUD_LOCATION`, `AGY_ADC_AUTH`, `AGY_LLM_GATEWAY_URL`, `AGY_LLM_GATEWAY_PROXY_URL`, `AGY_LLM_GATEWAY_MODELS`, `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, `ANTIGRAVITY_CONVERSATION_ID`, `ANTIGRAVITY_PROJECT_ID`, `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SSE_PORT`.
- **Profile Mode (`shared` vs `isolated`):**
  - `"shared"` *(default on Desktop when `authMode === "oauth_personal"` or `"oauth_business"`)*: Uses the user's native `~/.gemini` directory with `--app-data-dir antigravity-acp` so existing `agy` logins, skills (`~/.gemini/config/`), plugins, and past sessions (`session/list`) work immediately out of the box with zero double sign-in.
  - `"isolated"` *(optional multi-account on Desktop, **mandatory** in Cloud Sandboxes and for `authMode === "api_key"`)*: Sets `GEMINI_HOME = <isolatedDir>`, `--gemini-dir <isolatedDir>`, `--app-data-dir antigravity-acp`, and `AGY_ACP_FORCE_FILE_STORAGE = "1"`, writing `<isolatedDir>/antigravity-cli/settings.json` (`0600`) with `{ "modelProvider": "gemini" }` (for API key) or `{ "gcp": { "project": "...", "location": "..." } }` (for Enterprise/Vertex) so OpenAgents never mutates the user's `~/.gemini/antigravity-cli/settings.json`.

### 5.3 Local Interactive Google Sign-In State Machine (`runAntigravityOAuthLogin`)

1. Electron main spawns `agy acp --login` (with `--gemini-dir` / `--app-data-dir` matching the profile and `SSH_CONNECTION=1`).
2. Reads stdout/stderr lines (bounded 30s startup timeout) to extract the `https://accounts.google.com/o/oauth2/...` authorization URL and expected OAuth `state` parameter.
3. Validates the URL origin (`https://accounts.google.com`) and opens it in the user's default browser via `shell.openExternal(authorizeUrl)`.
4. If `agy acp --login` binds its own loopback callback listener and completes automatically in the browser, the process exits `0`; OpenAgents immediately runs an ACP `initialize` + `session/new` probe to read `_meta.antigravity.tier` and `configOptions` (`availableModels`).
5. If running over SSH/headless or loopback redirect is blocked by a firewall, the Settings UI displays an inline **Paste authorization code or redirect URL** input, validates it with `validateOAuthCallbackUrl(..., { allowRawCode: true })`, writes the code + `\n` to the waiting `agy acp --login` stdin pipe, awaits exit `0`, and refreshes status.

### 5.4 Lazy `-32000` API-Key Authentication & Sanctioned Quota Probing (`agy usage --json`)

1. **Lazy `-32000` `authenticate` Retry (`openAntigravityAcpSession`):**
   - On session open (`session/resume` → `session/load` → `session/new`), OpenAgents attempts the session RPC directly first.
   - If `agy acp` rejects with JSON-RPC `-32000` (`Authentication required`) and `authMode === "api_key"` (with `GEMINI_API_KEY` present in the subprocess environment), OpenAgents calls `client.authenticate({ methodId: "gemini-api-key" })` (or `"agent-platform"` when `authMode === "vertex_adc"`) and immediately retries opening the session. Combined with stripping ambient `GEMINI_API_KEY` in `oauth_personal` / `oauth_business` modes, this guarantees shell exports never hijack Google OAuth sessions while allowing zero-config API-key sessions without touching global `~/.gemini` settings.
2. **Sanctioned Subscription Quota Probing (`readAntigravityUsageQuota`):**
   - Executed **only** when `authMode` is `"oauth_personal"` or `"oauth_business"` (skipped whenever `GEMINI_API_KEY` or `AGY_ADC_AUTH` is active), cached with a **5-minute TTL (`300_000 ms`)**, and refreshed asynchronously on turn settlement (`30s` subprocess timeout, `SSH_CONNECTION=1`):
     ```sh
     <antigravityBinary> usage --json
     ```
   - Parses `command.data.groups[]` (`name: "gemini" | "claude"`, `buckets[]: { name, window: "5h" | "weekly", remaining_fraction, reset_time, disabled }`) into normalized quota windows (`usedPercent = Math.round((1 - remaining_fraction) * 100)`, `windowDurationMins = 300 | 10080`, `resetsAtMs = Date.parse(reset_time)`), matched to the active session model family.
   - Validates `_meta.antigravity.tier` (`{ id, name, upgradeUri }`) from ACP session responses, keeping `upgradeUri` **only** when its URL uses `https:` on `*.google.com` or `*.google`.

---

## 6. Plane A Specification: Desktop External Agent Delegate (`AntigravityDelegateManager`)

### 6.1 Types & Configuration (`packages/agent/src/delegates/antigravityDelegateTypes.ts`)

```ts
export const ANTIGRAVITY_DELEGATE_SUBAGENT_PREFIX = "ext_agy_"
export const ANTIGRAVITY_DELEGATE_PERMISSION_PREFIX = "extperm_agy_"
export const ANTIGRAVITY_DELEGATE_API_KEY_SECRET_NAME = "antigravity_delegate.apiKey"
export const ANTIGRAVITY_DELEGATE_TOOL_NAME = "delegate_antigravity"
export const ANTIGRAVITY_DELEGATE_RUNTIME_TAG = "antigravity-acp"
export const MIN_ANTIGRAVITY_ACP_VERSION = "1.5.10"

export type AntigravityAuthMode =
  | "oauth_personal"
  | "oauth_business"
  | "vertex_adc"
  | "api_key"

export type AntigravityProfileMode = "shared" | "isolated"
export type AntigravityExecutionMode = "default" | "accept-edits" | "auto" | "plan"
export type AntigravityEffortLevel = "low" | "medium" | "high" | "xhigh" | "max"

export interface AntigravityDiscoveredModel {
  readonly id: string
  readonly label: string
  readonly supportedEfforts: ReadonlyArray<AntigravityEffortLevel>
  readonly defaultEffort?: AntigravityEffortLevel | undefined
}

export interface AntigravityQuotaBucket {
  readonly modelGroup: string           // e.g. "gemini" | "claude"
  readonly window: "5h" | "weekly"
  readonly windowDurationMins: 300 | 10080
  readonly usedPercent: number          // 0..100
  readonly resetsAtMs: number | null
  readonly disabled: boolean
}

export interface AntigravityDelegateConfig {
  readonly enabled: boolean
  readonly binaryPath: string
  readonly authMode: AntigravityAuthMode
  readonly profileMode: AntigravityProfileMode
  readonly model: string
  readonly effort: AntigravityEffortLevel | ""
  readonly executionMode: AntigravityExecutionMode
  readonly enableSandbox: boolean
  readonly gcpProject: string
  readonly gcpLocation: string
  readonly shareMcpServers: boolean
  readonly worktreeByDefault: boolean
  readonly autoResumeAfterUsageLimit: boolean
  readonly disableTelemetry: boolean
}

export interface AntigravityDelegateStatus {
  readonly enabled: boolean
  readonly installed: boolean
  readonly configured: boolean
  readonly ready: boolean
  readonly binaryPath: string | null
  readonly binarySource: "custom" | "managed" | "system" | null
  readonly detectedVersion: string | null
  readonly latestAvailableVersion: string | null
  readonly minVersionMet: boolean
  readonly authMode: AntigravityAuthMode
  readonly profileMode: AntigravityProfileMode
  readonly hasApiKey: boolean
  readonly tierName: string | null
  readonly tierId: string | null
  readonly tierUpgradeUri: string | null
  readonly quotaBuckets: ReadonlyArray<AntigravityQuotaBucket>
  readonly availableModels: ReadonlyArray<AntigravityDiscoveredModel>
  readonly availableModes: ReadonlyArray<AntigravityExecutionMode>
  readonly activeRuns: number
  readonly installInProgress: boolean
  readonly loginInProgress: boolean
  readonly error: string | null
  readonly checkedAtMs: number
}
```

### 6.2 `AntigravityDelegateManager` Lifecycle & ACP Wire Mapping

`packages/agent/src/delegates/antigravityDelegateManager.ts` implements `ExternalSubagentAdapter` using `@openagentsinc/effect-acp` (`makeAcpStdioTransport` + `makeAcpClient`):

1. **Process Supervision (Warm Router Per Profile/Config):**
   - Spawns `agy acp --stdio --process-per-session --disable-telemetry` (plus `--sandbox` when `enableSandbox` is true).
   - Because `--process-per-session` runs `agy`'s built-in front router that spawns an isolated `agy acp --worker` child per ACP session, a single warm front router can multiplex concurrent delegated subagent runs (`ext_agy_*`) safely while isolating per-session `cwd` (including distinct git worktrees) and HTTP MCP servers!
   - Crash recovery: If the front router exits unexpectedly, active runs settle cleanly with diagnostic stderr (redacted via `redactProviderSecrets`), and the next `runTask` spawns a fresh router (capped at 3 automatic restarts per 10 minutes with jittered backoff; non-retriable `SIGILL` / invalid flag exits fail fast).

2. **Session Creation & Resume (`runTask`):**
   - Optional git worktree creation reuses the shared `createGitWorktree` helper (`<repo>-wt-<slug>`).
   - Calls `client.session.new` (or `client.session.resume` when resuming an existing `ext_agy_*` run via `sessionId` or `sendMessage`):
     ```json
     {
       "cwd": "<effectiveCwd>",
       "additionalDirectories": ["<multiRepoSiblingDirs>"],
       "mcpServers": ["<enabledOpenAgentsMcpServers>"],
       "_meta": {
         "antigravity": {
           "systemPrompt": {
             "append": "<OpenAgents worktree & repo hygiene instructions>"
           }
         }
       }
     }
     ```
   - Applies `model`, `mode` (`default` | `accept-edits` | `auto` | `plan`), and `thought_level` (`effort`) via `client.session.setConfigOption` (falling back to `setMode` / `setModel` if a specific config option ID is absent, and clamping `effort` against the model's advertised `configOptions` choices so unsupported combinations like `--effort` on `Orchestrator` are never sent).

3. **Streaming `session/update` Projection into Subagent Drawer:**

   | ACP `session/update` Variant | `AntigravityDelegateManager` Projection |
   |---|---|
   | `agent_thought_chunk` | Appends reasoning text via `emitActivity(run, { kind: "thought", text })`; sets `currentAction = "Thinking…"`. |
   | `agent_message_chunk` | Appends assistant reply via `emitActivity(run, { kind: "reply", text })`; sets `currentAction = "Responding…"`. |
   | `tool_call` (`kind: "read" \| "search"`) | Increments `toolCount`; emits `{ kind: "view", id: toolCallId, path, found: true }` preserving real tool title (`read_file`, `grep_search`, etc.). |
   | `tool_call` (`kind: "edit" \| "delete" \| "move" \| "execute" \| "fetch"`) | Increments `toolCount`; truncates long command heads UTF-8-safely (preserving command head + `...`); emits `{ kind: "ask", id: toolCallId, command, filePath }`. |
   | `tool_call_update` (`in_progress`) | Updates `currentAction` and streams incremental terminal/tool output preview. |
   | `tool_call_update` (`completed` \| `failed` \| `cancelled`) | Emits `{ kind: "command", id: toolCallId, command, exit, output }` and extracts `content[]` blocks of `type: "diff"` (`{ path, oldText, newText }`) and `type: "image"` so the Subagent Drawer and Review Pane render exact file diffs and generated images. |
   | `plan` | Updates `run.planSteps` and sets `currentAction = "Plan: <activeStepTitle>"`. |
   | `usage_update` | Updates `run.contextUsedTokens` / `run.contextWindowSize` (`v1.5.8+`). |
   | Out-of-turn background wakeups (`v1.5.10+`) | When `agy` spawns background tasks or internal subagents, holds the run open (`maxHoldMs = 30 * 60_000`, `usageSettleMs = 1_500`) until background wakeups settle or the user stops the run. |

   - **Token Accounting & Multi-Prompt Steer Counter (`promptsInFlight`):** `promptResult.usage.outputTokens` and `promptResult.usage.thoughtTokens` are tracked separately (never double-adding `thoughtTokens` into `outputTokens`). When mid-turn steering dispatches concurrent `session/prompt` RPCs, an in-flight counter (`promptsInFlight`) prevents premature turn settlement until the **final** in-flight prompt resolves, summing `usage` deltas across steered legs.
   - **Byte-Level Stdout Sanitizer & Unknown-`sessionUpdate` Guard:** `makeAcpStdioTransport` ignores non-JSON stdout diagnostic lines (lines not starting with `{`) and gracefully skips unknown `session/update` discriminators before schema decoding so Google's ~1.4-day `agy` release velocity never crashes active sessions when new update variants ship.
   - **Tool Output, Title & `invoke_subagent` Normalization:**
     - Strips `agy`'s execution metadata headers from tool outputs before rendering or storing: `/^Created At: [^\n]*\nCompleted At: [^\n]*\n/` and `/^Command exited with code 0\.\n\nCommand output:\n/`.
     - Unwraps `"run mcp_<server>_"` tool title prefixes and normalizes `invoke_subagent` (`{ Prompt, Role, TypeName }`) into OpenAgents' canonical subagent task representation (`{ prompt, description, subagent_type }`).
   - **Client `fs/*` Snapshot Diff Caching & 60s `configOptions` Cache:** Bridges `fs/read_text_file` (`256 KiB` cap, strictly path-checked against `effectiveCwd` + `additionalDirectories`) and `fs/write_text_file` while caching prior read snapshots so `Edit`/`Write` tool cards synthesize `oldText → newText` diffs even when a tool omits an explicit `type: "diff"` content block. Caches per-model `configOptions` for `60s` and computes a `launchFingerprint` over `[env, unsetEnvKeys, binaryPath, args]` to reopen idle sessions cleanly when settings change.
   - **Soft Quota Exhaustion Detection on `end_turn` & Optional Auto-Resume (`autoResumeAfterUsageLimit`):**
     - Even when `agy acp` finishes a turn with `stopReason: "end_turn"`, `AntigravityDelegateManager` and `classifyProviderUsageLimit` test single-line assistant notices (`<= 2048` chars) against:
       ```ts
       const AGY_QUOTA_HEAD_RE = /^\u26A0\uFE0F? (?:Individual quota reached|You have exhausted your (?:quota|capacity) on this model)\b/u
       const AGY_QUOTA_RESET_RE = /\b(?:resets|retry) in\s+((?:\d+\s*[dhms]\s*)+)/i
       ```
     - On match, OpenAgents marks the turn as rate-limited (`usageLimitStop` with parsed `resetsAtMs`), holds any queued follow-up messages (`holdsQueueForUsageLimit`), refreshes `agy usage --json`, and — when `autoResumeAfterUsageLimit` is enabled — schedules a wakeup timer for `resetsAtMs` that resumes the session with `"Continue from where you left off. Your previous turn stopped because the usage limit was reached; it has reset."`

4. **Interactive Approvals (`session/request_permission`) & Dual Question Synthesis (`elicitation/create`):**
   - `session/request_permission`: Emits `permission_asked` with `id = "extperm_agy_<seq>"`, `action = "antigravity:<toolTitle>"`, `resources = [locations[0].path ?? command]`, and prepends `_meta.agy.security.warning` when present. Notice that in `auto` mode, `agy`'s internal reviewer auto-approves safe sandboxed commands and escalates only risky/out-of-sandbox actions over `session/request_permission` — OpenAgents surfaces those escalations faithfully as interactive approval cards.
   - `replyPermission(requestId, decision)`: Maps `"once"` → `allow_once`, `"always"` → `allow_always`, `"reject"` → `reject_once` (`{ outcome: { outcome: "selected", optionId } }`).
   - **Dual Interactive Question Synthesis (`elicitation/create` + multi-allow `request_permission`):** Converts both standard ACP `elicitation/create` JSON-Schema forms (and `toolCallId.startsWith("interaction_")`) **and** `session/request_permission` payloads containing `>= 2` allow options with `0` reject options into structured interactive Question cards so users can answer `ask_question` prompts from Desktop, Web, or paired iOS.

5. **Mid-Turn Steering & Clean Cancellation:**
   - **Mid-Turn Steer (`sendMessage` while `status === "running"`):** Unlike `ClaudeDelegateManager` (which rejects `sendMessage` while running), `AntigravityDelegateManager.sendMessage` dispatches a steering `client.session.prompt` onto the active `acpSessionId` (`agy >= 1.5.0` natively steers the active turn!), appending a `{ kind: "said", text }` marker in the subagent activity log. When `status !== "running"`, `sendMessage` resumes the session via `runTask({ sessionId: run.id, prompt: text })`.
   - **Cancellation (`stop`):** Sends `client.session.cancel({ sessionId })` followed by `client.session.close({ sessionId })` (`v1.5.10+` kills all spawned `agy` subagents and background tasks), rejects any pending permissions as `{ outcome: { outcome: "cancelled" } }`, and marks `status = "stopped"`.

### 6.3 Unified `external_agents` Dynamic Namespace & Composer Triggers

1. **Unified Dynamic Namespace (`packages/agent/src/delegates/externalDelegatesNamespace.ts`):**
   - Replaces single-adapter ownership in `syncClaudeDelegateDynamicNamespace` with:
     ```ts
     export async function syncExternalAgentDelegatesNamespace(
       engine: DynamicNamespaceHost,
       adapters: {
         readonly claude?: ClaudeDelegateManager | undefined
         readonly antigravity?: AntigravityDelegateManager | undefined
       }
     ): Promise<ReadonlyArray<string>>
     ```
   - Dynamically registers `external_agents` containing `[...(claudeEnabled ? [delegate_claude] : []), ...(agyEnabled ? [delegate_antigravity] : [])]`. When both are enabled, OpenAgents' coordinator can invoke `delegate_claude` and `delegate_antigravity` in parallel (each in its own git worktree) to cross-check implementations or reviews!

2. **Generalized Composer Triggers (`packages/shared/src/composer-delegates.ts`):**
   - `ExternalDelegateId = "claude" | "antigravity"`.
   - Direct slash & leading-mention commands for Antigravity:
     - `/agy [flags] <task>` and `/antigravity [flags] <task>`
     - `/delegate agy [flags] <task>` and `/delegate antigravity [flags] <task>`
     - `@agy [flags] <task>` and `@antigravity [flags] <task>`
   - Inline mid-sentence `@agy` / `@antigravity` mentions pass the prompt to OpenAgents' main turn with an explicit hint to invoke `external_agents.delegate_antigravity`.
   - Supported inline flags: `--worktree[=<branch>]`, `--no-worktree`, `--model[=]<slug>`, `--effort[=]<low|medium|high|xhigh|max>`, `--plan`, `--auto`, `--accept-edits`.

---

## 7. Plane B Specification: Primary Session Runtime (Local Desktop, Paired Mobile & Cloud Workspaces)

In addition to subagent delegation, users can select **Google Antigravity** as the **primary agent runtime** for an entire conversation — both locally and in the cloud.

```mermaid
sequenceDiagram
    participant User as User (Desktop / Web / iOS)
    participant Hub as SessionHub / DesktopRuntime
    participant Proxy as LoopbackProviderProxy (Cloud RAM)
    participant Agy as agy acp --process-per-session
    participant Google as Gemini API / Cloud Code / Vertex

    User->>Hub: Start session (runtime: "antigravity-acp", model, effort, mode)
    alt Local Workspace (Desktop / Paired Mac)
        Hub->>Agy: Spawn with shared ~/.gemini or isolated profile
        Hub->>Agy: initialize(v1/v2) + session/new(cwd, mcpServers)
        Agy-->>Hub: sessionId + configOptions + _meta.antigravity.tier
    else Cloud Workspace (Sandbox)
        Hub->>Proxy: Register session proxy token (oa_lbp_*)
        Hub->>Agy: Spawn with 0700 GEMINI_HOME (modelProvider:"gemini") + GOOGLE_GEMINI_BASE_URL
        Hub->>Agy: initialize(v1/v2) + authenticate("gemini-api-key") + session/new(cwd, mcpServers)
        Agy-->>Hub: sessionId + configOptions
    end
    Hub->>Agy: session/set_config_option(model, mode, thought_level)
    User->>Hub: Submit prompt (+ images / @file chips)
    Hub->>Agy: session/prompt(text + image + embeddedContext)
    Agy->>Google: Streaming inference (via Proxy in Cloud, direct in Local)
    Agy-->>Hub: session/update (thoughts, text, tool_call, diff, plan, usage_update)
    opt Tool Approval or ask_question
        Agy->>Hub: session/request_permission or elicitation/create
        Hub->>User: Render Approval / Question Card (Desktop, Web, or Paired iOS)
        User->>Hub: Approve / Answer / Toggle Plan Mode
        Hub-->>Agy: JSON-RPC Response
    end
    Agy-->>Hub: Prompt Result (stopReason, usage)
```

### 7.1 Cloud Sandbox `antigravity-acp` Driver Upgrades (`apps/web/src/sandbox/provider-drivers.ts`)

1. **Launch Command, HTTP MCP Capability Override & Isolation:**
   - Default command: `(process.env["OA_ANTIGRAVITY_BIN"] ?? "agy").trim()` with args `["acp", "--stdio", "--process-per-session", "--disable-telemetry", "--sandbox"]`.
   - Applies **`capabilityOverrides: { httpMcp: true }`** when `--process-per-session` is active because `agy` `1.5.22` omits `mcpCapabilities.http: true` from `initialize` even though `--process-per-session` connects to HTTP MCP servers passed in `session/{new,load,resume}`.
   - `Dockerfile.sandbox` installs the pinned SHA-512-verified `linux_amd64` / `linux_arm64` `antigravity` binary (`>= 1.5.22`) at `/usr/local/bin/antigravity` with `/usr/local/bin/agy -> antigravity` symlink (`0555` read-only).
2. **Zero-Secret Cloud Credential Wiring & Lazy `-32000` Handshake:**
   - Creates a per-session `0700` directory `<tmpDir>/oa-agy-home-<rand>/` (`tempAgyHomeDir`, cleaned up on `dispose()` / process exit) and sets `GEMINI_HOME = tempAgyHomeDir`, `--gemini-dir <tempAgyHomeDir>`, `--app-data-dir antigravity-acp`, and `AGY_ACP_FORCE_FILE_STORAGE = "1"`.
   - **When `authKind === "api_key"` (or `managed_credits` routed via Google proxy):**
     - Writes `<tempAgyHomeDir>/antigravity-cli/settings.json` (`0600`): `{ "modelProvider": "gemini", "showTips": false, "showFeedbackSurvey": false }`.
     - Sets `GOOGLE_GEMINI_BASE_URL = "${loopbackBaseUrl}/local/providers/google"` and `GEMINI_API_KEY = input.providerProxySecret`.
     - Executes `client.authenticate({ methodId: "gemini-api-key" }, { timeoutMs: rpcTimeoutMs })` (and retains lazy `-32000` retry on `session/{resume,load,new}`).
   - **When `authKind === "vertex_adc"`:**
     - Writes `<tempAgyHomeDir>/antigravity-cli/settings.json` (`0600`): `{ "gcp": { "project": gcpProject, "location": gcpLocation } }`, sets `AGY_ADC_AUTH = "true"`, and calls `client.authenticate({ methodId: "agent-platform" })`.
3. **Model, Effort & Execution Mode Synchronization:**
   - Maps OpenAgents `ProviderPermissionMode` → `agy acp` `modeId`:
     - `"default"` → `"default"`
     - `"auto-accept-edits"` → `"accept-edits"`
     - `"plan"` → `"plan"`
     - `"auto"` → `"auto"` (automatically falling back to `"accept-edits"` if `"auto"` is absent from `sessionRes.modes` on Enterprise/sandboxless hosts)
     - `"bypass"` (when `!input.gated`) → spawns with `--dangerously-skip-permissions` + `"auto"`.
   - Applies `model` (`stripProviderModelPrefix(input.model)`), `mode`, and `thought_level` (`input.effort`) via `client.session.setConfigOption` before dispatching `session/prompt`, caching applied values so subsequent turns only send RPCs when changed.
4. **Multimodal Prompts & Activity-Aware Turn Timeouts:**
   - Encodes attached images (`{ type: "image", mimeType, data }`) and `@file` context chips (`{ type: "resource", resource: { uri: "file://...", text } }` when `embeddedContext` is advertised) alongside `{ type: "text", text }` in `session/prompt`.
   - Separates `controlRpcTimeoutMs` (`15_000 ms` for `initialize`, `authenticate`, `session/new`, `session/set_*`) from `promptIdleTimeoutMs` (`30 * 60_000 ms` wall cap with liveness resets on every `session/update` notification, suspended while awaiting user approval or elicitation).
5. **Rich `CanonicalCloudEventInput` Normalization (`packages/shared/src/provider-adapter-core.ts` & `apps/web/src/acp/`):**
   - `session/update` `plan` → emits structured plan update so Web, Desktop, and iOS render the interactive Plan Card.
   - `elicitation/create` → emits `CC_EV_APPROVAL` with `question: true` and `options[]` so user answers round-trip through `SandboxDriverHandle.approve({ ticket, answer, option, why })` back into the ACP `elicitation/create` JSON-RPC response!
   - `available_commands_update` & `session_info_update` → updates session slash-command completions and auto-generated conversation title.

### 7.2 Centralized Local MCP Management Across Agents

Matching and extending Conductor `0.103.0`'s local MCP management:
- OpenAgents Desktop already manages MCP servers via `ideMcpStatus` / `ideMcpToggle` (`apps/desktop/src/main/ipc/session.ts`).
- Add per-repository MCP enable/disable overrides persisted in SQLite (`repo_mcp_overrides` keyed by `(canonicalRepoRoot, serverName)`).
- Whenever `AntigravityDelegateManager` or a local Primary Antigravity Runtime opens a session (`session/new` or `session/load`) in `cwd`:
  1. Resolves all OpenAgents MCP servers enabled for `cwd` (`stdio` and `http`).
  2. Converts them to ACP `AcpMcpServer` declarations (filtering out any duplicate server names already present in `~/.gemini/config/mcp_config.json` when running in `"shared"` profile mode so tools are never registered twice).
  3. Passes them in `session/new.mcpServers` (supported cleanly because `agy acp` is spawned with `--process-per-session`).

### 7.3 Non-Disruptive Updates & Session Survival Across Restarts

1. **Streaming Background App Unpack (`apps/desktop/src/main/updater.ts`):**
   - Download & stage Desktop updates in the background; `applyUpdate` already checks `!rt.engine.isTurnActive()` and is extended to also check `rt.claudeDelegate.getActiveRunCount() === 0 && rt.antigravityDelegate.getActiveRunCount() === 0` (prompting with a non-destructive banner when local agents are mid-turn).
2. **Persistent Session Mapping & Instant `session/resume` Reattachment:**
   - Persist `(conversationId, runtimeId, agySessionId, cwd, model, effort, executionMode)` in `desktop.db` (`external_sessions` table).
   - Because `agy` persists full native session state on disk (`~/.gemini/antigravity-acp/brain/<agySessionId>`), quitting and restarting OpenAgents Desktop — or applying an update — immediately reattaches existing conversations on the next message or view via `client.session.resume({ sessionId: agySessionId, cwd })` in `< 200 ms` without replaying megabytes of recall text.
   - For long-running background tasks that must literally keep executing *while* the Electron UI restarts, Phase 5 optionally routes Desktop's stdio pipe through the resident `~/.openagents/bin/openagents-host` local daemon socket so worker processes are parented to the daemon rather than the Electron GUI process.

### 7.4 Paired Mobile (iOS) Controls for Paired Mac Antigravity Chats

Because `SessionHub` + `DesktopHostHub` project `antigravity-acp` sessions over the canonical `openagents.chat.event.v2` wire protocol:
- From the OpenAgents iOS app (`apps/ios/`), a user viewing a paired Mac session running Antigravity can:
  1. **Approve or request changes on an Antigravity Implementation Plan** (`plan` card + `artifactReviewPolicy` approval).
  2. **Answer Antigravity's `ask_question` prompts** (`elicitation/create` choices or free-text reply).
  3. **Toggle Plan Mode (`plan` ↔ `auto` / `accept-edits` / `default`)** mid-conversation (`session/set_mode`), immediately reflected on both iOS and Mac.

---

## 8. Shared Contracts, Capability Matrix & Control-Plane Updates

### 8.1 `packages/shared/src/provider-adapter-core.ts`
Update `PROVIDER_HARNESS_CAPABILITIES["antigravity-acp"]` to reflect verified `agy >= 1.5.10` capabilities:
```ts
"antigravity-acp": {
  nativeFork: false,
  nativeRollback: false,
  midTurnSteer: true,
  planCard: true,
  permissionModes: ["default", "auto-accept-edits", "plan", "auto", "bypass"],
  supportsCloud: true,
  supportsLocal: true
}
```

### 8.2 `packages/shared/src/agent-runtimes.ts`, `RuntimeHealthProbe.ts`, & `RuntimesControlPlane.ts`
- **`KNOWN_AGENT_EXTENSIONS["antigravity-acp"]`:**
  - `id: "antigravity-acp"`, `displayName: "Google Antigravity"`, `defaultCommand: "agy"`, `defaultArgs: ["acp", "--stdio", "--process-per-session", "--disable-telemetry"]`, `supportsMultiInstance: true`.
- **`BUILTIN_RUNTIME_PRESETS`:**
  - Add `"antigravity"` preset (`name: "Google Antigravity (Local ACP)"`, `kind: "acp_local"`, `hostScope: "desktop"`, `defaultTransportConfig: { kind: "acp_stdio", command: "agy", args: ["acp", "--stdio", "--process-per-session", "--disable-telemetry"] }`).
- **`KNOWN_PROBE_CLIS` (`apps/web/src/server/RuntimeHealthProbe.ts`):**
  - Add `{ id: "antigravity", command: "agy", registryAgentId: "antigravity-acp", presetId: "antigravity" }` and include `~/.openagents/runtimes/antigravity` + `~/.gemini/bin` in `findExecutableOnPath`.
- **`DEFAULT_AUTH_META_BY_RUNTIME` (`apps/web/src/mcp/RuntimesControlPlane.ts`):**
  - Add `"antigravity-acp"` and `"antigravity"` with `envKeys: ["GEMINI_API_KEY"]`, `terminalCommand: "agy"`, `terminalArgs: ["acp", "--login"]`, `docsUrl: "https://antigravity.google/docs/cli/reference"`.

### 8.3 Electron Desktop Prefs & IPC Methods (`apps/desktop/` & `packages/shared/src/electron-bridge.ts`)

Add to `DesktopPrefs` (`apps/desktop/src/main/storage.ts`):
```ts
readonly antigravityDelegateEnabled: boolean            // default: false
readonly antigravityBinaryPath: string                  // default: ""
readonly antigravityAuthMode: AntigravityAuthMode       // default: "oauth_personal"
readonly antigravityProfileMode: AntigravityProfileMode // default: "shared"
readonly antigravityModel: string                       // default: "" (uses agy server default, e.g. gemini-4-neon)
readonly antigravityEffort: AntigravityEffortLevel | "" // default: "" (uses model default)
readonly antigravityExecutionMode: AntigravityExecutionMode // default: "auto"
readonly antigravityEnableSandbox: boolean              // default: true
readonly antigravityGcpProject: string                  // default: ""
readonly antigravityGcpLocation: string                 // default: "global"
readonly antigravityShareMcpServers: boolean            // default: true
readonly antigravityWorktreeByDefault: boolean          // default: false
readonly antigravityAutoResumeAfterLimit: boolean       // default: false
```

Add to `DesktopProviderIdeMethod` (`packages/shared/src/electron-bridge.ts` & `apps/desktop/src/main/ipc/providers.ts`):
- `delegateAntigravityGetStatus`
- `delegateAntigravityInstallOrUpdate` (downloads/updates managed `agy` with `ide` event progress pushes `{ kind: "antigravity_install_progress", ... }`)
- `delegateAntigravityLogin` (starts `SSH_CONNECTION=1 agy acp --login`, opens browser on `accounts.google.com`, returns `{ status, awaitingCodePaste, authorizeUrl }`)
- `delegateAntigravitySubmitAuthCode` (validates & submits pasted callback URL / code to pending login process)
- `delegateAntigravityLogout` (runs ACP `logout` on isolated/shared profile)
- `delegateAntigravitySetConfig` (persists prefs, syncs `external_agents` dynamic namespace, pushes updated `antigravityDelegateStatus`)
- `delegateAntigravitySetApiKey` / `delegateAntigravityClearApiKey` (manages `antigravity_delegate.apiKey` in `safeStorage`)
- `delegateAntigravityTest` (runs live ACP `initialize` + `session/new` + `session/close` probe with 12s timeout)

---

## 9. UI / UX Specification (`@effect/ui`)

### 9.1 Settings → Antigravity (`apps/web/src/client/app/views/settingsPaneView.ts` & `SettingsPage.ts`)

1. **Desktop Settings Card (`data-testid="app-settings-antigravity"`):**
   - **Header:** Title **Google Antigravity**, live status pill (`Ready · v1.5.22`, `Update to v1.5.22`, `Sign-in required`, `Not installed`, `Installing 64%…`, or `Disabled`), plan tier badge when authenticated (`Google AI Pro`, `Google AI Ultra`, `Gemini Enterprise`, with validated `https://*.google.com` upgrade link if present), live `5h` & `weekly` quota meters (`agy usage --json` in Google OAuth mode), and master enable `Switch`.
   - **Row 1 — CLI Binary & 1-Click Installer:**
     - When `agy` is not found or `< 1.5.10`: prominent primary **Install Antigravity CLI** button (with SHA-512 verified progress bar) plus collapsible custom binary path override input.
     - When installed: displays resolved binary path + version (`~/.openagents/runtimes/antigravity/1.5.22/agy · v1.5.22`) and an **Update CLI** button whenever `latestAvailableVersion > detectedVersion`.
   - **Row 2 — Authentication Selector:**
     - Segmented buttons: `Google Account` (`oauth_personal`) · `Gemini Enterprise` (`oauth_business`) · `Vertex AI (ADC)` (`vertex_adc`) · `API Key` (`api_key`).
     - In `Google Account` / `Gemini Enterprise` mode: **Sign in with Google** button (plus inline code-paste input fallback if loopback callback is blocked, and **Sign out** button when signed in) + profile toggle (`Share ~/.gemini login & skills` vs `Isolated OpenAgents profile`).
     - In `Gemini Enterprise` / `Vertex AI` mode: `GCP Project ID` and `Location` (`global` | `us` | `eu`) inputs.
     - In `API Key` mode: password input (`AIza...`), **Save Key** / **Clear**, and helper link to `https://aistudio.google.com/app/api-keys`.
   - **Row 3 — Model, Effort & Execution Mode Defaults:**
     - **Model dropdown:** Populated dynamically from `status.availableModels` (`Server default`, `Gemini 4 Neon`, `Gemini 4 Carbon`, `Gemini 4 Hydrogen`, `Orchestrator`, `Gemini 3.8 Flash`, `Claude Sonnet 5.5`, etc.).
     - **Effort dropdown:** Filtered dynamically by the selected model's `supportedEfforts` (`Model default`, `Low`, `Medium`, `High`, `Extra High`, `Max`; disabled automatically when `Orchestrator` is selected).
     - **Execution Mode buttons:** `Auto` (`auto`, hidden if unavailable on Enterprise) · `Accept edits` (`accept-edits`) · `Ask` (`default`) · `Plan` (`plan`).
   - **Row 4 — Workspace, Sandbox & MCP Toggles + Test:**
     - `Run terminal commands in OS sandbox` (`enableSandbox`, default ON)
     - `Share enabled OpenAgents MCP servers with Antigravity` (`shareMcpServers`, default ON)
     - `Isolate delegated edits in a git worktree by default` (`worktreeByDefault`, default OFF)
     - `Automatically continue turns after quota reset` (`autoResumeAfterUsageLimit`, default OFF)
     - **Test Connection** button (`delegateAntigravityTest`).

2. **Cloud Web Settings (*Settings → Providers / Connected Runtimes*):**
   - Clicking **Connect Google Antigravity (Cloud)** presents a zero-secret setup card accepting a **Gemini API Key** (or 1Password `op://` reference) or **Vertex AI Project + Region**, saving a `ProviderAccountPublic` (`provider: "google"`, `executionScope: "cloud_and_local"`) bound to an `antigravity-acp` runtime record.

### 9.2 Composer, Thread Controls & Subagent Drawer (`OAComposer.ts`, `mainShellView.ts`)

- **Primary Runtime / Agent Selector:** Users can start a thread on `OpenAgents` (default) or `Antigravity` (when configured locally or in cloud). When a thread's active runtime is `Antigravity`, the composer's model picker, effort pill, and mode cycle (`Shift+Tab`: `Auto` → `Accept edits` → `Ask` → `Plan`) reflect live ACP `configOptions` and slash commands (`available_commands_update`, e.g. `/plan`, `/compact`, `/grill-me`, `/boost`, `/swarm`).
- **Delegate Mentions & Slash Commands:** When `antigravityDelegateEnabled` is true on Desktop, `/` and `@` popovers include `/agy` and `@agy` (`Delegate task to local Google Antigravity`).
- **Subagent Drawer & Diff Review:** `ext_agy_*` runs appear in the Subagent Drawer with a `Google Antigravity` runtime badge, live streaming thoughts, real tool kinds, inline file diffs, interactive approval/question banners, mid-turn message steering input, and context-window occupancy (`used / size` from `usage_update`).

---

## 10. Phased Implementation Plan & File-by-File Touch Map

### Phase 1 — Shared Contracts, Capability Matrix & Generalized Composer Delegates
- `packages/shared/src/provider-adapter-core.ts`: Enable `planCard: true` and `"plan"` in `PROVIDER_HARNESS_CAPABILITIES["antigravity-acp"]`; add `plan` and `elicitation/create` normalization in `createAcpNormalizer`.
- `packages/shared/src/agent-runtimes.ts`: Add `antigravity-acp` to `KNOWN_AGENT_EXTENSIONS` and `antigravity` to `BUILTIN_RUNTIME_PRESETS`.
- `packages/shared/src/composer-delegates.ts` & `packages/shared/src/composer.ts`: Generalize `ExternalDelegateId = "claude" | "antigravity"`, add `/agy`, `/antigravity`, `@agy`, `@antigravity`, and `--effort` / `--auto` flag parsing.
- `packages/shared/src/electron-bridge.ts`: Add `delegateAntigravity*` methods to `DesktopProviderIdeMethod`.
- `packages/shared/tests/composer-delegates.test.ts` & `provider-adapter-core.test.ts`: Unit tests for all new commands, flags, capabilities, and ACP normalizer events.

### Phase 2 — Managed `agy` Installer, Auth & `AntigravityDelegateManager` in `@openagentsinc/agent`
- `packages/agent/package.json`: Add `"@openagentsinc/effect-acp": "workspace:*"`.
- `packages/agent/src/delegates/antigravityDelegateTypes.ts`: Config, status, model, auth, and run outcome contracts.
- `packages/agent/src/delegates/antigravityInstaller.ts`: `resolveAntigravityBinaryPath`, SemVer `>= 1.5.10` check, streaming SHA-512 manifest installer, `.install.lock`, and PID lease GC.
- `packages/agent/src/delegates/antigravityAuth.ts`: `buildAntigravitySubprocessEnv` (`SSH_CONNECTION=1`, 19-key strip, `shared` vs `isolated` profile setup), `runAntigravityOAuthLogin` URL capture + code paste.
- `packages/agent/src/delegates/antigravityDelegateManager.ts`: Full `ExternalSubagentAdapter` over `@openagentsinc/effect-acp` (`agy acp --stdio --process-per-session`), streaming updates, structured diffs, permission & elicitation bridging, mid-turn steering, background wakeup hold, and worktree isolation.
- `packages/agent/src/delegates/externalDelegatesNamespace.ts` & `antigravityDelegatePlugin.ts`: Multi-adapter `external_agents` Tier-2 dynamic namespace sync (preserving `syncClaudeDelegateDynamicNamespace` compatibility).
- `packages/agent/src/index.ts`: Export all new Antigravity delegate APIs.
- `packages/agent/tests/antigravity-delegate.test.ts` & `antigravity-installer.test.ts`: Hermetic unit + mock ACP stdio server tests covering install, SHA-512 mismatch rejection, auth env sanitization, streaming, approvals, elicitation, steering, and namespace co-existence with Claude.

### Phase 3 — Electron Desktop Main Wiring, Per-Repo MCP Sharing & `@effect/ui` Settings/Composer
- `apps/desktop/src/main/storage.ts`: Add `antigravity*` prefs, `repo_mcp_overrides`, and `external_sessions` SQLite persistence.
- `apps/desktop/src/main/runtimeFactory.ts`, `desktopRuntime.ts`, `desktop.ts`: Instantiate `AntigravityDelegateManager`, register `[claudeDelegate, antigravityDelegate]` on `OpenAgentsEngine`, wire update-guard check, and call `syncExternalAgentDelegatesNamespace`.
- `apps/desktop/src/main/ipc/providers.ts`, `session.ts`, `desktopMessageRouter.ts`: Implement `delegateAntigravity*` IPC methods, include `antigravityDelegateStatus` in `ideGetState`, and route `delegateDirect` by `delegateId`.
- `packages/ui/src/ai/OAComposer.ts`, `apps/web/src/client/app/schemas.ts`, `mainShellView.ts`, `settingsPaneView.ts`, `workerCreditsAndProviderHandlers.ts`: Render *Settings → Google Antigravity* card, install progress, login flow, composer `/agy` & `@agy` triggers, and Subagent Drawer runtime badges/diffs.

### Phase 4 — Cloud Sandbox `antigravity-acp` Driver, Host Probing & Paired iOS Parity
- `apps/web/src/sandbox/provider-drivers.ts`: Add `--process-per-session --disable-telemetry`, isolated `0700` `GEMINI_HOME` + `modelProvider: "gemini"` + `client.authenticate(...)`, `setConfigOption` (`model`, `mode`, `thought_level`), multimodal `image`/`embeddedContext` prompt blocks, `elicitation/create` round-trip, and activity-aware prompt timeouts.
- `apps/web/src/server/RuntimeHealthProbe.ts` & `apps/web/src/mcp/RuntimesControlPlane.ts`: Add `agy` probing and `antigravity-acp` auth metadata.
- `apps/web/src/client/pages/SettingsPage.ts` & `ConnectedRuntimesSection.ts`: Add 1-click Cloud Antigravity (Gemini API key / Vertex) and Local Desktop Antigravity runtime setup cards.
- `apps/ios/`: Verify Plan approval, `ask_question` answer submission, and `plan` mode toggle over paired Mac `SessionHub` / `DesktopHostHub` sessions.

### Phase 5 — Non-Disruptive Session Persistence & Native `session/list` Import
- Reattach local `agySessionId` sessions across Desktop restarts/updates via `client.session.resume`.
- Optional browse/resume of existing local Antigravity conversations via ACP `session/list` + `session/load` (complementing the ATIF conversation importer in `docs/apps/2026-12-03-atif-conversation-importer-spec.md`).

---

## 11. Verification & Acceptance Criteria

Per `AGENTS.md`, compile checks and unit tests are necessary but never sufficient — implementation is complete only when all automated suites and live end-to-end flows pass:

1. **Automated Workspace Gates:**
   - `pnpm check:packages && pnpm test:packages` (including `@openagentsinc/shared`, `@openagentsinc/effect-acp`, `@openagentsinc/agent`, `@openagentsinc/ui`).
   - `pnpm --dir apps/desktop typecheck && pnpm --dir apps/desktop test`.
   - `pnpm --dir apps/web verify` (including `ProviderReplay.test.ts` with live-captured `agy v1.5.22` ACP fixtures covering `initialize`, `authenticate`, `session/new`, `set_config_option`, `tool_call_update` diffs, `plan`, `elicitation/create`, `usage_update`, and mid-turn `steer`).
   - `apps/desktop/build.sh` && `apps/ios/build.sh && apps/ios/check.sh`.

2. **Mandatory Live End-to-End Verification:**
   - **Desktop 1-Click Install & Local Auth E2E:** Launch packaged `/Applications/OpenAgents.app` (verified via `Contents/Info.plist`), open *Settings → Google Antigravity*, install/update `agy` (`>= 1.5.22`) with verified SHA-512, authenticate (testing both shared Google login and Gemini API key mode), click **Test Connection**, and confirm `Ready` badge + live model list (`Gemini 4 Neon`, `Carbon`, `Hydrogen`, `Orchestrator`, etc.) with **zero** unsolicited Chrome window hijacks during background probes.
   - **Desktop `/agy --worktree` & Coordinated Dual-Agent E2E:** Run `/agy --worktree Write a failing test and fix it` in Composer; verify live streaming thoughts, tool calls, inline file diffs, interactive `session/request_permission` approval card, mid-turn steering message, and `<delegated_agent_result runtime="antigravity-acp">` handoff note in the parent thread. Enable both Claude Code and Antigravity delegates and verify OpenAgents' coordinator sees and can invoke both `external_agents.delegate_claude` and `external_agents.delegate_antigravity` in the same session.
   - **Cloud Workspace Gemini API Key E2E:** Configure a Gemini API key in OpenAgents Web, start a Cloud Workspace session on `Google Antigravity`, execute a multi-step coding + MCP tool turn, and verify streaming output, diff rendering, and zero raw API key exposure inside child `process.env` or persisted Convex `turnEvents`.
   - **Restart Survival & Paired iOS Control E2E:** Start an Antigravity session on Desktop, trigger a `plan` and `ask_question` interaction, answer both and toggle `Plan` mode from paired iOS, then quit/relaunch OpenAgents Desktop and send a follow-up turn verifying seamless `session/resume` continuation.

---

## 12. Secondary Platform Takeaways from Conductor `0.103.0` (Follow-Up Wave Roadmap)

Static architectural inspection of `/Applications/Conductor.app` (`0.103.0` — documented in full in [`docs/research/conductor/`](../research/conductor/README.md)) surfaced six high-leverage platform mechanisms beyond Antigravity itself that OpenAgents should adopt across Desktop, Web, and iOS:

1. **Detached Worker `QuitScope` (`"restart"` vs `"quit"`), `supersededAt` Drain & Event Outbox (`docs/research/conductor/02`):**
   - Pass explicit `QuitScope` (`"restart"` during app updates/relaunches vs `"quit"` on full exit) to the local host daemon (`openagents-host`).
   - On `"restart"`, leave active local agent processes (`OpenAgentsEngine`, `ClaudeDelegate`, `AntigravityDelegate`) running over a detached Unix socket; if an update ships a newer runtime binary, mark the prior worker `supersededAt` so it finishes in-flight turns while buffering session events into an on-disk outbox adopted and replayed by the new worker (`mergeAdoptedOutboxes`). Sweep undriven idle workers after `10m` and warm idle agent subprocesses after `30m`.
2. **Streaming Download-While-Unpacking Desktop Updater (`original-fs` UtilityProcess, `docs/research/conductor/01`):**
   - Run update downloads inside a dedicated Electron `utilityProcess` that pipes the HTTPS response stream directly through signature/hash verification + `zlib.createGunzip()` + tar extraction via Electron's `original-fs` (avoiding Electron's virtual `*.asar` `node:fs` interception), followed by an atomic backup-and-rename swap.
3. **Zero-Index-Mutation Git Checkpointing (`refs/openagents-checkpoints/<id>`, `docs/research/conductor/02`):**
   - Snapshot turn checkpoints using a PID-scoped temporary `GIT_INDEX_FILE` + `git write-tree` + `git commit-tree` stored under private `refs/openagents-checkpoints/<id>` without touching `HEAD`, branch refs, or `.git/index`, guarded by a `git-busy-check` (`101` rebase/merge/cherry-pick, `102` unmerged index, `103` unrelated root).
4. **Centralized Local MCP OAuth PKCE, Per-Repo Exclusions & Inline Diff Review MCP Tools (`docs/research/conductor/05`):**
   - Pair per-repository MCP exclusions (`mcp_server_repository_exclusions`) and OAuth 2.0 + PKCE account-bound token handling (`organizationId` + `userId` scoped state) with first-party host MCP tools (`GetWorkspaceDiff`, `GetDiffComments`, `DiffComment`, `GetTerminalOutput`, `SetTargetBranch`) so users and agents (`OpenAgents`, `Claude`, `Antigravity`) can exchange line-level code review comments in the Changes pane before a PR exists.
5. **Routed `RunLocalCommand` Bridge from Cloud Workspaces to Paired Mac (`docs/research/conductor/05` & `06`):**
   - Allow agents running in Linux Cloud Sandboxes to request user-approved, timeout-bounded local commands (such as `apps/ios/build.sh` or Metal checks) on the user's online paired Mac via `DesktopHostHub`, spilling outputs `> 32 KB` to `.context/` with `lstat` symlink-escape protection.
6. **Corporate TLS CA Trust, Two-Step `frame.processId` Artifact Isolation & CDP Preview Outline (`docs/research/conductor/01`, `05`, `07`):**
   - Honor macOS `Security.framework` root CAs on corporate HTTPS-inspecting networks while scoping self-signed control-plane TLS overrides to exact SHA-256 leaf fingerprints; assert `frame.processId !== appPage.processId` before serving untrusted local HTML artifacts; expose compact `<= 20 KB` CDP `Accessibility.getFullAXTree` (`ref_N`) + React `_debugSource` element annotations in live web previews; and virtualize `100,000+` line diffs to prevent renderer freezes.
