# 05 — Budgeted Specialized Agent Plugins on `Zeratul` (`openagents/issue-closer` Reference Spec)

- **Date:** `2026-12-28`
- **Status:** Canonical Architecture & Implementation Specification (`Waves IC-1`–`IC-4`)
- **Primary Architecture Rule:** **Plugin running on top of `Zeratul`**, NOT a hardcoded domain mode inside `Zeratul` core (*Thin Core, Monetized Edges*).
- **Companion References:**
  - [Plugin System Overview](./README.md) · [01 Manifest & Tiers](./01-manifest-tiers-and-authoring.md) · [02 Runtime & Brokers](./02-runtime-sandboxes-brokers-and-routing.md) · [03 Psionic Gym & Clearing](./03-psionic-gym-evals-and-royalty-clearing.md) · [06 Day-to-Day Zeratul Dev Plugins (`psionic/oa-daytoday-dev`)](./06-daytoday-zeratul-dev-plugins-spec.md)
  - [The OpenAgents Master Plan — Pillar 1 (`Zeratul`)](../master-plan/01-intelligence-and-zeratul.md) · [Pillar 6 (GTM & Agentic npm)](../master-plan/07-gtm-network-effects-and-long-horizon.md) · [Pillar 7 (Anthropic Parity & Harness Laws)](../master-plan/08-anthropic-parity-and-harness-laws.md)

---

## 1. Architectural Decision: Plugin Over `Zeratul` Core

When building a specialized, trainable, budget-governed agent — such as an **Aggressive Issue-Closer** with a **$500 compute budget** that uses local models where helpful while maximizing `google/gemini-4-neon` and `google/gemini-4-carbon` for speed and intelligence — the system splits cleanly along the **Engine vs. Domain Workflow** boundary:

| Responsibility | **Zeratul Core** *(Generic, Reusable by Every Agent)* | **`openagents/issue-closer` Plugin** *(Domain-Specific & Independently Trainable)* |
| :--- | :--- | :--- |
| **Execution Spine** | Hybrid `S1` (`Zealot` / `Dragoon` / `Tassadar`) → `PQ4A` → `Neon`/`Carbon` escalation (`https://openagents.com/api/v1`), `PsionicEngine`, isolated `git worktree` fan-out, durable Effuse `Workflow` replay | GitHub issue discovery (`gh issue list`), file-ownership & dependency DAG construction, coexistence locks, and `NEEDS_OWNER.md` blocker filtering |
| **Budget & Routing Controls** | Monotonic cross-worker `RunBudgetLedger` (`max_cost_usd_e6`, `70%` warn / `85%` conserve / `100%` hard stop), `DelegationPolicy`, `DelegationManagedCeiling` | Issue-closer `DelegationPolicy` preset (`--profile max-speed`, aggressive `Neon`/`Carbon` high-effort bias strictly clamped by user ceiling) |
| **Verification & Safety** | `bypassPermissions` default, `#authority` policy walls, `prepush --replay HEAD`, `ATIF-v2.0` + `zeratul.trace.v1` capture | Acceptance-box assurance gate (refuses `gh issue close` without 100% real command + output receipts) and `async_rewake` verification hooks |
| **Training & Economics** | Generic `ZCT1` cartridge mounting, `$0` `ReAnchor` `DecisionSettingsArtifactV1` profiles, `StackQuarantineGate`, **Psionic Gym** (`ext-eval-v2`), `70/20/10` Hamilton-DAG royalty clearing | Domain `SKILL.md` & gotchas, plugin-specific `ReAnchor` threshold profiles (`frugal`/`balanced`/`max-speed`) over shared **`oa.zealot.route-agy`**, graduating to dedicated **`oa.zealot.route-issue-closer.v1.zct1`** weights only once `ReAnchor` saturates, held-out issue eval suite, and `NIP-CAP` (`30180`) promotion |

**User Experience:** Because `PluginManifestV2` registers slash commands, agent profiles, hooks, and cartridges directly into `psi`, invoking the plugin feels native while keeping core thin and monetizable:

