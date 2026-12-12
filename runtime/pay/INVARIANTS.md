# Invariants — runtime/pay/INVARIANTS.md

> Scope: Payments, Spark wallet, Lightning, LNURL, tips, voice-meter, capability economy payouts, referrals, promo credit, managed credit conservation & post-quantum v2 backup/sweep custody (6 invariants). Indexed from root [INVARIANTS.md](../INVARIANTS.md).

## Wallet seeds are read-only in Keychain; every balance observation and spend passes `#authority` Coax policy

Native Spark wallet integration keeps seed custody strictly inside platform Keychain
(generic password service `com.openagents.app.spark`, account `seed-v1`, 16 or 32 bytes
of BIP-39 entropy, default access group) and never logs, exports, or passes seed words or
raw SDK error strings to Coax or JavaScript:

- **Read-only balance observation (`openagents.wallet.balance.v1`):**
  `runtime/pay/wallet-balance-policy.coax` (`#authority`, 27/27 root mutants killed) admits
  only a successful supply-bounded Bitcoin observation; missing, locked, unreadable, and
  unavailable Keychain/SDK states remain distinct status codes (`2..5` with `sats = -1`) and
  never collapse to a fake `0` balance. `runtime/pay/wallet-balance-wire.coax` is the single
  bridge codec.
- **Local loopback wallet RPC (`openagents.desktop.wallet-rpc.v1`):**
  `runtime/pay/wallet-rpc.coax` (`#authority`) gates every spend request between Desktop,
  `openagents` CLI, and agent workers behind explicit interactive user approval; seeds never
  cross the wire.
- **Send and Bitcoin-only buy state machines (`runtime/pay/wallet.coax`, `#authority`, 0 survivors):**
  `metaverse_wallet_may_send` admits a quote only while quoted, unexpired, within the reviewed
  fee ceiling, and within spendable balance; `metaverse_wallet_step` enforces at-most-once
  `sendPayment` per quote under one idempotency key and holds unknown SDK outcomes pending
  rather than misreporting failure. Bitcoin-only on-ramp helpers (`metaverse_wallet_buy_amount`,
  `metaverse_wallet_moonpay_page`, `metaverse_wallet_cashapp_page`, `metaverse_wallet_buy_step`)
  admit only `https://buy.moonpay.io` (`currencyCode=btc` bound to the wallet's own deposit
  address, above `metaverse_wallet_claim_fee_max`) or `https://cash.app/launch/lightning/`
  mainnet `lnbc` invoices matching the exact requested millisatoshis, opening at most one
  provider page per request. (Note: OpenAgents v1.0 product UI surfaces USD credits only;
  wallet policies remain tested and enforced in `runtime/pay/` for CLI/protocol consumers.)

Checks: `./vendor/coax/coax/web/tool.sh runtime/pay/wallet-balance-profile.coax`,
`./vendor/coax/coax/bin/coax test runtime/pay/wallet-rpc.coax`,
`./vendor/coax/coax/bin/coax test runtime/pay/wallet.coax`,
`./vendor/coax/coax/bin/coax test runtime/pay/wallet-core.coax`,
`./vendor/coax/coax/bin/coax mutate runtime/pay/wallet-core.coax --root-only --native` (59/59 killed, 0 survivors),
`scripts/build-wallet-policy.sh` (`wallet-policy.wasm` + `liboa_wallet_policy.a` C11 parity),
and `./vendor/coax/coax/bin/coax mutate runtime/pay/wallet.coax --changed origin/main` (0 survivors).

## Prepaid Lightning/Spark top-ups credit only verified, non-replayed mainnet settlements

NIP-X402 (`vendor/coax/coax/lib/x402/x402.coax`) and server-side Spark settlement policies
(`runtime/pay/wallet-policy.coax`, `openagents:spark-receiver:1`) add prepaid credit only when
every server-verified condition holds, never trusting client assertions:

- the invoice was issued for the exact bound request (`payment_hash`, invoice, account/pubkey,
  msat amount, and recomputed request digest);
- our own Spark receiver reports that exact invoice received and settled on Bitcoin mainnet for
  at least the invoiced amount, with a preimage whose SHA-256 equals `payment_hash` (a client-sent
  preimage alone never credits);
- the replay key `lnbtc:000000000019d6689c085ae165831e93:<payment_hash>` is recorded atomically
  in the same transaction that grants credit so a payment settles at most once (`duplicate_settlement`
  thereafter);
- metered BTC/USD conversions require a fresh rate (<1 hour old), refusing with `503` rather than
  pricing at a stale guess, while receiver credentials stay confined to Secret Manager.

Checks: `./vendor/coax/coax/bin/coax test vendor/coax/coax/lib/x402/x402.coax` and
`./vendor/coax/coax/bin/coax test runtime/pay/wallet-policy.coax --library`.

## Paid capability calls and author payouts settle in Bitcoin sats with exact conservation

