# 07 — Wave 1 Empirical Validation & Wave 2 Cursor `3.31.15` Adaptations

Following the initial Cursor `3.31.15` storage and harness audit (`01`–`06`), we implemented the Wave 1 mechanisms in OpenAgents' OpenCode v2 + Gemini 4 Neon engine (`#14250`–`#14258`) and evaluated each mechanism in isolation via paired live `google/gemini-4-neon` leave-one-out ablations (`16c86c62ec`, `evals/paper-lab/opencode-v2-ablation-report.md`).

We then performed a second, deeper source-level pass over the **1,931 unminified first-party `__esm` modules** inside `/Applications/Cursor.app/Contents/Resources/app/extensions/cursor-agent-host/dist/agent-host-daemon/dist/bin/daemon.cjs` (`../agent/dist/*`, `../agent-core/dist/*`, `../agent-client/dist/*`, `../agent-exec/dist/*`, `../local-exec/dist/*`) to identify the next wave of high-leverage runtime, latency, cost, and subagent mechanisms to adapt into OpenAgents.

---

## 1. What Wave 1 Live Neon Ablations Taught Us About Cursor's Design

Testing our Wave 1 adaptations programmatically on live `google/gemini-4-neon` (`effectiveCostTokens = uncachedInput + 0.1 * cacheRead + 4.0 * (output + reasoning)`) validated six mechanisms immediately and exposed **two subtle traps** where deviating from Cursor's exact design cost tokens and latency:

| Mechanism Adapted | OpenAgents Target | Live `google/gemini-4-neon` Ablation Delta (`OFF -> ON`) | Lesson Learned |
|---|---|---|---|
| **Frozen Prefix + Tail `<context_delta>`** (`#14250`) | `oaHarnessCore.ts`, `oaWorkerHarnessPlugin.ts` | `prefixInvalidations: 4 -> 0`, `cacheHitPct: 28.0% -> 53.9%` (`+25.9 pp`), `effectiveCost: -22.4%` | Matches Cursor's `deferUserInfoCatalogRerender`: never mutate `system` or turn-0 context mid-session. |
| **Static `ack_notification` Tool** (`#14251`) | `oaWorkerHarnessPlugin.ts`, `OpenAgentsEngine.ts` | `Pass@1: 0/1 -> 1/1` (`+1` rescued), `wallMs: -26.1%` (`22.6s -> 16.7s`) | Keeping `ack_notification` statically present on every Google turn eliminates background-wakeup chatter without busting the tool-schema prefix hash. |
| **Two-Tier Dynamic Tools** (`#14252`) | `dynamicTools.ts`, `oaWorkerHarnessPlugin.ts` | `promptTokens: -44.8%` (`105.8k -> 58.4k`), `effectiveCost: -23.1%`, `wallMs: -22.5%` | Wins on **both** pure coding turns and active MCP discovery/invocation turns across 36 connected MCP tools. |
| **Persistent Stores + FTS5 `search_conversations`** (`#14256`) | `agentStores.ts`, `conversationSearch.ts` | `promptTokens: -68.5%` (`118.1k -> 37.2k`), `effectiveCost: -42.9%`, `wallMs: -41.3%` | Replaces slow ad-hoc shell/DB archaeology across 60 prior threads with 1 indexed FTS5 lookup + `.jsonl` slice read. |
| **Disk Tool-Output Spilling** (`#14255`) | `sessionArtifacts.ts`, `oaHarnessCore.ts` | *v1 (`36K` inline):* `150s` timeout (`0/1`)<br>*v2 (`12K` inline + line range):* `2/2` PASS, `promptTokens: -59.4%`, `effectiveCost: -47.6%`, `p_ms_01` `2.45x` faster | **Critical detail:** Spilling to disk only helps if the inline preview is aggressively shrunk (`12K` chars with exact `lines L_start..L_end` bounds) rather than keeping a `36K` inline body alongside `grep` follow-ups. |
| **Zstd `>= 32 KiB` Uplink Compression** (`#14257`) | `inference-compression.ts`, `neonProviderPlugin.ts` | `1.9x–5.47x` live wire compression (`383.6 KiB -> 70.1 KiB` in `1.06 ms` CPU), `-7.0%` cost | Base64 entropy guard (`<= 0.72` ratio) avoids wasting CPU on incompressible image/PDF attachments. |
| **Session-Start Structural Workspace Map** (`#14258`) | `workspaceIndex.ts`, `oaWorkerHarnessPlugin.ts` | *Unconditional prompt injection:* `0` tool calls saved (`12 -> 12`), **`+9.0%` higher cost**, **`+12.6%` slower** | **Why Cursor keeps `blob[0]` at `1,590` tokens:** Cursor writes `high_level_folder_description.txt` to disk for retrieval/orientation rather than injecting a file tree into `system`. Moving `openagents.workspace_map` to an on-demand dynamic tool eliminated the per-turn tax completely. |

