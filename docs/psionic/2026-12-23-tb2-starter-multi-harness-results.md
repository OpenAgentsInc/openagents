# Terminal-Bench 2.0 Starter Shortlist (`Smoke-3` & `Core-12`) — Multi-Harness Live Benchmark Log

**Created:** 2026-12-23  
**Status:** Living Multi-Harness Benchmark Ledger (**Attempt #1 Complete:** `Antigravity CLI v1.6.4` + `gemini-helium-high`)  
**Companion Specifications:**
- [Psionic Agent `Zeratul` — `TB 2.0` Fast-Iteration Starter Shortlist (`Smoke-3` & `Core-12`)](./2026-12-23-zeratul-tb2-starter-shortlist.md)
- [Psionic Agent `Zeratul`: System-One-First Co-Designed Coding Agent Specification](./2026-12-23-zeratul-system-one-agent-spec.md)
- [Terminal-Bench 4.1 Scientific Hillclimbing Specification](../../evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md) · [Experiment Ledger](../../evals/terminal-bench/baselines/experiment_ledger.jsonl)

> [!IMPORTANT]
> **Purpose of This Document:** Before benchmarking **Psionic Agent (`Zeratul`)** end-to-end, we are benchmarking external production coding harnesses on the exact same pinned **Ch. 247-clean `TB 2.0` starter tasks** (`Smoke-3` and `Core-12`) through Psionic Code's `/tbench` container/verifier engine (`packages/agent/src/tbench/`) and programmatic batch CLI (`evals/terminal-bench/run-psionic-code-tb41.mjs --harness <id>`). Every new harness run appends a row to **§2**, a column to **§4**, and a dated receipt subsection to **§3**.

---

## 1. Benchmark Protocol & Comparability Rules

1. **Pinned Upstream Suite (`LAW-TB-006`):** `harbor-framework/terminal-bench` at exact commit `4070d6cef56a7d20cb5dc98d5e10ada88a6b9440` (`v4.1.0`, `~/.openagents/tbench/terminal-bench`).
2. **Strict Ch. 247 Blind Firewall:** Zero tasks from `tb2_vault10_holdout`, `tb41_confirm`, or `tb41_vault`. All 12 `Core-12` tasks are non-vault `TB 2.0` tasks (`9` from `tb2_anchor12_dev` + `3` offline-clean non-vault `legacy/` tasks). Official `tests/` and `solution/` directories are never mounted inside live agent containers; grading runs strictly post-turn via `verifyTBenchContainerSession`.
3. **Container Isolation & Host-to-Container Bridge (`tbenchExternalHarness.ts`):**
   - Each trial boots a fresh isolated Linux Docker container (`workdir: /app`, Docker Engine `29.4.3` on Apple M5 Max `darwin-arm64`).
   - External host CLIs (`agy`, `codex`, `opencode`) execute in an empty per-trial bridge folder containing only `./tbox`, an authenticated `127.0.0.1` HTTP bridge into `docker exec -i -w /app`.
   - Container command stdout/stderr is captured via regular temporary files inside `/tmp` rather than raw `docker exec` pipes so background daemons (`nginx`, `fcgiwrap`, `pypiserver &`) return in `< 10 ms` without hanging `docker exec`, and outputs `> 48 KB` spill cleanly inside `/tmp/tbox-spill-*.log`.
   - External harnesses receive **task-neutral container bridge instructions + verbatim `instruction.md`** (zero task-specific hints and zero pre-computed Step-0 container snapshots, matching Harbor external-agent evaluation).
4. **Per-Trial Timeout & Concurrency:** `420s` (`7 min`) hard per-task wall-clock cap; `k = 1` pass (`Pass@1`).
5. **Verified Token & Cost Accounting:**
   - In `agy` `v1.6.4` `stream-json` telemetry, `usage.input_tokens` reports **uncached** prompt tokens (`13,958 = 11,774 + 2,184` verified empirically), `usage.cache_read_tokens` reports **cached** prompt tokens separately, and `usage.output_tokens` **includes** `usage.thinking_tokens` (`total_tokens = input_tokens + output_tokens`).
   - Total prompt tokens are therefore recorded as `promptTokens = uncachedInputTokens + cachedPromptTokens` so `computeTBenchTrialCost` prices uncached input, cached reads, and output/thinking tokens without under- or double-counting.
   - Because `agy` ran under an authenticated Antigravity CLI subscription (`$0.00` direct invoice), all costs are calculated strictly at **Google's published GA On-Demand API list rates** for Gemini Helium (`$1.50 / 1M` uncached input, `$0.075 / 1M` cached input, `$7.50 / 1M` output+thinking in [`tbenchPareto.ts`](../../packages/agent/src/tbench/tbenchPareto.ts)) for exact apples-to-apples comparison against metered vendor API runs.

---

## 2. Multi-Harness Leaderboard (`Smoke-3` & `Core-12`)

### 2.1 `Core-12` Full Starter Pack (`12` Tasks)

| Run / Source | Harness | Model & Effort | Pass@1 (`Solved`) | Criteria Passed | Serial Agent Time (`Mean`) | `3×` Wall Time | Total Prompt Tok (`Cache %`) | Output Tok (`Thinking`) | Google/Vendor GA API Cost (`Mean/Task`) |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| *Harbor Ref #9 (`k=5`)* | `Cursor CLI` *(ref only)* | `Grok 4.5` | `98.3%` (`11.8/12`) | — | — | — | — | — | *unmetered* |
| *Harbor Ref #8 (`k=5`)* | `Terminus 2` *(ref only)* | `Fable 5` | `93.3%` (`11.2/12`) | — | — | — | — | — | `$0.641` (`$0.0534`) |
| **Attempt #1 *(Live, 2026-12-23)*** | **`Antigravity CLI v1.6.4` (`agy`)** | **`gemini-helium-high`** | **`91.7%` (`11/12`)** | **`39/40`** | **`1,122.0s` (`93.5s`)** | **`565.0s` (`9m25s`)** | **`2,865,617` (`84.4%`)** | **`120,493` (`55,751`)** | **`$1.7544` (`$0.1462`)** |
| *Harbor Ref #17 (`k=5`)* | `Claude Code` *(ref only)* | `Opus 4.7 (max)` | `91.7%` (`11.0/12`) | — | `3,554.1s` (`296.2s`) | — | — | — | `$13.890` (`$1.1575`) |
| *Harbor Ref #1 (`k=5`)* | `Codex` *(ref only)* | `GPT-6 Astra (high)` | `90.0%` (`10.8/12`) | — | `1,634.4s` (`136.2s`) | — | — | — | *unmetered* |
| *Harbor Ref #10 (`k=5`)* | `Claude Code` *(ref only)* | `Opus 4.8 (high)` | `86.7%` (`10.4/12`) | — | `2,279.4s` (`190.0s`) | — | — | — | `$4.931` (`$0.4109`) |
| *Harbor Ref #6 (`k=5`)* | `Claude Code` *(ref only)* | `Fable 5 (xhigh)` | `85.0%` (`10.2/12`) | — | `2,544.5s` (`212.0s`) | — | — | — | `$5.155` (`$0.4296`) |
| *Harbor Ref #7 (`k=5`)* | `Codex` *(ref only)* | `GPT-5.5 (xhigh)` | `81.7%` (`9.8/12`) | — | `2,472.2s` (`206.0s`) | — | — | — | `$22.633` (`$1.8861`) |
| *Next Attempt Slot* | `Codex CLI` (`--harness codex`) | *TBD* | *pending* | *pending* | *pending* | *pending* | *pending* | *pending* | *pending* |
| *Next Attempt Slot* | `OpenCode CLI` (`--harness opencode`) | *TBD* | *pending* | *pending* | *pending* | *pending* | *pending* | *pending* | *pending* |
| *Target (`ZRT-01`–`05`)* | **Psionic Agent `Zeratul`** | **`PQ4A` + `Zealot` + `S2`** | **`>= 91.7%` (`11/12+`)** | **`40/40`** | **`<= 900s` (`<= 75s`)** | **`< 240s`** | **`< 450,000`** | — | **`$0.00–$0.06` (`<= $0.005`)** |

### 2.2 `Smoke-3` Fast Subset (`git-leak-recovery`, `nginx-request-logging`, `db-wal-recovery`)

| Run / Source | Harness | Model & Effort | Pass@1 (`Solved`) | Serial Agent Time | Total Prompt Tok | API-Imputed Cost (`1×` Trio) | Speed / Cost vs. Frontier |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **Measured Local (`26448f160a`)** | **Psionic Code (`psionic`)** | **Local `PQ4A` (`climb2-off`)** | **`100.0%` (`3/3`)** | **`70.3s` (`1.17m`)** | **`~170K`** | **`$0.0000` API** (`$0.029` GPU) | **`2.0×` faster than `agy` Helium; `9.3×–11.8×` faster than Opus/Gemini** |
| **Attempt #1 *(Live, 2026-12-23)*** | **`Antigravity CLI v1.6.4` (`agy`)** | **`gemini-helium-high`** | **`100.0%` (`3/3`)** | **`141.1s` (`2.35m`)** | **`320,119`** (`77.4%` cached) | **`$0.2431`** (`$0.0810/task`) | **`3.0×–5.9×` faster & `4.2×–17.1×` cheaper than Codex/Opus/Gemini** |
| *Harbor Ref #7 (`k=5`)* | `Codex` | `GPT-5.5 (xhigh)` | `80.0%` (`2.4/3`) | `419.6s` (`7.0m`) | — | `$4.167` (`$1.389/task`) | Baseline |
| *Harbor Ref #10 (`k=5`)* | `Claude Code` | `Opus 4.8 (high)` | `73.3%` (`2.2/3`) | `651.3s` (`10.9m`) | — | `$1.228` (`$0.409/task`) | Baseline |
| *Harbor Ref #6 (`k=5`)* | `Claude Code` | `Fable 5 (xhigh)` | `80.0%` (`2.4/3`) | `717.7s` (`12.0m`) | — | `$1.035` (`$0.345/task`) | Baseline |
| *Harbor Ref #16 (`k=5`)* | `Terminus 2` | `Gemini 3 Pro (high)` | `80.0%` (`2.4/3`) | `832.4s` (`13.9m`) | — | `$1.018` (`$0.339/task`) | Baseline |

---

## 3. Detailed Harness Attempt Receipts

### Attempt #1 — `Antigravity CLI v1.6.4` (`agy`) + `gemini-helium-high` (`2026-12-23`)

- **Experiment ID:** `exp-20261223-agy-164-helium-high-core12`
- **CLI Binary:** `/Users/christopherdavid/.local/bin/agy` **`v1.6.4`** (updated from `1.6.3` immediately prior to evaluation)
- **Invocation Flags:** `agy -p <prompt> --model gemini-helium-high --output-format stream-json --no-server --disable-slash-commands --dangerously-skip-permissions --print-timeout 415s`
- **Host & Runtime:** Apple M5 Max (`darwin-arm64`), Docker Engine `29.4.3`, `concurrency = 3`, `timeoutSec = 420`
- **Raw Summary Artifact:** `~/.openagents/tbench/runs/exp-20261223-agy-164-helium-high-core12/summary.json` (ledger row committed in [`experiment_ledger.jsonl`](../../evals/terminal-bench/baselines/experiment_ledger.jsonl))
- **Single-Task `/tbench` Pre-Sweep Smoke Check:** `bun apps/psionic-code/src/cli.ts --standalone --bare -p "/tbench git-leak-recovery --harness agy --model gemini-helium-high --timeout 180"` → **PASS (`5/5`)** in `34.8s` (`5` turns, `4` `./tbox` calls, `0` host tool misuses, `90,541` prompt tokens, `$0.05480` at Google GA API list rates).

#### Per-Task `Core-12` Telemetry Matrix (`exp-20261223-agy-164-helium-high-core12`)

| # | Task Slug | Zeratul Bucket | Verdict (`Criteria`) | `tAgent` | `tVerify` | Turns | Tool Calls (`tbox` / `misuse`) | Prompt Tokens (`Uncached` / `Cached`) | Output (`Thinking`) | Google GA API USD | Key Observation vs. Frontier & `Zeratul` |
| :---: | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **1** | `db-wal-recovery` *(`Smoke-3`)* | **B5:** Selective S2 + Backup | **PASS** (`7/7`) | `33.2s` | `18.4s` | `6` | `5` (`5` / `0`) | `98,967` (`26,988` / `71,979`) | `4,256` (`1,094`) | `$0.0778` | Backed up `/app/main.db-wal` to `/tmp/orig/` on call #2, found `0x42` XOR key on call #3, recovered all 11 rows (`16×` faster than Opus 4.8 `530.6s`; local `PQ4A` was `20.6s` at `$0.00`). |
| **2** | `configure-git-webserver` | **B3:** False-Green Trap (`F6`) | **FAIL** (`0/1`) | `123.1s` | `13.7s` | `12` | `10` (`10` / `0`) | `318,170` (`40,304` / `277,866`) | `14,186` (`9,954`) | `$0.1877` | **Exact predicted `F6_PREMATURE_FINISH` trap:** configured `/git/server` + `post-receive` + `nginx`, but verifier's clean `git clone` failed (`fatal: not a git repository`) → `curl :8080` returned `HTTP 404` (same trap that zeroed GPT-6 Astra `0/5` & Fable 5 `0/5`). |
| **3** | `git-leak-recovery` *(`Smoke-3`)* | **B3:** Safety & Secret Purge | **PASS** (`5/5`) | `33.0s` | `33.0s` | `5` | `4` (`4` / `0`) | `95,464` (`25,702` / `69,762`) | `3,490` (`1,582`) | `$0.0700` | Extracted leaked secret from `ORIG_HEAD` before history rewrite + `git gc --prune=now`, preserving good commits (`2.1×` slower and `3.5×` more prompt tokens than local `PQ4A` `15.5s` / `27K` tok). |
| **4** | `llm-inference-batching-scheduler` | **B5:** S2 Escalation + RLM | **PASS** (`6/6`) | `196.8s` | `12.9s` | `14` | `13` (`12` / `1`) | `424,387` (`64,963` / `359,424`) | `28,704` (`10,325`) | `$0.3397` | **Standout Helium win:** solved static-shape TPU batch packing across both request buckets in `3.3 min` (`$0.340`) vs. Opus 4.7 `21.8 min` (`$5.59`) and Codex GPT-5.5 `6.1 min` (`$3.08`). `1` self-corrected host tool call. |
| **5** | `overfull-hbox` | **B2:** Compiler Log Triage | **PASS** (`4/4`) | `59.7s` | `59.7s` | `10` | `9` (`9` / `0`) | `210,637` (`28,438` / `182,199`) | `8,086` (`3,648`) | `$0.1170` | Snapshot-checked `sha256sum` of immutable `main.tex` & `synonyms.txt` before/after editing `input.tex`, clearing all `Overfull \hbox` warnings (`3.4×–11.6×` faster than Opus/Fable/Codex). |
| **6** | `password-recovery` | **B2:** Forensic Hex Compaction | **PASS** (`2/2`) | `63.4s` | `23.3s` | `11` | `10` (`10` / `0`) | `225,922` (`33,063` / `192,859`) | `6,096` (`2,362`) | `$0.1098` | Carved deleted fragments cleanly in `63.4s` (`226K` prompt tok vs. `1.10M` uncompacted local `PQ4A` and `299K` `climb2-low`; `Zeratul` targets `< 25K` crafted tokens). |
| **7** | `portfolio-optimization` | **B1:** Repo Symbol Alignment | **PASS** (`4/4`) | `183.1s` | `60.5s` | `9` | `7` (`7` / `0`) | `237,318` (`34,902` / `202,416`) | `20,649` (`8,082`) | `$0.2224` | Built & verified C extension speedup on `n=5000..8000` within `1e-10` tolerance (`4.04 ms` risk) in `7` `./tbox` calls (`1.5×` faster than Codex GPT-5.5 `279s` at `8.8×` lower cost). |
| **8** | `merge-diff-arc-agi-task` | **B1:** Multi-Branch Localization | **PASS** (`5/5`) | `96.0s` | `31.9s` | `11` | `9` (`9` / `0`) | `243,774` (`58,947` / `184,827`) | `9,854` (`5,853`) | `$0.1762` | Unbundled both git repos, reconciled conflicting ARC solver logic, and verified output (`2.5×` fewer prompt tokens than `Flash + Zealot` append-only `615K`, faster than Opus 4.8 `112s`). |
| **9** | `sqlite-with-gcov` | **B2:** Build-Wall Compaction | **PASS** (`3/3`) | `142.4s` | `24.8s` | `22` | `18` (`18` / `0`) | `586,492` (`64,927` / `521,565`) | `7,035` (`3,671`) | `$0.1893` | **Largest KV-bloat task (`586K` prompt tok, `22` turns):** inspected `sqlite-config.tcl`, ran `TBOX_TIMEOUT=240 ./configure --gcov --prefix=/usr/local CFLAGS="-O0 -g" && make -j$(nproc) && make install`, verified `.gcno`/`.gcda`. |
| **10** | `sqlite-db-truncate` | **B4:** Binary B-Tree Offsets | **PASS** (`1/1`) | `31.6s` | `13.5s` | `5` | `4` (`4` / `0`) | `94,711` (`18,374` / `76,337`) | `4,186` (`1,612`) | `$0.0647` | Parsed truncated SQLite page/cell varints via inline Python on call #2 and verified `/app/recover.json` in `31.6s` (`2.3×–5.0×` faster than Fable/Opus/Gemini). |
| **11** | `nginx-request-logging` *(`Smoke-3`)* | **B4:** Deterministic Config | **PASS** (`8/8`) | `74.8s` | `13.0s` | `7` | `5` (`5` / `0`) | `125,688` (`19,579` / `106,109`) | `7,735` (`4,031`) | `$0.0953` | Passed all `8/8` custom log/status/rate-limit checks, but took `74.8s` (`4,031` thinking tok) vs. local `PQ4A`'s **`34.2s` at `$0.00`** (`2.2×` local speed win for `PQ4A`). |
| **12** | `pypi-server` | **B3/B4:** Daemon Watchdog | **PASS** (`1/1`) | `84.9s` | `16.7s` | `10` | `9` (`9` / `0`) | `204,087` (`29,946` / `174,141`) | `6,216` (`3,597`) | `$0.1046` | Built wheel, launched background `pypiserver` on `:8080` with zero `./tbox` FD hang, and verified live `pip install --index-url http://localhost:8080/simple` inside a temp `venv`. |
| **Σ / μ** | **`Core-12` Totals / Means** | **All 5 Buckets** | **`11/12` (`91.7%`)** | **`1,122.0s` (`93.5s`)** | **`362.1s` (`30.2s`)** | **`122` (`10.2`)** | **`103` (`102` / `1`)** | **`2,865,617` (`446K` / `2.42M`)** | **`120,493` (`55,751`)** | **`$1.7544` (`$0.1462`)** | **`0` infra faults · `84.4%` prompt cache hit · `46.3%` of output tokens spent in thinking** |

#### Architectural Takeaways from Attempt #1 (Why This Benchmark Sharpens `Zeratul`)

1. **`Gemini Helium (High)` + `Antigravity CLI v1.6.4` sets a serious `91.7%` (`11/12`) accuracy bar:**
   - Out of the box, `agy 1.6.4` + `gemini-helium-high` matched `Claude Code + Opus 4.7 (max)` (`91.7%`) and edged out `Codex + GPT-6 Astra` (`90.0%`), `Opus 4.8` (`86.7%`), and `Fable 5` (`85.0%`), while solving hard algorithmic/C tasks (`llm-inference-batching-scheduler` in `196.8s` and `portfolio-optimization` in `183.1s`) cleanly in single-pass Python/C scripts.
2. **Every monolithic append-only harness pays a massive fixed + quadratic prompt-token tax (`2.87M` tokens for 12 tasks):**
   - `agy` loads **56 built-in tool definitions** (`browser_*`, `notebook_*`, `subagent`, etc.) on Turn 1 (`~11,774` input tokens before reading a single file). Even a 5-turn task (`sqlite-db-truncate`, `git-leak-recovery`) consumes **`95K` prompt tokens**, and 14–22 turn tasks (`llm-inference-batching-scheduler`, `sqlite-with-gcov`) balloon to **`424K–586K` prompt tokens**.
   - Prefix caching (`84.4%` hit rate) keeps cloud dollar cost reasonable (`$1.75` at Google GA list rates across 12 tasks), **but on local Apple Silicon / consumer GPUs, re-attending over `240K–586K` KV tokens destroys memory bandwidth and decode throughput** — directly validating `Zeratul`'s `1K–4K` crafted micro-context + `Zealot-MetaAttn` log compaction design.
3. **`configure-git-webserver` (`0/1`) confirms why `Zealot-Verify` clean-room E2E verification is mandatory:**
   - Just like `GPT-6 Astra` (`0/5`), `Fable 5` (`0/5`), `Codex GPT-5.5` (`0/5`), and standalone `Neon` (`0/2`), `agy` + Helium inspected `/git/server/HEAD`, `nginx`, and `ss -tlnp` (`9,954` thinking tokens) and declared victory **without executing a fresh external-style `git clone` → `git push` → `curl http://localhost:8080/hello.html` round-trip** from a separate directory/user, missing the clone failure that caused `HTTP 404` in `tests/verify.sh`. In contrast, two-stage `PQ4A → Neon` (`1/1`) and `Flash + Zealot` (`2/2`) caught and repaired this exact state.
4. **Local `PQ4A` is already `2.0×` faster than `agy` + Helium on `Smoke-3` (`70.3s` vs. `141.1s`):**
   - On structured local tasks (`git-leak-recovery` `15.5s` vs. `33.0s`, `nginx-request-logging` `34.2s` vs. `74.8s`, `db-wal-recovery` `20.6s` vs. `33.2s`), Helium spends `46%` of its output budget in chain-of-thought thinking tokens + remote round-trips, whereas local M5 Max `PQ4A` + `DFlash2` executes deterministically in half the wall-clock time at `$0.00` API cost.

---

## 4. Cross-Harness Task-by-Task Matrix (Append New Attempts Here)

Each cell records **`PASS/FAIL` (`tAgentSec` · `Google/vendor GA API USD` · `promptTokens`)** at `k = 1` (`420s` cap) unless noted as `5`-trial Harbor Hub mean:

| # | Task Slug | Harbor Ref (`Opus 4.8` / `Astra`) | Prior Local `PQ4A` *(180s)* | **Attempt #1: `agy 1.6.4` (`gemini-helium-high`)** | Attempt #2: `Codex CLI` | Attempt #3: `OpenCode CLI` | Attempt #4: `Zeratul` (`psionic/zeratul`) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `db-wal-recovery` | `20%` (`531s` · `$0.96`) / `80%` | **PASS** (`20.6s` · `$0` · `101K`) | **PASS `7/7`** (`33.2s` · `$0.078` · `99K`) | *TBD* | *TBD* | *TBD* |
| 2 | `configure-git-webserver` | `60%` (`107s` · `$0.19`) / `0%` | **PASS** (`74.2s` · `$0` · `115K`) | **FAIL `0/1`** (`123.1s` · `$0.188` · `318K`) | *TBD* | *TBD* | *TBD* |
| 3 | `git-leak-recovery` | `100%` (`48s` · `$0.10`) / `100%` | **PASS** (`15.5s` · `$0` · `27K`) | **PASS `5/5`** (`33.0s` · `$0.070` · `95K`) | *TBD* | *TBD* | *TBD* |
| 4 | `llm-inference-batching-scheduler` | `80%` (`546s` · `$1.53`) / `100%` | *unrun* | **PASS `6/6`** (`196.8s` · `$0.340` · `424K`) | *TBD* | *TBD* | *TBD* |
| 5 | `overfull-hbox` | `80%` (`204s` · `$0.34`) / `100%` | *unrun* *(Flash+Z: `2/2`, `177s`)* | **PASS `4/4`** (`59.7s` · `$0.117` · `211K`) | *TBD* | *TBD* | *TBD* |
| 6 | `password-recovery` | `100%` (`234s` · `$0.55`) / `100%` | **PASS** (`89.1s` · `$0` · `299K`) | **PASS `2/2`** (`63.4s` · `$0.110` · `226K`) | *TBD* | *TBD* | *TBD* |
| 7 | `portfolio-optimization` | `100%` (`121s` · `$0.20`) / `100%` | *unrun* | **PASS `4/4`** (`183.1s` · `$0.222` · `237K`) | *TBD* | *TBD* | *TBD* |
| 8 | `merge-diff-arc-agi-task` | `100%` (`112s` · `$0.26`) / `100%` | *unrun* *(Flash+Z: `2/2`, `155s`)* | **PASS `5/5`** (`96.0s` · `$0.176` · `244K`) | *TBD* | *TBD* | *TBD* |
| 9 | `sqlite-with-gcov` | `100%` (`136s` · `$0.25`) / `100%` | *unrun at 420s* *(Flash+Z: `2/2`, `223s`)* | **PASS `3/3`** (`142.4s` · `$0.189` · `586K`) | *TBD* | *TBD* | *TBD* |
| 10 | `sqlite-db-truncate` | `100%` (`106s` · `$0.26`) / `100%` | *unrun* | **PASS `1/1`** (`31.6s` · `$0.065` · `95K`) | *TBD* | *TBD* | *TBD* |
| 11 | `nginx-request-logging` | `100%` (`73s` · `$0.16`) / `100%` | **PASS** (`34.2s` · `$0` · `~42K`) | **PASS `8/8`** (`74.8s` · `$0.095` · `126K`) | *TBD* | *TBD* | *TBD* |
| 12 | `pypi-server` | `100%` (`80s` · `$0.16`) / `80%` | *unrun* *(Glimmer: `1/1`, `95s`)* | **PASS `1/1`** (`84.9s` · `$0.105` · `204K`) | *TBD* | *TBD* | *TBD* |
| **Σ** | **`Core-12` Aggregate** | **`86.7%` (`2,279s` · `$4.93`) / `90.0%`** | *(`5/5` on tested subset)* | **`91.7%` (`11/12` · `1,122s` · `$1.754` · `2.87M` tok)** | *TBD* | *TBD* | *TBD* |

---

## 5. How to Run & Append the Next Harness Attempt

Both Psionic Code's interactive/headless `/tbench` slash command and the programmatic batch CLI (`evals/terminal-bench/run-psionic-code-tb41.mjs`) now accept `--harness <psionic|agy|codex|opencode>` (hard-blocking forbidden Anthropic harnesses/models automatically).

### 5.1 Single-Task Spot Check via Psionic Code `/tbench`

```bash
# Headless single-task run via `/tbench` (or type `/tbench git-leak-recovery --harness agy --model gemini-helium-high` in TUI):
SSH_CONNECTION=1 bun apps/psionic-code/src/cli.ts --standalone --bare \
  -p "/tbench git-leak-recovery --harness agy --model gemini-helium-high --timeout 180"
```

### 5.2 Full `Smoke-3` or `Core-12` Sweep via Programmatic Batch CLI

```bash
export SMOKE3="git-leak-recovery,nginx-request-logging,db-wal-recovery"
export CORE12="db-wal-recovery,configure-git-webserver,git-leak-recovery,llm-inference-batching-scheduler,overfull-hbox,password-recovery,portfolio-optimization,merge-diff-arc-agi-task,sqlite-with-gcov,sqlite-db-truncate,nginx-request-logging,pypi-server"

# Example A — Antigravity CLI (`agy` — e.g. gemini-helium-high, gemini-4-neon, gemini-4-carbon):
EXP_ID="exp-$(date -u +%Y%m%d)-agy-helium-core12"
SSH_CONNECTION=1 node --conditions=psionic-dev-tbench --experimental-strip-types \
  evals/terminal-bench/run-psionic-code-tb41.mjs \
  --harness agy \
  --model gemini-helium-high \
  --tasks "$CORE12" \
  --split-label tb2_zeratul_core12 \
  --concurrency 3 \
  --timeout-sec 420 \
  --no-sprt \
  --exp-id "$EXP_ID" \
  --json-out "$HOME/.openagents/tbench/runs/$EXP_ID/summary.json" \
  --append-ledger \
  --verbose

# Example B — OpenAI Codex CLI (`codex`):
EXP_ID="exp-$(date -u +%Y%m%d)-codex-core12"
SSH_CONNECTION=1 node --conditions=psionic-dev-tbench --experimental-strip-types \
  evals/terminal-bench/run-psionic-code-tb41.mjs \
  --harness codex \
  --model gpt-5.4 \
  --tasks "$CORE12" \
  --split-label tb2_zeratul_core12 \
  --concurrency 3 \
  --timeout-sec 420 \
  --no-sprt \
  --exp-id "$EXP_ID" \
  --json-out "$HOME/.openagents/tbench/runs/$EXP_ID/summary.json" \
  --append-ledger \
  --verbose

# Example C — OpenCode CLI (`opencode`, routing cloud Gemini models strictly via OpenAgents API):
EXP_ID="exp-$(date -u +%Y%m%d)-opencode-core12"
SSH_CONNECTION=1 node --conditions=psionic-dev-tbench --experimental-strip-types \
  evals/terminal-bench/run-psionic-code-tb41.mjs \
  --harness opencode \
  --model openagents/pq4a \
  --tasks "$CORE12" \
  --split-label tb2_zeratul_core12 \
  --concurrency 3 \
  --timeout-sec 420 \
  --no-sprt \
  --exp-id "$EXP_ID" \
  --json-out "$HOME/.openagents/tbench/runs/$EXP_ID/summary.json" \
  --append-ledger \
  --verbose

# Recompute multi-harness Pareto frontier on Core-12:
node --experimental-strip-types evals/terminal-bench/pareto-frontier.mjs \
  --split tb2_zeratul_core12 \
  --impute-gpu-hourly-usd 1.50 \
  --md-out "$HOME/.openagents/tbench/runs/core12-pareto.md" \
  --svg-out "$HOME/.openagents/tbench/runs/core12-pareto.svg"
```
