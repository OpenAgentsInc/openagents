# 02 — How Cursor Implements & Specializes `gemini-4-neon`

Cursor `3.31.15` treats **Gemini 4 Neon** (`gemini-4-neon`) as a first-class frontier coding model running inside its **Managed Local Loop** (`LocalLoopAgentClient` + signed OTA `agent-harness.cjs`), backed by Google's Gemini 3+ capability family (`vendor: "google"`, `isGemini3: true` in Cursor's `ModelDetails` proto).

---

## 1. Model Catalog, Parameters & Wire Routing

In `composerData:<cid>.modelConfig`, `gemini-4-neon` exposes two user-selectable model parameters:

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

- **Context cap:** Configured at **`300,000` tokens** (`contextTokenLimit: 300000`) in standard mode (`256,000` on `grok-4.7`, `300,000` on `claude-opus-5-5`).
- **Resolved gateway model ID:** When `reasoning_effort` is `"high"`, `providerOptions.cursor.modelName` and `geminiThoughtSignatureModelName` resolve on the wire to **`"gemini-4-neon-high"`**.
- **No hardcoded model slug in static JS:** Notably, the literal string `"gemini-4-neon"` appears **zero times** in `Cursor.app`'s static JavaScript bundles. Instead, `agent.v1.AgentService/GetUsableModels` delivers the model catalog (`displayName: "Gemini 4 Neon"`, `vendor: "google"`, `isGemini3: true`, parameter definitions, and feature gates) dynamically from Cursor's backend, while `agent-harness.cjs` branches on `modelVendor === "google"` and `modelInfo.isGemini3`.
- **Thinking style:** In `model-session-profile.js`:
  ```js
  function buildThinkingStyle(modelInfo) {
    if (modelInfo.isGpt5Family || modelInfo.isGemini3) {
      return ThinkingStyle.CODEX; // thinkingStyle: 2 in UI bubbles
    }
    return ThinkingStyle.DEFAULT;
  }
  ```
  Neon renders structured bold-headed summary thoughts (e.g., `**Analyzing Current Request**\n\n...`) in `capabilityType: 30` bubbles (`thinkingStyle: 2`), identical to Cursor's Codex/GPT-5 summary presentation.

---

## 2. Cryptographic `geminiThoughtSignature` Plumbing

Google's Gemini thinking APIs return opaque, base64-encoded cryptographic thought signatures (`AY89a...`, observed between **2,888 chars** and **11,432 chars** in `f8a2ab8d`) that must be echoed back unmodified on subsequent turns within the same reasoning trajectory so the model retains latent reasoning state across tool calls.

Cursor handles these in `daemon.cjs` (`W6r` / `toolCallPartFromProto` / `InferenceReasoningPart`) using **two distinct attachment rules** depending on whether the assistant turn called tools:

### Case A: Assistant Turn With Tool Calls (`blob[3]`)

When `gemini-4-neon-high` emits parallel tool calls (`Glob` + `Grep`), Cursor attaches `geminiThoughtSignature` and `geminiThoughtSignatureModelName` **directly to the first `tool-call` part's `providerOptions.cursor`**:

```json
{
  "role": "assistant",
  "id": "1",
  "content": [
    {
      "type": "reasoning",
      "text": "**Analyzing Current Request**\n\nI'm focusing on dissecting...",
      "providerOptions": {
        "cursor": { "modelName": "gemini-4-neon-high" }
      }
    },
    {
      "type": "tool-call",
      "toolCallId": "0_tool_7cd4935d-ce63-4294-9344-d6562fb2c",
      "toolName": "Glob",
      "args": {
        "glob_pattern": "*.jsonl",
        "target_directory": "/Users/.../.cursor/projects/.../agent-transcripts"
      },
      "providerOptions": {
        "cursor": {
          "geminiThoughtSignature": "AY89a19caVdgh/aHe3S2bNtlQyV79uwFYocRiUyECtJe...",
          "geminiThoughtSignatureModelName": "gemini-4-neon-high"
        }
      }
    },
    {
      "type": "tool-call",
      "toolCallId": "1_tool_7cd4935d-ce63-4294-9344-d6562fb2c",
      "toolName": "Grep",
      "args": {
        "output_mode": "files_with_matches",
        "path": "/Users/.../.cursor/projects/.../agent-transcripts",
        "pattern": "Find the Cursor chat for this conversation"
      }
    }
  ]
}
```

### Case B: Final Assistant Text Turn (`blob[30]`)

When `gemini-4-neon-high` finishes with a text answer and zero tool calls, Cursor emits **three** content parts:
1. Leading `reasoning` part (`text` = 1,839-char thought summary, no signature).
2. `text` part (`text` = 5,465-char markdown response).
3. Trailing empty `reasoning` part carrying the 11,432-char `signature`:
   ```json
   {
     "type": "reasoning",
     "text": "",
     "signature": "AY89a1+16ip2rPpJiopSJu0m0LvhSeqCN5gNXyRoRAVA...",
     "providerOptions": {
       "cursor": { "modelName": "gemini-4-neon-high" }
     }
   }
   ```

