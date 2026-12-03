# Full ATIF Conversation Importer & Cloud Continuation Spec

- **Date:** 2026-12-03
- **Issue:** `#14334` (https://github.com/OpenAgentsInc/openagents/issues/14334)
- **Status:** Implementing
- **Scope:** `packages/shared`, `apps/web` (REST API, Convex/Confect persistence, SessionHub continuation, MCP `2026-07-28`, `@effect/ui` Web client), `apps/cli`
- **Builds on:** `#14184` (Historical ATIF-v1.8 Trace Archive & Multi-Harness Uploader)

---

## 1. Problem & Goal

Today, OpenAgents supports uploading historical agent trajectories as canonical ATIF-v1.8 into the **Trace Archive** (`atifTraces` table via `POST /api/v1/traces*` and `openagents traces upload`). However, those archived traces are **read-only data-mining records** strictly separated from active cloud conversations (`conversations`, `turns`, `turnEvents`).

Users want a **Full Conversation Importer** where any conversation — in ATIF-v1.8 (`.atif.jsonl`, `.atif.json`) or native harness formats (Claude Code `.jsonl`, Codex `.jsonl`, Antigravity `transcript.jsonl`, OpenAgents Desktop `.json`/`.ajr`, OpenCode `.json`, or generic `{ messages }` JSON) — can be:

1. **Imported directly into the Convex conversation database** (`conversations` + `turnEvents`) via Web UI, REST API, CLI, or MCP, or promoted from an already-archived ATIF trace.
2. **Rendered faithfully** in the OpenAgents Web/Desktop/Mobile chat UI (preserving user prompts, assistant replies, thinking/reasoning blocks, tool calls, tool outputs/errors, token usage, and timestamps).
3. **Continued seamlessly in OpenAgents Cloud** — when the user sends a follow-up message in the imported thread, `SessionHub` hydrates the full imported history from Convex (`foldCloudEventsToSnapshot` → `buildRecallHistory` / `buildPortableHandoffFromMessages`) and runs the next turn on the user's chosen cloud model/runtime.

---

## 2. Non-Negotiable Invariants

1. **Fail-closed secret protection:**
   - Redaction is **ON by default** (`redact: true`), running `redactAtifContent` before persisting any conversation events or archive blobs.
   - If the caller explicitly passes `redact: false`, the server runs `scanAtifForSecrets` and rejects payloads containing unredacted secrets with `422 secret_detected`.
2. **Convex source of truth & real continuation:**
   - Imported conversations MUST be persisted as standard `conversations` + `turnEvents` rows through `SessionEventStore` (`createConversation` + `applySyncBatch`), NOT a parallel read-only viewer or synthetic stub.
   - Every imported turn MUST terminate with a `completed` event so `foldCloudEventsToSnapshot` produces `status: "ready"`, `streaming: false`, and `buildRecallHistory(cur.messages)` feeds the entire imported transcript into the next cloud turn.
3. **Account & scope isolation:**
   - All import endpoints require authentication (`authScope: "authenticated"`). Imported conversations belong strictly to the authenticated `accountId` (and optional authorized `teamId` / `projectId`).
   - Promoting a trace (`POST /api/v1/traces/:id/import`) verifies ownership of `traceId` under `accountId`.
4. **Isomorphic converter (browser-safe):**
   - `packages/shared/src/atif-conversation-import.ts` MUST have zero `node:*` imports so both Web UI previews and server routes share one canonical parser/converter.
5. **Bounded event & payload sizes:**
   - Max raw import payload: `16 MiB` (`MAX_ATIF_TRACE_BYTES`).
   - Individual tool output / text events are safely bounded (`<= 64 KiB` per `turnEvent` text/toolArgs chunk) so Convex 1 MiB document limits are never breached, with explicit truncation markers when capped.
   - Event writes are batched in chunks (`<= 64` events per `applySyncBatch` call) so large multi-hundred-step histories import reliably.

---

## 3. Supported Input Formats & Auto-Detection

The shared importer (`@openagentsinc/shared/atif-conversation-import.ts`) auto-detects and normalizes all of the following into canonical ATIF-v1.8 before converting to `turnEvents`:

| Format ID | Detection Heuristic | Notes |
|---|---|---|
| `atif_jsonl` | Line 1 is JSON with `schema_version` starting with `ATIF-v1.` | Canonical OpenAgents ATIF-v1.8 JSONL (header + step lines) |
| `atif_json` | Single JSON object with `schema_version` starting with `ATIF-v1.` and `steps` array | Single-object ATIF-v1.8 JSON |
| `claude_jsonl` | JSONL lines with `type` in `["user", "assistant"]` and `message.role` / `message.content` (Claude Code session logs) | Extracts user prompts, assistant text, `thinking` blocks, `tool_use`, and `tool_result` blocks |
| `codex_jsonl` | JSONL lines with `type` in `["session_meta", "response_item", "event_msg"]` | Extracts user/assistant messages, reasoning, `function_call`, and `function_call_output` |
| `antigravity_jsonl` | JSONL lines with Antigravity transcript entries (`role`/`author`, `parts`/`content`, `toolCall`/`toolResult`, or `type: "user"|"model"|"tool"`) | Preserves user/assistant turns, reasoning, and tool traces |
| `openagents_json` | JSON with `messages` containing OpenAgents snapshot shape (`tools`, `thinking`, `content`) or `events` array of `CloudEvent`s | Lossless round-trip of exported OpenAgents conversations |
| `messages_json` | JSON array `[{ role, content }]` or `{ messages: [{ role, content }] }` | Generic OpenAI / Anthropic / chat export fallback |

---

## 4. ATIF-v1.8 → Convex `turnEvents` Mapping

Given a parsed `ParsedAtifTrace` (with normalized ATIF-v1.8 steps):

1. **Turn grouping:**
   - Each `source: "user"` step starts a new turn (`turn_imp_0001`, `turn_imp_0002`, ...).
   - If the trace starts with `system` or `agent` steps before any `user` step, a synthetic opening turn (`turn_imp_0000`) is created with `user_message` text `"Imported conversation context"` (or the system step text if present) so `foldCloudEventsToSnapshot` always has a valid turn anchor.
   - Consecutive `agent` / `tool` steps following a `user` step belong to that turn.
2. **Per-step event emission (strict monotonic `eventId` / `sequence`):**
   - `user` step → `kind: "user_message"`, `text: step.message`, `createdAtMs` from step timestamp.
   - First `agent` step in a turn → `kind: "started"`, `model: step.model_name ?? trace.modelName`.
   - `step.reasoning_content` (non-empty) → `kind: "thinking_delta"`, `text`.
   - Each `tc` in `step.tool_calls`:
     - `kind: "tool_call"`, `toolId: tc.tool_call_id`, `toolName: tc.function_name`, `toolArgs: JSON.stringify(tc.arguments)`.
     - Matching observation result (by `source_call_id === tc.tool_call_id`) → `kind: "tool_result"`, `toolId`, `toolName`, `text: obs.content`, `failed: isErrorObservation(obs)`.
   - Unmatched observation results → `kind: "tool_result"`, `toolName: "tool"`, `text: obs.content`.
   - `step.message` on `agent` step (non-empty) → `kind: "text_delta"`, `text`.
   - `step.metrics` (when tokens/cost present) → `kind: "usage"`, `usage: { inputTokens, outputTokens, cacheReadTokens, costUsd }`.
   - End of each turn → `kind: "completed"`, `stopReason: "end_turn"`, `model`.
3. **Conversation metadata:**
   - `title`: explicit request `title` → ATIF header title → first non-empty user message (trimmed to 80 chars) → `"Imported conversation"`.
   - `sourceDevice`: `"import:" + source` (e.g. `"import:claude"`, `"import:antigravity"`, `"import:atif"`).
   - `workspace`: explicit request `workspace` → ATIF workspace → `""`.
   - `threadModel`: explicit request `model` → ATIF `modelName` (optional).
4. **Trace Archive cross-link:**
   - When `archiveTrace !== false` on `POST /api/v1/conversations/import`, the canonical ATIF-v1.8 JSONL is also archived in `TraceArchiveStore.upsertTrace` so the imported conversation is immediately searchable via `/api/v1/traces/search` and MCP.

---

## 5. API & Control Plane Contracts

### 5.1 `POST /api/v1/conversations/import` (`authScope: "authenticated"`)
- **Request:**
  - `Content-Type: application/json` with:
    ```json
    {
      "content": "<raw ATIF JSONL / ATIF JSON / native JSONL / messages JSON>",
      "format": "auto | atif_jsonl | atif_json | claude_jsonl | codex_jsonl | antigravity_jsonl | openagents_json | messages_json",
      "source": "antigravity | claude | codex | openagents | opencode | atif | unknown",
      "title": "Optional title override",
      "projectId": "optional project id",
      "teamId": "optional team id",
      "workspace": "optional workspace path",
      "model": "optional preferred cloud continuation model",
      "redact": true,
      "archiveTrace": true
    }
    ```
  - OR raw `text/plain` / `application/x-ndjson` body with query parameters (`?title=...&source=...&projectId=...&redact=true&archiveTrace=true`).
- **Response (`201 Created`):**
  ```json
  {
    "conversation": { "id": "conv_...", "title": "...", "lastEventId": 14, ... },
    "importedTurns": 3,
    "importedMessages": 6,
    "importedEvents": 14,
    "detectedFormat": "atif_jsonl",
    "source": "claude",
    "artifactSha256": "...",
    "stepsDigest": "...",
    "redacted": true,
    "traceId": "trc_..."
  }
  ```
- **Errors:** `400 invalid_atif` (malformed/empty), `413 payload_too_large` (>16 MiB), `422 secret_detected` (unredacted secrets when `redact: false`).

### 5.2 `POST /api/v1/traces/:id/import` (`authScope: "authenticated"`)
- Promotes an already-archived ATIF trace (`traceId`) into a live, continuable Convex conversation.
- **Request (optional JSON body):** `{ title?, projectId?, teamId?, workspace?, model? }`.
- **Response (`201 Created`):** Same shape as `POST /api/v1/conversations/import` (with `traceId: id`).

### 5.3 MCP `2026-07-28` (`TracesControlPlane.ts`)
- Add `openagents_traces_import_conversation` tool accepting `{ traceId?, content?, title?, projectId?, redact? }` and returning `{ conversationId, title, importedTurns, importedMessages, importedEvents, source, traceId }`.

### 5.4 CLI (`apps/cli/traces-cloud.coax`)
- `openagents traces upload ... --import`: after uploading each trace, calls `POST /api/v1/traces/:id/import` and prints the created `conversationId` + web URL (`<origin>/?session=<conversationId>`).
- `openagents traces import <TRACE_ID> [--title TITLE] [--project PROJECT_ID]`: promotes any previously uploaded trace into a continuable cloud conversation.

---

## 6. Web UI (`apps/web/src/client/`)

1. **Entry points:**
   - Sidebar action button (`Import`) beside `New chat` in `Sidebar.ts` / `sidebarView.ts`.
   - Command Palette entry (`Import conversation (ATIF / Claude / Codex / Antigravity)`).
2. **`ImportConversationModal.ts` (`@effect/ui`):**
   - File dropzone + file picker (`.atif.jsonl`, `.jsonl`, `.json`, `.ajr`) AND paste textarea for raw ATIF/JSONL.
   - Live client-side format detection + preview badge (e.g., `Detected: ATIF-v1.8 JSONL · 4 turns · 12 steps`) using `@openagentsinc/shared/atif-conversation-import.ts`.
   - Optional Title input + `Redact secrets before import` checkbox (checked by default).
   - Submit calls `POST /api/v1/conversations/import`.
   - On success: closes modal, refreshes sidebar conversation list, switches active session to the newly imported `conversation.id`, hydrates the full transcript in the main chat view, and focuses the composer for immediate continuation in OpenAgents Cloud.

---

## 7. Verification Plan

1. **Shared package unit tests (`packages/shared/tests/atif-conversation-import.test.ts`):**
   - Format auto-detection across ATIF-v1.8 JSONL, ATIF-v1.8 JSON, Claude Code JSONL, Codex JSONL, Antigravity JSONL, OpenAgents JSON, and generic messages JSON.
   - Secret redaction ON by default + fail-closed rejection when `redact: false`.
   - Deterministic ATIF → `CloudEvent` conversion + `foldCloudEventsToSnapshot` + `buildRecallHistory` verification (asserting every imported user/assistant/tool/thinking turn is present in recall history).
   - Browser-boundary check (`browser-boundaries.test.ts` passes with zero `node:*` imports).
2. **Server integration & continuation tests (`apps/web/src/tests/ConversationImport.test.ts`):**
   - `POST /api/v1/conversations/import` (JSON envelope + raw NDJSON, ATIF + Claude Code + Codex + Antigravity).
   - `POST /api/v1/traces/:id/import` promoting an uploaded trace into a live Convex/SessionEventStore conversation.
   - **Live continuation test:** Import an ATIF conversation → hydrate via `SessionHub.getSnapshot` → send a follow-up turn via `POST /api/sessions/:id/turn` → verify the worker receives the imported conversation's recall history and appends the new turn cleanly to the same conversation!
   - Account isolation & `422 secret_detected` checks.
3. **Playwright E2E UI test (`apps/web/src/tests/ConversationImportUi.play.test.ts`):**
   - Open Web UI → click `Import` in sidebar → upload/paste a real ATIF-v1.8 conversation → verify modal preview & submit → verify imported conversation opens with full user/assistant/tool messages → type a follow-up message in composer and verify it continues in the cloud session.
4. **Full workspace verification:**
   - `pnpm check:packages && pnpm test:packages`
   - `pnpm --dir apps/web verify`
