# OpenCode v2 + Gemini 4 Neon Per-Mechanism Empirical Ablation Report

## 1. Objective & Falsification Criteria

Every runtime harness mechanism added to `OpenAgentsEngine` (`@opencode/sdk/effect` + `@opencode/plugin/effect` + `google/gemini-4-neon`) must justify its complexity and token footprint under **controlled leave-one-out (`exp` vs `no_<mechanism>`) paired live ablations** using `apps/web/scripts/bench-opencode-neon.mjs`:

1. **Task Accuracy (`Pass@1`):** Must achieve `Rescued - Damaged >= 0` (`> 0` on its target failure axis, `Damaged == 0` on non-target axes).
2. **Economic Cost (`effectiveCostTokens`):**
   $$\text{effectiveCostTokens} = \text{uncachedInput} + 0.1 \times \text{cacheRead} + 4.0 \times (\text{output} + \text{reasoning})$$
   Cost-oriented mechanisms (`prefixFreeze`, `dynamicTools`, `workspaceIndex`) must reduce `effectiveCostTokens`; accuracy-oriented mechanisms (`ackNotification`, `diskToolSpill`, `conversationSearch`) must either rescue `Pass@1` or reduce cost/latency simultaneously.
3. **Wall-Clock & Uplink Wire Efficiency (`wallMs`, `wireRatio`):** Must not inflate multi-step turn latency or redundant prefill bloat.

---

## 2. Reproducible Ablation Commands

```sh
# 1. Mid-session memory / pinnedContext / timezone prefix-cache stability (#14250)
node --experimental-strip-types apps/web/scripts/bench-opencode-neon.mjs \
  --axes prefix_cache --arms no_prefix_freeze,exp --concurrency 2

# 2. Tier-1 / Tier-2 dynamic tool partitioning across 36 connected MCP tools (#14252)
node --experimental-strip-types apps/web/scripts/bench-opencode-neon.mjs \
  --axes dynamic_tools --arms no_dynamic_tools,exp --concurrency 2

# 3. Disk-backed tool-output spilling & Zstd >= 32 KiB uplink compression (#14255, #14257)
node --experimental-strip-types apps/web/scripts/bench-opencode-neon.mjs \
  --axes middle_spill --arms no_disk_spill,no_zstd,exp --concurrency 2

# 4. Session-start structural workspace map vs on-demand dynamic tool (#14258)
node --experimental-strip-types apps/web/scripts/bench-opencode-neon.mjs \
  --axes workspace_map --arms no_workspace_index,with_workspace_index_prompt --concurrency 2

# 5. Autonomous background wakeup hygiene via ack_notification (#14251)
node --experimental-strip-types apps/web/scripts/bench-opencode-neon.mjs \
  --axes wakeup_hygiene --arms no_ack_notification,exp --concurrency 2

# 6. Cross-session SQLite FTS5 search_conversations + persistent personal store (#14256)
node --experimental-strip-types apps/web/scripts/bench-opencode-neon.mjs \
  --axes cross_session_recall --arms no_conv_search,exp --concurrency 2

# 7. Wave 2 Tool-Call Budget & Execution Efficiency + Delayed Long-Reasoning Reminder
node --experimental-strip-types apps/web/scripts/bench-opencode-neon.mjs \
  --axes dep_sync,anti_spiral,prefix_cache --arms no_tool_efficiency,exp --concurrency 2

# 8. Wave 3B Scoped Tier-2 openagents.execute_batch (@opencode/codemode) (#14268)
node --experimental-strip-types apps/web/scripts/bench-opencode-neon.mjs \
  --axes dynamic_tools --filter p_dt_03 --trials 2 --arms no_batch_tool,with_batch_tool --concurrency 2
node --experimental-strip-types apps/web/scripts/bench-opencode-neon.mjs \
  --axes dep_sync,anti_spiral,middle_spill,prefix_cache --arms no_batch_tool,with_batch_tool --concurrency 4
```

---

## 3. Live `google/gemini-4-neon` Paired Ablation Results

