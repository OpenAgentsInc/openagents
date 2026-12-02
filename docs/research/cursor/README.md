# Cursor 3.31 & Gemini 4 Neon: Architecture, Harness & Storage Audit

Audited **2026-12-01** against the installed macOS application and live local state on disk:

- **Application bundle:** `/Applications/Cursor.app` version **`3.31.15`** (commit `3eb8c13390837371c7c2f2013dc57fdbc802c750`, built `2026-11-20T19:25:18.309Z`, VS Code base `1.128.0`)
- **Hot-loaded OTA Agent Harness:** `~/Library/Application Support/Cursor/agent-harness/versions/ec6ccaca18d66b62b3b71ac3191da6d4cf8d255cc7f1b5118605603081131552/agent-harness.cjs` (commit `8d4ed9e9a05f`, sequence `609`, channel `stable`, built `2026-12-02T01:01:31.712Z`, signed by `harness-prod-1`)
- **Unminified Agent Host bundle:** `/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-host/dist/agent-host-daemon/dist/bin/daemon.cjs` (22.0 MB, 2,478 `__esm` modules with original source paths and unminified identifiers)
- **Live `gemini-4-neon` sessions inspected:** `f8a2ab8d-52e7-4749-a8f6-76131eca37cf` (`"Cursor chat structure"`, 31 content-addressed message blobs, 11 `RunInference` invocations) and `e65ca2c3-c8fb-424e-9999-8c60bc911aaa` (`"Gemini 4 Neon Cursor comparison"`, 41 blobs)

---

## Main Findings

1. **Cursor moved its primary IDE agent loop onto the client ("Managed Local Loop") and ships the harness OTA outside app releases.**
   Sessions with `isNAL: true` run locally inside `anysphere.cursor-agent-host` (`LocalLoopAgentClient`) rather than delegating orchestration to Cursor's backend `AgentService/RunSSE` loop. Furthermore, `cursor-agent-host` hot-loads a cryptographically signed `agent-harness.cjs` bundle from `~/Library/Application Support/Cursor/agent-harness/` in ~115 ms with floor-version anti-downgrade checks. Prompts, tool schemas, Smart Mode shell classification, dynamic-tool routing, and compaction orchestration all evolve daily without shipping a new Electron `.app` build. The cloud boundary narrows to `aiserver.v1.InferenceService/RunInference` (bidirectional HTTP/2 streaming with Zstd level-3 compression for payloads >= 32 KiB).

2. **Every subsystem is co-designed around a single invariant: preserve the provider prompt prefix KV cache.**
   - **Two-tier tool partitioning (`dynamicToolProfile: "final"`):** Only **11 core tools** (`4,867` tokens) are sent as static LLM tool declarations (`Shell`, `Glob`, `Grep`, `Read`, `StrReplace`, `Write`, `SendToCall`, `AckNotification`, `AskQuestion`, `GetDynamicTools`, `CallDynamicTool`). All 15+ secondary Cursor native tools (`Task`, `TodoWrite`, `AwaitShell`, `SearchConversations`, `SwitchMode`, `CreateGoal`, `WebSearch`, `XSearch`, etc.) and all MCP servers are offloaded into `<dynamic_tool_catalog>` inside `blob[1]` (`user`) and discovered lazily via `GetDynamicTools` -> `CallDynamicTool`.
   - **Deferred `<user_info>` mutations (`deferUserInfoCatalogRerender`):** When MCP tools, subagent types, or the user's timezone change mid-conversation, Cursor never edits `blob[0]` (`system`) or `blob[1]` (`user`). Instead, it diffs against `userInfoCursorCatalogSpan` and appends a `<system_reminder><user_info_catalog_update>` block at the tail of the new turn.
   - **Two-threshold speculative summarization:** Background summarization starts asynchronously at an early `Start` token threshold while the main loop continues hitting its hot prefix cache, holding the precomputed summary in memory until remaining context drops below a tighter `Persist` threshold.

