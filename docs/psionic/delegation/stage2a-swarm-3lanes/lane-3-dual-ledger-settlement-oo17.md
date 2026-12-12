# Stage 2A · Lane 3 Delegation Brief — Live Dual-Ledger Swarm Settlement: v1.0 UI Convex USD Credits + Headless Breez Spark N-Leg Conservation (`OO-17` / `openagents#14663`)

You are **Lane S2A-L3** of the 3-lane **Stage 2A ("One Organism" Dual-Ledger Economics)** push, running alongside active Wave 1 Lanes 1 & 3 and sibling Stage 2A Lanes 1 & 2. Your mission is to ship **`OO-17`** ([`OpenAgentsInc/openagents#14663`](https://github.com/OpenAgentsInc/openagents/issues/14663), under Master Epic [`openagents#14665`](https://github.com/OpenAgentsInc/openagents/issues/14665)):
1. **Ledger 2A (v1.0 UI — Strictly USD Credits Only):** Wire `CreditLedgerService.ts` + `MeshService.ts` + new `swarmDualLedgerSettlement.ts` so verified `PLANE_3_PYLON_SWARM` completions (`OACI` `blind_usage` + `IR7` `PA_VERDICT_PASS`/`SKIPPED`) atomically debit buyer USD-micro credits and credit Pylon operator(s) + Surgical LoRA author (`<= 2500 bps`) USD-micro balances with **zero** `sats`/`Bitcoin`/`Lightning`/`Wallet` fields anywhere in v1 UI or `/api/mesh/*` responses.
2. **Ledger 2B (Headless CLI / `NIP-X402` / Agent-to-Agent — Pure Bitcoin/Spark N-Leg Conservation):** Upgrade `apps/cli/pylon-settle.coax` + `runtime/pay/*` from legacy 2-leg settlement to `psionic@c93b2e1d`'s **`openagents.pooled.split-settle.v1` N-leg exact-msat conservation** (`stage_0..k` + `coordinator` + `validator` + `lora_author` + `Ch 273` `K=3` DiLoCo survival bonus) over `scripts/oa-spark-bridge.sh` / `@openagentsinc/wallet` Breez Spark (1-sat zero-fee transfers + Lightning BOLT11/BOLT12 interop).

---

## 1. Strict Resource, File & Hardware Isolation Contract (DO NOT VIOLATE)

Four sibling agents (`W1-L1`, `W1-L3`, `S2A-L1`, `S2A-L2`) are running concurrently. Stay strictly inside your lane:

- **Git Worktree (`OpenAgentsInc/openagents` ONLY — NEVER edit `/Users/christopherdavid/work/openagents` or `psionic`):**
  ```bash
  git -C /Users/christopherdavid/work/openagents fetch origin main
  git -C /Users/christopherdavid/work/openagents worktree add /Users/christopherdavid/work/oa-s2a-lane3-settle origin/main
  ```
- **Exclusive Allowed File Write Scope (`OpenAgentsInc/openagents` ONLY):**
  - `apps/cli/pylon-settle.coax` and `apps/cli/tests/*settle*`
  - `runtime/pay/**` (`usd-credit-policy.coax`, `payout-policy.coax`, `receipt-policy.coax`, `price-policy.coax`, `INVARIANTS.md`)
  - `apps/web/src/server/CreditLedgerService.ts` and `apps/web/src/server/MeshService.ts`
  - New `apps/web/src/server/lib/swarmDualLedgerSettlement.ts` and `apps/web/src/server/lib/swarmDualLedgerSettlement.test.ts`
  - `apps/web/src/tests/MeshRoutes.test.ts`
  - `scripts/oa-spark-bridge.sh` *(if extending batch/multi-leg Spark transfer JSON invocation)*
- **FORBIDDEN Files & Repos:**
  - Do **NOT** edit anything in `OpenAgentsInc/psionic` (`psionic/lib/peer/{executor-settlement,pay}.coax` from `c93b2e1d` are already shipped on `psionic` `main` and imported via `@psionic/peer/...`!).
  - Do **NOT** edit `inferenceUpstreamDispatch.ts`, `oaciSwarmDispatch.ts`, or `SwarmXpRewardsService.ts` (owned by **Lane S2A-L1**).
  - Do **NOT** edit `oaFleetRouter.ts`, `meshMoaCoordinator.ts`, or `inferenceRoutes.ts` (owned by **Lane S2A-L2**).
  - Do **NOT** touch `apps/web/convex/` or `apps/web/confect/` (use existing `CreditLedgerService` entry types/metadata so zero Convex schema drift occurs!), and do **NOT** touch `apps/web/src/client/**`.
- **Local & Cloud Resource Caps:**
  - Dedicated loopback ports: **`19601–19610` ONLY** · Scratch dir: `/tmp/oa-s2a-lane3` · CPU cap: `COAX_JOBS_LOAD=4`, `-j4` · **`0 GB` GPU**.

---

## 2. Step-by-Step Mission

Read `timeout 30 gh issue view 14663 -R OpenAgentsInc/openagents`, `git -C /Users/christopherdavid/work/psionic show c93b2e1d` (`executor-settlement.coax` & `pay.coax`), `apps/cli/pylon-settle.coax`, `runtime/pay/{usd-credit-policy,payout-policy,price-policy,INVARIANTS.md}`, and `apps/web/src/server/{CreditLedgerService,MeshService}.ts` first.

### Step 1: `#authority` USD-Micro N-Leg Conservation & Headless Spark N-Leg Upgrade (`runtime/pay/` + `apps/cli/pylon-settle.coax`)
1. Extend `#authority` `runtime/pay/usd-credit-policy.coax` / `payout-policy.coax` (`#test` + `#forall` + `0` surviving mutants) with exact integer **USD-micro N-leg conservation** mirroring `c93b2e1d`:
   - `total_buyer_debit_micros == sum(stage_worker_micros[0..k-1]) + coordinator_micros + validator_micros + lora_author_micros + platform_fee_micros`, deterministic dust remainder assigned to `stage_0`, at-most-once idempotency per `(receipt_id, leg, stage_idx)`, and verdict gating (`PA_VERDICT_STRIKE` refunds/withholds worker & author legs while still paying the honest `VALIDATOR` leg that caught the fraud!).
2. Upgrade `apps/cli/pylon-settle.coax` to load `@psionic/peer/executor-settlement.coax` (`c93b2e1d`):
   - Settle `openagents.pooled.split-settle.v1` receipts across `1..8` stage workers (weighted by `stage_weight_bytes + stage_kv_bytes`), `coordinator`, `validator`, and `lora_author` (`<= 2500 bps`), plus `Ch 273` `K = 3` un-rolled-back DiLoCo promotion survival bonus legs.
   - Enforce cold-buyer `NIP-X402` admission deposit (`5,000 msat` default) vs. warm-buyer zero-deposit standing (`>= 3` settled, `0` unpaid/strikes; `>= 3` unpaid refuses credit).
   - Execute payouts via `scripts/oa-spark-bridge.sh` (instant zero-fee 1-sat Spark transfers + BOLT11/BOLT12 interop; sub-sat msat dust accrued in deterministic epoch ledger `paid + held == earned`), setting `real_bitcoin_moved = true` **strictly** after verified Spark transfer ID / Lightning preimage under owner-armed 24h rolling caps.

### Step 2: Live v1.0 USD-Only `swarmDualLedgerSettlement.ts` (`CreditLedgerService.ts` + `MeshService.ts`)
1. Obey strict Effect v4 + `@effect/tsgo` + Oxlint rules (`0` `console.*`, `0` `Date.now()` — use `Clock`, `0` `*Unsafe`, `0` `new Promise`).
2. Build `apps/web/src/server/lib/swarmDualLedgerSettlement.ts` and wire into `MeshService.ts` / `CreditLedgerService.ts`:
   - Accepts verified `SwarmTurnSettlementInput` (`receiptId`, `buyerAccountId`, `stages[]`, `validatorAccountId?`, `loraAuthorAccountId?`, `loraRoyaltyBps`, `promptTokens`, `cachedTokens`, `completionTokens`, `verdict`: `"pass" | "skipped" | "strike"`).
   - Enforces exact integer USD-micro conservation, idempotent per-leg ledger entries, `strike` worker/author withhold + validator reward, and exposes clean USD-only earnings summaries in `MeshService.ts` (`$X.XX` formatted — **zero** `sats`, `msat`, `Bitcoin`, `Lightning`, or `Wallet` identifiers in `/api/mesh/*` or UI-facing schemas!).

### Step 3: End-to-End Verification (`19601–19610`), Push & Clean Up
1. Run `./vendor/coax/coax/bin/coax test` and `./vendor/coax/coax/bin/coax mutate --changed origin/main` (`0` surviving mutants) on all touched `runtime/pay/*.coax` files, plus test `apps/cli/pylon-settle.coax` against a local loopback Nostr relay + Spark bridge harness on ports `19601–19610` verifying:
   - 4-leg split job (`stage_0 + stage_1 + validator + lora_author`) conserves exact msat (`sum(legs) == total_bill_msat`) and sets `real_bitcoin_moved = true` only on verified bridge settlement;
   - `PA_VERDICT_STRIKE` withholds `stage_0`, `stage_1`, and `lora_author` while paying `validator`;
   - `K = 2` DiLoCo promotions hold survival bonus, `K = 3` (`0` rollbacks) releases it.
2. Run `pnpm audit:wordiness:check && pnpm design:lint:check` (`0` crypto leaks!), `pnpm --dir apps/web typecheck`, and Vitest (`swarmDualLedgerSettlement.test.ts`, `MeshRoutes.test.ts`).
3. Rebase `/Users/christopherdavid/work/oa-s2a-lane3-settle` onto `origin/main`, run `./vendor/coax/coax/web/tool.sh prepush --replay HEAD`, verify `git show --stat`, commit with `Co-Authored-By:` and `Agent: antigravity`, push to `origin/main`, close `OpenAgentsInc/openagents#14663` (checking off `OO-17` in `#14665`), and remove `/Users/christopherdavid/work/oa-s2a-lane3-settle` + `/tmp/oa-s2a-lane3`.
