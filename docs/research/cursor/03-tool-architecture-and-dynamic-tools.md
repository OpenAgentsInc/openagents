# 03 — Tool Architecture, Dynamic Namespaces & Output Spilling

Cursor's agent codebase (`../proto/dist/generated/agent/v1/*_tool_pb.js` and `../agent/dist/configs/tool-config.js`) defines **over 45 first-party tools** plus arbitrary MCP servers (`cursor-ide-browser`, `cursor-computer-use`, `cursor-origin`, `cursor-app-control`, `cursor-subscriptions`, user/team MCPs). Declaring all of them eagerly in every LLM request would consume 25,000–40,000 tokens of JSON Schema per session and invalidate the prompt prefix cache whenever an MCP server reconnects or an agent switches modes.

Cursor `3.31.15` solves this with a **two-tier static/dynamic tool architecture** (`dynamicToolProfile: "final"`), **Smart Mode preflight classifiers**, and **filesystem output spilling**.

---

## 1. Tier 1 vs. Tier 2 Tool Partitioning (`exclude-tools.js`)

In `../agent/dist/configs/tool-set-finalization.js` and `../agent/dist/tools/exclude-tools.js`, `partitionDynamicTools(tools, profile)` divides the active tool list using three profiles (`"all-static"`, `"minimal"`, `"final"`). Under `"final"` (the active profile in `f8a2ab8d` and `e65ca2c3`):

```js
BASE_STATIC_NATIVE_TOOL_IDENTIFIERS = new Set([
  "ANTHROPIC_COMPUTER_USE", "APPLY_PATCH", "COMMUNICATE_UPDATE",
  "CREATE_PLAN", "CREATE_PLAN_V2", "GEMINI_COMPUTER_USE",
  "GLOB", "GREP", "OPENAI_COMPUTER_USE", "PR_MANAGEMENT",
  "READ", "RECORD_SCREEN", "SEND_MESSAGE", "SETUP_VM_ENVIRONMENT",
  "SHELL", "STR_REPLACE", "WRITE"
]);

function shouldOffloadTool(profile, toolIdentifier) {
  switch (profile) {
    case "all-static": return false;
    case "minimal":
      return ["CREATE_GOAL", "GENERATE_IMAGE", "GENERATE_VIDEO", "UPDATE_GOAL", "X_SEARCH"].includes(toolIdentifier);
    case "final":
      return toolIdentifier !== "ASK_QUESTION"
          && !BASE_STATIC_NATIVE_TOOL_IDENTIFIERS.has(toolIdentifier);
  }
}
```

Tools also stay in Tier 1 if they carry `dynamicToolMetaRole` (`GetDynamicTools`, `CallDynamicTool`) or `isForcedStaticContext(tool.contextType)` (`AckNotification`, `SendToCall`).

### Exact Token Footprint in `f8a2ab8d-52e7-4749-a8f6-76131eca37cf` (`gemini-4-neon`)

| Tier 1 Static Tool | Internal Identifier | `toolTags` Hash | Schema Tokens | Chars | Notes |
|---|---|---|---:|---:|---|
| `Shell` | `SHELL` | `1:1fmw68x` | 705 | 2,819 | Foreground + background shell execution (`block_until_ms`). |
| `Glob` | `GLOB` | `1:1nrhn1v` | 258 | 1,032 | Fast file pattern matching (`glob_pattern`, `target_directory`). |
| `Grep` | `GREP` | `1:gkqyup` | 818 | 3,271 | Ripgrep wrapper (`pattern`, `path`, `output_mode`). |
| `Read` | `READ` | `1:lxkov9` | 372 | 1,486 | File, image, PDF, and slice reader (`offset`, `limit`). |
| `StrReplace` | `STR_REPLACE` | `1:1npy2iw` | 311 | 1,242 | Exact substring replacement (`path`, `old_string`, `new_string`). |
| `Write` | `WRITE` | `1:seghdo` | 155 | 620 | Full file creation / overwrite. |
| `SendToCall` | `SEND_TO_CALL` | `1:hekb8u` | 150 | 601 | Live voice-call utterance tool (`enableVoiceSendToCallTool`). |
| `AckNotification` | `ACK_NOTIFICATION` | `1:z9gkh` | 146 | 584 | Google/Gemini-only `<system_notification>` turn terminator. |
| `AskQuestion` | `ASK_QUESTION` | `1:1sii8dm` | 467 | 1,866 | Structured multiple-choice user prompt. |
| `GetDynamicTools` | `GET_MCP_TOOLS` | `1:glcy33` | 571 | 2,285 | 5-mode schema discovery across `"cursor"` and MCP namespaces. |
| `CallDynamicTool` | `MCP` | `1:zifmk` | 731 | 2,924 | Unified dispatcher for offloaded native tools and MCP tools. |
| **Total Tier 1** | | | **4,867** | **18,730** | **100% static across the entire conversation** |

