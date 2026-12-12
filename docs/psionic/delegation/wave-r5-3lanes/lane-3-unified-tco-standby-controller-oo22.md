# Wave R5 · Lane 3 Delegation Brief — Unified Cloud + Swarm Weekly TCO & Standby Pylon Demand-Wakeup Controller (`openagents#14664` / `OO-22` / `IE-16 v2` → Closes Epics `#14654`, `#14655`, `#14665`)

You are **Lane R5-L3** of the 3-lane **Wave R5 Capstone** push. With all 4 compute planes (`OO-01`..`OO-03`), Confidential GPU auto-renewal (`IE-14` `#14648`), Unified `/metrics` (`IE-06` `#14646`), Dual-Ledger settlement (`OO-17` `#14663`), `Mode S2`/`S3` (`OO-11`), and Tassadar/DiLoCo (`OO-15`/`OO-16`) shipped, your mission is to complete the final capstone **`OO-22` / `IE-16 v2`** ([`OpenAgentsInc/openagents#14664`](https://github.com/OpenAgentsInc/openagents/issues/14664)) and close out Master Epics **`#14654`**, **`#14655`**, and **`#14665`**:
1. **`#authority` Unified 4-Plane Weekly TCO & Effective `$/1M` Token Ledger (`runtime/gateway/tco-wakeup-policy.coax` + `fleetTcoWakeupController.ts`):** Compute real effective `USD-micros / 1M` input, cached-prefix (`G1`/`G2`), and output tokens across `PLANE_0_OWNED` (`$0.00`), `PLANE_1_CLOUD_TEE` (amortized H100/PRO 6000 hourly cost ÷ goodput tokens), `PLANE_2_CLOUD_TPU` (`oa-serve-us` + `oa-serve-asia` net of V2 idle-gap DiLoCo training credit!), and `PLANE_3_PYLON_SWARM` (marginal per-token Dual-Ledger payout with `$0/hr` idle floor!), automatically recommending/shifting `oa-fleet-router` overflow thresholds (`tpu_overflow_pct`) to minimize cost while holding `P99 TTFT` & `P99 ITL` SLAs!
2. **Standby Pylon Demand-Wakeup Controller (Nostr `NIP-89` / `kind: 31991` Capacity Beacon):** When centralized cloud utilization crosses `>= 75%` (or queue depth spikes), broadcast signed demand-wakeup beacons (`model_merkle_root`, `min_at_level`, `offered_usd_micros_per_1m` / headless `msat` rate, `ttl_sec = 300`) waking standby opted-in Pylons (`OO-03`) *before* `80%` overflow hits, with hysteresis dampeners preventing flapping!

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

- **Git Worktree (`OpenAgentsInc/openagents` ONLY — NEVER edit `/Users/christopherdavid/work/openagents` or `psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/openagents -c http.version=HTTP/1.1 fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-r5-lane3-tco origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/openagents` ONLY):**
  - New `#authority` `runtime/gateway/tco-wakeup-policy.coax`
  - New `apps/web/src/server/lib/fleetTcoWakeupController{,.test}.ts`
  - `apps/web/src/server/routes/inferenceRoutes.ts` *(admin/internal TCO summary & wakeup status route — strictly USD-only on any v1 web surface!)* and `apps/web/src/tests/InferenceRoute.test.ts`
  - New `scripts/fleet-weekly-tco-report.ts` and `docs/psionic/2026-12-11-one-organism-unified-roadmap.md` + `docs/psionic/2026-12-11-inference-engineering-psionic-strategy.md` *(final 100%-complete status update + latest `vendor/psionic` bump after `R5-L1` & `R5-L2` merge!)*
- **Hardware & Port Lock:**
  - Loopback ports: **`19641–19650` ONLY** · Scratch dir: `/tmp/oa-r5-lane3` · `0 GB` GPU.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 14664 -R OpenAgentsInc/openagents`, `runtime/gateway/fleet-router-policy.coax` (`826e61947c`), `apps/web/src/server/lib/oaFleetRouter.ts`, and `docs/psionic/2026-12-11-one-organism-unified-roadmap.md` first.

### Step 1: `#authority` 4-Plane TCO & Hysteresis Wakeup Policy (`tco-wakeup-policy.coax` — `0` Surviving Mutants)
1. Write `#test` + `#forall` checks first and mutate `runtime/gateway/tco-wakeup-policy.coax` to **`0` surviving mutants**:
   - Exact integer `USD-micros` accounting (`0` floating-point drift, division-by-zero safe when `tokens == 0`, clamping V2 training offset credit to `<= 100%` of TPU hourly spend).
   - **Schmitt-Trigger Wakeup Hysteresis:** Arm wakeup beacon at `cloud_util_bps >= 7500` (or `queue_depth >= q_high`), hold armed for at least `min_hold_sec = 180`, and disarm strictly at `cloud_util_bps <= 5500` (`0` rapid oscillation!).
   - **SLA Guardrail:** Never lower centralized reserve below SLA floor if `P99 TTFT > 3000 ms`, `P99 ITL > 50 ms`, or `verified_warm_pylons == 0`.

### Step 2: `fleetTcoWakeupController.ts` + `scripts/fleet-weekly-tco-report.ts`
1. Implement `fleetTcoWakeupController.ts` (strict Effect v4: `0` `console.*`, `0` `Date.now()` — use `Clock`, `0` `*Unsafe`, `0` `new Promise`) scraping Prometheus `/metrics` (`IE-06`) + `CreditLedgerService` swarm turn totals (`OO-17`) and emitting signed Nostr wakeup beacons + weekly JSON/Markdown TCO reports (`scripts/fleet-weekly-tco-report.ts`).
2. Enforce the v1.0 USD-only boundary (`0` `sats`/`Bitcoin`/`Lightning`/`Wallet` strings in any web/client JSON).

### Step 3: E2E Verification (`19641–19650`), Final Submodule Bump & Close All Remaining Epics
1. Verify `fleetTcoWakeupController.test.ts` + `scripts/fleet-weekly-tco-report.ts` against simulated 4-plane `/metrics` + standby Pylon wakeup/cooldown cycles (`75% -> 85% -> 50%` utilization hysteresis verified!).
2. Once `R5-L1` and `R5-L2` push to `psionic` `main`, bump `vendor/psionic` to final `HEAD`, run `pnpm --dir apps/web typecheck` + Vitest + `pnpm audit:wordiness:check && pnpm design:lint:check` + `./vendor/coax/coax/web/tool.sh prepush --replay HEAD`, and push `HEAD:main`.
3. Close **`openagents#14664`**, verify every child issue across **`openagents#14654`**, **`openagents#14655`**, and **`openagents#14665`** is `[x]` and close all three Master Epics with links to the final commits, and remove `/Users/christopherdavid/work/oa-r5-lane3-tco` + `/tmp/oa-r5-lane3`.
