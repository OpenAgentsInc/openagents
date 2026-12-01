# Forensic Audit: Inkling 2 Mini Local Agent Tool-Loop & Compaction Spiral (`ses_dcfd6918cffeLUmlyjCY3nA2lD`)

**Date:** 2026-12-01  
**Session audited:** `ses_dcfd6918cffeLUmlyjCY3nA2lD` (`OpenAgents 67a4e4fe-da7`, model `psionic/inkling-2-mini`, OpenAgents Electron Desktop `1.0.0-rc4+110343abda`)  
**Data sources:** Read-only forensic query of `~/.config/openagents/opencode.db` (`session_v2`, `session_message`, `session_part`) and `~/.openagents/logs/psionic-inkling-serve.log` (`req#1`–`req#245`), cross-referenced against `origin/main` @ `dfa1ee04bc`.

---

## 1. Executive Summary

On a straightforward single-turn coding request — *"find in the previous version of our desktop app how we rendered the model name and tok/s under message, pull that into the bare app, and push to main"* — Inkling 2 Mini (running locally on Apple M5 Max via `psionic-metal`, `ctx=32768`, `$0.00`) **found the exact answer in the first 25 seconds (12 tool calls)**, then spun in circles for **26 minutes and 29 seconds** across **245 LLM requests**, **251 tool calls**, **37 full KV prefix cache wipes**, and **4 auto-compactions**, never editing `BareApp.ts` and ending in a **13-turn verbatim byte-for-byte infinite loop** until the user manually aborted it.

This was **not** primarily a base-model capability failure. Forensic reconstruction proves that **six interacting harness and runtime bugs** actively trapped the model:

1. **P0 — Goal Amputation on Compaction #2 (`oaHarnessCore.ts:1791-1808`):** OpenCode wraps prior compaction summaries in `<conversation-checkpoint>...</conversation-checkpoint>`. `extractActiveUserGoal()` only checks `txt.startsWith("[Compacted earlier")`, falls through to `stripRestoredWorkingSetTail()`, and **permanently deletes `Current user request:`** from Compactions #2, #3, and #4. For the final 128 turns (14 minutes), the model literally had no user goal in context and kept guessing what task it was supposed to do.
2. **P0 — Double-Compaction Cascade & Bloated Summaries (`oaHarnessCore.ts:1825, 1895`):** 32K compaction summaries reached **18–22 KiB (~6–7K tokens)** and injected **unrelated pre-existing dirty files** from `collectGitDirtyPaths()` (`apps/desktop/linux/main.c`, `apps/desktop/windows/main.c`). Combined with OpenCode's retained tail (`keepID`), the very first post-compaction turn still occupied **27.8K–28.3K / 32.8K tokens (85–86%)**, immediately triggering a second compaction **1–2 turns later** (`#124 -> #127`, `#194 -> #196`).
3. **P0 — Observation-Masking Re-Read Treadmill & 36 KV Cache Wipes (`oaWorkerHarnessPlugin.ts:365-465`):** `applyStickyBreakEvenObsMask()` uses `keepM = 2` and `epochThresh = 8 KiB` for `psionic` while explicitly skipping `obsMaskBreakEven()`. Once above 65% of 32K, it masked out files the model had read just 3–4 turns earlier, **wiping the KV prefix cache back to token `3,113` thirty-six times** (`834.8s` = **13.9 minutes** burned on cold re-prefills) and forcing an A→B→C→D re-read treadmill (`sed` on the exact same line ranges repeated **6–9× each**).
4. **P0 — Passive-Only `ToolPulse`, No Periodic-Cycle Detection, Unwired `FireLoopMonitor`, Zero Step Cap (`oaWorkerHarnessPlugin.ts:941-955`, `OpenAgentsEngine.ts`):** `ToolPulse` only checks consecutive `A, A, A` (missing all 188 alternating `A-B-C` read calls in Phases 0–3), and when it *did* fire **13 consecutive times** on identical `git diff | grep` calls (`#242–#253`), it still executed the command every time with zero blocking or escalation. `FireLoopMonitor` is not wired into `OpenAgentsEngine`, and there is no per-turn step cap.
5. **P1 — Verbatim Cross-Turn Fixed-Point Degeneracy (`inkling-serve.c:2707`, `inkling-metal.c:8860`):** `InkSampleParams` has no `presence_penalty` or `frequency_penalty`, and `inkling-serve.c`'s repetition detector only guards intra-turn loops inside `<|content_thinking|>`. Once an identical 274-token `(reasoning + tool_call + ToolPulse cue)` pattern appeared 2–3 times in context, induction-head copying locked the model into **13 byte-for-byte identical 274-token turns** (`msg#242 === msg#243 === msg#250`), even while its own reasoning opened with *"I've repeated the same grep 3 times. Let me stop and think."*
6. **P1 — Shell `sed`/`python3` Tracking Blindness & Dirty Main Checkout (`95.2%` shell calls):** The model ran `shell` 239/251 times (including its only 2 edits, via `python3 - <<'EOF'` to `BareConvexSync.ts` directly inside the lagging, dirty main checkout at `ce16cdd142`). Because `oaWorkerHarnessPlugin` only tracks `read`/`edit`/`write`, `BareConvexSync.ts` was invisible to `MemTrace` and `Completed Edits`, while 15 unrelated dirty files in `git status` misled post-compaction recovery.

