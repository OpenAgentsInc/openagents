# Delegation Brief — Wire Psionic Agent `Zeratul` v0 into `PsionicEngine` & Psionic Code (`Shift+Tab`, PQ4A Default, Zealot Auto-Download)

**Target Repo:** `OpenAgentsInc/openagents` (`origin/main`)  
**Scope:** `packages/agent/src/psionic-engine/`, `packages/agent/src/sidecars/`, `apps/psionic-code/src/`  
**Parent Specification:** [`docs/psionic/2026-12-23-zeratul-system-one-agent-spec.md`](../2026-12-23-zeratul-system-one-agent-spec.md) (`ZRT-01` + `ZRT-02`)  
**Parallel Workstream Boundary:** A sibling agent owns live **Ironwood TPU7x training** (`oa-rsi-tpu7x-1t-s-168h-my0wv0ak`: `Zealot-Large-350M`, 10× `ZCT1` v3 cartridges, `DFlash2`, `PQ4A v25`, `Tassadar`, `Dragoons`) and `OpenAgentsInc/psionic` native kernel/trainer code. **Your job is strictly the TypeScript / Effect v4 `PsionicEngine` + `apps/psionic-code` terminal runtime, `Shift+Tab` selection, PQ4A default, and Zealot + `ZCT1` auto-download/boot integration** so we can immediately test, run, and benchmark `Zeratul` in Psionic Code today with what is already trained and ready!

---

## 1. Non-Negotiable Contract & Worktree Setup

1. **Read `AGENTS.md` and `INVARIANTS.md` first.** Never edit `/Users/christopherdavid/work/openagents`; work in a fresh worktree and push directly to `origin/main` when verified:
   ```bash
   git -C /Users/christopherdavid/work/openagents fetch origin main
   git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-zeratul-v0 origin/main
   ```
2. **Do NOT touch:** `vendor/psionic`, `vendor/coax`, `apps/psionic-mobile`, or any GCP/TPU/Ironwood VMs/scripts.
3. **100% Effect v4 + `@openagentsinc/*` discipline:** Follow `.agents/skills/effect/SKILL.md`, keep `local-psionic` v0.2 cloud dead-code elimination intact (`#capabilities/cloud` / `#capabilities/delegates`), and route any cloud System Two escalation strictly through `https://openagents.com/api/v1`.
4. **Done = Real Terminal App Works E2E:** Unit tests and typecheck are necessary, not sufficient — launch real `apps/psionic-code`, verify `Shift+Tab` cycles onto **`Zeratul`**, verify **`Zeratul` is default when local `PQ4A` is installed**, verify Zealot + `ZCT1` auto-download/boot, and run real multi-step tool turns + telemetry emission end-to-end!

---

## 2. Architecture: Exactly How `Zeratul` Connects to `PsionicEngine`

**CRITICAL DESIGN RULE: `Zeratul` MUST live INSIDE `PsionicEngine` (`packages/agent/src/psionic-engine/`), NEVER as a separate forked turn loop inside `apps/psionic-code`.**

### Why?
Look at `packages/agent/src/psionic-engine/TurnLoopService.ts`:
`PsionicEngine` is the **single authoritative Effect v4 agent engine** shared across `apps/psionic-code` (TUI, `-p`, `acp`, `remote`), `OpenAgentsEngine` / Desktop, Mobile-paired daemons, and Cloud Sandboxes. It already owns:
- `PermissionService` (Layer-0 `#authority` approval rules, permission modes, sealed plan ceilings)
- `HookRunnerService` (pre-/post-tool hooks, taint tracking)
- `ToolPipeline` & `StreamingToolExecutorService` (JSON-Schema repair, concurrent reads / serial writes, `75 ms` stdout tail, `1 Hz` progress, `Ctrl+B` background promotion via `TaskRuntimeService`, output spill)
- `TurnSnapshotsService` & `FileStateCache` (pre-turn/pre-edit checkpoints & file coherency)
- `SessionEventBus` & `DurableTelemetry` (live TUI streaming, `Esc` uninterruptible abort commits, `ATIF-v1.8` traces)
- `SubagentService` (delegating System Two work to `psionic-local`, `psionic-cloud`, `antigravity-acp`, and future `psionic-pylon` mesh devices)

### The Clean Seam Inside `PsionicEngine`