### Remaining Bottlenecks Exposed by the Live Runs

Even with `25/25` live `exp` probes passing (`16/16` classic + `9/9` Wave 1 vs `0/16` raw `base`), the per-step traces highlighted four clear remaining inefficiencies:
1. **Multi-step Neon reasoning & over-exploration latency:** On `p_pc_01` and `p_sp_01`, `gemini-4-neon` occasionally spent `35–63s` across extra verification reads or long thinking bursts even when the edit was already clear.
2. **Mid-thinking user steer latency:** While `gemini-4-neon` streams `4–12s` of `reasoning` + `thought_signature` tokens before its first tool call, a user steer currently waits or collides with imminent write tools unless preempted cleanly.
3. **Single-stream generation runaway risk:** Inter-step `FireLoop` (`#14225`) blocks repeated `A-B-A-B-A` tool calls *between* turns, but cannot abort a single streaming completion stuck repeating lines/JSON substrings mid-generation.
4. **Subagent cost & workspace contention:** Spawning subagents on the parent `gemini-4-neon-high` model for read-only codebase search or past-chat lookup is needlessly expensive and slow compared to tiered fast-model routing and forked KV-cached prefixes.

Cursor `3.31.15` has dedicated, battle-tested modules in `daemon.cjs` addressing every single one of those gaps.

---

## 2. Ten High-Leverage Wave 2 Mechanisms Audited in `daemon.cjs`

### 2.1 `Gemini38ToolEfficiencySection` + Delayed `LongReasoningReminder`
- **Cursor modules:** `../agent/dist/prompts/gemini-helpers.js`, `../agent/dist/long-reasoning-reminder.js`
- **How Cursor implements it:**
  1. **`Gemini38ToolEfficiencySection`** replaces open-ended `<maximize_context_understanding>` on `isGemini3` models with seven concrete rules:
     - Self-imposed upfront call budget sized to the task (*"a small edit should take a handful of calls, a typical multi-file change a couple of dozen... When you reach the budget, stop exploring and finish with what you have"*).
     - Batch all independent `Read`/`Grep`/`Shell` calls in a single parallel step; sequence only data-dependent calls without placeholder arguments.
     - *"Read once, read enough"* — read a full file or one contiguous range; never re-read a path/range already in context.
     - Never repeat an identical tool call after an empty/error result; change query, path, or approach.
     - Chain dependent shell commands with `&&` in one call.
     - Group related edits to a file into one edit call; **never re-read a file just to confirm an edit**; run lints/tests once after a batch of edits rather than after each file.
  2. **`advanceLongReasoningReminder(config, pending, reasoningTokens)`** tracks per-step `reasoningTokens` (`agent.long_reasoning_reminder.lifecycle`). When a step exceeds `config.thresholdTokens`, it schedules a coalesced tail `<system_reminder>` (optionally delayed by `delayCalls` steps so transient single-step hard thinking is not penalized) nudging the model to keep reasoning concise and act directly.
- **Adaptation for OpenAgents:** Add an ablatable `toolEfficiencyPrompt: boolean` + `longReasoningReminderTokens: number` mode in `oaHarnessCore.ts` / `oaWorkerHarnessPlugin.ts` and benchmark it directly on our 25-probe Paper-Lab suite (`wallMs`, `toolCalls`, `effectiveCostTokens`, `Pass@1` non-regression).

---

