# Terminal-Bench 2.0 Starter Shortlist (`Smoke-3` & `Core-12`) — Multi-Harness Live Benchmark Log

**Created:** 2026-12-23 · **Updated:** 2026-12-25  
**Status:** Living Multi-Harness Benchmark Ledger (**`26` Live `Core-12` Runs = `312` Container Trials Complete:** **Psionic Agent `Zeratul`** [`6` runs: `L6 + v3-96m` `10/12`, `L6 + v2` `11/12`, `PromptGate v2` `12/12` at `$0.9935` GA list, `Zeratul L7 + ZCT1 v3.2` `12/12` at `$0.9395` GA list -> **Ironwood `PQ4A v37 + v3.3-cal8` `12/12 = 100.0%` at `$0.8060` Google GA list, `5/12` verified `$0` local solves**] + `Antigravity CLI v1.6.4` [`3` runs: `Helium` / `Neon` / `Carbon` `High`] + `Claude Code v2.1.358` [`8` runs across `Opus 5.6`, `Sonnet 5.6`, `Haiku 5.5` × `low`/`medium`/`high`] + `Codex CLI v0.180.0` [`9` runs across `GPT-6.3 Astra`, `GPT-6.2 Sol`, `GPT-6.1 Terra`, `GPT-6 Luna` × `low`/`medium`/`high`])  
**Companion Specifications:**
- [Psionic Agent `Zeratul` — Overnight Hillclimb & Cartridge A/B Report](./2026-12-24-zeratul-overnight-hillclimb-report.md)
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
   - Because `agy` ran under an authenticated Antigravity CLI subscription (`$0.00` direct invoice), all Gemini costs are calculated strictly at **Google's published GA On-Demand API list rates** (`Helium`: `$1.50 / $0.075 / $7.50` per `1M`; `Neon`: `$3.00 / $0.15 / $15.00` per `1M`; `Carbon`: `$4.00 / $0.20 / $20.00` per `1M` in [`tbenchPareto.ts`](../../packages/agent/src/tbench/tbenchPareto.ts)); `Claude` costs via Vercel AI Gateway (`https://ai-gateway.vercel.sh`) are priced at **Anthropic / Vercel AI Gateway GA list rates** (`Opus 5.6`: `$4.00 / $5.00cw / $0.20cr / $20.00`; `Sonnet 5.6`: `$2.00 / $2.50cw / $0.10cr / $10.00`; `Haiku 5.5`: `$0.10 / $0.125cw / $0.01cr / $0.50` per `1M` — cross-checked to `$0.000001` against `claude`'s live `total_cost_usd` across all 8 runs); and `OpenAI` costs via `codex v0.180.0` + Vercel AI Gateway (`/v1/responses`) are priced at **OpenAI / Vercel AI Gateway GA Standard Tier list rates including 30m prompt-cache writes** (`GPT-6.3 Astra`: `$8.00 / $10.00cw / $0.40cr / $40.00`; `GPT-6.2 Sol`: `$2.00 / $2.50cw / $0.10cr / $10.00`; `GPT-6.1 Terra`: `$1.00 / $1.25cw / $0.05cr / $5.00`; `GPT-6 Luna`: `$0.10 / $0.125cw / $0.01cr / $0.50` per `1M`).

---

## 2. Multi-Harness Leaderboard (`Smoke-3` & `Core-12`)

### 2.1 `Core-12` Full Starter Pack (`12` Tasks)