Today, `TurnLoopService` has one implicit context strategy: **`kv-append`** (`TurnContextBuilder` preserves the deterministic 12-tool static PQ4A KV prefix + `CompactionService` appends every round to an ever-growing transcript).

Introduce an explicit **`TurnExecutionStrategy`** on `PsionicEngine` turn requests (`"kv-append" | "zeratul-crafted"`, defaulting to `"kv-append"` for raw models and `"zeratul-crafted"` whenever the selected primary target is `Zeratul`):

```text
PsionicEngine (packages/agent/src/psionic-engine/)
 ├── TurnLoopService.ts            ← SINGLE shared loop (permissions, hooks, tools, snapshots, abort, subagents)
 │    ├── strategy === "kv-append"
 │    │    └── TurnContextBuilder + CompactionService  (used by raw Neon, raw PQ4A, and KV-warm S2 subagents)
 │    └── strategy === "zeratul-crafted"
 │         └── zeratul/
 │              ├── stackPin.ts          ← ZeratulStackPin Schema (`zeratul.stack.v1`) + SHA-256 verification
 │              ├── workingMemory.ts     ← External persistent GoalSpec, recall(path,a,b), edit/test epochs
 │              ├── systemOneClient.ts   ← Calls local Zealot `/v1/systemone`, `/v1/cartridges`, `/v1/zealot/cartridge`
 │              ├── rlmRuntime.ts        ← Bounded programmatic slicing + packed Zealot line/file sweeps
 │              ├── contextCompiler.ts   ← Builds fresh 1K–4K bespoke messages + minimal selected tools per round
 │              └── telemetry.ts         ← Emits `ZeratulTelemetryFrame` (`zeratul.trace.v1`) via DurableTelemetry
 └── TurnStepExecutor.ts           ← Streams PQ4A (or escalated System Two target) unchanged!
```

**What this seam guarantees:**
1. **Zero duplicated harness plumbing:** `Zeratul` automatically gets `PsionicEngine`'s permissions, hooks, streaming bash/edit tools, `Ctrl+B` background jobs, snapshots, `Esc` abort safety, and TUI/ACP/headless parity for free.
2. **Ephemeral crafted contexts at the root, KV-warm subagents when delegated:** When `strategy === "zeratul-crafted"`:
   - `TurnLoopService` skips append-only `CompactionService` cascades and does **not** carry stale prior tool dumps across rounds.
   - Before each round, `ZeratulContextCompiler` queries `ZeratulWorkingMemory` + live `Zealot` (`Superpose 4×`: `Route`, `MetaAttn`, `Flag-Sec`, `Verify`, plus `Evidence` `<|cand|>`) and hands `TurnStepExecutor` a fresh, laser-focused **`1K–4K` token message array** containing:
     `[GoalSpec] + [Zealot-Evidence ranked file spans via recall()] + [Zealot-MetaAttn pruned error logs] + [Only the tools selected for this step]`.
   - After each round's tool execution (still executed by `PsionicEngine`'s `StreamingToolExecutorService` + `ToolPipeline`!):
     - Run `oa.zealot.flag-sec.v2` over any edited diff lines and inject warnings into Working Memory.
     - Prune verbose test/build stdout via `oa.zealot.meta-attn.v2` before storing in Working Memory.
     - Before accepting assistant completion (`stop`), run `oa.zealot.verify.v2` + `Zealot-Gate` — if a test failed, was masked (`|| true`), or zero verification ran after edits, inject a crisp verification directive into Working Memory and continue the loop.
     - If `oa.zealot.route.v2` returns `DEEP_FRONTIER` (high confidence) or user explicitly delegates, invoke `SubagentService` (`antigravity-acp`, `psionic-cloud` `Neon`, local models, or connected Pylons) — **which executes internally with `strategy: "kv-append"` so System Two subagents keep their own warm KV cache!**
3. **Every OpenAgents client benefits:** Because `Zeratul` lives in `packages/agent/src/psionic-engine/zeratul/`, Psionic Code TUI, `-p` headless, Terminal-Bench harness (`tbench`), ACP server, and Desktop/Mobile-paired daemons all share one implementation.

---

## 3. Concrete Deliverables (Must-Ship Requirements)

### Deliverable 1 — First-Class `Zeratul` Target in `Shift+Tab` + Default When Local `PQ4A` Is Installed