---

## 2. Headline Session Telemetry

| Metric | Value | Source |
| --- | ---: | --- |
| Session ID | `ses_dcfd6918cffeLUmlyjCY3nA2lD` | `opencode.db` (`session_v2`) |
| Model / Backend | `psionic/inkling-2-mini` (`psionic-metal`, `ctx=32768`, Apple M5 Max) | `session_v2`, `psionic-inkling-serve.log` |
| Total wall duration (Turn 3) | **25m 53s** (`35.8s` → `1588.4s`; session total `26m 29s`) | `session_message` timestamps |
| Assistant LLM requests | **245** (2 quick Q&A turns + **243** in Turn 3) | `psionic-inkling-serve.log` (`req#1`–`req#245`) |
| Total tool calls | **251** (`239 shell`, `10 grep`, `2 read`, `0 edit`, `0 write`) | `session_part` |
| Total prompt tokens | **4,942,813** (`4,177,105` cached / `765,708` fresh prefill; `84.5%` hit) | `psionic-inkling-serve.log` |
| Total generated tokens | **36,254** (`21,045` reasoning + `14,938` output/tool calls) | `session_v2` & server log |
| Server time breakdown | **834.8s prefill (55.7%)** + **664.2s decode (44.3%)** = `1,499.0s` GPU time | `psionic-inkling-serve.log` |
| Full KV cache wipes (`>5K` new prefill) | **37** (`36` reset to token `3,113` + `1` midnight reset to `0`) | `psionic-inkling-serve.log` |
| Auto-compactions | **4** (`msg #124`, `#127`, `#194`, `#196`) | `session_message` |
| `ToolPulse` cues fired | **13** (all in Phase 4, `#242`–`#253`; `0` in Phases 0–3) | `session_part` |
| Target file (`BareApp.ts`) edits | **0** (only 2 partial interface edits to `BareConvexSync.ts` via `python3`) | `session_part`, `git diff` |
| Outcome | **Aborted by user** during 14th identical `git diff | grep` loop (`req#245`) | `session_message #254` |

### Most Repeated Identical Tool Calls

| Count | Tool | Command |
| ---: | --- | --- |
| **18×** | `shell` | `git diff web/src/client/BareApp.ts \| grep -n "usage\|stats\|ttft\|decodeMs\|tok/s" \| head -40` |
| **9×** | `shell` | `sed -n '600,720p' web/src/client/services/BareConvexSync.ts` |
| **8×** | `shell` | `sed -n '30,120p' web/src/client/services/BareConvexSync.ts` |
| **7×** | `shell` | `sed -n '588,700p' web/src/client/services/BareConvexSync.ts` |
| **7×** | `shell` | `sed -n '30,80p' web/src/client/services/BareConvexSync.ts` |
| **6×** | `shell` | `sed -n '660,720p' web/src/client/BareApp.ts` |
| **5×** | `shell` | `sed -n '700,790p' web/src/client/services/BareConvexSync.ts` |
| **5×** | `shell` | `sed -n '920,1000p' web/src/client/BareApp.ts` |
| **4×** | `shell` | `sed -n '3850,3920p' web/src/client/BareApp.ts` |
| **4×** | `shell` | `sed -n '720,800p' web/src/client/services/BareConvexSync.ts` |