```sh
psi --agent zeratul /issue-closer --budget 500 --profile max-speed
```

---

## 2. Protocol & Data-Model Grounding

### 2.1 Existing Canonical Contracts Reused Verbatim

| Contract / Type | Canonical Location | Role in Budgeted Specialized Agents |
| :--- | :--- | :--- |
| `AgentDefinition`, `Budget`, `CompositionPolicy` (`openagents.agent.spec.v1`) | `protocols/proto/openagents/agent/v1alpha1/definition.proto` · `invocation.proto` | Monotonic resource envelope (`max_cost_usd_e6 = 500_000_000`, `max_wall_ms`, `max_turns`, `max_concurrency`, `max_depth`) where children cannot exceed parent remaining budget |
| `PluginManifestV2`, `ResolvedPluginSnapshot`, `PluginDependencyRef` (`openagents.plugin.manifest.v2` / `snapshot.v2`) | `protocols/proto/coder/openagents-plugin-v2.json` · `packages/shared/src/plugin-vnext.ts` · `apps/psionic-code/src/plugins/manifest.ts` | 4-tier signed plugin packaging, transitive dependency `weightBps` DAG, and content-addressed immutable session snapshot |
| `DelegationPolicy`, `DelegationDefaults`, `DelegationGuardrails`, `DelegationManagedCeiling` | `apps/psionic-code/src/delegates/delegationPolicy.ts` · `delegationRouter.ts` · `apps/psionic-code/src/systemone/zeratulEscalation.ts` | Hybrid model routing (`easyHarness`, `standardHarness`, `escalateHarness`, `deepEscalateHarness`, `fallbackChain`), spend caps, and escalation behavior |
| `ZeratulStackPin` (`zeratul.stack.v1`) & `zeratul.trace.v1` | `packages/agent/src/psionic-engine/zeratul/stackPin.ts` · `telemetry.ts` | Content-addressed pinning of `Zealot` trunk, mounted `ZCT1` cartridges, and `PQ4A` + `DFlash2` executor for reproducible attribution |
| `RSI_CUTOFF_*`, `RsiLeverKind`, `openagents.rsi.service.v1` | `protocols/proto/coder/rsi-service-v1.json` · `packages/shared/src/rsi-service.ts` · `packages/shared/src/autonomous-policy.ts` | `70%` warn (`RSI_CUTOFF_SOFT_70_WARN`), `85%` conserve (`RSI_CUTOFF_SOFT_85_CONSERVE`), `100%` hard stop (`RSI_CUTOFF_TAG_SPEND_CAP`), `evaluateFixIterationBudget`, and 6 trainable levers (`L-A`..`L-F`) |
| `openagents.agent-q.delegation.v1` & `openagents.capability.receipt.v1` | `protocols/proto/coder/agent-q-delegation-v1.json` · `protocols/proto/coax-native/capability-receipt-v1.json` · `packages/agent/src/clearing/capabilityReceipt.ts` | Signed per-worker patch/verify/cost receipts and exact-conservation `70/20/10` royalty settlement |
| `ATIF-v2.0` & 3-Trainer Promotion (`NIP-RUN` `3187`, `NIP-EVAL` `3189`, `NIP-CAP` `30180`) | `packages/shared/src/atif-v2-types.ts` · `apps/psionic-code/src/plugins/eval/{multiTrainerPromotion,promotionGate,waldCi}.ts` | Structured trajectory capture, held-out paired Wald CI verification, and cryptographic promotion into `psionic-defaults` |
| Durable 5-Table `Workflow` & Disjoint Worktrees | `packages/effuse/src/server/workflow.ts` · `packages/agent/src/delegates/worktreeConfinement.ts` · `apps/psionic-code/src/agents/team.ts` | Crash-safe multi-hour issue blitz replay and parallel isolated git worktree execution |

### 2.2 Two Minimal Additive Core Seams Required (`IC-1`)

