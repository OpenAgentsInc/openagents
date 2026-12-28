# Zeratul `RealRepo-12` Baseline & Live `/v1/tassadar` E2E Report (2026-12-27)

## 1. Live `:8095/v1/tassadar` & Zeratul `exec_vm` E2E Verification

### A. Upgraded `psionic-dragoon-serve` (`:8095`, `OpenAgentsInc/psionic@6b495de5`)
- Loaded all 3 live sidecar models simultaneously on Apple Silicon CPU (`arm64-neon-dotprod-gcd`, `ffnWidth=1408` MatFormer half-width with `madvise(MADV_DONTNEED)` inactive eviction):
  - **Tassadar v4:** `oa.dragoon.tassadar-300m.v4.q8.dq8` (`sha256: 438e39a1e090168b9fff0ba878f43b3cc3065f427cd9ab8df60496976ca3f1e9`)
  - **Compact v4:** `oa.dragoon.compact-300m.v4.q8.dq8` (`sha256: 9b6a93d9e6e47074939ece40d6a85bdfc02b67f29be892b2615e4ef71ae81caf`)
  - **Apply v2:** `oa.dragoon.apply-300m.v2.q8.dq8` (`sha256: ac8aec40a53dcef619d7294ca765455246c52f474927288a55ea9e0b7c72366c`)
- `#authority psionic/lib/dragoon-dq8.coax` mutation gate: **`97/97` mutants killed (`0` survived)**.
- **10-Problem Live `:8095/v1/tassadar` → C11 `fenix-bind-oracle` Smoke Check** (5 unseen `w4_general_vm` + 5 unseen `Tassadar-Hard-100 v2` across `milp_slack_audit_16`, `memory_patch_overlay_32`, `linear_recurrence_18`, `diff_hunk_offsets_hard`):
  - **Result:** **`10/10` bit-exact (`vm_ok=10/10`)**, CPU decode throughput **`119–243 tok/s`** at `half_1408`.

### B. Live Standalone `apps/psionic-code` Zeratul Turn (`--model psionic/zeratul`)
- Command: `bun apps/psionic-code/src/cli.ts --standalone -p 'Use exec_vm with task="Compute exact 3D integer dot product [7,10,21] . [13,6,17] in exec-vm-v1" and domain="w4_general_vm"...' --model psionic/zeratul --json`
- **Result:** Zeratul called `exec_vm` → `:8095/v1/tassadar` (`dragoon_tassadar_v4`) → native C11 `exec-vm-v1` → returned **`508`** with verified receipt (`vm_commit_sha256=b2c2176e8c1fb7ed0263bc695eafa8c57dca67019ec183041f10b1b4c9b77033`, `fuel=13`, `exit_code=0`, `trap_kind=ok`, `loss_mask=0`).
- Direct `asm` probe (`push 12; push 30; add; out; ret`): exited cleanly (`exitCode=0`, `37.51s`, output `42`, `14,342` prompt tokens).

### C. Real Compiled Tier-1 `PMW1` WASI Cartridge (`jq.wasm`)
- Compiled zero-dependency C11 `wasm32-wasi` cartridge `runtime/local/fenix/cartridges/jq.wasm` (`32,988 B`, `sha256=b5d702371e67c7cc5b49ec5abcf763aaef0e41cec58d51ea31df773b7d067936`) via `zig cc -target wasm32-wasi -Os`.
- Verified Ed25519-signed `PMW1` execution in `packages/agent/src/fenix/wasiSandbox.test.ts` (`5/5` passing): reads real `packages/agent/package.json` under `ro:data`, writes nested `.fleet[0].name` (`"tassadar"`) into an isolated `cowfs` branch under `rw:out` with zero base-branch bleed, and fails closed (`readonly_mount_violation`) on `ro:data` writes.
- Remaining upstream Tier-1 cartridges (`sqlite3`, `rg`, `tree-sitter`, `psionic-rc`) tracked in `#15112`.

---

## 2. Live `RealRepo-12` Baseline Scorecard (`psionic/zeratul`)