---

## 3. Chronological Phase Reconstruction

| Phase | Messages | Wall Window | Asst / Tools | Unique Calls (Repeat %) | Max Consec Same | `ToolPulse` | What Actually Happened |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| **Setup Q&A** | `#0`–`#5` | `0.0s`–`13.7s` | 2 / 0 | — | — | 0 | Answered *"what can you do"* and *"what model are you"* cleanly in `< 5s` each. |
| **Phase 0 (Pre-Compact #1)** | `#6`–`#123` | `35.8s`–`713.6s` | 116 / 116 | 81 (`30%`) | 1 | 0 | Found exact legacy rendering (`cp_turn_info_text` in `apps/openagents-desktop/page/models.coax` + `conversation.coax` + `web/src/ui/ai/Message.ts`) by `#18` (`60.6s`). Then over-scoped Convex schema (`turnEvents.ts`, `BareConvexSync.ts`) and hit the **obsMask treadmill** starting at `req#25` (`prompt 26.9K -> 9.3K`), suffering **18 KV cache wipes** (`12K–22.7K` cold prefills every 3–4 turns) while re-reading `BareConvexSync.ts` & `BareApp.ts` 5–8× each. Finally applied 2 `python3` interface edits to `BareConvexSync.ts` at `#119` & `#121`, right before hitting `29,664` tokens at `#123`. |
| **Compaction #1 (`#124`)** | `#124` | `714s` | — | — | — | — | Built **19,511-char** summary (`hasUserTask=true`). Kept too much post-`keepID` history: `#125` immediately landed at **27,769 tokens** (`24,656` new prefill tokens, `23.5s`). |
| **Phase 1 (Between #1 & #2)** | `#125`–`#126` | `717.2s`–`743.6s` | 2 / 2 | 2 (`0%`) | 1 | 0 | Ran 2 `sed` reads on `BareConvexSync.ts` (`27,769 -> 28,820` tokens) → immediately triggered Compaction #2. |
| **Compaction #2 (`#127`)** | `#127` | `744s` | — | — | — | — | Built **18,197-char** summary over Compaction #1 (`<conversation-checkpoint>`). **`extractActiveUserGoal()` dropped `Current user request:` (`hasUserTask=false`)** and restored unrelated dirty files (`apps/desktop/linux/main.c`, `apps/desktop/windows/main.c`). Prompt dropped to `10,131` tokens. |
| **Phase 2 (Amnesia + Treadmill)** | `#128`–`#193` | `746.7s`–`1247.1s` | 66 / 72 | 46 (`36%`) | 1 | 0 | First thought: *"The user has sent a conversation checkpoint with a summary."* Re-inspected `git status`, `BareConvexSync.ts`, `Transcript.ts`, `Message.ts`, `BareApp.ts`. Hit **12 more obsMask KV wipes** (`req#137..#183`). By `#190`–`#193`, reasoning locked into 4 identical 531-char thoughts (`r=136`) cycling `sed 720,800p -> 30,80p -> 600,720p -> 720,800p`. Hit `28,965` tokens at `#193`. |
| **Compaction #3 (`#194`) + Phase 3 (`#195`) + Compaction #4 (`#196`)** | `#194`–`#196` | `1248s`–`1288s` | 1 / 2 | 2 (`0%`) | 1 | 0 | Exact repeat of the double-compaction cascade: `#194` (`21,628` chars, `hasUserTask=false`) left `#195` at **28,283 tokens** (`27.2s` cold prefill) → immediate Compaction #4 at `#196` (`17,515` chars, `hasUserTask=false`), dropping prompt to `9,576`. |
| **Phase 4 (Terminal Fixed-Point Loop)** | `#197`–`#255` | `1288.4s`–`1588.4s` | 58 / 59 | 35 (`41%`) | **14** | **13** | First thought: *"The user has sent a conversation checkpoint with no explicit new request."* Ran `git diff web/src/client/BareApp.ts \| grep ...` returning `(no output)` **14 consecutive times** (`#240`–`#254`). From `#242` through `#254`, produced **13 verbatim identical 274-token generations** (`reason=203`, `887` chars) while `ToolPulse` fired 13 times without blocking. User clicked Stop at `req#245` (`26,334` tokens). |

---

## 4. Deep Root-Cause Diagnosis

### RC-1 (P0): `extractActiveUserGoal()` Permanently Deletes the User Prompt on Compaction #2

**Code:** [`web/src/opencode/oaHarnessCore.ts`](../../web/src/opencode/oaHarnessCore.ts) (`extractActiveUserGoal`, lines 1791–1808; `buildCompactBenchSummary`, lines 1885–1910).

In `buildCompactBenchSummary()`, `# Restored Working Set (Post-Compaction)` is appended **before** `Current user request:\n<goal>`. When OpenCode triggers a subsequent compaction, it passes the prior compaction summary inside a `role: "user"` message wrapped in `<conversation-checkpoint>...</conversation-checkpoint>`:

```text
User: <conversation-checkpoint>
[Compacted earlier conversation context — 237 earlier messages summarized]
...
# Restored Working Set (Post-Compaction)
...
Current user request:
can you find in the previous version of our desktop app how we rendered the model name and tok/s under message...
</conversation-checkpoint>
```

Look at `extractActiveUserGoal()`:

```ts
if (!txt.startsWith("[Compacted earlier")) {
  return stripRecallTail(stripRestoredWorkingSetTail(txt)).trim()
}
```

Because `txt` starts with `"<conversation-checkpoint>\n"` rather than `"[Compacted earlier"`, `extractActiveUserGoal()` takes the early branch and runs `stripRestoredWorkingSetTail(txt)` — slicing at `"\n# Restored Working Set (Post-Compaction)"`, which **amputates `Current user request:` at the end of the summary**.

**Evidence in `opencode.db`:**
- Compaction `#124`: `hasUserTask = true` (ends with `Current user request:\ncan you find in the previous version...`).
- Compactions `#127`, `#194`, `#196`: **`hasUserTask = false`** — the user's request vanished completely.
- At `#242`–`#254`, the model explicitly reasoned: *"The checkpoint is a 'conversation-checkpoint' with no new user instruction... However, I should be careful — maybe the task was something else entirely. Let me check the git diff to see what's changed in the working tree, which might hint at the in-progress work."*

---

### RC-2 (P0): Double-Compaction Cascade & Unrelated Dirty-File Working-Set Bloat

**Code:** [`web/src/opencode/oaHarnessCore.ts`](../../web/src/opencode/oaHarnessCore.ts) (`defaultMaxSummaryCharsForWindow`, lines 1822–1826; `buildPostCompactWorkingSetSection`, lines 1508–1595; `buildCompactBenchSummary`, lines 1885–1903) and [`web/src/opencode/OpenAgentsEngine.ts`](../../web/src/opencode/OpenAgentsEngine.ts) (lines 1094–1104).

Two compounding sizing flaws caused every compaction to fire twice back-to-back:
1. **Unbounded additive summary budget:** For 32K, `defaultMaxSummaryCharsForWindow(32768)` sets `maxSum = 12_000` chars, and then `buildPostCompactWorkingSetSection()` allocates an *additional* `wsMaxBytes = Math.min(20_000, Math.max(4096, maxSum))` = `12_000` chars on top of the transcript body + MemTrace + 48 anchor strings. Actual summaries hit **19,511 chars** (`#124`), **18,197 chars** (`#127`), **21,628 chars** (`#194`), and **17,515 chars** (`#196`) — **~6,000–7,000 tokens** (~20% of the entire 32K window).
2. **Retained post-`keepID` tail + 10% buffer = immediate re-trigger:** At `#124`, the 6.5K-token summary plus retained recent messages produced a **27,769-token** prompt on `#125` (`24,656` cold prefill tokens in `23.5s`), leaving `< 1,700` tokens of headroom before OpenCode's `compaction.buffer: "10%"` (`~29.5K`) tripped again on `#126` (`28,820` tokens) → Compaction `#127` two turns later. The exact same double-compaction happened at `#194 -> #195 (28,283 tok, 27.2s prefill) -> #196`.
3. **Working-set pollution from unrelated git dirt:** `buildPostCompactWorkingSetSection()` calls `collectGitDirtyPaths(opts.cwd)` unconditionally. Because the local checkout had 15 pre-existing dirty files, Compactions `#124` and `#127` injected `apps/desktop/linux/main.c` (~700 tok) and `apps/desktop/windows/main.c` (~700 tok) into the 32K working set while omitting `BareConvexSync.ts`.

---

### RC-3 (P0): Observation-Masking Treadmill & 36 KV Prefix Cache Wipes

**Code:** [`web/src/opencode/oaWorkerHarnessPlugin.ts`](../../web/src/opencode/oaWorkerHarnessPlugin.ts) (`applyStickyBreakEvenObsMask`, lines 365–465) and [`web/src/opencode/oaHarnessCore.ts`](../../web/src/opencode/oaHarnessCore.ts) (`shouldTriggerPsionicObsMask`, lines 182–189).

In `applyStickyBreakEvenObsMask()` for `psionic`:
- `keepM = 2` (only the **last 2** tool results stay visible once triggered).
- `epochThresh = Math.min(8_192, Math.max(2_048, Math.floor(activeCtxTokens * 0.25)))` = **8,192 bytes** (~2–3 `sed` outputs).
- **Break-even check is skipped completely** (`if (!isPsionic)` at line 456).
- Once prompt tokens cross `65%` of 32K (`21.3K` estimated, ~24–26K real), every 3–4 read commands push `unmaskedBytes >= 8,192`, triggering an epoch mask that mutates earlier tool-result messages in place.

**Consequences proven in `psionic-inkling-serve.log`:**
- Mutating an earlier tool result invalidates the entire Psionic KV + shortconv prefix cache back to **token `3,113`** (end of system prompt). This happened **36 times** in one turn (plus 1 midnight system-date change at `req#86` resetting cache to `0`).
- Each wipe forced a **12,000–25,000 token cold prefill** taking **12–28 seconds**, burning **834.8 seconds (13.9 minutes — 55.7% of total GPU time)** on redundant re-prefill and dropping prefix cache hit rate to `84.5%` (vs `97–99%` when append-only).
- Worse, because `keepM = 2` erased the contents of files A and B while the model read files C and D, the model immediately lost the code it had just read and looped back to re-read A and B (`BareConvexSync.ts` lines 30–120 read **8×**, lines 588–700 read **7×**, lines 600–720 read **9×**; `BareApp.ts` lines 660–720 read **6×**).

*Minor related finding:* At `00:00:12 CST` (`msg#88`), OpenCode injected a `core/date` instruction update (`Today's date is now: Tue Dec 01 2026`), mutating the system prompt at token 0 and causing a `22,293`-token `cached=0` cold prefill (`24.18s`, `req#86`). Session date strings should remain frozen per session on local KV-cached models.

---

### RC-4 (P0): Passive-Only `ToolPulse`, No Periodic-Cycle Guard, Unwired `FireLoopMonitor`, Zero Step Cap

**Code:** [`web/src/opencode/oaWorkerHarnessPlugin.ts`](../../web/src/opencode/oaWorkerHarnessPlugin.ts) (lines 941–955), [`web/src/opencode/OpenAgentsEngine.ts`](../../web/src/opencode/OpenAgentsEngine.ts), and [`web/src/server/FireLoopMonitor.ts`](../../web/src/server/FireLoopMonitor.ts).

1. **Blind to periodic cycles (`A → B → C → A → B → C`):** `ToolPulse` only checks `csig === st.lastCallSig` (strictly consecutive duplicates). Across Phases 0–3 (`188` tool calls), the model repeatedly cycled `sed` ranges (`repeatRatio = 0.30–0.36`), yet `maxConsecSame = 1` and `ToolPulse` fired **0 times**.
2. **Passive-only on strict repeats (`A → A → A ...`):** In Phase 4 (`#240`–`#254`), the model called the exact same `git diff web/src/client/BareApp.ts | grep ...` **14 times in a row**, returning `(no output)` every time. `ToolPulse` appended the identical advisory string **13 consecutive times** in `tool.hook("execute.after")` while **never refusing execution in `execute.before`** and **never escalating**.
3. **No `FireLoopMonitor` and no per-turn step budget:** `FireLoopMonitor` (`web/src/server/FireLoopMonitor.ts`) is not wired into `OpenAgentsEngine` or `oaWorkerHarnessPlugin`, and there is no `maxSteps` or read-only spin cap — allowing 243 consecutive assistant steps on a single user prompt until manual human intervention.

---

### RC-5 (P1): Verbatim Cross-Turn Fixed-Point Degeneracy

**Code:** [`psionic/platform/inkling-serve.c`](../../psionic/platform/inkling-serve.c) (lines 2515–2644, 2707), [`psionic/platform/inkling-metal.c`](../../psionic/platform/inkling-metal.c) (`ink_sample`, lines 8860–8890), and [`web/src/opencode/psionicProviderPlugin.ts`](../../web/src/opencode/psionicProviderPlugin.ts) (`normalizePsionicRequestBody`, lines 549–575).

Even though `psionicProviderPlugin.ts` injects `temperature: 0.6, top_p: 0.95, top_k: 40`:
- `InkSampleParams` only supports `temperature`, `top_p`, and `top_k` — **no `presence_penalty`, `frequency_penalty`, or `repeat_penalty`**.
- `inkling-serve.c`'s repetition guard (line 2707) only checks periodic token patterns (`period [8..64]`) *inside a single `<|content_thinking|>` block*, not verbatim copying of a prior assistant turn.
- Once the exact 274-token block (`887`-char reasoning + `git diff | grep` tool call + identical `(no output) + [ToolPulse]` result) appeared twice in context, transformer induction heads pushed next-token probability of copying the prior block toward `1.0`, locking the model into a deterministic fixed point (`#242 === #243 === #250`, `gen=274, reason=203` for **13 consecutive turns**). A smaller 4-turn instance also occurred at `#190`–`#193` (`531`-char identical reasoning, `r=136`).

---

### RC-6 (P1): `shell` Tool Bypass of Harness Tracking & Dirty Main Checkout Contamination

**Code:** [`web/src/opencode/oaWorkerHarnessPlugin.ts`](../../web/src/opencode/oaWorkerHarnessPlugin.ts) (lines 830–938).

- `239 / 251` (`95.2%`) of tool calls were `shell` (`sed -n`, `grep`, `git diff`, `python3 - <<'EOF'`), vs `2` `read` calls and `0` `edit` calls.
- Because `oaWorkerHarnessPlugin` only calls `recordTrackedFile()` and increments `st.editEpoch` on `read`/`edit`/`write` tools, the two edits Inkling performed via `python3` at `#119` and `#121` left `st.editEpoch = 0`, `Completed Edits` empty, and `BareConvexSync.ts` missing from `MemTrace`.
- The session ran directly in the lagging local main checkout (`/Users/christopherdavid/work/openagents`, HEAD `ce16cdd142`, 15 pre-existing modified files). Inkling edited `web/src/client/services/BareConvexSync.ts` in place (violating `AGENTS.md` worktree isolation), and after Compaction #2 deleted its goal, the 15 unrelated dirty files in `git diff --stat` actively derailed its recovery attempts.

---

## 5. Recommended Solutions & Implementation Plan

All fixes below belong in durable harness/runtime layers (never prompt-only band-aids), ordered by leverage:

### P0 — Immediate Harness Fixes (Eliminate Loop & Amnesia Completely)

#### 1. Make the User Goal Indestructible Across Compactions (`web/src/opencode/oaHarnessCore.ts`, `oaWorkerHarnessPlugin.ts`)
- Store `originalUserGoal: string` (and `latestUserTurnText: string`) in `SessionHarnessState` inside `session.hook("prompt")` so compaction never has to scrape it back out of a nested summary.
- Fix `extractActiveUserGoal()`:
  - Unwrap `<conversation-checkpoint>...</conversation-checkpoint>` tags and trim whitespace before checking `startsWith("[Compacted earlier")`.
  - Search for `Current user request:\n` **before** calling `stripRestoredWorkingSetTail()`.
  - Never allow `[Compacted earlier conversation context...]` text to become the extracted goal.
- Place `## Active User Goal (Immutable)` at the **top** of `buildCompactBenchSummary()` (line 2, right after the header), **before** MemTrace and `# Restored Working Set`, so truncation can never clip it.

#### 2. Fix 32K Compaction Sizing, Dirty-File Filtering & Double-Compaction Cascade (`web/src/opencode/oaHarnessCore.ts`, `OpenAgentsEngine.ts`)
- Enforce a **single unified character budget** for the entire compaction summary scaled by context window:
  - `ctx <= 8_192`: `<= 2_400` chars total
  - `ctx <= 16_384`: `<= 4_500` chars total
  - `ctx <= 32_768`: **`<= 6_000` chars total** (~1.5–2K tokens, including working set + MemTrace + identifiers)
  - `ctx >= 65_536`: `<= 16_000` chars total
- Snapshot `initialDirtyPaths = collectGitDirtyPaths(cwd)` once at session start; in `buildPostCompactWorkingSetSection()`, **only restore files actually read or edited during this session (or newly dirtied since session start)** — never unrelated pre-existing dirty files like `apps/desktop/linux/main.c`.
- Cap `[Preserved Exact Identifiers & Paths]` to 20 anchors on `<= 32K` windows (filtering out noisy `git status` paths from unrelated directories).
- Ensure OpenCode compaction on `psionic` 32K frees at least 50% of the context window (adjust `compaction.buffer` / retained tail budget so post-compaction prompt lands at `<= 12K` tokens, never `27.8K`), and log a telemetry warning + enforce a minimum 3-turn compaction cooldown unless real context exceeds `92%`.

#### 3. Fix Psionic Observation Masking so It Never Causes a Re-Read Treadmill (`web/src/opencode/oaWorkerHarnessPlugin.ts`, `oaHarnessCore.ts`)
- For `psionic` (`<= 32K` local KV/shortconv prefix cache):
  - Raise `keepM` from `2` → **`6`** (keeping the active multi-file editing working set visible).
  - Raise `PSIONIC_OBS_MASK_PRESSURE_RATIO` from `0.65` → **`0.80`** (`~26K` tokens) and require `unmaskedBytes >= 24_000` (~6K+ tokens reclaimed in one shot) plus a **cooldown of at least 10 turns** between mask epochs.
  - Add a **local prefill break-even gate** for `psionic`: refuse to mask if `unmaskedBytes` reclaimed is `< 25%` of the prefix tokens that would be invalidated (wiping 22K tokens to mask 2K tokens costs ~22s of prefill and never pays back).
  - Better yet: consider letting clean single-shot compaction (with the new `<= 2K`-token summary) replace mid-prefix `obsMask` on `<= 32K` local models so normal trajectories sustain **97–99% prefix cache hits** with zero mid-trajectory wipes.
- Freeze the `core/date` system prompt string at session creation for `psionic` (avoiding midnight `cached=0` wipes like `req#86`).

#### 4. Escalating Hard Loop Breaker + Periodic-Cycle Detector + `FireLoop` + Step Cap (`web/src/opencode/oaWorkerHarnessPlugin.ts`, `OpenAgentsEngine.ts`)
- Replace single-item `lastCallSig` with a **sliding window of the last 16 `(tool, canonicalInput, editEpoch)` tuples** (normalizing whitespace & `head`/`tail` wrappers on `shell`):
  - **Consecutive repeats (`A, A, A`)** AND **periodic cycles (`A, B, A, B` or `>= 3` identical `(tool, input)` calls within the last 12 calls with `editEpoch` unchanged)**:
    - **2nd occurrence (same `editEpoch`):** append concise warning in `execute.after`.
    - **3rd occurrence (same `editEpoch`):** **HARD-BLOCK in `tool.hook("execute.before")`** with `Tool.Error`: *"Duplicate read/command blocked (already executed 2× since last edit with unchanged result). Use the information you already have to edit code now, change strategy, or reply to the user."* (Zero shell execution, breaks the identical-output loop immediately.)
    - **5th occurrence (or 2 consecutive hard blocks):** **abort turn via `FireLoop` circuit breaker** and emit a direct assistant status message summarizing what was found/changed and asking the user how to proceed.
- **Read-only spin budget (for `psionic` / local 32K):**
  - After **18 consecutive non-mutating tool calls** without an edit or final reply, inject a crisp transition cue (*"You have run 18 read-only calls without making an edit. Summarize your plan and apply your first edit now, or answer the user."*).
  - Hard per-turn step cap: default **50 steps** (unless `/goal` mode is active), with a mandatory wrap-up cue at step 40.
- Wire `FireLoopMonitor` (`web/src/server/FireLoopMonitor.ts`) into `OpenAgentsEngine` so repeated tool cycles, consecutive hard blocks, and empty-output loops trigger a clean surfaced `FireLoop` stop rather than spinning indefinitely.

---

### P1 — Sampling & Tool-Tracking Improvements

#### 5. Break Cross-Turn Verbatim Fixed Points (`web/src/opencode/psionicProviderPlugin.ts`, `psionic/platform/inkling-serve.c`, `psionic/platform/inkling-metal.c`)
- **Engine (`inkling-metal.c` + `inkling-serve.c`):** Add `presence_penalty` and `frequency_penalty` fields to `InkSampleParams` (OpenAI `/v1/chat/completions` compatible) and apply them in `sample_from_topk64` / `sample_logits_ex` over recent generated tokens.
- **Harness (`oaWorkerHarnessPlugin.ts` + `psionicProviderPlugin.ts`):** Hash each assistant turn's `reasoning_content` (normalized); if two consecutive turns produce near-identical reasoning (`hash match` or `repeatCount >= 2`), automatically bump the next request's sampling parameters (`temperature: 0.85`, `presence_penalty: 0.4`) to escape induction-head copying.

#### 6. Track Shell File Reads/Edits & Steer Local Models Away from `shell` `sed`/`python3` (`web/src/opencode/oaWorkerHarnessPlugin.ts`, `oaHarnessCore.ts`)
- In `tool.hook("execute.after")` for `shell`:
  - Diff `git status --porcelain` (or inspect common mutating patterns `python3`, `tee`, `>`, `perl -i`, `sed -i`) against session-start dirty baseline so any file modified via `shell` increments `st.editEpoch`, marks `edited: true` in `st.trackedFiles`, and appears in `[Completed Edits (DONE — do not redo)]`.
- In the local 32K system prompt (`oaHarnessCore.ts`), add two concise rules:
  - *"Use `read`, `grep`, and `edit` tools instead of `shell` `sed`/`python3` scripts."*
  - *"Do not inspect more than ~8–10 slices before starting edits; keep changes scoped to the user's request."*

---

## 6. Verification Checklist for the Follow-Up Fix PR

1. **Unit tests (`oaHarnessCore.test.ts` / `oaWorkerHarnessPlugin.test.ts`):**
   - Multi-compaction round-trip test: feed Compaction #1 wrapped in `<conversation-checkpoint>...</conversation-checkpoint>` into Compaction #2 and #3; assert `Current user request:` is preserved verbatim at the top and total summary length is `<= 6,000` chars for `ctx=32768`.
   - Working-set isolation test: seed pre-existing unrelated dirty git files at session start; assert they are excluded from `# Restored Working Set (Post-Compaction)` while session-edited files (including via `shell`) are included.
   - Loop-breaker tests: verify `A, A, A` hard-blocks on #3 in `execute.before`, periodic `A, B, A, B, A, B` (unchanged `editEpoch`) hard-blocks on the 3rd `A`, and `FireLoop` trips cleanly on sustained blocks.
   - Psionic obsMask test: verify `keepM = 6`, threshold `80%`, cooldown `>= 10` turns, and break-even check prevent wiping 20K KV tokens for an 8 KiB mask.
2. **Live E2E replay on Apple M5 Max (`psionic/inkling-2-mini`, `ctx=32768`):**
   - Replay the exact prompt from `ses_dcfd6918cffeLUmlyjCY3nA2lD` in a fresh worktree and verify:
     - Prefix cache hit rate `>= 95%` (zero mid-trajectory 20K obsMask wipes).
     - `<= 1` compaction (and if compacted, prompt drops `< 12K` with user goal intact).
     - Task completes cleanly (edits `BareApp.ts`, runs tests, replies with verified result) in `< 30` tool calls and `< 3` minutes, with zero verbatim-repeat loops.

---

## 7. Workspace Side-Effect Note (Left Untouched by This Audit)

During Phase 0 (`msg#119` and `msg#121`), the audited session ran two `python3` scripts via `shell` directly inside the main checkout (`/Users/christopherdavid/work/openagents`), modifying `web/src/client/services/BareConvexSync.ts` (`ConvexTurnEventWire` and `BareSavedMessage` interfaces) without touching `BareApp.ts`. Per `AGENTS.md`, this audit did not modify or reset `/Users/christopherdavid/work/openagents`; those local working-tree changes remain untouched for manual review or revert.