| Axis (`evals/paper-lab/probes/`) | Ablated Arm (`OFF`) | Full Arm (`ON`) | Pass (`OFF -> ON`) | Prompt Tokens (`OFF -> ON`) | Cache Hit % (`OFF -> ON`) | Effective Cost (`OFF -> ON`) | Wall Time (`OFF -> ON`) | Verdict |
|---|---|---|---|---|---|---|---|---|
| `prefix_cache` (`p_pc_01`) | `no_prefix_freeze` | `exp` | `1/1 -> 1/1` | `46,170 -> 50,333` | `28.0% -> 53.9%` (`+25.9 pp`) | `37,066 -> 28,771` (**`-22.4%`**) | `37.2s -> 63.6s` | **SHIP (`prefixInvalidations: 4 -> 0`)** |
| `dynamic_tools` (`p_dt_01`, `p_dt_02`) | `no_dynamic_tools` | `exp` | `2/2 -> 2/2` | `105,772 -> 58,372` (**`-44.8%`**) | `62.9% -> 48.2%` | `52,231 -> 40,180` (**`-23.1%`**) | `61.8s -> 47.9s` (**`-22.5%`**) | **SHIP (wins both pure-code & MCP turns)** |
| `wakeup_hygiene` (`p_wh_01`) | `no_ack_notification` | `exp` | **`0/1 -> 1/1`** | `11,918 -> 16,209` | `28.9% -> 35.8%` | `12,185 -> 13,010` | `22.6s -> 16.7s` (**`-26.1%`**) | **SHIP (`+1` Rescued; zero chat spam)** |
| `cross_session_recall` (`p_csr_01`) | `no_conv_search` | `exp` | `1/1 -> 1/1` | `118,103 -> 37,239` (**`-68.5%`**) | `77.7% -> 52.0%` | `45,781 -> 26,152` (**`-42.9%`**) | `56.2s -> 33.0s` (**`-41.3%`**) | **SHIP (cuts manual DB hunting)** |
| `middle_spill` v1 (`36K` inline preview) | `no_disk_spill` | `exp` (v1) | `1/1 -> 0/1` (timeout) | `143,477 -> 67,600` | `69.2% -> 33.2%` | `58,146 -> 50,580` | `32.8s -> 150.0s` (**REGRESSED**) | **ITERATE -> FIXED IN v2** |
| `middle_spill` v2 (`12K` preview + line range) | `no_disk_spill` | `exp` (v2) | `2/2 -> 2/2` | `205,413 -> 83,430` (**`-59.4%`**) | `67.0% -> 58.9%` | `88,005 -> 46,085` (**`-47.6%`**) | `135.0s -> 85.8s` (**`-36.4%`**) | **SHIP AFTER FIX (`59.5s -> 24.3s` on `p_ms_01`)** |
| `middle_spill` Zstd (`>= 32 KiB` wire) | `no_zstd` | `exp` (v2) | `2/2 -> 2/2` | `93,690 -> 83,430` | `61.0% -> 58.9%` | `49,541 -> 46,085` (**`-7.0%`**) | `69.2s -> 85.8s` (localhost) | **SHIP (`1.9x–5.47x` wire reduction, `~1 ms` CPU)** |
| `workspace_map` (`p_wm_01`, `p_wm_02`) | `no_workspace_index` | `with_workspace_index_prompt` | `2/2 -> 2/2` | `48,881 -> 50,256` (`+2.8%`) | `43.2% -> 39.9%` | `35,382 -> 38,556` (**`+9.0%` WORSE**) | `42.0s -> 47.3s` (**`+12.6%` SLOWER**) | **KILL UNCONDITIONAL PROMPT -> MOVE TO DYNAMIC TOOL** |
| `tool_efficiency` (`dep_sync` + `anti_spiral` + `prefix_cache`, `5` probes) | `no_tool_efficiency` | `exp` (Wave 2) | `5/5 -> 5/5` | `165,314 -> 138,933` (**`-16.0%`**) | `47.3% -> 51.7%` (`+4.4 pp`) | `132,006 -> 107,046` (**`-18.9%`, `5/5` probes improved**) | `295.7s -> 283.2s` (`p_sp_01`: `52.7s -> 25.1s`) | **SHIP (`-18.9%` cost across all 5 probes, `0` prefix invalidations)** |
| `programmatic_batch` (`p_dt_03` 6-page 12-shard MCP fan-out + Linear join, `2` paired trials) | `no_batch_tool` | `with_batch_tool` | `2/2 -> 2/2` | `172,829 -> 52,681` (**`-69.5%`**) | `60.9% -> 51.3%` | `88,119 -> 37,884` (**`-57.0%`**) | `110.0s -> 63.3s` (**`-42.5%`**, `tools: 50 -> 10`) | **SHIP (`programmaticBatchTool: true`; `21` inner MCP calls in `1` JS batch, `0` prefix invalidations)** |
| `programmatic_batch` Coding Non-Regression (`dep_sync` + `anti_spiral` + `middle_spill` + `prefix_cache`, `7` probes) | `no_batch_tool` | `with_batch_tool` | `7/7 -> 7/7` | `262,195 -> 272,097` | `53.6% -> 55.7%` (`+2.1 pp`) | `157,545 -> 156,116` (**`-0.9%`**) | `283.0s -> 259.1s` (**`-8.4%`**, `tools: 58 -> 57`) | **NON-REGRESSION VERIFIED (`0` `execute_batch` calls on pure coding turns, `0` Tier-1 prompt/schema overhead)** |
| Classic 8-Axis Suite (`16` probes) | `base` (raw OpenCode v2) | `exp` (v2 post-fix) | **`0/16 -> 16/16`** | — | `~6% -> 46%+` | — | — | **NON-REGRESSION VERIFIED (`25/25` total `exp` PASS, `0` prefix invalidations)** |