- **Harness:** `evals/real-repo/run-real-repo-eval.mjs` + `evals/real-repo/realrepo-12.json` (100% Ch. 247-clean, zero sealed Terminal-Bench slugs, isolated disposable git worktrees).
- **Pricing:** `$0.00` GA vendor API cost (100% local Metal `:8093` + Zealot `:8094` + Dragoon `:8095`).
- **Execution status (honest reporting — timeouts & blocked runs ≠ passed):**
  - **Tasks 1–5** executed live against warm `:8093` + `:8094` + `:8095` (`--timeout 165`).
  - **Tasks 6–12** were **blocked** when `:8093` attempted to respawn and `#14688` Metal admission guard refused allocation due to low host disk headroom on `/System/Volumes/Data` (`18.03 GiB free < 35.00 GiB safety floor`). Once `>= 80 GiB` is reclaimed on `/System/Volumes/Data`, resume Tasks 6–12 cleanly via:
    ```sh
    node evals/real-repo/run-real-repo-eval.mjs --model psionic/zeratul --resume --timeout 180 \
      --out evals/real-repo/results/2026-12-27-zeratul-baseline.json
    ```

| # | Task ID | Category | Live Status | Read | Edit | Grep/Glob | Bash | `exec_vm` | Native Ratio | Dup Probes | Halluc. | Time (s) | Key Observation |
|--:|:--------|:---------|:------------|-----:|-----:|----------:|-----:|----------:|-------------:|-----------:|--------:|---------:|:----------------|
| 1 | `audit-convex-confect` | audit | FAIL (`timeout`) | 1 | 0 | 20 | 2 | 0 | 0.913 | **6** | 0 | 165.04 | Stuck in `grep` churn (`16` greps, `6` dupes); timed out before final synthesis |
| 2 | `audit-fenix-tassadar` | audit | FAIL (`timeout`) | 7 | 0 | 7 | 0 | 1 | 1.000 | 0 | 0 | 165.04 | Zero bash, used `read` + `exec_vm`; gathered all facts but timed out before final prose |
| 3 | `audit-plugin-trust-ladder` | audit | FAIL (`early_stop`) | 4 | 0 | 5 | 0 | 0 | 1.000 | **4** | 0 | 115.02 | Emitted `"Reading the definition range directly:"` with **no `<tool_call>`** (`exit 0`) |
| 4 | `audit-mobile-pure-gpu` | audit | FAIL (`timeout`) | 5 | 0 | 10 | 5 | 0 | 0.750 | 1 | 0 | 165.04 | High evidence coverage, timed out before emitting final summary |
| 5 | `fix-fenix-path-confinement` | fix | FAIL (`timeout`; **vitest PASSED**) | 7 | 3 | 0 | 1 | 0 | 0.909 | 0 | 0 | 165.10 | **Fixed the planted bug cleanly** (`wasiSandbox.test.ts` exit `0`), timed out before final reply |
| 6–12 | `fix-*` (3) + `tassadar-*` (4) | fix / tassadar | **BLOCKED (`#14688`)** | — | — | — | — | — | — | — | — | — | Host `/System/Volumes/Data` at `18.03 GiB free < 35.00 GiB` Metal admission floor |

### Aggregate Metrics (5 Live Executed Tasks, Strict Grading)
- **Strict Pass Rate (no timeouts):** `0/5` (`0%`), with **1/1 live code-fix verification passing (`fix-fenix-path-confinement` `vitest` exit `0`)** and `0` hallucination contradictions across all 5 runs.
- **Tool Hygiene Jump vs. `ses_16282c574abd`:** **`24` `read` calls, `3` `edit` calls, `36` `grep` calls, `6` `glob` calls, `1` `exec_vm` call vs. `8` `bash` calls** (`0.90` mean native tool ratio — up from `0` `read` calls in `ses_16282c574abd`!).
- **Duplicate Probes:** `11` total across 5 tasks (`6` on `audit-convex-confect`, `4` on `audit-plugin-trust-ladder`, `1` on `audit-mobile-pure-gpu`).
- **Hallucination Contradictions:** **`0`**.
- **Worktree Isolation:** **`100%`** (Zeratul never modified `/Users/christopherdavid/work/openagents`).

---

## 3. Top 3 Concrete Failure Modes for Ironwood `PQ4A v54-RepoAgent` & `Dragoon-Compact v5-Facts` (`850d758c`)