Capability call settlement, metering, and author payouts (#14060) are gated by
three `#authority` Coax policies in `runtime/pay/`:

- `runtime/pay/price-policy.coax` admits only Bitcoin/Lightning/Spark satoshi rails
  (`""`, `"sats"`, `"lightning"`, `"spark"`), refusing service credit, cards,
  and altcoins. A paid capability (`fee_msat > 0`) requires a valid Lightning
  Address, mainnet bare Spark address (`spark1...`), or 66-hex compressed node
  pubkey, settles upfront through `x402_settle` with exact amount match and
  replay rejection, and computes exact integer millisatoshi splits where
  `author_msat + dep_msat + platform_msat == price_msat` (zero rounding dust
  lost).
- `runtime/pay/receipt-policy.coax` (`openagents.capability.receipt.v1`) verifies every
  signed paid-call receipt against its `pr_<32-hex>` SHA-256 replay-key ID and
  exact split conservation, never serializing request text, response text, or
  payment preimage. Its public deterministic call meter (`rc_meter_run`)
  deduplicates by `payment_hash`, excludes `refunded` / `failed_before_answer`
  calls from revenue and author totals, excludes `is_internal_test` calls from
  `public_calls`, and refuses unsigned or tampered receipts.
- `runtime/pay/payout-policy.coax` (`openagents.capability.payout.v1`) enforces exact
  conservation (`paid + held == earned`) on every author payout, converts owed
  millisatoshis to whole satoshis without losing remainder dust (`held_after_msat`),
  is idempotent by `payout_id`, holds balances when no payout address is set or
  owed amount is below the minimum threshold, honors retry backoff and
  `vendor/psionic/psionic/lib/peer/executor-settlement.coax` rolling UTC caps, and never marks
  `real_bitcoin_moved = true` without a non-zero settled commitment and
  preimage-verified Lightning settlement.

Checks: `./vendor/coax/coax/bin/coax test runtime/pay/price-policy.coax --library`,
`./vendor/coax/coax/bin/coax test runtime/pay/receipt-policy.coax --library`,
`./vendor/coax/coax/bin/coax test runtime/pay/payout-policy.coax --library`, and
`./vendor/coax/coax/bin/coax mutate <each> --library --root-only` (0 surviving mutants on all three).

## Promotional credit is a non-money service discount governed by `#authority` policy

Referral bonuses, GitHub connect credit, milestones, campaigns, and lifetime
kickbacks (`docs/business/2026-11-27-referrals-and-promo-credit-spec.md`) are
non-withdrawable, non-transferable USD-micro promotional discounts, strictly
separate from paid credit balances:

- `runtime/pay/referral-policy.coax` (`#authority`, 0 surviving mutants) decides
  Crockford base32/vanity validation, GitHub account eligibility (age, public
  non-fork repos / followers / public orgs, one permanent claim per numeric
  GitHub ID, deny-list), referral attribution binding (no self, shared-GitHub,
  or reciprocal referrals; 7-day signup window; campaign expiry/uses/revocation),
  grant state transitions (`pending -> granted | void | clawed_back`, rolling
  30-day inviter cap, budget ceilings holding over-cap grants `pending` without
  error, independent kill-switch flags), milestone tiers (5 / 25 / 100),
  exact floor kickback math (`floor(topup_micros * bps / 10000)`), and promo
  spend order (promo-eligible models only, never past expiry, oldest-expiry
  first, capped at `$5`/UTC day, exact conservation `promo_used + paid_remaining == cost`).
- Lifetime kickbacks settle idempotently by `(kind, account_id, source_ref)`.
  Admin clawbacks zero only remaining promotional credit and never touch paid
  user credit balances.

Checks: `./vendor/coax/coax/bin/coax test runtime/pay/referral-policy.coax --library` and
`./vendor/coax/coax/bin/coax mutate runtime/pay/referral-policy.coax --library --root-only` (0 survivors).

## Managed USD credit accounting obeys exact conservation with zero silent debits

Every managed USD credit balance change across OpenAgents Web & Cloud (`apps/web/confect/tables/creditLedger.ts`,
`apps/web/confect/shared/credits.ts`, `apps/web/confect/accounts.impl.ts`, `apps/web/confect/events.impl.ts`,
`apps/web/confect/snapshots.impl.ts`, `apps/web/src/server/CreditLedgerService.ts`, and
`apps/web/src/sandbox/bridge-server.ts`, #14229) enforces:

- **Exact conservation:** For every account and active grant window,
  `Δcredit == Σ recorded creditLedger entries` (every grant records `+amountMicros`,
  every debit records `-amountMicros` inside the same ACID Convex transaction that
  updates `creditGrants` / `accountBalances`; no credit debit ever occurs without an
  auditable `creditLedger` row and, on cloud/sandbox turns, an auditable `usage`
  event carrying real non-zero `costMsat` / `usage.costUsdMicros`).
- **Auditable cancelled turns:** Whenever a cancelled cloud/sandbox turn incurs a
  credit charge, an auditable `usage` event (with partial tokens, cost, and
  `stopReason: "stopped"` / `"cancelled"`) is emitted before or with the `cancelled`
  event so disputed runs always have a complete accounting trail.
- **Strict pricing upper bound:** `charge ≤ price × provider tokens`. Per-step usage
  deltas are integer-floored (`computeInferenceCostMicros`) and summed per step rather
  than summing cumulative session totals across steps or turns.
- **Truthful user accounting surfaces:** `GET /api/v1/usage/summary` aggregates real
  UTC-day token counts and UTC-day/month USD-micro spend from `creditLedger` (never
  hardcoded zeros), and `GET /api/v1/credits/ledger` exposes paginated grants, debits,
  resulting balances, timestamps, and conversation/turn IDs.
- **Monotonic settlement high-water mark:** Sandbox retries and runner completions
  settle monotonically so retries never double-count or drop partial turn costs.
- **Swarm N-leg USD-micro conservation & verdict gating (`openagents.pay.usd-credit.v1`, #14663):**
  `runtime/pay/usd-credit-policy.coax` (`#authority`, 0 surviving mutants) mirrors
  `openagents.pooled.split-settle.v1` in pure integer USD micros (`total_buyer_debit_micros ==
  sum(stage_worker_micros[0..k-1]) + coordinator_micros + validator_micros + lora_author_micros
  + platform_fee_micros`, deterministic dust to `stage_0`, `lora_royalty_bps <= 2500`,
  at-most-once per `(receipt_id, leg, stage_idx)`). On `PA_VERDICT_STRIKE`, worker, coordinator,
  author, and platform legs are withheld/refunded to the buyer while the honest `VALIDATOR` leg
  is still paid. `apps/web/src/server/lib/swarmDualLedgerSettlement.ts` enforces this contract
  over `CreditLedgerService` and `MeshService` with zero crypto identifiers in v1 UI payloads.
- **Ch 273 `K = 3` DiLoCo survival bonus & deterministic epoch dust ledger (`runtime/pay/payout-policy.coax`, #14663):**
  `po_decide_diloco_survival` (`#authority`, 0 surviving mutants) holds delayed survival bonuses
  for `K < 3` consecutive canonical promotions, forfeits on any rollback (`rollbacks_since_window > 0`),
  and releases under rolling UTC caps at `K >= 3` with `0` rollbacks; `po_accrue_epoch_payout`
  accrues sub-sat msat dust into whole-sat Spark/Lightning payouts while preserving exact
  conservation `paid + held == earned`.

Checks: `pnpm --dir apps/web exec vitest run src/tests/BillingConservation.test.ts src/tests/StarterCredits.test.ts src/tests/OpenCodeWorkerCli.test.ts src/server/lib/swarmDualLedgerSettlement.test.ts src/tests/MeshRoutes.test.ts`, `./vendor/coax/coax/bin/coax mutate runtime/pay/usd-credit-policy.coax --changed origin/main --library --root-only --native`, and `./vendor/coax/coax/bin/coax mutate runtime/pay/payout-policy.coax --changed origin/main --library --root-only --native`.

## Post-quantum v2 wallet backups refuse classical Nostr slots and emergency Spark sweeps require `bc1z` P2MR

`runtime/pay/wallet-vault.coax` (`#authority`, `45/45` changed mutants killed),
`runtime/pay/wallet-vault-store.coax` (`#authority`, `4/4` changed mutants killed),
and `runtime/pay/wallet-policy.coax` (`#authority`, `210/210` changed mutants killed)
enforce post-quantum v2 wallet custody rules:

- `metaverse_wallet_backup_slots_v2`, `wv_slots_v2`, `wv_object_v2`, and `wp_store`
  (`WP_SLOTS_FORBIDDEN_NOSTR = 20` -> `WP_FORBIDDEN_NOSTR_SLOT = 18`, HTTP `400`)
  unconditionally refuse any wallet seed backup carrying a classical `secp256k1`
  NIP-44 `nostr` slot so Harvest-Now-Decrypt-Later recovery of a public `npub`
  can never unwrap `VMK -> DEK -> BIP-39 entropy`.
- `wp_p2mr_sweep` gates emergency Breez Spark unilateral/cooperative exits behind
  a fresh L2 proof (`<= 300,000 ms`) on a non-email-limited session, admits only
  mainnet BIP-360 `P2MR` (`bc1z...`, `p2mr_address_decode_vartime`) destinations
  (`WP_SWEEP_NOT_P2MR`), enforces the `546`-sat post-fee dust floor (`WP_SWEEP_DUST`),
  and bounds fees to `max_fee_bps` (`1..5000` bps, `WP_SWEEP_FEE_CAP`) with
  overflow-safe integer arithmetic up to `WP_MAX_SAT`.

Checks: `./vendor/coax/coax/bin/coax mutate runtime/pay/{wallet-policy,wallet-vault-store,wallet-vault}.coax --changed origin/main --native --library`.