### 2.2 In-Stream `SingleMessageLoopDetector` (Mid-Generation Runaway Abort)
- **Cursor modules:** `../agent/dist/loop-detection/single-message-loop-detector.js`, `../agent/dist/loop-detection/json-string-content-stream.js`, `../agent/dist/loop-detection/loop-nudge-middleware.js`
- **How Cursor implements it:**
  - Unlike inter-turn tool-call loop detectors, `SingleMessageLoopDetector` inspects streamed assistant text and streamed JSON tool-call string arguments **character-by-character during SSE streaming** under a strict CPU budget (`MAX_CHECK_TIME_MS`).
  - Maintains ring buffers of recent lines (`MAX_LINE_QUEUE_SIZE = 50 * MULTI_LINE_LOOP_MIN_REPETITIONS`) and period-match run-length tables (`periodMatchRunLengths` for single-line period-$p$ repeats satisfying $k \ge \text{minReps}$ and $p \cdot k \ge \text{minPTimesK}$, plus `multiLinePeriodMatchRunLengths` for multi-line block repeats).
  - Explicitly exempts legitimate repetitive structures so ASCII tables, markdown code fences (`insideCodeFence`), box-drawing borders (`BOX_DRAWING_CHARS`), and short binary bit tables (`BINARY_LIKE_MULTI_LINE_MIN_TOTAL_CHARS = 384`) do not trigger false positives.
  - Pairwise with `createLoopNudgeMiddleware` (`changedResultsMinRepetitions`, `progressMinRepetitions`, `outboundMessageFlood`, `repetitionTolerantTools`), Cursor distinguishes zero-progress repetition from legitimate polling/pagination tools.
- **Adaptation for OpenAgents:** Wire a lightweight streaming period detector into `neonProviderPlugin.ts` / `psionicProviderPlugin.ts` SSE transforms so degenerate repeating generations or runaway JSON tool arguments abort immediately at ~500 wasted tokens instead of running to `max_tokens` (`32K–64K` output tokens at `4x` billing weight).

---

### 2.3 `IdleModelSamplePreempter` (Zero-Waste Mid-Thinking User Steer)
- **Cursor modules:** `../agent/dist/steer-idle-sample-preemption.js`, `../agent-core/dist/conversation-actions/steer-outbox.js`, `../agent-host/dist/kernel/turn-steering.js`, `../agent-host/dist/kernel/send-now.js`
- **How Cursor implements it:**
  ```mermaid
  sequenceDiagram
      participant U as User Steer ("Send Now")
      participant P as IdleModelSamplePreempter
      participant S as RunInference Stream (Neon)
      participant T as Tool Executor

      S-->>P: Stream chunks: reasoning / reasoning-signature
      Note over P: phase = "thinking" (idle = true, zero text/tool output)
      U->>P: User submits steer message
      P->>S: Abort after graceMs (reason = "steer_preempted_idle_sample")
      Note over P,T: Zero files mutated; partial reasoning discarded cleanly
      P->>S: Immediately start new turn with user steer appended
  ```
  - Categorizes stream chunks into `THINKING_CHUNK_TYPES` (`reasoning`, `reasoning-signature`, `redacted-reasoning`) vs. `IDLE_ENDING_CHUNK_TYPES` (`text-delta`, `tool-call-streaming-start`, `tool-call-delta`, `tool-call`).
  - Also supports `toolCallWrite` (`graceMs`, `eligibleToolNames`): if a steer arrives while the model has only streamed `thinking` (or just started streaming a mutating `Write`/`StrReplace` call within `graceMs` before execution), it cancels the in-flight HTTP stream (`STEER_IDLE_SAMPLE_PREEMPTED_REASON = "steer_preempted_idle_sample"`) and folds the user's steer into the prompt immediately rather than letting stale tool calls execute first.
- **Adaptation for OpenAgents:** In `OpenAgentsEngine.steerEffect()`, detect when the active session is still in pre-tool `thinking` / `no_output` phase and preempt the in-flight Neon/Psionic fetch immediately so user course-corrections take effect in `< 200 ms` instead of waiting `10–25s` for a stale step to finish.

---

### 2.4 Post-Compaction `SummarizationGrowthGuard` (`50,000`-Token Floor)
- **Cursor modules:** `../agent/dist/summarization-growth-guard.js`, `../agent/dist/summarization-stale-tokens.js`
- **How Cursor implements it:**
  - Defines `MIN_GROWTH_TOKENS_AFTER_OVER_LINE_COMPACTION = 50_000`.
  - Tracks `messageCountAtLastCompaction` and computes `growthTokens = estimateGrowthTokens(messagesSinceLastCompaction)`.
  - If a session's static prefix + summary already sits above the speculative `Start` watermark right after compaction (`isOverStartLine(usedTokens - growthTokens)`), the orchestrator suppresses re-triggering speculative summarization until `growthTokens >= 50_000` new tokens have accumulated.
  - Meanwhile, `summarization-stale-tokens.js` invalidates cached token estimates when tool outputs are spilled or pruned so compaction decisions never fire on stale pre-spill token counts.
