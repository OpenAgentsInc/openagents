# 04 — Multi-Agent Harnesses: Claude, Codex, Cursor, Muse Code & OpenCode

Inside `conductor-runtime` (`16.97 MB` JS bundle), Conductor normalizes **six active coding-agent harnesses** (`Ek = ["claude", "codex", "cursor", "muse", "opencode", "antigravity"]`, line `34547`)—while explicitly dropping deprecated `"pi"` (`Bk("pi") -> undefined`, line `42198`)—into a single Claude-SDK-shaped event stream (`assistant`, `user`, `system`, `result` with `conductor_sdk_metadata`).

---

## 1. Harness Inventory & Pinned Versions (`0.103.0`)

| Harness ID | Underlying Package / Binary | Pinned Version | Transport & Execution Model | Native Capabilities |
| --- | --- | --- | --- | --- |
| **`claude`** | `@anthropic-ai/claude-agent-sdk` + `claude` CLI | `2.1.332` | Node/Bun SDK generator over `claude` stdio (`--mcp-config`) | Plan mode, Effort (`low`..`max`), Fast mode, Subscription OAuth / API key / Bedrock (`bedrock_region`) / Vertex (`vertex_project_id`), edit auto-accept |
| **`codex`** | OpenAI `codex` CLI (`app-server`) + `codex-code-mode-host` | `0.172.0` | Persistent `codex app-server` JSON-RPC + ChatGPT reverse proxy (`codexChatGptProxyOrigin`) | Native conversation **rollback** (`CODEX_ROLLBACK`), thinking levels, personality presets, goals toggle, `codex_tool_approval_policy` |
| **`cursor`** | `@cursor/sdk` (Cursor Agent SDK) | `1.5.3` *(updated in `0.103.0`)* | Embedded SDK client + `CURSOR_CLOUD_AUTH_{START,FINISH,CANCEL}` | Cursor subscription & API-key cloud auth, one-shot prompt execution (`runCursorOneShotPrompt`), unified tool-use projection |
| **`muse`** | Meta **Muse Code** (`muse` CLI / `conductor-muse-code-config`) | `1.4.23-R8977.1` | Native Meta CLI (`muse-jsonl` / `stdout` modes, `MUSE_SIGN_IN_{START,FINISH,CANCEL}`) | Meta internal/external `muse-ember-1.0` (`conductor-muse-ember`) model family, thinking levels, fast mode, custom routing & inference credentials |
| **`opencode`** | `opencode acp` via `AcpAgentRunner` | `2.4.3` | Standard ACP JSON-RPC stdio (`Sk` ACP family) | Multi-provider BYOK keys, isolated SQLite session storage with `perl` `flock` DB initialization guard |
| **`antigravity`** | Google `antigravity acp --process-per-session` via `AcpAgentRunner` | `1.5.22` *(updated in `0.103.0`)* | Standard ACP JSON-RPC stdio (`Sk` ACP family) | Google OAuth, ADC, Gemini API key, `agy usage --json` 5h/weekly quotas, mid-turn steering, `continuesAfterTurn` |

---

## 2. Unified Canonical Transcript Projection

Regardless of whether a session runs on Claude, Codex, Cursor, Muse, OpenCode, or Antigravity, `sidecar-v2` translates every harness update into **one canonical message envelope** modeled on Anthropic's SDK messages (`lines 88732–88747`):

- **`{ type: "system", subtype: "init", session_id, content }`** — emitted at turn start.
- **`{ type: "assistant", session_id, message: { role: "assistant", content: [...] }, error? }`** — carries `{ type: "thinking", thinking }`, `{ type: "text", text }`, and `{ type: "tool_use", id, name, input }` blocks.
- **`{ type: "user", session_id, message: { role: "user", content: [{ type: "tool_result", tool_use_id, content, is_error }] } }`** — carries normalized tool outputs, diffs, and `AskUserQuestion` responses.
- **`{ type: "result", session_id, subtype, is_error, result, errors?, conductor_sdk_metadata }`** — carries normalized end-of-turn accounting:
  ```json
  {
    "requestedModel": "gemini-4-neon",
    "context": { "usedTokens": 48210, "windowTokens": 1000000 },
    "tokens": 6140,
    "costUsd": 0.0412,
    "usageLimitStop": "usageLimit"
  }
  ```

