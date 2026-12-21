# 02 — Runtime Sandboxes, Secretless Brokers, KV-Safe Routing & OOP UI

This document details how admitted plugins execute at runtime across `@openagentsinc/agent`, `apps/psionic-code`, `apps/desktop`, and `apps/web` without exposing host credentials, blocking the UI thread, or invalidating LLM prompt caches.

---

## 1. Tier-2 Policy Clamping & Self-Edit Protection

All third-party and declarative plugins run under a **5-tier `PolicyEngine`** (`managed` > `workspace` > `user` > `plugin` [Tier 2] > `default`):

- **One-Way Guardrail Rule**: A Tier-2 plugin policy rule can tighten permissions (`ASK` or `DENY`), **never** `ALLOW` a host `bash`, `write`, or `edit` call that user/workspace/managed policy would prompt or block.
- **`shadow()` Telemetry Mode**: Policy rules can run in non-blocking shadow mode to audit false positives before enforcing hard blocks.
- **Self-Edit & Git Hijack Locks**: Host shell sandboxes (`hostShellSandbox.ts`, `secretScrub.ts`) deny writes to `.psionic/`, `.openagents/`, and `.git/hooks`, strip `GIT_DIR` / `GIT_WORK_TREE` / `GIT_SSH_COMMAND` / `GIT_CONFIG_*` / `NODE_OPTIONS` / `ELECTRON_RUN_AS_NODE` hijack variables from subprocess environments, and interpose default-on POSIX `git`/`rm` safety shims.

---

## 2. Secretless Last-Hop Credential, OAuth & CLI Brokers

Raw API keys, OAuth bearer tokens, and wallet secrets never enter LLM prompts, child shell `env` maps, or `ModWorker` V8 heaps:

### 2.1 `SessionNonceSecretVault` & `LastHopCredentialProxy`
Implemented in `apps/psionic-code/src/plugins/sessionCredentialVault.ts` and `packages/agent/src/sandbox/`:
- Mints per-session random nonce placeholders (`⟦secret:<nonce>:<name>⟧`) so prompt-injected text cannot guess or forge static secret tokens.
- `LastHopCredentialProxy` substitutes real secret material **only** on outbound requests matching the secret's approved host/origin allowlist; requests to unapproved hosts fail closed.
- Tool outputs and `isError` traces are scrubbed for raw, Base64, hex, and URL-encoded secret substrings before returning to the model.

### 2.2 Loopback `/mcp/up/<plugin>` & `PluginAccountBroker` (`DPoP` + `id-jag`)
Implemented in `packages/agent/src/sandbox/pluginAccountBroker.ts` and `oauthDpopIdJag.ts`:
- Child processes and MCP clients connect to an ephemeral loopback `/mcp/up/<plugin>` endpoint with zero upstream tokens in their environment.
- Supports multi-account profile switching (`accountId` header swap), **RFC 9449 `DPoP`** (`ES256` proof JWTs with `jkt` thumbprints, `ath` access-token hashes, and automatic `use_dpop_nonce` retry), and **RFC 8693 `id-jag`** (`urn:ietf:params:oauth:token-type:id-jag`) enterprise token exchange shared across Web, Desktop, and CLI.

### 2.3 `PluginCliShimBroker`, `psi cap` & `binaryPins` TOFU
Implemented in `packages/agent/src/sandbox/pluginCliShim.ts`, `binaryPins.ts`, and `apps/psionic-code/src/plugins/capCli.ts`:
- **`plugin-shim:` Stubs**: Declaring `cliShims` materializes minimal ~50-byte POSIX shell wrappers in `pluginShimDir` (prepended to sandbox `PATH`). Running `<binary> <subcommand> ...` forwards argv/stdin over `pluginShimUnixSocket` (`0o700`) to the host broker after checking `allowedSubcommands`.
- **`psi cap <namespace> <fn>`**: Projects Tier-2 mod tools simultaneously as UNIX CLI commands inside sandboxed `bash` shells and as JavaScript functions inside `execute_batch`.
- **Executable TOFU (`binaryPins.ts`)**: Pins the 5 core host binaries (`sandbox-exec`, `bwrap`, `git`, `gh`, `socat`) plus any custom plugin/CLI binary accepted via `psi plugin accept-program <name> [path]` (`acceptProgramBinaryPin`), recording `{ realpath, sha256, dev, ino, mtimeMs, ctimeMs }` in `binary-pins.json` and failing closed (`BinaryPinDriftError`) on binary replacement or symlink drift.

