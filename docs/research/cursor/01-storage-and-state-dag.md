# 01 — On-Disk Layout, Dual Conversation State & Content-Addressed Blob DAG

Cursor 3.31 splits conversation, workspace, memory, and runtime artifacts across three local roots on macOS:

1. **`~/Library/Application Support/Cursor/`** — Electron `userData`, global/workspace SQLite databases, hot-updated `agent-harness/`, and synced `AgentStores/`.
2. **`~/.cursor/`** — CLI/ACP config (`acp-config.json`, `cli-config.json`), user skills (`skills/`, `skills-cursor/`), hooks (`hooks.json`), sandbox policies, and per-project agent workspaces (`~/.cursor/projects/<workspace-slug>/`).
3. **`/Applications/Cursor.app/Contents/Resources/app/`** — Static workbench bundles (`workbench.desktop.main.js`, `workbench.glass.main.js`), `molten/dist/engine/` background workers, and 117 bundled extensions (including 21 `cursor-*` extensions).

---

## 1. Storage Topology on Disk

| Path | Format | Role |
|---|---|---|
| `.../Cursor/User/globalStorage/state.vscdb` (`-wal`, `-shm`) | SQLite (WAL) | Primary key-value store for all chat headers, UI bubbles, checkpoints, and content-addressed `agentKv:blob:<sha256>` objects across **all** workspaces. |
| `.../Cursor/User/globalStorage/conversation-search.db` | SQLite (WAL, FTS5) | Full-text search index (`conversation_fts`) over local and cloud-cached conversations, queried by `SearchConversations`. |
| `.../Cursor/User/globalStorage/anysphere.cursor-agent-host/data.sqlite` | SQLite (WAL) | Extension-host storage (`ItemTable`, `cursorDiskKV`) for `cursor-agent-host`. |
| `.../Cursor/User/globalStorage/anysphere.cursor-agent-worker/` | PID / logs / spec | Background `cursor-agent-worker` daemon locks, owner hashes, and frame logs. |
| `.../Cursor/User/workspaceStorage/<workspaceId>/workspace.json` | JSON | Maps `workspaceId` (e.g. `7584b6bf4a4960ed85e5545413a1173d`) -> `file:///Users/.../openagents`. |
| `.../Cursor/User/workspaceStorage/<workspaceId>/state.vscdb` | SQLite (WAL) | Workspace-only UI layout (`cursor/agentLayout.*`), `cursor/sandboxSupported`, and `anysphere.cursor-retrieval` metadata. Holds **zero** chat turns. |
| `.../Cursor/User/workspaceStorage/<workspaceId>/anysphere.cursor-retrieval/` | Plain text / JSON | `embeddable_files.txt` (list of indexable repo files) and `high_level_folder_description.txt` (top 100 important paths). |
| `.../Cursor/AgentStores/cursor_agent_stores/` | Directories + SQLite | Synced persistent stores (`<composerId>/files`, `u<userId>/files`, `.sync/index.sqlite`, `.control/<id>/pins/`, `.evicted/`). |
| `.../Cursor/agent-harness/` | Signed JS bundles | OTA hot-swapped agent runtime (`versions/<sha256>/agent-harness.cjs`, `manifest.json`, `manifest.sig`, `last-served.json`). |
| `~/.cursor/projects/<slug>/agent-transcripts/<cid>/<cid>.jsonl` | JSONL | Sanitized plain-text transcript mirror (plus `subagents/<subCid>.jsonl`) exposed to agents in `<agent_transcripts>` for `Glob`/`Grep`/`Read`. |
| `~/.cursor/projects/<slug>/agent-tools/<uuid>.txt` | Plain text | Spilled oversized tool/MCP outputs (> threshold bytes) so large outputs never bloat `conversationState`. |
| `~/.cursor/projects/<slug>/terminals/<id>.txt` | YAML + text | Live mirror of IDE terminal state (`pid`, `cwd`, `last_command`, `last_exit_code`, scrollback). |
| `~/.cursor/projects/<slug>/mcps/<server>/` | JSON + Markdown | File-projected MCP descriptors (`SERVER_METADATA.json`, `INSTRUCTIONS.md`, `tools/*.json`, `resources/*.json`). |