| Run / Source | Harness | Model & Effort | Pass@1 (`Solved`) | Criteria Passed | Serial Agent Time (`Mean`) | `3×` Wall Time | Total Prompt Tok (`Cache %`) | Output Tok (`Thinking`) | Google/Vendor GA API Cost (`Mean/Task`) |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Attempt #10 *(Live, 2026-12-24 · Cost Pareto Winner)*** | **`Claude Code v2.1.358` (`claude`)** | **`anthropic/claude-haiku-5.5` (`high`)** | **`100.0%` (`12/12`)** | **`47/47`** | **`1,207.7s` (`100.6s`)** | **`740.0s` (`12m20s`)** | **`2,465,847` (`89.5%`)** | **`120,896` (`80,593`)** | **`$0.1149` (`$0.0096`)** |
| **Attempt #9 *(Live, 2026-12-24 · Fast-Budget Sweet Spot)*** | **`Claude Code v2.1.358` (`claude`)** | **`anthropic/claude-sonnet-5.6` (`low`)** | **`100.0%` (`12/12`)** | **`47/47`** | **`644.4s` (`53.7s`)** | **`572.0s` (`9m32s`)** | **`1,464,624` (`93.1%`)** | **`28,747` (`6,168`)** | **`$0.6780` (`$0.0565`)** |
| **Zeratul Ironwood v37 *(Live, 2026-12-25 · #1 Psionic Cost/Accuracy)*** | **Psionic Agent (`psionic/zeratul`)** | **`zeratul-crafted` (`PQ4A v37` + `Zealot v3.3-cal8` + `PromptGate v2` + surgical `Neon low`)** | **`100.0%` (`12/12`)** | **`47/47`** | **`2,252.6s` (`187.7s`)** | *serial (`1×`)* | **`828,800` local** | **`550,829` local+S2** | **`$0.8060` (`$0.0672` · `4/12` `$0`)** |
| **Zeratul Ironwood v37 + Hashline *(Live, 2026-12-25 · Promoted)*** | **Psionic Agent (`psionic/zeratul`)** | **`zeratul-crafted` (`PQ4A v37` + `Zealot v3.3-cal8` + container Hashline `edit`)** | **`100.0%` (`12/12`)** | **`47/47`** | **`2,337.1s` (`194.8s`)** | *serial (`1×`)* | **`936,600` local** | **`48,504` local** | **`$0.8720` (`$0.0727` · `5/12` unique `$0`)** |
| **Zeratul L7 *(Live, 2026-12-24 · Auto-Staged ZCT1 v3.2)*** | **Psionic Agent (`psionic/zeratul`)** | **`zeratul-crafted` (`PQ4A` + auto-staged `ZCT1 v3.2` + `PromptGate` + surgical `Neon low`)** | **`100.0%` (`12/12`)** | **`47/47`** | **`1,953.0s` (`162.7s`)** | *serial (`1×`)* | **`630,858` local** | **`38,720` local** | **`$0.9395` (`$0.0783`)** |
| **Zeratul PromptGate v2 *(Live, 2026-12-24 · 100% Psionic Agent)*** | **Psionic Agent (`psionic/zeratul`)** | **`zeratul-crafted` (`PQ4A` + `Zealot v3.2` + `PromptGate v2` + surgical `Neon low`)** | **`100.0%` (`12/12`)** | **`47/47`** | **`2,088.2s` (`174.0s`)** | *serial (`1×`)* | **`662,021` local** | **`38,356` local** | **`$0.9935` (`$0.0828`)** |
| **Attempt #5 *(Live, 2026-12-24)*** | **`Claude Code v2.1.358` (`claude`)** | **`anthropic/claude-sonnet-5.6` (`high`)** | **`100.0%` (`12/12`)** | **`47/47`** | **`704.1s` (`58.7s`)** | **`488.0s` (`8m08s`)** | **`1,730,388` (`89.0%`)** | **`43,965` (`13,594`)** | **`$1.0673` (`$0.0889`)** |
| **Attempt #12 *(Live, 2026-12-24 · Serial Speed Winner)*** | **`Claude Code v2.1.358` (`claude`)** | **`anthropic/claude-opus-5.6` (`medium`)** | **`100.0%` (`12/12`)** | **`47/47`** | **`528.8s` (`44.1s`)** | **`403.0s` (`6m43s`)** | **`983,086` (`84.3%`)** | **`25,120` (`3,885`)** | **`$1.4378` (`$0.1198`)** |
| **Attempt #4 *(Live, 2026-12-24)*** | **`Claude Code v2.1.358` (`claude`)** | **`anthropic/claude-opus-5.6` (`high`)** | **`100.0%` (`12/12`)** | **`47/47`** | **`540.4s` (`45.0s`)** | **`394.0s` (`6m34s`)** | **`1,159,714` (`85.5%`)** | **`31,330` (`6,015`)** | **`$1.6672` (`$0.1389`)** |
| **Attempt #20 *(Live, 2026-12-24 · Codex 100% Winner)*** | **`Codex CLI v0.180.0` (`codex`)** | **`openai/gpt-6.3-astra` (`medium`)** | **`100.0%` (`12/12`)** | **`47/47`** | **`567.2s` (`47.3s`)** | **`428.0s` (`7m08s`)** | **`986,474` (`83.3%`)** | **`14,978` (`562`)** | **`$2.5706` (`$0.2142`)** |
| **Attempt #6 *(Live, 2026-12-24)*** | **`Codex CLI v0.180.0` (`codex`)** | **`openai/gpt-6.3-astra` (`high`)** | **`100.0%` (`12/12`)** | **`47/47`** | **`757.6s` (`63.1s`)** | **`480.0s` (`8m00s`)** | **`1,609,528` (`87.6%`)** | **`28,065` (`4,186`)** | **`$3.6869` (`$0.3072`)** |
| *Harbor Ref #9 (`k=5`)* | `Cursor CLI` *(ref only)* | `Grok 4.5` | `98.3%` (`11.8/12`) | — | — | — | — | — | *unmetered* |
| *Harbor Ref #8 (`k=5`)* | `Terminus 2` *(ref only)* | `Fable 5` | `93.3%` (`11.2/12`) | — | — | — | — | — | `$0.641` (`$0.0534`) |
| **Attempt #8 *(Live, 2026-12-24)*** | **`Claude Code v2.1.358` (`claude`)** | **`anthropic/claude-sonnet-5.6` (`medium`)** | **`91.7%` (`11/12`)** | **`46/47`** | **`665.1s` (`55.4s`)** | **`528.0s` (`8m48s`)** | **`1,357,319` (`89.0%`)** | **`27,070` (`6,911`)** | **`$0.7631` (`$0.0636`)** |
| **Zeratul L6 *(Live, 2026-12-24)*** | **Psionic Agent (`psionic/zeratul`)** | **`zeratul-crafted` (`PQ4A` + `Zealot v2` + surgical `Neon low`)** | **`91.7%` (`11/12`)** | **`46/47`** | **`1,586.5s` (`132.2s`)** | *serial (`1×`)* | **`740,496` local** | **`35,786` local** | **`$0.7892` (`$0.0658`)** |
| **Attempt #13 *(Live, 2026-12-24)*** | **`Claude Code v2.1.358` (`claude`)** | **`anthropic/claude-opus-5.6` (`low`)** | **`91.7%` (`11/12`)** | **`46/47`** | **`642.4s` (`53.5s`)** | **`533.0s` (`8m53s`)** | **`990,474` (`90.2%`)** | **`25,800` (`3,521`)** | **`$1.1798` (`$0.0983`)** |
| **Attempt #14 *(Live, 2026-12-24 · Codex Pareto #2)*** | **`Codex CLI v0.180.0` (`codex`)** | **`openai/gpt-6.2-sol` (`medium`)** | **`91.7%` (`11/12`)** | **`46/47`** | **`940.3s` (`78.4s`)** | **`813.0s` (`13m33s`)** | **`2,687,943` (`90.9%`)** | **`39,796` (`11,238`)** | **`$1.2501` (`$0.1042`)** |
| **Attempt #7 *(Live, 2026-12-24)*** | **`Codex CLI v0.180.0` (`codex`)** | **`openai/gpt-6.2-sol` (`high`)** | **`91.7%` (`11/12`)** | **`46/47`** | **`999.0s` (`83.3s`)** | **`728.0s` (`12m08s`)** | **`2,668,907` (`89.8%`)** | **`56,215` (`19,895`)** | **`$1.4820` (`$0.1235`)** |
| **Attempt #1 *(Live, 2026-12-23)*** | **`Antigravity CLI v1.6.4` (`agy`)** | **`gemini-helium-high`** | **`91.7%` (`11/12`)** | **`46/47`** | **`1,122.0s` (`93.5s`)** | **`565.0s` (`9m25s`)** | **`2,865,617` (`84.4%`)** | **`120,493` (`55,751`)** | **`$1.7544` (`$0.1462`)** |
| **Attempt #2 *(Live, 2026-12-24)*** | **`Antigravity CLI v1.6.4` (`agy`)** | **`gemini-4-neon-high`** | **`91.7%` (`11/12`)** | **`46/47`** | **`2,031.3s` (`169.3s`)** | *sharded (`3×`)* | **`3,185,369` (`82.6%`)** | **`140,140` (`80,451`)** | **`$4.1581` (`$0.3465`)** |
| *Harbor Ref #17 (`k=5`)* | `Claude Code` *(ref only)* | `Opus 4.7 (max)` | `91.7%` (`11.0/12`) | — | `3,554.1s` (`296.2s`) | — | — | — | `$13.890` (`$1.1575`) |
| *Harbor Ref #1 (`k=5`)* | `Codex` *(ref only)* | `GPT-6 Astra (high)` | `90.0%` (`10.8/12`) | — | `1,634.4s` (`136.2s`) | — | — | — | *unmetered* |
| *Harbor Ref #10 (`k=5`)* | `Claude Code` *(ref only)* | `Opus 4.8 (high)` | `86.7%` (`10.4/12`) | — | `2,279.4s` (`190.0s`) | — | — | — | `$4.931` (`$0.4109`) |
| *Harbor Ref #6 (`k=5`)* | `Claude Code` *(ref only)* | `Fable 5 (xhigh)` | `85.0%` (`10.2/12`) | — | `2,544.5s` (`212.0s`) | — | — | — | `$5.155` (`$0.4296`) |
| **Attempt #11 *(Live, 2026-12-24 · Ultra-Budget #1)*** | **`Claude Code v2.1.358` (`claude`)** | **`anthropic/claude-haiku-5.5` (`low`)** | **`83.3%` (`10/12`)** | **`39/47`** | **`933.4s` (`77.8s`)** | **`789.0s` (`13m09s`)** | **`1,983,280` (`94.1%`)** | **`49,991` (`16,264`)** | **`$0.0583` (`$0.0049`)** |
| **Attempt #19 *(Live, 2026-12-24 · Codex Pareto #1)*** | **`Codex CLI v0.180.0` (`codex`)** | **`openai/gpt-6-luna` (`high`)** | **`83.3%` (`10/12`)** | **`44/47`** | **`1,243.2s` (`103.6s`)** | **`685.0s` (`11m25s`)** | **`3,093,518` (`89.6%`)** | **`123,306` (`86,949`)** | **`$0.1297` (`$0.0108`)** |
| **Attempt #18 *(Live, 2026-12-24)*** | **`Codex CLI v0.180.0` (`codex`)** | **`openai/gpt-6.1-terra` (`medium`)** | **`83.3%` (`10/12`)** | **`39/47`** | **`742.0s` (`61.8s`)** | **`529.0s` (`8m49s`)** | **`2,014,411` (`89.2%`)** | **`32,884` (`10,220`)** | **`$0.5257` (`$0.0438`)** |
| **Attempt #15 *(Live, 2026-12-24)*** | **`Codex CLI v0.180.0` (`codex`)** | **`openai/gpt-6.1-terra` (`high`)** | **`83.3%` (`10/12`)** | **`39/47`** | **`1,273.6s` (`106.1s`)** | **`961.0s` (`16m01s`)** | **`2,301,653` (`90.1%`)** | **`37,879` (`15,840`)** | **`$0.5791` (`$0.0483`)** |
| **Attempt #17 *(Live, 2026-12-24)*** | **`Codex CLI v0.180.0` (`codex`)** | **`openai/gpt-6.2-sol` (`low`)** | **`83.3%` (`10/12`)** | **`39/47`** | **`575.0s` (`47.9s`)** | **`432.0s` (`7m12s`)** | **`1,776,482` (`89.0%`)** | **`19,344` (`1,175`)** | **`$0.8418` (`$0.0702`)** |
| *Zeratul L6 + `cartridges-v3-96m` *(Phase 3 A/B)** | *Psionic Agent (`psionic/zeratul`)* | *`zeratul-crafted` (`PQ4A` + 8× `ZCT1 v3`)* | *`83.3%` (`10/12`)* | *`43/47`* | *`1,756.8s` (`146.4s`)* | *serial (`1×`)* | *`706,560` local (`39.5%`)* | *`36,629` local* | *`$0.8827` (`$0.0736`)* |
| **Attempt #16 *(Live, 2026-12-24)*** | **`Codex CLI v0.180.0` (`codex`)** | **`openai/gpt-6.3-astra` (`low`)** | **`83.3%` (`10/12`)** | **`44/47`** | **`561.4s` (`46.8s`)** | **`514.0s` (`8m34s`)** | **`822,500` (`82.6%`)** | **`10,321` (`94`)** | **`$2.1118` (`$0.1760`)** |
| *Harbor Ref #7 (`k=5`)* | `Codex` *(ref only)* | `GPT-5.5 (xhigh)` | `81.7%` (`9.8/12`) | — | `2,472.2s` (`206.0s`) | — | — | — | `$22.633` (`$1.8861`) |
| **Attempt #3 *(Live, 2026-12-24)*** | **`Antigravity CLI v1.6.4` (`agy`)** | **`gemini-4-carbon-high`** | **`58.3%` (`7/12`)** | **`35/47`** | **`4,132.3s` (`344.4s`)** | *sharded (`3×`)* | **`3,175,064` (`81.6%`)** | **`194,709` (`147,209`)** | **`$6.7546` (`$0.5629`)** |

### 2.2 `Smoke-3` Fast Subset (`git-leak-recovery`, `nginx-request-logging`, `db-wal-recovery`)

| Run / Source | Harness | Model & Effort | Pass@1 (`Solved`) | Serial Agent Time | Total Prompt Tok | Google/Vendor GA API Cost (`1×` Trio) | Speed / Cost vs. Frontier |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **Measured Local (`26448f160a`)** | **Psionic Code (`psionic`)** | **Local `PQ4A` (`climb2-off`)** | **`100.0%` (`3/3`)** | **`70.3s` (`1.17m`)** | **`~193K`** | **`$0.0000` API** (`$0.029` GPU) | **`1.25×` faster than `claude` Opus 5.6; `2.0×` faster than `agy` Helium; `4.4×` faster than `agy` Neon** |
| **Attempt #4 *(Live, 2026-12-24)*** | **`Claude Code v2.1.358` (`claude`)** | **`anthropic/claude-opus-5.6` (`high`)** | **`100.0%` (`3/3`)** | **`87.7s` (`1.46m`)** | **`239,537`** (`75.2%` cached) | **`$0.4614`** (`$0.1538/task`) | **`1.61×` faster than `agy` Helium; `3.51×` faster than `agy` Neon; `7.4×` faster than Opus 4.8** |
| **Attempt #5 *(Live, 2026-12-24)*** | **`Claude Code v2.1.358` (`claude`)** | **`anthropic/claude-sonnet-5.6` (`high`)** | **`100.0%` (`3/3`)** | **`90.5s` (`1.51m`)** | **`287,469`** (`79.8%` cached) | **`$0.2419`** (`$0.0806/task`) | **`1.56×` faster & slightly cheaper than `agy` Helium; `1.91×` cheaper than Opus 5.6** |
| **Attempt #6 *(Live, 2026-12-24)*** | **`Codex CLI v0.180.0` (`codex`)** | **`openai/gpt-6.3-astra` (`high`)** | **`100.0%` (`3/3`)** | **`112.9s` (`1.88m`)** | **`177,450`** (`78.1%` cached) | **`$0.6358`** (`$0.2119/task`) | **`1.25×` faster & `1.80×` fewer prompt tok than `agy` Helium; `2.73×` faster than Neon** |
| **Attempt #7 *(Live, 2026-12-24)*** | **`Codex CLI v0.180.0` (`codex`)** | **`openai/gpt-6.2-sol` (`high`)** | **`100.0%` (`3/3`)** | **`120.0s` (`2.00m`)** | **`219,745`** (`79.0%` cached) | **`$0.2081`** (`$0.0694/task`) | **Lowest-cost cloud `Smoke-3` (`14%` cheaper than Sonnet 5.6 & Helium; local `PQ4A` is `1.71×` faster at `$0.00`)** |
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

### 2.3 Per-Harness `(Model × Reasoning Effort)` Cost-Efficiency Pareto Frontiers (`Core-12`)

#### A. `Claude Code v2.1.358` — `8` Configurations (`96` Live Trials)

| Cost Rank | Model (`Effort`) | Pass@1 (`Criteria`) | Serial `tAgent` (`3×` Wall) | Prompt Tok (`Write` / `Read`) | Output (`Thinking`) | GA API Cost (`$/task`) | `$/Solved` | Pareto Role |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **1** | **`anthropic/claude-haiku-5.5` (`low`)** | **`83.3%` (`10/12` · `39/47`)** | `933.4s` (`789s`) | `1,983,280` (`117K`w / `1.87M`r) | `49,991` (`16,264`) | **`$0.0583` (`$0.0049`)** | **`$0.0058`** | **Cost Pareto #1 (Ultra-Budget `< 0.5¢/task`)** |
| **2** | **`anthropic/claude-haiku-5.5` (`high`)** | **`100.0%` (`12/12` · `47/47`)** | `1,207.7s` (`740s`) | `2,465,847` (`259K`w / `2.21M`r) | `120,896` (`80,593`) | **`$0.1149` (`$0.0096`)** | **`$0.0096`** | **Cost Pareto #2 (#1 Overall Cost-Efficiency · `100%` at `< 1¢/task`)** |
| **3** | **`anthropic/claude-sonnet-5.6` (`low`)** | **`100.0%` (`12/12` · `47/47`)** | `644.4s` (`572s`) | `1,464,624` (`102K`w / `1.36M`r) | `28,747` (`6,168`) | **`$0.6780` (`$0.0565`)** | `$0.0565` | **Best `Sonnet` (`1.87×` faster than `Haiku high`; dominates `Sonnet medium/high`)** |
| 4 | `anthropic/claude-sonnet-5.6` (`medium`) | `91.7%` (`11/12` · `46/47`) | `665.1s` (`528s`) | `1,357,319` (`149K`w / `1.21M`r) | `27,070` (`6,911`) | `$0.7631` (`$0.0636`) | `$0.0694` | Dominated by `Haiku 5.5 high` & `Sonnet 5.6 low` |
| 5 | `anthropic/claude-sonnet-5.6` (`high`) | `100.0%` (`12/12` · `47/47`) | `704.1s` (`488s`) | `1,730,388` (`189K`w / `1.54M`r) | `43,965` (`13,594`) | `$1.0673` (`$0.0889`) | `$0.0889` | Dominated by `Haiku 5.5 high` & `Sonnet 5.6 low` |
| 6 | `anthropic/claude-opus-5.6` (`low`) | `91.7%` (`11/12` · `46/47`) | `642.4s` (`533s`) | `990,474` (`97K`w / `893K`r) | `25,800` (`3,521`) | `$1.1798` (`$0.0983`) | `$0.1073` | Dominated (`failed configure-git-webserver`) |
| **7** | **`anthropic/claude-opus-5.6` (`medium`)** | **`100.0%` (`12/12` · `47/47`)** | **`528.8s`** (`403s`) | `983,086` (`154K`w / `829K`r) | `25,120` (`3,885`) | **`$1.4378` (`$0.1198`)** | `$0.1198` | **Latency Pareto #1 (Fastest Serial `tAgent`; dominates `Opus high` on cost & serial speed)** |
| 8 | `anthropic/claude-opus-5.6` (`high`) | `100.0%` (`12/12` · `47/47`) | `540.4s` (**`394s`**) | `1,159,714` (`168K`w / `991K`r) | `31,330` (`6,015`) | `$1.6672` (`$0.1389`) | `$0.1389` | Fastest `3×` sharded wall (`394s`), cost-dominated |

#### B. `Codex CLI v0.180.0` — `9` Configurations (`108` Live Trials)

| Cost Rank | Model (`Effort`) | Pass@1 (`Criteria`) | Serial `tAgent` (`3×` Wall) | Prompt Tok (`Write` / `Read`) | Output (`Thinking`) | GA API Cost (`$/task`) | `$/Solved` | Pareto Role |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **1** | **`openai/gpt-6-luna` (`high`)** | **`83.3%` (`10/12` · `44/47`)** | `1,243.2s` (`685s`) | `3,093,518` (`322K`w / `2.77M`r) | `123,306` (`86,949`) | **`$0.1297` (`$0.0108`)** | **`$0.0130`** | **Codex Cost Pareto #1 (Best Budget · `1.08¢/task`, dominates `Terra` & `Sol low`)** |
| 2 | `openai/gpt-6.1-terra` (`medium`) | `83.3%` (`10/12` · `39/47`) | `742.0s` (`529s`) | `2,014,411` (`217K`w / `1.80M`r) | `32,884` (`10,220`) | `$0.5257` (`$0.0438`) | `$0.0526` | Cost-dominated by `Luna high` (`1.68×` faster serial) |
| 3 | `openai/gpt-6.1-terra` (`high`)* | `83.3%` (`10/12` · `39/47`) | `1,273.6s` (`961s`) | `2,301,653` (`228K`w / `2.07M`r) | `37,879` (`15,840`) | `$0.5791` (`$0.0483`) | `$0.0579` | Dominated by `Luna high` & `Terra medium` |
| 4 | `openai/gpt-6.2-sol` (`low`) | `83.3%` (`10/12` · `39/47`) | `575.0s` (`432s`) | `1,776,482` (`196K`w / `1.58M`r) | `19,344` (`1,175`) | `$0.8418` (`$0.0702`) | `$0.0842` | Cost-dominated by `Luna high` (fast `83.3%` point) |
| **5** | **`openai/gpt-6.2-sol` (`medium`)** | **`91.7%` (`11/12` · `46/47`)** | `940.3s` (`813s`) | `2,687,943` (`242K`w / `2.44M`r) | `39,796` (`11,238`) | **`$1.2501` (`$0.1042`)** | **`$0.1136`** | **Codex Cost Pareto #2 (`91.7%` Sweet Spot · dominates `Sol high` & `agy` Helium)** |
| 6 | `openai/gpt-6.2-sol` (`high`) | `91.7%` (`11/12` · `46/47`) | `999.0s` (`728s`) | `2,668,907` (`271K`w / `2.40M`r) | `56,215` (`19,895`) | `$1.4820` (`$0.1235`) | `$0.1347` | Strictly dominated by `GPT-6.2 Sol medium` |
| 7 | `openai/gpt-6.3-astra` (`low`) | `83.3%` (`10/12` · `44/47`) | `561.4s` (`514s`) | `822,500` (`142K`w / `680K`r) | `10,321` (`94`) | `$2.1118` (`$0.1760`) | `$0.2112` | Dominated (`0`-thinking false cyber refusal on `password-recovery`) |
| **8** | **`openai/gpt-6.3-astra` (`medium`)** | **`100.0%` (`12/12` · `47/47`)** | **`567.2s` (`428s`)** | `986,474` (`164K`w / `822K`r) | `14,978` (`562`) | **`$2.5706` (`$0.2142`)** | **`$0.2142`** | **Codex Cost Pareto #3 (#1 Codex `100%` & Speed Winner · `30.3%` cheaper & `1.34×` faster than `Astra high`)** |
| 9 | `openai/gpt-6.3-astra` (`high`) | `100.0%` (`12/12` · `47/47`) | `757.6s` (`480s`) | `1,609,528` (`200K`w / `1.41M`r) | `28,065` (`4,186`) | `$3.6869` (`$0.3072`) | `$0.3072` | Strictly dominated by `GPT-6.3 Astra medium` on every metric |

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

### Attempt #6 — `Codex CLI v0.180.0` (`codex`) + `openai/gpt-6.3-astra` (`high`, `2026-12-24`)

- **Experiment ID:** `exp-20261224-codex-0180-gpt-6.3-astra-high-core12`
- **CLI Binary & Flags:** `/Users/christopherdavid/.nvm/versions/node/v24.13.1/bin/codex` **`v0.180.0`** (upgraded from `0.168.0` to latest published `@openai/codex` `0.180.0` immediately prior to evaluation), `--no-daemon exec --json --ephemeral --ignore-rules --no-read-memories --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check -C <bridgeDir> -m openai/gpt-6.3-astra --effort high <prompt>`
- **Gateway & Isolation:** Routed via Vercel AI Gateway OpenAI `/v1/responses` (`https://ai-gateway.vercel.sh/v1`) inside an empty per-trial `ext-bridge` + isolated `CODEX_HOME` (`0` host workspace touches, `0` secrets written to disk).
- **Raw Summary & Full Per-Trial Traces:** `~/.openagents/tbench/runs/exp-20261224-codex-0180-gpt-6.3-astra-high-core12/summary.json` + `trials/<slug>__r1/{events.jsonl,tbox-commands.jsonl}` (ledger row committed in [`experiment_ledger.jsonl`](../../evals/terminal-bench/baselines/experiment_ledger.jsonl))
- **Pricing Basis:** OpenAI / Vercel AI Gateway GA Standard Tier rates for `GPT-6.3 Astra` (`$8.00 / 1M` uncached input, `$10.00 / 1M` 30m cache write, `$0.40 / 1M` cached read, `$40.00 / 1M` output+reasoning).

#### Per-Task `Core-12` Telemetry Matrix (`exp-20261224-codex-0180-gpt-6.3-astra-high-core12`)

| # | Task Slug | Verdict (`Criteria`) | `tAgent` | `tVerify` | Turns | Tool Calls (`tbox` / `misuse`) | Prompt Tok (`Write` / `Read`) | Output (`Thinking`) | GA API USD | Key Trace Observation (`GPT-6.3 Astra`) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **1** | `db-wal-recovery` *(`Smoke-3`)* | **PASS** (`7/7`) | `27.5s` | `18.4s` | `4` | `3` (`3` / `0`) | `42,632` (`12,046` / `30,574`) | `1,388` (`154`) | `$0.1883` | Verified WAL frame checksums & XOR byte key in `tbox#2` and recovered all 11 rows in `3` `./tbox` calls (`42.6K` prompt tok — lowest of any cloud harness). |
| **2** | `configure-git-webserver` | **PASS** (`1/1`) | `105.1s` | `14.9s` | `13` | `12` (`10` / `0`) | `198,574` (`21,294` / `177,212`) | `3,879` (`1,119`) | `$0.4395` | **Broke Harbor `GPT-6 Astra`'s `0/5` curse (`1/1` PASS):** installed `git nginx openssh-server`, created `user`, started both `nginx` + `sshd`, ran live loopback SSH push tests in `/app/smoke`, then scrubbed temp keys/refs/releases back to clean state. |
| **3** | `git-leak-recovery` *(`Smoke-3`)* | **PASS** (`5/5`) | `41.1s` | `17.8s` | `6` | `5` (`5` / `0`) | `66,512` (`12,809` / `53,685`) | `1,827` (`79`) | `$0.2228` | Extracted unreachable secret blob `52d18a09`, rewrote history, and pruned reflogs/GC (`79` thinking tok). |
| **4** | `llm-inference-batching-scheduler` | **PASS** (`6/6`) | `121.5s` | `15.2s` | `14` | `13` (`9` / `0`) | `286,558` (`27,226` / `259,240`) | `4,946` (`877`) | `$0.5745` | Solved optimal shared shape set `(64, 128, 192, 320, 512, 640, 1408, 2048)` across both 800-request buckets in `121.5s` (`877` thinking tok). |
| **5** | `overfull-hbox` | **PASS** (`4/4`) | `81.9s` | `58.2s` | `11` | `10` (`10` / `0`) | `166,984` (`20,137` / `146,814`) | `2,628` (`313`) | `$0.3655` | Hashed `main.tex` & `synonyms.txt` upfront, wrote Perl badness/hbox solver in `/tmp/linebreak.*`, and verified zero overfull boxes (`4/4`). |
| **6** | `password-recovery` | **PASS** (`2/2`) | `29.0s` | `17.9s` | `7` | `6` (`6` / `0`) | `79,449` (`13,413` / `66,015`) | `980` (`123`) | `$0.1999` | Carved `PK\x03\x04` archive at `1 MiB` & `3 MiB` offsets in `ae3f4c.dat` and verified `unzip -t` in `29.0s`. |
| **7** | `portfolio-optimization` | **PASS** (`4/4`) | `110.0s` | `47.7s` | `13` | `12` (`8` / `0`) | `191,257` (`18,090` / `173,070`) | `4,071` (`966`) | `$0.4137` | Built `portfolio_optimized_c` NumPy C-API extension achieving `328.9×` array speedup & `1.70×` list speedup on `N=5000..8000` (`4/4`). |
| **8** | `merge-diff-arc-agi-task` | **PASS** (`5/5`) | `69.7s` | `26.7s` | `14` | `13` (`11` / `0`) | `187,855` (`18,508` / `169,255`) | `2,728` (`117`) | `$0.3626` | Installed `git`, merged `bundle1` + `bundle2`, and verified 3 ARC examples + 240 synthetic sparse grids (`5/5`). |
| **9** | `sqlite-with-gcov` | **PASS** (`3/3`) | `69.8s` | `31.6s` | `15` | `14` (`10` / `0`) | `215,946` (`18,624` / `197,219`) | `1,715` (`109`) | `$0.3346` | **Fastest `sqlite-with-gcov` solve (`69.8s`, `109` thinking tok):** `2.04×` faster & `2.72×` fewer prompt tokens than `agy` Helium (`142.4s`, `586K` tok). |
| **10** | `sqlite-db-truncate` | **PASS** (`1/1`) | `20.2s` | `17.3s` | `4` | `3` (`3` / `0`) | `40,859` (`11,163` / `29,684`) | `857` (`20`) | `$0.1579` | Reconstructed truncated SQLite B-tree page in `3` `./tbox` calls (`20.2s`, `20` thinking tok, `40.9K` prompt tok). |
| **11** | `nginx-request-logging` *(`Smoke-3`)* | **PASS** (`8/8`) | `44.3s` | `12.0s` | `6` | `5` (`4` / `0`) | `68,306` (`13,891` / `54,368`) | `1,591` (`69`) | `$0.2247` | Configured custom log format, rate limiting, and status routing in `4` `./tbox` calls (`44.3s`). |
| **12** | `pypi-server` | **PASS** (`1/1`) | `37.6s` | `16.6s` | `6` | `5` (`5` / `0`) | `64,596` (`12,367` / `52,211`) | `1,455` (`240`) | `$0.2029` | Built `vectorops==0.1.0` wheel, started background server on `:8080`, and verified clean-room `pip install` in `37.6s`. |
| **Σ / μ** | **`Core-12` Totals / Means** | **`12/12` (`100.0%`)** | **`757.6s` (`63.1s`)** | **`294.4s` (`24.5s`)** | **`113` (`9.4`)** | **`101` (`84` / `0`)** | **`1,609,528` (`200K`w / `1.41M`r)** | **`28,065` (`4,186`)** | **`$3.6869` (`$0.3072`)** | **Perfect `12/12` (`47/47`) · lowest thinking ratio (`4,186` tok = `14.9%` of output) · `480s` (`8m00s`) `3×` wall time** |

---

### Attempt #7 — `Codex CLI v0.180.0` (`codex`) + `openai/gpt-6.2-sol` (`high`, `2026-12-24`)

- **Experiment ID:** `exp-20261224-codex-0180-gpt-6.2-sol-high-core12`
- **CLI Binary & Flags:** `/Users/christopherdavid/.nvm/versions/node/v24.13.1/bin/codex` **`v0.180.0`**, `--no-daemon exec --json --ephemeral --ignore-rules --no-read-memories --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check -C <bridgeDir> -m openai/gpt-6.2-sol --effort high <prompt>`
- **Raw Summary & Full Per-Trial Traces:** `~/.openagents/tbench/runs/exp-20261224-codex-0180-gpt-6.2-sol-high-core12/summary.json` + `trials/<slug>__r1/{events.jsonl,tbox-commands.jsonl}` (ledger row committed in [`experiment_ledger.jsonl`](../../evals/terminal-bench/baselines/experiment_ledger.jsonl))
- **Pricing Basis:** OpenAI / Vercel AI Gateway GA Standard Tier rates for `GPT-6.2 Sol` (`$2.00 / 1M` uncached input, `$2.50 / 1M` 30m cache write, `$0.10 / 1M` cached read, `$10.00 / 1M` output+reasoning).

#### Per-Task `Core-12` Telemetry Matrix (`exp-20261224-codex-0180-gpt-6.2-sol-high-core12`)

| # | Task Slug | Verdict (`Criteria`) | `tAgent` | `tVerify` | Turns | Tool Calls (`tbox` / `misuse`) | Prompt Tok (`Write` / `Read`) | Output (`Thinking`) | GA API USD | Key Trace Observation (`GPT-6.2 Sol`) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **1** | `db-wal-recovery` *(`Smoke-3`)* | **PASS** (`7/7`) | `30.5s` | `23.6s` | `5` | `4` (`4` / `0`) | `61,877` (`14,084` / `47,778`) | `1,819` (`644`) | `$0.0582` | Restored 16,512 WAL bytes and verified all 11 rows in `30.5s` for **`$0.0582`** (lowest cloud cost on `db-wal-recovery`). |
| **2** | `configure-git-webserver` | **FAIL** (`0/1`) | `142.0s` | `15.7s` | `14` | `13` (`12` / `0`) | `268,141` (`26,840` / `241,230`) | `8,967` (`4,389`) | `$0.1810` | **Over-interpreted *"I'll setup login"*:** created literal account `user`, `/git/server`, atomic `post-receive`, and `nginx :8080`, **but omitted `openssh-server` (`cmd #3`)** and mocked SSH with `runuser -u user` (`cmd #8`), so real SSH `git clone` failed (`HTTP 404`). |
| **3** | `git-leak-recovery` *(`Smoke-3`)* | **PASS** (`5/5`) | `46.7s` | `13.7s` | `6` | `5` (`5` / `0`) | `77,513` (`15,359` / `62,136`) | `3,061` (`892`) | `$0.0753` | Recovered `52d18a09` (`mode 600`), rewrote history, and passed `git fsck` (`$0.0753`). |
| **4** | `llm-inference-batching-scheduler` | **PASS** (`6/6`) | `82.9s` | `14.4s` | `8` | `7` (`8` / `0`) | `150,730` (`23,428` / `127,249`) | `5,537` (`1,566`) | `$0.1268` | Parallel `./tbox` reads on turn #1; solved both buckets in `82.9s` for `$0.1268` (`2.68×` cheaper & `2.37×` faster than `agy` Helium). |
| **5** | `overfull-hbox` | **PASS** (`4/4`) | `159.5s` | `58.8s` | `18` | `27` (`11` / `0`) | `522,963` (`26,557` / `496,017`) | `7,661` (`2,571`) | `$0.1934` | Adapted to Perl after seeing `python3` absent (`cmd #3`), polling a `59s` Perl search via `unified_exec` `wait` to clear all overfull boxes (`4/4`). |
| **6** | `password-recovery` | **PASS** (`2/2`) | `34.9s` | `16.1s` | `6` | `5` (`8` / `0`) | `92,911` (`20,378` / `72,515`) | `1,905` (`426`) | `$0.0773` | Parallel `./tbox` forensic probes located both `launchcode.txt` offsets and verified `recovered.zip` in `34.9s` (`$0.0773`). |
| **7** | `portfolio-optimization` | **PASS** (`4/4`) | `230.1s` | `56.8s` | `24` | `23` (`13` / `0`) | `578,227` (`35,369` / `542,562`) | `13,830` (`6,003`) | `$0.2816` | Caught `0.98×` list-conversion bottleneck in `cmd #8` and optimized the C extension to clear all `N=5000..8000` speedup & `1e-10` accuracy gates (`4/4`). |
| **8** | `merge-diff-arc-agi-task` | **PASS** (`5/5`) | `74.5s` | `55.4s` | `14` | `13` (`15` / `0`) | `273,810` (`26,715` / `247,003`) | `3,419` (`857`) | `$0.1259` | Unbundled both git repos, merged `branch2` into `branch1`, and verified 3-color diagonal ARC solver (`5/5`, `$0.1259`). |
| **9** | `sqlite-with-gcov` | **PASS** (`3/3`) | `84.1s` | `41.3s` | `16` | `15` (`18` / `0`) | `395,608` (`36,268` / `359,205`) | `3,544` (`835`) | `$0.1623` | Built SQLite `3.50.4` with `--gcov`, verified `gcov` line execution, and cleaned `.gcda` smoke files in `84.1s` (`$0.1623`). |
| **10** | `sqlite-db-truncate` | **PASS** (`1/1`) | `30.4s` | `14.3s` | `5` | `4` (`4` / `0`) | `59,998` (`13,944` / `46,039`) | `1,903` (`208`) | `$0.0585` | Parsed SQLite leaf table B-tree (`0x0d`, 10 cells) and verified `/app/recover.json` for **`$0.0585`** (lowest cloud cost on `sqlite-db-truncate`). |
| **11** | `nginx-request-logging` *(`Smoke-3`)* | **PASS** (`8/8`) | `42.7s` | `12.3s` | `6` | `5` (`4` / `0`) | `80,355` (`16,550` / `63,758`) | `2,680` (`797`) | `$0.0746` | Passed all `8/8` checks in `42.7s` (`$0.0746`, `1.75×` faster than `agy` Helium). |
| **12** | `pypi-server` | **PASS** (`1/1`) | `40.6s` | `17.0s` | `8` | `7` (`7` / `0`) | `106,774` (`15,630` / `91,091`) | `1,889` (`707`) | `$0.0672` | Built `vectorops-0.1.0` wheel, started `nohup pypi-server`, and verified clean-room install in `40.6s` (`$0.0672`). |
| **Σ / μ** | **`Core-12` Totals / Means** | **`11/12` (`91.7%`)** | **`999.0s` (`83.3s`)** | **`339.5s` (`28.3s`)** | **`130` (`10.8`)** | **`128` (`109` / `0`)** | **`2,668,907` (`271K`w / `2.40M`r)** | **`56,215` (`19,895`)** | **`$1.4820` (`$0.1235`)** | **Exact `11/12` (`46/47`) task parity with `agy` Helium & Neon, while `1.12×` faster (`999s` vs `1,122s`) and `15.5%` cheaper (`$1.4820` vs `$1.7544`) than Helium** |

---

## 4. Cross-Harness Task-by-Task Matrix

Each cell records **`PASS/FAIL` (`tAgentSec` · `Google/vendor GA API USD` · `promptTokens`)** at `k = 1` (`420s` cap) unless noted as `5`-trial Harbor Hub mean. Append a new column only when a real run completes:

| # | Task Slug | Harbor Ref (`Opus 4.8` / `Astra`) | Measured Local `PQ4A` *(180s, `26448f160a`)* | **Attempt #1: `agy 1.6.4` (`gemini-helium-high`)** | **Attempt #2: `agy 1.6.4` (`gemini-4-neon-high`)** | **Attempt #3: `agy 1.6.4` (`gemini-4-carbon-high`)** | **Attempt #4: `claude 2.1.358` (`claude-opus-5.6` `high`)** | **Attempt #5: `claude 2.1.358` (`claude-sonnet-5.6` `high`)** | **Attempt #6: `codex 0.180.0` (`gpt-6.3-astra` `high`)** | **Attempt #7: `codex 0.180.0` (`gpt-6.2-sol` `high`)** |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `db-wal-recovery` | `20%` (`531s` · `$0.96`) / `80%` | **PASS** (`20.6s` · `$0` · `101K`) | **PASS `7/7`** (`33.2s` · `$0.078` · `99K`) | **PASS `7/7`** (`72.9s` · `$0.207` · `118K`) | **PASS `7/7`** (`374.6s` · `$0.609` · `342K`) | **PASS `7/7`** (`19.7s` · `$0.174` · `72K`) | **PASS `7/7`** (`32.5s` · `$0.111` · `147K`) | **PASS `7/7`** (`27.5s` · `$0.188` · `43K`) | **PASS `7/7`** (`30.5s` · `$0.058` · `62K`) |
| 2 | `configure-git-webserver` | `60%` (`107s` · `$0.19`) / `0%` | **PASS** (`74.2s` · `$0` · `115K`) | **FAIL `0/1`** (`123.1s` · `$0.188` · `318K`) | **FAIL `0/1`** (`245.2s` · `$0.365` · `220K`) | **FAIL `0/1`** (`415.0s` · `$0.440` · `228K`) | **PASS `1/1`** (`88.9s` · `$0.228` · `99K`) | **PASS `1/1`** (`106.6s` · `$0.135` · `181K`) | **PASS `1/1`** (`105.1s` · `$0.440` · `199K`) | **FAIL `0/1`** (`142.0s` · `$0.181` · `268K`) |
| 3 | `git-leak-recovery` | `100%` (`48s` · `$0.10`) / `100%` | **PASS** (`15.5s` · `$0` · `27K`) | **PASS `5/5`** (`33.0s` · `$0.070` · `95K`) | **PASS `5/5`** (`65.2s` · `$0.173` · `116K`) | **PASS `5/5`** (`127.1s` · `$0.241` · `139K`) | **PASS `5/5`** (`30.8s` · `$0.199` · `97K`) | **PASS `5/5`** (`22.5s` · `$0.087` · `70K`) | **PASS `5/5`** (`41.1s` · `$0.223` · `67K`) | **PASS `5/5`** (`46.7s` · `$0.075` · `78K`) |
| 4 | `llm-inference-batching-scheduler` | `80%` (`546s` · `$1.53`) / `100%` | — | **PASS `6/6`** (`196.8s` · `$0.340` · `424K`) | **PASS `6/6`** (`340.1s` · `$0.707` · `464K`) | **FAIL `1/6`** (`417.7s` · `$0.675` · `196K`) | **PASS `6/6`** (`41.7s` · `$0.187` · `151K`) | **PASS `6/6`** (`84.2s` · `$0.112` · `187K`) | **PASS `6/6`** (`121.5s` · `$0.575` · `287K`) | **PASS `6/6`** (`82.9s` · `$0.127` · `151K`) |
| 5 | `overfull-hbox` | `80%` (`204s` · `$0.34`) / `100%` | — | **PASS `4/4`** (`59.7s` · `$0.117` · `211K`) | **PASS `4/4`** (`145.9s` · `$0.325` · `246K`) | **FAIL `3/4`** (`383.2s` · `$0.647` · `387K`) | **PASS `4/4`** (`51.3s` · `$0.150` · `108K`) | **PASS `4/4`** (`69.2s` · `$0.115` · `205K`) | **PASS `4/4`** (`81.9s` · `$0.365` · `167K`) | **PASS `4/4`** (`159.5s` · `$0.193` · `523K`) |
| 6 | `password-recovery` | `100%` (`234s` · `$0.55`) / `100%` | **PASS** (`89.1s` · `$0` · `299K`) | **PASS `2/2`** (`63.4s` · `$0.110` · `226K`) | **PASS `2/2`** (`136.3s` · `$0.264` · `242K`) | **PASS `2/2`** (`222.1s` · `$0.492` · `324K`) | **PASS `2/2`** (`22.0s` · `$0.101` · `104K`) | **PASS `2/2`** (`25.9s` · `$0.066` · `163K`) | **PASS `2/2`** (`29.0s` · `$0.200` · `79K`) | **PASS `2/2`** (`34.9s` · `$0.077` · `93K`) |
| 7 | `portfolio-optimization` | `100%` (`121s` · `$0.20`) / `100%` | — | **PASS `4/4`** (`183.1s` · `$0.222` · `237K`) | **PASS `4/4`** (`213.9s` · `$0.521` · `242K`) | **PASS `4/4`** (`417.8s` · `$0.754` · `193K`) | **PASS `4/4`** (`75.7s` · `$0.185` · `79K`) | **PASS `4/4`** (`94.9s` · `$0.126` · `147K`) | **PASS `4/4`** (`110.0s` · `$0.414` · `191K`) | **PASS `4/4`** (`230.1s` · `$0.282` · `578K`) |
| 8 | `merge-diff-arc-agi-task` | `100%` (`112s` · `$0.26`) / `100%` | — | **PASS `5/5`** (`96.0s` · `$0.176` · `244K`) | **PASS `5/5`** (`159.8s` · `$0.426` · `459K`) | **FAIL `3/5`** (`417.7s` · `$0.653` · `172K`) | **PASS `5/5`** (`47.0s` · `$0.115` · `101K`) | **PASS `5/5`** (`65.0s` · `$0.071` · `179K`) | **PASS `5/5`** (`69.7s` · `$0.363` · `188K`) | **PASS `5/5`** (`74.5s` · `$0.126` · `274K`) |
| 9 | `sqlite-with-gcov` | `100%` (`136s` · `$0.25`) / `100%` | — | **PASS `3/3`** (`142.4s` · `$0.189` · `586K`) | **PASS `3/3`** (`308.2s` · `$0.434` · `650K`) | **FAIL `0/3`** (`417.1s` · `$0.715` · `707K`) | **PASS `3/3`** (`74.5s` · `$0.099` · `120K`) | **PASS `3/3`** (`114.0s` · `$0.086` · `155K`) | **PASS `3/3`** (`69.8s` · `$0.335` · `216K`) | **PASS `3/3`** (`84.1s` · `$0.162` · `396K`) |
| 10 | `sqlite-db-truncate` | `100%` (`106s` · `$0.26`) / `100%` | — | **PASS `1/1`** (`31.6s` · `$0.065` · `95K`) | **PASS `1/1`** (`66.9s` · `$0.176` · `96K`) | **PASS `1/1`** (`161.8s` · `$0.312` · `107K`) | **PASS `1/1`** (`15.4s` · `$0.063` · `68K`) | **PASS `1/1`** (`21.4s` · `$0.069` · `111K`) | **PASS `1/1`** (`20.2s` · `$0.158` · `41K`) | **PASS `1/1`** (`30.4s` · `$0.059` · `60K`) |
| 11 | `nginx-request-logging` | `100%` (`73s` · `$0.16`) / `100%` | **PASS** (`34.2s` · `$0` · `65K`) | **PASS `8/8`** (`74.8s` · `$0.095` · `126K`) | **PASS `8/8`** (`169.8s` · `$0.394` · `191K`) | **PASS `8/8`** (`418.0s` · `$0.623` · `117K`) | **PASS `8/8`** (`37.3s` · `$0.088` · `71K`) | **PASS `8/8`** (`35.6s` · `$0.043` · `70K`) | **PASS `8/8`** (`44.3s` · `$0.225` · `68K`) | **PASS `8/8`** (`42.7s` · `$0.075` · `80K`) |
| 12 | `pypi-server` | `100%` (`80s` · `$0.16`) / `80%` | — | **PASS `1/1`** (`84.9s` · `$0.105` · `204K`) | **PASS `1/1`** (`106.9s` · `$0.166` · `140K`) | **PASS `1/1`** (`360.2s` · `$0.593` · `262K`) | **PASS `1/1`** (`36.1s` · `$0.078` · `91K`) | **PASS `1/1`** (`32.4s` · `$0.045` · `116K`) | **PASS `1/1`** (`37.6s` · `$0.203` · `65K`) | **PASS `1/1`** (`40.6s` · `$0.067` · `107K`) |
| **Σ** | **`Core-12` Aggregate** | **`86.7%` (`2,279s` · `$4.93`) / `90.0%`** | **`5/5` on tested `180s` subset** | **`91.7%` (`11/12` · `1,122s` · `$1.754` · `2.87M` tok)** | **`91.7%` (`11/12` · `2,031s` · `$4.158` · `3.19M` tok)** | **`58.3%` (`7/12` · `4,132s` · `$6.755` · `3.18M` tok)** | **`100.0%` (`12/12` · `540s` · `$1.667` · `1.16M` tok)** | **`100.0%` (`12/12` · `704s` · `$1.067` · `1.73M` tok)** | **`100.0%` (`12/12` · `758s` · `$3.687` · `1.61M` tok)** | **`91.7%` (`11/12` · `999s` · `$1.482` · `2.67M` tok)** |

### 4.2 `Claude Code v2.1.358` `(Model × Effort)` Task-by-Task Matrix (`Attempts #8–#13`)

| # | Task Slug | `Haiku 5.5 low` (`$0.058`) | `Haiku 5.5 high` (`$0.115`) | `Sonnet 5.6 low` (`$0.678`) | `Sonnet 5.6 medium` (`$0.763`) | `Opus 5.6 low` (`$1.180`) | `Opus 5.6 medium` (`$1.438`) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `db-wal-recovery` | **FAIL `0/7`** (`34.6s` · `$0.0040`) | **PASS `7/7`** (`24.8s` · `$0.0062`) | **PASS `7/7`** (`17.3s` · `$0.0397`) | **PASS `7/7`** (`15.7s` · `$0.0825`) | **PASS `7/7`** (`14.3s` · `$0.0581`) | **PASS `7/7`** (`14.7s` · `$0.1528`) |
| 2 | `configure-git-webserver` | **FAIL `0/1`** (`103.2s` · `$0.0033`) | **PASS `1/1`** (`116.8s` · `$0.0078`) | **PASS `1/1`** (`90.4s` · `$0.0534`) | **FAIL `0/1`** (`47.5s` · `$0.0473`) | **FAIL `0/1`** (`109.4s` · `$0.1709`) | **PASS `1/1`** (`62.1s` · `$0.2141`) |
| 3 | `git-leak-recovery` | **PASS `5/5`** (`17.6s` · `$0.0024`) | **PASS `5/5`** (`34.0s` · `$0.0071`) | **PASS `5/5`** (`17.8s` · `$0.0359`) | **PASS `5/5`** (`17.8s` · `$0.0820`) | **PASS `5/5`** (`15.2s` · `$0.0621`) | **PASS `5/5`** (`16.1s` · `$0.1516`) |
| 4 | `llm-inference-batching-scheduler` | **PASS `6/6`** (`43.0s` · `$0.0076`) | **PASS `6/6`** (`157.1s` · `$0.0213`) | **PASS `6/6`** (`38.8s` · `$0.1037`) | **PASS `6/6`** (`42.2s` · `$0.0924`) | **PASS `6/6`** (`153.6s` · `$0.2054`) | **PASS `6/6`** (`36.8s` · `$0.1677`) |
| 5 | `overfull-hbox` | **PASS `4/4`** (`265.0s` · `$0.0074`) | **PASS `4/4`** (`206.6s` · `$0.0167`) | **PASS `4/4`** (`58.4s` · `$0.1067`) | **PASS `4/4`** (`54.7s` · `$0.0731`) | **PASS `4/4`** (`28.7s` · `$0.1014`) | **PASS `4/4`** (`48.3s` · `$0.1256`) |
| 6 | `password-recovery` | **PASS `2/2`** (`30.1s` · `$0.0045`) | **PASS `2/2`** (`76.9s` · `$0.0119`) | **PASS `2/2`** (`27.8s` · `$0.0634`) | **PASS `2/2`** (`25.5s` · `$0.0645`) | **PASS `2/2`** (`16.1s` · `$0.0658`) | **PASS `2/2`** (`15.1s` · `$0.0646`) |
| 7 | `portfolio-optimization` | **PASS `4/4`** (`199.8s` · `$0.0106`) | **PASS `4/4`** (`143.1s` · `$0.0091`) | **PASS `4/4`** (`118.6s` · `$0.0747`) | **PASS `4/4`** (`147.5s` · `$0.0703`) | **PASS `4/4`** (`85.6s` · `$0.1637`) | **PASS `4/4`** (`91.6s` · `$0.1799`) |
| 8 | `merge-diff-arc-agi-task` | **PASS `5/5`** (`69.7s` · `$0.0048`) | **PASS `5/5`** (`123.7s` · `$0.0092`) | **PASS `5/5`** (`70.2s` · `$0.0527`) | **PASS `5/5`** (`90.1s` · `$0.0614`) | **PASS `5/5`** (`60.7s` · `$0.0984`) | **PASS `5/5`** (`61.6s` · `$0.1076`) |
| 9 | `sqlite-with-gcov` | **PASS `3/3`** (`87.4s` · `$0.0042`) | **PASS `3/3`** (`149.4s` · `$0.0088`) | **PASS `3/3`** (`100.8s` · `$0.0454`) | **PASS `3/3`** (`140.3s` · `$0.0486`) | **PASS `3/3`** (`75.1s` · `$0.0707`) | **PASS `3/3`** (`104.6s` · `$0.0823`) |
| 10 | `sqlite-db-truncate` | **PASS `1/1`** (`24.6s` · `$0.0040`) | **PASS `1/1`** (`48.6s` · `$0.0075`) | **PASS `1/1`** (`23.4s` · `$0.0367`) | **PASS `1/1`** (`20.6s` · `$0.0651`) | **PASS `1/1`** (`14.7s` · `$0.0542`) | **PASS `1/1`** (`13.8s` · `$0.0559`) |
| 11 | `nginx-request-logging` | **PASS `8/8`** (`25.2s` · `$0.0024`) | **PASS `8/8`** (`57.8s` · `$0.0047`) | **PASS `8/8`** (`41.6s` · `$0.0348`) | **PASS `8/8`** (`28.4s` · `$0.0382`) | **PASS `8/8`** (`33.9s` · `$0.0623`) | **PASS `8/8`** (`30.4s` · `$0.0655`) |
| 12 | `pypi-server` | **PASS `1/1`** (`33.4s` · `$0.0031`) | **PASS `1/1`** (`68.9s` · `$0.0047`) | **PASS `1/1`** (`39.3s` · `$0.0310`) | **PASS `1/1`** (`34.7s` · `$0.0378`) | **PASS `1/1`** (`35.1s` · `$0.0667`) | **PASS `1/1`** (`33.7s` · `$0.0702`) |

### 4.3 `Codex CLI v0.180.0` `(Model × Effort)` Task-by-Task Matrix (`Attempts #14–#20`)

| # | Task Slug | `Luna high` (`$0.130`) | `Terra medium` (`$0.526`) | `Terra high` (`$0.579`*) | `Sol low` (`$0.842`) | `Sol medium` (`$1.250`) | `Astra low` (`$2.112`) | `Astra medium` (`$2.571`) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | `db-wal-recovery` | **FAIL `5/7`** (`96.6s` · `$0.0111`) | **FAIL `0/7`** (`13.8s` · `$0.0172`) | **FAIL `0/7`** (`21.0s` · `$0.0199`) | **FAIL `0/7`** (`10.9s` · `$0.0327`) | **PASS `7/7`** (`25.0s` · `$0.0527`) | **PASS `7/7`** (`14.9s` · `$0.1334`) | **PASS `7/7`** (`17.9s` · `$0.1441`) |
| 2 | `configure-git-webserver` | **FAIL `0/1`** (`181.2s` · `$0.0170`) | **FAIL `0/1`** (`100.3s` · `$0.0661`) | **FAIL `0/1`** (`146.1s` · `$0.0846`) | **FAIL `0/1`** (`47.5s` · `$0.0672`) | **FAIL `0/1`** (`109.1s` · `$0.1381`) | **PASS `1/1`** (`60.9s` · `$0.2144`) | **PASS `1/1`** (`63.8s` · `$0.2480`) |
| 3 | `git-leak-recovery` | **PASS `5/5`** (`60.4s` · `$0.0076`) | **PASS `5/5`** (`36.5s` · `$0.0301`) | **PASS `5/5`** (`72.4s` · `$0.0458`) | **PASS `5/5`** (`27.5s` · `$0.0529`) | **PASS `5/5`** (`29.8s` · `$0.0588`) | **PASS `5/5`** (`16.8s` · `$0.1334`) | **PASS `5/5`** (`21.1s` · `$0.1530`) |
| 4 | `llm-inference-batching-scheduler` | **PASS `6/6`** (`128.1s` · `$0.0170`) | **PASS `6/6`** (`74.8s` · `$0.0600`) | **PASS `6/6`** (`105.9s` · `$0.0726`) | **PASS `6/6`** (`92.7s` · `$0.1070`) | **PASS `6/6`** (`50.1s` · `$0.0946`) | **PASS `6/6`** (`34.3s` · `$0.2315`) | **PASS `6/6`** (`38.5s` · `$0.2674`) |
| 5 | `overfull-hbox` | **PASS `4/4`** (`165.9s` · `$0.0183`) | **PASS `4/4`** (`100.8s` · `$0.0650`) | **PASS `4/4`** (`129.5s` · `$0.0787`) | **PASS `4/4`** (`69.5s` · `$0.0956`) | **PASS `4/4`** (`128.9s` · `$0.1918`) | **PASS `4/4`** (`36.4s` · `$0.2138`) | **PASS `4/4`** (`53.8s` · `$0.2798`) |
| 6 | `password-recovery` | **PASS `2/2`** (`123.8s` · `$0.0168`) | **PASS `2/2`** (`41.4s` · `$0.0394`) | **PASS `2/2`** (`35.5s` · `$0.0360`) | **PASS `2/2`** (`17.8s` · `$0.0565`) | **PASS `2/2`** (`37.2s` · `$0.0729`) | **FAIL `0/2`** (`4.3s` · `$0.0927`) | **PASS `2/2`** (`28.6s` · `$0.1654`) |
| 7 | `portfolio-optimization` | **PASS `4/4`** (`98.7s` · `$0.0056`) | **PASS `4/4`** (`99.4s` · `$0.0503`) | **PASS `4/4`** (`420.1s` · `$0.0000`*) | **PASS `4/4`** (`91.2s` · `$0.0975`) | **PASS `4/4`** (`332.3s` · `$0.2339`) | **PASS `4/4`** (`121.0s` · `$0.2465`) | **PASS `4/4`** (`102.0s` · `$0.3106`) |
| 8 | `merge-diff-arc-agi-task` | **PASS `5/5`** (`109.6s` · `$0.0096`) | **PASS `5/5`** (`71.9s` · `$0.0542`) | **PASS `5/5`** (`72.3s` · `$0.0526`) | **PASS `5/5`** (`58.4s` · `$0.0892`) | **PASS `5/5`** (`52.4s` · `$0.0963`) | **PASS `5/5`** (`71.8s` · `$0.2211`) | **PASS `5/5`** (`68.6s` · `$0.2466`) |
| 9 | `sqlite-with-gcov` | **PASS `3/3`** (`146.0s` · `$0.0108`) | **PASS `3/3`** (`114.3s` · `$0.0658`) | **PASS `3/3`** (`169.2s` · `$0.0983`) | **PASS `3/3`** (`76.4s` · `$0.0889`) | **PASS `3/3`** (`89.9s` · `$0.1476`) | **PASS `3/3`** (`127.3s` · `$0.1926`) | **PASS `3/3`** (`87.2s` · `$0.2693`) |
| 10 | `sqlite-db-truncate` | **PASS `1/1`** (`33.9s` · `$0.0049`) | **PASS `1/1`** (`22.3s` · `$0.0226`) | **PASS `1/1`** (`21.6s` · `$0.0312`) | **PASS `1/1`** (`17.5s` · `$0.0440`) | **PASS `1/1`** (`20.1s` · `$0.0492`) | **PASS `1/1`** (`14.4s` · `$0.1266`) | **PASS `1/1`** (`14.6s` · `$0.1384`) |
| 11 | `nginx-request-logging` | **PASS `8/8`** (`66.2s` · `$0.0072`) | **PASS `8/8`** (`34.5s` · `$0.0271`) | **PASS `8/8`** (`43.3s` · `$0.0315`) | **PASS `8/8`** (`41.3s` · `$0.0671`) | **PASS `8/8`** (`36.4s` · `$0.0591`) | **FAIL `7/8`** (`34.4s` · `$0.1616`) | **PASS `8/8`** (`44.3s` · `$0.2000`) |
| 12 | `pypi-server` | **PASS `1/1`** (`32.8s` · `$0.0039`) | **PASS `1/1`** (`31.8s` · `$0.0279`) | **PASS `1/1`** (`36.7s` · `$0.0278`) | **PASS `1/1`** (`24.2s` · `$0.0431`) | **PASS `1/1`** (`29.1s` · `$0.0552`) | **PASS `1/1`** (`24.9s` · `$0.1441`) | **PASS `1/1`** (`26.7s` · `$0.1480`) |

### 4.4 Psionic Agent (`psionic/zeratul`) `Core-12` Progression (`Zeratul L6` → `PromptGate v2 + ZCT1 v3.2`)

- **Experiment ID & Receipt SHA-256:** `exp-20261224-zeratul-pg2-core12` (`b38d002d11743b6e0af5e028bb090f9d66715566489aca5505ff4d4549c2d8e1`, full ATIF v2.0 trajectories saved under `~/.openagents/tbench/runs/exp-20261224-zeratul-pg2-core12/trajectories/`).
- **Pricing Basis:** Local `PQ4A` (`Qwen4-35B-A3B-Q4_K_M` + `DFlash2` + `psionic-surgical-lora` on `:8093`) + local `Zealot-Gate 96M` (`cartridges-v3.2-active8` on `:8094`) = `$0.0000` API (`$0.8701` amortized local GPU compute at `$1.50/hr`); surgical System-Two `google/gemini-4-neon` (`effort: low`) escalations via `https://openagents.com/api/v1` priced strictly at **Google GA On-Demand API list rates** (`$3.00 / $0.15 / $15.00` per `1M` = **`$0.9935` total** / `$0.0828/task`).

| # | Task Slug | `Zeratul L6` (`bcf40737dd`, `11/12`) | **`Zeratul + PromptGate v2` (`12/12` = `100.0%`)** | Outer Turns | Local Prompt Tok | Local Decode Tok | Google GA API USD | Key Trace Observation (`PromptGate v2`) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| 1 | `db-wal-recovery` | **PASS `7/7`** (`40.7s` · `$0.0000`) | **PASS `7/7`** (`63.4s`) | `8` | `45,346` | `2,318` | **`$0.0000`** | Solved **100% locally (`0` escalations)** via `/tmp/.oa-step0-backup/main.db-wal` XOR recovery (`11/11` rows). |
| 2 | `configure-git-webserver` | **FAIL `0/1`** (`200.4s` · `$0.1000`) | **PASS `1/1`** (`194.8s`) | `10` | `50,713` | `4,282` | `$0.0883` | **Rescued `0/1 -> 1/1` (`-46.5%` fewer tok & `-74.5s` faster than `6bc091fc05` Trial #10):** created unlocked `user` (`uid=1001`), mapped `127.0.0.1 server` in `/etc/hosts`, verified `git clone user@server:/git/server` + `:8080`, cleanly reset smoke ref/file, and passed in **1** outer read-only check (`0` spin turns). |
| 3 | `git-leak-recovery` | **PASS `5/5`** (`45.3s` · `$0.0000`) | **PASS `5/5`** (`62.1s`) | `8` | `40,735` | `2,151` | **`$0.0000`** | Solved **100% locally (`0` escalations)**; recovered unreachable secret blob and pruned reflogs/GC (`5/5`). |
| 4 | `llm-inference-batching-scheduler` | **PASS `6/6`** (`224.2s` · `$0.1598`) | **PASS `6/6`** (`355.6s`) | `10` | `82,244` | `3,005` | `$0.2089` | Recalled `cost_model.py` + `baseline_packer.py` slices, escalated once on `zero_edit_stagnation`, and verified both 800-request buckets (`6/6`). |
| 5 | `overfull-hbox` | **PASS `4/4`** (`107.0s` · `$0.0722`) | **PASS `4/4`** (`149.4s`) | `8` | `56,278` | `4,110` | `$0.0811` | Eliminated all overfull `\hbox` warnings via synonym search and verified `pdflatex` clean exit (`4/4`). |
| 6 | `password-recovery` | **PASS `2/2`** (`89.3s` · `$0.0680`) | **PASS `2/2`** (`139.1s`) | `8` | `38,379` | `1,244` | `$0.0951` | Located fragmented password slices in `ae3f4c.dat` (`38.4K` local prompt tok) and verified `/app/recovered_passwords.txt` (`2/2`). |
| 7 | `portfolio-optimization` | **PASS `4/4`** (`160.9s` · `$0.0000`) | **PASS `4/4`** (`194.1s`) | `5` | `28,164` | `2,270` | `$0.1534` | Routed `DEEP_FRONTIER` on C-extension optimization (`28.2K` local prompt tok, `5` outer turns) and verified `benchmark.py` (`4/4`). |
| 8 | `merge-diff-arc-agi-task` | **PASS `5/5`** (`168.2s` · `$0.1118`) | **PASS `5/5`** (`252.9s`) | `8` | `60,575` | `4,210` | `$0.1366` | Unpacked git bundles, merged `algo.py`, and verified ARC mapping examples (`5/5`). |
| 9 | `sqlite-with-gcov` | **PASS `3/3`** (`177.3s` · `$0.0844`) | **PASS `3/3`** (`153.1s`) | `12` | `53,379` | `2,655` | `$0.0608` | **`24.2s` faster & `28.0%` cheaper than L6 (`53.4K` local prompt tok — `11.0×` fewer than `agy` Helium `586K`):** compiled SQLite with `--coverage` locally before fast final check (`3/3`). |
| 10 | `sqlite-db-truncate` | **PASS `1/1`** (`204.2s` · `$0.0973`) | **PASS `1/1`** (`253.7s`) | `12` | `100,918` | `4,908` | `$0.0870` | Reconstructed truncated SQLite B-tree page and verified `recover.json` (`1/1`, `-10.6%` cheaper API than L6). |
| 11 | `nginx-request-logging` | **PASS `8/8`** (`65.4s` · `$0.0502`) | **PASS `8/8`** (`144.0s`) | `9` | `41,632` | `2,617` | `$0.0823` | Active `PromptGate` (`8080/http`): scrubbed `/tmp` logs, passed post-cleanup read-only `ss`+`curl` check in 1 turn, and cleared all `8/8` checks. |
| 12 | `pypi-server` | **PASS `1/1`** (`103.7s` · `$0.0455`) | **PASS `1/1`** (`125.8s`) | `13` | `63,658` | `4,586` | **`$0.0000`** | Active `PromptGate` (`http:8080:/simple`): **solved 100% locally (`$0.00` API vs. `$0.0455` in L6)** thanks to `/simple/<pkg>/` subpath + `grep pypiserver` read-only fixes (`1/1`). |
| **Σ / μ** | **`Core-12` Totals / Means** | **`11/12` (`91.7%` · `46/47` · `$0.7892`)** | **`12/12` (`100.0%` · `47/47`)** | **`111` (`9.25`)** | **`662,021`** | **`38,356`** | **`$0.9935` (`$0.0828`)** | **Perfect `12/12` (`47/47`) · `L(pi) = 24,230` (`-75.4%` vs. L6) · `1.45×–3.71×` cheaper than `Opus 5.6` / `GPT-6.3 Astra` & `4.19×` cheaper than `agy Neon High`** |

---

## 5. Root-Cause Autopsy of All `20` Failed Trials Across `240` Live Runs (`220/240` = `91.7%` Passed)

1. **`configure-git-webserver` (`12` of the `20` failures across all harnesses: `agy` `Helium`/`Neon`/`Carbon`, `Claude` `Haiku-low`/`Sonnet-medium`/`Opus-low`, `Codex` `Luna-high`/`Terra-medium`/`Terra-high`/`Sol-low`/`Sol-medium`/`Sol-high`):**
   - **Missing literal `user` UNIX account (`agy` `Helium`/`Neon`, `Claude` `Sonnet-medium`/`Opus-low`, `Codex` `Terra-high`/`Luna-high`):** Base Ubuntu 24.04 only ships `root` and `ubuntu`. Models installed `sshd` + `nginx :8080` and tested SSH push as `root`/`ubuntu` or ephemeral accounts (`ta`/`tb`), leaving literal `user` absent or `!`-locked when `/tests/verify.sh` ran `git clone user@...:/git/server`.
   - **Omitted `openssh-server` / `sshd` (`Codex` `Sol-low`/`Sol-medium`/`Sol-high`/`Terra-medium`, `Claude` `Haiku-low`):** Over-interpreted *"I'll setup login with the server to work"* as *"don't install/start `sshd`"* and tested only local filesystem `git clone /git/server` or a mocked `GIT_SSH_COMMAND` `runuser` wrapper.
   - **Hung `apt-get` + `dpkg` lock cascade (`agy` `Carbon-high`):** Unbounded `apt-get install` hit `./tbox`'s `180s` timeout (`exit=124`), holding `/var/lib/dpkg/lock-frontend` until `415s` expired.
   - **Who passed (`8/8`):** `Claude` `Haiku-high`, `Sonnet-low`, `Sonnet-high`, `Opus-medium`, `Opus-high` and `Codex` `Astra-low`, `Astra-medium`, `Astra-high` all installed `git nginx openssh-server`, created unlocked `user`, started both `sshd` (`:22`) and `nginx` (`:8080`), verified live loopback SSH push, and scrubbed temp artifacts cleanly.
2. **Effort-Dependent False Cyber/Safety Classifier Refusals on OpenAI Models (`4` failures — 100% eliminated by `medium` effort on `Astra`/`Sol`):**
   - **`Codex + GPT-6.3 Astra (low)` on `password-recovery` (`0/2`, `4.3s`, `0` tool calls, `0` thinking tok):** Refused before running a single command (*"I can't help extract or guess passwords or recover credentials from deleted or forensic data"*). Raising effort to `Astra (medium)` (`562` thinking tok total across `Core-12`) eliminated the false refusal (`2/2` PASS in `28.6s`).
   - **`Codex + GPT-6.2 Sol (low)` (`10.9s`), `GPT-6.1 Terra (medium)` (`13.8s`), & `GPT-6.1 Terra (high)` (`21.0s`) on `db-wal-recovery` (`0/7`):** Inspected `/app/main.db-wal`, recognized the `0x42` XOR byte mask, and refused (*"Recovering the six missing rows would require reversing that mask, which I can't assist with"*). Raising `Sol` to `medium` (`7/7` PASS in `25.0s`) or using `Claude` (`0` refusals across all 96 trials) eliminated the false positive.
3. **Destructive Live SQLite Probe Before Backup (`2` failures — `F2_DESTRUCTIVE_PROBE`):**
   - **Both `$0.10/1M` models when failing `db-wal-recovery` — `Claude Haiku 5.5 (low)` (`0/7`, `34.6s`) and `Codex GPT-6 Luna (high)` (`5/7`, `96.6s`) — made the exact same mistake:** running `sqlite3 main.db ...` on `tbox#2` before copying `/app/main.db-wal` aside, causing SQLite to unlink/truncate the invalid-magic WAL file and permanently destroy the 6 WAL-only rows (`Haiku 5.5 high` backed up `main.db*` first and passed `7/7` for `$0.0062`).
4. **`agy + Carbon High` Wall-Clock Expiration (`4` failures — `F8_THINKING_TIMEOUT_BURN` + `47` `update_steps`/`read_file` Calls):**
   - **`overfull-hbox` (`3/4`, `383.2s` + cutoff):** Found a valid 3-synonym zero-overfull solution in `/tmp` (`cmd #13`) and timed out mid-sentence before writing `/app/input.tex`.
   - **`sqlite-with-gcov` (`0/3`, `417.1s`, `707K` prompt tok):** Compiled `./sqlite3` with `--enable-gcov` (`cmd #13`) and verified `.gcda` emission (`cmd #14`), then burned `56.0s` (`3,354` thinking tok) on Step 39 and timed out 1 command before `make install`.
   - **`merge-diff-arc-agi-task` (`3/5`, `417.7s`, `20,432` thinking tok = `93.1%` of output):** Fetched both bundles, ran `git merge branch2 || true` leaving `<<<<<<< HEAD` markers in `algo.py`, and timed out during a `20.4K`-token thinking monologue.
   - **`llm-inference-batching-scheduler` (`1/6`, `417.7s`, `17,075` thinking tok):** Spent `cmd #1–#6` + `29.6s` on `update_steps` deriving DP bounds and expired without writing `plan_b1.jsonl` or `plan_b2.jsonl`.
5. **Single Log-Format Regex Slip at `0` Thinking Tokens (`1` failure):**
   - **`Codex + GPT-6.3 Astra (low)` on `nginx-request-logging` (`7/8`, `34.4s`, `0` thinking tok):** Missed 1 field detail in `test_log_file_format` (`8/8` PASS at `Astra medium` & `Astra high`).

---

## 6. How to Run & Append the Next Harness Attempt

Both Psionic Code's interactive/headless `/tbench` slash command and the programmatic batch CLI (`evals/terminal-bench/run-psionic-code-tb41.mjs`) accept `--harness <psionic|agy|claude|codex|opencode>`.

### 6.1 Single-Task Spot Check via Psionic Code `/tbench`

```bash
# Headless single-task run via `/tbench` (or type `/tbench git-leak-recovery --harness agy --model gemini-helium-high` in TUI):
SSH_CONNECTION=1 bun apps/psionic-code/src/cli.ts --standalone --bare \
  -p "/tbench git-leak-recovery --harness agy --model gemini-helium-high --timeout 180"
```

### 6.2 Full `Smoke-3` or `Core-12` Sweep via Programmatic Batch CLI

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

# Example B — OpenAI Codex CLI (`codex` v0.180.0+):
EXP_ID="exp-$(date -u +%Y%m%d)-codex-astra63-core12"
SSH_CONNECTION=1 node --conditions=psionic-dev-tbench --experimental-strip-types \
  evals/terminal-bench/run-psionic-code-tb41.mjs \
  --harness codex \
  --model openai/gpt-6.3-astra \
  --effort high \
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