### Tier 2 Offloaded Tools (`<dynamic_tool_catalog>` in `blob[1]`, `2,959` tokens total)

Instead of full JSON Schemas, `blob[1]` (`user`) lists compact `<namespace>` summaries at the end of `<user_info>`:

- **`namespace="cursor"` (`source="cursor"`, 15 native tools):**
  `AwaitShell`, `CreateGoal`, `Delete`, `FetchMcpResource`, `GenerateImage`, `GenerateVideo`, `SearchConversations`, `SetActiveBranch`, `SwitchMode`, `Task`, `TodoWrite`, `UpdateGoal`, `WebFetch`, `WebSearch`, `XSearch`
- **MCP namespaces (`source="mcp"`):**
  - `cursor-ide-browser` (`browser_click`, `browser_fill`, `browser_take_screenshot`, `browser_cdp`, `browser_lock`, ...)
  - `cursor-computer-use` (`computer_screenshot`, `computer_move`, `computer_type`, `computer_apps`, ...)
  - `cursor-app-control` (`cursor_dialog`, `install_plugin`, `open_resource`, `rename_chat`, `open_automation`, ...)
  - `cursor-origin` (PRs, checks, reviews, branches)
  - `cursor-subscriptions` (Linear/Slack/GitHub CI & PR event subscriptions for background wakeups!)
  - User-configured MCPs (e.g. `user-uidotsh`)

---

## 2. How `GetDynamicTools` & `CallDynamicTool` Work on the Wire

### 5-Mode Discovery (`GetDynamicTools`)

1. `{"namespace": "cursor"}` — full JSON schemas and complete descriptions for every tool in that namespace.
2. `{"namespace": "cursor", "toolName": "AwaitShell"}` — single tool schema + full description (observed in live `agentKv:blob:*` traffic).
3. `{"pattern": "<regex>"}` — case-insensitive search across namespace names, tool names, and descriptions (truncating long descriptions with `"... [truncated]"`).
4. `{"namespace": "<id>", "pattern": "<regex>"}` — regex search within one namespace.
5. `{}` (no arguments) — full catalog summary.

### Invocation & Self-Healing Shims (`CallDynamicTool`)

Once the model reads a tool's schema, it invokes it through `CallDynamicTool`:

```json
{
  "type": "tool-call",
  "toolName": "CallDynamicTool",
  "args": {
    "namespace": "cursor",
    "toolName": "AwaitShell",
    "arguments": {
      "shell_id": "224836",
      "block_until_ms": 600000
    }
  }
}
```

Cursor includes three defensive shims in `dynamic-tool-argument-repair.js` and `ask-question`:
1. **Wrong-namespace recovery (`dynamic_tool_wrong_namespace`):** If a model passes the wrong `namespace` for a known built-in tool, `DynamicToolRegistry` resolves the actual namespace, logs a shim event, and dispatches or guides recovery cleanly.
2. **Envelope-in-arguments repair (`mcp_envelope_fields_in_arguments` / `mcp_call_level_arguments`):** Repairs calls where a model flattens tool arguments at the top level of `CallDynamicTool` instead of nesting them under `arguments`.
3. **Degenerate `AskQuestion` interception (`ask_question.degenerate`):** Models trained on older harnesses occasionally hallucinate a placeholder `AskQuestion` call when looking for missing tools (`TodoWrite`, `SwitchMode`). Cursor catches placeholder-shaped questions before showing any UI and returns:
   > *"This question was not shown to the user because it looks like a placeholder. Some tools are no longer direct tools; call `GetDynamicTools` with namespace `"cursor"` to see them, and invoke them with `CallDynamicTool`."*

---

## 3. Dual Tool-Result Representation (`CoreMessage` vs. `providerOptions`)

Every `role: "tool"` blob in `agentKv:blob:<sha256>` stores **two** representations of the output:

1. **LLM-facing compact string (`content[0].result`):** XML/text formatted specifically for token efficiency (e.g., `<workspace_result workspace_path="...">No files with matches found</workspace_result>`, or line-numbered code slices `     1|...`).
2. **Structured host metadata (`providerOptions.cursor.highLevelToolCallResult`):** Typed JSON mirror of the Protobuf result (`exitCode`, `executionTime`, `localExecutionTimeMs`, `sandboxPolicy`, `terminalsFolder`, structured `files` array, `isError`) used for UI bubble hydration, telemetry, and deterministic replay without re-parsing text.

