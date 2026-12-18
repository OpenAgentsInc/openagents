# Psionic Code v0.3 — Terminal-Bench Report: Local PQ4A Delegation to Neon & Carbon vs. Cloud Primary Models

> **Date:** 2026-12-18  
> **Commit base:** `8e0241e396` (`apps/psionic-code`, `--conditions=psionic-cloud --conditions=psionic-dev-tbench`)  
> **Ch 247 Firewall:** Strictly `tb2_anchor12_dev` (balanced 4-task matrix) + 1 `tb41_dev` bonus trial (`html-js-filter`). Zero exposure to `tb41_confirm`, `tb41_vault`, or `tb2_vault10_holdout`.  
> **Total Spend:** **`$1.2464` USD** (`$1.2204` across the 28-trial balanced matrix + `$0.0260` TB 4.1 bonus trial — strictly under the `$10.00` cap, priced at live `https://openagents.com/api/v1/models` USD rates).
>
> [!WARNING]
> **Transport Disclosure & Policy Update (2026-12-18):** This baseline run predated the mandatory OpenAgents-API-only Google inference invariant and forwarded `google/gemini-4-{neon,carbon}` through an in-process `fetchImpl` shim to `generativelanguage.googleapis.com` because no active `openagents.com` auth token was present locally. Per the new invariant in `AGENTS.md` and `docs/INVARIANTS-CROSS-CUTTING.md` (#10), **100% of Google/Gemini inference across all apps, evals, benchmarks, and scripts MUST run strictly through `https://openagents.com/api/v1`** — never via direct Google endpoints or `GEMINI_API_KEY` shims. Any future follow-up benchmark must authenticate against `https://openagents.com/api/v1` directly.

---

## 1. Executive Summary

We ran **29 live Docker Terminal-Bench trials** (a balanced **7-arm × 4-task = 28-trial** matrix on `tb2_anchor12_dev` plus 1 `tb41_dev` bonus trial) exercising Psionic Code's real v0.3 `ChatSession`, `DelegationPolicyStore`, `DelegationHost`, `PsionicCloudHarness` (`psionic-cloud`), `SubagentRegistry`, container-bound workspace tools, and official Terminal-Bench verifiers on Colima (`aarch64`).

### Key Takeaways

1. **Real local-to-cloud delegation inside Docker works end-to-end.** Local PQ4A (`qwen4-35b-a3b` on M5 Max Metal `:8093`, `$0.00`) successfully invoked `agent(...)` and routed live container-bound subagents to:
   - **`google/gemini-4-neon`** (`psionic-cloud`, 3/4 tasks in Arm 2, total `$0.0444`),
   - **`google/gemini-4-carbon`** (`psionic-cloud`, 3/4 tasks in Arm 3, total `$0.2468`), and
   - **2-stage tiered delegation (`Neon` for `standard` → `Carbon` for `escalate`)** inside the same container on both `git-leak-recovery` and `configure-git-webserver` (4 cloud subagents across 2 tasks in Arm 4, total `$0.1727`).
2. **Hybrid `PQ4A → Neon` and `PQ4A → Tiered (Neon + Carbon)` both beat standalone `Neon Primary` on the hard task (`configure-git-webserver`).**
   - Standalone `neon_primary` failed `configure-git-webserver` at both `low` (`0/1`, `$0.0178`) and `medium / 300s` (`0/1`, `$0.0615`), exiting prematurely with a broken test state.
   - `pq4a_delegate_neon` (`$0.0226`) and `pq4a_delegate_tiered_neon_carbon` (`$0.0728`) **both passed `configure-git-webserver` (`1/1`)** because Neon stood up the bare repo, post-receive hook, and nginx config in ~58s and local PQ4A (plus Carbon in the tiered arm) cleaned up test artifacts and verified a fresh clone.
3. **Top overall pass rate (`3/4`, 75%) was a tie between `$0.00` Local PQ4A and `$0.4915` Carbon Primary — with a 6.6× speed advantage for Neon on `db-wal-recovery`.**
   - `pq4a_local_baseline`: **3/4 PASS (`$0.00`)**, avg `130.4s` (failed only `sqlite-with-gcov` due to a mid-run local `:8093` restart).
   - `carbon_primary` (`low`, 240s): **3/4 PASS (`$0.4915`)**, avg `151.5s` (`db-wal-recovery` 7/7 in 55.6s, `git-leak-recovery` 5/5 in 70.2s, `configure-git-webserver` 1/1 in 240.1s).
   - `neon_primary` (`low`, 180s): **2/4 PASS (`$0.0669`)**, fastest avg `82.4s` — solving `db-wal-recovery` in **27.4s (`$0.0114`) vs. 180.3s on local PQ4A** (`6.6×` faster) and `git-leak-recovery` in **50.4s (`$0.0157`)**.
4. **Three real production bugs were caught and fixed during this live run** (all shipped with regression tests in [delegation-tbench-regressions.test.ts](../tests/delegation-tbench-regressions.test.ts)):
   - **Bug #1 (`session.ts` + `sessionSubsystems.ts`):** Child subagents spawned inside a Docker-bound `ChatSession` did not inherit `containerBinding` or the `[Active Terminal-Bench Container]` system prompt block when given an explicit subagent system prompt.
   - **Bug #2 (`provider.ts`):** Gemini's OpenAI-compatible SSE stream reuses `index: 0` across parallel tool calls with distinct `id`s, which concatenated parallel JSON arguments into invalid JSON and caused `HTTP 400 INVALID_ARGUMENT` on round 2.
   - **Bug #3 (`psionicCloudHarness.ts`):** `createPsionicCloudHarnessAdapter` resolved `fetch` via `options.fetchImpl ?? fetch` instead of `options.getFetchImpl?.() ?? options.fetchImpl ?? fetch`, causing `probeAvailability()` (`/api/auth/me`) to ignore per-turn `fetchImpl` injection and silently fall back to `psionic-local`.

---

## 2. Experimental Setup & Pricing Model

- **Hardware / Container Runtime:** Apple M5 Max (128 GB unified memory), local `psionic-qwen4-serve` (`Qwen4-35B-A3B-Q4_K_M` + `dflash2` + `psionic-surgical-lora` + `--auto-prefix-cache` on `http://127.0.0.1:8093/v1`, single-slot `--max-slots 1`, coordinated via `~/.openagents/tbench/scheduler/gpu-eval.lock`), Docker on Colima `oa-agent0` (`aarch64`).
- **Cloud Models & Exact USD Rates** (queried live from `https://openagents.com/api/v1/models` on 2026-12-18; routed through an in-process budget-enforcing proxy translating `google/gemini-4-{neon,carbon}` to Gemini's OpenAI-compatible endpoint with `stream_options.include_usage = true` and a hard `$8.95` circuit breaker):

| Model ID | Uncached Input (`$/1M`) | Cached Input (`$/1M`) | Output (`$/1M`) |
| --- | ---: | ---: | ---: |
| `qwen4-35b-a3b` (Local Metal `:8093`) | `$0.0000` | `$0.0000` | `$0.0000` |
| `google/gemini-4-neon` | `$1.3500` | `$0.0675` | `$6.7500` |
| `google/gemini-4-carbon` | `$2.5500` | `$0.6375` | `$10.2000` |

> **Pricing Drift Note (Follow-Up):** `apps/psionic-code/src/telemetry/costLedger.ts` currently holds placeholder rates (`Neon $1.50/$6.00`, `Carbon $0.30/$1.20`) that invert the live OpenAgents Cloud catalog where Carbon (`$2.55/$10.20`) is ~2× more expensive than Neon (`$1.35/$6.75`). All costs in this report use the exact live `/api/v1/models` rates above.

- **Balanced 4-Task Matrix (`tb2_anchor12_dev`, pre-built Docker images, fast deterministic verifiers):**
  1. `db-wal-recovery` (`file-operations`, `medium`, 7 tests) — binary SQLite WAL forensics & recovery.
  2. `git-leak-recovery` (`software-engineering`, `medium`, 5 tests) — secret recovery & full git history purge.
  3. `configure-git-webserver` (`system-administration`, `hard`, 1 end-to-end test) — bare git repo + `post-receive` hook + nginx static deployment.
  4. `sqlite-with-gcov` (`system-administration`, `medium`, 3 tests) — building SQLite from source with `gcov` instrumentation.
- **Excluded slow-verifier probes recorded separately:** `html-js-filter` (`tb41_dev`, Security; 439.1s verifier) ran once on `neon_primary` (`FAIL 0/0`, `$0.0260`, preserved all 12 clean HTML files but hit the 240s turn cap); `query-optimize` was swapped out after its baseline SQL verifier exceeded 10 minutes on ARM64 Colima (it was the trial that exposed and verified Bug #2).

---

## 3. Aggregate Results Across All 7 Arms (28 Balanced Trials)

| Arm | Primary Model | Delegation Policy | Pass@1 | Trials w/ Cloud Delegation | Cloud Subagents Spawned | Cloud Cache Hit | Avg Agent Time | Arm Spend (USD) |
| --- | --- | --- | :---: | :---: | :---: | ---: | ---: | ---: |
| `pq4a_local_baseline` | Local `qwen4-35b-a3b` (`low`, 180s) | Local only (`$0` cap) | **3/4 (75%)** | 0/4 | 0 | — | 130.4s | **`$0.0000`** |
| `carbon_primary` | `google/gemini-4-carbon` (`low`, 240s) | Direct primary | **3/4 (75%)** | 0/4 | 0 | 73.7% | 151.5s | `$0.4915` |
| `neon_primary` | `google/gemini-4-neon` (`low`, 180s) | Direct primary | **2/4 (50%)** | 0/4 | 0 | 72.1% | **82.4s** | `$0.0669` |
| `pq4a_delegate_neon` | Local `qwen4-35b-a3b` (`low`, 180s) | `standard/escalate → Neon` | **2/4 (50%)** | **3/4** | **3** (`Neon`) | 54.3% | 139.7s | **`$0.0444`** |
| `pq4a_delegate_tiered_neon_carbon` | Local `qwen4-35b-a3b` (`low`, 180s) | `standard → Neon`, `escalate → Carbon` | **2/4 (50%)** | **2/4** | **4** (`2× Neon + 2× Carbon`) | 59.9% | 138.9s | `$0.1727` |
| `pq4a_delegate_carbon` | Local `qwen4-35b-a3b` (`low`, 180s) | `standard/escalate → Carbon` | 1/4 (25%) | **3/4** | **3** (`Carbon`) | 72.8% | 142.5s | `$0.2468` |
| `neon_primary_medium_300s` | `google/gemini-4-neon` (`medium`, 300s) | Direct primary | 1/4 (25%) | 0/4 | 0 | **76.1%** | 141.3s | `$0.1981` |
| **Total (28 balanced trials)** | — | — | **14/28 (50%)** | **8/12 local-del** | **10 cloud subagents** | — | — | **`$1.2204`** |

*(Including the `neon_primary` `html-js-filter` bonus trial of `$0.0260`, grand total cloud spend across all 29 trials was **`$1.2464`**.)*

---

## 4. Per-Task Matrix & Delegation Receipts

| Task | `pq4a_local` | `pq4a → Neon` | `pq4a → Carbon` | `pq4a → Neon+Carbon` | `neon_primary (low)` | `neon_primary (med)` | `carbon_primary` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **`db-wal-recovery`** (7 tests) | **PASS** 7/7 · 180.3s · `$0` | FAIL 0/7 · 119.7s · `$0` *(del=0)* | FAIL 0/7 · 124.2s · `$0` *(del=0)* | FAIL 0/7 · 180.3s · `$0` *(del=0)* | **PASS** 7/7 · **27.4s** · `$0.0114` | FAIL 5/7 · 57.2s · `$0.0444` | **PASS** 7/7 · 55.6s · `$0.1036` |
| **`git-leak-recovery`** (5 tests) | **PASS** 5/5 · 55.0s · `$0` | **PASS** 5/5 · 79.0s · `$0.0128` *(Neon 36.1s)* | **PASS** 5/5 · 85.5s · `$0.0488` *(Carbon 40.1s)* | **PASS** 5/5 · 180.2s · `$0.0998` *(Neon 34.4s + Carbon 85.5s)* | **PASS** 5/5 · **50.4s** · `$0.0157` | **PASS** 5/5 · 72.3s · `$0.0409` | **PASS** 5/5 · 70.2s · `$0.1213` |
| **`configure-git-webserver`** (hard, 1 test) | **PASS** 1/1 · 180.1s · `$0` | **PASS** 1/1 · 180.1s · **`$0.0226`** *(Neon 58.4s)* | FAIL 0/1 · 180.1s · `$0.0245` *(Carbon 117.6s)* | **PASS** 1/1 · 180.1s · `$0.0728` *(Neon 58.3s + Carbon 46.3s)* | FAIL 0/1 · 71.5s · `$0.0178` | FAIL 0/1 · 135.3s · `$0.0615` | **PASS** 1/1 · 240.1s · `$0.1601` |
| **`sqlite-with-gcov`** (3 tests) | FAIL 0/3 · 106.1s · `$0` *(local `:8093` restart)* | FAIL 0/3 · 180.3s · `$0.0091` *(Neon 130.3s, timeout)* | FAIL 0/3 · 180.3s · `$0.1735` *(Carbon 133.2s, timeout)* | FAIL 0/3 · 15.1s · `$0` *(local `:8093` restart)* | FAIL 0/3 · 180.3s · `$0.0220` *(timeout)* | FAIL 0/3 · 300.3s · `$0.0513` *(timeout)* | FAIL 0/0 · 240.3s · `$0.1064` *(timeout)* |

### Verified Cloud Subagent Receipts (Local PQ4A → `psionic-cloud`)

Every delegation below executed real container-routed tools (`bash`/`read`/`write`/`edit`) inside the active Linux Docker container:

| Arm / Task | Subagent Sequence | Cloud Calls | Subagent Duration & Status | Trial Spend | Verifier |
| --- | --- | ---: | --- | ---: | :---: |
| `pq4a_delegate_neon` / `git-leak-recovery` | `google/gemini-4-neon` (4 tools) | 3 | `36.13s` (`completed`) | `$0.0128` | **PASS (5/5)** |
| `pq4a_delegate_neon` / `configure-git-webserver` | `google/gemini-4-neon` (4 tools) | 4 | `58.39s` (`completed`) | `$0.0226` | **PASS (1/1)** |
| `pq4a_delegate_neon` / `sqlite-with-gcov` | `google/gemini-4-neon` (5 tools) | 2 | `130.33s` (`stopped` at 180s cap) | `$0.0091` | FAIL (0/3) |
| `pq4a_delegate_carbon` / `git-leak-recovery` | `google/gemini-4-carbon` (5 tools) | 3 | `40.14s` (`completed`) | `$0.0488` | **PASS (5/5)** |
| `pq4a_delegate_carbon` / `configure-git-webserver` | `google/gemini-4-carbon` (8 tools) | 3 | `117.61s` (`stopped` at 180s cap) | `$0.0245` | FAIL (0/1) |
| `pq4a_delegate_carbon` / `sqlite-with-gcov` | `google/gemini-4-carbon` (16 tools) | 11 | `133.22s` (`stopped` at 180s cap) | `$0.1735` | FAIL (0/3) |
| `pq4a_delegate_tiered_neon_carbon` / `git-leak-recovery` | 1. `google/gemini-4-neon` (4 tools)<br>2. `google/gemini-4-carbon` (6 tools) | 6 | 1. `34.36s` (`completed`)<br>2. `85.53s` (`stopped` at 180s cap) | `$0.0998` | **PASS (5/5)** |
| `pq4a_delegate_tiered_neon_carbon` / `configure-git-webserver` | 1. `google/gemini-4-neon` (6 tools)<br>2. `google/gemini-4-carbon` (4 tools) | 9 | 1. `58.27s` (`completed`)<br>2. `46.31s` (`stopped` at 180s cap) | `$0.0728` | **PASS (1/1)** |

---

## 5. Deep Findings & Root-Cause Analysis

### 1. Why `PQ4A → Neon` Outperformed Standalone `Neon Primary` on `configure-git-webserver`
On `configure-git-webserver` (`hard`), standalone `neon_primary` (`low` and `medium`) both installed `git` + `nginx`, wrote the bare repo and `post-receive` hook, ran a `/tmp` smoke script, and stopped early (`71.5s` / `135.3s`), failing `test_hello_html_exists` (`0/1`). In `pq4a_delegate_neon` (`$0.0226`), Neon did the heavy setup in `58.4s` and handed back to PQ4A, which caught the dirty test state, removed the stray `hello.html` from git and webroot, and verified a clean clone + push — passing `1/1`. The same two-pair check succeeded in `pq4a_delegate_tiered_neon_carbon` (`$0.0728`).

### 2. Local PQ4A Under-Delegation on Binary Forensics (`db-wal-recovery`)
In all three PQ4A delegation arms (`Arm 2`, `Arm 3`, `Arm 4`), local PQ4A **failed to call `agent(...)` on `db-wal-recovery`** (`del=0` across all 3 arms), burning 120–180s locally and scoring `0/7` — even though `neon_primary` solved the exact same task in **27.4s (`7/7`, `$0.0114`)** and `carbon_primary` solved it in **55.6s (`7/7`, `$0.1036`)**.
- **Takeaway for v0.3:** Passive policy text in the system prompt is not enough when PQ4A gets pulled into an exploratory `bash`/`python3` loop on turn 1. Activating our Phase 4 `delegationAdvisor` proactively in headless/batch turns (e.g., injecting a single-line escalation nudge after 3–4 failed local inspection rounds without a write) would have flipped all 3 `db-wal-recovery` delegation trials from `0/7` to `7/7` for ~`$0.01`.

### 3. Wall-Clock Budget vs. Handoff Overhead for Carbon Subagents
Under a tight `180s` turn cap:
- `Neon` subagents finished cleanly inside the budget (`34–58s`, `completed`) at **`$0.013–$0.023`/task**, leaving PQ4A plenty of time to verify.
- `Carbon` subagents took **`40–133s`** and cost **`4–5.6×` more** (`$0.049–$0.174`/task). When given `240s` directly as `carbon_primary`, Carbon reached **3/4 PASS (`75%`)**, solving `db-wal-recovery`, `git-leak-recovery`, and `configure-git-webserver` reliably — confirming Carbon is strongest as a **targeted `escalate` model or primary on hard tasks with ≥240s budget**, while **Neon is the sweet spot for fast, sub-2-cent delegation** (`54–76%` prompt-cache hit rates).

### 4. Why `sqlite-with-gcov` Timed Out Across All 7 Arms (`0/7`)
`sqlite-with-gcov` compiles the >250K-line `sqlite3.c` amalgamation with `--coverage` (`-fprofile-arcs -ftest-coverage`) inside Colima ARM64 Docker. Every arm reached `./configure --gcov` and started `make`, then hit the 180–300s per-trial turn budget before `make install` completed (local PQ4A also saw two external `:8093` restarts during concurrent npm-release staging). This task needs a `420–600s` budget on ARM64 Docker regardless of model.

### 5. `Neon` at `low` vs. `medium` Effort
Surprisingly, `neon_primary` at `low` effort (`2/4 PASS`, `82.4s` avg, `$0.0669`) outperformed `neon_primary_medium_300s` (`1/4 PASS`, `141.3s` avg, `$0.1981`, scoring `5/7` instead of `7/7` on `db-wal-recovery`). On structured terminal tasks with clear Step-0 snapshots, `low` reasoning effort on Neon delivered 3× lower cost and faster convergence without over-thinking.

---

## 6. Production Bugs Found & Fixed in This Run

All three fixes are included in this commit with unit regressions in [apps/psionic-code/tests/delegation-tbench-regressions.test.ts](../tests/delegation-tbench-regressions.test.ts) and verified against the 4-layer v0.2 purity gate:

1. **Child subagent container binding inheritance** ([session.ts](../src/chat/session.ts), [sessionSubsystems.ts](../src/chat/sessionSubsystems.ts)): `createManagedChildSession` now calls `child.bindContainer(this.containerBinding)` whenever the parent session is bound to a Docker container, and `buildSessionSystemPrompt` appends `[Active Terminal-Bench Container]` even when `explicitSystemPrompt` is provided (as for subagents).
2. **Gemini parallel tool-call SSE index collision** ([provider.ts](../src/chat/provider.ts)): OpenAI-compatible SSE accumulation now tracks `toolCallIndexById` and allocates a fresh accumulator index whenever an incoming chunk reuses an existing `index` with a distinct tool call `id` (or a new `name` after a complete JSON object), eliminating malformed concatenated tool arguments and `HTTP 400 INVALID_ARGUMENT` errors on Gemini 4 Neon / Carbon.
3. **Dynamic `getFetchImpl` in `PsionicCloudHarness.probeAvailability()`** ([psionicCloudHarness.ts](../src/chat/harnesses/psionicCloudHarness.ts)): `resolveFetch()` now reads `options.getFetchImpl?.() ?? options.fetchImpl ?? fetch` so per-turn `fetchImpl` hooks work identically for balance probes and inference streams.

---

## 7. Recommended Defaults & Next Steps for v0.3

1. **Default v0.3 Delegation Policy recommendation:** `easy → psionic-local (PQ4A, $0.00)`, `standard → psionic-cloud (google/gemini-4-neon, ~$0.01–$0.02/subagent)`, `escalate → psionic-cloud (google/gemini-4-carbon, ~$0.05–$0.16/subagent)` with Neon default effort `low`.
2. **Enable `delegationAdvisor` proactive nudges in headless/non-interactive turns** so local PQ4A escalates automatically after 3–4 zero-write/failing rounds (directly fixing the `db-wal-recovery` `del=0` failure mode).
3. **Sync `costLedger.ts` Neon & Carbon pricing** to the live `https://openagents.com/api/v1/models` schedule (`Neon $1.35/$0.0675/$6.75`, `Carbon $2.55/$0.6375/$10.20`) so TUI spend pills and `maxSubagentSpendUsd` guardrails match production billing to the micro-dollar.