---

## 2. Inside `globalStorage/state.vscdb`

`state.vscdb` contains four tables:

```sql
CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);
CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);
CREATE TABLE composerHeaders (
  composerId TEXT PRIMARY KEY,
  workspaceId TEXT,
  createdAt INTEGER,
  lastUpdatedAt INTEGER,
  isArchived INTEGER,
  isSubagent INTEGER,
  recency INTEGER,
  checkpointAt INTEGER,
  subagentTypeName TEXT,
  value TEXT
);
CREATE TABLE remoteAgentHeaders (
  sessionId TEXT PRIMARY KEY,
  hostKey TEXT,
  updatedAtMs INTEGER,
  value TEXT
);
```

Cursor maintains **two parallel representations** of every active conversation inside `cursorDiskKV` (plus the `.jsonl` file mirror under `~/.cursor/projects/`):

1. **A UI Bubble Projection** (`composerConvHeaders:<cid>:*` + `bubbleId:<cid>:*`) optimized for virtualized scrolling, height estimation, and inline diff rendering in the Electron renderer.
2. **A Content-Addressed State & Prompt DAG** (`composerData:<cid>.conversationState` -> `agentKv:blob:<sha256>`) holding both the exact AI-SDK `CoreMessage` JSON objects sent to the LLM and binary Protobuf step records.

### Key Distribution in `cursorDiskKV`

In the inspected database (`~30` recent composer sessions):

- `agentKv:blob:<64-hex-sha256>` — **21,536 rows** (content-addressed JSON messages and binary Protobuf turn/step records; code also defines `agentKv:checkpoint:`, `agentKv:bubbleCheckpoint:`, and `agentKv:artifact:` namespaces in `ComposerBlobStore`).
- `bubbleId:<cid>:<bubbleKey>` — **8,056 rows** (per-step UI bubbles).
- `ofsContent:<cid>:<fileUri>` — **128 rows** (original file state snapshots prior to agent edits for diffing/rollback).
- `checkpointId:<cid>:<uuid>` — **83 rows** (pre-turn workspace checkpoints).
- `codeBlockPartialInlineDiffFates:<id>` — **60 rows** (partial accept/reject state for inline diffs).
- `composerConvHeaders:<cid>:<chunkIdx>` — **32 rows** (256-bubble ordered header chunks).
- `composerData:<cid>` — **30 rows** (schema `_v: 18` root session JSON).
- `composerRootWriterDiagnostic:<cid>` — **30 rows** (root hash & optimistic writer lineage diagnostics).

---

## 3. `composerData:<cid>` (`_v: 18`) Session Root

For `f8a2ab8d-52e7-4749-a8f6-76131eca37cf`, `composerData:<cid>` stores:

- **Execution mode & model:**
  - `isNAL: true` (marks sessions using the New/Native Agent Loop state machine rather than legacy inline `conversationMap`).
  - `unifiedMode: "agent"`, `forceMode: "edit"`, `isAgentic: true`.
  - `modelConfig`:
    ```json
    {
      "modelName": "gemini-4-neon",
      "maxMode": false,
      "selectedModels": [
        {
          "modelId": "gemini-4-neon",
          "parameters": [
            { "id": "context", "value": "300k" },
            { "id": "reasoning_effort", "value": "high" }
          ]
        }
      ]
    }
    ```
- **Live token accounting (`promptTokenBreakdown` & `promptContextUsageTree`):**
  - `contextTokensUsed: 99995`, `contextTokenLimit: 300000` (`33.33%`).
  - `promptTokenBreakdown` splits total context across **8 fixed categories** (`PROMPT_TOKEN_BREAKDOWN_CATEGORIES` in `agent-core/dist/prompt-context-usage/categories.js`):
    1. `system_prompt` (`1,590` tokens / `6,119` chars)
    2. `tools` (`4,867` tokens / `18,730` chars)
    3. `rules` (`28,960` tokens / `111,487` chars)
    4. `skills` (`6,216` tokens / `23,931` chars)
    5. `mcp` (`2,959` tokens / `11,390` chars — *"MCP & dynamic tools"*)
    6. `subagents` (`1,353` tokens / `5,208` chars)
    7. `summarized_conversation` (`0` tokens)
    8. `conversation` (`54,050` tokens / `125,797` chars)
  - `promptContextUsageTree` (`schemaVersion: 2`) breaks each category into individual nodes (`tool:0` `Shell` = `705` tokens, `tool:2` `Grep` = `818` tokens, `tool:9` `GetDynamicTools` = `571` tokens, `tool:10` `CallDynamicTool` = `731` tokens, individual rules, skills, and MCP servers) to power Cursor's interactive context-usage inspector.