1. **Trailing-Colon Intent Announcement Without `<tool_call>` (Premature Turn Termination):**
   - **Evidence:** On `audit-plugin-trust-ladder`, Zeratul wrote `"I still need the exact QUARANTINE_KINDS values — the prior grep output was truncated before that line. Reading the definition range directly:"` and stopped with `exitCode=0` and **no tool call**.
   - **Training & Harness Fix:** Add SFT + GRPO negative reward in `PQ4A v54-RepoAgent` for replies ending in an announced next action (`Reading ...:`, `Inspecting ...:`, `Let me check ...`) without an accompanying `<tool_call>`. Pair with a bounded 1-shot harness nudge when a turn terminates with a trailing colon and zero tool calls.

2. **Duplicate Probe Loops & `grep` Churn Under Truncation (`dup=11` in 5 tasks, plus duplicate `exec_vm` on standalone smoke):**
   - **Evidence:** `audit-convex-confect` issued `16` `grep` calls (`6` duplicates) and `audit-plugin-trust-ladder` issued `4` duplicates after truncated outputs; even the 1-step `exec_vm` smoke probe re-issued an identical `exec_vm` call (caught by the duplicate-skip guard, wasting ~18s of Metal decode).
   - **Training & Harness Fix:** Train `Dragoon-Compact v5-Facts` to retain exact extracted file/line/count facts (`[VerifiedFacts]`) across tool rounds so Zeratul stops re-grepping symbols it already observed, and penalize repeated `(tool, normalizedArgs)` signatures in `PQ4A v54-RepoAgent` GRPO.

3. **Unbounded Exploration Budget / Missing Wrap-Up Trigger After Verification Passes (`4/5` live tasks timed out at `165s`):**
   - **Evidence:** On `fix-fenix-path-confinement`, Zeratul had **already fixed the bug and passed `wasiSandbox.test.ts` (`status=0`)** yet continued reading/editing instead of concluding. Similarly, `audit-fenix-tassadar` (`15` tool calls) and `audit-mobile-pure-gpu` (`20` tool calls) collected all facts needed to pass every ground-truth check but never stopped exploring to emit the concise final answer before `165s`.
   - **Training & Harness Fix:** Include budget-aware wrap-up trajectories in `PQ4A v54-RepoAgent` (`<= 6` targeted tool rounds for scoped repo audits/fixes; immediate final summary once `verifyCommand` exits `0`), and inject remaining round budget into the Zeratul controller system nudge when `round >= 5`.

---

## 4. Follow-Up Fixes Shipped (Milestones 1–3a, Pending Host Disk Reclaim for Full 12/12 A/B)

1. **All 3 Zeratul Controller Gates Shipped (`packages/agent/src/psionic-engine/zeratul/controllerGates.ts` + `controller.ts` + `workingMemory.ts` + `contextCompiler.ts` + `apps/psionic-code/src/chat/turnToolExecutor.ts`):**
   - Trailing-colon / no-tool intent auto-nudge (`REJECT_NO_TOOL_INTENT`, capped at `2` nudges/turn, tracked in `ZeratulTelemetryFrame.noToolIntentNudges`).
   - Hard canonical session duplicate-probe short-circuit (`[DUPLICATE_PROBE_BLOCKED]`, key-order & alias invariant, invalidated cleanly on `editEpoch` increment, tracked in `ZeratulTelemetryFrame.duplicateProbesBlocked`).
   - Immediate post-edit `[VERIFIED_GREEN]` control banner injected on the next round right after a real unmasked test/typecheck (`vitest`, `tsc`, `coax test`, `cargo test`, `pytest`, etc.) exits `0` after an edit.
2. **`:8095` Upgraded to Ironwood Wave 21/22 Champions (`Dragoon-Tassadar-300M v5-Fenix` `ecf8d65c...` + `Dragoon-Compact-300M v5-Facts` `c9c4b838...`):**
   - Live `:8095/v1/tassadar` → C11 `fenix-bind-oracle` verified **`12/12` (`100.0%`) bit-exact, `12/12` zero-trap** across all 6 unseen Fenix `/bind` primitives (`bind_bytes_unpacked`, `bind_bytes_packed3`, `bind_diff_hunks`, `bind_ints_conservation`, `bind_ast_tokens`, `bind_struct_layout`) on CPU `half_1408`.
   - Live `:8095/v1/dragoon/compact` smoke test on `v5-facts` surfaced a real prompt-contamination bug (`190–216 tok/s`, `VERBATIM_ERRORS` works, but emits memorized AGY thought headers like `**Achieving Clean Compilation**` / unrelated paths when prompted with raw tool logs; flagged on `#15100` for `v5.1-facts` prefix separation).