**Files to inspect & update:**
- `apps/psionic-code/src/chat/primaryModelCycle.ts` (`buildPrimaryModelCycleList`, `selectNextPrimaryModel`)
- `apps/psionic-code/src/chat/provider.ts` (`AvailableModelOption`, `ChatEndpoint` — add optional `readonly executionStrategy?: "kv-append" | "zeratul-crafted" | undefined`)
- `apps/psionic-code/src/chat/session/sessionPolicyAndModelControls.ts` & `apps/psionic-code/src/tui/clientSession.ts` (`cyclePrimaryModel`)
- `apps/psionic-code/src/tui/composerController.ts` & `apps/psionic-code/src/tui/keymap.ts` (`shift+tab` → `global.cyclePrimaryModel`)
- `apps/psionic-code/src/chat/preferences.ts` & startup default resolution (`apps/psionic-code/src/chat/provider.ts` / `localPsionic.ts`)

**Exact Behavior Required:**
1. Define canonical target **`psionic/zeratul`**:
   - `id: "psionic/zeratul"`
   - `label: "Zeratul"` (display badge: `Zeratul · PQ4A + Zealot` in picker/status strip)
   - `provider: "psionic-local"` (reuses the running local `PQ4A` `baseUrl` and `psionic-qwen4-serve` process — **zero double-loading of 30 GB weights!**)
   - `executionStrategy: "zeratul-crafted"`
   - `aliases: ["zeratul", "psionic/zeratul", "agent/zeratul"]`
2. **`Shift+Tab` Cycle Order:**
   - Whenever local `PQ4A` is installed & ready (loaded or auto-bootable), **`psionic/zeratul` MUST appear FIRST in `buildPrimaryModelCycleList()`**, immediately followed by raw `PQ4A` (`kv-append`), then Cloud (`Gemini 4 Neon`, `Gemini 4 Carbon`, `Gemini Helium`) and any other live models:
     `Zeratul (PQ4A + Zealot)` → `PQ4A (KV-Warm)` → `Gemini 4 Neon` → `Gemini 4 Carbon` → … → wraps cleanly back to `Zeratul`.
   - Pressing **`Shift+Tab`** switches between `Zeratul` and raw `PQ4A` **instantaneously** (`0 ms` model reload, since both talk to the same warm `psionic-qwen4-serve` daemon!).
   - Also support `/agent zeratul`, `/model zeratul`, and CLI `--agent zeratul` / `--model zeratul`.
3. **Default Choice Rule:**
   - On startup, if the user has **local `PQ4A` installed** (`discoverInstalledLocalPsionicModels()` detects PQ4A) and has **not explicitly pinned a different model** in stored preferences (`readStoredPreferences()`), **default the active session to `psionic/zeratul`** (NOT raw `PQ4A`, and NOT cloud)!
   - If the user later presses `Shift+Tab` or runs `/model neon` / `/model pq4a`, respect their choice for the session (and persist if `/model` saves preference).

---

### Deliverable 2 — Auto-Download & Boot `Zealot` + `ZCT1` Cartridges (Just Like `PQ4A`)

**Files to inspect & update:**
- `packages/agent/src/sidecars/catalog.ts` (already defines `ZEALOT_GATE_96M_Q8_V1_SPEC` at line 1547 with SHA-256, HF URL, and `BEP-52` `swarm` locators!)
- `packages/agent/src/sidecars/modelPacks.ts` (already has `FirstRunLocalRecommendation.decisionPack?: PlannedLocalModelPack` at line 75!)
- `packages/agent/src/sidecars/binaryResolver.ts` (add `"psionic-zealot-gate-serve"` to `ensurePsionicReleaseBinaries` alongside `psionic-qwen4-serve`)
- `apps/psionic-code/src/chat/modelManager.ts` & `apps/psionic-code/src/chat/localPsionic.ts`

