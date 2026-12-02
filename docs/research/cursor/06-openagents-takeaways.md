# 06 — Concrete Takeaways for OpenAgents & Gemini 4 Neon

OpenAgents v1 (`apps/openagents-desktop/` + `web/` + `/api/v1/inference` driving **Gemini 4 Neon**) and our Coax ACP driver (`coax/lib/agent/cursor/`) solve the same core problem Cursor `3.31.15` solves: running fast, cache-efficient, multi-step Gemini 4 Neon coding sessions against large local repositories without context bloat, empty turns, or UI stalls.

Below are the highest-leverage engineering lessons from this audit, separated into **what to adopt** and **what to avoid**.

---

## 1. High-Leverage Patterns Worth Adopting

### 1.1 Add a Static `AckNotification` Equivalent for Gemini 4 Neon Wakeups
- **Why Cursor built it:** When woken by an asynchronous notification (background command completion, subagent message, or watchdog timer), Gemini models frequently exhibit a bimodal quirk: either returning a 0-token empty message or inventing unnecessary follow-up work to justify taking a turn.
- **How to adopt it cleanly:** Expose a tiny (~140-token) zero-argument `ack_notification` / `no_op_complete` tool **statically on every Neon turn** (refusing if called on a human-initiated turn). Keeping it statically declared on all turns prevents prompt-cache invalidations when switching between human messages and reactive background wakeups.

### 1.2 Adopt Two-Tier Tool Partitioning (`~10` Static + Lazy `GetDynamicTools` / `CallDynamicTool`)
- **The math from `f8a2ab8d`:** Cursor fits **all** static tool definitions into **4,867 tokens** (`Shell`, `Glob`, `Grep`, `Read`, `StrReplace`, `Write`, `AskQuestion`, `SendToCall`, `AckNotification`, `GetDynamicTools`, `CallDynamicTool`) while exposing 15+ secondary native tools (`Task`, `TodoWrite`, `AwaitShell`, `SearchConversations`, `WebSearch`, `XSearch`, `SwitchMode`, goals, media generation) plus 40+ MCP tools in **2,959 tokens** of `<dynamic_tool_catalog>` one-liners.
- **Why it wins twice:** It saves 20k+ prompt tokens on every turn **and** isolates volatile MCP/plugin tool changes from the static `tools[]` header.

### 1.3 Never Mutate Early Messages; Append `<system_reminder>` Environment Deltas
- **Cursor's `deferUserInfoCatalogRerender` pattern:** Initial workspace context, rules, skills, and dynamic tool catalogs are frozen in `blob[1]`. Whenever MCP servers connect/disconnect, subagents register, or settings change mid-session, emit a small `<system_reminder>` delta on the **newest** turn rather than regenerating the system prompt or turn-0 context block.
- **Pair with `systemPromptFingerprint` telemetry:** Hashing `(systemContent, model, mode, toolNames, toolSchemaHashes)` on every model call and logging whenever two consecutive calls in one session diverge catches accidental cache-busting PRs immediately.

### 1.4 Tag `geminiThoughtSignature` With the Exact Producing Model Variant
- **Cursor's wire rule:** Attach `(geminiThoughtSignature, geminiThoughtSignatureModelName)` to the first `tool-call` part on tool turns and to a trailing empty `reasoning` part on final text turns.
- **Why OpenAgents needs this:** Users in OpenAgents switch between models or effort tiers mid-thread (`gemini-4-neon-high` <-> `gemini-4-neon-low` <-> other providers). Recording `geminiThoughtSignatureModelName` per assistant step guarantees lossless thought-signature replay when staying on the same Neon tier and clean stripping (zero 400 errors) across model switches.

### 1.5 Use Two-Threshold (`Start` vs. `Persist`) Speculative Compaction
- Start generating the structured conversation summary **in the background** at an early watermark (e.g., ~75–80% of context limit) while continuing to serve live turns from the uncompacted, KV-cached prefix.
- Hold the precomputed summary in memory and only cut over (replaying any `additionalMessages` appended after the snapshot) when context hits the tight watermark (e.g., ~90–93%).
- Include Cursor's **anti-role-spoofing compaction rule** (never summarize quoted `"user: ..."` lines inside assistant/tool outputs as real user instructions) and **verbatim security/invariant rule preservation**.

### 1.6 Prefer Filesystem-Mounted Stores & `.jsonl` Mirrors Over Custom Memory Tools
- Mounting persistent directories (`session` + `user` stores) and `.jsonl` past-chat transcripts as ordinary filesystem paths—backed by a lightweight local SQLite FTS5 table (`conversation_fts`)—lets the model use `Read`, `Write`, `StrReplace`, `Glob`, and `Grep` (tools it is already heavily RL-trained on) with **zero** extra tool-schema tokens.
- Similarly, spilling tool/MCP outputs > `40 KiB` to scratch files (`agent-tools/<uuid>.txt`) and mirroring terminal metadata headers (`pid`, `cwd`, `last_command`, `last_exit_code`) keeps `conversationState` lean and fast to hydrate.

### 1.7 Test `Gemini38ToolEfficiencySection` Rules Against Rework & Over-Reading
- Cursor's `gemini-helpers.js` shows two distinct Gemini prompt regimes: an exploratory regime (`<maximize_context_understanding>`) and a budgeted efficiency regime (`Gemini38ToolEfficiencySection`: explicit call budgets, read-once contiguous ranges, no post-edit confirmation re-reads, `&&` shell chaining). Benchmarking those exact rules against our `transcript-hillclimb` metrics is a direct lever on Neon latency and token spend.

---

## 2. Tradeoffs & Pitfalls to Avoid

1. **Dual UI-Bubble vs. Blob-DAG Drift Complexity:**
   Cursor maintains **three** local representations of every chat (`bubbleId:*` JSON rows, `conversationState` Field 1 AI-SDK JSON blobs, and `conversationState` Field 8 Protobuf step blobs—plus `.jsonl` exports), requiring `composerRootWriterDiagnostic` sequence tracking to debug writer races. Keeping a **single canonical append-only event/message log** with derived UI projections avoids split-brain persistence bugs.
2. **Unbounded Rules Footprint (`28,960` tokens in `f8a2ab8d`):**
   Even with lean system prompts (`1,590` tokens) and lean static tools (`4,867` tokens), eagerly injecting every workspace rule consumed **29% of all used tokens** (`111 KB`) on turn 1 of `f8a2ab8d`. Cursor has begun adding `request-context-lazy-rule-bodies.js` to mitigate this; OpenAgents' conditional rule pointers (`.agents/rules/` descriptions loaded on demand) are markedly leaner and should remain lazy by default.
3. **Opaque Unsigned Hot-Code Surfaces:**
   Cursor's OTA `agent-harness.cjs` updater (`manifest.sig` verified against `harness-prod-1` + floor-version checks rejecting `3.31.0-pre.18` downgrades) enables rapid prompt/harness iteration, but requires strict signature verification, hash checking across all worker files, and crash-rollback (`reverted.js`, `crash-guard.js`) to remain safe on developer machines.