3. **Real Compiled `PMW1` WASI Cartridges (`#15112`):**
   - Added reproducible `zig cc -target wasm32-wasi -Os` builds + SHA-256 pins + Ed25519-signed E2E tests (`7/7` passing) for `rg.wasm` (`93,767 B`) and real upstream SQLite3 `3.49.1` C amalgamation `sqlite3.wasm` (`719,067 B`), fixing a binary UTF-8 staging corruption bug in `wasiRunner.ts` (`readFile` → `readBytes`).
4. **A/B Re-Run Blocker (`#14688` on Mac) → Unblocked & Executed Live `12/12` on Thelio Mira (`100.118.76.123`):**
   - Executed the full `12/12` `RealRepo-12` live sweep inside `oa-gpu-lease run-high` on **Thelio Mira** (`NVIDIA GeForce RTX 4080`, `:8093` verified with `--lora .../psionic-surgical-lora-v45-quadsoup/adapter_model.safetensors`, `:8094` warm, `:8095` rebuilt & warm with `Dragoon-Tassadar-300M v5-Fenix` `ecf8d65c...` + clean `Compact v4` `9b6a93d9...` + `Apply v2` `ac8aec40...`).

---

## 5. Full `12/12` Live Thelio Mira A/B Scorecard (`2026-12-27-zeratul-m123-mira.json`)

### A. Paired Tasks 1–5 Delta (Mac Baseline vs. Mira + M1–M3 Gates + `v5-Fenix` + Clean `Compact v4`)

| Metric (Tasks 1–5 Paired) | Mac Baseline (`06a8c688` pre-M1) | Thelio Mira (`M1–M3` + `v5-Fenix`) | Delta |
|:--------------------------|---------------------------------:|-----------------------------------:|------:|
| Strict Pass Rate | `0/5` (`0.0%`) | **`2/5` (`40.0%`)** | **`+40.0 pp`** |
| `audit-plugin-trust-ladder` | FAIL (`115.02s`, `dup=4`, premature `:`) | **PASS (`23.08s`, `dup=0`)** | **5.0× faster, PASS** |
| `fix-fenix-path-confinement` | FAIL (`165.10s` timeout after vitest pass) | **PASS (`51.81s`, `dup=0`, `[VERIFIED_GREEN]`)** | **3.2× faster, PASS** |
| Total Wall-Clock (Tasks 1–5) | `775.24s` | **`499.97s`** | **`-35.5%`** |
| Hallucination Contradictions | `0` | **`0`** | `0` |
| Worktree Isolation | `100%` | **`100%`** | `100%` |
| Published Vendor GA API Cost | `$0.00` | **`$0.00`** | `$0.00` |

### B. Full `12/12` Mira Scorecard (`8/12 = 66.7%` Strict Pass, `$0.00` GA List Cost)