#### Seam 1 — Declarative `agentProfile` Preset Slot in `PluginCapabilitiesSpec`
Extend `PluginCapabilitiesSpecSchema` (`packages/shared/src/plugin-vnext.ts` + `protocols/proto/coder/openagents-plugin-v2.json`) with an optional `agentProfile` block so a plugin can ship a complete specialized-agent preset while preserving strict authority separation (**`Install ≠ Enable ≠ Grant ≠ Admit`**):

```ts
export const PluginBudgetProfileKind = Schema.Literals([
  "frugal",
  "balanced",
  "max-speed"
])

export const PluginAgentProfileSlotSchema = Schema.Struct({
  id: Schema.String, // e.g. "issue-closer"
  defaultProfile: PluginBudgetProfileKind,
  recommendedBudgetUsdMicros: Schema.Int, // advisory only — NEVER auto-grants spend!
  recommendedPerTaskCapUsdMicros: Schema.Int,
  maxConcurrency: Schema.Int,
  maxFixIterationsPerTask: Schema.Int,
  delegationDefaults: Schema.Struct({
    easyHarness: Schema.String,
    standardHarness: Schema.String,
    escalateHarness: Schema.String,
    deepEscalateHarness: Schema.String
  }),
  cartridgeRef: Schema.optionalKey(Schema.Struct({
    id: Schema.String,
    sha256: Schema.String
  }))
})
```

**Hard Security Invariant:** A plugin's `recommendedBudgetUsdMicros` and `delegationDefaults` are **strictly advisory defaults** — at runtime they are intersected with the user's explicit `--budget` flag and `DelegationManagedCeiling`. A plugin can **never** widen `allowPaidCredits` or raise spend caps above what the user or enterprise policy explicitly granted.

#### Seam 2 — Atomic Cross-Worker Monotonic `RunBudgetLedger`
`delegationPolicy.ts` currently tracks `maxSessionSpendUsd` per single session. For parallel multi-worktree fan-out, add a shared atomic `RunBudgetLedger` service (`packages/agent/src/harness/runBudgetLedger.ts`, backed by `Effuse Db` `SERIALIZABLE` `usd_micros` or SQLite `BEGIN IMMEDIATE`):

- **`reserve(runId, workerId, estimateUsdMicros)`:** Atomically deducts a lease from `remainingUsdMicros`; rejects fail-closed if `remainingUsdMicros < estimateUsdMicros` (`RSI_CUTOFF_TAG_SPEND_CAP`).
- **`settle(leaseId, actualPublishedGaUsdMicros)`:** Commits actual published vendor GA list cost (`tbenchPareto.ts` / `SubagentCompleted` & `zeratul:escalate_done` exact telemetry — including nested subagents) and immediately refunds unused reserved microdollars back to the shared pool.
- **`status(runId)` & Wall-Clock/Stagnation Guards:** Emits deterministic band verdicts (`OK < 70%`, `SOFT_70_WARN >= 70%`, `SOFT_85_CONSERVE >= 85%`, `HARD_100_STOP >= 100%`). When crossing **`85%` (`$425` on a `$500` run)**, the router automatically swaps from the `max-speed` `DecisionSettingsArtifactV1` profile to the `frugal` profile (shifting marginal tasks toward local `PQ4A` / `Neon` while reserving `Carbon` strictly for final blockers). Every worker lease also pairs its USD cap with a hard **`max_wall_ms`** ceiling and Zeratul's **semantic stagnation watchdogs** (normalized inline-script Jaccard dedupe + `>= 8`-round post-edit read-only watchdog) so a 1-char-mutating bash loop can never burn wall-clock time inside an unexhausted USD cap.

> **Pricing Law (`AGENTS.md`):** Every cost estimate, reserve, settlement, telemetry row, and Gym score prices cloud models strictly at **published vendor GA On-Demand list rates** (`Neon`: `$3.00/$0.15/$15.00`, `Carbon`: `$4.00/$0.20/$20.00`, `Helium`: `$1.50/$0.075/$7.50` per `1M` tokens via `https://openagents.com/api/v1`).

