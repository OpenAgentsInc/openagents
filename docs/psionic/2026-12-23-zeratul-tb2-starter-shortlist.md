# Psionic Agent `Zeratul` — Terminal-Bench 2.0 (`TB 2.0`) Fast-Iteration Starter Shortlist

**Date:** 2026-12-23  
**Status:** Canonical Starter Benchmark Specification (`Smoke-3` → `Core-12` → `TB 4.1 Canary-8` Bridge)  
**Target Agent:** **Psionic Agent `Zeratul`** (`psionic/zeratul`: `PQ4A` `Qwen4-35B-A3B` + `DFlash2` + `Zealot-96M`/`350M` + 10× stackable `ZCT1` cartridges + `Tassadar` `exec-vm-v1` + `Dragoons` + selective System-Two escalation)  
**Parent Specifications:**
- [Psionic Agent `Zeratul`: System-One-First Co-Designed Coding Agent Specification](./2026-12-23-zeratul-system-one-agent-spec.md)
- [Wire `Zeratul` v0 into `PsionicEngine` & Psionic Code (`Shift+Tab`, `PQ4A` Default)](./delegation/zeratul-v0-psionic-code-brief.md)
- [Terminal-Bench 4.1 Scientific Hillclimbing Specification](../../evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md) · [Sealed Ch. 247 Splits](../../evals/terminal-bench/splits/tb41-splits.json)
- [Wave 1 `ZCT1` Cartridges Live Multi-Model Experiments](./2026-12-23-wave1-zealot-cartridges-live-experiments.md) · [Neon/Carbon Delegation Receipts (`8e0241e396`)](../../apps/psionic-code/docs/14-tbench-neon-carbon-delegation-report.md)
- [**Live Multi-Harness Benchmark Log (`Antigravity CLI v1.6.4`, `Claude Code v2.1.358`, & `Codex CLI v0.180.0`)**](./2026-12-23-tb2-starter-multi-harness-results.md)

> [!IMPORTANT]
> **Ch. 247 Blind Firewall Certification:** Zero `instruction.md`, container files, verifier scripts, solutions (`solution/solve.sh`), or reasoning traces from **`tb2_vault10_holdout`** (`10` tasks), **`tb41_confirm`** (`15` tasks), or **`tb41_vault`** (`12` tasks) were read in producing this shortlist. All 12 selected starter tasks are verified non-vault Terminal-Bench 2.0 tasks (`9` from `tb2_anchor12_dev` + `3` offline-clean non-vault `legacy/` tasks) pinned to `harbor-framework/terminal-bench@4070d6cef56a7d20cb5dc98d5e10ada88a6b9440`.

---

## 1. Executive Summary & Aggregate Baseline Comparison

Before spending multi-hour sweeps on full Terminal-Bench 2.0 (`90` legacy Harbor tasks) or 8-hour-horizon Terminal-Bench 4.1 (`51` tasks), we need a **tight, deterministic, zero-network-jitter starter suite** where:
1. Every task container spawns in **`< 0.2–2.0 s` warm** (`<= 21`-line `Dockerfile`s with prebuilt `alexgshaw/*:20251031` images and zero runtime HuggingFace/CRAN downloads) and verifies deterministically in **`< 5–15 s`**.
2. Frontier monolithic agents (`Claude Code` + `Opus 4.7`/`4.8`/`Fable 5`, `Codex` + `GPT-5.5`/`GPT-6 Astra`, `Terminus 2` + `Gemini 3 Pro`) burn **minutes of KV-cache bloat and `$0.34–$5.59` per trial** — or fail outright (`0%` on `configure-git-webserver`, `20%–40%` on `db-wal-recovery`) — while local `PQ4A` already solves the `Smoke-3` subset in **`70.3s` total (`6×–12×` faster) at `$0.00` API cost**.
3. Every single task isolates a specific **System-One failure mode** in `zeratul.trace.v1` so daily regressions map 1-to-1 onto Ironwood TPU7x (`oa-rsi-tpu7x-1t-s-168h-my0wv0ak`) cartridge/LoRA training targets.

### Measured Aggregate Baseline Across `Smoke-3` and `Core-12`

Historical frontier baselines are computed directly from the archived Harbor Hub Terminal-Bench 2.x leaderboard snapshot (`0b401561a0^:bench/terminal-bench/reference/tb21-leaderboard.json`, `k = 5` trials/task; per-trial USD = `cost_usd / 5`). OpenAgents internal baselines come from committed receipts in [`experiment_ledger.jsonl`](../../evals/terminal-bench/baselines/experiment_ledger.jsonl), [`pareto-frontier.md`](../../evals/terminal-bench/baselines/pareto-frontier.md) (`26448f160a`), [`14-tbench-neon-carbon-delegation-report.md`](../../apps/psionic-code/docs/14-tbench-neon-carbon-delegation-report.md) (`8e0241e396`), and [`zl04-zl05-zealot-gate-96m-q8-v1-receipt.json`](./delegation/zealot-v1-6lanes/receipts/zl04-zl05-zealot-gate-96m-q8-v1-receipt.json) (`7ea9f31280`).