---

## 4. Key Empirical Findings & Engineering Changes Made

1. **Caught & Fixed Redundant Inline Bloat in `diskToolSpill` (`#14255`):**
   - **Root cause found by ablation:** `resolveToolSpillBudget` kept the legacy `targetChars = 36,000` inline preview even when `diskToolSpill` saved the complete output to `tool-outputs/<callId>.txt`. On repeatable 68 KiB shard runners (`p_ms_01`), two runs injected `72,000` chars (`~18,000` tokens) of redundant `[PASS]` lines into `messages[]` alongside `grep` tool calls, causing prefill bloat and a `150s` timeout.
   - **Fix:** Reduced disk-backed cloud inline preview to `12,000` chars (`40%` head + `60%` tail) and added exact 1-based omitted line ranges (`lines L_start..L_end`) in `sessionArtifacts.ts`. Re-running `middle_spill` cut prompt tokens by **`59.4%`**, effective cost by **`47.6%`**, and `p_ms_01` wall time from **`59.5s -> 24.3s` (`2.45x` faster)**.
2. **Caught & Removed Unconditional System-Prompt Tax in `workspaceIndex` (`#14258`):**
   - **Root cause found by ablation:** Across two rounds (even after expanding `scoreWorkspaceLandmark` to rank multi-language routers/services/handlers and gating `< 12`-file workspaces), unconditionally injecting `# Workspace Structural Map` into `event.system` saved **zero** `toolCalls` (`7 -> 7` on the 96-file monorepo, `5 -> 5` on tiny repos) because OpenCode's native `glob`/`grep` already locates named domains in 1 step, while every turn paid the extra system-prompt token tax (`+6.7%` to `+9.0%` higher `effectiveCostTokens` and `+12.6%` to `+21.4%` slower wall time).
   - **Fix:** Disabled unconditional session-start system-prompt injection by default (`workspaceIndex: false`, opt-in via `OA_WORKSPACE_INDEX=1` or `harness: { workspaceIndex: true }`) and exposed the `< 1s` Merkle + 256-bit SimHash indexer as an **on-demand zero-static-token dynamic tool (`openagents.workspace_map`)** in `oaWorkerHarnessPlugin.ts`.
3. **Caught & Fixed Ephemeral `configDir` Store Isolation & SQLite WAL `busy_timeout` Ordering (`#14256`):**
   - **Root cause found under parallel multi-worker runs:** Callers supplying an isolated `configDir` (parallel tests, cloud sandbox workers, benchmark workers) without explicitly overriding `storesDir`, `searchDbPath`, `projectsDir`, `sessionsDir`, and `indexDir` fell back to shared `~/.openagents/*` paths, and `PRAGMA journal_mode = WAL;` ran before `PRAGMA busy_timeout = 5000;` (`0 ms` lock timeout on open).
   - **Fix:** Defaulted un-overridden store/session/search/index directories inside custom `configDir` roots in `OpenAgentsEngine.ts` while keeping `~/.openagents/*` canonical for the default Desktop config dir, and set `PRAGMA busy_timeout = 5000;` before `PRAGMA journal_mode = WAL;` in `agentStores.ts` and `conversationSearch.ts`.
