# Agent Q Terminal-Bench Empirical Lessons & Falsified Hypotheses Log

**Companion Spec:** [`../TERMINAL_BENCH_HILLCLIMBING_SPEC.md`](../TERMINAL_BENCH_HILLCLIMBING_SPEC.md)  
**Experiment Ledger:** [`../baselines/experiment_ledger.jsonl`](../baselines/experiment_ledger.jsonl)  
**Rule:** Every `promoted` Rung 3 experiment adds or refines a **`LAW-TB-XXX`** entry; every `rolled_back` experiment adds a **`DEAD-TB-XXX`** entry so parallel and future agents never repeat falsified dead ends.

---

## 1. Confirmed Generalizable Laws (`LAW-TB-*`)

### `LAW-TB-001` — Deterministic Step-0 Environment & Repo Briefing Beats Exploratory Shell Turns
- **Layer:** `L3` (`q.probe.step-zero` + `olmicroCurator.ts`)
- **Evidence:** Coder One TB dev study (`9d7f081dc0`, `24/24` pass, `-61%` cost, `-37%` `T_agent`), Frozen `#10356` unseen TB validation (`0.58×` cost, 95% CI `0.48–0.66`, `18/18` parity), and Agent Q Phase Q6.6 25-task Docker paired A/B (`ff532cac13`, `25/25` pass, mean turns **`6.16 -> 2.08`**, `-48.0%` decode tokens).
- **Mechanism:** Running bounded `< 250 ms` parallel read-only probes before Token 1 and curating chunks deterministically in `Operation` + `Judgment` code eliminates blind Turn 1–3 exploratory shell round-trips while freezing a clean `Epoch 0` prefix.
- **Boundary Condition:** On tiny files (`<= 40` lines) or trivial 1-turn prompts, Step-0 must not duplicate full file contents already in prompt context (`6ca3541d03`, Q3 calibrated `Olmicro` scorer: `14.09 s -> 13.29 s`).

### `LAW-TB-002` — Bounded Thinking Cap + Constrained XML `<tool_call>` DFA Eliminates Reasoning Timeouts
- **Layer:** `L1` (`thinkingCap.ts` + `qwen4ToolDfa.ts` + `agentQProviderPlugin.ts`)
- **Evidence:** Phase Q1 receipt (`37816b0f1c`, `Pass@1` `2/3 -> 3/3`, solving `p_sp_01` in `81.48 s` vs `90.22 s` Q0 timeout; `0` malformed tool calls).
- **Mechanism:** Uncapped `<think>` generation on `35B` MoE models frequently burns `3,000–8,000` tokens restating stack traces before emitting a single probe. Sampler-enforced thinking budgets (`512 -> 256 -> 128` phase cap) paired with Ch 53 XML `<tool_call>` GBNF/DFA force early empirical contact with the container while guaranteeing `100%` parseable tool invocations.
- **Boundary Condition:** Never set thinking budget to `0` (`ac3ee05901` zero-reasoning postmortem: `0/24` TB4 held-out when reasoning tokens were accidentally suppressed completely).

### `LAW-TB-003` — Preserve Intra-Epoch `Snapshot B` Prefix Immutability; Recompile Only at Epoch Checkpoints
- **Layer:** `L1 + L3` (`symbolicLedger.ts` + `psionic-qwen4-serve` `GDN + QSA` cache)
- **Evidence:** Phase Q1/Q6/Q7 receipts (`86.3 ms` Turn-2 `Snapshot B` TTFT, `12.4×` warm SSE speedup, `0` intra-epoch invalidations; Axis 6 OOD `60% -> 100%` `+40.0 pp` stateful `QSymbolicStateLedger`).
- **Mechanism:** On `Qwen4-35B-A3B` (`GDN` recurrent state + `QSA` KV pages), mutating any mid-prefix token forces an $O(N_{\text{tail}} - i)$ re-prefill. Keep prefixes `100%` append-only inside an epoch, and pay one amortized `pp4096` re-prefill *only* at landmark lock, hypothesis falsification, or `0.75` context pressure—rebuilding from typed `QSymbolicStateLedger` rather than lossy prose summaries.

### `LAW-TB-004` — Offload Exact Arithmetic, Offset & Config Invariants to `binary64` Class-E / Native Tools
- **Layer:** `L2` (`runtime/agent/q_exec_wave3.coax`, `qwen4-serve.c` `9b990411` Seam-2 `<exec_call>`)
- **Evidence:** W3.1/W3.2 Exactness Laws (`0.0%` neural weight simulation vs `100.0%` `48/48` hybrid Class-E routing) and Phase Q3/Q6.4 (`13/13` `exec-vm-v1` `safetensors` cores, `100%` Ch 234 bit-exact replay).
- **Mechanism:** Neural weights cannot reliably simulate exact multi-step symbolic execution, regex NFA edge cases, or hunk line-offset arithmetic. Routing exact checks to Seam-2 `<exec_call>` or deterministic Coax `Operation` tools eliminates off-by-one verifier failures with zero KV invalidation.

