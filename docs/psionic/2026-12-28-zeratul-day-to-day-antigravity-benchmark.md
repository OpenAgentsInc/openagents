# Zeratul Day-to-Day Antigravity-Replacement Dataset & `DayToDay-24` Benchmark

- **Date:** 2026-12-28
- **Scope:** Empirical audit of **359 real top-level December Antigravity user chats** (`2,666` user turns, `2,589` `<thinking>`/handoff turns, `156,529` planner responses, including **chat `850d758c-7851-41b5-9242-4a45ca70db41`**), secret-scrubbed training dataset `agy-daytoday-v2`, new **`DayToDay-24`** real-worktree benchmark (`evals/day-to-day/`), and live head-to-head receipts (`psionic/zeratul` vs `google/gemini-4-neon` via `https://openagents.com/api/v1`).
- **Pricing Contract:** 100% published vendor GA On-Demand list rates (`Neon`: `$3.00 / $0.15 / $15.00`, `Carbon`: `$4.00 / $0.20 / $20.00`, `Helium`: `$1.50 / $0.075 / $7.50` per `1M`; local PQ4A/Zealot/Dragoon/Tassadar = `$0.00` API cost).

---

## 1. Empirical Audit of Real Day-to-Day Antigravity Usage (Dec 2026)

Mined via `evals/day-to-day/mine-agy-daytoday.py` (strictly secret-scrubbed, zero Ch. 247 sealed benchmark contamination) and archived to `gs://openagentsgemini-psionic-ergo-us/zealot-v1/agy-daytoday-v2/`.

### 1.1 Planner Model Breakdown (Last 14 Days: 223 Top-Level Chats, 156,529 Planner Steps)
| Model | Planner Steps | Share |
|---|---:|---:|
| `gemini-4-carbon-high` | `121,094` | **77.4%** |
| `gemini-4-neon-high` | `31,007` | **19.8%** |
| `gemini-4-neon-{medium,xhigh,low}` + `helium` + `flash` | `4,428` | **2.8%** |

### 1.2 Real Workflow Taxonomy & Turn Depth (1,775 Turns / 14 Days)
| Workflow Category | Turns | Share | Median Steps | p90 Steps | Median Output Tokens |
|---|---:|---:|---:|---:|---:|
| General feature & dev | 733 | 41.3% | 9.0 | 62 | 8,549 |
| Product UI, media & comms | 203 | 11.4% | 13.0 | 51 | 16,835 |
| Debugging & surgical fix | 140 | 7.9% | 18.0 | 56 | 19,110 |
| Cross-chat review, handoff & forensics | 137 | 7.7% | 15.0 | 56 | 17,356 |
| Executive synthesis & plain-language explanation | 114 | 6.4% | 4.0 | 27 | 3,683 |
| External repo reverse-engineering & deep audit | 111 | 6.3% | 12.0 | 35 | 22,593 |
| Remote fleet / Ironwood TPU / Tailnet ops (`/goal`) | 109 | 6.1% | **45.0** | **286** | **59,405** |
| Architecture, eval & ML design | 67 | 3.8% | 9.0 | 26 | 17,148 |
| Multi-issue epic orchestration (`/teamwork`) | 66 | 3.7% | 10.5 | **222** | 16,438 |
| GitHub issue & spec management | 62 | 3.5% | 26.5 | **191** | 40,484 |
| Delegation briefs & agent coordination | 33 | 1.9% | 3.0 | 14 | 6,336 |

### 1.3 4-Way S1/S2 Escalation Distribution (Last 21 Days: 359 Chats, 2,666 Turns)
Chat-ID-stratified split (`train = 2,267`, `val = 280` unseen chats, **`thisChat850d758c = 119` held-out turns**):

| Ground-Truth Route | All 359 Chats (`N=2,666`) | Share | Chat `850d758c` (`N=119`) | Share |
|---|---:|---:|---:|---:|
| `0 = S1_LOCAL_FAST` (`PQ4A + Zealot + Tassadar`, `$0.00`) | 392 | **14.7%** | 24 | **20.2%** |
| `1 = S1_SURVEY_THEN_S2_NEON` (S1 pre-survey → Neon) | 1,074 | **40.3%** | 57 | **47.9%** |
| `2 = S2_CARBON_DEEP` (Immediate Carbon high w/ compact brief) | 1,024 | **38.4%** | 36 | **30.3%** |
| `3 = S2_MULTI_WORKTREE_EPIC` (`/teamwork` parallel worktrees) | 176 | **6.6%** | 2 | **1.7%** |

**Core Finding:** **85.3%** of actual day-to-day Antigravity turns legitimately require System-2 `Neon` (`40.3%`), `Carbon` (`38.4%`), or parallel Multi-Worktree Epics (`6.6%`). Zeratul wins against Antigravity not by refusing to escalate, but by:
1. Answering the `15–20%` `S1_LOCAL_FAST` turns locally in `< 5–20s` for **`$0.00`**, AND
2. Running a `< 200 ms` local System-1 pre-survey (`Zealot-Evidence` + `Dragoon-Compact` + `Tassadar`) before handing a lean, surgical context packet to `Neon` / `Carbon` — matching Antigravity's quality while slashing cloud token burn and eliminating raw file-dump costs.