- **Adaptation for OpenAgents:** Add `minGrowthTokensAfterCompaction = 50_000` to `SpeculativeCompactionManager` (`speculativeCompaction.ts`) so large-rule or multi-compaction sessions never enter background summarization thrash loops.

---

### 2.5 Lazy Scoped Rules & Usage-Ranked `2%` Skill Catalog Budget
- **Cursor modules:** `../agent-client/dist/request-context-lazy-rule-bodies.js`, `../agent/dist/utils/scoped-rule-filtering.js`, `../agent/dist/prompts/skill-catalog-budget.js`, `../agent/dist/prompts/skill-catalog-usage-rank.js`
- **How Cursor implements it:**
  - **Skill Catalog Budgeting (`skill-catalog-budget.js`):**
    - Caps total `<agent_skills>` prompt footprint at `INITIAL_SKILL_CATALOG_CONTEXT_FRACTION = 0.02` (`2%` of the model's context window; e.g., `6,000` tokens at `300k` or `256` tokens at `12.8k` local context).
    - Allocates `USAGE_PINNED_BUDGET_FRACTION = 0.5` (`50%` of the budget) to the user's most recently/frequently activated skills (`skill-catalog-usage-rank.js`).
    - Progressively degrades lower-ranked skills: truncating descriptions (`480` chars -> `24` chars), collapsing skills below `BRIEF_DESCRIPTION_PATH_ONLY_THRESHOLD = 80` chars to `{name, path}` only, and capping omitted-directory notices at `MAX_OMITTED_DIRECTORY_COUNT = 5`.
  - **Lazy & Actor-Scoped Rules (`LazyRuleBodiesGate`, `scoped-rule-filtering.js`):**
    - Filters rules by YAML frontmatter (`globs`, `alwaysApply`, and `metadata.scopedTo` actor email matching in monorepos where team sub-orgs own distinct rules).
    - Strips non-matching rule bodies out of turn-0 context (`LAZY_RULE_BODIES_HEADER`), exposing compact descriptions + file paths so the agent reads full rule markdown only when touching matching directories.
- **Adaptation for OpenAgents:** Enforce a `2%` context-window budget + MRU usage ranking on skill/rule catalog injection in `OpenAgentsEngine` (especially critical on `8K–32K` local Psionic models as well as keeping Neon's turn-0 prefix lean).

---

### 2.6 Specialized Subagent Routing, Conversation Forking & Bounded Grind-Swarms
- **Cursor modules:** `../agent/dist/tools/core/subagent/explore-subagent.js`, `../agent/dist/tools/cloud-agents/subagent/past-conversation-explorer-subagent.js`, `../agent/dist/tools/core/subagent/subagent-fork.js`, `../agent/dist/tools/core/subagent/grind-swarm-subagent.js`
- **How Cursor implements it:**
  1. **Tiered Model Routing per Subagent Role:**
     - `explore-subagent.js` (`preserveTaskTool: false`, thoroughness levels `"quick" | "medium" | "very thorough"`) defaults to `[GROK_4_5_HIGH_FAST, SubagentComposerModelId.fast, ...]` rather than the parent's heavy reasoning model unless `inheritParentModel` is explicitly requested.
     - `past-conversation-explorer-subagent.js` isolates `SearchConversations` + `.jsonl` transcript archeology inside a cheap child window, returning only distilled citations and decisions to the parent.
     - Additional built-in specialists include `ci-investigator-subagent`, `security-review-subagent`, `debug-subagent`, and `video-review-subagent` (routing `<= 1 GiB` video inspection to Gemini when a non-Gemini parent cannot read video).
  2. **Bounded Parent Forking (`subagent-fork.js`):**
     - `truncateForkedConversationState(state, rootPromptMessages, forkTurns)` clones `[...rootPromptMessagesJson.slice(0, first), ...rootPromptMessagesJson.slice(start)]` (preserving the exact frozen `system` + `user_info` prefix for KV cache reuse when sharing the parent model, or rendering `<parent_conversation>` XML with `<relayed>` tags when crossing models!).
  3. **Write-Confined Grind-Swarm (`grind-swarm-subagent.js`):**
     - Separates `coordinator-agent` (`role: "planner"`, `preserveTaskTool: true`) from `worker-agent` (`role: "worker"`, git commands forbidden), isolates scratch coordination state per instance (`computeAllowedWritePaths: [swarm-agents/<instanceId>]`), and enforces `continuationPolicy: { idleThreshold: 3, maxLoops: 100 }` with an explicit `escapeToken` (`swarmEscapeHatchMessage`) to prevent zombie swarms.
- **Adaptation for OpenAgents:** Route read-only `explore` and `conversation_recall` subagents to fast/low-cost tiers (`gemini-4-neon` low-effort / Flash or local Psionic) while keeping the parent session on `gemini-4-neon` high-effort, and support `forkTurns` prefix-preserving subagent forks.

---

### 2.7 Per-Path `FileOperationLockManager` & `RipwalkTtlCache`
- **Cursor modules:** `../agent/dist/tools/core/file-operation-lock-manager.js`, `../local-exec/dist/ripwalk-cache.js`
- **How Cursor implements it:**
  - **`FileOperationLockManager`:** Maintains a fair FIFO `waitQueue` (`nextAcquisitionOrder: BigInt`) of per-file locks (`lockedFiles: Set<string>`) plus an `exclusiveLockActive` barrier (for repo-wide operations like checkpoint restore or `git` mutations), wired to `ctx.signal` (`AbortSignal`) so cancelled tool calls cleanly splice themselves out of the wait queue without deadlocking.
  - **`RipwalkTtlCache`:** Caches directory/ignore walk results in memory keyed by `{root, searchPaths, includeGlobs, excludeGlobs, caseSensitive, cursorIgnoreFiles, sandboxPolicy, noIgnoreVcs, followSymlinks}` for `DEFAULT_RIPWALK_CACHE_TTL_MS` (invalidated on file writes), eliminating redundant filesystem walks when the model issues 4–6 parallel `Glob` / `Grep` calls in a single turn.
- **Adaptation for OpenAgents:** Add per-canonical-path write mutexes in `oaWorkerHarnessPlugin.ts` (`execute.before` / `execute.after` around `edit`/`write`/`apply_patch`) so parallel tool batches and concurrent subagents never interleave read-modify-write edits on the same file.

---

### 2.8 File-Projected MCP Disk Catalog & Two-Step Smart Mode Approval Retry
- **Cursor modules:** `../agent-exec/dist/mcp-disk-catalog.js`, `../agent/dist/utils/mcp-file-system.js`, `../agent/dist/tools/mcp/mcp-review-gate.js`, `../agent-exec/dist/smart-mode-classifier.js`
- **How Cursor implements it:**
  - Projects connected MCP namespaces onto disk at `<project>/mcps/<server>/{SERVER_METADATA.json, INSTRUCTIONS.md, tools/<tool>.json, resources/<name>.json}` so complex MCP server documentation and resource catalogs stay out of prompt headers and can be searched with standard `Glob`/`Grep`/`Read`.
  - When Smart Mode flags an ambiguous or mutating dynamic/MCP call, `mcp-review-gate.js` **does not immediately block on a modal UI prompt**. Instead, it returns a fast tool-level `<system_reminder>` instructing the model to either (a) use a safer read-only alternative, or (b) re-invoke the exact call with `requestSmartModeApproval: true` and `smartModeBlockReason` copied verbatim—cutting false-positive permission interruptions dramatically.
- **Adaptation for OpenAgents:** Project connected MCP `INSTRUCTIONS.md` and `resources/*.json` under `<sessionsDir>/mcps/<namespace>/` alongside our `DynamicToolRegistry`, and adopt two-step explicit escalation for non-allowlisted MCP mutations.

---

### 2.9 Live 8-Category `promptTokenBreakdown` & Interactive Context Usage Tree
- **Cursor modules:** `../agent-core/dist/prompt-context-usage/categories.js`, `../agent/dist/utils/prompt-token-breakdown.js`, `../agent/dist/utils/prompt-context-tool-tree.js`
- **How Cursor implements it:**
  - Computes an 8-bucket breakdown on every step (`system_prompt`, `tools`, `rules`, `skills`, `mcp`, `subagents`, `summarized_conversation`, `conversation`) plus a hierarchical `promptContextUsageTree` (`schemaVersion: 2`) attributing exact char/token counts to individual static tools, rules, skills, and MCP namespaces.
- **Adaptation for OpenAgents:** Emit this exact 8-category token breakdown in `OpenAgentsEngine.getDiagnostics()` and `bench-opencode-neon.mjs` scorecards (and surface it in Desktop's context-usage pill) so prompt bloat in rules, skills, or tool schemas is immediately visible per turn.

---

### 2.10 Bounded `4 KiB` Project Brain `context-card.json` & Safe Goal Continuation
- **Cursor modules:** `../agent-core/dist/project-brain/context-card.js`, `../agent-core/dist/goal-continuation.js`, `../agent/dist/actions/goal-continuation-action-handler.js`
- **How Cursor implements it:**
  - **`context-card.json` (`BRAIN_CONTEXT_CARD_MAX_LENGTH = 4096` bytes):** Rather than injecting an auto-generated list of filenames (which our `#14258` ablation proved adds `+9%` cost for zero tool savings because `Glob`/`Grep` already finds files in 1 call), Cursor caps `context-card.json` at **4 KiB (`~1,000` tokens)** of high-signal semantic invariants: exact build/test commands, non-obvious architecture boundaries, and verified pitfalls—information `Glob` cannot infer from filenames alone.
  - **`evaluateGoalContinuation(snapshot)`:** Before firing an autonomous `/goal` continuation turn, verifies `GOAL_STATUS_ACTIVE`, strict `agentSessionId` ownership, and `!hasBlockingPendingToolCalls(pendingToolCallMessages)` so background continuations never race pending approvals or active tool batches.

---

## 3. Prioritized Adaptation & Ablation Roadmap for OpenAgents

Every Wave 2 adaptation below is paired with a concrete target in `web/src/opencode/` and a falsifiable live `google/gemini-4-neon` Paper-Lab gate:

| Priority | Adaptation | Target Module(s) | Status & Empirical Verification |
|---|---|---|---|
| **P0** | **`Gemini38ToolEfficiencySection` + `LongReasoningReminder`** | `oaHarnessCore.ts`, `oaWorkerHarnessPlugin.ts` | **SHIPPED & VERIFIED:** Cut live `google/gemini-4-neon` `effectiveCostTokens` by **`-18.9%`** (`132,006 -> 107,046`, `5/5` probes improved; `p_sp_01` `52.7s -> 25.1s`, `2.10x` faster) with `5/5` `Pass@1` and `0` prefix invalidations. |
| **P0** | **`SingleMessageLoopDetector` (Mid-Stream Runaway Abort)** | `oaHarnessCore.ts`, `neonProviderPlugin.ts` | **SHIPPED & VERIFIED:** Aborts runaway SSE streams in `< 500 ms` with multi-frame arming + `minPeriod >= 4` `tool_json` padding exemption (`0` false positives across `9,000`-byte `write` calls). |
| **P0** | **`SummarizationGrowthGuard` (`50K` Floor)** | `speculativeCompaction.ts`, `oaWorkerHarnessPlugin.ts` | **SHIPPED & VERIFIED:** Suppresses back-to-back speculative compactions when post-compaction baseline exceeds `startRatio` until `>= 50,000` new tokens accumulate (`compactionGrowthGuardSkips`). |
| **P1** | **`IdleModelSamplePreempter` (Mid-Thinking User Steer)** | `OpenAgentsEngine.ts`, `neonProviderPlugin.ts` | **SHIPPED & VERIFIED:** Preempts in-flight `thinking` / `no_output` streams in `< 400 ms` (`steerPreemptions`) with zero spurious error events. |
| **P1** | **Per-Path `FileOperationLockManager` + Disk MCP Projection** | `oaHarnessCore.ts`, `sessionArtifacts.ts`, `oaWorkerHarnessPlugin.ts` | **SHIPPED & VERIFIED:** Serializes concurrent same-file `write`/`edit`/`patch` calls in FIFO order while allowing parallel distinct-file writes, and projects MCP metadata/`INSTRUCTIONS.md`/`tools/*.json` to `<session>/mcps/`. |
| **P1** | **Tiered Subagent Routing (`explore` / `past_chat`) + `forkTurns`** | `OpenAgentsEngine.ts`, `oaWorkerHarnessPlugin.ts` | Next up: route read-only repo/transcript exploration subagents to fast/low-cost tiers and support `forkTurns` prefix-preserving subagent forks. |
| **P2** | **Usage-Ranked `2%` Skill & Lazy Scoped Rule Budget + 8-Bucket Token Tree** | `oaHarnessCore.ts`, `OpenAgentsEngine.ts`, `oaWorkerHarnessPlugin.ts` | **SHIPPED & VERIFIED:** `budgetSkillAndRuleCatalog` (`2%` cap, `50%` MRU-pinned, lazy conditional rule pointers) + live 8-bucket `promptTokenBreakdown` populated on every `context` step. |