### `LAW-TB-005` — Predict-Before-Verify + Normalized Dead-End Blocking Stops Thrash Loops Without `FireLoop`
- **Layer:** `L3 + L5` (`stepZeroAndGuards.ts` + `q_authority.coax` `q_auth_reversibility_landmark_gate`)
- **Evidence:** `#14373` (`FireLoop` removal) + `#14378` / `#14381` (`6.16 -> 2.08` mean turns, `100%` calibration).
- **Mechanism:** Requiring an explicit `expectedExit` / `expectedSignalSubstring` on verification commands converts every failed test run into a structured counterexample in `falsifiedDeadEnds`, allowing deterministic `Controller` code to block repeated falsified command/patch signatures and require a distinguishing read-only probe when $\ge 2$ hypotheses remain live.

### `LAW-TB-006` — Wire-Level Request Auditing & Pre-Warmed Container Images Are Mandatory Before Any Sweep
- **Layer:** Measurement Physics (`§3.1–3.3`)
- **Evidence:** Era 2 `#6310` (`57/89` serving fallback outage), Era 4 `ac3ee05901` (strict schema suppressing reasoning tokens), and Episode 287 (`273 s` `T_setup` vs `52 s` `T_agent`).
- **Mechanism:** Always verify `request-dump-sample.json` on Turn 1–2, pre-build task Docker images on CPU slots prior to acquiring the GPU lock, and separate `Infra Faults` / `skipped_gpu_required` from `agent_failure`.

### `LAW-TB-007` — Truncated Tool-Call Recovery & Sequential Spill Paths Prevent Long-Output Mid-Run Crashes
- **Layer:** `L1 + L3` (`c281756a5b`, `50a51ed2e7` `#14375`, `ff532cac13` `#14380`)
- **Evidence:** Shipped pre-Q1/Q6 reliability fixes (`v1.0.0-rc11`).
- **Mechanism:** Surfacing mid-stream SSE cutoffs explicitly, recovering truncated `write` tool payloads, spilling oversized tool outputs to short sequential filenames, and enforcing Judge Channel-Break in `GoalVerifier` prevent silent corruption on multi-file synthesis tasks.

### `LAW-TB-008` — Step-0 Read-Only Workspace Snapshot + Runtime/Pkg Inventory + Budget-Aware Effort Pacing + 72% Zero-Write Checkpoint Shifts the Local Pareto Frontier Up & Left
- **Layer:** `L2 + L3` (`apps/psionic-code/src/chat/{tbench.ts,sessionTypes.ts,turnLoop.ts,turnSystemOne.ts}`)
- **Evidence:** `2026-12-18` (`tb2_anchor6_fast`, local M5 Max Metal `qwen4-35b-a3b` Q4_K_M + dflash2, `18/18` active trials, `0` infra faults):
  - `qwen4-35b-a3b (off, 90s)`: Pass@1 **50.0% -> 66.7%** (+16.7 pp, 1 rescue / 0 regressions), cost/solved **\$0.0453 -> \$0.0352** (-22%), cache hit **93.0%**, `L(π)` **504,979 -> 338,503** (-33%).
  - `qwen4-35b-a3b (low, 90s)`: Pass@1 **33.3% -> 83.3%** (+50.0 pp, **5/6 PASS**, 3 rescues / 0 regressions), cost/task **\$0.0325 -> \$0.0282** (-13%), cost/solved **\$0.0974 -> \$0.0338** (-65%), `L(π)` **673,811 -> 172,863** (-74%).
  - `qwen4-35b-a3b (medium, 150s)`: Pass@1 **33.3% -> 66.7%** (+33.3 pp, 2 rescues / 0 regressions), cost/task **\$0.0606 -> \$0.0477** (-21%), `T_agent` **145.5s -> 114.4s**.
- **Mechanism:** Snapshot small initial container workspace files read-only into `/tmp/.oa-step0-backup` during Step-0 briefing (preventing Round-1 destructive mutations from erasing raw binary/WAL inputs), enumerate CLI tools + Python packages upfront (`--no-install-recommends` + lightweight-package discipline), pace `resolveRoundReasoningEffort` with `elapsedFraction` (no late escalation past 40%, downshift heavy effort to `low` past 65%, keep explicit `off` strictly `off`), and emit an urgent 72%-budget zero-write checkpoint to break read-only probe loops before timeout.