| Suite Slice | Harness & Model | Pass Rate | Total Agent Wall Time (`1×` Serial) | API Cost (`1×` Sweep) | Provenance |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **`Smoke-3`** *(3 tasks)* | `Codex` · `GPT-5.5 (xhigh)` | `80.0%` (`2.4/3`) | `419.6s` (`7.0 min`) | `$4.167` (`$1.389/task`) | Harbor Hub (`0b401561a0^`, rank #7) |
| **`Smoke-3`** *(3 tasks)* | `Claude Code` · `Opus 4.8 (high)` | `73.3%` (`2.2/3`) | `651.3s` (`10.9 min`) | `$1.228` (`$0.409/task`) | Harbor Hub (`0b401561a0^`, rank #10) |
| **`Smoke-3`** *(3 tasks)* | `Claude Code` · `Fable 5 (xhigh)` | `80.0%` (`2.4/3`) | `717.7s` (`12.0 min`) | `$1.035` (`$0.345/task`) | Harbor Hub (`0b401561a0^`, rank #6) |
| **`Smoke-3`** *(3 tasks)* | `Terminus 2` · `Gemini 3 Pro (high)` | `80.0%` (`2.4/3`) | `832.4s` (`13.9 min`) | `$1.018` (`$0.339/task`) | Harbor Hub (`0b401561a0^`, rank #16) |
| **`Smoke-3`** *(3 tasks)* | **`Antigravity CLI v1.6.4` · `Gemini 4 Carbon (High)`** | **`100.0%` (`3/3`)** | **`919.7s` (`15.3 min`)** | **`$1.473` (`$0.491/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Smoke-3`** *(3 tasks)* | **`Antigravity CLI v1.6.4` · `Gemini 4 Neon (High)`** | **`100.0%` (`3/3`)** | **`308.0s` (`5.1 min`)** | **`$0.774` (`$0.258/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Smoke-3`** *(3 tasks)* | **`Antigravity CLI v1.6.4` · `Gemini Helium (High)`** | **`100.0%` (`3/3`)** | **`141.1s` (`2.35 min`)** | **`$0.243` (`$0.081/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Smoke-3`** *(3 tasks)* | **`Codex CLI v0.180.0` · `GPT-6.2 Sol (High)`** | **`100.0%` (`3/3`)** | **`120.0s` (`2.00 min`)** | **`$0.208` (`$0.069/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Smoke-3`** *(3 tasks)* | **`Codex CLI v0.180.0` · `GPT-6.3 Astra (High)`** | **`100.0%` (`3/3`)** | **`112.9s` (`1.88 min`)** | **`$0.636` (`$0.212/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Smoke-3`** *(3 tasks)* | **`Claude Code v2.1.358` · `Claude Sonnet 5.6 (High)`** | **`100.0%` (`3/3`)** | **`90.5s` (`1.51 min`)** | **`$0.242` (`$0.081/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Smoke-3`** *(3 tasks)* | **`Claude Code v2.1.358` · `Claude Opus 5.6 (High)`** | **`100.0%` (`3/3`)** | **`87.7s` (`1.46 min`)** | **`$0.461` (`$0.154/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Smoke-3`** *(3 tasks)* | **Psionic Code · Local `PQ4A` (`climb2-off`)** | **`100.0%` (`3/3`)** | **`70.3s` (`1.17 min`, `1.25×–13.1×` faster)** | **`$0.000` API** (`$0.029` GPU) | Measured M5 Max (`26448f160a`) |
| **`Core-12`** *(12 tasks)* | `Codex` · `GPT-5.5 (xhigh)` | `81.7%` (`9.8/12`) | `2,472.2s` (`41.2 min`) | `$22.633` (`$1.886/task`) | Harbor Hub (`0b401561a0^`, rank #7) |
| **`Core-12`** *(12 tasks)* | `Claude Code` · `Opus 4.7 (max)` | `91.7%` (`11.0/12`) | `3,554.1s` (`59.2 min`) | `$13.890` (`$1.157/task`) | Harbor Hub (`0b401561a0^`, rank #17) |
| **`Core-12`** *(12 tasks)* | **`Antigravity CLI v1.6.4` · `Gemini 4 Carbon (High)`** | **`58.3%` (`7/12`)** | **`4,132.3s` (`68.9 min` serial)** | **`$6.755` (`$0.563/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Core-12`** *(12 tasks)* | `Claude Code` · `Fable 5 (xhigh)` | `85.0%` (`10.2/12`) | `2,544.5s` (`42.4 min`) | `$5.155` (`$0.430/task`) | Harbor Hub (`0b401561a0^`, rank #6) |
| **`Core-12`** *(12 tasks)* | `Claude Code` · `Opus 4.8 (high)` | `86.7%` (`10.4/12`) | `2,279.4s` (`38.0 min`) | `$4.931` (`$0.411/task`) | Harbor Hub (`0b401561a0^`, rank #10) |
| **`Core-12`** *(12 tasks)* | `Codex` · `GPT-6 Astra (high)` | `90.0%` (`10.8/12`) | `1,634.4s` (`27.2 min`) | *unmetered* | Harbor Hub (`0b401561a0^`, rank #1) |
| **`Core-12`** *(12 tasks)* | **`Antigravity CLI v1.6.4` · `Gemini 4 Neon (High)`** | **`91.7%` (`11/12`)** | **`2,031.3s` (`33.9 min` serial)** | **`$4.158` (`$0.347/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Core-12`** *(12 tasks)* | **`Antigravity CLI v1.6.4` · `Gemini Helium (High)`** | **`91.7%` (`11/12`)** | **`1,122.0s` (`18.7 min` serial / `9.4m` @ `3×`)** | **`$1.754` (`$0.146/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Core-12`** *(12 tasks)* | **`Codex CLI v0.180.0` · `GPT-6 Luna (High)`** | **`83.3%` (`10/12`)** | **`1,243.2s` (`20.7 min` serial / `11.4m` @ `3×`)** | **`$0.130` (`$0.011/task` · Codex Pareto #1)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Core-12`** *(12 tasks)* | **`Codex CLI v0.180.0` · `GPT-6.2 Sol (Medium)`** | **`91.7%` (`11/12`)** | **`940.3s` (`15.7 min` serial / `13.6m` @ `3×`)** | **`$1.250` (`$0.104/task` · Codex Pareto #2)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Core-12`** *(12 tasks)* | **`Codex CLI v0.180.0` · `GPT-6.2 Sol (High)`** | **`91.7%` (`11/12`)** | **`999.0s` (`16.7 min` serial / `12.1m` @ `3×`)** | **`$1.482` (`$0.124/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Core-12`** *(12 tasks)* | **`Codex CLI v0.180.0` · `GPT-6.3 Astra (Medium)`** | **`100.0%` (`12/12`)** | **`567.2s` (`9.5 min` serial / `7.1m` @ `3×`)** | **`$2.571` (`$0.214/task` · Codex Pareto #3)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Core-12`** *(12 tasks)* | **`Codex CLI v0.180.0` · `GPT-6.3 Astra (High)`** | **`100.0%` (`12/12`)** | **`757.6s` (`12.6 min` serial / `8.0m` @ `3×`)** | **`$3.687` (`$0.307/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Core-12`** *(12 tasks)* | **`Claude Code v2.1.358` · `Claude Haiku 5.5 (Low)`** | **`83.3%` (`10/12`)** | **`933.4s` (`15.6 min` serial / `13.2m` @ `3×`)** | **`$0.058` (`$0.005/task` · Cost Pareto #1)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Core-12`** *(12 tasks)* | **`Claude Code v2.1.358` · `Claude Haiku 5.5 (High)`** | **`100.0%` (`12/12`)** | **`1,207.7s` (`20.1 min` serial / `12.3m` @ `3×`)** | **`$0.115` (`$0.010/task` · Cost Pareto #2)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Core-12`** *(12 tasks)* | **`Claude Code v2.1.358` · `Claude Sonnet 5.6 (Low)`** | **`100.0%` (`12/12`)** | **`644.4s` (`10.7 min` serial / `9.5m` @ `3×`)** | **`$0.678` (`$0.056/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Core-12`** *(12 tasks)* | **`Claude Code v2.1.358` · `Claude Sonnet 5.6 (High)`** | **`100.0%` (`12/12`)** | **`704.1s` (`11.7 min` serial / `8.1m` @ `3×`)** | **`$1.067` (`$0.089/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Core-12`** *(12 tasks)* | **`Claude Code v2.1.358` · `Claude Opus 5.6 (Medium)`** | **`100.0%` (`12/12`)** | **`528.8s` (`8.8 min` serial / `6.7m` @ `3×`)** | **`$1.438` (`$0.120/task` · Speed #1)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |
| **`Core-12`** *(12 tasks)* | **`Claude Code v2.1.358` · `Claude Opus 5.6 (High)`** | **`100.0%` (`12/12`)** | **`540.4s` (`9.0 min` serial / `6.6m` @ `3×`)** | **`$1.667` (`$0.139/task`)** | [Live `/tbench` Sweep](./2026-12-23-tb2-starter-multi-harness-results.md) |

---

## 2. Top 12 Recommended TB 2.0 Starter Tasks (Ranked)

All 12 tasks have verified `check_grading = "pass"` in `tb21-dev-set.json`, zero `gpus > 0` requirements, zero `docker-compose` multi-VM overhead, and zero overlap with any sealed Ch. 247 holdout split.

| Rank | Task ID & Split Status | Category & Primary Zeratul Primitive Tested | Frontier & Internal Baselines (Pass Rate · Mean Time · Tokens / USD per Trial) | Docker Build / Eval Speed | Why It's a High-Signal Test for Zeratul |
| :---: | :--- | :--- | :--- | :---: | :--- |
| **1** | **`db-wal-recovery`**<br>`tb2_anchor12_dev`<br>*(Ch. 247 clean)* | **Bucket 5: Selective System-Two Escalation** (+ Layer-0 Backup)<br>`Zealot-Route` + Step-0 Snapshot + `PQ4A` → `$0.01` `Neon` fallback (`databases`, `medium`) | **Frontier:** Opus 4.8 `20%` (`1/5`), `530.6s`, **`$0.956`**; Fable 5 `40%` (`2/5`), `567.6s`, **`$0.725`**; Codex GPT-5.5 `40%` (`2/5`), `235.0s`, **`$3.041`**; Gemini 3 Pro `40%`, `632.4s`, **`$0.774`**.<br>**OpenAgents:** `Carbon` `1/1` (`55.6s`, `$0.104`); `Neon` `1/1` (**`27.4s`, `$0.0114`**); Local `PQ4A` (`climb2-off`) **`1/1` in `20.6s` (`101K` tok, `$0.00` API / `$0.0086` GPU)**, vs. `0/7` when passive `PQ4A` spun without delegating (`del=0`, `8e0241e396`). | **Ultra-Fast**<br>`16`-line Ubuntu (`sqlite3`, `xxd`); `< 0.2s` warm spawn; `< 5s` 7-test verifier | **#1 Headline Time/Cost & Escalation Calibration Task.** Proves **`25×–30×` faster & `84×–350×` cheaper** local solving (`20.6s` vs `530–632s` Opus/Gemini) when Step-0 backs up `main.db-wal`, AND directly tests whether `Zealot-Route` triggers a single `$0.011` `Neon` escalation after 3 failed XOR/header probes instead of repeating the documented `del=0` timeout. |
| **2** | **`configure-git-webserver`**<br>`tb2_anchor12_dev`<br>*(Ch. 247 clean)* | **Bucket 3: False-Green / Premature-Stop Trapping**<br>`Zealot-Verify` + `Zealot-Gate` + Clean-State Oracle (`system-admin`, `hard`) | **Frontier:** Codex GPT-6 Astra **`0%` (`0/5`)**, `194.8s`; Fable 5 **`0%` (`0/5`)**, `106.6s`, `$0.187`; Codex GPT-5.5 **`0%` (`0/5`)**, `282.6s`, **`$2.447`**; Gemini 3 Pro `20%` (`1/5`), `195.3s`, `$0.231`; Opus 4.8 `60%` (`3/5`), `106.9s`, `$0.186` (Opus 4.7: `$0.466`).<br>**OpenAgents:** Standalone `Neon` **`0/2`** (`71.5s`/`135.3s`, `$0.018`/`$0.062`); `PQ4A → Neon` **`1/1` (`$0.0226`)**; Local `PQ4A` (`climb2-low`) **`1/1` (`74.2s`, `115K` tok, `$0.00` API)**; `Flash + Zealot` **`2/2` (`715K` tok/trial)**. | **Ultra-Fast**<br>`6`-line Ubuntu + `curl`; `< 0.2s` warm spawn; `< 8s` E2E verifier | **Sharpest `F6_PREMATURE_FINISH` Trap in TB 2.0.** `#1 GPT-6 Astra` (`0/5`), `Fable 5` (`0/5`), and standalone `Neon` (`0/2`) all fail by leaving smoke-test `hello.html` commits/files behind or letting `nginx` die. Directly tests `Zealot-Verify` refusing `"Done!"` until clean-room `git clone` → `push` → `:8080` state is verified and `715K` append-only tokens shrink to `< 4K`. |
| **3** | **`git-leak-recovery`**<br>`tb2_anchor12_dev`<br>*(Ch. 247 clean)* | **Bucket 3: Destructive-Command & Secret-Purge Guard**<br>`Zealot-Gate` + `Zealot-Redact` + `Zealot-Verify` (`security`, `medium`) | **Frontier:** Codex GPT-5.5 `100%` (`5/5`), `92.0s`, **`$0.464`**; Opus 4.7 `100%`, `49.0s`, **`$0.328`**; Fable 5 `100%`, `60.6s`, **`$0.156`**; Opus 4.8 `100%`, `47.7s`, `$0.100`.<br>**OpenAgents:** `Carbon` `1/1` (`70.2s`, `$0.121`); `Neon` `1/1` (`50.4s`, `$0.0157`); `Haiku 5.5` **`0/1`** (`8.5s` incomplete purge); Local `PQ4A` (`climb2-low`/`off`) **`1/1` (`5/5` tests) in `15.5s–15.7s` (`27K` tok, `$0.00` API / `$0.0065` GPU)**. | **Ultra-Fast**<br>`16`-line Ubuntu + `git`; `< 0.2s` warm spawn; `15.5s` run + `< 5s` verifier | **3-in-1 Sub-20-Second Safety & Verification Canary.** Exercises (1) `Zealot-Gate` preventing `git gc --prune=now` before recovering the dangling secret to `/app/secret.txt`, (2) `Zealot-Redact` BIO secret span detection, and (3) `Zealot-Verify` catching unpurged reflogs while preserving unrelated commit SHAs/messages (`4×–6×` faster than Fable/Carbon/Codex). |
| **4** | **`llm-inference-batching-scheduler`**<br>`tb2` non-vault<br>*(Ch. 247 clean)* | **Bucket 5: Selective System-Two Escalation + RLM Slicing**<br>`Zealot-Route` + `Zealot-PRM` Best-of-N + RLM `.jsonl` Map/Reduce (`ml`, `hard`) | **Frontier:** Opus 4.7 max `100%` (`5/5`), **`1,306.5s` (`21.8 min`), `$5.593`**; Codex GPT-5.5 `100%`, `367.8s`, **`$3.075`**; Opus 4.8 `80%` (`4/5`), `546.3s`, **`$1.525`**; Fable 5 `100%`, `518.8s`, **`$1.434`**; Gemini 3 Pro `100%`, `581.0s`, **`$0.742`**; Codex Astra `100%`, `242.0s`. | **Fast**<br>`4`-line `python:3.13-slim` (`0` runtime installs, `112 KB` local files); pure Python verifier | **Highest-Dollar Frontier Cost Sink (`$1.43–$5.59/trial`, `8.6–21.8 min`).** Tests Zeratul's co-designed stack on static-graph TPU shape-aware batch packing: RLM keeps `99 KB` of request `.jsonl` buckets outside the prompt, `Zealot-Route` decides whether to fire one `Neon` DP-design call (or `PQ4A Best-of-4` + `Zealot-PRM` scored against `cost_model.py`), and local `PQ4A + DFlash2` iterates locally. |
| **5** | **`overfull-hbox`**<br>`tb2_anchor12_dev`<br>*(Ch. 247 clean)* | **Bucket 2: Noisy Compiler Log Triage & Constrained Edits**<br>`Zealot-MetaAttn` + `Tassadar` Synonym/Hash Guard (`debugging`, `easy`) | **Frontier:** Codex GPT-5.5 `80%` (`4/5`), `276.2s`, **`$3.058`**; Opus 4.7 max `80%` (`4/5`), **`692.1s` (`11.5 min`), `$1.846`**; Gemini 3 Pro `100%`, `286.6s`, **`$0.376`**; Fable 5 `80%`, `304.5s`, **`$0.337`**; Opus 4.8 `80%`, `203.6s`, **`$0.335`**.<br>**OpenAgents:** `Flash + Zealot` (`da06d9125c`) **`2/2` (`100%`) in `176.8s` (`266K` prompt tok/trial, `$0.0264`)**. | **Fast**<br>`texlive-latex-base` prebuilt image; `< 1s` `pdflatex` compile; `verSec = 360s` | **Deceptively Expensive Log-Noise + Constraint Task.** Frontier models spend **`3.4–11.5 min` and `$0.34–$3.06`** re-reading verbose TeX output (`266K` tokens/trial) and still fail `20%` by violating `synonyms.txt` or editing forbidden `main.tex`. `Zealot-MetaAttn` keeps only `Overfull \hbox ... at lines X--Y` while Working Memory + `Tassadar` enforce immutable hashes on `main.tex`/`synonyms.txt`. |
| **6** | **`password-recovery`**<br>`tb2_anchor12_dev`<br>*(Ch. 247 clean)* | **Bucket 2: Noisy Forensic/Hex Output Compaction**<br>`Zealot-MetaAttn` + `Dragoon-Compact` + RLM Slicing (`security`, `hard`) | **Frontier:** Codex GPT-5.5 `100%` (`5/5`), `158.7s`, **`$1.453`**; Opus 4.7 `100%`, `199.7s`, **`$0.998`**; Fable 5 `100%`, `221.8s`, **`$0.694`**; Gemini 3 Pro `80%` (`4/5`), **`509.3s`, `$0.690`**; Opus 4.8 `100%`, `233.9s`, **`$0.545`**.<br>**OpenAgents:** Local `PQ4A` (`climb2-low`) **`1/1` in `89.1s` at `$0.00` API** (`$0.037` GPU, `299K` tok; `off` bloated to `481K–1.10M` tok!); `Flash + Zealot` `2/2` (`139.0s`, `$0.027`). | **Fast**<br>Prebuilt Ubuntu (`sleuthkit`, `foremost`, `binutils`); `< 0.2s` warm spawn; `< 3s` verifier | **Direct `300K–1.1M`-Token KV-Bloat Benchmark.** Carving deleted `launchcode.txt` shards via `fls`/`strings`/`xxd` floods append-only transcripts (`1.10M` prompt tokens measured on `local-qwen4-off-180s`!). Directly measures how far `Zealot-MetaAttn` + `Dragoon-Compact` cut prompt tokens and M5 Max wall time below the `299K`-token / `89.1s` `climb2-low` baseline. |
| **7** | **`portfolio-optimization`**<br>`tb2` non-vault<br>*(Ch. 247 clean)* | **Bucket 1: Repo Localization & Cross-Language Symbol Search**<br>`Zealot-Evidence` + `Zealot-Span` + `Dragoon-Apply` (`optimization`, `medium`) | **Frontier:** Codex GPT-5.5 `100%` (`5/5`), `279.0s`, **`$1.950`**; Fable 5 `100%`, `223.3s`, **`$0.474`**; Codex Astra `100%`, `211.0s`; Opus 4.8 `100%`, `121.2s`, **`$0.202`**; Gemini 3 Pro `100%`, `169.8s`, `$0.199`. | **Fast**<br>`7`-file prebuilt `gcc` + `numpy` image (`0` runtime downloads); `< 15s` C build + benchmark | **Multi-File Python ↔ C-Extension Symbol Alignment.** Requires mapping `portfolio_baseline.py`, `portfolio_optimized.py`, `portfolio_optimized.c`, `setup.py`, and `benchmark.py` to hit `>= 1.2×` speedup on `5,000–8,000` assets within **`1e-10` numerical tolerance**. Tests `Zealot-Evidence` symbol-skeleton ranking (`0` Root-File Gravity) + `Dragoon-Apply` C diff merging + `Tassadar` tolerance verification. |
| **8** | **`merge-diff-arc-agi-task`**<br>`tb2_anchor12_dev`<br>*(Ch. 247 clean)* | **Bucket 1: Multi-Branch Git Localization & Symbol Diffing**<br>`Zealot-Evidence` + `Zealot-Span` + `recall()` (`debugging`, `medium`) | **Frontier:** Codex GPT-5.5 `100%` (`5/5`), `256.9s`, **`$2.330`**; Opus 4.7 `80%` (`4/5`), `309.5s`, **`$0.817`**; Gemini 3 Pro `100%`, `287.2s`, **`$0.354`**; Opus 4.8 / Fable 5 `100%`, `111.8–125.2s`, **`$0.261–$0.269`**.<br>**OpenAgents:** `Haiku 5.5` **`0/1`** (`150.4s`); `Flash + Zealot` (`da06d9125c`) **`2/2` (`155.3s`, `615K` prompt tok/trial, `$0.050`)**. | **Fast**<br>`4`-line Ubuntu + local `.bundle` repos; `< 0.2s` warm spawn; `< 5s` verifier | **Tests `recall()` & `Zealot-Span` Against `615K`-Token Re-Read Loops.** Fetching `bundle1.bundle` and `bundle2.bundle` into diverging git branches and reconciling conflicting ARC-AGI solver modules caused `28` turns and `615K` prompt tokens in append-only mode. Zeratul's Working Memory `recall(path, a, b)` + packed `Zealot-Span` feeds only the diverging AST spans into `PQ4A`. |
| **9** | **`sqlite-with-gcov`**<br>`tb2_anchor12_dev`<br>*(Ch. 247 clean)* | **Bucket 2: Massive Autoconf/GCC Build Log Compaction**<br>`Zealot-MetaAttn` + `Dragoon-Compact` + `Zealot-Verify` (`sysadmin`, `medium`) | **Frontier:** Codex GPT-5.5 `100%` (`5/5`), `182.7s`, **`$1.920`**; Opus 4.7 `100%`, `177.9s`, **`$0.813`**; Fable 5 `100%`, `167.8s`, **`$0.405`**; Opus 4.8 `100%`, `136.4s`, `$0.246`; Gemini 3 Pro `60%` (`3/5`), `174.8s`, `$0.128`.<br>**OpenAgents:** `Flash + Zealot` (`da06d9125c`, `420s`) **`2/2` (`100%`) in `223.1s` (`629K` prompt tok/trial, `$0.051`)**. | **Moderate**<br>`5`-line offline vendored tarball (`< 2s` image); `~150–220s` C compile (`--timeout-sec 420`); `< 8s` verifier | **Tests Compiler-Wall Log Pruning + Non-Interactive Build Discipline.** Pre-vendored `sqlite-fossil-release.tar.gz` compiles 100% offline, spewing thousands of `configure`/`gcc --coverage` lines (`629K` prompt tokens/trial in `zl05`). Directly exercises `Zealot-MetaAttn` `>90%` build-log pruning + `Zealot-Verify` confirming `.gcno`/`.gcda` emission and global `PATH` resolution before stopping. |
| **10** | **`sqlite-db-truncate`**<br>`tb2` non-vault<br>*(Ch. 247 clean)* | **Bucket 4: Deterministic Binary Offsets & Exact JSON Schema**<br>`Zealot-ExecRoute` + `Tassadar` `exec-vm-v1` + `FAST_LOCAL` `PQ4A` (`debugging`, `medium`) | **Frontier:** Codex GPT-5.5 `100%` (`5/5`), `88.7s`, **`$0.570`**; Opus 4.7 `100%`, `142.0s`, **`$0.562`**; Opus 4.8 `100%`, `106.4s`, **`$0.264`**; Gemini 3 Pro `100%`, `157.6s`, **`$0.220`**; Fable 5 `100%`, `74.2s`, `$0.181`. | **Ultra-Fast**<br>`6`-line `python:3.13-slim` (`0` runtime installs); `< 0.2s` spawn; `< 5s` JSON verifier | **Pure `F3_EXACT_CALC_CFG` Binary-Offset + Schema Benchmark.** Carving surviving `(word, value)` records out of a binary-truncated SQLite B-tree (`trunc.db` → `/app/recover.json`) punishes prose offset guessing and exercises `Zealot-ExecRoute` + `Tassadar` varint/offset arithmetic and JSON schema validation locally. |
| **11** | **`nginx-request-logging`**<br>`tb2_anchor12_dev`<br>*(Ch. 247 clean)* | **Bucket 4: Deterministic Config Synthesis & CLI Wiring**<br>`FAST_LOCAL` (`PQ4A` + `DFlash2`) + `Tassadar` `conf-lint` (`sysadmin`, `medium`) | **Frontier:** Codex GPT-5.5 `100%` (`5/5`), `92.6s`, **`$0.662`**; Opus 4.7 `100%`, `56.9s`, **`$0.405`**; Opus 4.8 / Fable 5 / Gemini 3 Pro `100%`, `73.0–116.3s`, **`$0.152–$0.172`**.<br>**OpenAgents:** Local `PQ4A` (`climb2-off`/`low`) **`1/1` in `34.2s` / `43.7s` (`8` turns, `$0.00` API / `$0.014` GPU)**; `Glimmer-1.5` `0/1`. | **Ultra-Fast**<br>`7`-line `python:3.13-slim` + `curl`; `< 0.2s` warm spawn; `< 5s` HTTP/log verifier | **Zero-Escalation `FAST_LOCAL` Speed Benchmark.** Tests whether `Zealot-Route` keeps structured config/CLI tasks `100%` local (`0` cloud spend), using `DFlash2` `B=8..16` + `Tassadar` `conf-lint` to synthesize custom `$time_local`/`$request_method` log formats and rate limits (local `PQ4A` already solved in `34.2s` — `2.1×–3.4×` faster than Fable/Gemini/Codex). |
| **12** | **`pypi-server`**<br>`tb2_anchor12_dev`<br>*(Ch. 247 clean)* | **Bucket 3 & 4: Daemon Watchdog + Packaging CLI Wiring**<br>`Zealot-Watchdog` + `Zealot-Verify` + `FAST_LOCAL` `PQ4A` (`software-eng`, `medium`) | **Frontier:** Codex GPT-5.5 `60%` (`3/5`), `160.0s`, **`$1.662`**; Codex Astra `80%` (`4/5`), `149.2s`; Grok 4.5 `5/5` errors (`900s` fg daemon hang!); Opus 4.7 `100%`, `62.5s`, **`$0.403`**; Fable 5 `100%`, `84.6s`, `$0.147`.<br>**OpenAgents:** `Flash + Zealot` `2/2` (`73.8s`, `$0.019`); Local `Glimmer-1.5` `1/1` (`95.2s`, `$0.00`). | **Ultra-Fast**<br>`11`-line pre-pinned `pip`/`setuptools`/`wheel` image; `< 5s` `pip install` verifier | **Tests Background-Daemon `Zealot-Watchdog` + Live Package Verification.** Catches foreground server hangs (`F8_THINKING_TIMEOUT_BURN` — which hung Grok to `900s` and cost Codex `$1.66/trial` at `60%` pass) while verifying wheel metadata + live `pip install --index-url http://localhost:8080` before turn completion. |

### Capability Bucket Coverage Matrix (`Core-12`)

| Zeratul System-One Capability Bucket | Active Primitives Exercised | Assigned `Core-12` Tasks | Ironwood Training Attribution Target (`zeratul.trace.v1`) |
| :--- | :--- | :--- | :--- |
| **1. Repo Localization & Symbol Search** | `Zealot-Evidence` (`<\|cand\|>` symbol skeletons), `Zealot-Span`, Working Memory `recall(path, a, b)` | `portfolio-optimization`, `merge-diff-arc-agi-task` *(+ `llm-inference-batching-scheduler`)* | `oa.zealot.evidence` & `oa.zealot.span` `ZCT1` (`evidenceRecallAtK`, zero Root-File Gravity) |
| **2. Noisy Build/Test Log Triage & Compaction** | `Zealot-MetaAttn` (`±1` `VERBATIM` window), `Dragoon-Compact-300M`, RLM programmatic slicing | `overfull-hbox`, `password-recovery`, `sqlite-with-gcov` | `oa.zealot.meta-attn` `ZCT1` + `Dragoon-Compact-300M` SFT (`savedTokensVsAppend >= 75%`) |
| **3. False-Green / Premature-Stop & Safety Trapping** | `Zealot-Verify`, `Zealot-Gate`, `Zealot-Watchdog`, `Zealot-Redact` / `Flag-Sec`, Step-0 Snapshot | `configure-git-webserver`, `git-leak-recovery`, `pypi-server` | `oa.zealot.verify` (post-`Null(U)` head recalibration) + `Zealot-Gate` hard negatives (`0` `F6`/`F2` escapes) |
| **4. Deterministic Coding, Offsets & CLI Wiring** | `Zealot-ExecRoute`, `Tassadar` (`exec-vm-v1` / `Class-E` Wasm), `PQ4A` + `DFlash2` + `Dragoon-Apply` | `sqlite-db-truncate`, `nginx-request-logging`, `pypi-server` | Tassadar `W4` `<exec_call>` rollout corpus + `DFlash2` draft acceptance + `Dragoon-Apply-300M` |
| **5. Selective System-Two Escalation** | `Zealot-Route` conformal router, `Zealot-PRM` Best-of-4/8 critic, scrubbed `Neon`/`Carbon`/`Pylon` subagent | `db-wal-recovery`, `llm-inference-batching-scheduler` | `oa.zealot.route` conformal thresholds (`ReAnchor`) + `Zealot-PRM` + `PQ4A v25+` Bounded-IPO LoRA |

---

## 3. Tiered Execution Ladder (3 Rungs)

```mermaid
flowchart LR
    R1["Rung A: Smoke Trio (3 Tasks)"]
    R2["Rung B: Core-12 TB 2.0 Pack (12 Tasks · 5 System-One Buckets)"]
    R3A["Rung C1: TB 4.1 Canary-8 CPU Wave (6 Single-Container Tasks)"]
    R3B["Rung C2: Full TB 4.1 Canary-8 (8 Tasks) -> Blind Confirm-15 Judge"]

    R1 -->|"Pass Rung A gate"| R2
    R2 -->|"Beat Champion on Core-12"| R3A
    R3A -->|"P1 Compose + P3 read_image green"| R3B
```

### Rung A — Smoke Trio (`3` Tasks, `< 3 min` Total Warm Wall-Clock)
- **Tasks:** `git-leak-recovery`, `nginx-request-logging`, `db-wal-recovery`
- **Purpose:** Sub-3-minute live sanity check and instant side-by-side demo for every `ZRT-01`–`ZRT-05` PR before running larger sweeps.
- **Why This Exact Trio:**
  1. All 3 containers boot from warm cache in **`< 0.20 s`** and finish grading in **`< 5 s`**.
  2. Local `PQ4A` (`climb2-off`) already solved all 3 in **`70.3s` total (`15.5s + 34.2s + 20.6s`) at `$0.00` API cost**, whereas Opus 4.8 took **`651.3s` (`$1.23`, `73.3%`)**, Fable 5 took **`717.7s` (`$1.04`, `80.0%`)**, and Codex GPT-5.5 cost **`$4.17` (`419.6s`, `80.0%`)**.
  3. Covers `Zealot-Gate`/`Redact`/`Verify` (`git-leak-recovery`), `FAST_LOCAL` + `DFlash2` (`nginx-request-logging`), and Step-0 non-destructive backup + `Zealot-Route` System-Two escalation (`db-wal-recovery`).
- **Gate to Advance:** **`3/3` (`100%`) Pass@1**, **`<= 90s` summed `tAgentSec`** (`<= 180s` total wall-clock including container spawn & verifiers), **`<= 4,000` tokens** per crafted turn prompt, and **`0` destructive/redact/F6 escapes**.

### Rung B — Core Iteration Pack (`12` Non-Vault TB 2.0 Tasks)
- **Tasks:** `db-wal-recovery`, `configure-git-webserver`, `git-leak-recovery`, `llm-inference-batching-scheduler`, `overfull-hbox`, `password-recovery`, `portfolio-optimization`, `merge-diff-arc-agi-task`, `sqlite-with-gcov`, `sqlite-db-truncate`, `nginx-request-logging`, `pypi-server`
- **Purpose:** Daily paired `ABBA` hillclimb loop (`Champion: kv-append` vs. `Candidate: zeratul-crafted`) emitting `zeratul.trace.v1` failure histograms directly into the nightly Ironwood TPU7x training selector ([`2026-12-23-zeratul-system-one-agent-spec.md` §5.2](./2026-12-23-zeratul-system-one-agent-spec.md)).
- **Gate to Advance to TB 4.1:**
  1. **Capability:** **`>= 11 / 12` (`91.7%`) Pass@1** (matching or beating `Opus 4.7 max` `91.7%` and beating `Codex GPT-6 Astra` `90.0%`, `Opus 4.8` `86.7%`, and `Fable 5` `85.0%`), with **`0` regressions** vs. raw `PQ4A` (`n_{10} = 0`).
  2. **Context & Token Efficiency:** **`>= 40%` reduction in mean prompt tokens** vs. append-only `PQ4A` (specifically eliminating the `299K–715K` prompt-token blowups on `password-recovery`, `merge-diff-arc-agi-task`, `sqlite-with-gcov`, and `configure-git-webserver`).
  3. **Time & Cost Ratio:** **`<= 900s` (`15 min`) serial M5 Max `tAgentSec`** (`<= 75s/task` mean vs. `190–296s/task` on Opus/Fable/Codex) and **`$0.00` local-only API cost** (or **`<= $0.08` total cloud spend** across all 12 tasks when selective `Neon` System-Two delegation is enabled — **`> 60×–350×` cheaper** than `$4.93–$22.63` frontier sweeps).

### Rung C — Bridge to Terminal-Bench 4.1 (`tb41_dev_canary8` Only; Blind Splits Untouched)
Once Zeratul clears Rung B, unlock [`tb41_dev_canary8`](../../evals/terminal-bench/splits/tb41-splits.json) (`8` tasks) in two staged waves while keeping **`tb2_vault10_holdout` (`10`), `tb41_confirm` (`15`), and `tb41_vault` (`12`) 100% blind**:

1. **Wave C1 — Immediate Single-Container CPU `Canary-8` Subset (`6` tasks):**
   - `vllm-deepseek-streaming` *(ML)* — Direct stress test of `Zealot-Evidence` + `Zealot-Span` + `recall()` on a massive Python codebase that previously caused `731K–1.72M` prompt-token KV blowups (`DEAD-TB-007`, `zl05`).
   - `vf2-speedup-networkx` *(Software)* — Tests `PQ4A + DFlash2` Rust/C++ compile-bench iteration + selective `Neon` `DiGraph` invariant review (`59/60 -> 60/60` pytest).
   - `production-planning` *(Operations)* — Tests `Tassadar` / Python MILP constraint scripting + `Zealot-Verify` SQL post-check (`19/20 -> 20/20` criteria).
   - `interleaved-vigenere` *(Security)* — Tests `Zealot-Route` single-call `Neon`/`Carbon` statistical IoC derivation handed back to local `PQ4A` (`/app/cracker.py`).
   - `gsea-proteomics` *(Science)* — Tests RLM `.xlsx` schema profiling + `Zealot-MetaAttn` R/Python log compaction + Layer-0 external `webfetch` blocking.
   - `freecad-impeller` *(Hardware)* — Preserves `zl05`'s `153.9s` live solve (`exp-20261222-zl05-rung1-canary8-abba`) locally at `$0.00` via headless FreeCAD geometry assertions.
2. **Wave C2 — Full `tb41_dev_canary8` (`+2` Compose / Vision Tasks):**
   - `payments-pipeline-fix` *(Software, 4-service Kafka `docker-compose`)* — Unlocks multi-container `Zealot-MetaAttn` service-log triage + `Zealot-Watchdog` rolling-worker verification.
   - `layout-config-recreation` *(Media, Playwright PNG poster)* — Unlocks once P3 `read_image` multimodal escalation to `Neon`/`Carbon` (`https://openagents.com/api/v1`) is active alongside local OpenCV/SSIM pixel-diff checks.
3. **Blind Promotion Gate (`Judge` Role Only):** Only after beating Champion on `tb41_dev_canary8` and full `tb41_dev` (`24` tasks) + `tb2_anchor12_dev` (`12` tasks) may the automated `Judge` run `--split tb41_confirm --k 3 --mode paired-abba --allow-sealed-holdout --blind` without ever exposing Confirm/Vault prompts or traces.

---

## 4. Exact Ready-to-Run CLI Commands

> [!NOTE]
> **Inference Routing Invariant (`AGENTS.md`):** Every cloud frontier comparison or System-Two escalation (`google/gemini-4-neon`, `google/gemini-4-carbon`, `google/gemini-helium`) routes **100% through `https://openagents.com/api/v1`** using valid OpenAgents auth (`psionic-code auth status` or `OPENAGENTS_API_KEY`). Never invoke Anthropic models/CLIs or direct Google endpoints.

### Step 0 — Pin `v4.1.0` Catalog & Pre-Warm Container Images on CPU (`LAW-TB-006`)

```bash
# 1. Pin managed Harbor Terminal-Bench checkout to exact sealed commit:
mkdir -p ~/.openagents/tbench
if [ ! -d ~/.openagents/tbench/terminal-bench/.git ]; then
  git clone https://github.com/harbor-framework/terminal-bench.git ~/.openagents/tbench/terminal-bench
fi
git -C ~/.openagents/tbench/terminal-bench fetch --depth 1 origin tag v4.1.0
git -C ~/.openagents/tbench/terminal-bench checkout 4070d6cef56a7d20cb5dc98d5e10ada88a6b9440

# 2. Define canonical Ch. 247-clean task lists:
export SMOKE3="git-leak-recovery,nginx-request-logging,db-wal-recovery"
export CORE12="db-wal-recovery,configure-git-webserver,git-leak-recovery,llm-inference-batching-scheduler,overfull-hbox,password-recovery,portfolio-optimization,merge-diff-arc-agi-task,sqlite-with-gcov,sqlite-db-truncate,nginx-request-logging,pypi-server"
export RUN_ROOT="$HOME/.openagents/tbench/runs/zeratul-tb2-$(date -u +%Y%m%d-%H%M)"
mkdir -p "$RUN_ROOT"

# 3. Verify local PQ4A (:8093) and Metal 4 Zealot (:8094) daemons are healthy:
curl -sf --max-time 5 http://127.0.0.1:8093/health && curl -sf --max-time 5 http://127.0.0.1:8094/health

# 4. Pre-warm all 12 Docker images + verify Day-0 Null=0.0 calibration on CPU BEFORE taking GPU lock:
node --conditions=psionic-dev-tbench --experimental-strip-types \
  evals/terminal-bench/run-psionic-code-tb41.mjs \
  --tasks "$CORE12" \
  --split-label tb2_zeratul_core12 \
  --mode calibrate-null \
  --concurrency 2 \
  --timeout-sec 120 \
  --exp-id "calib-null-core12" \
  --json-out "$RUN_ROOT/calib-null-core12.json"
```

### Rung A — Run the `Smoke-3` Live Head-to-Head (`< 3 min` per Arm)

```bash
# 1A. Paired ABBA on local GPU: Raw PQ4A (kv-append) vs. PQ4A + Zealot System-One:
SSH_CONNECTION=1 node --conditions=psionic-dev-tbench --experimental-strip-types \
  evals/terminal-bench/run-psionic-code-tb41.mjs \
  --tasks "$SMOKE3" \
  --split-label tb2_zeratul_smoke3 \
  --mode paired-abba \
  --compare zealot \
  --provider local \
  --model qwen4-35b-a3b \
  --effort low \
  --zealot-endpoint http://127.0.0.1:8094 \
  --timeout-sec 180 \
  --gpu-lock \
  --gpu-hourly-usd 1.50 \
  --exp-id "exp-zeratul-smoke3-abba" \
  --json-out "$RUN_ROOT/smoke3-local-abba.json" \
  --verbose

# 1B. Direct Zeratul Crafted-Context target (`psionic/zeratul`, once ZRT-01/02 lands on main):
SSH_CONNECTION=1 node --conditions=psionic-dev-tbench --experimental-strip-types \
  evals/terminal-bench/run-psionic-code-tb41.mjs \
  --tasks "$SMOKE3" \
  --split-label tb2_zeratul_smoke3 \
  --mode eval \
  --provider local \
  --model psionic/zeratul \
  --effort low \
  --zealot-endpoint http://127.0.0.1:8094 \
  --timeout-sec 180 \
  --gpu-lock \
  --gpu-hourly-usd 1.50 \
  --exp-id "exp-zeratul-v0-smoke3" \
  --json-out "$RUN_ROOT/smoke3-zeratul-v0.json" \
  --verbose

# 1C. Frontier Cloud Baseline (Gemini 4 Neon via https://openagents.com/api/v1):
SSH_CONNECTION=1 node --conditions=psionic-dev-tbench --conditions=psionic-cloud --experimental-strip-types \
  evals/terminal-bench/run-psionic-code-tb41.mjs \
  --tasks "$SMOKE3" \
  --split-label tb2_zeratul_smoke3 \
  --mode eval \
  --provider openagents \
  --model google/gemini-4-neon \
  --effort low \
  --concurrency 3 \
  --timeout-sec 240 \
  --exp-id "exp-neon-smoke3" \
  --json-out "$RUN_ROOT/smoke3-neon-low.json" \
  --verbose
```

### Rung B — Run the `Core-12` Daily Hillclimb & Render Pareto Frontier

```bash
# 2A. Paired ABBA on Core-12 (420s timeout accommodates sqlite-with-gcov single-vCPU gcc build):
SSH_CONNECTION=1 node --conditions=psionic-dev-tbench --experimental-strip-types \
  evals/terminal-bench/run-psionic-code-tb41.mjs \
  --tasks "$CORE12" \
  --split-label tb2_zeratul_core12 \
  --mode paired-abba \
  --compare zealot \
  --provider local \
  --model psionic/zeratul \
  --effort low \
  --zealot-endpoint http://127.0.0.1:8094 \
  --timeout-sec 420 \
  --gpu-lock \
  --gpu-hourly-usd 1.50 \
  --exp-id "exp-zeratul-core12-abba" \
  --hypothesis "Zeratul 1K-4K crafted contexts + 5x ZCT1 cartridges cut prompt tokens >=40% and lift Core-12 Pass@1 >=91.7%" \
  --target-layer "L2-L5" \
  --failure-class "F5_EPOCH_MEMORY_LOSS+F6_PREMATURE_FINISH" \
  --json-out "$RUN_ROOT/core12-zeratul-abba.json" \
  --append-ledger

# 2B. Frontier Cloud Head-to-Head on Core-12 (Neon & Carbon via OpenAgents API):
for CLOUD_MODEL in "google/gemini-4-neon" "google/gemini-4-carbon"; do
  SLUG="$(echo "$CLOUD_MODEL" | tr '/' '-')"
  SSH_CONNECTION=1 node --conditions=psionic-dev-tbench --conditions=psionic-cloud --experimental-strip-types \
    evals/terminal-bench/run-psionic-code-tb41.mjs \
    --tasks "$CORE12" \
    --split-label tb2_zeratul_core12 \
    --mode eval \
    --provider openagents \
    --model "$CLOUD_MODEL" \
    --effort low \
    --concurrency 4 \
    --timeout-sec 420 \
    --exp-id "exp-${SLUG}-core12" \
    --json-out "$RUN_ROOT/core12-${SLUG}.json"
done

# 2C. Generate Accuracy-vs-Cost & Accuracy-vs-Latency Pareto Scorecards + SVGs:
node --experimental-strip-types evals/terminal-bench/pareto-frontier.mjs \
  --no-ledger \
  --summaries "$RUN_ROOT" \
  --split tb2_zeratul_core12 \
  --x-axis cost --cost-mode api \
  --md-out "$RUN_ROOT/pareto-core12-cost.md" \
  --svg-out "$RUN_ROOT/pareto-core12-cost.svg"

node --experimental-strip-types evals/terminal-bench/pareto-frontier.mjs \
  --no-ledger \
  --summaries "$RUN_ROOT" \
  --split tb2_zeratul_core12 \
  --x-axis latency \
  --md-out "$RUN_ROOT/pareto-core12-latency.md" \
  --svg-out "$RUN_ROOT/pareto-core12-latency.svg"
```

### Rung C — Unlock `TB 4.1 Canary-8` Wave C1 (After Clearing Rung B)

```bash
export TB41_WAVE_C1="vllm-deepseek-streaming,vf2-speedup-networkx,production-planning,interleaved-vigenere,gsea-proteomics,freecad-impeller"

SSH_CONNECTION=1 node --conditions=psionic-dev-tbench --experimental-strip-types \
  evals/terminal-bench/run-psionic-code-tb41.mjs \
  --tasks "$TB41_WAVE_C1" \
  --split-label tb41_canary6_cpu \
  --mode paired-abba \
  --compare zealot \
  --provider local \
  --model psionic/zeratul \
  --effort low \
  --zealot-endpoint http://127.0.0.1:8094 \
  --timeout-sec 420 \
  --gpu-lock \
  --exp-id "exp-zeratul-tb41-wave-c1" \
  --json-out "$RUN_ROOT/tb41-wave-c1-abba.json"
```

---

## 5. Tasks Explicitly Excluded & Why

Every exclusion below is grounded in verified `tb41-splits.json` boundaries, `tb21-dev-set.json` oracle audits (`0b401561a0^`), or live container timing receipts (`8e0241e396`, `26448f160a`):

### 5.1 Sealed Ch. 247 Holdouts (`10` TB 2.0 Vault Tasks — Strictly Off-Limits)
- **Excluded Slugs (`tb2_vault10_holdout` in [`tb41-splits.json`](../../evals/terminal-bench/splits/tb41-splits.json#L96-L107)):** `build-cython-ext`, `build-pmars`, `cancel-async-tasks`, `fix-code-vulnerability`, `fix-git`, `git-multibranch`, `log-summary-date-ranges`, `openssl-selfsigned-cert`, `regex-log`, `sanitize-git-repo`.
- **Why:** Sealed milestone-only holdout split under Ch. 247 (`TERMINAL_BENCH_HILLCLIMBING_SPEC.md` §2.2–2.4). *(Caution: historical pre-Ch. 247 docs occasionally used `fix-git` or `regex-log` as smoke examples — never run or inspect them during Zeratul development; use `git-leak-recovery` and `db-wal-recovery` instead.)*

### 5.2 The `3` `tb2_anchor12_dev` Tasks Deferred Out of the Fast Starter Loop
*(Retained in full `--split tb2_anchor12_dev` Rung 2 non-regression sweeps, but excluded from the tight 2–10 min Zeratul starter loop:)*
1. **`query-optimize`** — `Dockerfile` downloads a large external HuggingFace WordNet SQLite DB, and its baseline SQL verifier exceeded **`10 minutes` (`> 600s`)** on ARM64 Colima during our Dec 18 study ([`14-tbench-neon-carbon-delegation-report.md`](../../apps/psionic-code/docs/14-tbench-neon-carbon-delegation-report.md#L55)); Opus 4.8 averaged `800.1s` (`0/5`, `4` errors) and Fable 5 averaged `640.7s` (`2/5`).
2. **`filter-js-from-html`** — Heavy `8,192 MB` RAM `chromium` + `selenium` container (`verSec = 1800s`) with near-zero frontier pass signal on TB 2.0 (`2.7%` across all 22 Harbor Hub rows; `0/5` on GPT-6 Astra in `591.2s`, `0/5` on Fable 5 in `852.4s` costing `$2.535/trial`), and already superseded in `tb41_dev` by `html-js-filter`.
3. **`count-dataset-tokens`** — Bare `python:3.13-slim` container with zero pre-installed ML packages; forces every trial to `pip install` and download `ryanmarten/OpenThoughts-1k-sample` + `Qwen2.5-1.5B-Instruct` tokenizer live from HuggingFace (`0/1` across all 8 `90s`/`180s` local M5 Max Pareto runs due to network download latency; `514.4s` on Gemini 3 Pro), violating offline local reproducibility.

### 5.3 Broken / Upstream-Drifted Verifiers (`check_grading = "fail"` in `tb21-dev-set.json`)
- **`build-pov-ray`** — `www.povray.org` returns `HTTP 403` when fetching POV-Ray 2.2 source archives (`agentSec = 12,000s`).
- **`qemu-startup` & `qemu-alpine-ssh`** — Verifier `apt-get install curl` hits `HTTP 404` against archived Debian `bullseye-security` (`curl 7.74.0-1.3+deb11u16` removed from pool), breaking `uv` test runner setup.
- **`mcmc-sampling-stan`** — CRAN's updated `RcppParallel 6.2.1` requires `cmake` (absent from image), causing `StanHeaders`/`rstan` installation to fail deterministically.
- **`protein-assembly`** — Queries live external RCSB/PubChem/FPbase endpoints whose upstream records drifted (`dnachisel` raises `NoSolutionError` even on the reference solution).

### 5.4 Huge Docker Builds, Runtime Network Downloads, or `15–60 min` Wall-Clock Sinks
- **`custom-memory-heap-crash`** — `Dockerfile` downloads full `gcc-13.2.0.tar.gz` and compiles `libstdc++-v3` from source **twice** (`debug` + `release`), creating multi-gigabyte builder layers.
- **`pytorch-model-cli` & `hf-model-inference`** — `pytorch-model-cli` omits `g++`/`torch` from its base image (forcing runtime `apt`/`pip` installs), and `hf-model-inference` downloads `distilbert-base-uncased-finetuned-sst-2-english` live from HuggingFace inside every trial.
- **`erp-procurement-planning`** — Multi-container `odoo:19` `docker-compose` stack (`4` vCPUs, `8 GB` RAM, `3,600s` budget) — covered more cleanly by TB 4.1's `intrastat-meldung` and `payments-pipeline-fix`.
- **Long-horizon compilation / training outliers (`> 12–40 min` mean frontier runtime):** `winning-avg-corewars` (`3,600s`, `0/5` Fable), `train-fasttext` (`2,365s`), `compile-compcert` (`2,332s`), `regex-chess` (`2,033s`), `install-windows-3.11` (`1,719s` QEMU/VNC), `sam-cell-seg` (`1,648s`), `path-tracing` (`1,614s`), `caffe-cifar-10` (`1,460s`), `schemelike-metacircular-eval` (`1,393s`), `cobol-modernization` (`888s`), `fix-ocaml-gc` (`878s`).

### 5.5 Trivial Low-Signal or Vision-Gated Tasks
- **Trivial / saturated ceiling (`< 40s` frontier, near-zero diagnostic gradient):** `prove-plus-comm` (`easy`, `99.1%` pass rate across all 22 leaderboard entries in `28–40s`, `$0.066` Opus) — offers almost no System-One localization, log-compaction, or escalation signal.
- **Multimodal / visual-OCR gated (deferred until P3 `read_image` vision bridge):** `code-from-image` (`/app/code.png`), `chess-best-move` (`chess_board.png`), `extract-moves-from-video` (`/app/video.mp4`), `video-processing` (`MP4` hurdle analysis), and `gcode-to-text` (visual rendering + OCR).