---

## 3. Reference Plugin Architecture: `openagents/issue-closer`

### 3.1 Composable Plugin Dependency DAG
`openagents/issue-closer` (`PluginManifestV2`) composes four focused, independently replaceable plugins:

1. **`openagents/issue-planner`** (`declarative` / `sandboxed-mod`): queries open issues, filters owner-blocked items (`NEEDS_OWNER.md`, `status:blocked`), predicts touched file prefixes, and produces a collision-free parallel wave DAG.
2. **`openagents/worktree-swarm`** (`first-party-effect`): spawns isolated `git worktree` lanes (`worktreeConfinement.ts`), binds each worker to a bounded `RunBudgetLedger` lease (`$25` default per issue), rebases onto `origin/main`, and serializes pushes cleanly.
3. **`openagents/assurance-gate`** (`sandboxed-mod`): runs `async_rewake` post-edit typecheck/lint hooks and enforces a fail-closed closure hook that blocks `gh issue close` unless **100%** of acceptance checkboxes have real command + output verification receipts.
4. **`openagents/issue-closer-zealot`** (`data`): supplies domain `SKILL.md` runbooks and **3 `$0`-calibrated `ReAnchor` `DecisionSettingsArtifactV1` threshold profiles** (`frugal`, `balanced`, `max-speed`) mounted over the shared **`oa.zealot.route-agy.v2` / `v4.zct1`** 4-way router — graduating to dedicated **`oa.zealot.route-issue-closer.v1.zct1`** weights only after the 3-condition saturation gate in §4.2 passes.

### 3.2 Durable End-to-End Execution Loop

```mermaid
flowchart TB
    START["psi --agent zeratul /issue-closer --budget 500 --profile max-speed<br/>Freeze ResolvedPluginSnapshot (openagents.plugin.snapshot.v2) + Init RunBudgetLedger ($500)"]
    PLAN["Step 1 (Local S1 / $0): openagents/issue-planner<br/>Fetch Open Issues -> Exclude NEEDS_OWNER / Coexistence Locks -> Build Disjoint File-Ownership Wave DAG"]
    LEASE["Step 2: Reserve Monotonic Worker Leases (RunBudgetLedger)<br/>$25/issue cap · Check 70% Warn / 85% Conserve / 100% Hard Stop · Max 3 Fix Iterations/Issue"]
    FAN["Step 3 (Parallel Worktrees): openagents/worktree-swarm<br/>Isolated git worktree per issue · S1 Pre-Survey (Zealot + Dragoon-Compact + Tassadar, $0)"]
    EXEC["Step 4 (Hybrid Routing via https://openagents.com/api/v1)<br/>Trivial -> local/pq4a ($0) · Standard -> Gemini 4 Neon (high) · Hard/Arch -> Gemini 4 Carbon (high)"]
    GATE["Step 5: Rebase origin/main + openagents/assurance-gate<br/>Real E2E Verify + prepush --replay HEAD -> 100% Acceptance Boxes Verified?"]
    CLOSE["Step 6 (Pass): Push origin/main + Post Receipts + gh issue close<br/>Settle Actual GA Cost -> Emit ATIF-v2.0 + zeratul.trace.v1 + capability-receipt-v1"]
    FAIL["Step 6b (Blocked / Cap Hit): Leave Issue Open Truthfully<br/>Record Exact Blocker / Partial Receipt -> Release Unused Lease -> Continue Next Wave"]

    START --> PLAN --> LEASE --> FAN --> EXEC --> GATE
    GATE -->|"100% PASS"| CLOSE
    GATE -->|"Blocked / 3 Strikes"| FAIL
    CLOSE -->|"Remaining Budget > 0 & Open Issues"| PLAN
    FAIL -->|"Remaining Budget > 0 & Open Issues"| PLAN
```