### `LAW-TB-009` — Ephemeral Crafted-Context Agents (`Zeratul`) Require Structured Envelope Parsing + `Zealot-MetaAttn` Recent-Stdout Ring Buffering Under `< 4K` Tokens
- **Date & Commit:** `2026-12-24` (`exp-20261224-zeratul-l1-smoke3`, base `1a98f4c4c1`)
- **Layer & Surface:** `L3` (`packages/agent/src/psionic-engine/zeratul/{workingMemory,contextCompiler,controller,index}.ts`)
- **Split & Paired Scorecard:** `tb2_zeratul_smoke3` (`3 x 1` @ `180s`, `$0.00` API): `Pass@1` **`0.0% -> 100.0%`** (`0/3 -> 3/3`, `4/20 -> 20/20` criteria, `rescues=3, regressions=0, McNemar p=0.125`), `Turns` **`24.00 -> 14.00`** (`-41.7%`), `promptTokens` **`316,532 -> 219,045`** (`-30.8%`), `L(pi)` **`1,016,592 -> 16,559`** (`hardwareTier=m5max-128gb-metal4-pq4a-v35-dflash2-zealot-v2`)
- **Causal Mechanism / Why It Succeeded:** `first_bad_seq = 1` autopsy of `Zeratul v0` (`1a98f4c4c1`) exposed two coupled crafted-context pathologies: (1) `extractGoalSpecFromPrompt` sliced `clean.slice(0, 1_200)`, dropping 100% of `Task Instruction:` and `[Step-0 Container Snapshot]` whenever a container/environment header preceded the task body (`F1_PREMISE_DRIFT`), and (2) `ingestToolRoundEffect` ran `Zealot-MetaAttn` (`pruneToolOutputWithRlmEffect`) on `bash` stdout and discarded `pruned.prunedText` whenever `exitCode === 0` and `!isVerificationShellCommand(command)`, leaving `PQ4A` blind to exploratory/forensic command outputs (`F5_EPOCH_MEMORY_LOSS`). Parsing `Task Instruction:` + `[Step-0 Container Snapshot]` (pre-recalling `=== INLINE_SOURCE ===` files into Working Memory on Round 0) and retaining the last 3–4 `MetaAttn`-compacted tool outputs in `[RecentToolOutputs]` under the strict `< 4K` token ceiling flipped all 3 `Smoke-3` tasks (`db-wal-recovery` `0/7 -> 7/7`, `git-leak-recovery` `4/5 -> 5/5`, `nginx-request-logging` `0/8 -> 8/8`) at `$0.00` API spend.
- **Rule for Subsequent Agents:** Never truncate structured prompt envelopes blindly at character `1,200`, and never drop `exitCode === 0` `bash`/`grep`/`glob`/`list` stdout in non-append-only crafted-context loops—retain a bounded `Zealot-MetaAttn`-compacted ring buffer in Working Memory.