3. **`gemini-4-neon` runs on a dedicated Google/Gemini-3+ harness profile (`vendor: "google"`, `isGemini3: true`) with model-specific guardrails.**
   - **Thought signatures (`AY89a...`):** Cursor persists cryptographic `geminiThoughtSignature` + `geminiThoughtSignatureModelName` (`"gemini-4-neon-high"`) directly inside `tool-call` part `providerOptions.cursor` during tool turns and in a trailing empty `reasoning` part on text-only turns, enabling lossless multi-step reasoning replay on Neon while stripping incompatible signatures if the user switches models mid-thread.
   - **`AckNotification` (Google-only static tool):** Gated by `modelVendor === "google" && geminiNotificationAckTool`, this zero-argument tool gives Neon an explicit, deterministic exit for `<system_notification>` turns (such as background task completions) so it neither emits empty replies nor invents busywork—and remains statically present on user turns (`"present on every turn for prompt caching"`).
   - **Edit & notebook tool shaping:** Neon receives `StrReplace` + `Write` (unlike GPT-5/Codex models, which receive `ApplyPatch` only), omits `EditNotebook` (`!modelInfo.isGemini3`), uses `ThinkingStyle.CODEX`, supports 1 GiB native Gemini video uploads (`geminiVideoMaxBytes`), and has a dedicated `Gemini38ToolEfficiencySection` prompt variant to curb over-exploration.

4. **Memory is unified around real filesystem paths (`AgentStores` + `.jsonl` mirrors) plus local SQLite FTS5 (`conversation-search.db`).**
   Rather than exposing bespoke `save_memory` / `recall_memory` tool schemas, Cursor mounts ETag-synced persistent directories (`AgentStores/cursor_agent_stores/<composerId>/files` and `.../u<userId>/files`, capped at 100 MiB via SQLite triggers) directly in `<user_info>`, mirrors past chats to `~/.cursor/projects/<slug>/agent-transcripts/<uuid>.jsonl`, and exposes `SearchConversations` backed by a local WAL-mode SQLite FTS5 index (`conversation-search.db`) covering both local and cloud-cached conversations.

5. **The renderer pairs a dual-mode OKLCH / `color-mix()` design system (`--cursor-*` + `--glass-*`) with a TipTap/ProseMirror `@anysphere/ui` prompt composer.**
   Cursor ships seven VS Code theme JSONs (`Cursor Dark`, `Cursor Dark Midnight`, `Cursor Light`, High Contrast, and Colorblind variants) bridged via `color-mix(in srgb, var(--vscode-*) N%, transparent)` for Classic IDE compatibility alongside an OKLCH programmatic token compiler (`@anysphere/tokens` + Electron macOS `vibrancy: "sidebar"`) for **Glass** multi-agent windows. Its modern `PromptInput` runs on React 19 Compiler + StyleX + TipTap/ProseMirror (`mentionNode`, `commandNode`, word/paste undo boundaries, custom `DOMRect` chip selection overlays, and mid-turn queue/steer promotion), bridged bidirectionally with legacy SolidJS + Meta Lexical inline inputs.

---

## System Topology