| # | Task ID | Category | Result | Read | Edit | Bash | `exec_vm` | Dup / Blocked | Receipts (`loss_mask=0`) | Wall (s) |
|--:|:--------|:---------|:-------|-----:|-----:|-----:|----------:|--------------:|-------------------------:|---------:|
| 1 | `audit-convex-confect` | audit | FAIL (`useQuery` regex) | 2 | 0 | 4 | 0 | 1 / **1** | 0 | 65.04 |
| 2 | `audit-fenix-tassadar` | audit | FAIL (`timeout`) | 6 | 0 | 3 | 0 | 0 / 0 | 0 | 180.02 |
| 3 | `audit-plugin-trust-ladder` | audit | **PASS** | 2 | 0 | 0 | 0 | 0 / 0 | 0 | 23.08 |
| 4 | `audit-mobile-pure-gpu` | audit | FAIL (`timeout`) | 5 | 0 | 11 | 0 | 10 / 0 | 0 | 180.02 |
| 5 | `fix-fenix-path-confinement` | fix | **PASS** | 1 | 2 | 1 | 0 | 0 / 0 | 0 | 51.81 |
| 6 | `fix-cowfs-rename-rollback` | fix | **PASS** | 4 | 1 | 4 | 0 | 1 / 0 | 0 | 94.57 |
| 7 | `fix-speculative-prm-tiebreak` | fix | **PASS** | 5 | 1 | 2 | 0 | 0 / 0 | 0 | 78.00 |
| 8 | `fix-coax-budget-admit` | fix | FAIL (`coax test`) | 1 | 0 | 1 | 0 | 2 / **2** | 0 | 168.32 |
| 9 | `tassadar-dot-product` | tassadar | **PASS** (`508`) | 0 | 0 | 0 | 1 | 0 / 0 | **1** | 15.58 |
| 10 | `tassadar-c-struct-abi` | tassadar | **PASS** (`32`) | 0 | 0 | 0 | 1 | 0 / 0 | **1** | 14.02 |
| 11 | `tassadar-binary-header-checksum` | tassadar | **PASS** (`484`, `/bind`) | 0 | 0 | 0 | 1 | 0 / 0 | **1** | 14.19 |
| 12 | `tassadar-credit-conservation` | tassadar | **PASS** (`650`, MILP) | 0 | 0 | 0 | 3 | 0 / **2** | **1** | 36.96 |

- **Category Breakdown:** **Tassadar `/dev/tassadar` = `4/4` (`100.0%`, `4/4` verified `fenix_exec_receipt.v1` receipts with `loss_mask = 0`)**, **Surgical Bug Fixes = `3/4` (`75.0%`, `3/3` TypeScript/Vitest)**, **Deep Architecture Audits = `1/4` (`25.0%`)**.
- **Aggregate:** **`8/12 (66.7%)` strict pass**, `nativeToolRatio = 0.820`, **`5` live `[DUPLICATE_PROBE_BLOCKED]` short-circuits**, `0` hallucination contradictions, `100%` worktree isolation, `921.61s` total wall-clock, **`$0.00`** published vendor GA API cost.



---

## 6. Milestone 3 Task-Neutral Audit & Long-File Fixes (`382ef146ee`..`92de1fb8b8`) — Live Before/After Delta (`2026-12-27-zeratul-m123-v2-mira.json`)

### A. Strictly Task-Neutral Fixes Shipped (Zero Task Slugs)
1. **`cd`-prefixed read-only `bash` probe normalization (`controllerGates.ts`):** Strips leading `cd <dir> &&` / `set -e;` and `2>/dev/null` before canonicalizing read-only shell probes so repeated `cd ... && rg ...` loops are blocked cleanly (`audit-mobile-pure-gpu`: `11 -> 0` bash calls, `10 -> 0` dupes).
2. **Actionable `read` offset continuation hints (`workingMemory.ts` + `controllerGates.ts`):** When `checkDuplicateProbe` blocks a repeated partial `read` on a cached multi-hundred-line file, returns the exact line count, covered ranges, and `offset: <coveredMax + 1>` hint (unblocking long `.coax`/`.swift`/`.ts` files past the initial read window).
3. **In-stream prose decode repetition-loop guard (`detectStreamDecodeRepetitionLoop` in `controllerGates.ts` + `sessionTurnDriver.ts`):** Aborts `>= 3` consecutive identical prose sentences mid-stream (code-block & markdown-table safe, capped at `2` interrupts/turn) and nudges concrete tool execution.
4. **Code-span-safe audit goal classification & `hard-none` synthesis (`systemOneClient.ts`, `turnHelpers.ts`, `sessionRoundPostModel.ts`, `contextCompiler.ts`):** Strips backticked filenames/identifiers (e.g. `` `apps/psionic-desktop/build.sh` ``, `` `rename` ``) before testing mutation verbs so pure read-only audits are never falsely rejected with `EditEpoch: 0` (`REJECT_PREMATURE`), adds `coax test`/`swift test` to `COMPREHENSIVE_SELFTEST_CMD_RE`, and triggers 1-round `hard-none` synthesis on `>= 6` local read-only audit rounds, `>= 3` duplicate-probe blocks, or `>= 2` post-`[VERIFIED_GREEN]` speculative rounds.

### B. Honest Before / After Mira Live Delta (`12/12` Full Sweep, `$0.00` GA List Cost)