- **Per-session 32-byte symmetric keys:**
  - `blobEncryptionKey`: generated via `crypto.getRandomValues(new Uint8Array(32))` at session creation for encrypted blob upload/sync.
  - `speculativeSummarizationEncryptionKey`: generated via `crypto.getRandomValues(new Uint8Array(32))` (introduced in `_v: 10` migration) for encrypting speculative background summary artifacts.
- **Chunked UI bubble index (`headerLog`):**
  - `{ "chunkSize": 256, "chunkCount": 1, "count": 30, "generation": "..." }` pointing to `composerConvHeaders:<cid>:000000`.
  - Each header entry precomputes `contentHeightHint` and `grouping` (`capabilityType: 30` for thinking steps `/s:<n>`, `capabilityType: 15` for tool calls `/t:<idx>_tool_<id>`, `toolFormerTool` enum int, `toolCallCase` such as `globToolCall` or `grepToolCall`, and `toolDisplayPath`) so the sidebar and chat scroller never deserialize full bubble JSON until rows enter the viewport.

---

## 4. Decoding `conversationState` & Dual `agentKv:blob:<sha256>` Objects

`composerData.conversationState` is serialized as `"~" + base64(ConversationStateStructure.toBinary())`.

### Root Integrity Invariant

Computing `SHA-256` over the raw decoded `conversationState` bytes of `f8a2ab8d-52e7-4749-a8f6-76131eca37cf` (`1,467` bytes) yields:

```text
9e4095979d07379796c0e25ada91ca10c95f083ad5095ad429fbcf010bb39979
```

This matches `composerRootWriterDiagnostic:<cid>.rendererRootBlobIdHex` byte-for-byte. Every `agent_checkpoint` records `previousRendererRootBlobIdHex -> rendererRootBlobIdHex`, `throughWriterSequence`, and per-field deltas (`turns`, `tool_state`, `other`) to detect lost updates or split-brain writes between the renderer and `cursor-agent-host`.

### Wire Fields of `conversationState`

| Proto Field | Wire Type | Observed Value in `f8a2ab8d` | Meaning |
|---|---|---|---|
| **Field `1`** (repeated) | `bytes(32)` (x31) | `b17a2e1545fd...` .. `506a348374f6...` | Ordered SHA-256 blob IDs of the **LLM prompt transcript** (`LinearResident`: `[system, user_info, ...turns]`). Each resolves to UTF-8 AI-SDK JSON in `agentKv:blob:<hex>`. |
| **Field `5`** | `bytes(8)` | `{1: 99995, 2: 300000}` | Nested token usage snapshot (`usedTokens`, `maxTokens`). |
| **Field `8`** | `bytes(32)` (x1) | `d15c817ea4cd...` | SHA-256 blob ID of the **Protobuf Turn List** (`turns`), resolving in `agentKv:blob:<hex>` to a `1,349`-byte binary Protobuf listing the turn's `UserMessage` blob hash (`sub-field 1`) and 29 `ConversationStep` Protobuf blob hashes (`sub-field 2`). |
| **Field `9`** | `string` | `file:///Users/.../openagents` | Primary workspace URI. |
| **Field `10`** | `varint` | `1` | Schema / mode flag. |
| **Field `18`** | `string` | `/Users/.../.cursor/projects/.../agent-transcripts/...` | Transcript file reference path. |
| **Field `22`** | `string` | `"ide"` | `agentType` (`"ide"`, `"cli"`, `"background"`). |
| **Field `26`** | `varint` | `1796189451357` | Conversation start timestamp (epoch ms). |
| **Field `27`** | `string` | `"America/Chicago"` | User IANA timezone at conversation start. |
| **Field `38`** | `string` | `8f89c8a0-4f69-4e12-a393-97c3f38c31c6` | Root user turn UUID. |
| **Field `52`** | `bytes(56)` | `{1: "fd31b115-...", 2: 2, 3: 1796189451355, 4: 1796189598845, 5: 1}` | Latest generation run metadata (`generationUUID`, status `2` = completed, `startedAtMs`, `completedAtMs`). |

