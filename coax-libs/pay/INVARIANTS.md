# Invariants — coax-libs/pay/INVARIANTS.md

> Scope: Payments, Spark wallet, Lightning, LNURL, tips, voice-meter, capability economy payouts, referrals, promo credit & managed credit conservation (5 invariants). Indexed from root [INVARIANTS.md](../INVARIANTS.md).

## The iOS wallet seed is read, never written; sends go through Coax

The Coax Native replacement (build 1069) exposes only `wallet.balance`, in
the OpenAgents-only `apps/openagents-desktop/extras/` side module. The same
`WalletKeychain.readSeed`, BIP-39 word list, default mainnet account and
`Application Support/spark-mainnet` directory are reused. `SparkHost.swift`
still owns every SDK import; `SparkConnection` shares the connection setup
with the previous wallet. `COAX_NATIVE_BALANCE` excludes all previous payment
methods and the seed-add method from the starter target. The SDK server
preset has background services and optimizers disabled, real-time sync off
and no automatic deposit claim fee. The adapter explicitly syncs, reads
`balanceSats` and disconnects. It neither creates a seed nor exposes keys,
words, wallet identity or SDK error text to Coax/JS. Missing, locked,
unreadable and unavailable never become a zero balance.

`coax-libs/pay/wallet-balance-policy.coax` admits only a successful supply-bounded
Bitcoin observation; its 27 root mutants are killed. The one bridge codec
is `coax-libs/pay/wallet-balance-wire.coax` (`openagents.wallet.balance.v1`). Native
unit/UI checks cover the side menu, missing-vs-zero and SDK configuration;
an opt-in mainnet check uses fresh in-memory test entropy and a separate
temporary SDK directory, never the owner's seed or money. This is not book
functionality. The following payment notes describe the excluded earlier
wallet implementation.

`apps/ios/OpenAgents/Wallet/` opens the person's existing Spark
wallet from the Keychain item the earlier apps wrote (generic password,
service `com.openagents.app.spark`, account `seed-v1`, 16 or 32 bytes of
BIP-39 entropy, default access group). The app has no code that adds,
updates or deletes that item, and never makes a seed. A missing, locked or
wrong-length item is reported on screen and left as it is. The entropy
becomes English BIP-39 words only to open Breez Spark on mainnet with no
passphrase; the words are never logged, stored elsewhere or passed to Coax.
The word list is checked against its published SHA-256 before use.

The wallet sends and receives (Lightning invoices and addresses, LNURL,
on-chain, Spark). `Wallet/SparkHost.swift` is the only file that imports the
SDK and hands the screens plain values. `coax-libs/pay/wallet.coax` is
`#authority` and compiled into the app, so its checks run on every build. It
decides each send: `metaverse_wallet_may_send` passes a quote only while its
payment is quoted, before it expires, with the fee no more than the review
screen showed, and with amount plus fee within what is spendable. The payment
moves only through `metaverse_wallet_step`:
- one `sendPayment` per quote, under one idempotency key;
- an unknown outcome waits for the SDK and is never shown as a failure;
- a finished payment stays finished until the person closes it.

The phone's owner check (Face ID, Touch ID or passcode) comes last, before
the send. SDK errors are shown in words, never as the SDK's own text. Backup
of the words and exit data are later work (`docs/lightning/`).