### `LAW-TB-010` — Crafted-Context `EditEpoch`/`VerifyEpoch` Must Track Shell Mutations & Empirical Checks and Suppress `DEAD-TB-009` High-Effort Loop Escalation
- **Date & Commit:** `2026-12-24` (`exp-20261224-zeratul-l2-smoke3`, base `dc69b83f09`)
- **Layer & Surface:** `L2 + L3` (`packages/agent/src/psionic-engine/zeratul/{workingMemory,contextCompiler,controller,systemOneClient}.ts`, `packages/agent/src/sidecars/zeratulZealotStack.ts`, `apps/psionic-code/src/chat/turn/sessionTurnDriver.ts`)
- **Split & Paired Scorecard:** `tb2_zeratul_smoke3` (`3 x 1` @ `180s`, `$0.00` API): `Pass@1` **`100.0% -> 100.0%`** (`3/3`, `20/20` criteria), `Turns` **`14.00 -> 6.67`** (`-52.4%`), `promptTokens` **`219,045 -> 98,233`** (`-55.2%` — **`3.26×` fewer prompt tokens than `agy v1.6.4 + Helium`'s `320,119`**), `decodeTokens` **`22,686 -> 7,547`** (`-66.7%`), `T_agent` **`180.65s -> 57.96s`** (`3.12×` faster, `541.9s -> 173.9s` serial), `L(pi)` **`16,559 -> 5,313`** (`hardwareTier=m5max-128gb-metal4-pq4a-v35-dflash2-zealot-v2`)
- **Causal Mechanism / Why It Succeeded:** Under Lever #1 (`dc69b83f09`), `Zeratul` solved all 3 `Smoke-3` tasks by rounds `3–10` (`22s–45s`) yet spun to the `180s` cap because: (1) `ZeratulWorkingMemory` only bumped `editEpoch` on `edit`/`write` and `verifyEpoch` on `vitest`/`pytest`/`tsc`, leaving `EditEpoch: 0 · VerifyEpoch: 0` when tasks mutated `/app` via `bash` (`sqlite3`, `git filter-branch`, `cat > /etc/nginx/...`) and verified via `curl`/`git fsck`/`python3 -c`; (2) `pendingVerifyDirective` was not cleared on `bash` rounds; and (3) duplicate `bash` probes triggered `sessionToolBatchProcessor.ts` `loopBreakEffortOverride = "high"` (`DEAD-TB-009`: `70s` single-round `<think>` stall) while writing the duplicate warning only to `turnMessages` (invisible to `zeratul-crafted`). Tracking shell mutations + post-mutation empirical checks in `EditEpoch`/`VerifyEpoch`, coalescing duplicate commands in `RecentToolOutputs` with an explicit `[CompletionSignal]` inside crafted context, and disabling `loopBreakEffortOverride = "high"` in `zeratul-crafted` cut serial wall time `3.12×` and prompt tokens `2.23×` with `20/20` criteria intact.
- **Rule for Subsequent Agents:** In `zeratul-crafted` mode (`turnMessages` bypassed), every controller/loop-breaker signal MUST be compiled into `ZeratulWorkingMemory`, `EditEpoch`/`VerifyEpoch` must recognize shell mutations and empirical CLI checks, and `loopBreakEffortOverride = "high"` must stay disabled.

### `LAW-TB-011` — `< 8K` Crafted Context With Prefix-Stable Hashline `RecalledFileSlices` Ahead of Command-Aware `MetaAttn` Eliminates Multi-File Keyhole Eviction and Unlocks `46%–63%` Prefix Cache Hits
- **Date & Commit:** `2026-12-24` (`exp-20261224-zeratul-l3v2-cluster1a` + `exp-20261224-zeratul-l3v2-cluster1b-smoke3`, base `adcf2c58e3`)
- **Layer & Surface:** `L3` (`packages/agent/src/psionic-engine/zeratul/{workingMemory,rlmRuntime,contextCompiler,controller,systemOneClient,turnLoopHooks,index}.ts`, `apps/psionic-code/src/chat/turn/sessionTurnDriver.ts`)
- **Split & Paired Scorecard:**
  - `tb2_zeratul_cluster1_a` (`4 x 1` @ `420s`, `$0.00` API): `Pass@1` **`0.0% -> 25.0%`** (`portfolio-optimization` `1/4 -> 4/4` PASS in `7` tool calls, `58.7K` prompt tok — `4.0×` fewer tokens than `agy v1.6.4 + Helium`'s `237K`), `Turns` **`24.25 -> 14.00`** (`-42.3%`), `L(pi)` **`1,024,778 -> 774,719`**.
  - `tb2_zeratul_l3v2_verify` (`Smoke-3` + `2` hard tasks): `Smoke-3` **`3/3` (`100%`)**, `db-wal-recovery` **`323.5s -> 25.9s` (`12.5×` faster, `30.8K` tok)**, G1/G2 prefix cache hit rate **`0.0% -> 46.25%` (`63.1%` on `db-wal-recovery`)**.
- **Causal Mechanism / Why It Succeeded:** Four coupled bugs broke multi-file container tasks under `Zeratul L2`: (1) `pruneLogChunkEffect` applied compiler-error filtering (`keep first 2 + last 4 + error/stack lines`) to `exit=0` inspection commands (`cat`, `strings`, `dd`, `python3`), deleting non-error data lines; (2) `[File unchanged since last read...]` and batch `read({ paths })` clobbered or bypassed `ZeratulWorkingMemory.fileCache`; (3) placing `RecentToolOutputs` ahead of `RecalledFileSlices` under a `3,950`-token cap starved multi-file slices (`DEAD-TB-010`); and (4) `sessionTurnDriver` passed macOS `hostMirrorDir` instead of `/app` as `Workspace:`. Expanding the crafted ceiling to `7,200` tokens (`< 8K`), placing SHA-256-deduped Hashline `RecalledFileSlices` ahead of `RecentToolOutputs`, preserving `exit=0` inspection stdout verbatim, and passing container `displayCwd` rescued `portfolio-optimization` in 1 write pass while making the upper prompt prefix cache-stable across rounds (`46.2%` G1/G2 cache hit).
- **Rule for Subsequent Agents:** Keep `RecalledFileSlices` (Hashline-formatted, SHA-256-deduped) ahead of volatile `RecentToolOutputs` within a `7.2K` (`< 8K`) crafted ceiling, and restrict `Zealot-MetaAttn` error-log line pruning strictly to noisy compiler/installer/test commands or non-zero exits.

### `LAW-TB-012` — `Zealot-Verify` Raw-JSON Spill / Prose-Intent / Zero-Edit Stop Guards + `StallWatchdog` Crafted-Memory Forwarding + Non-Duplicated `GoalSpec` Rescues `sqlite-with-gcov` (`3/3`) With Zero Regressions
- **Date & Commit:** `2026-12-24` (`exp-20261224-zeratul-l4-batch-a` + `exp-20261224-zeratul-l4b-smoke3`, base `deb2045614`)
- **Layer & Surface:** `L2 + L3` (`packages/agent/src/psionic-engine/zeratul/{systemOneClient,controller,contextCompiler,workingMemory}.ts`, `apps/psionic-code/src/chat/turn/{sessionTurnDriver,sessionRoundPostModel}.ts`)
- **Split & Paired Scorecard:**
  - `tb2_zeratul_l4_batch_a` (`3 x 1` @ `420s`, `$0.00` API): `Pass@1` **`0.0% -> 33.3%`** (`sqlite-with-gcov` `0/3 -> 3/3` PASS in `379.2s`, `177.2K` prompt tok — `3.3×` fewer tokens than `agy v1.6.4 + Helium`'s `586.5K`; previously `0/7` across all arms in `14-tbench-neon-carbon-delegation-report.md` and `0/3` on `agy` Carbon High), `L(pi)` **`1,025,000 -> 703,990`**.
  - `tb2_zeratul_smoke3` (`3 x 1` @ `240s`, `$0.00` API): `Pass@1` **`100.0%`** (`3/3`, `20/20` criteria, `L(pi) = 8,032`).
- **Causal Mechanism / Why It Succeeded:** Forensic autopsy of `sqlite-with-gcov`, `password-recovery`, and `overfull-hbox` uncovered four stop/watchdog blind spots: (1) `PQ4A` occasionally emitted fenced `json` tool blocks (`{"entries":[{"kind":"tool_call"...}]}`) or prose action intents (`"I'll..."`, `"Let me..."`) after `editCount > 0`, which `verifyTurnCompletionEffect` accepted because its prose check required `editCount === 0 && !latestVerification` (`F4_TOOL_GRAMMAR_TRUNC` / `F6_PREMATURE_FINISH`); (2) `StallWatchdog` Level-1/2 interventions appended only to `turnMessages` (invisible to `zeratul-crafted`) before Level-3 paused headless container turns; and (3) `GoalSpec` duplicated only the first 6 bullets under `Acceptance:`, biasing `PQ4A` past bullet #7 (`DEAD-TB-011`). Blocking raw JSON/XML tool spills + prose action announcements at any `editCount`, forwarding `StallWatchdog` nudges into `ZeratulWorkingMemory`, disabling container `pauseOnStall`, and deduplicating `GoalSpec` criteria rescued `sqlite-with-gcov` (`3/3`) while keeping `Smoke-3` `3/3` (`20/20`).
- **Rule for Subsequent Agents:** Reject raw JSON/XML tool spills and prose action announcements regardless of `editCount`, route `StallWatchdog` interventions into `ZeratulWorkingMemory` with `pauseOnStall: false` inside containers, and never append truncated `Acceptance:` duplicates below a verbatim `GoalSpec.objective`.

---

## 2. Falsified Hypotheses & Anti-Patterns (`DEAD-TB-*` — Do Not Repeat!)

### `DEAD-TB-001` — Heavy Multi-Turn Heuristic Controller / Self-Check Wrappers Around the Executor
- **Tested In:** Era 4 Matched Controller Study (`#9567`, `110486d1e6`, 10 TB4 tasks × 3 paired trials) & Effort/Escalation (`#9569`, `#9571`, `afff2317d2`, `c7d6c8ef52`).
- **Measured Outcome:** `18/30` (`60%`) vs plain baseline `15/30` (`50%`) — **statistically indistinguishable (`McNemar p = 0.51`)**, while costing **`+68%` more (`p < 0.0001`)** and running **`2.2×` slower (`14.6 min` vs `6.6 min`)**. Blind cloud escalation (`v9-escalate`) fired `12` times, spent `$20.40`, and rescued **`0/12`** tasks because heuristic self-checks failed to separate true passes from failures (`19/38` true pass rate when all heuristic checks passed).
- **Do Instead:** Keep loop overhead near zero; put intelligence into `< 250 ms` Step-0 evidence curation, typed `QSymbolicStateLedger` invariants, and exact `Predict-Before-Verify` command checks.

### `DEAD-TB-002` — Injecting Unstructured "Lessons Learned" Prose / Cross-Task KB Text Into Prompts on TB 4.x
- **Tested In:** Era 4 Microcoder TB 4.0 Out-of-Sample Knowledge Transfer Rounds 1–4 (`#9683`, `3399cf3941`, `e134a6ca00`, `5642dbfd4c`, up to `154` KB entries) & `#9776` Frozen Delegate Repro (`c545e0fd3a`).
- **Measured Outcome:** **`0/24` held-out TB 4.0 passes** across R2, R3, and R4 (even after fixing reasoning effort to `xhigh`). In `#9776`, `4/4` wins occurred *only* when the KB contained notes written from that *exact same task* (`in-sample` leakage); `0/4` transferred to unseen tasks, while extra prompt prose diluted attention and ate turn budgets.
- **Do Instead:** Encode cross-task lessons as **deterministic code** (`Step-0` probes, `containerToolRouter` ergonomics, Class-E modules, `#authority` guards) or Ch 247-decontaminated `H2_ROUTING_ONLY` rank-8 LoRA weights—never dump giant text KBs into Agent Q's system prompt.

### `DEAD-TB-003` — `FireLoop` / Crude Repetition-Counter Halts (`FireLoopMonitor`)
- **Tested In:** Pre-Q0 agent runtime; deleted permanently in `c40598a123` (`#14373`).
- **Measured Outcome:** Crude tool-name or empty-output loop counters falsely killed legitimate multi-file compilation/test-fix cycles while failing to stop semantic thrashing where command strings varied slightly.
- **Do Instead:** Never re-introduce `FireLoop`. Use `QSymbolicStateLedger` `falsifiedDeadEnds` normalized counterexample signatures + monotonic subgoal landmark progress (`q.guard.landmarks`).

### `DEAD-TB-004` — Passing Advisory Sidecar Critique Prose Into the Main Model Prompt
- **Tested In:** Episode 287 / Coder One ablation studies (`docs/agent-q/symbolic-reasoning-lessons.md` §1.3).
- **Measured Outcome:** Injecting small-model (`Olmicro`) commentary as advisory text hints into the main model's prompt yielded near-zero `Pass@1` lift while polluting KV cache.
- **Do Instead:** Use `Olmicro` strictly in its `Judgment` algebraic role (`State -> TypedScore` enum/float) so deterministic `Operation` code selects *which* file spans and probe outputs enter the prompt.

### `DEAD-TB-005` — Step-by-Step External RPC Wrapper Loops Over Native CLI/Engine Loops
- **Tested In:** Frozen `#10356` Validation (`65175b1e6c`, `060ce8911e`, 72 runs across 6 unseen TB tasks).
- **Measured Outcome:** Wrapping an external model in a chatty step-by-step outer RPC orchestrator ran **`2.29×` slower (95% CI `1.89–2.55×`)** with slightly lower reliability (`17/18` vs `18/18`) due to per-step serialization and prefix-cache churn.
- **Do Instead:** Keep Agent Q inside the native `OpenAgentsEngine` + warm `Snapshot B` `psionic-qwen4-serve` loop with direct `containerToolRouter` execution.

### `DEAD-TB-006` — Container FS Tool Routing (`L3`) in Isolation Without Wall-Clock Exploration Checkpoint Under Tight Time Budgets
- **Date & Commit:** `2026-12-07` (`ee9aa98589` baseline, `exp-20261207-0854-cycle1-l3-container-router-isolated`, rolled back at Rung 1)
- **Layer & Surface:** `L3` (`packages/agent/src/{sandbox/containerToolRouter.ts,plugin/{toolRegistration,toolHooks,promptAndContextHooks}.ts}`)
- **Split & Paired Scorecard:** `tb41_dev_canary8` (`8 x 1` paired `ABBA`): `Pass@1` `0.0% -> 0.0%` (`rescues=0, regressions=0, McNemar p=1.0`), `Turns` `34.25 -> 33.13` (`-3.3%`), `promptTokens` `6.20M -> 5.74M` (`-7.4%`), `T_agent` `213.24s -> 240.76s`, `L(pi)` `1,010,650 -> 1,012,050` (`hardwareTier=rtx4080-16gb-cuda-iq2xs-mtp4`)
- **Causal Mechanism / Why It Failed to Promote Alone:** Delegating `read`/`write`/`edit`/`glob`/`grep` into the container via `editor.update` (unwrapping OpenCode's `tool.output` schema) and binding `Workspace: /app` completely eliminated host-vs-container split-brain (`vf2-speedup-networkx` jumped from `0/60` to `59/60` pytest checks passed; `freecad-impeller` applied `13` clean container edits with `0` tool errors and `0` `Snapshot B` invalidations). However, on **`6/8` (`75%`)** `tb41_dev_canary8` tasks (`payments-pipeline-fix`, `gsea-proteomics`, `production-planning`, `vllm-deepseek-streaming`, `interleaved-vigenere`, `layout-config-recreation`), Agent Q had zero visibility into the `240s` (`~33`-turn) container deadline, distracted itself with external `webfetch` calls (`gsea-proteomics` `seq 35–37`), and spent `27–37` consecutive unedited inspection steps until `240s` killed the session with `0` target writes (`F7_DEAD_END_THRASH`).
- **Rule for Subsequent Agents:** Container tool routing (`F4`) MUST be paired in `L3` with deterministic container wall-clock deadline & unedited-probe checkpoint telemetry (`SessionContainerBinding.deadlineAtMs` -> `38%` zero-write implementation trigger + `72%` final-verify trigger) and stripping external `webfetch`/`websearch` on self-contained container benchmarks so unlocked tool capability converts into pre-deadline target writes.

### `DEAD-TB-007` — Unbounded Implicit `2000`-Line Container `read` Windows, Uncaught `finish_reason=length` Idle Drops, and Sub-Spec `240s` TB 4.1 Dev Cutoffs
- **Date & Commit:** `2026-12-07` (`d786db0588` baseline, `exp-20261207-1027-cycle2-l3-container-router-and-clock-240s`, rolled back at Rung 1)
- **Layer & Surface:** `L3` (`packages/agent/src/{sandbox/containerToolRouter.ts,q/tbench/tbenchCoordinator.ts,plugin/{toolRegistration,toolHooks,promptAndContextHooks}.ts}`)
- **Split & Paired Scorecard:** `tb41_dev_canary8` (`8 x 1` paired `ABBA` @ `240s`): `Pass@1` `0.0% -> 0.0%` (`rescues=0, regressions=0, McNemar p=1.0`), `Turns` `38.63 -> 25.13` (`-34.95%`, 95% CI `[-25.5, 0]`), `promptTokens` `5.88M -> 3.65M` (`-37.87%`), `T_agent` `232.6s -> 230.4s`, `L(pi)` `1,011,650 -> 1,011,500` (`hardwareTier=rtx4080-16gb-cuda-iq2xs-mtp4`)
- **Causal Mechanism / Why It Failed to Convert Efficiency Into Binary Rescues:** Re-enabling the `6`/`12`-step `Read-Only Spin & Container Clock` cue and `72%` wall-clock wrap-up cue cut turns by `-35%` and prompt tokens by `-38%` with `0` `Snapshot B` invalidations, driving `production-planning` (`seq 15–17`) to write its SQL artifacts and `vf2-speedup-networkx` (`seq 27`) to `58/61` passing pytest checks. Three concrete walls blocked binary completion: (1) `containerToolRouter.readTool` defaulted omitted `limit` to `2,000` lines (`4 MiB`), dumping `56K–60K` uncached tokens into KV context on `vllm-deepseek-streaming` (`731K` cumulative prompt tokens) and `production-planning` (`558K`); (2) when `psionic-qwen4-serve` closed `</think>` mid-sentence at `257` tokens (`payments-pipeline-fix` `seq 13`, `freecad-impeller` `seq 18`), `IQ2_XS` spilled a `16,384`-token deliberation loop into `content` (`finish_reason=length`, `tool_calls=[]`), causing OpenCode to exit idle at `t=158.67s` with `0` container writes (`F6_PREMATURE_FINISH` / `F8_THINKING_TIMEOUT_BURN`); and (3) overriding `tb41_runner.mjs`'s `420s` Dev cap down to `240s` on `28,800s` `TB 4.1` tasks truncated `production-planning` mid-SQL-writeback (`t=240.56s`) and `vf2-speedup-networkx` mid-`DiGraph` edit (`t=240.66s`).
- **Rule for Subsequent Agents:** Cap implicit container `read` windows (`args.limit === undefined`) to `250` lines (`<= 16 KB`), resume headless container sessions in `experimental.idle` when `0` container mutations or truncated monologues occur with clock remaining, guard post-`</think>` non-tool prose runaways, and run paired `ABBA` Dev sweeps at the canonical `420s` (`<= 600s` Spec §6.5) budget.

### `DEAD-TB-008` — Pure `L3` Container Spine Alone Lifts TB 2.0 `+33.3 pp` (`+41.7 pp` Ablated) Yet Quarantines at Rung 3 (`tb41_confirm`) Without Fixing `L1` `thinkingCap.ts` Premature `finish_reason="stop"` Cancels
- **Date & Commit:** `2026-12-07` (`7ae4d48e17` baseline, `exp-20261207-2154-cycle3-l3-bounded-container-spine-420s`, quarantined & rolled back at Blind Judge Rung 3)
- **Layer & Surface:** `L3` (`packages/agent/src/{q/schema.ts,q/tbench/tbenchCoordinator.ts,harness/types.ts,sandbox/containerToolRouter.ts,oaWorkerHarnessPlugin.ts,plugin/{toolRegistration,toolHooks,promptAndContextHooks,compactionAndIdleHooks}.ts}`)
- **Split & Paired Scorecard:**
  - **Rung 1 (`tb41_dev_canary8`, `8 x 1` @ `420s`):** `Turns` `26.25 -> 17.75` (`-32.4%`), `promptTokens` `-21.7%`, `decodeTokens` `-30.5%`, `Snapshot B` invalidations `0`.
  - **Rung 2 (`tb41_dev` + `tb2_anchor12_dev`, `35` active paired tasks @ `420s`):** Overall `Pass@1` **`8.57% -> 20.00%`** (`3/35 -> 7/35`, `rescues=4, regressions=0, McNemar p=0.0625`, `B=10,000` 95% CI **`[+2.86%, +22.86%]`**), `L(pi)` **`922,150 -> 809,500`** (95% CI **`[-227,100, -26,200]`**); on `tb2_anchor12_dev`, `Pass@1` jumped **`25.00% -> 58.33%`** (`3/12 -> 7/12`), and leave-one-out `--disable-plugin q.tools.container-router` collapsed `7/12 -> 2/12` (`16.67%`, `-41.67 pp` causal delta).
  - **Blind Judge Rung 3 (`tb41_confirm`, `13` active tasks $\times$ `k=3` = `39` paired `ABBA` trials, `--blind`):** `Pass@1` `0.0% -> 0.0%` (`Pass@3` `0.0% -> 0.0%`, `rescues=0, regressions=0, McNemar p=1.0`), `Turns` `11.67 -> 12.64`, `T_agent` `152.19s -> 221.42s`, `L(pi)` `1,007,600 -> 1,011,050` (`hardwareTier=rtx4080-16gb-cuda-iq2xs-mtp4`; Ch 274 Gates 2, 3, and 4 green, quarantined at Gate 1).
- **Causal Mechanism / Why Transfer to `tb41_confirm` Stalled ($\Delta_{\text{gen}}$ Analysis):** Wire-tap `[TAP]`/`[EV]` forensics on `tb41_dev` (`interleaved-vigenere` `seq 4`, `freecad-impeller` `seq 3`, `ks-solver-cpp` `seq 1`, `html-js-filter` `seq 3`, and `5` additional `tb41_dev` tasks terminating in `<= 11` turns with `timedOut=false`) uncovered an upstream **Layer `L1` stream-cancellation bug**: (1) `thinkingCap.ts` (`wrapResponseWithThinkingCap`) estimates tokens via `chars / 3.8`, firing at `1,945` chars (`< 256` dense code/cipher subword tokens), cancelling `upstreamReader`, and synthesizing `finish_reason: "stop"` with `"[Agent Q thinking budget reached; proceeding directly to concrete action.]"`, while `buildThinkingCapCarryForwardCue` was never wired to resume OpenCode; and (2) `agentQProviderPlugin.ts:996` calls `cappedAttemptBySession.delete(sid)` synchronously in `http.response` *before* the SSE stream drains, resetting `attemptIndex` back to `0`/`1` so consecutive retries hit the exact same premature `finish_reason: "stop"` wall (`capHits = 3`, killing sessions at `meanTurns ~ 12` on both `tb41_dev` and `tb41_confirm`!). Medium-horizon `TB 2.0` tasks (`8–15` short turns) rarely crossed `1,945` reasoning chars and surged `+33.3 pp`, whereas dense `TB 4.1` tasks crossed `1,945` chars repeatedly (`F8_THINKING_TIMEOUT_BURN` / `F6_PREMATURE_FINISH`).
- **Rule for Subsequent Agents:** **Cycle 4 Priority #1 (`Layer L1`):** Fix `agentQProviderPlugin.ts:996` (delete `cappedAttemptBySession` only inside stream `done` when `!hitCapThisStep`, never synchronously in `http.response`), rely on `psionic-qwen4-serve`'s native subword-exact `256`-token `</think>` sampler cap instead of `chars/3.8` client stream-cancel (or wire `buildThinkingCapCarryForwardCue` continuation + post-`</think>` non-tool prose cap), verify Rung 0.5 + Rung 1–3 on `L1`, and then re-apply the proven `+41.7 pp`-ablated `L3` `q.tools.container-router` spine atop the repaired `L1` foundation.

### `DEAD-TB-010` — Starving `RecalledFileSlices` Behind `RecentToolOutputs` Under a Rigid `3,950`-Token Crafted Ceiling Triggers Multi-File Keyhole Ping-Pong Eviction
- **Date & Commit:** `2026-12-24` (`adcf2c58e3` baseline, `exp-20261224-zeratul-l3-cluster1a-keyhole3950-rolledback`, rolled back)
- **Layer & Surface:** `L3` (`packages/agent/src/psionic-engine/zeratul/{contextCompiler,workingMemory}.ts`)
- **Split & Paired Scorecard:** `tb2_zeratul_cluster1_a` (`4 x 1` @ `420s`): `Pass@1` `0.0% -> 0.0%`, `Turns` `14.75 -> 24.25`, `T_agent` `193.5s -> 270.3s`, `L(pi)` `1,020,000 -> 1,024,778` (`hardwareTier=m5max-128gb-metal4-pq4a-v35-dflash2-zealot-v2`)
- **Causal Mechanism / Why It Failed:** Placing `[RecentToolOutputs]` (`1,250` tok) ahead of `[RecalledFileSlices]` under a hard `3,950`-token prompt ceiling consumed `~3,520` tokens across `GoalSpec` + `EnvironmentSnapshot` + `WorkingMemory` + `RecentToolOutputs`, leaving `< 120` tokens for `[RecalledFileSlices]` (`0` bytes rendered on `portfolio-optimization` and `< 55` lines on `llm-inference-batching-scheduler`), forcing `PQ4A` into 35–62 rounds of alternating `sed -n '1,55p'` / `sed -n '55,120p'` keyhole ping-pong (`F5_EPOCH_MEMORY_LOSS`). Additionally, classifying `> /tmp/build1.log` redirects and `pdflatex` runs as workspace edits (`EditEpoch: 1`) falsely triggered `CompletionStatus: Verified clean` on `overfull-hbox` before `input.tex` was modified.
- **Rule for Subsequent Agents:** Allocate a `< 8K` (`7,200`-token) crafted ceiling, compile `[RecalledFileSlices]` *before* `[RecentToolOutputs]` with a guaranteed `~3.4K` multi-file slice budget (deduped by SHA-256), pass container `containerWorkdir` (`/app`) as `displayCwd`, and ignore `/tmp/`/`/dev/null` redirects in `isReadOnlyBashCommand`.

### `DEAD-TB-011` — Appending a 6-Item Truncated `Acceptance:` List Below Verbatim `GoalSpec.objective` Biases Local MoE Executors Past Later Bullets
- **Date & Commit:** `2026-12-24` (`deb2045614` baseline, `exp-20261224-zeratul-l4-smoke3`, caught by Smoke-3 gate & fixed before merge)
- **Layer & Surface:** `L3` (`packages/agent/src/psionic-engine/zeratul/{workingMemory,contextCompiler}.ts`)
- **Split & Paired Scorecard:** `tb2_zeratul_smoke3` (`3 x 1` @ `240s`): `Pass@1` `100.0% -> 66.7%` (`nginx-request-logging` `8/8 -> 7/8`), `L(pi)` `8,000 -> 338,749` (`hardwareTier=m5max-128gb-metal4-pq4a-v35-dflash2-zealot-v2`)
- **Causal Mechanism / Why It Failed:** `workingMemory.ts` capped `acceptanceCriteria` at the first `6` bullets of `Task Instruction:`, and `contextCompiler.ts` appended `Acceptance: - ...` right below `goal.objective`. On multi-bullet specifications like `nginx-request-logging` (`17` bullets), repeating only bullets `1..6` at the bottom of `[GoalSpec]` both wasted ~`250` tokens per round and anchored `PQ4A` (`effort: low`) on the truncated 6-item list, causing Step 3–4 (`first_bad_seq = 3`) to omit bullet #7 (`Add limit_req_zone to /etc/nginx/nginx.conf`).
- **Rule for Subsequent Agents:** Raise `acceptanceCriteria` extraction to `24` items and suppress `Acceptance:` / `Constraints:` lines in `[GoalSpec]` whenever they are already verbatim substrings of `goal.objective`.

---

## 3. Entry Template for Future Hillclimbing Agents

Append new entries in chronological order using this exact structure:

```markdown
### `LAW-TB-XXX` | `DEAD-TB-XXX` — <Concise Causal Title>
- **Date & Commit:** `YYYY-MM-DD` (`<commit_sha>`, `<expId>`)
- **Layer & Surface:** `L1 | L2 | L3 | L4 | L5` (`<files touched>`)
- **Split & Paired Scorecard:** `tb41_confirm` (`15 x 3`): `Pass@1` `<base>% -> <cand>%` (`rescues=<n01>, regressions=<n10>, McNemar p=<p>`), `Turns` `<b_turns> -> <c_turns>`, `T_agent` `<b_sec>s -> <c_sec>s`, `L(pi)` `<b_loss> -> <c_loss>` (`hardwareTier=<tier>`)
- **Leave-One-Out Ablation (`LAW` only):** `--disable-plugin <id>` delta
- **Causal Mechanism / Why It Succeeded or Failed:** <2–4 crisp falsifiable sentences citing `first_bad_seq` / `F1`–`F10`>
- **Rule for Subsequent Agents:** <1–2 actionable sentences>
```