```mermaid
flowchart TD
    subgraph Renderer["Renderer (workbench.desktop.main.js / workbench.glass.main.js)"]
        UI["Composer & Glass Multi-Agent UI"]
        CBS["ComposerBlobStore & Checkpoints"]
    end

    subgraph Disk["Local SQLite & Filesystem State"]
        VSCDB[("globalStorage/state.vscdb\ncomposerHeaders + cursorDiskKV\n(bubbles + agentKv:blob:<sha256>)")]
        CSDB[("globalStorage/conversation-search.db\nSQLite FTS5 (local + cloud-cache)")]
        STORES["AgentStores/cursor_agent_stores/\n<cid>/files + u<uid>/files + .sync/index.sqlite"]
        PROJ["~/.cursor/projects/<slug>/\nagent-transcripts/*.jsonl\nagent-tools/*.txt | terminals/*.txt | mcps/"]
    end

    subgraph ExtHost["Extension Host (anysphere.cursor-agent-host + cursor-retrieval)"]
        LL["LocalLoopAgentClient (managed-local)"]
        OTA["Signed OTA agent-harness.cjs\n(prompts, 11 static + dynamic tools,\nSmart Mode classifier, compaction)"]
        RET["cursor-retrieval\nRust Merkle + 256-dim SimHash +\nTree-sitter chunks + AES path encryption"]
    end

    subgraph Molten["Molten Engine (molten/dist/engine/*.cjs)"]
        SYNCW["user-store-sync-worker.cjs"]
        SEARCHW["search-worker.cjs"]
    end

    subgraph Cloud["Cursor Backend Gateways (ConnectRPC / HTTP2)"]
        INF["aiserver.v1.InferenceService/RunInference\n(Zstd >= 32 KiB, Gemini 4 Neon / Opus / Grok)"]
        REPO["aiserver.v1.RepositoryService/*\n(Merkle subtree sync & vector search)"]
    end

    UI <--> CBS
    CBS <--> VSCDB
    UI <-->|"Seam / IPC"| LL
    LL <--> OTA
    OTA <-->|"Write-behind + RootPromptBlobCache"| VSCDB
    OTA <-->|"Read / Write / Grep / Spill"| STORES
    OTA <-->|"Read / Grep / Spill"| PROJ
    OTA <-->|"SearchConversations"| CSDB
    SYNCW <--> STORES
    SEARCHW <--> CSDB
    SEARCHW <--> VSCDB
    OTA <-->|"HTTP/2 BiDi Stream"| INF
    RET <-->|"Handshake + SyncMerkleSubtreeV2"| REPO
```

---

## Reading Order