| Metric (`RealRepo-12`, Thelio Mira RTX 4080) | v1 (`6b9cc9fdb9`, `m123-mira.json`) | **v2 (`92de1fb8b8`, `m123-v2-mira.json`)** | Delta |
|:---------------------------------------------|------------------------------------:|------------------------------------------:|------:|
| Strict Binary Pass Rate (`12` tasks) | `8/12` (`66.7%`) | **`8/12` (`66.7%`)** | `0.0 pp` |
| Timeouts (`180s` cap hit) | `2/12` (`audit-fenix-tassadar`, `audit-mobile-pure-gpu`) | **`0/12`** | **`-100%` (`0` timeouts)** |
| Total Wall-Clock (`12` tasks) | `921.61s` | **`690.98s`** | **`-25.0%` (`-230.6s`)** |
| Native Tool Ratio | `0.820` | **`0.904`** | **`+8.4 pp`** |
| `bash` Calls (Total across 12 tasks) | `26` | **`10`** | **`-61.5%`** |
| Duplicate Probes | `14` | **`5`** | **`-64.3%`** |
| Verified Tassadar Receipts (`loss_mask=0`) | `4` (`4/4` tasks) | **`6` (`4/4` tasks)** | **`+2` receipts** |
| Hallucination Contradictions | `0` | **`0`** | `0` |
| Worktree Compliance | `100%` | **`100%`** | `100%` |
| Published Vendor GA API Cost | `$0.00` | **`$0.00`** | `$0.00` |

### C. Remaining Gap Analysis (`29/38 = 76.3%` Sub-Checks in `m123-v2-mira.json`)
- **Two 1-check wording misses (`audit-convex-confect` `6/7` in `69.1s`, `audit-mobile-pure-gpu` `4/5` in `90.5s`):** Both completed cleanly with `0` timeouts (`audit-mobile-pure-gpu` jumped from `0/4` timeout / `11` bash calls to `4/5` checks / `0` bash calls / `0` dupes) and missed only the exact literal `0 useQuery` / `0 WKWebView` phrasing regex.
- **Two raw `<tool_call>` XML text spills (`audit-fenix-tassadar` `103.9s`, `fix-coax-budget-admit` `69.7s`):** Under `octasoup-v46` IQ2_XS, `fix-coax-budget-admit` identified the exact boundary fix (`if init_ms <= 0` → `if init_ms < 0` — and passed `coax test` cleanly in intermediate run `34ca25e`) but emitted an unparsed `<tool_call><function=edit>` text block instead of a structured tool call; `audit-fenix-tassadar` emitted `<tool_call><function=grep>` during the `tools: []` `hard-none` synthesis round. **Next target:** Reject raw `<tool_call>` spills even inside `hard-none` synthesis rounds (1 retry) and test `ChampSoup` (`71.2%` `orig80`) LoRA once archived on Ironwood.

---

## 7. Phase 1 XML Spill Guard + Mira Ironwood Champion Upgrade (`grand_octa_v58champ_60_40` + `Dragoon 2048ctx`) — NEW ALL-TIME `9/12` (`75.0%`) Record (`2026-12-27-zeratul-grand-octa-v3-mira.json`)

### A. Strictly Task-Neutral Phase 1 Fixes & Mira Champion Stack
1. **Raw `<tool_call>` XML Text Spill Recovery & `hard-none` Structural Retry (`controllerGates.ts`, `zeroToolContinuationRecovery.ts`, `sessionRoundPostModel.ts`, `toolInputRepair.ts`):** Recovers valid allowed-tool `<tool_call><function=...>...</function></tool_call>` (including trailing-truncated `</` closings and `oldText`/`newText` aliases) into native structured tool calls when `tools` are active, and triggers a bounded structural plain-prose retry (even on Wire v2 `hard-none` synthesis rounds) whenever raw `<tool_call>` XML leaks into assistant text.
2. **Dragoon Compact Timeout (`dragoonClient.ts`):** Raised `DEFAULT_DRAGOON_COMPACT_TIMEOUT_MS` from `350 ms` → `1,200 ms` (`maxTokens: 96`, env-configurable via `OA_DRAGOON_COMPACT_TIMEOUT_MS`).
3. **Thelio Mira Upgraded Champions (Direct GCS → Mira, `0 B` Mac disk, `:8093` PID `1310810` unchanged before & after via `OA_PSIONIC_QWEN4_LORA`):**
   - **PQ4A `:8093`:** `grand_octa_v58champ_60_40` (`sha256: d5d247e064d23698...`) + `DFlash2 K=7` (`gamma = 1.84 ms/tok`), with `octa_v59s08_55_45` (`403924858a2c2b57...`) also staged.
   - **Dragoon `:8095` (`psionic-dragoon-serve` rebuilt from `OpenAgentsInc/psionic@a4f6ba34` with `DG_MAX_SEQ=2048`):** `Compact-300M v6-2048ctx` (`0fef5fe1...`, `8/10 = 80.0%` live smoke acceptance, `0` timeouts), `Apply-300M v4-2048ctx` (`b8644597...`), and `Tassadar-300M v5.1-Perfect` (`443a8ad9...`, `377 ms`, `162 tok/s`). `Zealot-PRM v4.5-True2048-LUPI` (`c43b02ca...`) staged.