### 3.3 Hard Safety & Operational Invariants
- **Never edit root checkout:** All writes occur strictly inside ephemeral `../oa-ic-<issue>` worktrees removed upon completion.
- **Never fake-close or stub:** Owner-blocked issues (`NEEDS_OWNER.md`, external credentials, missing hardware) are skipped or updated with truthful receipts — never closed without 100% verified acceptance criteria.
- **Never `--no-verify`:** Every commit includes `Docs-Impact:`, `Co-Authored-By:`, and `Agent:`, and passes `./vendor/coax/coax/web/tool.sh prepush --replay HEAD`.
- **Hardware & Serving Isolation (`#14680`, `#14688`):** Never touch locked prod TEE/TPU VMs (`oa-conf-*`, `oa-serve-*`) or saturate local macOS Metal (`vitest --maxWorkers=4`, `coax mutate --jobs 4`).

---

## 4. Training & Hillclimbing Loop (6-Lever RSI + Psionic Gym)

### 4.1 Optimization Objective
Every candidate update to `openagents/issue-closer` is scored on a held-out corpus of real historical repository issues (replayed at pre-fix commit SHAs with real test suites as ground truth) across **three simultaneous metrics**:
1. **Verified Resolution Velocity:** Valid issues closed per wall-clock hour (`↑`).
2. **Published GA Cost Efficiency:** Valid issues closed per published vendor GA dollar (`↑`, strictly capped inside `$500`).
3. **Zero False-Closure / Zero Regression Rate:** `0` broken `main` commits, `0` fake closures, `0` leaked secrets (`hard gate`).

### 4.2 Stage 0 (`$0.00` `ReAnchor` Pre-Pass) + All Six Trainable `RsiLeverKind` Levers
`ATIF-v2.0` trajectories and `zeratul.trace.v1` attribution logs run a **mandatory `$0.00` numeric optimization pass first** before spending GPU or cloud dollars:
- **Stage 0 — `$0.00` Native `ReAnchor` + `replayOptimizer.ts` Pre-Pass:** Because `packages/shared/src/decision-settings.ts` separates `decision` thresholds/cuts/weights from `questionSetDigest`, `packages/shared/src/reanchor.ts` + `packages/shared/src/decision-calibration.ts` + `apps/psionic-code/src/systemone/replayOptimizer.ts` refit every S1/Neon/Carbon routing cutoff, stall trigger, and `85%` conserve threshold offline via 5-fold SHA-256 group-CV (`expected_loss` weighted by GA cost vs. resolution speed) at **`$0.00` API spend** — avoiding the `9/9` historical free-text prompt-optimization trap ([docs/research/dspy-jev/README.md](../research/dspy-jev/README.md)).
- **`L-A_prompt_context` & `L-B_skill_tool_recipe`:** Refine planner prompts, `SKILL.md` playbooks, and batched read/test recipes (only behind blind holdouts).
- **`L-C_repo_code_harness` & `L-D_operator_policy`:** Tune concurrency, `maxSubagentSpendUsd`, `85%` conserve threshold, and Round-0 proactive `Neon` vs `Carbon` thresholds.
- **`L-E_exact_authority_core`:** Compile deterministic issue-triage, file-collision, and acceptance-receipt parsers into `#authority` Coax / Tassadar verifiers.
- **`L-F_sovereign_lora` (Two-Stage Cartridge Graduation Rule — Reuse + `ReAnchor` First, Fork Weights Only on Saturation):**
  - **Stage 1 (`IC-2` Launch — Zero-Weight-Fork Reuse):** Do **not** train a bespoke `ZCT1` cartridge on `< 500` trajectories (small-corpus SFT overfits, and `issue-closer` shares the same underlying S1/Neon/Carbon/Epic semantic geometry as `oa.zealot.route-agy` with a shifted speed-vs-cost `expected_loss` matrix). Instead, mount shared **`oa.zealot.route-agy.v2` / `v4.zct1`** (after `auditPostNullspaceBiasCalibration`) and ship plugin-specific **`DecisionSettingsArtifactV1`** profiles (`frugal` / `balanced` / `max-speed`, auto-switching to `frugal` at `85%` `RunBudgetLedger` utilization) fitted at `$0` via 5-fold **`issueId` group-CV**.
  - **Stage 2 (`IC-3` Graduation — Dedicated `oa.zealot.route-issue-closer.v1.zct1`):** Fork dedicated `~1.75 MB` orthogonal `Null(U_benign)` weights (`< 90 s` on Ironwood TPU7x or community `W5 DiLoCo`) **only when all three gates hold**: (1) `>= 500` verified `ATIF-v2.0` issue trajectories exist, (2) 6-second **`probe_0p5`** confirms issue-specific features (`issue_body`, touched-file DAG, CI failure logs) are linearly separable (`AUROC >= 0.90`, `Brier <= 0.25`), and (3) paired 95% Wald CI proves the forked cartridge strictly beats `route-agy + ReAnchor` on `issues/hr` or `issues/$`.