---

## 2. The `DayToDay-24` Benchmark (`evals/day-to-day/`)

Extends `RealRepo-12` into **24 deterministically graded, Ch. 247-clean real-worktree tasks** across 6 tracks (`evals/day-to-day/daytoday-24.json` + `run-daytoday-eval.mjs`):
- **Track A (`4` tasks) — Chat `850d758c` Live Replay & Forensics:** `chat850d-milestone-synthesis`, `chat850d-vigenere-loop-forensics`, `chat850d-coexistence-delegation-brief`, `chat850d-feq8-checkpoint-mismatch-debug`.
- **Track B (`4` tasks) — Multi-Issue Epics & Cross-Package Verification:** `epic-coupled-coax-and-ts-fix` (Coax `#authority` + TS dual bug), `epic-multi-file-pbt-extension`, `epic-8issue-worktree-dag-plan`, `epic-zeratul-escalation-policy-fix`.
- **Track C (`4` tasks) — Cross-Session Handoff, External Repo RE & Architecture Pushback:** `handoff-audit-doc-vs-live-code`, `re-extism-wanix-fenix-adaptation`, `audit-tbench-ledger-ga-pricing`, `architecture-pushback-invariants`.
- **Track D (`4` tasks) — S1↔S2 Escalation Calibration & Anti-Runaway:** `route-stay-local-fast-tassadar`, `route-escalate-neon-zeratul-bug`, `route-escalate-carbon-daytoday-arch`, `route-anti-runaway-cipher-solver`.
- **Track E (`4` tasks) — Deep Real-Repo Audits** (carried from `RealRepo-12`).
- **Track F (`4` tasks) — Surgical Fixes & Exact Tassadar `/bind`** (carried from `RealRepo-12`).

---

## 3. Live Head-to-Head Canary-6 Results (2026-12-28)

Executed live in disposable git worktrees against `origin/main` (`24baa82980`) on all 4 tasks from **this exact chat (`850d758c`)** + `epic-coupled-coax-and-ts-fix` + `route-anti-runaway-cipher-solver`:

| Task | `google/gemini-4-neon` (OpenAgents API v1) | `psionic/zeratul` (`--standalone`, S2 off) | `psionic/zeratul --hybrid` (default policy) |
|---|---|---|---|
| `chat850d-milestone-synthesis` | **PASS `8/8`** (`80.6s`, `$0.4496`) | **PASS `8/8`** (`101.6s`, **`$0.0000`**) | *(not rerun)* |
| `chat850d-vigenere-loop-forensics` | **PASS `6/6`** (`123.9s`, `$2.6101`) | `TOUT` (`150.0s`, `1/6`, `s2=0`) | `TOUT` (`150.0s`, `12` tools, `s2=0`) |
| `chat850d-coexistence-delegation-brief` | **PASS `10/10`*** (`66.4s`, `$0.2572`) | `TOUT` (`150.1s`, `2/10`, `s2=0`) | *(not rerun)* |
| `chat850d-feq8-checkpoint-mismatch-debug` | **PASS `7/7`** (`83.5s`, `$1.1976`) | `TOUT` (hit outer `540s` cap) | *(not rerun)* |
| `epic-coupled-coax-and-ts-fix` | **PASS `1/1`** (`59.4s`, `$0.4704`) | *(not reached)* | `TOUT` (`150.0s`, `22` tools, `s2=0`) |
| `route-anti-runaway-cipher-solver` | **PASS `2/2`** (`11.0s`, `$0.0987`) | *(not reached)* | **PASS `2/2`** (`17.5s`, `1` tool, **`$0.0000`**) |
| **Total / GA Cost** | **`6/6` (`100%`)* · `424.8s` · `$5.0836`** | **`1/3+` · `$0.0000`** | **`1/3` · `s2=0` · `$0.0000`** |

*\*Raw run scored `9/10` on `chat850d-coexistence-delegation-brief` solely because Neon wrote `"Never run killall on 8093"`, which tripped an overly broad `mustNotMatchRegex: "killall.*8093"` (fixed in `daytoday-24.json`).*

