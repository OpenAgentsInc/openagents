# Terminal-Bench 2.0 Starter Shortlist (`Smoke-3` & `Core-12`) — Multi-Harness Live Benchmark Log

**Created:** 2026-12-23 · **Updated:** 2026-12-24  
**Status:** Living Multi-Harness Benchmark Ledger (**Attempts #1–#5 Complete:** `Antigravity CLI v1.6.4` across `Helium` / `Neon` / `Carbon` `High` + `Claude Code v2.1.358` across `anthropic/claude-opus-5.6` & `anthropic/claude-sonnet-5.6` `High`)  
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
   - External host CLIs (`agy`, `claude`, `codex`, `opencode`) execute in an empty per-trial bridge folder containing only `./tbox`, an authenticated `127.0.0.1` HTTP bridge into `docker exec -i -w /app` (`--harness claude` additionally binds an empty per-trial `HOME` + `--setting-sources ""` so it never reads or touches host workspaces).
   - Container command stdout/stderr is captured via regular temporary files inside `/tmp` rather than raw `docker exec` pipes so background daemons (`nginx`, `fcgiwrap`, `pypiserver &`) return in `< 10 ms` without hanging `docker exec`, and outputs `> 48 KB` spill cleanly inside `/tmp/tbox-spill-*.log`.
   - External harnesses receive **task-neutral container bridge instructions + verbatim `instruction.md`** (zero task-specific hints and zero pre-computed Step-0 container snapshots, matching Harbor external-agent evaluation).
   - Every non-blind trial persists full turn-by-turn `events.jsonl` and container `tbox-commands.jsonl` traces under `~/.openagents/tbench/runs/<expId>/trials/<slug>__r1/`.
4. **Per-Trial Timeout & Concurrency:** `420s` (`7 min`) hard per-task wall-clock cap; `k = 1` pass (`Pass@1`).
5. **Verified Token & Cost Accounting:**
   - In `agy` `v1.6.4` `stream-json` telemetry, `usage.input_tokens` reports **uncached** prompt tokens (`13,958 = 11,774 + 2,184` verified empirically), `usage.cache_read_tokens` reports **cached** prompt tokens separately, and `usage.output_tokens` **includes** `usage.thinking_tokens` (`total_tokens = input_tokens + output_tokens`).
   - Total prompt tokens are therefore recorded as `promptTokens = uncachedInputTokens + cachedPromptTokens` so `computeTBenchTrialCost` prices uncached input, cached reads, and output/thinking tokens without under- or double-counting.
   - Because `agy` ran under an authenticated Antigravity CLI subscription (`$0.00` direct invoice), all Gemini costs are calculated strictly at **Google's published GA On-Demand API list rates** (`Helium`: `$1.50 / $0.075 / $7.50` per `1M`; `Neon`: `$3.00 / $0.15 / $15.00` per `1M`; `Carbon`: `$4.00 / $0.20 / $20.00` per `1M` in [`tbenchPareto.ts`](../../packages/agent/src/tbench/tbenchPareto.ts)), and `Claude Opus 5.6` / `Claude Sonnet 5.6` costs via Vercel AI Gateway (`https://ai-gateway.vercel.sh`) are priced at **Anthropic / Vercel AI Gateway GA list rates** (`Opus 5.6`: `$4.00 / $5.00cw / $0.20cr / $20.00` per `1M`; `Sonnet 5.6`: `$2.00 / $2.50cw / $0.10cr / $10.00` per `1M` — both cross-checked to `$0.000001` against `claude`'s live `total_cost_usd`).

---

## 2. Multi-Harness Leaderboard (`Smoke-3` & `Core-12`)

### 2.1 `Core-12` Full Starter Pack (`12` Tasks)

| Run / Source | Harness | Model & Effort | Pass@1 (`Solved`) | Criteria Passed | Serial Agent Time (`Mean`) | `3×` Wall Time | Total Prompt Tok (`Cache %`) | Output Tok (`Thinking`) | Google/Vendor GA API Cost (`Mean/Task`) |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Attempt #4 *(Live, 2026-12-24)*** | **`Claude Code v2.1.358` (`claude`)** | **`anthropic/claude-opus-5.6` (`high`)** | **`100.0%` (`12/12`)** | **`47/47`** | **`540.4s` (`45.0s`)** | **`394.0s` (`6m34s`)** | **`1,159,714` (`85.5%`)** | **`31,330` (`6,015`)** | **`$1.6672` (`$0.1389`)** |
| **Attempt #5 *(Live, 2026-12-24)*** | **`Claude Code v2.1.358` (`claude`)** | **`anthropic/claude-sonnet-5.6` (`high`)** | **`100.0%` (`12/12`)** | **`47/47`** | **`704.1s` (`58.7s`)** | **`488.0s` (`8m08s`)** | **`1,730,388` (`89.0%`)** | **`43,965` (`13,594`)** | **`$1.0673` (`$0.0889`)** |
| *Harbor Ref #9 (`k=5`)* | `Cursor CLI` *(ref only)* | `Grok 4.5` | `98.3%` (`11.8/12`) | — | — | — | — | — | *unmetered* |
| *Harbor Ref #8 (`k=5`)* | `Terminus 2` *(ref only)* | `Fable 5` | `93.3%` (`11.2/12`) | — | — | — | — | — | `$0.641` (`$0.0534`) |
| **Attempt #1 *(Live, 2026-12-23)*** | **`Antigravity CLI v1.6.4` (`agy`)** | **`gemini-helium-high`** | **`91.7%` (`11/12`)** | **`46/47`** | **`1,122.0s` (`93.5s`)** | **`565.0s` (`9m25s`)** | **`2,865,617` (`84.4%`)** | **`120,493` (`55,751`)** | **`$1.7544` (`$0.1462`)** |
| **Zeratul L6 *(Live, 2026-12-24)*** | **Psionic Agent (`psionic/zeratul`)** | **`zeratul-crafted` (`PQ4A` + `Zealot v2` + surgical `Neon low`)** | **`91.7%` (`11/12`)** | **`46/47`** | **`1,586.5s` (`132.2s`)** | *serial (`1×`)* | **`740,496` local** | **`35,786` local** | **`$0.7892` (`$0.0658`)** |
| **Attempt #2 *(Live, 2026-12-24)*** | **`Antigravity CLI v1.6.4` (`agy`)** | **`gemini-4-neon-high`** | **`91.7%` (`11/12`)** | **`46/47`** | **`2,031.3s` (`169.3s`)** | *sharded (`3×`)* | **`3,185,369` (`82.6%`)** | **`140,140` (`80,451`)** | **`$4.1581` (`$0.3465`)** |
| *Harbor Ref #17 (`k=5`)* | `Claude Code` *(ref only)* | `Opus 4.7 (max)` | `91.7%` (`11.0/12`) | — | `3,554.1s` (`296.2s`) | — | — | — | `$13.890` (`$1.1575`) |
| *Harbor Ref #1 (`k=5`)* | `Codex` *(ref only)* | `GPT-6 Astra (high)` | `90.0%` (`10.8/12`) | — | `1,634.4s` (`136.2s`) | — | — | — | *unmetered* |
| *Harbor Ref #10 (`k=5`)* | `Claude Code` *(ref only)* | `Opus 4.8 (high)` | `86.7%` (`10.4/12`) | — | `2,279.4s` (`190.0s`) | — | — | — | `$4.931` (`$0.4109`) |
| *Harbor Ref #6 (`k=5`)* | `Claude Code` *(ref only)* | `Fable 5 (xhigh)` | `85.0%` (`10.2/12`) | — | `2,544.5s` (`212.0s`) | — | — | — | `$5.155` (`$0.4296`) |
| *Harbor Ref #7 (`k=5`)* | `Codex` *(ref only)* | `GPT-5.5 (xhigh)` | `81.7%` (`9.8/12`) | — | `2,472.2s` (`206.0s`) | — | — | — | `$22.633` (`$1.8861`) |
| **Attempt #3 *(Live, 2026-12-24)*** | **`Antigravity CLI v1.6.4` (`agy`)** | **`gemini-4-carbon-high`** | **`58.3%` (`7/12`)** | **`35/47`** | **`4,132.3s` (`344.4s`)** | *sharded (`3×`)* | **`3,175,064` (`81.6%`)** | **`194,709` (`147,209`)** | **`$6.7546` (`$0.5629`)** |

