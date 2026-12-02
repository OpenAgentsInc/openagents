# 06 — Concrete Takeaways for OpenAgents & Gemini 4 Neon

OpenAgents v1 (`apps/openagents-desktop/` + `web/` + `/api/v1/inference` driving **Gemini 4 Neon**) and our Coax ACP driver (`coax/lib/agent/cursor/`) solve the same core problem Cursor `3.31.15` solves: running fast, cache-efficient, multi-step Gemini 4 Neon coding sessions against large local repositories without context bloat, empty turns, or UI stalls.

Below are the highest-leverage engineering lessons from this audit, separated into **Wave 1 adaptations (shipped & empirically ablated on live `google/gemini-4-neon`)**, **Wave 2 adaptations from `daemon.cjs`**, and **pitfalls to avoid**.

> [!NOTE]
> Wave 1 items (`1.1`–`1.6`) were implemented in `#14250`–`#14258` and verified via controlled leave-one-out live `google/gemini-4-neon` ablations in `16c86c62ec` (`evals/paper-lab/opencode-v2-ablation-report.md`). See **[07 — Wave 1 Empirical Validation & Wave 2 Cursor `3.31.15` Adaptations](07-wave2-adaptations-and-ablation-learnings.md)** for the full ablation scorecard, the two regressions caught & fixed (`12K` inline spill preview and moving workspace structural maps out of `system` into an on-demand dynamic tool), and the 10 Wave 2 `daemon.cjs` mechanisms queued next.

---

## 1. Wave 1 Patterns (Shipped & Verified on Live `google/gemini-4-neon`)

### 1.1 Static `AckNotification` Equivalent for Gemini 4 Neon Wakeups (`#14251` — Shipped)
- **Why Cursor built it:** When woken by an asynchronous notification (background command completion, subagent message, or watchdog timer), Gemini models frequently exhibit a bimodal quirk: either returning a 0-token empty message or inventing unnecessary follow-up work to justify taking a turn.
- **How OpenAgents adopted & verified it:** Exposed a zero-argument `ack_notification` tool **statically on every turn** (refusing human-opened turns and non-zero exit codes). In live Neon `wakeup_hygiene` ablations, `Pass@1` jumped `0/1 -> 1/1` while cutting turn wall time by **`-26.1%`** (`22.6s -> 16.7s`) with zero prefix invalidations.

### 1.2 Two-Tier Tool Partitioning (`~10` Static + Lazy `get_dynamic_tools` / `call_dynamic_tool`) (`#14252` — Shipped)
- **The math from `f8a2ab8d`:** Cursor fits **all** static tool definitions into **4,867 tokens** (`Shell`, `Glob`, `Grep`, `Read`, `StrReplace`, `Write`, `AskQuestion`, `SendToCall`, `AckNotification`, `GetDynamicTools`, `CallDynamicTool`) while exposing 15+ secondary native tools (`Task`, `TodoWrite`, `AwaitShell`, `SearchConversations`, `WebSearch`, `XSearch`, `SwitchMode`, goals, media generation) plus 40+ MCP tools in **2,959 tokens** of `<dynamic_tool_catalog>` one-liners.
- **Live Neon ablation result:** Across 36 connected MCP tools (`dynamic_tools`), two-tier partitioning cut total prompt tokens by **`-44.8%`** (`105,772 -> 58,372`), effective cost by **`-23.1%`**, and wall time by **`-22.5%`**, winning on both pure coding turns and active MCP invocation turns.

### 1.3 Frozen Early Messages + Tail `<context_delta>` Environment Updates (`#14250` — Shipped)
- **Cursor's `deferUserInfoCatalogRerender` pattern:** Initial workspace context, rules, skills, and dynamic tool catalogs are frozen in `blob[1]`. Whenever MCP servers connect/disconnect, subagents register, or settings change mid-session, emit a small `<system_reminder>` delta on the **newest** turn rather than regenerating the system prompt or turn-0 context block.
- **Live Neon ablation result:** Paired with `PromptPrefixFingerprint` attribution, freezing `event.system` and emitting tail `<context_delta>` blocks cut `prefixInvalidations` from `4 -> 0`, lifted cache hit rate by **`+25.9 pp`** (`28.0% -> 53.9%`), and cut effective token cost by **`-22.4%`**.

### 1.4 Model-Tagged `thought_signature` Lineage Replay (`#14253` — Shipped)
- **Cursor's wire rule:** Attach `(geminiThoughtSignature, geminiThoughtSignatureModelName)` to the first `tool-call` part on tool turns and to a trailing empty `reasoning` part on final text turns.
- **Why OpenAgents needed it:** Tagging every replayed signature with its exact producing model slug preserves multi-step latent reasoning within a Neon tier while cleanly stripping incompatible signatures on mid-session model switches (zero HTTP 400 validation failures).

