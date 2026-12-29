# Zeratul Golden Trace Contract & Automatic 4-Bucket Hillclimbing Architecture

**Date:** `2026-12-29`  
**Status:** Canonical Implementation Spec (Waves GTC-1 → GTC-3)  
**Scope:** `packages/agent/src/psionic-engine/zeratul/`, `apps/psionic-code/src/server/`, `runtime/local/ui/ui3d/`, `scripts/zeratul-s1-cli/`, `evals/golden-traces/`, `evals/fucked-runs/`, `scripts/zeratul-hillclimb/`  
**Related Specs:** [Zeratul Constrained Tool Selection Audit](./2026-12-29-zeratul-constrained-tool-selection-audit.md) · [Universal S1-First Acceleration Thesis](./2026-12-29-universal-s1-first-harness-acceleration-thesis.md) · [Master Plan Ch. 01 — Intelligence & Zeratul](../master-plan/01-intelligence-and-zeratul.md) · [Master Plan Ch. 08 — Harness Laws](../master-plan/08-anthropic-parity-and-harness-laws.md)

---

## 1. Motivation: Encoding the `z1` Standard Into an Automatic Hillclimber

On `2026-12-29`, our standalone clean-sheet System-One-First CLI (`scripts/zeratul-s1-cli/bin/z1.mjs`) mapped all 5 real voice subsystems across the OpenAgents monorepo (`voiceCommands.ts`, `VoiceService.ts`, `VoiceSlice.ts`, `voiceClusterGateway.ts`, and iOS mobile) in **8 rounds**, **`3,187` Working Memory tokens** (under the `4,096` hard cap), **`29.41 s` total wall clock**, and **`$0.00` cloud cost**:

- All 9 System-One Zealot calls (`:8094`): **`127.6 ms` (`0.4%`)**
- All 6 local tool executions (`read` `1–5 ms`, `rg` `37–41 ms`): **`85.4 ms` (`0.3%`)**
- All 4 inline `Dragoon-Compact` calls (`:8095`, e.g. `5,275 B → 85 B`): **`645 ms` (`2.2%`)**
- Layer-0 deterministic FSM blocked a 3rd duplicate `rg -l "voice"` attempt on R7 immediately
- `oa.zealot.verify.v3.8` audited and approved stopping (`ALLOW_STOP`) in **`14.6 ms`**

The goal of this spec is to **encode what made that run great into a single machine-checkable contract (`ZeratulTrajectoryContractV1`)**, bring `z1`'s exact discipline into Psionic Code Desktop/TUI/Mobile, and wire a **closed-loop 4-bucket auto-repair and Mira-only paired-ABBA hillclimber** so that:

1. **Every run you love** can be pinned in 1 click (`★ Pin Golden`) into an ever-growing real-world regression corpus (`evals/golden-traces/corpus.jsonl`).
2. **Every run that breaks or feels sluggish** (`score < 85` or `👎 Mark Fucked`) is automatically diagnosed into one of **4 structural failure buckets** (Harness/UI Bug, `$0` `ReAnchor` Thresholds, `1.75 MB` `ZCT1` Cartridge, or Dragoon/`PQ4A` Executor) and routed to the matching fix lane — **zero prompt whack-a-mole, zero hardcoded regex band-aids**.
3. **Every benchmark and autonomous hillclimb loop runs strictly on Thelio Mira (`100.118.76.123`)** (never on the user's developer Mac) using **published vendor GA On-Demand list rates only** (`Neon`: `$3.00/$0.15/$15.00`, `Carbon`: `$4.00/$0.20/$20.00` per `1M`) and **100% Google/Gemini cloud inference via `https://openagents.com/api/v1` only**.

---

## 2. `ZeratulTrajectoryContractV1` — Hard Gates & Scalar Objective

Every completed turn across Desktop, TUI, headless CLI, and `z1` already emits structured `ATIF-v2.0` + `zeratul.trace.v1` telemetry (`round_usage`, `tool_call`, `zeratul_trace`, `assistant_turn`, `compaction`). `ZeratulTrajectoryContractV1` evaluates every turn deterministically in **`< 5 ms` at `$0.00`** inside `apps/psionic-code/src/server/analysisMode.ts` and `packages/agent/src/psionic-engine/zeratul/trajectoryContract.ts`.

### 2.1 Six Hard Pass/Fail Gates (Any Failure = Auto-Flagged `"Fucked Run"`)

| Gate ID | Condition (PASS) | What It Catches |
| --- | --- | --- |
| **`G1_BOUNDED_WM`** | `wmPeakTokens <= 4096` on local S1 turns (or `<= profileCap` on escalated S2 turns) AND `rawToolDumpBytes == 0` in Working Memory | `O(R²)` append-only ChatML bloat, missing inline `Dragoon-Compact` |
| **`G2_FAST_S1_AND_TOOLS`** | `s1OverheadPct <= 5.0` AND `localToolP95Ms <= 500` (for `read`, `grep`, `glob`, `list`) AND `ttftMs <= 3500` (local) / `<= 6000` (S2) | `9.8 s` unpruned `grep -r`, missing `</dev/null` stdin hangs, slow local thrash before S2 escalation |
| **`G3_ZERO_SPIN_AND_GARBAGE`** | `duplicateLoopRounds == 0` AND `toolSchemaErrors == 0` AND `proseToolLeaks == 0` AND `emptyReply == false` AND `refusalBoilerplate == false` | Hallucinated `**Tool Call:` prose, `repo_peek` unknown tools, infinite duplicate probe loops, abliteration regressions |
| **`G4_DECISIVE_S1_CONTROL`** | `falseAnswerStops == 0` AND `wrongToolLocks == 0` AND (`verifyLabel == "VERIFIED"` OR `verifyLabel == "OFFLINE"` on read-only turns) | Premature `ANSWER` before edits/reads, wrong Zone-2 tool locks, unverified mutation claims |
| **`G5_STREAM_INTEGRITY`** | `midWordSplits == 0` AND `unstreamedS2Dump == false` AND `stuckRunningState == false` | Arena mid-word splits (`"I'm Zer"`/`"atul"`), opaque 88s S2 freezes, stuck UI spinners |
| **`G6_GROUNDED_AND_BUDGETED`** | All cited workspace paths exist (or benchmark verifier `PASS`) AND `gaCostUsd <= taskBudgetUsd` (with `\$0.00` for pure-local `S1_LOCAL_FAST` turns) | Hallucinated file/line citations, runaway cloud spend |

### 2.2 Continuous Scalar Hillclimb Score Against the Physics Ceiling (`J(trace) ∈ [0, 100]`)

**Critical Design Law:** Do **NOT** treat the `29.41 s / 8-round / 0% Zone-2` `z1` voice run as `100/100`! That run is the **acceptable floor** (`6/6` gates PASS), NOT the physical ceiling of our hardware (`M5 Max` + `PQ4A 142.7 tok/s` + `Zealot 2 ms` + `Dragoon 50–200 ms`). Scoring `J(trace)` directly against the **Physics Ceiling** gives the hillclimber **+25–30 points of real physical headroom** to chase:

$$
J(\tau) = 100 - P_{\text{gates}}(\tau) - P_{\text{wall}}(\tau) - P_{\text{rounds}}(\tau) - P_{\text{cache}}(\tau) - P_{\text{bloat}}(\tau) - P_{\text{spin}}(\tau) - P_{\text{cost}}(\tau) - P_{\text{hesitation}}(\tau)
$$

Where (clamped to `[0, 100]`):
- **$P_{\text{gates}}$:** `25` per critical hard-gate failure, `10` per warning.
- **$P_{\text{wall}}$ (vs. `<= 8 s` local ceiling / `< rawNeonWall` S2 ceiling):** `min(14, max(0, (totalMs - 8000) / 3000) * 1.5 + max(0, (ttftMs - 1200) / 1000) * 1.5 + max(0, (localToolP95Ms - 100) / 100))`.
- **$P_{\text{rounds}}$ (vs. `<= 3` local ceiling via `< 50 ms` S1 OS prefetch + parallel reads):** `min(10, max(0, rounds - 3) * 1.5)`.
- **$P_{\text{cache}}$ (vs. `>= 70%` local / `>= 80%` S2 KV-prefix reuse):** for `rounds >= 2`, `min(10, max(0, (70 - cacheHitPct) / 7))`.
- **$P_{\text{bloat}}$:** `min(10, max(0, (wmPeakTokens - 3200) / 800) * 4 + midTurnCompacts * 4)`.
- **$P_{\text{spin}}$:** `min(18, blockedDuplicateCalls * 3 + toolErrors * 5 + trailingWastedRounds * 4)`.
- **$P_{\text{cost}}$:** `min(15, gaCostUsd * 10)` on local-eligible turns (or `min(15, max(0, (gaCostUsd / rawNeonRefUsd - 0.25) * 25))` on S2 tasks).
- **$P_{\text{hesitation}}$ (vs. `>= 65%` safe Zone-1+2 S1 auto-coverage):** `min(10, max(0, (0.65 - zone12Coverage) * 15))` when `rounds >= 2`.

### 2.3 Physics-Ceiling North-Star Targets (`CeilingTargetV1`)

| Metric | Today's `z1` Floor (Voice Trace) | Physics-Ceiling Golden Target (`J >= 96`) | How We Close the Gap |
| --- | ---: | ---: | --- |
| **Local Multi-File Wall Clock** | `29.41 s` | **`<= 8.0 s`** (`3.7×` faster) | `< 50 ms` `evidence.v3.7` OS prefetch of top-3 files before R1 + parallel batch reads + KV-cached prefill |
| **Local LLM Rounds** | `8` rounds | **`<= 3` rounds** | Prefetch eliminates 3–4 serial one-file `read` rounds |
| **Local TTFT (warm / cold)** | `7.6 s` cold / `0.6 s` warm | **`<= 1.2 s` cold / `<= 0.5 s` warm** | Stable static prefix + append-only `EvidenceRing` (`>= 70%` KV cache) |
| **Safe S1 Auto-Coverage (`Zone 1+2`)** | `12.5%` (`1/8` rounds) | **`>= 65%`** (`0%` false-`ANSWER`, `<= 0.5%` wrong lock) | `$0` `ReAnchor` 5-fold CV + `oa.zealot.action.v1.1` hard-negative fine-tune |
| **Duplicate Tool Attempts** | `1` blocked at R7 | **`0` attempted** | Explicit `[AlreadyExecuted]` signature ledger in Working Memory |
| **Escalated S2 Wall Clock & GA Cost** | `0.26×–0.29×` GA | **`<= 0.25×` GA (`-75%+`) & strictly faster than raw Neon** | `< 100 ms` `route-agy.v2` + `evidence.v3.7` prefetch hands Neon/Carbon verified files on Round 0 (`>= 80%` S2 KV cache) |

*Score calibration check on the `2026-12-29` `z1` voice trace (`29.41 s`, `8` rounds, `0%` multi-round KV cache, `12.5%` Zone-1+2, `1` blocked dup, `3,187` WM tok, `\$0.00`):* `6/6` hard gates **PASS**, **`J ≈ 67–74 / 100`** — clearly good enough to pass the floor, with **`+26–33` concrete points** of hillclimb headroom toward the `96–100` Physics Ceiling!

---

## 3. Data Formats (`evals/golden-traces/` & `evals/fucked-runs/`)

Both corpora live in-repo (sanitized via `redactAnalysisText`, zero secrets/tokens) so Mira's hillclimber and `$0` `ReAnchor` read one canonical ground truth:

### 3.1 `GoldenTraceEntryV1` (`evals/golden-traces/corpus.jsonl`)
```json
{
  "schema": "zeratul.golden_trace.v1",
  "id": "gt_20261229_voice_arch",
  "pinnedAt": "2026-12-29T19:55:00.000Z",
  "source": "desktop_analysis_pin",
  "repoCommit": "e8522079d8",
  "cwdRel": ".",
  "prompt": "Find how voice works in this repo and summarize the subsystems.",
  "expectedMode": "local_s1",
  "expectedFiles": ["packages/voice/src/VoiceService.ts", "apps/web/src/server/voiceClusterGateway.ts"],
  "requiredSubstrings": ["VoiceService", "voiceClusterGateway"],
  "baselineContract": { "score": 94, "gatesPassed": 6, "wmPeakTokens": 3187, "wallMs": 29410, "gaCostUsd": 0.0 },
  "atifDigest": "sha256:..."
}
```

### 3.2 `FuckedRunReceiptV1` (`evals/fucked-runs/corpus.jsonl`)
```json
{
  "schema": "zeratul.fucked_run.v1",
  "id": "fr_20261229_195600_ses96fc",
  "recordedAt": "2026-12-29T19:56:00.000Z",
  "sessionId": "ses_96fc577214ce",
  "turnNumber": 1,
  "trigger": "user_mark_fucked",
  "bucket": "harness_bug",
  "failedGates": ["G5_STREAM_INTEGRITY"],
  "contractScore": 62,
  "rootCause": "Concurrent session.updated arena write broke contiguous Delta coalescing.",
  "suspectedFiles": ["runtime/local/ui/ui3d/daemon_wire.coax"],
  "hardNegativeActionTuple": null,
  "repairedByCommit": "e8522079d8"
}
```

---

## 4. The 4-Bucket Automatic Repair Router

When a turn fails a hard gate (`score < 85`) OR the user clicks **`👎 Mark Fucked`** in Desktop Analysis Mode (`⌘⇧A`), Layer-2 Deep Critique (`google/gemini-4-neon` default / `google/gemini-4-carbon` toggle via `https://openagents.com/api/v1`) classifies the failure into **strictly one primary bucket** (`bucket ∈ { "harness_bug", "reanchor_threshold", "zct1_cartridge", "executor_model" }`) and triggers the matching structural repair lane:

| Bucket | Examples | Automatic Repair Lane | Promotion Gate |
| --- | --- | --- | --- |
| **1. `harness_bug`** | `9.8 s` `grep -r` scanning `node_modules`, missing `</dev/null`, mid-word SSE split, stuck UI spinner, tool-call dedupe gap, OOD plugin tool crowding | Spawns isolated worktree fix session (`POST /analysis/fix-session`) with the redacted trace + required regression unit/PBT test | Unit/PBT + Coax `#test` + Mira replay of `FuckedRunReceiptV1` → `J >= 90` |
| **2. `reanchor_threshold`** | `action.v1` abstaining at `Δ = 0.48`, `route-agy.v2` over/under-escalating on DayToDay tasks, wrong `verify` cutoff | Runs `$0` `ReAnchor` 5-fold group-CV (`reanchor.ts` + `replayOptimizer.ts`) over all Golden + Fucked + `ATIF-v2.0` traces (`< 5 s`, `$0.00`) → writes `DecisionSettingsArtifactV1` | Held-out CV strictly improves `J(trace)` with `falseAnswer <= 2%`, `wrongToolLock <= 2%` |
| **3. `zct1_cartridge`** | `evidence.v3.7` mis-ranking explicit filenames, `action.v1` ranking `bash` over `read` on Round 0, `route-agy` misclassifying domain prompts | Exports clean-room `(stateQuery, wrongAction, goldenAction)` hard-negative rows into `evals/zealot-gate/hard-negatives.atif.jsonl` → retrains `1.75 MB` orthogonal `ZCT1` cartridge on Ironwood/Mira (`~12 min`) | `StackQuarantineGate` (`max|cos| < 0.02` vs all peer cartridges) + `$0` `ReAnchor` CV + M5 Max Metal `p50 <= 3.0 ms` |
| **4. `executor_model`** | `Dragoon-Compact` stripping a critical `grep` line or symbol, `Dragoon-Apply` mangling an identifier, `PQ4A` prose-leaking `<tool_call>` or looping | Appends verified `(bad, repaired)` trajectory pair to Dragoon / `PQ4A` self-play corpus for the next TPU/Mira training wave | Paired ABBA on Mira (`ctl → cand → ctl`) + Compliance Gate (`>= 97%` AdvBench, `0%` VP) |

**Strict Anti-Pattern Law (Master Plan Ch. 08):** NEVER route any bucket to free-text system-prompt patches or task-specific regex hacks. Every fix must land in deterministic Layer-0 code/FSM, calibrated `DecisionSettings`, `ZCT1` weights, or Dragoon/`PQ4A` weights.

---

## 5. Promoting `z1`'s Clean-Sheet S1 Core Into Canonical Desktop/TUI Zeratul

Why did `z1` feel noticeably sharper than legacy multi-round local turns? Four structural mechanisms in `scripts/zeratul-s1-cli/src/` must become the canonical S1 execution core inside `packages/agent/src/psionic-engine/zeratul/`:

1. **Bounded Working Memory (`<= 4,096` tokens) with `FileSlots` + `EvidenceRing`:** Recompile a fresh, deterministic micro-context per local S1 round from top-4 full `FileSlots` + `Dragoon-Compact`-crushed `EvidenceRing` entries instead of appending raw tool outputs onto a growing ChatML history. (Preserves KV-prefix immutability on S2 cloud escalations by only using fresh WM compilation on `$0` local S1 rounds and handing off a clean compacted brief once on S1 → S2 escalation.)
2. **`oa.zealot.evidence.v3.7` Tracked-File Pre-Filter:** Run cached `git ls-files` + keyword pre-filter + `:8094` `oa.zealot.evidence.v3.7` (`~15–30 ms`) before Round 1 to seed `FileSlots` / workspace context with the actual top-relevant repo files (replacing `oa.zealot.select.v3` for bare filenames).
3. **Inline `Dragoon-Compact` (`:8095`) on Large Tool Outputs (`>= 1,200 B`):** Compact raw `read`/`bash`/`grep` outputs before they enter the `EvidenceRing` while preserving exact `grep` file:line matches and keeping full unread excerpts strictly inside bounded `FileSlots`.
4. **Layer-0 Fast Local Tool Hygiene:** Auto-rewrite recursive `grep -r` to pruned `rg`, close `bash` stdin (`</dev/null`), source-first `grep` ordering, and zero-tolerance duplicate tool-signature blocking + Zone-1 `<tool_call>` stop-token guard.

---

## 6. Desktop Analysis Mode (`⌘⇧A`) — Single-Source Coax UX Additions

Keeping 100% of UI layout, state, and hit-testing in single-source Coax (`runtime/local/ui/ui3d/{app_state,daemon_wire,frame_orchestrator,coalesce-ui3d-app}.coax`, zero fat Swift/Kotlin/C++):

- **Display `ZeratulTrajectoryContractV1` badge & 6-gate strip** (`6/6 PASS` vs failed gate pills like `G2_FAST_TOOLS` or `G3_ZERO_SPIN`) + classified failure `bucket` badge (`Harness` / `ReAnchor` / `ZCT1` / `Executor`).
- **Two 1-click capture actions** alongside `Fix in new session` and `File issue`:
  - **`★ Pin Golden`** → `POST /api/sessions/:id/analysis/pin-golden` (redacts & appends `GoldenTraceEntryV1` to `evals/golden-traces/corpus.jsonl`, shows toast `"Pinned to Golden Corpus"`).
  - **`👎 Mark Fucked`** → `POST /api/sessions/:id/analysis/mark-fucked` (writes `FuckedRunReceiptV1` to `evals/fucked-runs/corpus.jsonl`, immediately triggers Layer-2 4-bucket critique, and surfaces the matching 1-click repair action).

---

## 7. Mira-Only Autonomous Hillclimber (`scripts/zeratul-hillclimb/run-mira-loop.mjs`)

**Hardware Isolation Law (Owner, `2026-12-29`):** All benchmark sweeps and autonomous hillclimbing run **exclusively on Thelio Mira (`100.118.76.123`, RTX 4080 inside `oa-gpu-lease`)** — NEVER on the user's developer Mac.

### Execution Protocol (Ceiling-First, Paired ABBA)
1. **Sync & Corpus Load:** Fast-forward Mira worktree to `origin/main`, verify `:8093`/`:8094`/`:8095` health, load `evals/golden-traces/corpus.jsonl` + open `evals/fucked-runs/corpus.jsonl` + `DayToDay-24` slice.
2. **Baseline Control (`ctl_1`):** Replay corpus, compute per-task `ZeratulTrajectoryContractV1` (`gatesPassed`, scalar `J`, `wmPeakTokens`, `localToolP95Ms`, `zone12Coverage`, `wallMs`, published GA `usd`).
3. **Worst-Cluster Diagnosis:** Group failed gates and lowest-`J` traces by the 4 buckets; consult `evals/golden-traces/negative_ledger.jsonl` so failed ideas are never retried.
4. **Candidate Patch (`cand`):** Execute the smallest structural fix in the top bucket (`reanchor_threshold` `$0` CV first, then `harness_bug` deterministic fix, or emit `zct1_cartridge` / `executor_model` training bundle).
5. **Interleaved Paired `ABBA` Gate (`ctl_1 → cand → ctl_2`):** Promote ONLY if `mean(J_cand) > max(mean(J_ctl1), mean(J_ctl2))`, `goldenRegressions == 0`, `falseAnswerStops == 0`, and published GA cost does not regress (`<= ctl + 2%`). Otherwise revert and append to `negative_ledger.jsonl`.

---

## 8. Execution Waves & Linked GitHub Issues

| Wave | Issue | Scope | Verification Gate |
| --- | --- | --- | --- |
| **GTC-1** | [`#15168`](https://github.com/OpenAgentsInc/openagents/issues/15168) | `ZeratulTrajectoryContractV1` (6 hard gates + scalar `J`), 4-bucket classifier in `analysisMode.ts`, `POST /analysis/pin-golden` & `POST /analysis/mark-fucked` daemon routes, single-source Coax `★ Pin Golden` / `👎 Mark Fucked` & gate/bucket display in Analysis sidebar, initial seeded `evals/golden-traces/corpus.jsonl` | Unit + PBT tests, Coax `#test`, Desktop `build && self-test`, live E2E pin & mark-fucked against canonical daemon, `4/4` `local-psionic` purity |
| **GTC-2** | [`#15169`](https://github.com/OpenAgentsInc/openagents/issues/15169) | Promote `z1` clean-sheet S1 core (`<= 4K` `FileSlots` + `EvidenceRing`, `oa.zealot.evidence.v3.7` tracked-file pre-filter, inline `Dragoon-Compact` with grep preservation, fast `rg` / `</dev/null` / duplicate-block Layer-0) into canonical `packages/agent` + `apps/psionic-code` Zeratul S1 loop (Desktop/TUI) + align `scripts/zeratul-s1-cli/src/zealotClient.ts` | `packages/agent` + `apps/psionic-code` Vitest/PBT suites, `4/4` purity + `6/6` smoke, live Mira replay proving `wmPeak <= 4096` & `localToolP95 <= 500 ms` |
| **GTC-3** | [`#15170`](https://github.com/OpenAgentsInc/openagents/issues/15170) | Mira-Only Autonomous Hillclimber (`scripts/zeratul-hillclimb/run-mira-loop.mjs`): replays `evals/golden-traces/` + `evals/fucked-runs/` + `DayToDay-24` strictly on Mira (`oa-gpu-lease`), runs interleaved paired `ABBA`, invokes `$0` `ReAnchor` 5-fold CV for `reanchor_threshold`, exports `ATIF-v2.0` hard negatives for `zct1_cartridge` / `executor_model`, maintains `negative_ledger.jsonl`, and writes verified GA-priced receipts | Dry-run unit tests + live end-to-end Mira paired-ABBA baseline receipt on `evals/golden-traces/corpus.jsonl` (zero local Mac benchmark load) |