**Exact Behavior Required:**
1. **Pin `ZCT1` v2 Cartridges in `catalog.ts`:**
   Add `ZEALOT_CARTRIDGES_V2_COMPANIONS` (`PsionicCompanionFile[]`) for the 5 ready Wave-1 v2 native `.zct1` cartridges (`~1.67 MB` each, stored in `~/.openagents/models/zealot-gate-96m-q8-v1/cartridges-v2/` or `cartridges-v2-psionic-native/`):
   - `oa.zealot.evidence.v2.zct1` (`1,748,712 B`, sha256 `12972374829d45a8fa39938bb10df2506c22363c1ffe897bd4a2ce9d6ffbf0b2`)
   - `oa.zealot.flag-sec.v2.zct1` (`1,753,368 B`, sha256 `876a5689520ed2b68fe82e8999966f3dc37c76b9b62e935aec8517d5618708f3`)
   - `oa.zealot.meta-attn.v2.zct1` (`1,751,040 B`, sha256 `018ac1e13803d2bd1da54de4a6059cbf34cbbc328b0a2fb1c1181f601dc1e1b1`)
   - `oa.zealot.verify.v2.zct1` (`1,750,264 B`, sha256 `882ffcf4e7ebdeb7d48606ce4097d4066211a5c8972fa8fcf24b690c8850f778`)
   - `oa.zealot.route.v2.zct1` (`1,750,264 B`, sha256 `3e711b3e347a4b7961cc7f693c799477d2571dcff2f4f41a658e4a776d05a5e1`)
   *(Verify/support existing local `~/.openagents/models/zealot-gate-96m-q8-v1/cartridges-v2/` and `cartridges-v2-psionic-native/` directories first so warm developer hosts work immediately without re-downloading!)*
2. **Register `ZEALOT_SYSTEM_ONE_PACK` in `modelPacks.ts`:**
   - Total size: `~104 MB` (`95.2 MB` `.zq8` + `130 KB` `.zbpe` + `~8.4 MB` for 5× `.zct1` cartridges).
   - Attach it as `decisionPack` on `FirstRunLocalRecommendation` (`tier: "pq4a-ready"`) so First-Run Experience & `/models` download **both `PQ4A` AND `Zealot + Cartridges`** via the exact same resumable `openagents-swarm` + HF `Range` + SHA-256 verification pipeline (`downloadLocalModelPack`).
3. **Auto-Download & Auto-Boot on Zeratul Selection (`ensureZeratulStackReady`):**
   - When the user boots into `Zeratul` (or switches to `Zeratul` via `Shift+Tab`), check if `psionic-zealot-gate-serve`, `zealot-gate-96m-q8-v1.zq8`, `zealot-bpe-32k.zbpe`, and the 5 `ZCT1` cartridges are present on disk.
   - If any file is missing, trigger the same background resumable downloader (`downloadLocalModelPack` / `ensurePsionicReleaseBinaries`) with live TUI progress status (`Downloading Zealot System One (104 MB)…`), verify SHA-256, and launch `psionic-zealot-gate-serve` on loopback (`:8094` or free port).
   - **Non-blocking graceful degradation:** While the 104 MB download finishes (or if offline without weights), `Zeratul` NEVER crashes or blocks chat — it falls back cleanly to Layer-1 deterministic rules + crafted contexts on `PQ4A` and hot-attaches `Zealot` the moment `/health` returns `200`.

---

### Deliverable 3 — Working `Zeratul` v0 Core Inside `PsionicEngine` (`packages/agent/src/psionic-engine/zeratul/`)

Implement the clean, modular v0 slice using everything **already trained and live today**:

1. **`stackPin.ts`:** Effect `Schema` for `ZeratulStackPin` (`zeratul.stack.v1`) recording active trunk SHA-256, mounted `ZCT1` cartridge IDs + SHAs, base executor (`PQ4A` variant + LoRA SHA + `DFlash2` status), and degradation state.
2. **`workingMemory.ts`:** External structured state (`ZeratulWorkingMemory`) surviving across rounds independently of the LLM prompt:
   - `goalSpec`: original user goal, extracted acceptance criteria, constraints
   - `fileCache`: map of `path → { sha256, totalLines, slicesRead }` powering `recall(path, a, b)` (never re-reading identical unchanged ranges!)
   - `evidenceScores`: ranked candidate file paths from `oa.zealot.evidence.v2`
   - `editHistory`: touched files, diff summaries, `oa.zealot.flag-sec.v2` line findings
   - `verificationHistory`: executed test/check commands, exit codes, `oa.zealot.meta-attn.v2` pruned failure lines
   - `roundBudget`: step counter + read-only-streak transition cue (preventing read-only paralysis `#13444`)
3. **`contextCompiler.ts`:** Compiles a fresh, minimal **`1K–4K` token crafted prompt** before each `TurnStepExecutor` round:
   - Includes ONLY: `GoalSpec` + relevant `WorkingMemory` summary + top `Zealot-Evidence` / recalled code slices + pruned `MetaAttn` error lines + `Flag-Sec` warnings (if any) + minimal tool subset for the current phase.
   - Emits `craftedContextTokens` and `savedTokensVsAppend` in turn telemetry so we can directly compare `Zeratul` vs raw `PQ4A`!