```mermaid
flowchart LR
    CS["composerData.conversationState\n(~ + base64 Protobuf)\nsha256 == rendererRootBlobIdHex"]
    CS -->|"Field 1 (repeated 32B)"| B0["agentKv:blob:b17a2e...\nJSON role='system' (8.3 KB)"]
    CS -->|"Field 1"| B1["agentKv:blob:073a51...\nJSON role='user' <user_info> (151 KB)"]
    CS -->|"Field 1"| B2["agentKv:blob:5b4339...\nJSON role='user' <user_query>"]
    CS -->|"Field 1"| B3["agentKv:blob:5309d5...\nJSON role='assistant'\nreasoning + Glob + Grep"]
    CS -->|"Field 1 (..30)"| B30["agentKv:blob:506a34...\nJSON role='assistant'\nfinal reply + thoughtSignature"]

    CS -->|"Field 8 (32B)"| F8["agentKv:blob:d15c81...\nBinary Protobuf Turn Record"]
    F8 -->|"sub-field 1 (32B)"| U1["agentKv:blob:5f2b23...\nProtobuf UserMessage + TipTap doc"]
    F8 -->|"sub-field 2 (x29 32B)"| S1["agentKv:blob:11d0b5...\nProtobuf Step / ToolCall blobs"]
```

### Canonical Hashing & Write-Behind Blob Hydration

In `LocalLoopAgentClient` (`daemon.cjs`), `turnBlobStore` wraps `storageService` in two layers:

1. **`LocalLoopWriteBehindBlobStore`** — buffers newly created step/message blobs in memory and flushes batches asynchronously (`ComposerBlobStore` batches reads/writes with `cursorDiskKVGetRawBatch`) so SQLite WAL writes never block token streaming or tool dispatch.
2. **`RootPromptBlobCache`** — pins deserialized `CoreMessage` objects for root/prefix blobs in memory across steps (`enablePromptMessageReadCache: true`), avoiding repeated SQLite reads and `JSON.parse` on the `151 KB` `<user_info>` blob during a 15-step tool loop.
3. **Oversize Blob Guard (`hydrateBlob`)** — if any transcript blob exceeds `OVERSIZE_TRANSCRIPT_BLOB_THRESHOLD_BYTES`, hydration replaces it with `createOversizeBlobOmittedMessage(blob.length)` and increments `omittedOversizeBlobCount` rather than OOMing the extension host.
4. **Canonical Normalization** — transient `providerOptions.cursor` keys (`systemPromptFingerprint`, `requestId`, `pendingToolCallStartedAtMs`, `pendingToolExecutionContracts`) are excluded during prefix equivalence checks so per-request trace metadata does not create false prefix diffs.

---

## 5. Third Representation: `.jsonl` Agent Transcripts

Alongside SQLite, Cursor writes sanitized turn-by-turn JSONL files to:

```text
~/.cursor/projects/<workspace-slug>/agent-transcripts/<composerId>/<composerId>.jsonl
~/.cursor/projects/<workspace-slug>/agent-transcripts/<composerId>/subagents/<subComposerId>.jsonl
```

Each line is a compact JSON record (`{"role": "user"|"assistant", "message": ...}` followed by `{"type": "turn_ended", "status": "success"}`), omitting massive `151 KB` `<user_info>` envelopes and binary `thoughtSignature` blobs. Cursor injects the directory path and recent `<uuid>`/`<title>` pairs into `<agent_transcripts>` inside `blob[1]`, letting any agent inspect prior conversations or subagent runs with standard `Glob`, `Grep`, and `Read` calls.