### 1.5 Two-Threshold (`Start` vs. `Persist`) Speculative Compaction (`#14254` — Shipped)
- Starts structured summarization **in the background** at `startRatio` (`0.75`) while continuing to serve live turns from the hot KV-cached prefix, cutting over in `< 50 ms` at `persistRatio` (`0.92`) with verbatim tail replay (`[K+1..N]`), prefix-divergence invalidation, verbatim security-constraint retention, and quoted `User:`/`Human:` anti-role-spoofing filtering.

### 1.6 Filesystem-Mounted Stores, `.jsonl` Mirrors, Output Spilling & Zstd Wire Compression (`#14255`, `#14256`, `#14257` — Shipped)
- **Persistent stores + SQLite FTS5 `search_conversations` (`#14256`):** Cut prompt tokens by **`-68.5%`** and wall time by **`-41.3%`** across 60 prior threads on live Neon.
- **Disk tool-output spilling (`#14255`):** Live ablations proved that spilling to `tool-outputs/<callId>.txt` **must** pair with a compact inline preview (`12,000` chars + exact 1-based `lines L_start..L_end` range); shrinking the inline preview from `36K -> 12K` flipped a `150s` timeout into a **`2.45x` speedup** (`59.5s -> 24.3s`) and **`-47.6%` effective cost**.
- **Zstd `>= 32 KiB` outbound request compression (`#14257`):** Achieved **`1.9x–5.47x`** live wire compression in `~1 ms` CPU with a `0.72` ratio guard bypassing base64-heavy media.

---

## 2. Next-Wave Patterns to Adapt (`07-wave2-adaptations-and-ablation-learnings.md`)

1. **`Gemini38ToolEfficiencySection` + Delayed `LongReasoningReminder` (`gemini-helpers.js`, `long-reasoning-reminder.js`):** Explicit task-sized tool budgets, contiguous one-shot `Read`s, zero post-edit confirmation re-reads, `&&` shell chaining, and coalesced reminders when `reasoningTokens` spike.
2. **In-Stream `SingleMessageLoopDetector` (`single-message-loop-detector.js`):** Character-level period-$p$ single-line and multi-line repetition detection during live SSE streaming (with code-fence and ASCII-box exemptions) to abort runaway generations before burning `max_tokens`.
3. **`IdleModelSamplePreempter` (`steer-idle-sample-preemption.js`):** Preempting in-flight Neon inference immediately when a user steers during the `4–12s` pre-tool `thinking` phase (`reason = "steer_preempted_idle_sample"`), avoiding wasted latency and stale writes.
4. **Post-Compaction `SummarizationGrowthGuard` (`50,000`-token floor):** Preventing compaction thrash when a session's static prefix + summary already exceeds `startRatio` right after compaction.
5. **Tiered Subagent Routing (`explore` / `past-conversation-explorer`), `subagent-fork.js` & Per-Path `FileOperationLockManager`:** Routing read-only codebase/transcript exploration to fast/cheap models, supporting `forkTurns` KV-cache-preserving subagent forks, and serializing concurrent file edits per canonical path.
6. **Usage-Ranked `2%` Skill Catalog Budget, Lazy Scoped Rules, `4 KiB` Project Brain `context-card.json` & 8-Bucket `promptTokenBreakdown`:** Bounding turn-0 skill/rule overhead while surfacing per-category token trees in diagnostics.

---

## 3. Tradeoffs & Pitfalls to Avoid

1. **Dual UI-Bubble vs. Blob-DAG Drift Complexity:**
   Cursor maintains **three** local representations of every chat (`bubbleId:*` JSON rows, `conversationState` Field 1 AI-SDK JSON blobs, and `conversationState` Field 8 Protobuf step blobs—plus `.jsonl` exports), requiring `composerRootWriterDiagnostic` sequence tracking to debug writer races. Keeping a **single canonical append-only event/message log** with derived UI projections avoids split-brain persistence bugs.
2. **Unbounded Rules Footprint (`28,960` tokens in `f8a2ab8d`):**
   Even with lean system prompts (`1,590` tokens) and lean static tools (`4,867` tokens), eagerly injecting every workspace rule consumed **29% of all used tokens** (`111 KB`) on turn 1 of `f8a2ab8d`. Cursor has begun adding `request-context-lazy-rule-bodies.js` to mitigate this; OpenAgents' conditional rule pointers (`.agents/rules/` descriptions loaded on demand) are markedly leaner and should remain lazy by default.
3. **Opaque Unsigned Hot-Code Surfaces:**
   Cursor's OTA `agent-harness.cjs` updater (`manifest.sig` verified against `harness-prod-1` + floor-version checks rejecting `3.31.0-pre.18` downgrades) enables rapid prompt/harness iteration, but requires strict signature verification, hash checking across all worker files, and crash-rollback (`reverted.js`, `crash-guard.js`) to remain safe on developer machines.