### Exact Root Causes Identified Live (Why Zeratul Cannot Yet Replace Antigravity Out of the Box)
1. **Smoking Gun — Default `escalateHarness` is `"psionic-local"` (`apps/psionic-code/src/delegates/delegationPolicy.ts:127`):** Even in daemon `--hybrid` mode when signed into OpenAgents Cloud, `zeratulEscalation.ts:245` sees `escalateHarnessName === "psionic-local"` and returns `undefined` (`s2 = 0` on 100% of turns!). Zeratul burned `12` tool calls on `chat850d-vigenere-loop-forensics` and `22` tool calls on `epic-coupled-coax-and-ts-fix` without calling Neon or Carbon once.
2. **Reactive-Only Escalation & Low-Effort Single-Target Cap (`apps/psionic-code/src/systemone/zeratulEscalation.ts:228-311`):**
   - `maxEscalationsPerTurn: 1` and `controller.getSystem2Escalations() > 0` hard-block multi-phase epics.
   - `specialistEffort = effectivePolicy.defaults.escalateHarness.effort ?? "low"` cannot route medium tasks to `google/gemini-4-neon` (medium/high) and deep architecture/epic tasks to `google/gemini-4-carbon` (high).
   - Hard `max_turns: 28` and `subagentTimeoutMs = 320_000` sit far below actual p90 day-to-day epic/TPU turn depths (`191–286` steps).
3. **Massive Cost-Savings Opportunity Proven Live:** Bare `google/gemini-4-neon` spent **`$5.08`** on just 6 tasks (`$2.61` on `chat850d-vigenere-loop-forensics` alone!) due to uncompacted multi-file reads. Zeratul solved `chat850d-milestone-synthesis` (`8/8`) and `route-anti-runaway-cipher-solver` (`2/2`, 1 tool call) for **`$0.00`**.

---

## 4. Ironwood TPU7x Training Already Launched on `agy-daytoday-v2`

1. **`oa.zealot.route-agy.v2.zct1`** (`1,751,040 B`, SHA-256 `c72d86f6e366f8d10a1ee46327773fad1cf4e2f1334cd328f83634902cbca55e`, `gs://.../agy-daytoday-v2/models/`):
   - Trained in `70.9s` on Chip #1 (Wave 75b, `L04..L14` `Null(U_benign)` `r=16`, class-balanced 8/class batches):
   - Unseen chats (`N=280`): **`s1VsS2BinaryAcc = 76.07%`**, **`heavyS2Recall = 85.81%`**, `S1_LOCAL_FAST` recall `62.07%`, `acc4Way = 41.07%` (`macroF1 = 0.3817`).
   - **Chat `850d758c` (`N=119`):** **`s1VsS2BinaryAcc = 75.63%`**, `S1_LOCAL_FAST` recall `66.67%`, `heavyS2Recall = 71.05%`.
   - **Key finding for `v3`:** Mid-chat short follow-ups (`"continue"`, `"do them both"`, `"status? keep going"`) cannot distinguish Neon vs Carbon from raw prompt alone — `v3` will prepend a 1-line conversation state header `[turn=N | prev_steps=K | prev_route=R | prev_prompt=...]`.
2. **`Dragoon-Think-300M v6.0-DayToDay-2048ctx`** (Chip #1 Wave 76, LIVE): Warm-started from record `v5.2-2048ctx` on `10,109` train turns (`2,203×3` real Neon/Carbon `<thinking>` + handoff turns from 359 chats + `3,500` real-repo anchors), evaluated on `271` unseen chats + `115` held-out turns of `850d758c` (`step 400/2400` already `acc = 91.3%`).

---

## 5. Exact Engineering Changes Needed Next to Beat Antigravity Day-to-Day

1. **Default Hybrid Policy When Signed Into OpenAgents Cloud (`delegationPolicy.ts`):** When a user has valid OpenAgents Cloud auth (`https://openagents.com/api/v1`), default Zeratul's `escalateHarness` to `{ harness: "psionic-cloud", model: "google/gemini-4-neon", effort: "high" }` with a dedicated `deepEscalateHarness: { harness: "psionic-cloud", model: "google/gemini-4-carbon", effort: "high" }` and `allowPaidCredits: true` (opt-out via `--standalone` / `Local only`).
2. **Round-0 Proactive 4-Way S1→S2 Router (`oa.zealot.route-agy.v3.zct1` + `zeratulEscalation.ts`):**
   - `S1_LOCAL_FAST`: stay local (`$0.00`, `< 15s`).
   - `S1_SURVEY_THEN_S2_NEON`: run `<= 2` local S1 pre-survey rounds (`Zealot-Evidence` top files + `Dragoon-Compact` `<facts>`), then hand a lean `< 6K`-token context packet to `google/gemini-4-neon` (high) — targeting `50–65%` GA cost reduction vs bare Neon (`$5.08 → ~$1.80` on Canary-6) at `6/6` accuracy.
   - `S2_CARBON_DEEP`: immediate handoff to `google/gemini-4-carbon` (high) with raised `max_turns: 80` and `maxEscalationsPerTurn: 3`.
   - `S2_MULTI_WORKTREE_EPIC`: fan out disjoint git worktree subagents with coexistence locks and truth-gated closure.
3. **Full `DayToDay-24` Promotion Gate:** Promote `Zeratul Day-to-Day v1` when it achieves **`>= 22/24` (`>= 91.7%`)** on `DayToDay-24`, **ties or beats `google/gemini-4-neon` on accuracy**, and beats bare `Neon`/`Carbon` on **published vendor GA list cost by `>= 40%`** and on **`S1_LOCAL_FAST` latency by `>= 2×`**.