---

## 4. Smart Mode Preflight & Two-Step Approval Retry

Both `Shell` (`createSmartModeShellReviewGate`) and `CallDynamicTool` / `FetchMcpResource` (`createSmartModeMcpReviewGate`) run through Cursor's **Smart Mode classifier**:

- **Fast path (`Shell` in `f8a2ab8d`):** `Smart Mode shell preflight` + `classifier allowed` ran in **1–2 ms**, followed by `Shell permissions: auto-approved shell command` in ~30 ms.
- **Blocked MCP / dynamic-tool path:** Instead of blocking the stream waiting for a human click on an ambiguous action, Cursor returns a `<system_reminder>` tool error giving the model two explicit choices:
  1. Satisfy the request via a genuinely safer, lower-privilege path; or
  2. Immediately retry the **exact same** `CallDynamicTool` call with `mcpDetails.requestSmartModeApproval: true` and `mcpDetails.smartModeBlockReason` set verbatim to the block reason. **Only that explicit retry renders the native user approval card**, preventing accidental permission fatigue when a safer read-only alternative exists.

---

## 5. Context Protection: Output Spilling & Terminal State Files

Cursor prevents tool outputs from polluting the 300k context window via two file-backed mechanisms under `~/.cursor/projects/<workspace-slug>/`:

1. **Oversized Output Spilling (`agent-tools/<uuid>.txt`):**
   When an MCP or shell output exceeds `thresholdBytes` (`40,000` bytes default; directory capped at `50 MiB` with `1 MiB` headroom trim in `pWe`), Cursor writes the full UTF-8 payload to `~/.cursor/projects/<slug>/agent-tools/<uuid>.txt` (for example, a `212 KB` `git status`/`diff` output observed on disk) and returns a truncated preview plus the absolute `agent-tools/<uuid>.txt` path so the agent can `Grep` or `Read` targeted line ranges.
2. **Live Terminal Mirroring (`terminals/<id>.txt`):**
   Every running IDE terminal is continuously mirrored to `terminals/<id>.txt` with a ~10-line YAML frontmatter header (`pid`, `cwd`, `last_command`, `last_exit_code`) followed by terminal scrollback. Background shells execute via `Shell` and are awaited with `AwaitShell` (`namespace: "cursor"`, `"Never sleep using shell"`).

---

## 6. Concurrency Locks, File-Walk Caching & Disk MCP Projection (`daemon.cjs`)

1. **Per-Path `FileOperationLockManager` (`../agent/dist/tools/core/file-operation-lock-manager.js`):**
   Maintains a fair FIFO `waitQueue` (`nextAcquisitionOrder: BigInt`) of per-file write locks (`lockedFiles`) plus an `exclusiveLockActive` repo-wide barrier (used during checkpoint restores), integrated with per-call `AbortSignal` cleanup so parallel `StrReplace`/`Write` batches and concurrent subagents never interleave conflicting edits on the same file.
2. **In-Memory `RipwalkTtlCache` (`../local-exec/dist/ripwalk-cache.js`):**
   Caches ignored-filtered directory walk entries keyed by `{root, searchPaths, includeGlobs, excludeGlobs, caseSensitive, cursorIgnoreFiles, sandboxPolicy, noIgnoreVcs, followSymlinks}` for `DEFAULT_RIPWALK_CACHE_TTL_MS`, eliminating redundant filesystem traversals during parallel `Glob` + `Grep` bursts.
3. **Filesystem MCP Projection (`../agent-exec/dist/mcp-disk-catalog.js`, `../agent/dist/utils/mcp-file-system.js`):**
   Projects connected MCP servers onto disk under `~/.cursor/projects/<slug>/mcps/<server>/{SERVER_METADATA.json, INSTRUCTIONS.md, tools/*.json, resources/*.json}` so agents can inspect verbose MCP instructions and resource catalogs via `Glob`/`Grep`/`Read` without inflating prompt headers.
4. **Tiered Subagent Routing & Forking (`../agent/dist/tools/core/subagent/`):**
   - `explore-subagent.js` (`"quick" | "medium" | "very thorough"`, `preserveTaskTool: false`) defaults to fast/low-cost models (`SubagentComposerModelId.fast`) instead of burning parent frontier tokens on file discovery.
   - `past-conversation-explorer-subagent.js` isolates `SearchConversations` + `.jsonl` reading inside a child context window.
   - `subagent-fork.js` (`truncateForkedConversationState`) clones the parent's frozen prefix (`[0..first)`) plus the last `forkTurns` turns (`[start..end)`), enabling KV-cache-preserving subagent forks.