1. **[Storage Layout & Content-Addressed State DAG](01-storage-and-state-dag.md):** How `state.vscdb`, `composerData` (`_v: 18`), UI bubble chunks, `conversationState` Protobuf fields, dual JSON/Protobuf `agentKv:blob:<sha256>` objects, and `.jsonl` transcript mirrors fit together.
2. **[Gemini 4 Neon Integration](02-gemini-4-neon-integration.md):** How Cursor configures, prompts, and drives `gemini-4-neon` (`gemini-4-neon-high`), including `geminiThoughtSignature` plumbing, `AckNotification`, edit tool selection, `Gemini38ToolEfficiencySection`, and the millisecond trace of session `f8a2ab8d-52e7-4749-a8f6-76131eca37cf`.
3. **[Tool Architecture, Dynamic Namespaces & Output Spilling](03-tool-architecture-and-dynamic-tools.md):** Static vs. dynamic tool partitioning (`GetDynamicTools` / `CallDynamicTool`), Smart Mode shell/MCP review gates, `agent-tools/*.txt` output spilling, and `terminals/*.txt` state files.
4. **[Memory, Codebase Indexing & Search](04-memory-indexing-and-search.md):** Persistent `AgentStores` (`100 MiB` ETag-synced directories), rules/skills ranking, `conversation-search.db` FTS5 indexing, and `cursor-retrieval` (Merkle trees, 256-dim SimHash index sharing, path encryption).
5. **[Prompt Caching & Speculative Compaction](05-caching-and-compaction.md):** `systemPromptFingerprint`, `PromptPrefixObserver`, `deferUserInfoCatalogRerender` tail deltas, `RootPromptBlobCache`, Zstd wire compression, and two-threshold (`Start` vs. `Persist`) background summarization.
6. **[Takeaways for OpenAgents](06-openagents-takeaways.md):** Concrete architectural patterns adopted in Wave 1 (`#14250`–`#14258`), Wave 2 priorities, and pitfalls to avoid in OpenAgents Desktop, `web/`, and our Gemini 4 Neon coding-agent harness.
7. **[Wave 1 Empirical Validation & Wave 2 `daemon.cjs` Adaptations](07-wave2-adaptations-and-ablation-learnings.md):** Paired live `google/gemini-4-neon` ablation results from Wave 1 (`16c86c62ec`), why unconditional workspace-tree prompt injection lost while `12K` disk-spill previews and dynamic tools won, and a deep source-level audit of 10 next-wave `daemon.cjs` mechanisms (`Gemini38ToolEfficiencySection`, `LongReasoningReminder`, `SingleMessageLoopDetector`, `IdleModelSamplePreempter`, `SummarizationGrowthGuard`, lazy rules / `2%` skill budget, `explore` & `subagent-fork` routing, `FileOperationLockManager`, MCP disk projection, and `4 KiB` Project Brain `context-card.json`).
8. **[Color Schemes, Design System, Window Chrome & Atomic UI](08-color-schemes-and-design-system.md):** Exact hex/RGBA palettes across all seven bundled `theme-cursor` themes, the `@anysphere/tokens` OKLCH core palette & semantic mixing ladders, Electron macOS `vibrancy: "sidebar"` + Glass surface washes, typography/optical-tracking scales, and off-thread worker architecture.
9. **[CSS Design Tokens, Cascade Layers & Verbatim Rules](09-css-tokens-and-verbatim-rules.md):** `@layer` cascade contract, verbatim `:root` static scale tokens, Classic vs. High-Contrast vs. Glass `color-mix()` rules, agent mode color-coding (`chat`, `plan`, `spec`, `debug`, `background`, `multitask`), double-inset hairlines, and verbatim `@keyframes` motion curves.
10. **[UI Components: Anatomy, DOM Contracts & State Machines](10-ui-components-anatomy-and-states.md):** `data-*` slot catalog, DOM hierarchies, and state machines for `PromptInput` (including Dynamic Island & Glass blur), Submit/Stop/Queue/Steer button, Mode & Model pickers, `ContextUsageTray`, `MentionChip`, `AgentTranscriptHumanBubble` checkpoint dimming, tool cards, queued/steered message trays, hunk-backed diffs, and Glass floating drawers.
11. **[Composer Rich-Text Input Editor Deep Dive](11-composer-input-editor-deep-dive.md):** 100%-recreation specification of Cursor's Meta Lexical (`aislash-editor`) -> `@anysphere/ui` TipTap v3 + ProseMirror migration (contrasted with Anthropic's `classic` -> `marlin` flip), `keeper` `EditorView` pooling + `< 1 ms` `riw` `history$` swap + lazy `doc.toJSON()` thunk, all 18 `PromptInput` + 16 sibling Markdown/Plan RTE extensions, `mentionNode`/`commandNode` schemas & `managedMentions` UUID guardian, `Piw` IME/selection resync & DOM event guards, 7-stage clipboard/anti-forgery/drop pipeline, `voicePending` streaming dictation, verbatim StyleX/Glass/Lexical CSS, and 3-way `#14259` `OAComposer` takeaways.
12. **[`@anysphere/ui` Package Audit & Complete Source Inventory](12-anysphere-ui-package-audit.md):** Exact on-disk bundle & Molten chunk locations + byte offsets inside `/Applications/Cursor.app`, all `54` subpath entrypoints, React 19 Compiler (`1,528` compiled functions) + StyleX/SCSS `@layer` injector (`uiPackageCss` / `uiPackageStyles.js`), `CSPContext` & Trusted Types policies, the SolidJS <-> React 19 shared-root island bridge (`react-bridge.js`), dual-grid `@anysphere/cursor-icons` factory, all `519` named exports of `workbench.anysphere-ui-automations.js`, the complete `729`-file `packages/ui/src/*` manifest, and the companion `229`-file `@anysphere/cursor-ui` boundary.