### 4.3 Sealed Promotion & `70/20/10` Royalty Settlement
Every new plugin or cartridge release must clear **`multiTrainerPromotion.ts`** (`apps/psionic-code/src/plugins/eval/multiTrainerPromotion.ts`) and **`StackQuarantineGate`**:
1. Primary + chronologically-after disjoint held-out issue suites (`ext-eval-v2` + paired 95% Wald CI + SPRT early-stopping).
2. Emits signed **`NIP-RUN` (`3187`)**, **`NIP-EVAL` (`3189`)**, **`NIP-CAP` (`30180`)**, and `openagents.rsi.promotion-receipt.v1` receipts before promoting into `psionic-defaults`.
3. Every production run emits `openagents.capability.receipt.v1` so authors of the top-level plugin, sub-plugins, and `ZCT1` routing cartridge earn automatic exact-conservation **`70/20/10` Hamilton-DAG royalties**.

---

## 5. Implementation Waves & Verification Gates (`IC-1` → `IC-4`)

| Wave | Scope | Concrete Acceptance Gate |
| :---: | :--- | :--- |
| **`IC-1`** | Add `RunBudgetLedger` (`packages/agent/src/harness/runBudgetLedger.ts`) + optional `agentProfile` slot in `plugin-vnext.ts` & `openagents-plugin-v2.json` | `@anomaly/tear` DST proof verifying exact `usd_micros` conservation and `0` overspend across `16` concurrent simulated subagents racing on a `$500` budget; `tool.sh wire-check` `0` errors; clamping test proving plugins cannot widen user spend caps |
| **`IC-2`** | Ship `openagents/issue-closer` (`PluginManifestV2`), durable Effuse `Workflow` coordinator, `openagents/assurance-gate`, and `/issue-closer --budget <usd> --profile <frugal\|balanced\|max-speed>` CLI | E2E dry-run + live test on a synthetic multi-issue fixture repo verifying disjoint worktrees, `70%`/`85%`/`100%` cutoff behavior, crash/resume replay, and refusal to close an issue with a failing check |
| **`IC-3`** | Build held-out historical-issue Psionic Gym suite (`ext-eval-v2`), mine `ATIF-v2.0` traces, fit `$0` `ReAnchor` `frugal`/`balanced`/`max-speed` profiles over `oa.zealot.route-agy`, and (once `>= 500` traces + `probe_0p5 >= 0.90` AUROC hold) train & promote `oa.zealot.route-issue-closer.v1.zct1` via `multiTrainerPromotion.ts` | Paired 95% Wald CI proving statistically significant lift in **issues closed/hr** and/or **issues closed/GA $** over uncalibrated baseline (`route-agy + ReAnchor` first; forked `ZCT1` must strictly beat `route-agy + ReAnchor`) with `0` regressions |
| **`IC-4`** | Live production dogfood run against real open issues with strict `$500` cap | Real pushed commits + verified issue closures + signed `ATIF-v2.0` & published-GA-list cost receipt archived in `evals/` |