---

## 3. Out-of-Thread `ModWorkerSupervisor` (`256 MiB`)

Implemented in `packages/agent/src/plugin/{modWorker,modWorkerEntry,vmHardening,sabHangWatchdog,opaqueHandles}.ts`:

```mermaid
sequenceDiagram
    participant Host as Host (ChatSession / HookRunner)
    participant Sup as ModWorkerSupervisor (15ms Watchdog)
    participant SAB as SharedArrayBuffer (Int32 Slots)
    participant W as Worker Thread (256 MiB V8 Isolate)

    Host->>Sup: invokeTool / invokeHook / evalBatch
    Sup->>W: MessagePort RPC (frozen payload)
    W->>SAB: Atomics.store(EXECUTING_GUEST, pluginSlot, hookSlot, enterMs)
    alt Guest completes within 100ms CPU slice
        W->>SAB: Atomics.store(IDLE)
        W-->>Sup: Structured result + committedState
        Sup-->>Host: Scrubbed output
    else Infinite loop / sync hang (>100ms guest CPU)
        Sup->>SAB: Sample every 15ms (ignores AWAITING_HOST_IO time!)
        Sup->>W: worker.terminate() (<250ms total)
        Sup->>Sup: Quarantine blamed pluginId + Respawn worker with innocent $.state
        Sup-->>Host: ModHangEvictedError (blamedPluginId, blamedHookName)
    end
```

Key isolation invariants:
- **`256 MiB` V8 Old-Generation Cap**: Configured via `resourceLimits.maxOldGenerationSizeMb = 256` so memory-leaking scripts or large `execute_batch` transforms cannot OOM the host CLI or Desktop process.
- **3-Tier `SharedArrayBuffer` Hang Blame (`sabHangWatchdog.ts`)**: Distinguishes `SAB_STATE_EXECUTING_GUEST` from `SAB_STATE_AWAITING_HOST_IO` so slow legitimate host HTTP/disk calls never false-trigger hang eviction, while synchronous `while(true){}` hangs are terminated in `<250ms`, blaming the exact `(pluginId, hookName)` and respawning a fresh worker with all innocent plugins' `committedState` intact.
- **Compartment Hardening (`vmHardening.ts`)**: Caps `Proxy` nesting and `.bind()` chains at `<= 4,096`, enforces stack headroom (`4,096` frames), freezes host-call payloads against getter-TOCTOU attacks, detects deadlocked unresolved Promises (`ModPromiseStalledError`), and enforces post-approval input immutability.
- **Opaque `HandleId`s (`opaqueHandles.ts`)**: Guest code never sees `/Users/...` paths or raw sockets; capability handles can be revoked per turn or per session (`RevokedHandleError`).

---

## 4. `execute_batch` Code Mode, `V.Taint` Preflight & LIFO Rollback

Implemented in `packages/agent/src/tools/{executeBatch,executeBatchPreflight}.ts` and `packages/agent/src/plugin/rollbackRegistry.ts`:

1. **$O(1)$-Turn Multi-Tool Composition**: Instead of spending 5–10 sequential LLM round-trips chaining JSON tool calls, the model writes a single JavaScript batch script calling `await tools.<ns>.<fn>(...)` inside `ModWorkerSupervisor` (with persistent key-value scratch `store`/`load` bounded by `maxStoreBytes`).
2. **Speculative `V.Taint` Consolidated Preflight (`executeBatchPreflight.ts`)**: Dry-runs the script against taint-tracking stubs *before* live side effects run, collecting every touched file path, external host, tool permission, and `msat`/`usd_micros` spend ceiling into **one consolidated approval card**. If live execution attempts to exceed the preflight-approved scope (`enforcePreflightScopeBounds`), execution aborts immediately.
3. **Admin Hook De-Optimization & Inner `PostToolUse` Hooks**:
   - If active managed/Tier-3 hooks require top-level per-call interception, `execute_batch` raises `BatchAdminHookDeoptError` so the turn loop cleanly falls back to individual tool calls rather than bypassing admin policy.
   - Inner tool calls invoke `onPostToolUse` / `onPostToolUseFailure` callbacks so audit logs and Tier-2 telemetry observe every step inside a batch.