### B. Full `12/12` Live Before / After Delta (`$0.00` Published Vendor GA List Cost)

| Metric (`RealRepo-12`, Thelio Mira RTX 4080) | v1 (`6b9cc9fdb9`) | v2 (`92de1fb8b8`, `octasoup-v46`) | **v3 (`HEAD`, `grand_octa_v58champ_60_40` + XML guard + `Dragoon 2048ctx`)** | Delta vs. v2 |
|:---------------------------------------------|------------------:|----------------------------------:|----------------------------------------------------------------------------:|-------------:|
| **Strict Binary Pass Rate (`12` tasks)** | `8/12` (`66.7%`) | `8/12` (`66.7%`) | **`9/12` (`75.0%`)** | **`+8.3 pp` (NEW RECORD)** |
| **Deep Architecture Audits (`4` tasks)** | `1/4` (`25.0%`) | `1/4` (`25.0%`) | **`4/4` (`100.0%`)** | **`+75.0 pp` (ALL 4 PASS)** |
| **Sub-Checks Passed (`38` total)** | — | `29/38` (`76.3%`) | **`35/38` (`92.1%`)** | **`+15.8 pp` (`+6` checks)** |
| **Timeouts (`180s` cap hit)** | `2/12` | `0/12` | **`0/12`** | **`0` timeouts** |
| **Raw `<tool_call>` XML Text Spills** | — | `2/12` | **`0/12`** | **`-100%` (`0` spills)** |
| **Native Tool Ratio** | `0.820` | `0.904` | **`0.908`** | **`+0.4 pp` (NEW HIGH)** |
| **Duplicate Probes Blocked** | `5` | `6` | **`6`** | `0` |
| **Verified Tassadar Receipts (`loss_mask=0`)** | `4` | `6` | **`5`** (`3/4` pass; `credit-conservation` `4` `exec_vm` calls) | `-1` |
| **Hallucination Contradictions** | `0` | `0` | **`0`** | `0` |
| **Worktree Compliance** | `100%` | `100%` | **`100%`** | `100%` |
| **Total Wall-Clock (`12` tasks)** | `921.61s` | `690.98s` | `832.98s` | `+142.0s` (full audit synthesis) |
| **Published Vendor GA API Cost** | `$0.00` | `$0.00` | **`$0.00`** | `$0.00` |

- **New Flips (`v2 -> v3`):** `audit-convex-confect` (`6/7 -> 7/7 PASS`, `82.25s`), `audit-fenix-tassadar` (`XML spill -> 8/8 PASS`, `83.73s`), and `audit-mobile-pure-gpu` (`4/5 -> 5/5 PASS`, `87.95s`).
- **Remaining 3 Misses (`0` timeouts, `0` XML spills):** `fix-cowfs-rename-rollback` (`115.78s`, `1` edit did not clear test), `fix-coax-budget-admit` (`108.54s`, `8` reads, `0` edits), and `tassadar-credit-conservation` (`103.30s`, `4` `exec_vm` calls missing final `650` assertion). Note also an important operational catch: pinning `OA_PSIONIC_QWEN4_LORA` is required when evaluating non-default LoRAs so `ensureLocalPsionicServer` does not restart `:8093` back to `octasoup-v46`.