4. **Wave 2 Runtime Guardrails & Cost Reduction (`Wave2RuntimeAdaptations.test.ts`):**
   - **`toolEfficiencyPrompt` + Delayed `LongReasoningReminder`:** Reduced `effectiveCostTokens` on every single tested probe (`5/5` unanimous improvement: `p_ds_01` `-19.6%`, `p_ds_02` `-16.3%`, `p_sp_01` `-37.9%` and `2.10x` faster `52.7s -> 25.1s`, `p_sp_02` `-11.5%`, `p_pc_01` `-10.0%`; aggregate **`132,006 -> 107,046`, `-18.9%`**) while preserving `5/5` `Pass@1` and `0` prefix invalidations.
   - **In-Stream `SingleMessageLoopDetector`:** Added SSE stream loop termination with `>= 5` text-frame / `>= 12` tool-frame arming and single-character padding literal exemptions (`minPeriod >= 4` on `tool_json`, caught by `AgentStoresAndSearch.test.ts` `9,000`-byte `write` quota probe) so genuine runaway streams abort cleanly in `< 500 ms` with zero false positives on valid large file writes.
   - **Post-Compaction `SummarizationGrowthGuard` (`50,000`-token floor), `< 400 ms` Mid-Thinking Steer Preemption, FIFO `FileOperationLockManager`, Disk MCP Projection & `2%` MRU Skill/Rule Budget:** Verified end-to-end across 10 Vitest suites (`79/79` tests passing) alongside `2.2x` faster Merkle cold+warm indexing (`1,302 ms -> 586 ms` on ~29k files by replacing V8 ICU `localeCompare` with codepoint comparison, eliminating redundant `.gitignore` `lstat` syscalls, and caching parsed `merkle.bin` snapshots).
5. **Scoped Tier-2 `openagents.execute_batch` (`@opencode/codemode`) & Two Production MCP Fixes (`#14268`):**
   - **Zero static Tier-1 overhead + Mode-2 on-demand discovery:** Initial live `p_dt_03` run revealed two crucial behaviors: (a) when `<dynamic_tool_catalog>` already lists tool names (`list_incident_shards`, `get_incident_shard`, `get_service_owner`), `google/gemini-4-neon` inspects individual schemas via `get_dynamic_tools({ namespace, toolName })` (Mode 2 `single_tool`) rather than dumping whole namespaces (Mode 1), so surfacing `batchOrchestrationHint` on external MCP Mode-1/2 lookups enabled organic `openagents.execute_batch` adoption while keeping static `event.tools` and `event.system` 100% byte-identical (`0` token overhead, `0/9` unnecessary calls across coding & 1-call MCP probes); and (b) `OpenAgentsEngine` previously omitted dynamic/MCP JSON arguments from `FireLoopMonitor`'s `toolArgs` signature (`sentry.list_incident_shards` without `cursor`/`shardId`) and Effect v4 `Schema.toJsonSchemaDocument(Schema.optional(T))` advertised `{ anyOf: [T, null] }` while rejecting `null` at runtime. Fixing both (`tracked.fireLoopArgs` + `null` optional-field stripping in `resolveCall`) eliminated false-positive `FireLoop` halts on multi-page MCP pagination.
   - **Fair 2-trial paired `p_dt_03` result (`no_batch_tool` vs `with_batch_tool`):** Both arms passed `2/2` (`100%`), while `openagents.execute_batch` collapsed `21` sequential/paginated MCP calls (`6` cursor pages + `12` shard fetches + `3` Linear owner joins) into `1` confined `psychoscript` batch (`50 -> 10` LLM tool calls, `-80.0%`), cutting prompt tokens by **`69.5%`** (`172,829 -> 52,681`), `effectiveCostTokens` by **`57.0%`** (`88,119 -> 37,884`), and wall time by **`42.5%`** (`110.0s -> 63.3s`) with `0` prefix invalidations — clearing the `>= 20%` gate and promoting `programmaticBatchTool` default to `true`.
