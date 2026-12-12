# Stage 2A · Lane 2 Delegation Brief — Physics-Gated `Mode S2` (`< 15–80 ms` RTT, `>= 70B`) Hybrid Stage/Expert Splits & `Mode S3` (`>= 80 ms` WAN) `mesh-moa` (`OO-11` / `psionic#1242`)

You are **Lane S2A-L2** of the 3-lane **Stage 2A ("One Organism" Multi-Node Topologies)** push, running alongside active Wave 1 Lanes 1 & 3 and sibling Stage 2A Lanes 1 & 3. Your mission is to ship **`OO-11`** ([`OpenAgentsInc/psionic#1242`](https://github.com/OpenAgentsInc/psionic/issues/1242), under Master Epic [`openagents#14665`](https://github.com/OpenAgentsInc/openagents/issues/14665)):
1. **Mode S2 (`dense_split` & `sparse_expert` in `psionic/lib/mesh/hybrid-split-moa.coax`):** Enforce strict `#authority` link-RTT & model-size physics (`rtt_ms < 15` for `P0` interactive, `< 80` for `P1`/`P2` batch; `model_params_b >= 70` or `vram_required > single_node_vram`), downstream-first stage readiness + topology generation fencing (`Ch 190`), and **hybrid GDN+QSA boundary wire framing** (keeping `O(1)` recurrent GDN states 100% stage-local while transmitting typed `(topology_gen, seq_pos, residual[T,D], shared_kv_sideband)` frames + per-stage `Ch 195` `PkReceipt` digests!).
2. **Mode S3 (`model: "mesh-moa"` / `@moa` in `meshMoaCoordinator.ts` + `oaFleetRouter.ts` + `inferenceRoutes.ts`):** High-RTT (`>= 80 ms` WAN) parallel whole-request fan-out across `N = 3..8` independent `Mode S1` Pylons (`0` per-token WAN stalls!), deterministic consensus/code/decision arbiter, and hedged Cloud TPU / top-XP Pylon conflict reducer.

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

Four sibling agents (`W1-L1`, `W1-L3`, `S2A-L1`, `S2A-L3`) are running concurrently. Stay strictly inside your lane:

- **Git Worktrees (NEVER edit `/Users/christopherdavid/work/openagents` or `/Users/christopherdavid/work/psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/psionic fetch origin main
  git -C /Users/christopherdavid/work/psionic worktree add /Users/christopherdavid/work/psionic-s2a-lane2-split origin/main
  git -C /Users/christopherdavid/work/openagents fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-s2a-lane2-split origin/main
  ```
- **Exclusive Allowed File Write Scope:**
  - **`OpenAgentsInc/psionic`:**
    - New `psionic/lib/mesh/hybrid-split-moa.coax` (`#authority`, importing `../ergo/stage-wire.coax`, `../stage-plan.coax`, `../stage-life.coax` as read-only dependencies — **NEVER edit book-sliced files `stage-run.coax`, `stage-plan.coax`, `stage-life.coax`, or `route.coax`** so `check-books.sh --check` stays 100% intact!)
    - New `psionic/tests/hybrid_split_moa_test.c` (2-process socket/pipe `dense_split` parity test)
    - `psionic/check.sh` *(register `psionic/lib/mesh/hybrid-split-moa.coax` — you are the sole Stage 2A writer of `psionic/check.sh`)*
  - **`OpenAgentsInc/openagents`:**
    - `apps/web/src/server/lib/oaFleetRouter.ts` and `apps/web/src/server/lib/oaFleetRouter.test.ts`
    - New standalone `apps/web/src/server/lib/meshMoaCoordinator.ts` and `apps/web/src/server/lib/meshMoaCoordinator.test.ts`
    - `apps/web/src/server/routes/inferenceRoutes.ts` and `apps/web/src/tests/InferenceRoute.test.ts`
- **FORBIDDEN Files & Hardware:**
  - Do **NOT** edit `psionic/lib/mesh/pylon-audit.coax`, `inferenceUpstreamDispatch.ts`, `oaciSwarmDispatch.ts`, or `SwarmXpRewardsService.ts` (owned by **Lane S2A-L1**).
  - Do **NOT** edit `CreditLedgerService.ts`, `MeshService.ts`, `runtime/pay/**`, or `apps/cli/pylon-settle.coax` (owned by **Lane S2A-L3**).
  - Do **NOT** edit `psionic/platform/qwen4-*`, `psionic/lib/tpu/*`, or `psionic/lib/qwen4/*` (`W1-L1` & `W1-L3`).
  - Dedicated loopback ports: **`19501–19510` ONLY** · Scratch dir: `/tmp/oa-s2a-lane2` · CPU cap: `COAX_JOBS_LOAD=4`, `-j4` · **`0 GB` GPU**.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 1242 -R OpenAgentsInc/psionic`, `psionic/lib/{stage-plan,stage-life}.coax`, `psionic/lib/ergo/{stage-wire,stage-run}.coax`, `runtime/local/pylon-route-policy.coax`, and `apps/web/src/server/lib/oaFleetRouter.ts` first.

### Step 1: `#authority` Hybrid Split Physics, Fencing & Per-Stage Receipts (`psionic/lib/mesh/hybrid-split-moa.coax`)
1. Write `#test` and `#forall` checks first, then implement `#authority` `hybrid-split-moa.coax`:
   - **Physics & Tier Admission (`hsm_admit_split_topology`):**
     - Require `n_stages >= 2 && n_stages <= 8`, strictly contiguous layer ranges covering `[0, total_layers)` with `0` gaps/overlaps, downstream-first `stage_ready[i] == true` for all `i` before publishing `stage_0`, and monotone `topology_gen`.
     - Enforce RTT ceilings over max inter-stage hop RTT: `P0` interactive requires `max_hop_rtt_ms < 15`; `P1`/`P2` async/batch requires `max_hop_rtt_ms < 80`; `>= 80 ms` refuses `dense_split`/`sparse_expert` fail-closed (`HSM_REFUSE_HIGH_RTT_USE_MOA`).
     - Enforce uniform `stage_at_level[i] >= req_min_at_level` and `@private` allowlist membership across **every** stage `0..n_stages-1` (zero mid-pipeline trust downgrade!).
   - **Hybrid GDN+QSA Stage Wire Contract & `Ch 186` Law 1 Exactness:**
     - Prove and test a multi-layer **hybrid GDN (recurrent state kept strictly stage-local!) + QSA (attention + shared-KV sideband)** 2-stage split where `Stage 0 [0..L/2)` → wire frame `(topology_gen, req_id, seq_pos, residual, shared_kv)` → `Stage 1 [L/2..L)` matches the single-node unsplit hybrid forward pass **bit-for-bit across multi-token autoregressive steps** (`f32_bits` / greedy token equality), rejecting stale `topology_gen` fenced frames (`Ch 190`) and emitting per-stage `(stage_idx, input_sha256, output_sha256, weight_bytes, kv_bytes)` `PkReceipt` records compatible with `psionic@c93b2e1d` N-leg settlement!
   - **Mode S3 `mesh-moa` Deterministic Consensus Policy (`hsm_arbitrate_moa`):**
     - Score `N = 2..8` candidate completions using deterministic verification signals (`exec_exact_ok`, `tool_schema_valid`, normalized token/AST consensus cluster, and `pylon_xp_level` tie-break), returning either `HSM_MOA_SHORT_CIRCUIT_WINNER` (skipping reducer LLM call when `>= ceil(N/2)+1` candidates agree + pass deterministic checks!) or `HSM_MOA_ESCALATE_REDUCER` (selecting hedged top-2 reducer targets).
2. Run `./coax/bin/coax test psionic/lib/mesh/hybrid-split-moa.coax`, `./coax/bin/coax mutate psionic/lib/mesh/hybrid-split-moa.coax --root-only` (`0` surviving mutants!), build & run `psionic/tests/hybrid_split_moa_test.c` across a real 2-process socket/pipe boundary (`32/32` greedy token match!), and verify `./coax/web/tool.sh check-books --check` passes.

### Step 2: `Mode S2` Planner & `Mode S3` `meshMoaCoordinator.ts` (`openagents`)
1. Obey strict Effect v4 + `@effect/tsgo` + Oxlint discipline (`0` `console.*`, `0` `Date.now()` — use `Clock`, `0` `*Unsafe`, `0` `new Promise`).
2. Upgrade `apps/web/src/server/lib/oaFleetRouter.ts` to plan `Mode S2` multi-stage routes (`PYLON_PROD_DENSE_SPLIT` / `PYLON_PROD_SPARSE_EXPERT`) when a `>= 70B` model (or explicit `@split`) is requested and candidate Pylons satisfy `rttMs < 15` (`P0`) / `< 80` (`P1`/`P2`) + uniform `AtLevel`, refusing `P0` `rttMs >= 15` splits fail-closed.
3. Build `apps/web/src/server/lib/meshMoaCoordinator.ts` and mount `model: "mesh-moa"` (and `<model>@moa` selector) in `apps/web/src/server/routes/inferenceRoutes.ts`:
   - Fans out the prompt concurrently across `N = 3` (configurable `3..6`) distinct `PLANE_3` `Mode S1` Pylons (`RTT >= 80 ms` WAN welcome — `0` inter-token WAN hops!).
   - Runs deterministic `<tool_call>` / `<exec_call>` / exact-consensus arbitration (`hsm_arbitrate_moa` mirror): if consensus + schema checks hold, streams the winner immediately; on conflict, streams synthesized resolution from a hedged Cloud TPU (`PLANE_2`) or top-XP reducer Pylon with `X-OA-Timing` (`mode=mesh-moa,fanout=3,arbiter=consensus|reducer`).

### Step 3: E2E Verification (`19501–19510`), Push Both Repos & Clean Up
1. Rebase & push `/Users/christopherdavid/work/psionic-s2a-lane2-split` to `OpenAgentsInc/psionic` `origin/main` first.
2. Run live loopback HTTP/SSE tests (`19501–19510`) in `oaFleetRouter.test.ts`, `meshMoaCoordinator.test.ts`, and `InferenceRoute.test.ts` confirming:
   - `rtt = 150 ms` WAN `dense_split` is refused fail-closed for `P0` interactive while `rtt = 6 ms` LAN 2-stage split admits only when all stages meet `minTier`;
   - `model: "mesh-moa"` fans out in parallel across 3 simulated `150 ms`-RTT Pylons, short-circuits on 2-of-3 consensus without calling the reducer, and escalates to the hedged reducer on 3-way disagreement with `0` inter-token WAN stalls.
3. Run `pnpm --dir apps/web typecheck` + Vitest, rebase `/Users/christopherdavid/work/oa-s2a-lane2-split` onto `origin/main`, run `./vendor/coax/coax/web/tool.sh prepush --replay HEAD`, push to `origin/main`, close `OpenAgentsInc/psionic#1242` (checking off `OO-11` in `openagents#14665`), and remove both temporary worktrees + `/tmp/oa-s2a-lane2`.