Buying bitcoin (Wallet → Buy bitcoin, #12613) goes through the SDK's
`buyBitcoin` with MoonPay's Bitcoin delivery or Cash App's Lightning invoice,
never an asset other than bitcoin. `coax-libs/pay/wallet.coax` decides it:

- `metaverse_wallet_buy_amount` passes a MoonPay amount only when it is more than
  the most the SDK may pay to claim the deposit
  (`metaverse_wallet_claim_fee_max`: the fastest recommended rate plus 1 sat/vB,
  times its 99-vbyte claim). When the SDK can't give that rate, a MoonPay
  purchase is refused.
- `metaverse_wallet_moonpay_page` passes only `https://buy.moonpay.io` with
  exactly one `currencyCode=btc` and exactly one `walletAddress` equal to the
  deposit address the wallet itself reports after the call. Every query
  parameter name is letters and digits, and the page has no `#` or `;`, so
  no other currency or address can hide behind an encoded name or a
  fragment.
- `metaverse_wallet_cashapp_page` passes only a `https://cash.app/launch/lightning/`
  link to a mainnet invoice (`lnbc` followed by the amount, not `lnbcrt`)
  whose own stated amount is exactly the sats asked, to the millisatoshi,
  and whose amount as the SDK parsed it is the same.
- `metaverse_wallet_buy_step` moves the purchase, and the host acts only on what
  `metaverse_wallet_buy_starts` and `metaverse_wallet_buy_opens` say from the state
  before each event: it asks the SDK for a page only when no request is
  already out, and opens a page only on the step from asking to open. One
  SDK answer opens at most one page, and a second tap or a late answer opens
  none.

A refused page is not opened.

Model-boundary exception: Debug builds launched with
`OPENAGENTS_THROWAWAY_WALLET=1` (the wallet UI test only) open a fresh wallet
from random words held in memory for that launch, in its own folder, never
the Keychain. Release builds compile this path out. Debug builds launched with
`OPENAGENTS_BUY_KEEP_PAGE=1` (the buy UI test only) keep the passed
provider page on screen instead of opening it, count the pages kept, and hold
each SDK answer for two seconds so a second tap lands while a page is being
asked for; Release builds compile it out.

Check: `apps/ios/tools/test-bip39.sh` (published BIP-39 vectors);
`coax test` and `coax mutate coax-libs/pay/wallet.coax` (0 survivors); the iOS UI
tests (a phone with no wallet shows that and changes nothing, and
`WalletUITests` against mainnet with a throwaway wallet: every kind of
request is made, sends are parsed and quoted, and an empty wallet's send is
refused in words; `testBuyMakesTheProviderPagesForThisWallet`: MoonPay's page
is for bitcoin to the address Receive then shows, Cash App's for a mainnet
invoice of the amount, too-small amounts are refused, and Cash App tapped
while MoonPay's page is being asked for starts nothing, so one page is kept);
and the owner's
device showing the existing balance.

## Inference credit is bought only with payments our own Spark wallet received

`POST /api/v1/inference/credit` (`coax/web/api/inference.c`) sells prepaid
inference credit under NIP-X402's `openagents:spark-receiver:1` profile.
Credit is added only when all of these hold, checked by the server, never
taken from the client:

- the invoice was issued by this server for this exact request: its row in
  `inference.topups` binds the payment hash, the invoice, the pubkey, the
  msat amount and the request digest, and the retry recomputes the digest
  from the actual request;
- the server's own Spark wallet reports that exact invoice received and
  complete, for at least its amount, with a preimage whose SHA-256 is the
  payment hash; a payer's preimage, when sent, must equal it, and alone
  never credits;
- the replay key `lnbtc:000000000019d6689c085ae165831e93:<payment_hash>` is
  inserted into `inference.used_payments` in the same transaction that adds
  the credit, so one payment credits once (`duplicate_settlement` after);
- the amount is within the top-up bounds; mainnet only, Bitcoin only.

`/api/v1/inference` admits admins, the allowlist, and any signed key whose
credit is above zero. A paying key's call is debited in msat at the cached
BTC/USD rate when it is metered; with no rate younger than an hour, paid use
is refused (503), never priced at a guess. The daily caps still apply to
every key. The wallet process (`coax/web/api/spark/`) is the only code that
imports the Breez SDK; it issues invoices, reports receives and reads the
rate, and sends nothing. Its seed exists only in Secret Manager. The wallet
is hot and holds small balances; the owner sweeps it.

Check: `coax/web/api/test.sh` (the `credit:` and `drawdown:` checks in
`test_inference.py`, against a fake wallet: unbound, unpaid, wrong amount,
wrong preimage, replayed and out-of-bounds top-ups refuse; one payment
credits once; no rate refuses paid use); `coax test coax/lib/x402/x402.coax`.

## Paid capability calls and author payouts settle in Bitcoin sats with exact conservation

Capability call settlement, metering, and author payouts (#14060) are gated by
three `#authority` Coax policies in `coax-libs/pay/`:

- `coax-libs/pay/price-policy.coax` admits only Bitcoin/Lightning/Spark satoshi rails
  (`""`, `"sats"`, `"lightning"`, `"spark"`), refusing service credit, cards,
  and altcoins. A paid capability (`fee_msat > 0`) requires a valid Lightning
  Address, mainnet bare Spark address (`spark1...`), or 66-hex compressed node
  pubkey, settles upfront through `x402_settle` with exact amount match and
  replay rejection, and computes exact integer millisatoshi splits where
  `author_msat + dep_msat + platform_msat == price_msat` (zero rounding dust
  lost).
- `coax-libs/pay/receipt-policy.coax` (`openagents.capability.receipt.v1`) verifies every
  signed paid-call receipt against its `pr_<32-hex>` SHA-256 replay-key ID and
  exact split conservation, never serializing request text, response text, or
  payment preimage. Its public deterministic call meter (`rc_meter_run`)
  deduplicates by `payment_hash`, excludes `refunded` / `failed_before_answer`
  calls from revenue and author totals, excludes `is_internal_test` calls from
  `public_calls`, and refuses unsigned or tampered receipts.
- `coax-libs/pay/payout-policy.coax` (`openagents.capability.payout.v1`) enforces exact
  conservation (`paid + held == earned`) on every author payout, converts owed
  millisatoshis to whole satoshis without losing remainder dust (`held_after_msat`),
  is idempotent by `payout_id`, holds balances when no payout address is set or
  owed amount is below the minimum threshold, honors retry backoff and
  `psionic/lib/peer/executor-settlement.coax` rolling UTC caps, and never marks
  `real_bitcoin_moved = true` without a non-zero settled commitment and
  preimage-verified Lightning settlement.

Check: `coax/bin/coax test coax-libs/pay/price-policy.coax --library`,
`coax/bin/coax test coax-libs/pay/receipt-policy.coax --library`,
`coax/bin/coax test coax-libs/pay/payout-policy.coax --library`,
`coax/bin/coax mutate <each> --library --root-only` (0 surviving mutants on all
three), and `coax/bin/coax run openagents/examples/capability-economy-e2e.coax`.

## Promotional credit is a non-money service discount governed by `#authority` policy

Referral bonuses, GitHub connect credit, milestones, campaigns, and lifetime
kickbacks (`docs/business/2026-11-27-referrals-and-promo-credit-spec.md`) are
non-withdrawable, non-transferable USD-micro promotional discounts stored in
`inference.promo_credit`, strictly separate from paid Bitcoin/Lightning credit
in `inference.credit`:

- `coax-libs/pay/referral-policy.coax` (`#authority`, 0 surviving mutants) decides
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
- `coax/web/api/referral-wire.coax` (`openagents.referral.*.v1`, 0 surviving
  mutants) owns wire encoding/decoding for `/api/v1/referral*`; `coax/web/api/referral.c`
  uses plain parameterized SQL with `pg_advisory_xact_lock(...)` (zero new
  PL/pgSQL functions).
- Lifetime kickbacks settle inside the same Postgres transaction as
  `inference.topup_settle` with `UNIQUE (kind, account_id, source_ref)`
  idempotency. Admin clawbacks zero only remaining `inference.promo_credit`
  and never touch paid `inference.credit`.

Check: `coax/bin/coax test coax-libs/pay/referral-policy.coax --library`,
`coax/bin/coax mutate coax-libs/pay/referral-policy.coax --library --root-only` (0 survivors),
`coax/bin/coax test coax/web/api/referral-wire.coax --library`,
`coax/bin/coax mutate coax/web/api/referral-wire.coax --library --root-only` (0 survivors),
and `coax/web/api/tests/referral_e2e_test.sh` (ASan/UBSan).

## Managed USD credit accounting obeys exact conservation with zero silent debits

Every managed USD credit balance change across OpenAgents Cloud (`web/confect/tables/creditLedger.ts`,
`web/confect/shared/credits.ts`, `web/confect/accounts.impl.ts`, `web/confect/events.impl.ts`,
`web/confect/snapshots.impl.ts`, `web/src/server/CreditLedgerService.ts`, `web/src/sandbox/bridge-server.ts`,
and legacy C API `coax/web/api/account-chat-sandbox.c` / `cloud-tools.c`, #14229) enforces:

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
- **Legacy C API settlement parity:** `account-chat-sandbox.c` selects and propagates
  `turns_v2.cost_msat` on claim-time cancels, clamps worker-reported `sandbox_seconds`
  to `(now_ms - dispatched_ms)/1000 + 60` (max `86400`), and shares monotonic
  cumulative high-water (`GREATEST`) settlement semantics with `cloud-tools.c` so
  retries and runner finishes never double-count or drop costs.

Check: `pnpm --dir web exec vitest run src/tests/BillingConservation.test.ts src/tests/StarterCredits.test.ts src/tests/OpenCodeWorkerCli.test.ts`.


