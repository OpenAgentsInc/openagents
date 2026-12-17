# Terminal-Bench 4.1 (`v4.1.0`) — Task Feasibility Audit & Harness Optimization Strategy

**Status:** Living Playbook (**P0 Harness Shipped & Verified** — `2026-12-15`)  
**Canonical Protocol & Splits:** [`evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../../../evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md) · [`evals/terminal-bench/splits/tb41-splits.json`](../../../evals/terminal-bench/splits/tb41-splits.json)  
**Historical Laws & Dead Ends:** [`evals/terminal-bench/lessons/tbench-lessons-log.md`](../../../evals/terminal-bench/lessons/tbench-lessons-log.md) · [`evals/terminal-bench/baselines/tb41-scorecard.md`](../../../evals/terminal-bench/baselines/tb41-scorecard.md)

> **Ch 247 Three-Split Firewall:** Terminal-Bench 4.1 (`v4.1.0`, commit `4070d6cef56a7d20cb5dc98d5e10ada88a6b9440`) contains `51` tasks sealed into `tb41_dev` (`24` tasks, including `tb41_dev_canary8` `8` tasks), `tb41_confirm` (`15` blind promotion tasks), and `tb41_vault` (`12` sealed milestone holdout tasks). This document inspects **only `tb41_dev`** (`instruction.md`, `task.toml`, and `environment/` Dockerfiles/compose manifests) and **never** reads `solution/solve.sh`, `tb41_confirm`, or `tb41_vault`.

---

## 1. Executive Summary

Terminal-Bench 4.1 is a major step-function jump over Terminal-Bench 2.0:
- **8-hour nominal agent budgets (`28,800s`), separate verifier sandboxes, and real multi-service / multi-modal tasks** (`5/24` dev tasks use multi-container `docker-compose.yaml`; `3/24` require visual PNG/VNC inspection; `1/24` requires an NVIDIA GPU).
- **Previous Agent Q baseline (`Champion #0`, RTX 4080 `Qwen4-35B-A3B-UD-IQ2_XS`):** `0/23` on `tb41_dev` (`1` GPU skip), `4/12` on `TB2-Anchor`, while Cycle 3's `L3` container spine pushed `TB2-Anchor` to `7/12` (`58.3%`) and drove `vf2-speedup-networkx` to `59/60` pytest checks before hitting `L1` `thinkingCap.ts` premature stream cancellations (`DEAD-TB-008`).
- **Psionic Code's new advantage:** Direct `ChatSession` streaming on full-precision Apple Silicon Metal **PQ4A** (`~80–86 tok/s`, zero `thinkingCap.ts` client-cancel bug) **plus** authenticated OpenAgents Cloud **Gemini 4 Neon & Carbon** (`google/gemini-4-neon`, `google/gemini-4-carbon`) and parallel subagent delegation (`agent(...)`), all wired directly into `/bench <task>`.
- **What our live TB 4.1 probes just proved:** Our first live `/bench` runs on `tb41_dev` (`session-window-debug`, `html-js-filter`, `data-anonymization`) did **not** fail on raw model intelligence — they hit **five concrete, immediately fixable harness bugs** in Psionic Code (`provider.ts`, `session.ts`, `containerTools.ts`, and `tbenchRuntime.ts`).

**Target Reach Across `tb41_dev` (`24` Tasks):**
| Phase | Harness Capability Unlocked | Newly Reachable Dev Tasks | Cumulative Reach |
| :--- | :--- | :---: | :---: |
| **P0 (Immediate Fixes)** | Fix silent SSE EOF drop, zero-write prose stop, false `bash` `mutated: true`, Step-0 container briefing, spin/effort tuning, and round cap (`24 -> 60+`) | **6 tasks** | **6 / 24 (`25.0%`)** |
| **P1–P2 (Core TB 4.1 Spine)** | Multi-container `docker-compose.yaml` runtime, mid-turn auto-compaction, long-build/background shell + higher timeouts, hybrid PQ4A + Neon/Carbon delegation, Colima disk hygiene | **+11 tasks** | **17 / 24 (`70.8%`)** |
| **P3 (Multimodal & GUI)** | Container image-attachment tool (`read_image` -> Gemini 4 vision) + Playwright visual-diff loop + VNC `:5900` bridge | **+3 tasks** | **20 / 24 (`83.3%`)** |
| **P4 (Frontier / Remote GPU)** | Remote CUDA GPU host routing (`math-eval-grader`) + deep scientific/firmware specialist loops | **+4 tasks** | **24 / 24 (`100%`)** |

---

## 2. Live Psionic Code Baseline Audit (`2026-12-15`)

Before designing optimizations, we ran live `/bench` sessions through `PsionicTBenchController` + `ChatSession` + the official Terminal-Bench verifiers on Colima `fire` (`linux/arm64`) using both local **PQ4A** (`http://127.0.0.1:8093/v1`) and Cloud **Gemini 4 Neon** (`https://openagents.com/api/v1`).

| Task | Suite | Model & Config | Setup | Agent Time | Tools Executed | Official Verifier | Forensic Root Cause (`F1`–`F10`) |
| :--- | :---: | :--- | :---: | :---: | :---: | :---: | :--- |
| `fix-git` *(sanity check)* | TB 2.0 | Local `PQ4A` (`auto`) | cached | `5.5s` (`82.4 tok/s`) | `7` `bash` | **PASS (`reward = 1`, `2/2`)** | End-to-end `/bench` container routing + verifier verified working. |
| `session-window-debug` | TB 4.1 | Local `PQ4A` (`auto`) | `26.6s` | `240.0s` *(cap)* | `12` (`4` bash, `8` read, **`0` writes**) | `FAIL` (`0/1`) | **`F7` Read-Only Spin + `F8` Thinking Burn:** ~20s per read-only round on a 338-line Python repo; hunted `/` for non-existent test files; zero edits written. |
| `session-window-debug` | TB 4.1 | Local `PQ4A` (`low`) | `0.2s` | `180.0s` *(cap)* | `38` (`23` bash, `15` read, **`0` writes**) | `FAIL` (`0/1`) | **`L3` False Mutation Bug:** `containerTools.ts:634` hardcodes `mutated: true` on `bash`, wiping `executedCalls` so PQ4A re-read all 7 files twice (`#2–#9` & `#13–#19`) and ran 14 `python3 -c` probes without editing. |
| `session-window-debug` | TB 4.1 | Cloud `Neon` (`medium` & `low`) | `0.2s` | `51.8s` / `31.8s` | `11` / `10` (**`0` writes**) | `FAIL` (`0/1`) | **`L1` Silent SSE EOF Drop:** Stream closed mid-reasoning (`r=5116`, `d=0`, `drafts=0`, `estimated=true`) before `[DONE]`; `provider.ts:2143` silently yielded `Done` with empty text and `toolCalls=[]`. |
| `html-js-filter` | TB 4.1 | Local `PQ4A` (`auto`) | `7.9s` | `123.7s` (`86.5 tok/s`) | `4` `bash` (**`0` writes**) | `FAIL` (`0/2`) | **`F6` Premature Prose Finish:** Emitted `9,334` output tokens of XSS design notes with `toolCalls=[]`; `session.ts:2430` exited the turn with zero writes. |
| `html-js-filter` | TB 4.1 | Local `PQ4A` (`low`) | `0.2s` | `140.0s` *(cap)* | **`15` (`13` writes/edits)** | *verifier >220s* | **Proof of Capability:** Lowering effort immediately unlocked writing a 304-line `/app/filter.py`, 3 XSS test suites, and 4 iterative edits; separate Playwright verifier needs longer than a 220s outer cap (`verT = 1800s`). |
| `html-js-filter` | TB 4.1 | Cloud `Neon` (`medium`) | `0.2s` | `69.8s` | `4` (`1` list, `3` bash, **`0` writes**) | `FAIL` (`0/2`) | **`L1` Silent SSE EOF Drop:** Same silent empty `Done` after Round 4 reasoning on cloud stream. |
| `data-anonymization` | TB 4.1 | Cloud `Neon` (`medium`) | `0.2s` | `240.0s` *(cap)* | `16` (`13` bash, `1` read, `2` list) | *infra error* | **`L0` Colima Disk Exhaustion:** Deep exploratory data profiling hit 240s cap; separate verifier build failed with `no space left on device` (`15.69 GB` images + `5.36 GB` build cache). |

### Five Concrete Harness Bugs Caught Live on Tape
1. **Silent SSE EOF truncation (`apps/psionic-code/src/chat/provider.ts:2035–2144`):** `streamChatTurn` never tracks whether `[DONE]` or a terminal `finish_reason` arrived before EOF. When a cloud proxy or slow local decode closes mid-reasoning, `provider.ts` emits a normal `Done({ text: "", toolCalls: [] })` and `ChatSession` exits cleanly with zero edits (`LAW-TB-007` violated).
2. **Premature zero-write prose stop (`apps/psionic-code/src/chat/session.ts:2430–2442`):** When a model writes a long design plan (`9,334` tokens on `html-js-filter`) with `toolCalls.length === 0` while bound to a Terminal-Bench container (`containerBinding !== null`) and zero workspace mutations have occurred, `ChatSession` terminates the turn instead of injecting a deterministic continuation nudge (`DEAD-TB-007`).
3. **Unconditional `mutated: true` on container `bash` (`apps/psionic-code/src/tools/containerTools.ts:634`):** Every read-only `bash` call (`ls`, `find`, `head`, `python3 -c`) sets `mutated: true`, which (a) clears `executedCalls` so the model re-reads identical files repeatedly, and (b) masks read-only spin from any zero-write checkpoint (`DEAD-TB-006`).
4. **Hard `effectiveMaxRounds = 24` & `30s` default container `bash` timeout (`session.ts:2487`, `containerTools.ts:28`):** TB 4.1 tasks routinely need `35–80` tool rounds and `60–300s` compile/benchmark commands (`cargo build --release`, `g++ -O3`, `pytest`, `next build`, QEMU).
5. **Zero `docker-compose.yaml` orchestration (`packages/agent/src/q/tbench/tbenchRuntime.ts`):** `5/24` (`20.8%`) of `tb41_dev` tasks define multi-service stacks (`kafka`, `odoo`, `warehouse-api`, `warranty-portal`, `legacy-workstation`). `tbenchRuntime.ts` only builds a single `Dockerfile` and ignores `docker-compose.yaml`.

### Three Additional Root Causes Uncovered & Fixed During P0 Verification
6. **Cloud `max_tokens: 4096` starved Gemini 4 thinking tokens (`apps/psionic-code/src/chat/provider.ts:1847`):** Cloud OpenAI requests defaulted to `max_tokens: 4096`, which includes Gemini 4 thinking tokens — terminating Neon mid-reasoning before it could emit `write`/`edit` tool calls. Raised cloud `max_tokens` to **`16384`**.
7. **Unbounded SSE `reader.read()` idle hangs (`apps/psionic-code/src/chat/provider.ts:1899–1960`):** Stalled cloud HTTP/2 streams hung silently for `240s+` until the outer agent timeout fired. Added a linked per-chunk SSE idle watchdog (`65s` cloud / `120s` local) that cleanly triggers L1 truncation retry.
8. **Trailing-slash separate-verifier artifact double-nesting (`packages/agent/src/q/tbench/tbenchRuntime.ts:1188–1230`):** Tasks declaring `artifacts = ["/app/app/"]` (such as `session-window-debug`) triggered `docker cp container:/app/app/ localSlot` -> `localSlot/app/`, which was then copied into `verifyTag:/app/app/` — double-nesting the agent's fixed files at `/app/app/app/` so the official verifier never saw them! Normalized trailing `/` to `/.` and staged `localSlot/.` directly into `dstDirInContainer`.

---

## 2B. P0 Harness Before/After Benchmark Scorecard (`2026-12-15`)

All runs exercised real Colima `fire` (`linux/arm64`) containers and official Terminal-Bench separate verifiers (`tests/test.sh`) on `tb41_dev` tasks:

| Task (`tb41_dev`) | Model & Effort | Pre-P0 Baseline | Post-P0 + Verifier Fix | Measured Delta |
| :--- | :--- | :--- | :--- | :--- |
| **`session-window-debug`** | Cloud **Neon** (`low`) | `0/1` FAIL (`0` edits, silent EOF / `max_tokens: 4096` + verifier double-nesting) | **PASS (`reward = 1.0`, `9/9` = `100%`)** · `5` tools · `130.1s` · `98.3 tok/s` | **`0% -> 100%` (First live TB 4.1 binary PASS)** |
| **`session-window-debug`** | Local **PQ4A** (`auto`) | `0/1` FAIL (`0` edits, `12` read-only calls, `240s` spin) | **`5/9` (`55.6%`)** pytest passed · `38` tools · `18` edits across all 4 modules + `/tmp/selftest.py` | **`0/1 -> 5/9` (`+55.6 pp` criteria, `0` false bash `[MUT]`)** |
| **`production-planning`** `★` | Cloud **Neon** (`low`) | *Blocked by Colima disk exhaustion; prior `IQ2_XS` `0/20`* | **`19/20` (`95.0%`)** (330s) & **`16/20` (`80.0%`)** (290.7s, `121.3 tok/s`, `17` tools) | **`0/20 -> 19/20` (`+95.0 pp` criteria)** |
| **`html-js-filter`** | Local **PQ4A** (`auto`) | `0/2` FAIL (`0` writes, `9,334`-tok prose stall) | `23` tools · `355`-line `/app/filter.py` written on Round 3 + `236`-line `/tmp/test_filter.py` | Eliminated zero-write prose stall (`F6`) |
| **`html-js-filter`** | Cloud **Neon** (`low`) | `0/2` FAIL (`0` writes, `69.8s` silent EOF) | `5` tools · `365`-line `/app/filter.py` + `104`-line `/tmp/test_filter.py` · `107.5s` · `114.2 tok/s` | Eliminated silent SSE EOF (`L1`) |
| **`data-anonymization`** | Cloud **Neon** (`low`) | `0/8` FAIL (`0` writes, `240s` spin + Colima ENOSPC crash) | `10` tools · `449`-line `/app/anon.py` executed in `80.6s` (`90s` bash timeout) + `/tmp/verify_anon.py` · `118.2 tok/s` | Eliminated spin (`F7`), `30s` bash cutoff & ENOSPC (`L0`) |

> **Next High-Leverage Finding from P0:** On `production-planning` (`19/20`), `html-js-filter`, and `data-anonymization`, the agent now cleanly writes and self-tests complete implementations within 2–5 minutes — the remaining gap to `100%` binary `reward = 1` on those tasks is **P2**: adding a structured **Judge Channel-Break self-audit pass** (independent subagent or Nemotron verification judge checking every spec edge case + adversarial XSS/CSV/date constraints before finishing) alongside **P1 `docker-compose.yaml`** support.

---

## 2C. Nemotron-3.5-Decision-8B Container Tactics A/B Evaluation on Local PQ4A (`2026-12-15`)

To test whether our local **NVIDIA-Nemotron-3.5-Decision-8B** (`psionic-decision-serve` Metal `q8_0` on `127.0.0.1:8094`) can measurably improve **local PQ4A** (`local/pq4a`, verified `psionic-surgical-lora/adapter_model.safetensors` + `dflash2 draft_k=7` + `decoder_harness=true` on `127.0.0.1:8093`, **never base Qwen**) on TB 4.1 without violating `LAW-TB-004` (zero prose injection) or `DEAD-TB-001` (heavy heuristic wrappers), we implemented four composable container tactics in `apps/psionic-code/src/systemone/containerTactics.ts` (`ContainerTacticProfile`: `off | phase-effort | verify-repair | full-local | hybrid-delegate`, overrideable via `PSIONIC_TBENCH_NEMOTRON_TACTIC`):

1. **Tactic A (`evaluateContainerPhaseTactic`):** Compact packed `state_sees_no_questions` Nemotron `noul` monitor (`pivot_to_edit`, `edit_thrash`, `needs_full_selftest`, `stuck_needs_boost`) on a 4-round cooldown. Keeps local PQ4A at fast `low` effort by default and grants strictly **one-shot `medium`** boosts only on verified inflections (`edit_thrash`, `stuck_needs_boost >= 0.78`, `errors >= 2`).
2. **Tactic B (`judgeContainerRequirementsDecision`):** Deterministic `<500ms` container evidence snapshot (`python3 -m py_compile` syntax gate + `git diff`/modified code excerpt + latest self-test output) paired with a compact (~2.8 KB) packed Nemotron `verify_judge` (`<= 4` core requirements + `needs_escalate_diagnose`, `20s` timeout) running mid-turn (`>= 12` tools with edits) and pre-finish.
3. **Tactic C (`hybrid-delegate`):** Opt-in Nemotron-gated (`escalateP >= 0.55`) read-only Cloud Neon (`google/gemini-4-neon`, `effort="low"`, `<= 3,000`-char diagnosis prompt) specialist review handed back to local **PQ4A** to execute edits and verify.
4. **Container Isolation & Safety Bypass (`session.ts`):** Skip host `buildTurnBriefing(this.cwd)` when `containerBinding !== null` (prevents host repo pollution in Linux containers) and bypass per-tool host `evaluateToolSafetyDecision` inside disposable `/bench` Docker containers.

### Live A/B Results on `tb41_dev` (`session-window-debug`, Local `local/pq4a` + Live `Nemotron-3.5-Decision-8B`)

| Arm | Tactic Config | Tool Speed & Volume | Nemotron Calls (Total Time) | Official Verifier (`session-window-debug`) | Empirical Finding |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **Baseline (P0)** | `off` (Nemotron OFF, `360s`) | `~50ms` · `38` tools (`18` muts) | `0` (`0s`) | `5/9` (`55.6%`) | P0 local PQ4A baseline. |
| **Falsified Arm 0** | Continuous `next_effort` (`choice: low\|medium\|high`) | `~4.5s` · `12` tools (`0` muts) | `6+` (`~23s`) | Aborted @ `300s` (`0` edits) | **FALSIFIED:** Nemotron rated hard task specs `effort=high` on *every* read round, cutting PQ4A throughput **`-68%`** (`12` vs `38` tools). Never let Nemotron continuously pick `high` effort. |
| **Arm 1A (pre-bypass)** | `full-local` (`360s`, before safety bypass) | `4.5–7.8s` · `23` tools (`5` muts) | `26` (`121.7s`) | **`6/9` (`66.7%`, `+11.1 pp`)** | Uncovered **`121.7s` wasted** on host `evaluateToolSafetyDecision` inside disposable containers; `pivot_to_edit` fired accurately at Tool #6 (`2.16s`). |
| **Arm 1B (pre-bypass, 100% local)** | `hybrid-delegate` (`360s`; Tactic C didn't fire -> 100% local PQ4A) | `4.2–8.0s` · `23` tools (`8` muts) | `19` (`91.2s`) | **`7/9` (`77.8%`, `+22.2 pp`)** | Nemotron `write_selftest` at Tool #16 triggered `/tmp/selftest.py` -> best 100% local PQ4A score (`7/9`, missed only 2 `gc.py` edge cases). |
| **Arm 2A (post-bypass)** | `full-local` (`360s`, safety bypassed, `verify_judge` `20s`) | **`29–104ms`** · `37` tools (`9` muts) | `9` (`41.0s`) | `5/9` (`55.6%`) | Bypassing host safety checks sped up container tools **`~100×`** (`4.5–8s -> 29–64ms`); live `verify_judge` fired mid-turn (`6.14s`) and pre-finish (`8.21s`). |
| **Arm 2B (Tactic C live)** | `hybrid-delegate` (`360s`, `verify_judge` -> Neon diag) | **`34–108ms`** · `23` tools (`7` muts) | `7` (`29.6s`) + `1` Neon diag (`73.2s`) | **`7/9` (`77.8%`, `+22.2 pp`)** | First-ever PQ4A pass on `test_unfired_session_not_reclaimed` (`gc.py`); initial diagnosis was clipped at 3.5 KB (fixed to `7 KB` cap + tighter prompt). |
| **Arm 2C (420s)** | `hybrid-delegate` (`420s`, `7 KB` cap) | **`30–107ms`** · `40` tools (`17` muts) | `8` (`30.1s`) | **`6/9` (`66.7%`, `+11.1 pp`)** | `escalateP=0.50 < 0.55` stayed 100% local; `break_edit_thrash` (`effort=medium`) fired cleanly at Tool #24; PQ4A spent Tools #25–#40 writing 4 redundant `/tmp/*.py` test scripts instead of finishing into pre-finish `verify_judge`. |

### Key Takeaways & Next Tactics to Build
- **Keep (`default: full-local`):** Bypassing `evaluateToolSafetyDecision` inside disposable containers (**`+91–122s/task` reclaimed**), skipping host `buildTurnBriefing` in containers, one-shot `medium` inflection boosts (`pivot_to_edit`, `write_selftest`, `break_edit_thrash`), and compact `verify_judge` (`6.1–8.5s` warm Metal latency).
- **Avoid (`DEAD-TB-009`):** Continuous per-round Nemotron `next_effort` selection (`low|medium|high`) — degrades local PQ4A throughput `-68%` by pinning `effort=high` on hard problem statements.
- **Next Nemotron Tactic (`P2`):** Add a **wrap-up / stop-selftest-thrash signal** when `editedFiles > 0` and the agent has already run `>= 3` passing `/tmp` test scripts so local PQ4A exits into pre-finish `verify_judge` with `60–90s` left on the clock for a targeted repair pass instead of burning the final 2 minutes writing redundant `/tmp/test_*.py` variants.

---

## 3. Complete `tb41_dev` (`24` Tasks) Feasibility Classification

All 24 `tb41_dev` tasks grouped by **current achievability** and **the exact harness optimization required to unlock them**. (`★` marks `tb41_dev_canary8` tasks.)

### Tier 1 — Achievable Now (Unlockable with P0 Harness Fixes Alone: `6 / 24` = `25.0%`)

Self-contained single-container CPU tasks with clear deterministic specs and fast local self-verification. Both **PQ4A** and **Neon/Carbon** already have the coding ability to solve these once P0 transport/loop/spin bugs are fixed.

| Task | Domain | Stack | Verifier Budget | Why It Is Achievable Now | Exact Blocker Observed Today |
| :--- | :--- | :--- | :---: | :--- | :--- |
| **`session-window-debug`** | Software | Python 3.12 (`338` lines across 7 files) | `300s` | Tiny pure-Python state machine with `DESIGN.md` and explicit bug symptoms; trivially unit-testable inside `/app`. | False `bash` `mutated: true` + missing Step-0 briefing & zero-write spin cue (PQ4A); silent SSE EOF drop (Neon). |
| **`html-js-filter`** | Security | Python 3.12 (`bs4`, `lxml`) | `1800s` | Single deliverable `/app/filter.py`; PQ4A at `effort=low` already wrote 304 lines + 3 XSS test suites in 140s. | Prose-plan exit on `effort=auto` (`F6`), silent SSE EOF drop (Neon), and Playwright verifier needing full `verT` budget. |
| **`data-anonymization`** | Software | Ubuntu 24.04 + Python (`pyyaml`) | `7200s` | Clear CLI contract (`/app/anon.py`) driven by a single 197-line `/app/policy.yaml` over 10 CSVs; deterministic self-checking. | Exploratory spin (`13` ad-hoc profiling scripts without writing `/app/anon.py`), plus Colima disk exhaustion during verifier build. |
| **`react-lead-form`** | Software | Node 20 (React + TypeScript) | `900s` | Standard React/TS bug-fix & reconciliation workflow with local typecheck/test feedback inside `/app`. | Round cap (`24`) and lack of automatic build/test error-to-edit repair loop; needs `40+` rounds & `90s` bash timeout for `npm` builds. |
| **`production-planning`** `★` | Operations | Python 3.13 + SQLite/DB gateway (`dbgw.py`) | `120s` | Structured SQL inspection + 5-day constrained production schedule; earlier `IQ2_XS` already reached SQL writeback before hitting a 240s cutoff (`DEAD-TB-007`). | Read-window bloat + round/time budget + needs structured Python solver scripting instead of repeated manual SQL probing. |
| **`interleaved-vigenere`** `★` | Security | Python 3.13 | `900s` | Classical cryptanalysis CLI (`/app/cracker.py`) with statistical IoC / n-gram scoring; self-verifiable on bundled ciphertexts. | Earlier killed at turn 4 by `thinkingCap.ts` (`DEAD-TB-008`); benefits strongly from **Neon/Carbon** subagent for statistical cryptanalysis design + **PQ4A** for fast Python iteration & testing. |

---

### Tier 2 — Not Yet Achievable, High-Leverage Unlock via Core Harness Optimizations (P1–P2: `+11 / 24` -> `17 / 24` = `70.8%`)

Tasks where the agent has the raw capability (or already demonstrated partial passes like `59/60` pytest on `vf2-speedup-networkx`), but **structural harness gaps** (`docker-compose`, context compaction, long-build timeouts, black-box differential testing, or hybrid local+cloud delegation) currently prevent reliable `reward = 1.0` completion.

#### 2A. Multi-Container `docker-compose.yaml` Tasks (`4` CPU Tasks — Blocked on `L3` Compose Support)
| Task | Domain | Compose Services | Why Unlockable | Harness Optimization Required |
| :--- | :--- | :--- | :--- | :--- |
| **`payments-pipeline-fix`** `★` | Software | `seeder` + `main` + `kafka` + `customer` | Clear worker startup latency & exactly-once overdraft notification bug (`<5s` during rolling respawns). | **`docker compose up -d`** lifecycle in `tbenchRuntime.ts`, service log inspection tool (`container_logs`), and compose-aware separate verifier snapshot. |
| **`nextjs-performance`** | Software | `main` + `warehouse-api` | Concrete Next.js profiling & optimization while preserving routes and `data-testid` attributes. | `docker compose` orchestration + background dev/prod server process management + HTTP/Playwright latency benchmarking loop. |
| **`heat-pump-warranty`** | Operations | `main` + `6` HTTP services (`warranty-portal`, `asset-ledger`, `document-vault`, `returns-ledger`, `compliance-ledger`, `warranty-inbox`) | Deterministic rules in `/app/packet` + REST API queries -> CSV decisions. Very high pass probability once services actually boot! | `docker compose` runtime + service healthcheck wait before Turn 1 + scripted batch HTTP verification (not one-by-one `curl`). |
| **`intrastat-meldung`** | Operations | `main` + `odoo` + `compliance-hub` + `idev` + `services` + `dms` | SOP-driven month-end filing workflow in `/shared/sop/` across local APIs. | `docker compose` runtime + mid-turn context compaction (SOP + multi-service payloads exceed small KV windows) + structured checklist state tracking. |

#### 2B. Single-Container Deep Engineering / Performance / Reverse-Engineering Tasks (`7` Tasks)
| Task | Domain | Stack | Evidence / Challenge | Harness Optimization Required |
| :--- | :--- | :--- | :--- | :--- |
| **`vf2-speedup-networkx`** `★` | Software | Ubuntu 24.04 + Rust/C++ (`fast_networkx`) | **Already hit `59/60` pytest on `IQ2_XS` (`DEAD-TB-006`/`007`)!** Only needs full `DiGraph`/edge-case parity + Rust/C++ speedup over NetworkX. | Raise round cap (`60+`), raise default bash timeout (`120s` for `cargo`/`g++`), auto-compact build logs, and delegate tricky VF2++ `DiGraph` invariants to `agent(model="neon", effort="high")`. |
| **`rs-archive-clone`** | Software | Ubuntu 24.04 + reference binary | Black-box differential cloning of `/app/artifacts/archive-tool` across valid & invalid inputs. | Structured differential fuzzer/harness workflow (write a corpus comparator script early rather than ad-hoc manual probes) + `60+` rounds + compaction. |
| **`vllm-deepseek-streaming`** `★` | ML | `vllm/vllm-openai-cpu:v0.21.0` | Large vLLM codebase (`731K` prompt tokens in `DEAD-TB-007` when `read` wasn't paginated); streaming reasoning/tool-call parser bug. | Strict `250`-line / `16 KB` `read` pagination + `grep`-first Step-0 locator + query-aware mid-turn compaction + targeted pytest reproduction loop. |
| **`gsea-proteomics`** `★` | Science | Ubuntu 22.04 + Python/R (`xlsx` proteomics) | Multi-stage bioinformatics pipeline (Excel parsing, differential expression, GSEA ranking). Previously distracted by `webfetch` (`DEAD-TB-006`). | Strip external `webfetch`/`websearch` on self-contained containers + Step-0 schema/column summary of `/app/data/*.xlsx` + hybrid `neon` math/stats verification subagent. |
| **`vba-userform-port`** | Software | Python + Node/Web + DB (`/shared/legacy_app/` -> `/workspace/generated_app/`) | Large multi-file VBA project port preserving UI forms, workbook logic, and sheet CSV state. | Parallel subagent fan-out (`explore` for VBA modules/forms + `general` for backend/frontend) + mid-turn compaction + headless server self-test. |
| **`ks-solver-cpp`** | Science | Ubuntu 24.04 + C++ (`g++`/`cmake`) | 4th-order Kuramoto-Sivashinsky PDE on the unit disk against a public C++ oracle header (`u_t + u u_x + \Delta u + \Delta^2 u = f`). | High-effort `neon` / `carbon` subagent for spectral/polar discretization math (`r=0` pole regularity + IMEX/ETDRK4 stability) + PQ4A fast C++ compile/convergence benchmark loop (`180–300s` bash timeout). |
| **`freecad-impeller`** `★` | Hardware | Micromamba + FreeCAD Python | Parametric CAD script (`/app/answer.py` generating `num_blades=12` & `6` `.FCStd` files); earlier `IQ2_XS` made `13` clean edits (`DEAD-TB-006`). | FreeCAD headless geometry assertions (volume, bounding box, solid validity, blade count, non-self-intersection) + optional rendered orthographic PNG inspection via vision subagent. |

---

### Tier 3 — Unlockable with Multimodal Vision & GUI Tools (P3: `+3 / 24` -> `20 / 24` = `83.3%`)

These tasks are **impossible for a text-only terminal harness** regardless of reasoning strength, because the primary specification lives inside a PNG image or live VNC desktop.

| Task | Domain | Visual / GUI Requirement | Harness Optimization Required |
| :--- | :--- | :--- | :--- |
| **`freecad-platform-drawing`** | Hardware | `/app/e0fe7718e6.png` engineering drawing is the **sole source of geometry** (no written dimensions). | Add container `read_image(path)` tool that base64-encodes PNGs into OpenAI-compatible multimodal `image_url` blocks routed to **Gemini 4 Neon/Carbon** (vision-capable), plus render-and-compare FreeCAD views. |
| **`layout-config-recreation`** `★` | Media | Reverse-engineer `/app/data/layout.png` poster + PNG component library into `/app/output/config.json` (Playwright container). | Add `read_image` + programmatic OpenCV/PIL template-matching & SSIM pixel-diff loop (render candidate via Playwright -> compute per-region pixel diff -> inspect diff image -> refine coordinates). |
| **`legacy-utility-triage`** | Operations | Operate a live workstation GUI over VNC at `legacy-workstation:5900` (`docker-compose` + GUI). | Combine `docker compose` support (P1) with a lightweight container VNC/X11 tool (`vnc_screenshot` + `vnc_click`/`vnc_type`/`vnc_key` using `xdotool`/`vncdotool`) driven by multimodal Neon/Carbon. |

---

### Tier 4 — Deep Specialist Domain / Dedicated GPU Frontier (P4: `+4 / 24` -> `24 / 24`)

High-ceiling tasks requiring either dedicated CUDA hardware or deep specialist domain/firmware tooling.

| Task | Domain | Core Bottleneck | Long-Term Optimization Path |
| :--- | :--- | :--- | :--- |
| **`math-eval-grader`** | ML | Requires `gpus = 1` (`16 GB` RAM, PyTorch CUDA 12.1, `Qwen2.5-Math-1.5B` inference + PDF answer-key parsing). Cannot run on Apple Silicon Colima. | Remote GPU host routing (`DOCKER_HOST=ssh://coderos-4080` or GCP Cloud GPU tunnel per `docs/agent-q/CLOUD_GPU_TUNNEL_SPEC.md`) + `pdftotext`/vision PDF extraction. |
| **`uefi-bootkit`** | Security | QEMU/OVMF virtual machine (`16 GB` RAM) startup forensics and minimal surgical firmware/ESP cleanup without breaking boot. | Long-running background QEMU/serial-console tool + binary/PE/UEFI inspection utilities + snapshot/rollback before modifying disk images. |
| **`glycan-ms2-elucidation`** | Science | High-resolution negative-ion LC-MS/MS IgG N-glycan structural elucidation (monoisotopic masses, cross-ring cleavage ions). | High-effort `carbon`/`neon` scientific reasoning + Python exact-mass combinatorial enumeration script inside `/app` (no guessing masses in prose). |
| **`roy-polymorph-cn`** | Science | 12 ROY polymorph SCXRD `.mol` geometries -> conformational torsion / nitrile `C≡N` wavenumber modeling. | High-effort `carbon`/`neon` computational chemistry planning + Python RDKit/SciPy/quantum-chemistry feature regression scripts. |

---

## 4. Prioritized Harness Optimization Roadmap to Beat TB 4.1

Every item below maps to an orthogonal architectural layer (`L0`–`L5`), respects **`LAW-TB-001`–`007`**, and explicitly avoids known anti-patterns (**`DEAD-TB-001`** heavy heuristic wrappers, **`DEAD-TB-002`** giant prose KBs, **`DEAD-TB-003`** crude `FireLoop` halts, **`DEAD-TB-004`** advisory sidecar prose).

### Priority 0 (`P0` — **SHIPPED** `2026-12-15`; Lifted `session-window-debug` to `9/9 PASS`, PQ4A to `5/9`, `production-planning` to `19/20`)

1. **`L1` Detect & Recover Unexpected SSE EOF (`apps/psionic-code/src/chat/provider.ts`):**
   - Track `sawDone` (`[DONE]` or non-null `finish_reason`) on every streaming round.
   - If the HTTP stream closes without `sawDone` and with `fullText.length === 0 && collectedToolCalls.length === 0`, emit a typed retryable `StreamTruncatedError` (never a silent `Done`!), and auto-retry up to `2` times with exponential backoff in `session.ts` (`LAW-TB-007`).
   - Also keep cloud gateway streams alive / split long reasoning rounds cleanly so 30–60s proxy idle timeouts never drop an active Neon/Carbon solve.
2. **`L1/L3` Zero-Write Prose-Plan Continuation & Read-Only Spin Controller (`apps/psionic-code/src/chat/session.ts`, `containerTools.ts`):**
   - **Fix `containerTools.ts:634`:** Classify container `bash` commands (or track `/app` mtime/hash delta) so read-only shell probes (`ls`, `find`, `cat`, `head`, `git status`, `python3 -c` without file writes) return `mutated: false`. This restores read deduplication immediately and gives exact file-mutation counts!
   - **Zero-write continuation:** While `containerBinding !== null`, if a model finishes a round with `toolCalls.length === 0` and `containerWriteCount === 0` (like PQ4A's 9,334-token plan on `html-js-filter`), automatically continue with a terse deterministic cue (`"No files have been written yet — implement the fix with write/edit and run a self-test now."`, max 2 auto-resumes).
   - **Read-only spin checkpoint:** After `8` consecutive container rounds with `0` file writes (or at `35%` and `72%` of the session deadline), inject a compact one-line container clock & write-budget telemetry cue (`DEAD-TB-006`).
3. **`L2` Deterministic `<250ms` Step-0 Container Briefing (`apps/psionic-code/src/chat/tbench.ts`):**
   - Immediately after `startTBenchTaskContainer`, run **one** fast read-only container snapshot (`find /app -maxdepth 3`, file sizes/line counts, `python3 --version` / `node --version` / `cargo --version`, installed packages, and inline any files when total `/app` source is `<= 400` lines, like `session-window-debug`!).
   - Explicitly state in the `[Active Terminal-Bench Container]` block that `/tests` does not exist inside the live container (stopping wasted `find / -name "*test*"` rounds!).
   - Keep `Snapshot B` prefix immutable across turns (`LAW-TB-002`) by placing Step-0 strictly in the Turn-1 user prompt.
4. **`L3` Raise Container Tool Budgets & Strip External Web Distractions:**
   - Raise `effectiveMaxRounds` for container-bound sessions from `24` to **`60`** (configurable via `--max-rounds`).
   - Raise `DEFAULT_BASH_TIMEOUT_MS` in `containerTools.ts` from `30_000` to **`90_000`** (`MAX_BASH_TIMEOUT_MS` -> **`300_000`**), and enforce `DEBIAN_FRONTEND=noninteractive` + `CI=1` + `GIT_TERMINAL_PROMPT=0` on every `docker exec` (`DEAD-TB-008`).
   - Strip external `web_fetch` on self-contained `/bench` containers (`DEAD-TB-006`).
   - Set container-bound PQ4A `auto` reasoning effort to default **`low`** on exploration/read rounds, escalating to **`medium`/`high`** only when writing complex logic or after a failed self-test (`resolveRoundReasoningEffort`).

### Priority 1 (`P1` — Multi-Container Compose & Context Scale; Unlocks `+8` Tasks)

5. **`L3` First-Class `docker-compose.yaml` Support in `tbenchRuntime.ts`:**
   - Detect `environment/docker-compose.yaml` (or `.yml`) in `packages/agent/src/q/tbench/tbenchRuntime.ts` (unlocks `5/24` dev tasks: `payments-pipeline-fix`, `nextjs-performance`, `heat-pump-warranty`, `intrastat-meldung`, `legacy-utility-triage`).
   - Bring up the stack with an isolated project name (`docker compose -p oa-tb-<slug>-<id> up -d --build`), wait for service healthchecks, bind `containerTools.ts` to the `main` service container, expose a read-only `container_logs(service, tail)` tool, and tear down cleanly with `docker compose down -v --remove-orphans` on `/bench stop`.
6. **`L2` Automatic Mid-Turn Context Compaction & Bounded Read Pagination:**
   - Enforce a strict `250`-line / `16 KB` default window on `runContainerRead` when `limit` is omitted (`DEAD-TB-007`), plus spill oversized `bash` outputs (`> 12 KB`) to `/tmp/oa-out-N.log` with head+tail previews so `vllm-deepseek-streaming` and `intrastat-meldung` never blow KV cache (`LAW-TB-007`).
   - Wire automatic mid-turn compaction in `ChatSession.streamMultiStepTurn` whenever estimated turn tokens exceed `65%` of the active model's context window (preserving the Turn-1 task instruction, edited file list, and latest failing test output while summarizing stale read outputs).
7. **`L0` Colima / Docker Disk Hygiene & Image Pre-Warming:**
   - Before building a task or separate verifier image in `tbenchRuntime.ts`, check available daemon disk space; if low, prune dangling builder layers and old `oa-tbench/*` verifier images automatically so `data-anonymization`-style `no space left on device` infra failures never happen mid-run (`LAW-TB-006`).

### Priority 2 (`P2` — Hybrid Local PQ4A + Cloud Neon/Carbon Orchestration & Long-Process Tools; Unlocks `+3–5` Tasks)

8. **`L4` Asymmetric Local+Cloud Delegation Pattern (Psionic Code's Differentiator):**
   - **Fast local PQ4A (`~80 tok/s`, `$0`)** drives file inspection, rapid edits, compilation, test execution, and differential fuzzing inside `/app`.
   - **Targeted Cloud `Neon` / `Carbon` subagents (`agent(subagent_type="plan", model="neon", reasoning_effort="high")`)** are invoked selectively for high-leverage bottlenecks where a 35B local model stalls:
     - Algorithmic / mathematical derivations (`ks-solver-cpp` polar PDE discretization, `interleaved-vigenere` statistical scoring, `vf2-speedup-networkx` `DiGraph` isomorphism invariants, `glycan-ms2-elucidation` exact-mass logic).
     - Independent code review / edge-case audit before final verification ("Judge Channel-Break", `LAW-TB-007`) — handing the exact diff and self-test output to a fresh subagent to catch subtle spec mismatches.
   - Respect **`DEAD-TB-001`**: never run blind outer-loop retries or escalate on every turn; delegate only at structured decision points (initial complex design, 2+ consecutive test failures, or pre-final edge-case audit).
9. **`L3` Container Background Process Tool (`bash_bg` / `bash_poll` / `bash_stop`):**
   - Required for long-running dev servers (`nextjs-performance`, `vba-userform-port`), Kafka/worker respawn tests (`payments-pipeline-fix`), and QEMU VM boot logs (`uefi-bootkit`).
10. **`L5` Predict-Before-Verify Self-Test Discipline (`LAW-TB-005`):**
    - Prompt and nudge container-bound sessions to write a **reusable self-test script** (`/tmp/verify_local.py` or `pytest`) early — testing every explicit requirement and edge case from `instruction.md` before finishing — rather than running 15 one-off `python3 -c` snippets. Clean up temporary `/tmp` scripts (never pollute `/app` with stray files!).

### Priority 3 (`P3` — Multimodal Vision & VNC; Unlocks `+3` Tasks -> `83.3%`)

11. **`L3/L1` Container Multimodal Image Inspection (`read_image`):**
    - Add a `read_image(path)` workspace/container tool that reads PNG/JPG files via `docker exec cat`, resizes if needed, and attaches them as multimodal `image_url` content parts for vision-capable models (**Gemini 4 Neon/Carbon**).
    - Directly unlocks `freecad-platform-drawing` (reading `/app/e0fe7718e6.png`), `layout-config-recreation` (visual diff against `/app/data/layout.png`), and improves `freecad-impeller` via rendered CAD views.
12. **`L3` VNC Workstation Bridge (`legacy-utility-triage`):**
    - Add an opt-in VNC/X11 action helper (capture frame -> multimodal `read_image` -> send pointer/key events to `legacy-workstation:5900`) when a compose task exposes port `5900`.

### Priority 4 (`P4` — Remote CUDA GPU Tunnel & Specialist Scientific Runs; Unlocks Remaining `4` Tasks)

13. **`L0` Remote GPU Host Routing for `gpus = 1` Tasks:**
    - Allow `/bench --docker-host ssh://coderos-4080` (or auto-route when `task.toml` specifies `gpus >= 1`) so `math-eval-grader` runs on a CUDA-capable host while keeping Psionic Code's TUI local.

---

## 5. Scientific Hillclimbing & Verification Loop

Follow [`evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../../../evals/terminal-bench/TERMINAL_BENCH_HILLCLIMBING_SPEC.md) for every harness change so improvements generalize to blind tasks rather than overfitting `tb41_dev`:

1. **Rung 0 (CPU-only, `< 45s`):** Unit tests (`apps/psionic-code/tests/tbench.test.ts`, `packages/agent/tests/tbench-catalog-and-runtime.test.ts`), SSE truncation replay tests, and zero task-slug hardcoding checks.
2. **Rung 1 — Fast Tier-1 + Canary Smoke (`session-window-debug`, `html-js-filter`, `data-anonymization`, then `tb41_dev_canary8` `8 × 1` @ `420s–600s`):**
   - Verify **P0** turns `session-window-debug`, `html-js-filter`, and `data-anonymization` from `0/3` to **`3/3` PASS (`reward = 1.0`)** on both local PQ4A and Cloud Neon before touching P1!
3. **Rung 2 — Full `tb41_dev` (`23` CPU tasks + `1` GPU-routed) + `tb2_anchor12_dev` (`12` tasks):**
   - Measure `Pass@1`, mean rounds, mean `T_agent`, `promptTokens`, and leave-one-out feature ablations; append every run (wins and rolled-back negatives) to `evals/terminal-bench/baselines/experiment_ledger.jsonl` and distill `LAW-TB-*` / `DEAD-TB-*` entries into `evals/terminal-bench/lessons/tbench-lessons-log.md`.
4. **Rung 3 — Blind Promotion Gate (`tb41_confirm`, `15 × 3` paired `ABBA`, `--blind`):**
   - Only promote harness changes that pass blind McNemar / bootstrap gates without ever inspecting `tb41_confirm` or `tb41_vault` task contents.