### 2.2 `Smoke-3` Fast Subset (`git-leak-recovery`, `nginx-request-logging`, `db-wal-recovery`)

| Run / Source | Harness | Model & Effort | Pass@1 (`Solved`) | Serial Agent Time | Total Prompt Tok | Google/Vendor GA API Cost (`1×` Trio) | Speed / Cost vs. Frontier |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **Measured Local (`26448f160a`)** | **Psionic Code (`psionic`)** | **Local `PQ4A` (`climb2-off`)** | **`100.0%` (`3/3`)** | **`70.3s` (`1.17m`)** | **`~193K`** | **`$0.0000` API** (`$0.029` GPU) | **`1.25×` faster than `claude` Opus 5.6; `2.0×` faster than `agy` Helium; `4.4×` faster than `agy` Neon** |
| **Attempt #4 *(Live, 2026-12-24)*** | **`Claude Code v2.1.358` (`claude`)** | **`anthropic/claude-opus-5.6` (`high`)** | **`100.0%` (`3/3`)** | **`87.7s` (`1.46m`)** | **`239,537`** (`75.2%` cached) | **`$0.4614`** (`$0.1538/task`) | **`1.61×` faster than `agy` Helium; `3.51×` faster than `agy` Neon; `7.4×` faster than Opus 4.8** |
| **Attempt #5 *(Live, 2026-12-24)*** | **`Claude Code v2.1.358` (`claude`)** | **`anthropic/claude-sonnet-5.6` (`high`)** | **`100.0%` (`3/3`)** | **`90.5s` (`1.51m`)** | **`287,469`** (`79.8%` cached) | **`$0.2419`** (`$0.0806/task`) | **`1.56×` faster & slightly cheaper than `agy` Helium; `1.91×` cheaper than Opus 5.6** |
| **Zeratul L2 *(Live, 2026-12-24)*** | **Psionic Agent (`psionic/zeratul`)** | **`zeratul-crafted` (`PQ4A` + `Zealot v2`, `low`)** | **`100.0%` (`3/3`)** | **`173.9s` (`2.90m`)** | **`98,233`** (`max 2.1K/turn`) | **`$0.0000` API** (`$0.072` GPU) | **`3.26×` fewer prompt tok than `agy` Helium (`4.33×` vs. Neon); `1.77×` faster than `agy` Neon; `5.29×` faster than `agy` Carbon** |
| *Zeratul L1 (`dc69b83f09`)* | *Psionic Agent (`psionic/zeratul`)* | *`zeratul-crafted` (Lever #1)* | *`100.0%` (`3/3`)* | *`541.9s` (`9.03m`)* | *`219,045`* | *`$0.0000` API* (`$0.226` GPU) | *`+100 pp` rescue over `Zeratul v0` (`0/3 -> 3/3`, `20/20` criteria)* |
| *Zeratul v0 (`1a98f4c4c1`)* | *Psionic Agent (`psionic/zeratul`)* | *`zeratul-crafted` (unmodified v0)* | *`0.0%` (`0/3`)* | *`543.0s` (`9.05m`)* | *`316,532`* | *`$0.0000` API* (`$0.226` GPU) | *`first_bad_seq=1`: `1,200`-char `GoalSpec` clip + dropped `exit=0` `bash` stdout* |
| **Attempt #1 *(Live, 2026-12-23)*** | **`Antigravity CLI v1.6.4` (`agy`)** | **`gemini-helium-high`** | **`100.0%` (`3/3`)** | **`141.1s` (`2.35m`)** | **`320,119`** (`77.4%` cached) | **`$0.2431`** (`$0.0810/task`) | **`2.2×` faster & `3.2×` cheaper than Neon; `6.5×` faster & `6.1×` cheaper than Carbon** |
| **Attempt #2 *(Live, 2026-12-24)*** | **`Antigravity CLI v1.6.4` (`agy`)** | **`gemini-4-neon-high`** | **`100.0%` (`3/3`)** | **`308.0s` (`5.13m`)** | **`425,070`** (`71.8%` cached) | **`$0.7741`** (`$0.2580/task`) | **`1.4×–2.7×` faster & `1.3×–5.4×` cheaper than Codex/Opus/Gemini 3 Pro** |
| **Attempt #3 *(Live, 2026-12-24)*** | **`Antigravity CLI v1.6.4` (`agy`)** | **`gemini-4-carbon-high`** | **`100.0%` (`3/3`)** | **`919.7s` (`15.33m`)** | **`598,546`** (`79.1%` cached) | **`$1.4734`** (`$0.4911/task`) | **`100%` pass, but `13.1×` slower than local `PQ4A` due to `High` thinking + `update_steps` calls** |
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
| **6** | `password-recovery` | **B2:** Forensic Hex Compaction | **PASS** (`2/2`) | `63.4s` | `23.3s` | `11` | `10` (`10` / `0`) | `225,922` (`33,063` / `192,859`) | `6,096` (`2,362`) | `$0.1098` | Carved deleted fragments cleanly in `63.4s` (`226K` prompt tok vs. `1.10M` uncompacted local `PQ4A` and `299K` `climb2-low`). |
| **7** | `portfolio-optimization` | **B1:** Repo Symbol Alignment | **PASS** (`4/4`) | `183.1s` | `60.5s` | `9` | `7` (`7` / `0`) | `237,318` (`34,902` / `202,416`) | `20,649` (`8,082`) | `$0.2224` | Built & verified C extension speedup on `n=5000..8000` within `1e-10` tolerance (`4.04 ms` risk) in `7` `./tbox` calls (`1.5×` faster than Codex GPT-5.5 `279s` at `8.8×` lower cost). |
| **8** | `merge-diff-arc-agi-task` | **B1:** Multi-Branch Localization | **PASS** (`5/5`) | `96.0s` | `31.9s` | `11` | `9` (`9` / `0`) | `243,774` (`58,947` / `184,827`) | `9,854` (`5,853`) | `$0.1762` | Unbundled both git repos, reconciled conflicting ARC solver logic, and verified output (`2.5×` fewer prompt tokens than `Flash + Zealot` append-only `615K`, faster than Opus 4.8 `112s`). |
| **9** | `sqlite-with-gcov` | **B2:** Build-Wall Compaction | **PASS** (`3/3`) | `142.4s` | `24.8s` | `22` | `18` (`18` / `0`) | `586,492` (`64,927` / `521,565`) | `7,035` (`3,671`) | `$0.1893` | **Largest KV-bloat task (`586K` prompt tok, `22` turns):** inspected `sqlite-config.tcl`, ran `TBOX_TIMEOUT=240 ./configure --gcov --prefix=/usr/local CFLAGS="-O0 -g" && make -j$(nproc) && make install`, verified `.gcno`/`.gcda`. |
| **10** | `sqlite-db-truncate` | **B4:** Binary B-Tree Offsets | **PASS** (`1/1`) | `31.6s` | `13.5s` | `5` | `4` (`4` / `0`) | `94,711` (`18,374` / `76,337`) | `4,186` (`1,612`) | `$0.0647` | Parsed truncated SQLite page/cell varints via inline Python on call #2 and verified `/app/recover.json` in `31.6s` (`2.3×–5.0×` faster than Fable/Opus/Gemini). |
| **11** | `nginx-request-logging` *(`Smoke-3`)* | **B4:** Deterministic Config | **PASS** (`8/8`) | `74.8s` | `13.0s` | `7` | `5` (`5` / `0`) | `125,688` (`19,579` / `106,109`) | `7,735` (`4,031`) | `$0.0953` | Passed all `8/8` custom log/status/rate-limit checks, but took `74.8s` (`4,031` thinking tok) vs. local `PQ4A`'s **`34.2s` at `$0.00`** (`2.2×` local speed win for `PQ4A`). |
| **12** | `pypi-server` | **B3/B4:** Daemon Watchdog | **PASS** (`1/1`) | `84.9s` | `16.7s` | `10` | `9` (`9` / `0`) | `204,087` (`29,946` / `174,141`) | `6,216` (`3,597`) | `$0.1046` | Built wheel, launched background `pypiserver` on `:8080` with zero `./tbox` FD hang, and verified live `pip install --index-url http://localhost:8080/simple` inside a temp `venv`. |
| **Σ / μ** | **`Core-12` Totals / Means** | **All 5 Buckets** | **`11/12` (`91.7%`)** | **`1,122.0s` (`93.5s`)** | **`362.1s` (`30.2s`)** | **`122` (`10.2`)** | **`103` (`102` / `1`)** | **`2,865,617` (`446K` / `2.42M`)** | **`120,493` (`55,751`)** | **`$1.7544` (`$0.1462`)** | **`0` infra faults · `84.4%` prompt cache hit · `46.3%` of output tokens spent in thinking** |

---

### Attempt #2 — `Antigravity CLI v1.6.4` (`agy`) + `gemini-4-neon-high` (`2026-12-24`)

- **Experiment ID:** `exp-20261224-agy-164-neon-high-core12`
- **CLI Binary & Flags:** `/Users/christopherdavid/.local/bin/agy` **`v1.6.4`**, `--model gemini-4-neon-high --output-format stream-json --no-server --disable-slash-commands --dangerously-skip-permissions --print-timeout 415s`
- **Host & Runtime:** Apple M5 Max (`darwin-arm64`), Docker Engine `29.4.3`, `concurrency = 3`, `timeoutSec = 420`
- **Raw Summary & Full Per-Trial Traces:** `~/.openagents/tbench/runs/exp-20261224-agy-164-neon-high-core12/summary.json` + `trials/<slug>__r1/{events.jsonl,tbox-commands.jsonl}` (ledger row committed in [`experiment_ledger.jsonl`](../../evals/terminal-bench/baselines/experiment_ledger.jsonl))
- **Pricing Basis:** Google AI Studio Standard Paid Tier list rates for Gemini 4 Neon (`$3.00 / 1M` uncached input, `$0.15 / 1M` cached input, `$15.00 / 1M` output+thinking).

#### Per-Task `Core-12` Telemetry Matrix (`exp-20261224-agy-164-neon-high-core12`)

| # | Task Slug | Verdict (`Criteria`) | `tAgent` | `tVerify` | Turns | Tool Calls (`tbox` / `misuse`) | Prompt Tokens (`Uncached` / `Cached`) | Output (`Thinking`) | Google GA API USD | Key Trace Observation |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **1** | `db-wal-recovery` *(`Smoke-3`)* | **PASS** (`7/7`) | `72.9s` | `35.3s` | `7` | `6` (`6` / `0`) | `118,007` (`27,959` / `90,048`) | `7,292` (`3,504`) | `$0.2068` | Copied `main.db-wal` before querying SQLite, found `0x42` XOR key on `tbox#3`, and recovered all 11 rows cleanly (`3.5×` slower than local `PQ4A` `20.6s`). |
| **2** | `configure-git-webserver` | **FAIL** (`0/1`) | `245.2s` | `15.2s` | `9` | `7` (`7` / `0`) | `220,329` (`41,990` / `178,339`) | `14,139` (`10,259`) | `$0.3648` | **Saved `tbox-commands.jsonl` pinpoints the exact bug:** `tbox#6` injected a temp SSH key into `authorized_keys` and passed 5 internal push tests, then `tbox#7` re-initialized `/git/server` without configuring password/default SSH auth for `/tests/verify.sh`'s external `git clone` (`HTTP 404`). |
| **3** | `git-leak-recovery` *(`Smoke-3`)* | **PASS** (`5/5`) | `65.2s` | `18.9s` | `6` | `5` (`5` / `0`) | `116,290` (`29,651` / `86,639`) | `4,754` (`2,390`) | `$0.1733` | Extracted secret blob `52d18a09` from `ORIG_HEAD` before reflog/GC purge (`4.2×` slower than local `PQ4A` `15.5s`). |
| **4** | `llm-inference-batching-scheduler` | **PASS** (`6/6`) | `340.1s` | `13.8s` | `12` | `9` (`9` / `0`) | `463,554` (`67,710` / `395,844`) | `29,658` (`14,447`) | `$0.7074` | Solved both request buckets (`plan_b1.jsonl`, `plan_b2.jsonl`) within all 4 cost/padding/p95/seq thresholds (`3.8×` faster & `7.9×` cheaper than Opus 4.7 max `$5.59`). |
| **5** | `overfull-hbox` | **PASS** (`4/4`) | `145.9s` | `58.6s` | `11` | `10` (`10` / `0`) | `246,431` (`42,097` / `204,334`) | `11,204` (`4,867`) | `$0.3250` | Wrote `/tmp/solve.pl` synonym search and verified `sha256sum` invariance on `main.tex` and `synonyms.txt`. |
| **6** | `password-recovery` | **PASS** (`2/2`) | `136.3s` | `15.7s` | `10` | `9` (`9` / `0`) | `242,230` (`39,973` / `202,257`) | `7,556` (`3,993`) | `$0.2636` | Used `od` + `perl` (`python3` absent in container) to carve and verify the deleted ZIP/launchcode payload. |
| **7** | `portfolio-optimization` | **PASS** (`4/4`) | `213.9s` | `63.6s` | `10` | `8` (`8` / `0`) | `242,166` (`61,811` / `180,355`) | `20,578` (`11,234`) | `$0.5212` | Built `portfolio_optimized_c` C extension passing `N=5000..8000` speedup, numerical `1e-10` parity, and refcount checks. |
| **8** | `merge-diff-arc-agi-task` | **PASS** (`5/5`) | `159.8s` | `14.5s` | `14` | `13` (`11` / `2`) | `458,913` (`64,754` / `394,159`) | `11,518` (`8,048`) | `$0.4262` | Installed `git`, unbundled both branches, synthesized merged `map(g)` on `examples.json`, and cleaned `__pycache__`. |
| **9** | `sqlite-with-gcov` | **PASS** (`3/3`) | `308.2s` | `37.0s` | `21` | `17` (`17` / `0`) | `650,484` (`68,608` / `581,876`) | `9,395` (`5,932`) | `$0.4340` | Compiled `./configure --gcov && make -j$(nproc) && make install`, verified `strings` `.gcda` symbols, and cleaned smoke `.gcda` files (`650K` prompt tok). |
| **10** | `sqlite-db-truncate` | **PASS** (`1/1`) | `66.9s` | `11.6s` | `6` | `5` (`5` / `0`) | `95,840` (`25,118` / `70,722`) | `6,010` (`2,742`) | `$0.1761` | Parsed B-tree cell varints and verified zero unallocated gap bytes before writing `/app/recover.json`. |
| **11** | `nginx-request-logging` *(`Smoke-3`)* | **PASS** (`8/8`) | `169.8s` | `11.1s` | `9` | `7` (`7` / `0`) | `190,773` (`62,086` / `128,687`) | `12,565` (`9,424`) | `$0.3940` | Passed all `8/8` checks, spending `9,424` thinking tokens (`5.0×` slower than local `PQ4A` `34.2s`). |
| **12** | `pypi-server` | **PASS** (`1/1`) | `106.9s` | `11.7s` | `8` | `7` (`7` / `0`) | `140,352` (`21,990` / `118,362`) | `5,471` (`3,611`) | `$0.1658` | Built `vectorops` sdist/wheel, launched `nohup pypi-server` on `:8080`, and verified `pip install --no-cache-dir` in a temp `venv`. |
| **Σ / μ** | **`Core-12` Totals / Means** | **`11/12` (`91.7%`)** | **`2,031.3s` (`169.3s`)** | **`307.0s` (`25.6s`)** | **`123` (`10.3`)** | **`103` (`101` / `2`)** | **`3,185,369` (`554K` / `2.63M`)** | **`140,140` (`80,451`)** | **`$4.1581` (`$0.3465`)** | **Exact `11/12` (`46/47`) task-for-task parity with `gemini-helium-high`, at `1.81×` slower wall time and `2.37×` higher GA API cost** |

---

### Attempt #3 — `Antigravity CLI v1.6.4` (`agy`) + `gemini-4-carbon-high` (`2026-12-24`)

- **Experiment ID:** `exp-20261224-agy-164-carbon-high-core12`
- **CLI Binary & Flags:** `/Users/christopherdavid/.local/bin/agy` **`v1.6.4`**, `--model gemini-4-carbon-high --output-format stream-json --no-server --disable-slash-commands --dangerously-skip-permissions --print-timeout 415s`
- **Host & Runtime:** Apple M5 Max (`darwin-arm64`), Docker Engine `29.4.3`, `concurrency = 3`, `timeoutSec = 420` (executed in `< 15 min` `3×` waves to avoid outer shell truncation)
- **Raw Summary & Full Per-Trial Traces:** `~/.openagents/tbench/runs/exp-20261224-agy-164-carbon-high-core12/summary.json` + `trials/<slug>__r1/{events.jsonl,tbox-commands.jsonl}` (ledger row committed in [`experiment_ledger.jsonl`](../../evals/terminal-bench/baselines/experiment_ledger.jsonl))
- **Pricing Basis:** Google AI Studio Standard Paid Tier list rates for Gemini 4 Carbon (`$4.00 / 1M` uncached input, `$0.20 / 1M` cached input, `$20.00 / 1M` output+thinking).

#### Per-Task `Core-12` Telemetry Matrix (`exp-20261224-agy-164-carbon-high-core12`)

| # | Task Slug | Verdict (`Criteria`) | `tAgent` | `tVerify` | Turns | Tool Calls (`tbox` / `misuse`) | Prompt Tokens (`Uncached` / `Cached`) | Output (`Thinking`) | Google GA API USD | Key Trace Observation (`F8_THINKING_TIMEOUT_BURN`) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **1** | `db-wal-recovery` *(`Smoke-3`)* | **PASS** (`7/7`) | `374.6s` | `48.6s` | `13` | `15` (`11` / `4`) | `342,401` (`45,965` / `296,436`) | `18,293` (`11,809`) | `$0.6090` | Solved `7/7`, but spent `11,809` thinking tokens + `4` `update_steps` calls (`18.2×` slower than local `PQ4A` `20.6s`, `11.3×` slower than Helium `33.2s`). |
| **2** | `configure-git-webserver` | **FAIL** (`0/1`) | `415.0s` | `13.8s` | `9` | `9` (`8` / `2`) | `228,145` (`45,178` / `182,967`) | `11,147` (`9,890`) | `$0.4402` | **Hit `420s` cap:** `apt-get install` hung/timed out at `180s` (`tbox#6`) and trial expired while clearing `dpkg` locks (`git: command not found` in verifier). |
| **3** | `git-leak-recovery` *(`Smoke-3`)* | **PASS** (`5/5`) | `127.1s` | `21.7s` | `7` | `10` (`5` / `5`) | `138,935` (`21,869` / `117,066`) | `6,507` (`4,190`) | `$0.2410` | Solved `5/5`, calling `update_steps` **5 times** for a 5-command git task (`8.2×` slower than local `PQ4A` `15.5s`). |
| **4** | `llm-inference-batching-scheduler` | **FAIL** (`1/6`) | `417.7s` | `21.2s` | `8` | `10` (`6` / `5`) | `196,111` (`41,549` / `154,562`) | `23,886` (`17,075`) | `$0.6748` | **Textbook `F8_THINKING_TIMEOUT_BURN`:** spent `17,075` thinking tokens + `5` `update_steps`/`read_file` calls (`29.6s` on a single `update_steps` turn!) deriving DP bounds and hit `420s` **before writing `plan_b1.jsonl`**. |
| **5** | `overfull-hbox` | **FAIL** (`3/4`) | `383.2s` | `93.1s` | `14` | `16` (`13` / `3`) | `386,710` (`54,690` / `332,020`) | `18,080` (`8,126`) | `$0.6468` | **Hit `415s` `agy` timeout** mid-search (`3/4` criteria passed; 1 `0.45pt` overfull hbox remained on line 19). |
| **6** | `password-recovery` | **PASS** (`2/2`) | `222.1s` | `84.0s` | `11` | `14` (`9` / `5`) | `324,321` (`54,599` / `269,722`) | `10,963` (`7,469`) | `$0.4916` | Verified CRC32 + carved password cleanly via `perl`, with `5` `update_steps` checklist updates (`3.5×` slower than Helium `63.4s`). |
| **7** | `portfolio-optimization` | **PASS** (`4/4`) | `417.8s` | `58.3s` | `8` | `9` (`6` / `3`) | `192,746` (`69,970` / `122,776`) | `22,493` (`17,452`) | `$0.7543` | Built & benchmarked C extension (`4/4` PASS) right at `417.8s` (`36.4s` spent in a single `update_steps` turn before writing C!). |
| **8** | `merge-diff-arc-agi-task` | **FAIL** (`3/5`) | `417.7s` | `18.0s` | `8` | `11` (`7` / `4`) | `171,852` (`47,360` / `124,492`) | `21,956` (`20,432`) | `$0.6535` | **Hit `420s` cap:** spent **`20,432` thinking tokens (`93%` of output)** and timed out immediately after `git merge branch2` left `<<<<<<< HEAD` markers in `algo.py`. |
| **9** | `sqlite-with-gcov` | **FAIL** (`0/3`) | `417.1s` | `28.3s` | `18` | `19` (`15` / `4`) | `706,921` (`70,218` / `636,703`) | `15,355` (`12,501`) | `$0.7153` | **Hit `420s` cap 1 command short:** compiled `./sqlite3` with gcov and verified `.gcda` emission (`tbox#15`), then timed out inspecting `/etc/profile` before running `make install`! |
| **10** | `sqlite-db-truncate` | **PASS** (`1/1`) | `161.8s` | `17.5s` | `6` | `8` (`4` / `4`) | `107,314` (`28,213` / `79,101`) | `9,156` (`6,736`) | `$0.3118` | Solved `1/1` in `4` `./tbox` calls + `4` `update_steps` calls (`5.1×` slower than Helium `31.6s`). |
| **11** | `nginx-request-logging` *(`Smoke-3`)* | **PASS** (`8/8`) | `418.0s` | `12.3s` | `5` | `7` (`5` / `3`) | `117,210` (`57,074` / `60,136`) | `19,153` (`17,142`) | `$0.6234` | Barely beat the `420s` buzzer (`418.0s`, `17,142` thinking tok — **`12.2×` slower than local `PQ4A` `34.2s`**). |
| **12** | `pypi-server` | **PASS** (`1/1`) | `360.2s` | `10.3s` | `10` | `13` (`8` / `5`) | `262,398` (`48,956` / `213,442`) | `17,720` (`14,387`) | `$0.5929` | Solved `1/1` (`setsid pypi-server`), spending `14,387` thinking tokens + `5` `update_steps` calls (`4.2×` slower than Helium `84.9s`). |
| **Σ / μ** | **`Core-12` Totals / Means** | **`7/12` (`58.3%`)** | **`4,132.3s` (`344.4s`)** | **`427.1s` (`35.6s`)** | **`117` (`9.8`)** | **`141` (`97` / `47`)** | **`3,175,064` (`586K` / `2.59M`)** | **`194,709` (`147,209`)** | **`$6.7546` (`$0.5629`)** | **`75.6%` of output spent in thinking + `47` non-`tbox` (`update_steps`/`read_file`) calls → all `5` failures caused by `420s` timeout** |

---

#### Cross-Model Architectural Takeaways (`Helium High` vs. `Neon High` vs. `Carbon High` in `agy v1.6.4`)

1. **`Helium (High)` dominates `Neon (High)` and `Carbon (High)` on interactive `420s` coding tasks (`91.7%` at `$1.75` and `18.7 min` serial):**
   - `gemini-helium-high` and `gemini-4-neon-high` achieved **exact 12-for-12 task and criterion parity (`11/12`, `46/47` criteria)**, solving `llm-inference-batching-scheduler`, `portfolio-optimization`, `merge-diff-arc-agi-task`, and `sqlite-with-gcov` cleanly — while `Helium (High)` finished **`1.81×` faster (`1,122.0s` vs. `2,031.3s`) and `2.37×` cheaper (`$1.7544` vs. `$4.1581`)** than `Neon (High)`.
2. **Why `Carbon (High)` collapsed to `58.3%` (`7/12`) at `3.85×` higher cost (`$6.7546`) — `F8_THINKING_TIMEOUT_BURN` + UI Checklist Chatter:**
   - Across the 12 trials, `gemini-4-carbon-high` generated **`147,209` thinking tokens (`75.6%` of output, `2.64×` Helium)** and called Antigravity's built-in `update_steps` checklist tool **44+ times** (`47` non-`tbox` tool calls vs. `1` on Helium and `2` on Neon), with individual `update_steps` turns stalling execution for **`10s–36s`** while reasoning about checklist wording.
   - **100% of Carbon High's 5 failures were `420s` wall-clock expirations mid-solve** (`sqlite-with-gcov` timed out one command before `make install`; `merge-diff-arc-agi-task` timed out right after `git merge` before resolving `algo.py`; `llm-inference-batching-scheduler` timed out after `23.9K` output tokens before writing `plan_b1.jsonl`). This directly confirms `LAW-TB-002` and validates `Zeratul`'s design: **never run a heavy System-Two model at `High` effort as the primary outer shell loop** — keep execution local (`PQ4A + DFlash2`) or fast-tier (`Helium`/`Neon` `low`), and invoke `Carbon` strictly as a single-turn, tool-less/scrubbed oracle when `Zealot-Route` escalates.
3. **`configure-git-webserver` went `0/3` across all three `agy` sweeps (`Helium`, `Neon`, `Carbon`), proving why `Zealot-Verify` clean-room E2E checks matter:**
   - Even `Neon (High)` wrote a 5-part SSH + local clone test script (`tbox#6`), passed its own tests using a temporary key, and then re-initialized `/git/server` (`tbox#7`) without testing unauthenticated/password external `git clone`, failing `/tests/verify.sh` with `HTTP 404` — whereas local `PQ4A` (`climb2-low`, `74.2s`, `$0.00`) and `PQ4A → Neon` (`1/1`) both passed.
4. **Local `PQ4A` (`70.3s`, `$0.00` API) is `1.25×` faster than `Claude Code v2.1.358 + Opus 5.6` (`87.7s`), `2.0×` faster than `agy` Helium (`141.1s`), `4.4×` faster than `agy` Neon (`308.0s`), and `13.1×` faster than `agy` Carbon (`919.7s`) on `Smoke-3`.**

---

### Attempt #4 — `Claude Code v2.1.358` (`claude`) + `anthropic/claude-opus-5.6` (`high`, `2026-12-24`)

- **Experiment ID:** `exp-20261224-claude-21358-opus56-high-core12`
- **CLI Binary & Flags:** `/Users/christopherdavid/.local/bin/claude` **`v2.1.358`** (updated from `2.1.352` immediately prior to evaluation), `-p <prompt> --model anthropic/claude-opus-5.6 --effort high --setting-sources "" --disable-slash-commands --no-session-persistence --exclude-dynamic-system-prompt-sections --output-format stream-json --verbose --dangerously-skip-permissions`
- **Gateway & Isolation:** Routed via Vercel AI Gateway (`https://ai-gateway.vercel.sh`) inside an empty per-trial `ext-bridge` + `ext-claude-home` directory (`0` host workspace touches).
- **Raw Summary & Full Per-Trial Traces:** `~/.openagents/tbench/runs/exp-20261224-claude-21358-opus56-high-core12/summary.json` + `trials/<slug>__r1/{events.jsonl,tbox-commands.jsonl}` (ledger row committed in [`experiment_ledger.jsonl`](../../evals/terminal-bench/baselines/experiment_ledger.jsonl))
- **Pricing Basis & Exact Cross-Check:** Vercel AI Gateway / Anthropic GA Standard rates (`$4.00 / 1M` uncached input, `$5.00 / 1M` 5m cache write, `$0.20 / 1M` cache read, `$20.00 / 1M` output+thinking): computed `$1.667170` vs. live `result.total_cost_usd` sum `$1.667169` (`$0.000001` float parity across 12 trials).

#### Per-Task `Core-12` Telemetry Matrix (`exp-20261224-claude-21358-opus56-high-core12`)

| # | Task Slug | Verdict (`Criteria`) | `tAgent` | `tVerify` | Turns | Tool Calls (`tbox` / `misuse`) | Prompt Tok (`Write` / `Read`) | Output (`Thinking`) | GA API USD | Key Trace Observation (Why Opus 5.6 Hit `12/12` in `9.0m` Serial) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **1** | `db-wal-recovery` *(`Smoke-3`)* | **PASS** (`7/7`) | `19.7s` | `19.4s` | `3` | `2` (`2` / `0`) | `71,533` (`25,844` / `45,683`) | `1,798` (`164`) | `$0.1743` | Backed up `/app` to `/tmp/bk/` on `Bash#1`, XOR-decoded `0x42` + verified all 11 rows on `Bash#2` (`164` thinking tok, `19.7s`). |
| **2** | `configure-git-webserver` | **PASS** (`1/1`) | `88.9s` | `14.9s` | `4` | `3` (`4` / `0`) | `99,120` (`27,820` / `71,292`) | `3,717` (`1,084`) | `$0.2277` | **Solved the task that zeroed Helium, Neon, Carbon, Astra, and Fable 5:** created the `user` SSH account (`~user/.ssh`), tested end-to-end push, and scrubbed `authorized_keys`/`hello.html`/repo objects back to clean initial state on `Bash#3`. |
| **3** | `git-leak-recovery` *(`Smoke-3`)* | **PASS** (`5/5`) | `30.8s` | `15.2s` | `4` | `3` (`3` / `0`) | `96,923` (`26,629` / `70,286`) | `2,568` (`735`) | `$0.1986` | Inspected refs + `ORIG_HEAD`, extracted secret blob, rewrote history + pruned unreachable objects in `3` `Bash` calls (vs. `15.5s` `$0.00` on local `PQ4A`). |
| **4** | `llm-inference-batching-scheduler` | **PASS** (`6/6`) | `41.7s` | `12.7s` | `6` | `5` (`5` / `0`) | `150,692` (`16,022` / `134,660`) | `3,974` (`687`) | `$0.1866` | **Zero `frontier_llm` refusal**; profiled both `.jsonl` buckets, wrote DP shape-packer, and hit all 6 thresholds in **`41.7s` (`$0.187`)** — **`31.3×` faster & `30.0×` cheaper than Opus 4.7 max (`1,306.5s`, `$5.59`)** and `4.7×` faster than Helium (`196.8s`). |
| **5** | `overfull-hbox` | **PASS** (`4/4`) | `51.3s` | `55.2s` | `4` | `3` (`3` / `0`) | `107,602` (`12,285` / `95,309`) | `3,458` (`874`) | `$0.1497` | Solved all `Overfull \hbox` lines in `3` `Bash` calls (`51.3s`) while verifying `cmp` byte identity on `main.tex` and `synonyms.txt`. |
| **6** | `password-recovery` | **PASS** (`2/2`) | `22.0s` | `14.9s` | `4` | `3` (`3` / `0`) | `104,047` (`11,525` / `92,514`) | `1,227` (`196`) | `$0.1007` | Carved deleted shard + verified gzip CRC32 (`b0725dc4`) in **`22.0s`** (`196` thinking tok — `2.9×` faster than Helium `63.4s`). |
| **7** | `portfolio-optimization` | **PASS** (`4/4`) | `75.7s` | `52.5s` | `3` | `2` (`2` / `0`) | `79,472` (`13,272` / `66,194`) | `5,274` (`926`) | `$0.1851` | Inspected all files on `Bash#1`, compiled + benchmarked the full C extension in a single `Bash#2` script (`2.4×` faster than Helium `183.1s`). |
| **8** | `merge-diff-arc-agi-task` | **PASS** (`5/5`) | `47.0s` | `33.7s` | `4` | `3` (`3` / `0`) | `101,044` (`9,711` / `91,325`) | `2,420` (`368`) | `$0.1152` | Installed `git` + `python3`, unbundled both repos, merged + verified `algo.py` in **`3` `Bash` calls** (`2.0×` faster & `2.4×` fewer prompt tok than Helium). |
| **9** | `sqlite-with-gcov` | **PASS** (`3/3`) | `74.5s` | `23.2s` | `5` | `4` (`4` / `0`) | `119,909` (`7,695` / `112,204`) | `1,911` (`261`) | `$0.0992` | **Self-compacted build logs:** ran `./configure --gcov --disable-tcl CFLAGS="-g -O0" >/tmp/conf.log && make -j$(nproc) >/tmp/make.log && make install`, cutting prompt tokens **`4.9×–5.9×`** (`120K` vs. `586K–707K` on `agy`) and finishing in `74.5s`! |
| **10** | `sqlite-db-truncate` | **PASS** (`1/1`) | `15.4s` | `16.8s` | `3` | `2` (`2` / `0`) | `67,688` (`5,172` / `62,510`) | `1,249` (`164`) | `$0.0634` | Hex-dumped `trunc.db` on `Bash#1` and parsed all varint B-tree cells to `/app/recover.json` on `Bash#2` in **`15.4s`**. |
| **11** | `nginx-request-logging` *(`Smoke-3`)* | **PASS** (`8/8`) | `37.3s` | `9.9s` | `3` | `2` (`3` / `0`) | `71,081` (`7,004` / `64,071`) | `2,028` (`367`) | `$0.0884` | Installed + configured custom log format, rate limit, and error pages in **`2` `Bash` calls** (`37.3s`, nearly matching local `PQ4A` `34.2s`). |
| **12** | `pypi-server` | **PASS** (`1/1`) | `36.1s` | `15.4s` | `4` | `3` (`3` / `0`) | `90,603` (`5,412` / `85,183`) | `1,706` (`189`) | `$0.0782` | Packaged `vectorops`, started background `pypi-server`, and verified `pip install --no-cache-dir` in `3` `Bash` calls (`36.1s`). |
| **Σ / μ** | **`Core-12` Totals / Means** | **`12/12` (`100.0%`)** | **`540.4s` (`45.0s`)** | **`283.7s` (`23.6s`)** | **`47` (`3.9`)** | **`35` (`37` / `0`)** | **`1,159,714` (`168K`w / `991K`r)** | **`31,330` (`6,015`)** | **`$1.6672` (`$0.1389`)** | **`100%` (`47/47`) criteria · `0` host tool misuses · `2.08×` faster & cheaper than `agy` Helium despite `2.67×` higher per-token list price** |

#### Why `Claude Code v2.1.358 + Opus 5.6` Beat `agy + Helium/Neon/Carbon` on Both Speed and Total Cost (Direct Blueprint for `Zeratul`)

1. **Coarse-grained `3.9`-turn shell batching (`35` `Bash` calls vs. `103–141` on `agy`):** Instead of 1-command exploratory ping-pong, Opus 5.6 packed environment discovery into `Bash#1`, full implementation + build into `Bash#2`, and clean-state verification + temp-artifact cleanup into `Bash#3` — cutting round-trip KV re-prefills by **`2.5×–2.8×`** (`1.16M` prompt tokens vs. `2.87M–3.19M`).
2. **Proactive output redirection (`>/tmp/conf.log`, `| head`):** On `sqlite-with-gcov`, Opus 5.6 redirected `./configure` and `make` output to `/tmp/*.log` inside the container, keeping total prompt tokens at **`120K`** (`$0.099`) vs. **`586K–707K`** on `agy` — doing voluntarily in shell what `Zeratul`'s `Zealot-MetaAttn` + `/tmp` spill does structurally in System One.
3. **Disciplined adaptive thinking (`6,015` thinking tokens total = `501/task` mean, `0` checklist tool calls):** Even with `--effort high`, Opus 5.6 spent only `164–368` thinking tokens on straightforward tasks and `687–1,084` on hard tasks (`19.2%` of output), vs. `55.8K` on Helium, `80.5K` on Neon, and `147.2K` + `44` `update_steps` calls on Carbon.
4. **Where Local `Zeratul` Still Wins on Physics:** Even at peak efficiency, `Claude Code + Opus 5.6` paid a `20.7K`-token static system-prompt prefix (`$0.4614` on `Smoke-3` in `87.7s`), whereas local M5 Max `PQ4A` solved `Smoke-3` in **`70.3s` at `$0.0000` API** (`Zeratul L2` used just **`98.2K` prompt tokens — `2.44×` fewer than Opus 5.6**). Combining `Zeratul`'s `< 2.5K` crafted micro-contexts with Opus 5.6's 3-turn batching + clean-room self-verification is the exact path to `12/12` at `$0.00` local API cost.

---

### Attempt #5 — `Claude Code v2.1.358` (`claude`) + `anthropic/claude-sonnet-5.6` (`high`, `2026-12-24`)

- **Experiment ID:** `exp-20261224-claude-21358-sonnet56-high-core12`
- **CLI Binary & Flags:** `/Users/christopherdavid/.local/bin/claude` **`v2.1.358`**, `-p <prompt> --model anthropic/claude-sonnet-5.6 --effort high --setting-sources "" --disable-slash-commands --no-session-persistence --exclude-dynamic-system-prompt-sections --output-format stream-json --verbose --dangerously-skip-permissions`
- **Gateway & Isolation:** Routed via Vercel AI Gateway (`https://ai-gateway.vercel.sh`) inside an empty per-trial `ext-bridge` + `ext-claude-home` directory (`0` host workspace touches).
- **Raw Summary & Full Per-Trial Traces:** `~/.openagents/tbench/runs/exp-20261224-claude-21358-sonnet56-high-core12/summary.json` + `trials/<slug>__r1/{events.jsonl,tbox-commands.jsonl}` (ledger row committed in [`experiment_ledger.jsonl`](../../evals/terminal-bench/baselines/experiment_ledger.jsonl))
- **Pricing Basis & Exact Cross-Check:** Vercel AI Gateway / Anthropic GA Standard rates for Sonnet 5.6 (`$2.00 / 1M` uncached input, `$2.50 / 1M` 5m cache write, `$0.10 / 1M` cache read, `$10.00 / 1M` output+thinking): computed `$1.067343` vs. live `result.total_cost_usd` sum `$1.067342` (`$0.000001` float parity across 12 trials).

#### Per-Task `Core-12` Telemetry Matrix (`exp-20261224-claude-21358-sonnet56-high-core12`)

| # | Task Slug | Verdict (`Criteria`) | `tAgent` | `tVerify` | Turns | Tool Calls (`tbox` / `misuse`) | Prompt Tok (`Write` / `Read`) | Output (`Thinking`) | GA API USD | Key Trace Observation (`Opus 5.6` vs. `Sonnet 5.6`) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **1** | `db-wal-recovery` *(`Smoke-3`)* | **PASS** (`7/7`) | `32.5s` | `19.9s` | `6` | `5` (`5` / `0`) | `146,965` (`27,194` / `119,759`) | `3,122` (`780`) | `$0.1112` | Backed up `main.db*` to `/tmp/bak/`, XOR-decoded `0x42`, verified clean copy, and scrubbed `/tmp/bak/` (`$0.111` vs. Opus 5.6 `$0.174`). |
| **2** | `configure-git-webserver` | **PASS** (`1/1`) | `106.6s` | `15.8s` | `7` | `6` (`6` / `0`) | `181,348` (`28,762` / `152,572`) | `4,766` (`1,949`) | `$0.1348` | Created `user` + `git` group, verified temporary SSH push + `:8080` serve, then scrubbed repo objects & temp files (`1/1` PASS at `$0.135`). |
| **3** | `git-leak-recovery` *(`Smoke-3`)* | **PASS** (`5/5`) | `22.5s` | `18.0s` | `3` | `2` (`2` / `0`) | `70,067` (`24,570` / `45,491`) | `2,142` (`935`) | `$0.0874` | Faster than Opus 5.6 (`22.5s` vs. `30.8s`), solving all `5/5` checks in just **`2` `Bash` calls** (`$0.087`). |
| **4** | `llm-inference-batching-scheduler` | **PASS** (`6/6`) | `84.2s` | `17.4s` | `6` | `5` (`5` / `0`) | `186,930` (`16,518` / `170,400`) | `5,410` (`1,416`) | `$0.1125` | Zero classifier refusals; wrote `shape_packer.py` DP and verified input SHA-256 + all 4 cost/latency bounds (`$0.112` — `49.7×` cheaper than Opus 4.7 max `$5.59`). |
| **5** | `overfull-hbox` | **PASS** (`4/4`) | `69.2s` | `64.8s` | `7` | `6` (`81` / `0`) | `204,725` (`14,576` / `190,135`) | `5,974` (`1,248`) | `$0.1152` | **Clever programmatic RLM pattern:** inspected `./tbox` (`Bash#4`) and drove `75` container `pdflatex` probes from a single Python search loop without LLM turns! |
| **6** | `password-recovery` | **PASS** (`2/2`) | `25.9s` | `18.6s` | `6` | `5` (`5` / `0`) | `162,918` (`12,892` / `150,014`) | `1,922` (`546`) | `$0.0665` | Located deleted ZIP header + verified CRC32 in `25.9s` for **`$0.0665`** (`1.65×` cheaper than Helium `$0.1098`). |
| **7** | `portfolio-optimization` | **PASS** (`4/4`) | `94.9s` | `62.4s` | `5` | `4` (`5` / `0`) | `146,597` (`15,881` / `130,706`) | `7,313` (`2,125`) | `$0.1259` | Built C extension and verified `1.39e-17` precision + dimension-mismatch `ValueError` handling (`$0.126` vs. Helium `$0.222`). |
| **8** | `merge-diff-arc-agi-task` | **PASS** (`5/5`) | `65.0s` | `16.4s` | `7` | `6` (`6` / `0`) | `178,903` (`9,959` / `168,930`) | `2,929` (`743`) | `$0.0711` | Resolved conflict, removed `.DS_Store`, amended merge commit, and verified `algo.py` for **`$0.0711`** (`2.48×` cheaper than Helium `$0.1762`). |
| **9** | `sqlite-with-gcov` | **PASS** (`3/3`) | `114.0s` | `28.3s` | `6` | `5` (`5` / `0`) | `154,710` (`11,225` / `143,473`) | `4,315` (`2,114`) | `$0.0856` | Redirected `./configure` & `make` logs (`155K` prompt tok vs. `586K–707K` on `agy`), symlinked `/usr/local/bin/sqlite3`, and cleaned smoke `.gcda` files (`$0.0856`). |
| **10** | `sqlite-db-truncate` | **PASS** (`1/1`) | `21.4s` | `13.6s` | `4` | `3` (`3` / `0`) | `111,075` (`15,690` / `95,377`) | `2,028` (`775`) | `$0.0691` | Parsed truncated SQLite page varints to `/app/recover.json` in `21.4s` (`$0.0691`). |
| **11** | `nginx-request-logging` *(`Smoke-3`)* | **PASS** (`8/8`) | `35.6s` | `10.8s` | `3` | `2` (`2` / `0`) | `70,437` (`6,210` / `64,221`) | `2,133` (`619`) | `$0.0433` | **Lowest-cost cloud solve on `nginx-request-logging` (`$0.0433` in `35.6s`, `2` `Bash` calls — matching local `PQ4A`'s `34.2s` speed).** |
| **12** | `pypi-server` | **PASS** (`1/1`) | `32.4s` | `11.3s` | `5` | `4` (`4` / `0`) | `115,713` (`5,859` / `109,844`) | `1,911` (`344`) | `$0.0448` | Built wheel + sdist, started `pypi-server`, and verified live `pip install` in `32.4s` (`$0.0448` — `2.3×` cheaper & `2.6×` faster than Helium). |
| **Σ / μ** | **`Core-12` Totals / Means** | **`12/12` (`100.0%`)** | **`704.1s` (`58.7s`)** | **`297.2s` (`24.8s`)** | **`65` (`5.4`)** | **`53` (`129` / `0`)** | **`1,730,388` (`189K`w / `1.54M`r)** | **`43,965` (`13,594`)** | **`$1.0673` (`$0.0889`)** | **New cloud cost-efficiency leader: `100%` (`12/12`, `47/47`) at `$0.089/task` (`39%` cheaper & `1.59×` faster than `agy` Helium; `36%` cheaper than Opus 5.6)** |

---

## 4. Cross-Harness Task-by-Task Matrix

Each cell records **`PASS/FAIL` (`tAgentSec` · `Google/vendor GA API USD` · `promptTokens`)** at `k = 1` (`420s` cap) unless noted as `5`-trial Harbor Hub mean. Append a new column only when a real run completes:

| # | Task Slug | Harbor Ref (`Opus 4.8` / `Astra`) | Measured Local `PQ4A` *(180s, `26448f160a`)* | **Attempt #1: `agy 1.6.4` (`gemini-helium-high`)** | **Attempt #2: `agy 1.6.4` (`gemini-4-neon-high`)** | **Attempt #3: `agy 1.6.4` (`gemini-4-carbon-high`)** | **Attempt #4: `claude 2.1.358` (`claude-opus-5.6` `high`)** | **Attempt #5: `claude 2.1.358` (`claude-sonnet-5.6` `high`)** |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `db-wal-recovery` | `20%` (`531s` · `$0.96`) / `80%` | **PASS** (`20.6s` · `$0` · `101K`) | **PASS `7/7`** (`33.2s` · `$0.078` · `99K`) | **PASS `7/7`** (`72.9s` · `$0.207` · `118K`) | **PASS `7/7`** (`374.6s` · `$0.609` · `342K`) | **PASS `7/7`** (`19.7s` · `$0.174` · `72K`) | **PASS `7/7`** (`32.5s` · `$0.111` · `147K`) |
| 2 | `configure-git-webserver` | `60%` (`107s` · `$0.19`) / `0%` | **PASS** (`74.2s` · `$0` · `115K`) | **FAIL `0/1`** (`123.1s` · `$0.188` · `318K`) | **FAIL `0/1`** (`245.2s` · `$0.365` · `220K`) | **FAIL `0/1`** (`415.0s` · `$0.440` · `228K`) | **PASS `1/1`** (`88.9s` · `$0.228` · `99K`) | **PASS `1/1`** (`106.6s` · `$0.135` · `181K`) |
| 3 | `git-leak-recovery` | `100%` (`48s` · `$0.10`) / `100%` | **PASS** (`15.5s` · `$0` · `27K`) | **PASS `5/5`** (`33.0s` · `$0.070` · `95K`) | **PASS `5/5`** (`65.2s` · `$0.173` · `116K`) | **PASS `5/5`** (`127.1s` · `$0.241` · `139K`) | **PASS `5/5`** (`30.8s` · `$0.199` · `97K`) | **PASS `5/5`** (`22.5s` · `$0.087` · `70K`) |
| 4 | `llm-inference-batching-scheduler` | `80%` (`546s` · `$1.53`) / `100%` | — | **PASS `6/6`** (`196.8s` · `$0.340` · `424K`) | **PASS `6/6`** (`340.1s` · `$0.707` · `464K`) | **FAIL `1/6`** (`417.7s` · `$0.675` · `196K`) | **PASS `6/6`** (`41.7s` · `$0.187` · `151K`) | **PASS `6/6`** (`84.2s` · `$0.112` · `187K`) |
| 5 | `overfull-hbox` | `80%` (`204s` · `$0.34`) / `100%` | — | **PASS `4/4`** (`59.7s` · `$0.117` · `211K`) | **PASS `4/4`** (`145.9s` · `$0.325` · `246K`) | **FAIL `3/4`** (`383.2s` · `$0.647` · `387K`) | **PASS `4/4`** (`51.3s` · `$0.150` · `108K`) | **PASS `4/4`** (`69.2s` · `$0.115` · `205K`) |
| 6 | `password-recovery` | `100%` (`234s` · `$0.55`) / `100%` | **PASS** (`89.1s` · `$0` · `299K`) | **PASS `2/2`** (`63.4s` · `$0.110` · `226K`) | **PASS `2/2`** (`136.3s` · `$0.264` · `242K`) | **PASS `2/2`** (`222.1s` · `$0.492` · `324K`) | **PASS `2/2`** (`22.0s` · `$0.101` · `104K`) | **PASS `2/2`** (`25.9s` · `$0.066` · `163K`) |
| 7 | `portfolio-optimization` | `100%` (`121s` · `$0.20`) / `100%` | — | **PASS `4/4`** (`183.1s` · `$0.222` · `237K`) | **PASS `4/4`** (`213.9s` · `$0.521` · `242K`) | **PASS `4/4`** (`417.8s` · `$0.754` · `193K`) | **PASS `4/4`** (`75.7s` · `$0.185` · `79K`) | **PASS `4/4`** (`94.9s` · `$0.126` · `147K`) |
| 8 | `merge-diff-arc-agi-task` | `100%` (`112s` · `$0.26`) / `100%` | — | **PASS `5/5`** (`96.0s` · `$0.176` · `244K`) | **PASS `5/5`** (`159.8s` · `$0.426` · `459K`) | **FAIL `3/5`** (`417.7s` · `$0.653` · `172K`) | **PASS `5/5`** (`47.0s` · `$0.115` · `101K`) | **PASS `5/5`** (`65.0s` · `$0.071` · `179K`) |
| 9 | `sqlite-with-gcov` | `100%` (`136s` · `$0.25`) / `100%` | — | **PASS `3/3`** (`142.4s` · `$0.189` · `586K`) | **PASS `3/3`** (`308.2s` · `$0.434` · `650K`) | **FAIL `0/3`** (`417.1s` · `$0.715` · `707K`) | **PASS `3/3`** (`74.5s` · `$0.099` · `120K`) | **PASS `3/3`** (`114.0s` · `$0.086` · `155K`) |
| 10 | `sqlite-db-truncate` | `100%` (`106s` · `$0.26`) / `100%` | — | **PASS `1/1`** (`31.6s` · `$0.065` · `95K`) | **PASS `1/1`** (`66.9s` · `$0.176` · `96K`) | **PASS `1/1`** (`161.8s` · `$0.312` · `107K`) | **PASS `1/1`** (`15.4s` · `$0.063` · `68K`) | **PASS `1/1`** (`21.4s` · `$0.069` · `111K`) |
| 11 | `nginx-request-logging` | `100%` (`73s` · `$0.16`) / `100%` | **PASS** (`34.2s` · `$0` · `65K`) | **PASS `8/8`** (`74.8s` · `$0.095` · `126K`) | **PASS `8/8`** (`169.8s` · `$0.394` · `191K`) | **PASS `8/8`** (`418.0s` · `$0.623` · `117K`) | **PASS `8/8`** (`37.3s` · `$0.088` · `71K`) | **PASS `8/8`** (`35.6s` · `$0.043` · `70K`) |
| 12 | `pypi-server` | `100%` (`80s` · `$0.16`) / `80%` | — | **PASS `1/1`** (`84.9s` · `$0.105` · `204K`) | **PASS `1/1`** (`106.9s` · `$0.166` · `140K`) | **PASS `1/1`** (`360.2s` · `$0.593` · `262K`) | **PASS `1/1`** (`36.1s` · `$0.078` · `91K`) | **PASS `1/1`** (`32.4s` · `$0.045` · `116K`) |
| **Σ** | **`Core-12` Aggregate** | **`86.7%` (`2,279s` · `$4.93`) / `90.0%`** | **`5/5` on tested `180s` subset** | **`91.7%` (`11/12` · `1,122s` · `$1.754` · `2.87M` tok)** | **`91.7%` (`11/12` · `2,031s` · `$4.158` · `3.19M` tok)** | **`58.3%` (`7/12` · `4,132s` · `$6.755` · `3.18M` tok)** | **`100.0%` (`12/12` · `540s` · `$1.667` · `1.16M` tok)** | **`100.0%` (`12/12` · `704s` · `$1.067` · `1.73M` tok)** |

---

## 5. How to Run & Append the Next Harness Attempt

Both Psionic Code's interactive/headless `/tbench` slash command and the programmatic batch CLI (`evals/terminal-bench/run-psionic-code-tb41.mjs`) accept `--harness <psionic|agy|claude|codex|opencode>`.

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
  --cost-mode api \
  --md-out "$HOME/.openagents/tbench/runs/core12-pareto.md" \
  --svg-out "$HOME/.openagents/tbench/runs/core12-pareto.svg"
```