### Why This Canonical Envelope Matters
Because every harness normalizes tool names (`Bash`, `Read`, `Edit`, `Write`, `LS`, `Grep`, `Glob`, `WebFetch`, `WebSearch`, `Thinking`, `Task`, `TodoWrite`, `AskUserQuestion` via `yec` at `line 88872`) and canonical input keys (`file_path`, `old_string`, `new_string`, `command`, `pattern`, `todos`), Conductor's React frontend, diff viewer, mobile iOS client, and cross-session `ListSessionMessages` MCP tool require **zero per-harness rendering branches**.

---

## 3. Notable Harness-Specific Engineering Fixes & Integrations

### 3.1 Codex `0.172.0`: Conversation Loss Fix, Rollback & Code-Mode Host
- **`0.103.0` Conversation History Preservation:** Fixed *"a Codex chat sometimes losing its earlier conversation"* by serializing session resume/rollover through `sessionLifecycleQueues` (`new tw({ type: "serial" })`) and preserving thread transcript lineage across `codex app-server` warm-process recycling.
- **ChatGPT Token Proxy (`codexChatGptProxyOrigin` / `codexChatGptTokenProvider`, `line 404756`):** Allows Cloud Workspaces and paired sessions to authenticate Codex via a brokered ChatGPT token proxy without writing raw long-lived refresh tokens into disposable sandbox configs.
- **Native Rollback (`CODEX_ROLLBACK`, `lines 363828–363831`):** Exposes Codex's native turn-rollback RPC directly to the UI rewind flow (`rewindSession`), paired with `checkpointer.sh` git tree restoration.

### 3.2 Meta Muse Code (`muse` `1.4.23-R8977.1` & `muse-ember-1.0`)
- Reflects Meta's acquisition of Conductor (*"Building Conductor at Meta"*): `muse` is integrated alongside `claude`, `codex`, and `cursor` as a first-class native runner (`D$ = ["claude", "codex", "cursor"], O$ = ["muse"]`, `Bbt = ["claude", "codex", "muse"]`).
- Supports `muse-ember-1.0` (`conductor-muse-ember`), structured JSON schema output (`outputMode: "muse-jsonl"`), custom `routing` & `inferenceCredential` injection (`Bon`, `line 37921`), and interactive device/SSO sign-in (`MUSE_SIGN_IN_START` / `FINISH` / `CANCEL` / `MUSE_SIGN_OUT`).

### 3.3 OpenCode (`2.4.3`) Concurrent Startup Guard
- When spawning multiple `opencode acp` sessions simultaneously against an isolated data directory, OpenCode's SQLite migration can race on cold boot. Conductor wraps initial `opencode` storage preparation in an exclusive `perl -MFcntl=:flock` file lock so concurrent workspace/model-discovery probes never corrupt `opencode`'s internal SQLite DB.

### 3.4 Removal of `Pi` & `"Sync agent configs"` (`0.103.0` Cleanup)
- **Pi Removed:** `Bk(e)` (`line 42198`) maps `"pi"` to `undefined`, and `LAt` (`line 88908`) surfaces a clean migration message on legacy threads: *"Conductor no longer supports this agent. Start a new chat with another agent."*
- **Agent Config Sync Replaced by Managed Layering:** Rather than mutating `~/.claude.json`, `~/.codex/config.toml`, or `~/.gemini/antigravity-cli/settings.json` ("Sync agent configs"), Conductor now leaves user global configs untouched (`harnessUserConfigIsDisposable: false` locally, `true` in cloud) and injects Conductor's managed MCP servers and environment variables dynamically per session (`managedServersForSession`).