4. **`rlmRuntime.ts` (v0):** Bounded programmatic repo/log slice helper that chunks large files/logs (`> 2K` tokens) and fans them across packed `Zealot` calls (`POST /v1/zealot/cartridge` / `/v1/systemone`) instead of dumping raw 50 KB logs into `PQ4A`.
5. **`telemetry.ts`:** Appends `ZeratulTelemetryFrame` (`zeratul.trace.v1`) per turn to the session trace (compatible with `ATIF-v1.8` & `/earn` scrubbing via `Zealot-Redact`) capturing: `stackPin`, `zealotLatenciesMs`, `craftedContextTokens`, `evidenceHitRate`, `flagSecFindings`, `verifyRejects`, `system2Escalations`, and `outcome` — ready to feed our daily Ironwood training attribution loop!
6. **TUI Status Strip Integration (Darklit v2):** Show a compact, zero-wordiness status cue when `Zeratul` is active (e.g., `Zeratul · S1 1.2ms · 2.1K ctx`) respecting `DESIGN-BIBLE.md` word budgets.

---

## 4. Verification & Acceptance Checklist (All Required Before Push)

Run every check inside your worktree and report exact commands + real output:

1. **Typecheck & Package Tests:**
   ```bash
   pnpm check:packages && pnpm test:packages
   pnpm --dir apps/psionic-code check
   pnpm --dir apps/psionic-code test:local
   pnpm --dir apps/psionic-code test:cloud
   pnpm --dir apps/psionic-code verify:purity
   ```
2. **Tear PBT / DST Coverage (`AGENTS.md` `#14845`):**
   - Add `packages/agent/src/psionic-engine/zeratul/__tests__/zeratulWorkingMemory.pbt.test.ts` (idempotent `recall()`, monotonic edit/verify epochs, zero unbounded context growth) AND a registered `*.tear.ts` model test with a harness-only planted bug verifying `Shift+Tab` cycle invariants + `Zeratul` Layer-1 safety dominance + `Esc` abort durability (`failOnLeakedTimers: true`).
   - Run `pnpm test:tear && pnpm test:tear:dst && pnpm test:tear:pins:check`.
3. **Unit Tests for `Shift+Tab` & Auto-Download:**
   - Test `buildPrimaryModelCycleList` / `selectNextPrimaryModel` verifying:
     - When local `PQ4A` is installed → `psionic/zeratul` is index `0` and default selection.
     - `Shift+Tab` cycles `Zeratul → PQ4A → Neon → Carbon → Zeratul` without reloading `PQ4A`.
     - When `PQ4A` is NOT installed → `psionic/zeratul` does not falsely claim ready; selecting it prompts/triggers download.
   - Test `ZEALOT_SYSTEM_ONE_PACK` manifest SHA-256 verification and graceful degradation while downloading.
4. **Real Live Terminal E2E Verification (Required by `AGENTS.md`):**
   - Boot real `apps/psionic-code` against local `PQ4A` + `psionic-zealot-gate-serve` (`~/.openagents/bin/psionic-zealot-gate-serve` + `~/.openagents/models/zealot-gate-96m-q8-v1`).
   - Confirm startup defaults to **`Zeratul`** when local `PQ4A` is detected.
   - Exercise real **`Shift+Tab`** cycling between `Zeratul` and `PQ4A` (and cloud if authed).
   - Run a real coding prompt through `Zeratul` in a temp git repo: verify `Zealot` cartridges fire (`Evidence`, `MetaAttn`, `Flag-Sec`, `Verify`), crafted context stays compact (`< 4K` tokens across multi-step tool calls), real file edit + test execution completes cleanly, and `zeratul.trace.v1` telemetry is emitted.
5. **Rebase, Check `git show --stat`, Push to `origin/main`, Clean Up Worktree:**
   - End commit with `Docs-Impact: none (internal runtime/CLI agent mode, no public /docs drift)` (or update `apps/web/content/docs` if CLI flags changed), `Co-Authored-By:`, and `Agent:`.
   - `git fetch origin main && git rebase origin/main && git push origin HEAD:main`, then `git worktree remove`.