4. **Transactional LIFO Undo (`RollbackToolRegistry`)**: If step $k$ fails mid-batch, `RollbackToolRegistry` walks completed steps $k-1 \dots 0$ in LIFO order and invokes each tool's registered `compensate(args, forwardResult, meta)` handler.

---

## 5. KV-Cache-Safe Test-Time Routing & Turn Provenance

Implemented in `packages/agent/src/plugin/dynamicCapabilityDisclosure.ts`, `apps/psionic-code/src/chat/{session,sessionSubsystems,toolSurfaceAssembler}.ts`, and `apps/psionic-code/src/plugins/sessionRuntime.ts`:

- **Zero-Overhead Empty Fast Path**: When `0` plugins or secrets are configured, `ChatSession` skips worker and broker spawn completely (`0ms` cold-start tax).
- **Frozen Turn-0 Prefix (`Snapshot A`)**: Turn-0 `sentSystemPrompt` and `sentInlineTools` are frozen for the entire session (and persisted/replayed across `--resume`) so mid-session MCP attachments, permission updates, or plugin activations **never** invalidate provider KV caches.
- **`<200ms` `Jev` Shortlist & In-History `select_tools`**: Before each turn, the fast System One router scores installed/catalog capabilities against the prompt and emits a compact `<capability-shortlist>` in the append-only user-turn `<context-delta>`. When the model calls `select_tools`, full JSON schemas are disclosed **in-history** under a `75% / 37.5%` token hysteresis budget.
- **Deterministic Provenance Pills (`formatCapabilityProvenancePill`)**: Every turn records whether output relied on base model weights, `skill:<id>`, or `tool:<pluginId>@<releaseDigest>` (with sanitized USD-only spend display when paid capabilities fire).

---

## 6. Four-Surface UI: Declarative TUI Slots & OOP `oa-mcp-app://` Sandboxes

### 6.1 Terminal UI (`PluginTuiSlotRegistry`)
Implemented in `apps/psionic-code/src/tui/{pluginSlots,chatApp,pluginsControlCenter}.ts`:
- Plugins never receive raw TTY file descriptors or ANSI escape streams.
- Mods emit pure JSON `UiTree` trees into named TUI slots, bounded strictly at **`<= 64 KiB` (`65,536` bytes)** serialized size and **`<= 256` nodes**.
- User interactions dispatch structured `$.ui.resolve` events back to `ModWorkerSupervisor`.

### 6.2 Desktop & Web `ui://` MCP Apps (`inline | panel | sidebar | fullscreen`)
Implemented in `packages/shared/src/mcp-apps.ts`, `packages/ui/src/ai/McpAppFrame.ts`, and `apps/desktop/src/main/mcp/{mcpAppProtocol,mcpAppWatchdog}.ts`:
- **String-Only JSON-RPC Bridge**: `parseMcpAppBridgeMessage` rejects non-string `postMessage` frames (`<= 256 KiB` byte ceiling) to prevent structured-clone prototype/DOM smuggling.
- **Out-of-Process `oa-mcp-app://` Isolation**: On Desktop, `McpAppFrame` registers inline/fetched widget HTML via `OpenAgentsDesktop.registerInlineMcpAppHtml` onto `oa-mcp-app://panel/<ns>/<id>` (never `about:srcdoc`), served with `Connection-Allowlist: ()`, `Referrer-Policy: no-referrer`, and per-render 128-bit CSPRNG script nonces.
- **`<250ms` Focus-Theft & Keystroke `SIGKILL` Watchdog (`DesktopMcpAppWatchdog`)**: Host typing never disarms focus-theft detection; only explicit pointer clicks on the subframe grant a `250ms` focus grace. Stealing focus or capturing `> 4` unactivated `keyDown` events (`unactivated_keystroke_capture`) immediately `SIGKILL`s the guest OS renderer process, quarantines the app, and restores host focus.