### Why `geminiThoughtSignatureModelName` Matters

Cursor lets users switch models mid-conversation (e.g., Turn 1 on `gemini-4-neon-high`, Turn 2 on `claude-opus-5-5`, Turn 3 back on `gemini-4-neon-high` or `gemini-4-neon-low`). Storing `geminiThoughtSignatureModelName` alongside every signature on `InferenceToolCall` and `InferenceReasoningPart` (`modelName` + `lineageTag`) allows `RunInference` to:
- Replay exact thought signatures when the active model matches `geminiThoughtSignatureModelName`.
- Omit foreign or mismatched signatures cleanly when crossing vendor or model-tier boundaries instead of triggering a 400 signature-validation failure from Google's API.

---

## 3. System Prompt Specialization for Gemini 4 Neon

Cursor compiles its system prompts from JSX components (`../agent/dist/prompts/system.js` and `../agent/dist/prompts/gemini-helpers.js`). For `gemini-4-neon` in `f8a2ab8d`, the rendered `system` message (`blob[0]`) is **only 6,119 chars / 1,590 tokens** (compared to 9,754 chars on `claude-opus-5-5`), structured into 10 XML blocks:

1. **Identity preamble:** `"You are an AI coding assistant, powered by Gemini 4 Neon.\n\nYou operate in Cursor.\n\nYour main goal is to follow the USER's instructions, which are denoted by the <user_query> tag."`
2. `<system-communication>` — Heed `<system_reminder>`, `<attached_files>`, and `<system_notification>` without mentioning them to the user; continue working regardless of `<timestamp>`.
3. `<tone_and_style>` — Backticks for identifiers, `\(...\)` / `\[...\]` for math, markdown links for PRs/issues, and proactive inline image embedding `![alt](src)` for local paths or URLs.
4. `<tool_calling>` — Prefer dedicated file tools over `cat`/`head`/`tail`/`sed`/`awk`/heredocs; reserve `Shell` for genuine system commands.
5. `<maximize_parallel_tool_calls>` (`Gemini3MaximizeParallelToolCallsSection`) — Explicitly instructs Gemini to batch independent reads/searches in parallel while sequencing dependent calls without guessing placeholder parameters.
6. `<maximize_context_understanding>` (`ContextSearchInstructions`) — Trace symbols to definitions and usages; look past the first match.
7. `<no_reverts>` (`Gemini3ProNoRevertsSection`) — **Gemini-specific behavioral guardrail:** *"Do not revert changes made to the codebase unless asked to do so by the user. If the user cancels or undoes one of your changes, assume they have done so for a reason and leave their changes intact... If the user seems to have changed the topic of the conversation... treat this as the new task."*
8. `<citing_code>` & `<inline_line_numbers>` — Mandatory ```` ```startLine:endLine:filepath ```` citations and 6-char right-aligned `LINE_NUMBER|LINE_CONTENT` stripping rule.
9. `<terminal_files_information>` — How to inspect IDE terminals via `head -n 10 *.txt` in the `terminals` folder.
10. `<ask_question_guidance>` & `<dynamic_tools>` — Structured multiple-choice rules for `AskQuestion` and 5-mode discovery instructions for `GetDynamicTools` / `CallDynamicTool`.

### The Experimental `Gemini38ToolEfficiencySection` (`gemini38ToolEfficiencyPrompt` Gate)

In `../agent/dist/prompts/gemini-helpers.js`, Cursor also ships an alternative prompt component (`usesGemini38ToolEfficiencyPrompt`: `modelInfo.isGemini3 && featureFlags?.gemini38ToolEfficiencyPrompt === true`) that **replaces** `<maximize_parallel_tool_calls>` + `<maximize_context_understanding>` when enabled. Its wording directly reveals the failure modes Cursor observed on Gemini 3/4 models in production:

- **Self-imposed call budgets:** *"Before you start, set a tool-call budget sized to the task and hold yourself to it: a question or a small edit should take a handful of calls, a typical multi-file change a couple of dozen... When you reach the budget, stop exploring and finish with what you have."*
- **Read once, read enough:** *"Read a whole file or one contiguous range that covers what you need instead of many small windows. Never re-read a path and range that is already in your context."*
- **No duplicate calls:** *"Never repeat a tool call with the same arguments."*
- **Stop tracing everything:** *"Stop gathering as soon as you know enough to act correctly; do not trace every symbol, re-verify what a result already showed, or explore alternatives for thoroughness alone."*
- **No post-edit re-reads:** *"Group related changes to a file into one edit call. Do not re-read a file to confirm an edit; the tool result already reports it. Check lints or run tests once after a batch of edits, not after each one."*
- **Chain shell commands:** *"Combine dependent shell commands with `&&` in one call instead of one call per command."*

---

## 4. Gemini-Specific Tool & Multimodal Customizations

### 4.1 `AckNotification` (Google-Exclusive Static Tool)

In `agent-harness.cjs` (shipped live via OTA harness sequence `609`):

```js
function shouldIncludeAckNotification(props) {
  return props.featureFlags?.geminiNotificationAckTool === true
      && props.modelVendor === "google";
}
```

Its tool description explains both the behavioral fix and the prompt-caching constraint:

> *"Ends a turn that a `<system_notification>` opened, such as a worker finishing or a background task completing, once you have nothing to tell the user and nothing left to do. Call it alone, as the turn's last step, instead of ending with an empty response. Do not start, schedule, or resume work just to avoid ending the turn: when nothing needs doing, call `AckNotification`. It does nothing else. It is present on every turn for prompt caching; on a turn a person opened with a message it refuses, so answer them as usual."*

If called on a normal user turn, `AckNotification` returns `"Not acknowledged: this turn was not opened by a notification you can leave unanswered."` Keeping it statically registered on **every** Google turn avoids mutating the tool definitions array when a background task finishes mid-session.

### 4.2 Edit Tool Selection (`StrReplace` + `Write`, No `EditNotebook`)

In `../agent/dist/configs/tool-config.js` (`defaultAgentEditToolGenerator`):

- `openai` and `cursor` models with `isGpt5Family === true` receive **`ApplyPatch` only**.
- `google` (`gemini-4-neon`), `anthropic` (`claude-opus-5-5`), `xai` (`grok-4.7`), and `zai` receive **`StrReplace` + `Write`**.
- `if (!props.modelInfo.isGemini3) { result.push(createEditNotebookTool(...)) }` — **`EditNotebook` is omitted specifically for `isGemini3` (`gemini-4-neon`)**.

### 4.3 Native 1 GiB Video Attachments (`geminiVideoMaxBytes`)

While standard attachments cap inline or signed-URL media at `15 MiB` (`15 * 1024 * 1024`), `agent-harness.cjs` includes a dedicated Google/Gemini media pipeline (`useGeminiDeveloperVideoUpload`, `geminiVideoAttachedMediaUrlProvider`, `geminiVideoMaxBytes = 1024 * 1024 * 1024` = **1 GiB**). When a non-Gemini parent agent encounters a large video attachment (<= 1 GiB) and privacy mode permits, Cursor can even route video inspection to a Gemini-backed subagent (`largeVideoSubagentName`).

---

## 5. Millisecond Execution Trace of `f8a2ab8d-52e7-4749-a8f6-76131eca37cf`

From `Cursor Agent Host.workspaceId-7584b6bf4a4960ed85e5545413a1173d.log`, here is how Cursor executed the 11-step `gemini-4-neon` turn (`generationUUID: fd31b115-b831-43bc-860f-b3508c113159`):

| Local Time | Delta | Event in `cursor-agent-host` / `agent-harness.cjs` |
|---|---|---|
| `23:30:50.986` | `0 ms` | `agent-store-sync` unpauses session store `f8a2ab8d-...` (`paused -> running`). |
| `23:30:51.186` | `+200 ms` | Verifies Ed25519 signature (`harness-prod-1`) and hashes of 7 files in OTA `agent-harness` gen `ec6ccaca18d6` (seq `609`); hot-swaps over static floor in **115 ms**. |
| `23:30:51.188` | `+202 ms` | Selects `"runtime": "managed-local"`, `model=gemini-4-neon`. |
| `23:30:51.399` | `+413 ms` | Opens `RunInference` invocation `...-0-0md3` (sends `blob[0..2]` + 11 static tool defs). |
| `23:30:59.001` | `+8.0 s` | Neon streams thought summary + **2 parallel tool calls**: `Glob` (`*.jsonl`, 566 ms) and `Grep` (`86 ms`). Both execute locally in `agent-harness.cjs`. |
| `23:30:59.630` | `+8.6 s` | Opens `RunInference` invocation `...-1-g4bm` with `Glob` + `Grep` results. |
| `23:31:05.606` | `+14.6 s` | Neon issues parallel `Read` calls on `.jsonl` transcripts (`File not found` on current `f8a2ab8d.jsonl` since live chat hasn't flushed to `.jsonl` yet; succeeds on `e65ca2c3.jsonl` with offset/limit in `24 ms`). |
| `23:31:07.074` | `+16.1 s` | Opens `RunInference` invocation `...-2-owvn`. |
| `23:31:13.518` | `+22.5 s` | Neon pivots to `Shell` (Python `sqlite3` inspection of `state.vscdb` & `conversation-search.db`). Smart Mode shell classifier runs preflight in **2 ms** (`allowed`), auto-approves at `23:31:14.406`, completes in `111 ms`. |
| `23:31:14.524` – `23:32:47.334` | `+23.5 s` .. `+116.3 s` | Invocations `-3` through `-10`: Neon iteratively inspects `state.vscdb` tables, `composerData`, `composerConvHeaders`, `bubbleId:*`, and `conversationState` Protobuf -> `agentKv:blob:<sha256>`, with each local `Shell` call taking `120–750 ms` and each `gemini-4-neon-high` thinking + generation call taking `6–17 s`. |
| `23:32:58.845` | `+127.9 s` | Final invocation completes with `blob[30]` (`5,465`-char structured report + `11,432`-char trailing `thoughtSignature`); `composerRootWriterDiagnostic` commits sequence `25` (`99,995 / 300,000` tokens). |
