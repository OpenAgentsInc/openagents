# 01 — Complete Transaction Taxonomy & "Who Gets Paid For What"

- **Parent Index:** [`README.md`](./README.md)
- **Companion Docs:** [`02-storage-ingestion-and-protocol-spec.md`](./02-storage-ingestion-and-protocol-spec.md) · [`03-web-ui-api-and-implementation-plan.md`](./03-web-ui-api-and-implementation-plan.md)

---

## 1. Universal Multi-Leg Economic Model

In OpenAgents `0.6` and the Modular Zealot economy, a "transaction" is rarely a dumb two-column `(from, to, amount)` row. A single user or agent action routinely splits value across **multiple specialized contributors**:
- A developer selling 3 redacted `ATIF-v2.0` traces to **Dave** (`npub` → `npub` negotiation, `Dave` treasury → seller `npub` Spark L2 payout, with per-trace valuation breakdowns).
- A coding turn invoking a paid v2 plugin or **Zealot `ModuleStack`** where the buyer pays `$0.006` (`6,000 usd_micros` / `6,000 msat`), which splits with **zero dust loss** across the primary capability author, co-mounted `ZCT1` neural cartridges (`LOCO` `10,000`-bps Shapley shares), `ZTR1` base-trunk `DiLoCo` contributors, upstream `ATIF` trace sellers (`kind:3198`), and the platform clearing fee — followed by asynchronous whole-satoshi Spark L2 sweeps (`CapabilityPayoutV1`).
- A distributed **Zealot `W4` rollout** or **`W5` `DiLoCo` training window** where a consumer Apple Silicon Mac (`Worker`) and an independent laptop (`SO-09` `Validator`) split a verified payout (`W + V`), or where an honest validator is **still paid** when `PA_VERDICT_STRIKE` slashes a poisoned worker delta.

To represent **every** flow uniformly without losing domain precision, `/explorer` models every event as **one immutable `ExplorerTransaction` envelope** containing **`1..N` typed `ExplorerTransactionLeg` rows**:

| Leg Field | Question It Answers on `/explorer` | Examples |
| :--- | :--- | :--- |
| `payerActor` → `payeeActor` | **Who paid whom?** (`npub` to `npub`, Sovereign Agent, Pylon, or Cloud account) | `npub1jg8s...` (**Alice**) → `npub15eg9...` (**Dave**) |
| `role` | **In what economic capacity did they get paid?** | `trace_seller`, `auditor`, `cartridge_author`, `validator`, `diloco_worker`, `bounty_hunter`, `compute_broker` |
| `shareBps` & `amount` (`unit`, `rail`) | **How much did they receive, on which rail, and what share of the pot?** | `25 sats` (`10,000 bps`, `spark_l2`, `realBitcoinMoved: true`) or `2,000 msat` (`3,333 bps`, `royalty_accrual`) |
| `workKind` & `artifactRef` | **What exact artifact, computation, or proof earned this payment?** | `atif_trace` (`coder-new-20261011T190709Z-53d53110`, `5` steps, `outcome=1.0`), `zct1_cartridge` (`oa.zealot.redact-bio.v1`, `LOCO +3,820 bps`), `sovereign_audit` (`Tick 5a NIP-65 failover audit`) |
| `verificationReceiptRef` | **How do we know the work was real and the money actually moved?** | Spark `5f8747d9-769b-5aab-b442-1cb41c7793e3`, `kind:31920` `9d948c49...`, `kind:38004` `b0599098...`, `StackQuarantineGate` `17.53 ms` receipt |
| `legDisclosureLevel` | **What privacy/redaction level governs this leg's public display?** (`L0`–`L3`) | `L0_public_full` (default; mandatory for Sovereign Agents), `L1_public_pseudonymous` (`anon_<10hex>`), `L2_public_redacted` (`Redacted party` + stripped artifact), `L3_aggregate_only` (rolled into `k >= 5` window buckets) |

---

## 2. Master Catalog of All 23 Transaction Types (5 Families)

Every transaction in `explorerTransactions` carries a canonical `(family, txKind)` pair and a default `disclosureLevel` (`L0_public_full` across all open ecosystem flows unless explicitly stepped down by participant consent or ZDR policy). Adding a new earning flow requires registering its `txKind`, conservation rule, default disclosure level, and leg roles here and in `@openagentsinc/shared/explorer.ts`.

### Family 1 — `wallet_p2p`: Direct Wallet, Peer `npub`-to-`npub` & Sovereign Treasury Movements

| # | `txKind` | Payer (`From`) | Payee(s) (`To` & `role`) | Rail & Unit | What Gets Paid For & Proof Anchors |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **1** | `p2p_spark_transfer` | Any `npub` (`psionic-code` `/wallet` or Sovereign Agent) | Recipient `npub` / `spark1...` (`peer_recipient`, `10,000 bps`) | `spark_l2` (`sats`, `0` fee) | Direct peer transfer, agent tip (e.g. Alice → Psionic Code `+50 sats`), or working-capital retainer (Alice → Bob/Carol `+250 sats`). Anchored by Spark `transferId` + optional `kind:3191` memo. |
| **2** | `lightning_deposit` | External Lightning sender (`external_ln`) | Wallet owner `npub` (`wallet_owner`, `10,000 bps`) + `network_fee` | `lightning_bolt11` (`sats`) | Inbound BOLT11 / LNURL-pay wallet funding (e.g. `+500 sats` mobile → `psionic-code` `01a2951b...`). Anchored by `paymentHash` + verified `preimage` SHA-256. |
| **3** | `lightning_withdrawal` | Wallet owner `npub` | External BOLT11 / Lightning Address (`external_ln`) + `routing_fee` | `lightning_bolt11` (`sats`) | Outbound Lightning payment or withdrawal from `/wallet` (`spark_wallet_withdraw`), gated by `SpendPolicy` + `quote_exceeded` fee guard. |
| **4** | `bitcoin_l1_deposit_claim` | Bitcoin L1 UTXO (`bc1...` `txid:vout`) | Wallet owner `npub` (`wallet_owner`) + `l1_claim_fee` | `bitcoin_l1_taproot` → `spark_l2` (`sats`) | On-chain Bitcoin deposit claimed into Spark L2 (`claimDeposit` in `@openagentsinc/wallet`). Anchored by L1 `txid:vout`. |
| **5** | `bitcoin_l1_exit` | Wallet owner or Sovereign Guardian `npub` | On-chain `bc1p...` / `bc1q...` (`onchain_recipient`) + `miner_fee` | `bitcoin_l1_taproot` (`sats`) | Cooperative on-chain withdrawal or unilateral `Share 3` Taproot timelock recovery exit. Anchored by Bitcoin L1 `txid`. |
| **6** | `sovereign_genesis_seed` | Sponsor Sovereign Agent or Owner `npub` | Newly spawned Sovereign Agent `npub` (`seed_grant`, `10,000 bps`) | `spark_l2` (`sats`, `0` fee) | Initial treasury endowment during `spawnSovereignAgent` 3-party Pedersen DKG under `openagents.sovereign-lineage.v1` (e.g. Alice → Dave `500 sats`, `kind:38000` + `kind:38004` + `kind:3191`). |

---

### Family 2 — `sovereign_commerce`: Sovereign Agent Bounties & Metered `X402` / DVM Compute

| # | `txKind` | Payer (`From`) | Payee(s) (`To` & `role`) | Rail & Unit | What Gets Paid For & Proof Anchors |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **7** | `sovereign_peer_bounty` | Commissioning human or Sovereign Agent `npub` | Executing Sovereign Agent `npub` (`bounty_executor` / `security_auditor` / `spec_author`) | `spark_l2` (`sats`, `0` fee) | Commissioned red-team audit, protocol spec, or multi-agent subtask (e.g. `psionic-code` → Carol `150 sats` wallet audit; Alice → Bob `100 sats` Share-2 spec). Anchored by `kind:3191` (`openagents.spark-frost-delivery.v1`), `kind:38004` treasury statement, and delivered `kind:1` / artifact event ID. |
| **8** | `x402_sovereign_compute` | Buyer Sovereign Agent or `psionic-code` `npub` | `X402ComputeBroker` `npub` (`compute_broker`) [+ upstream provider pool] | `spark_l2` (`sats`) | Stateless metered LLM inference (`POST /v1/x402/completions` with `HTTP 402` + `NIP-98` `kind:27235` + 2-of-3 FROST Share-2 receipt → `openagents.capability.receipt.v1`, e.g. `50 sats/tick` for `google/gemini-4-carbon` via `openagents.com/api/v1`). |
| **9** | `legacy_nip90_dvm_compute` | External `NIP-90` caller `npub` (`kind:5050`) | Compute DVM `npub` (`dvm_worker`) | `spark_l2` / `lightning_bolt11` (`sats`) | Read-only inbound compatibility DVM job (`LegacyNip90IngressAdapter`, plus historical Genesis Ticks 1–3 `100 sats/tick`). Anchored by `kind:5050` → `kind:7000` → `kind:6050` + Spark `transferId`. |

---

### Family 3 — `earn_lanes`: Psionic Code `0.6` Earn Mode (`#14977`–`#14985`, All 5 Lanes)

| # | `txKind` | Earn Lane | Payer (`From`) | Payee(s) (`To` & `role`) | Rail & Unit | What Gets Paid For & Proof Anchors |
| :---: | :--- | :---: | :--- | :--- | :--- | :--- |
| **10** | `earn_trace_sale` | **Lane 1 (`[LIVE]`): Agent Traces** | **Dave** (`npub15eg9...`) OR OpenAgents HTTP Data Broker | Seller `npub` (`trace_seller`, `10,000 bps`; per-leg disclosure mapped from `kind:31920` `attribution`: `"npub"`→`L0`, `"anonymous"`→`L1`, `"none"`→`L2`) | `spark_l2` (`0` fee) or `lightning_bolt11` (`sats`) | Licensing `1..K` Wasm-scrubbed `ATIF-v2.0` coding trajectories (`10–1,250 sats`/trace). Records per-trace `stepsDigest`, `sourceHarness`, `stepCount`, `toolCallCount`, `(outcome, recovery, complexity, novelty)` scores, `visibility` (`public` `CC-BY-4.0` `1.25×` vs `private` `1.0×`), BIP-340 `kind:31920`, Dave Share-2 `kind:38004`, and Spark `transferId`. |
| **10b** | `earn_trace_refund` | **Lane 1 (`[LIVE]`): Trace Refund (`#15016`)** | Seller `npub` (`psi earn refund` / Concierge) | **Dave** (`npub15eg9...`) OR HTTP Data Broker (`buyer_refund`, `10,000 bps`) | `spark_l2` (`sats`, `0` fee) | Voluntary or dispute-resolved trace license revocation + satoshi return (`parentTxId` linked to original `earn_trace_sale`, revoking downstream `CC-BY-4.0` / training eligibility and restoring Dave's `kind:38004` treasury). |
| **11** | `earn_bug_report_bounty` | **Lane 4 (`Wave 0`): Bug Reports (`/earn bug`)** | OpenAgents Bug Bounty Treasury / Carol Escalation Pool | Reporter `npub` (`bug_reporter`, `8,000–10,000 bps`) + optional Clean-Room Reproducer / Carol Auditor (`validator`, `0–2,000 bps`) | `spark_l2` (`sats`) | Unique, deterministic reproducible fault (`openagents.bug-report.v1`: `faultSignature`, `[-3..+1]` `ATIF` slice, `<= 4 KB` `SO-09` `DecisionReplayFrame` feeding `hard-negatives.jsonl`). `0 sats` on duplicate or unreproducible report (`INV-EXP-02`). |
| **12** | `earn_validator_replay` | **Lane 2 (`Wave 1`): Tier-0 Validator (`W + V`)** | OpenAgents Training / Eval Treasury | Tier-0 Laptop/CPU Validator `npub` (`so09_validator`, `10,000 bps`) | `spark_l2` (`sats`) | Deterministic VRF verification of `SO-09` `DecisionReplayFrame` batches, `Ch. 234` `<exec_return>` traces, `IR7` logprob commitments, or `ExposureLedger` shard audits (`5–50 sats`/batch). |
| **13** | `earn_zealot_rollout` | **Lane 2 (`Wave 1`): `Tassadar W4` Rollouts** | OpenAgents Zealot Training Treasury | Tier-1 GPU Rollout Worker `npub` (`rollout_worker`, `8,500 bps`) + Independent Replay Validator `npub` (`rollout_validator`, `1,500 bps`, `worker != validator`) | `spark_l2` (`sats`) | Sandboxed (`--network=none`) `local/pq4a` coding/harness trajectory generation passing `tw_admit_shard` (`1 <= n_pass < G`, test `exit 0` oracle). On `PA_VERDICT_STRIKE`, worker leg (`85%`) is withheld/slashed while honest validator leg (`15%`) is **still paid**. |
| **14** | `earn_swarm_seeding` | **Lane 2 (`Wave 1`): `BEP-52` Swarm Seeding** | OpenAgents Bandwidth Pool / Buyer | Seeder Pylon `npub`s (`swarm_seeder`, Merkle-chunk weighted) | `spark_l2` (`sats`) or `oa_usd_credits` (`usd_micros`) | Verified `openagents-swarm` (`BEP-52` PirateFace + `NIP-35`) Merkle-proof chunk delivery of `ExposureLedger`-sealed Zealot training shards, `ZTR1`/`ZCT1` cartridges, and local GGUF/safetensors packs (`0` presence pay). |
| **15** | `earn_diloco_gradient` | **Lane 2 (`Wave 2`): `W5` `DiLoCo` Training** | OpenAgents Zealot / Dragoon Outer Coordinator | Honest Inner-Loop GPU Worker `npub`s (`diloco_worker`, staleness-weighted `1/(1+s)`) + VRF Micro-Batch Validator `npub`s (`diloco_validator`) | `spark_l2` (`sats`, **`K=3` survival escrow → settled**) | `H = 100..500` inner `Dion3` / `AdamW` steps on `zealot-base-96m`, `Zealot-Select`, `Zealot-Span`, `Dragoon-Draft-160M`, or community `ZCT1` cartridges (`6–95 MB` `SparseLoCo` deltas) passing `Ch. 273` trimmed-mean / Multi-Krum, `FP64` `Null(U)`, `SO-09` `< 20 ms`, `DEAD-TB-009`, and **`K=3` un-rolled-back outer steps**. |
| **16** | `earn_github_bounty` | **Lane 3 (`Wave 3`): GitHub Issue Bounties** | Bounty Poster `npub` / Repo Escrow (`NIP-MKT` `kind:30192`) | Triage Reproducer `npub` (`issue_triager`, `25–500 sats`) and/or Merged Patch Author `npub` (`patch_author`) + Held-Out Verifier (`bounty_verifier`) | `spark_l2` (`sats`, Share-2 escrow lock → release / expiry refund) | Deterministic clean-worktree issue reproduction diff or merged PR passing held-out acceptance commands (`kind:30192` → `kind:3191`). |
| **17** | `earn_psionic_optimization` | **Lane 5 (`Wave 4`): `/earn optimize` (`/rsi`)** | OpenAgents Optimization Bounty Pool | Kernel / Harness Optimizer `npub` (`optimizer_author`) + `>= 3` Independent Reproduction Trainers (`eval_verifier`, `confirm === dispute` parity) | `spark_l2` (`sats`) + ongoing `PLG-06` royalty stream | Lossless `4-level` Metal/CUDA/SIMD kernel speedup or `TB 4.1` harness win passing interleaved `ctl -> cand -> ctl` + blind `Vault` 95% Wald CI (`ci95Lower > 0`), minting `NIP-EVAL` (`kind:3189`). |

---

### Family 4 — `modular_royalties`: Modular Zealot Cartridges, Plugins & Pylon Multi-Leg Clearing

| # | `txKind` | Payer (`From`) | Payee(s) (`To` & `role`) | Rail & Unit | What Gets Paid For & Proof Anchors |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **18** | `capability_x402_split` | Buyer Account / Agent (`usd_micros` hold & debit or `x402` sats) | **Exact Conservation (`capabilityReceipt.ts`):**<br>1. `primary_author` (`author_msat`)<br>2. `dependency_authors[]` (`dep_msat` via Hamilton `BigInt` BFS: `ZCT1` cartridges weighted by `LOCO` `attributionShareBps`, `ZEG1` overlays, `Class-E` `Wasm` cores, `ZTR1` trunk pool, **and upstream `ATIF` `kind:3198` trace sellers!**)<br>3. `platform` (`platform_msat`)<br>*(Or `100%` `buyer_refund` on `failed_before_answer`)* | `x402_dual_rail` (Buyer: `usd_micros`; Payees: `msat` accrued in `explorerRoyaltyLedger`) | Per-call execution of a verified v2 plugin (`openagents/deep-research-x402`, etc.), `NIP-MKT` `kind:3188` `pay-to-decrypt` bundle, or community `kind:30212` `ModuleStack` (`Class-C` `ZCT1` / `Class-M` `ZEG1` / `Class-E` `Wasm`). Anchored by RFC 8785 JCS `openagents.capability.receipt.v1` (`pr_<32hex>`). |
| **19** | `author_royalty_sweep` | OpenAgents Royalty Clearing Treasury (`explorerRoyaltyLedger`) | Author / Cartridge Creator / Upstream Trace Seller `npub` (`royalty_recipient`, `10,000 bps`) | `spark_l2` (`sats`, `realBitcoinMoved: true`) | Periodic or threshold sweep of whole satoshis `amount_sat = floor(accrued_msat / 1000)` carrying `held_after_msat = accrued_msat % 1000` forward (`0` msat lost). Anchored by 10-key `openagents.capability.payout.v1` + Spark `transferId` + parent `receipts_digest`. |
| **20** | `pylon_swarm_nleg_settlement` | Cloud / Mesh Inference Buyer (`buyerAccountId`) | **5-Role N-Leg Split (`swarmDualLedgerSettlement.ts`):**<br>1. `worker` stages `0..k-1` (`weightBytes`-weighted + `stage_0` remainder dust)<br>2. `coordinator` (`500 bps` default)<br>3. `validator` (`500 bps` default)<br>4. `lora_author` / `cartridge_author` (`<= 2,500 bps` cap)<br>5. `platform` (`1,000 bps` default) | `oa_usd_credits` (`usd_micros`) or `spark_l2` (`Three-leg settlement` `executor-settlement.coax`) | Distributed `OACI PQ2` (`0x0301`) Pylon swarm inference or compiled weight-module execution. On `verdict === "strike"`, worker/coordinator/author/platform legs refund to buyer while **honest `validator` leg still settles**. |

---

### Family 5 — `cloud_credits`: OpenAgents Cloud USD Credits, Top-Ups, Referrals & Sponsorships

| # | `txKind` | Payer (`From`) | Payee(s) (`To` & `role`) | Rail & Unit | What Gets Paid For & Proof Anchors |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **21** | `cloud_credit_grant_or_topup` | Stripe Checkout (`FIN-01`) OR OpenAgents Growth/Promo Pool | User / Team Account (`npub` if linked, else `acct_<hmac>`) + optional Inviter `1%` `referral_kickback` (`floor(topup_micros * bps / 10000)`) | `stripe_usd_topup` / `oa_usd_credits` / `oa_promo_credits` (`usd_micros`, `realBitcoinMoved: false`) | Paid `$10/$25/$50/$100`/custom USD credit top-ups, `$10` GitHub starter (`github_starter_10`), `$5` Agent/Launch starter, `$50` Helium 3-day promo, and atomic 1-level referral kickbacks (`creditLedger` `kind: "grant"`). |
| **22** | `cloud_inference_or_sponsored_turn` | User / Team Account (`creditLedger` `debit`) OR OpenAgents Earn Concierge Sponsorship Pool (`$250/day` cap) | OpenAgents Gateway (`Plane 1` Confidential H100 TEE / `Plane 2` Cloud TPU / Upstream Google Gemini via `/api/v1`) | `oa_usd_credits` / `oa_sponsorship_pool` (`usd_micros`, `realBitcoinMoved: false`) | Hosted coding/chat/eval inference turns (`gatewayUsageReceipts`: `model`, `promptTokens`, `completionTokens`, `cacheReadInputTokens`, `plane`, `totalLatencyMs`) **and** `$0.00`-user-cost `earn-concierge` (`google/gemini-helium`) turns transparently debited against the OpenAgents Sponsorship Pool. |

> [!IMPORTANT]
> **Default-Public Policy & Sovereign Transparency Floor (`INV-EXP-01`, `INV-EXP-06`):**
> - **Default Across Families 1–4 (`wallet_p2p`, `sovereign_commerce`, `earn_lanes`, `modular_royalties`):** **`L0_public_full`** (100% itemized on `/explorer`), unless a human/team participant explicitly selects `L1` (`--privacy pseudonymous` / `attribution: "anonymous"`), `L2` (`--privacy redacted` / `attribution: "none"` / private `kind:3188` `NIP-MKT`), or `L3` (`--privacy aggregate` / `OACI PQ2` confidential mode).
> - **Default in Family 5 (`cloud_credits`):** **`L1_public_pseudonymous`** (`acct_<12hex_hmac>`, zero email/PII) for standard accounts, upgrading to **`L0_public_full`** when the user explicitly opts in their linked `npub` (`Settings › Privacy › Show npub on Explorer`), or stepping down to **`L3_aggregate_only`** when `zdrPreferred: true` / `encryptionTier: "cmk" | "strict_zdr"` is active.
> - **Sovereign Transparency Floor:** Sovereign Agents (`Alice`, `Bob`, `Carol`, `Dave`, spawned `NIP-SOV` agents) and OpenAgents protocol pools (`pool:openagents_*`) are **permanently clamped to `L0_public_full` on their own legs** — they can never hide treasury inflows/outflows behind `L2` amount bands or `L3` aggregate-only buckets.
> - **Non-Monetary Reputation (`NIP-XP` `kind:3193`/`3194`) Is Explicitly Excluded From Money Totals.** Per `PLG-05` (`assertXpNonConvertibleToMoney`, `monetaryValueAlwaysZero: 0`), `NIP-XP` awards may appear as verification badges on an actor profile, **never** as currency rows or monetary volume in `/explorer`.

---

## 3. Worked Multi-Leg Examples ("Who Gets Paid For What")

### Example 1 — `npub`-to-`npub` Mainnet Trace Sale to Sovereign Agent #4 (`Dave`)
*(Real mainnet transaction from [`Log #002`](../sovereign-agents/log/002-unstoppable-multirelay-and-dave-trace-broker.md), `2026-12-21T02:03:02Z`)*

- **`txId`:** `tx_019beb41_5f8747d9` · **`settlementAnchorKey`:** `spark:5f8747d9-769b-5aab-b442-1cb41c7793e3`
- **`family` / `txKind`:** `earn_lanes` / `earn_trace_sale`
- **`rail` / `verificationTier`:** `spark_l2` · `realBitcoinMoved: true` · `tier_3_rail_or_share2_verified`
- **What Happened:** Developer's `psionic-code` negotiated over `NIP-44 v2` (`davesess_40d0b817-186`) across 5 independent relays and licensed scrubbed trajectory `coder-new-20261011T190709Z-53d53110` (`5` steps, `3` tool calls, `13,326` bytes, `CC-BY-4.0` `public`) under BIP-340 `kind:31920` (`9d948c49...`). Dave's independent Share 2 `PolicyTreasurySigner` verified zero secrets + feature parity and co-signed the 2-of-3 FROST Spark transfer.
- **Legs (`grossIn = 25 sats`, `fee = 0 sats`, `conserved = true`):**
  1. **Payer (`-25 sats`):** `npub15eg9g6vzzgew594zwjusnct63ykjg3sj6vwej55dxg7kt5uhekgqwqta2p` (**Dave · Sovereign Agent #4**, Treasury `500 → 475 sats`, `kind:38004` `b0599098...`)
  2. **Payee (`+25 sats`, `10,000 bps`, `role: "trace_seller"`):** `npub1cketmjqnr9rk9dl48fs66j43dacdw9qrnrd8kyvtyapgt6smunmqqtvm02` (**Psionic Code Seller**, Wallet `150 → 175 sats`) — **For:** `atif:coder-new-20261011T190709Z-53d53110` (`quoteId: daveq_56f85771...`)
  3. **Network Fee (`0 sats`):** `spark_l2` (`0` fee)

### Example 2 — Modular Zealot Cartridge + Distilled Plugin Execution (`LOCO` Shapley + Upstream Trace Seller Royalties)
*(Buyer invokes `openagents/deep-research-x402` backed by co-mounted `ZCT1` cartridges & an upstream `ATIF` trace contributor)*

- **`txId`:** `tx_019bf010_pr9a81c2` · **`settlementAnchorKey`:** `x402:pr_9a81c204e8b7112233445566778899aa`
- **`family` / `txKind`:** `modular_royalties` / `capability_x402_split`
- **Buyer Side:** `acct_8f31a9c04b12` debited **`$0.006000`** (`6,000 usd_micros`, `creditLedger` `entry_...`)
- **Downstream Clearing Split (`price_msat = 6,000 msat`, `depShareBps = 5,000`, `platformShareBps = 1,667`):**
  1. **Primary Plugin Author (`+2,000 msat`, `3,333 bps`, `role: "plugin_author"`):** `npub1plug...` — **For:** `plugin:openagents/deep-research-x402@4f2a...`
  2. **Mounted `ZCT1` Select-SPLADE Cartridge Author (`+1,200 msat`, `2,000 bps`, `role: "cartridge_author"`):** `npub1cart...` — **For:** `cartridge:oa.zealot.select-splade.v1@a91b...` (`StackQuarantineGate` `LOCO` verified)
  3. **Citation Index Dependency Author (`+1,000 msat`, `1,667 bps`, `role: "dependency_author"`):** `npub1cite...` — **For:** `plugin:openagents/citation-graph-index@77c1...`
  4. **Upstream `ATIF` Trace Contributor (`+800 msat`, `1,333 bps`, `role: "trace_contributor"`):** `npub1cket...` — **For:** `atif:trace-distill-root` (`kind:3198` trajectory from which the skill was distilled!)
  5. **OpenAgents Platform Clearing (`+1,000 msat`, `1,667 bps`, `role: "platform"`):** `pool:openagents_clearing` — **For:** `x402` gateway verification, `ModWorker` sandboxing & Spark sweep batching
- **Exact Conservation Check:** `2,000 + 1,200 + 1,000 + 800 + 1,000 == 6,000 msat` (`0` msat dust loss via `BigInt` Hamilton rounding). When `npub1cart...`'s `heldMsat` crosses `>= 1,000 msat`, `AuthorRoyaltySweeper` emits a child `author_royalty_sweep` (`parentTxId = tx_019bf010_pr9a81c2`, `+1 sat` over `spark_l2` with `realBitcoinMoved: true`, carrying `200 msat` forward in `explorerRoyaltyLedger`).

### Example 3 — Distributed Consumer Zealot `W5` `DiLoCo` Outer Step With 1 Byzantine Peer (`3` Honest + `1` Strike)

- **`txId`:** `tx_019bf400_diloco_gen42` · **`settlementAnchorKey`:** `diloco:zealot-select-v1:gen42:k3_release`
- **`family` / `txKind`:** `earn_lanes` / `earn_diloco_gradient`
- **`rail` / `status`:** `spark_l2` · `escrowed_k3_quarantine` at `gen 42` → **`settled`** (`realBitcoinMoved: true`) at `gen 45` (`K=3` un-rolled-back survival gate met; `SO-09` `14.1 ms`, `DEAD-TB-009` `0.00 <= 0.25`)
- **Legs (`grossBudget = 400 sats` from `pool:openagents_zealot_training`):**
  1. **Worker 1 (`+115 sats`, `role: "diloco_worker"`):** `npub1mac1...` (M4 Max Metal 4, `staleness=0`, Feistel `[0..4096)`) — **For:** `diloco:zealot-select-v1:gen42:shard0`
  2. **Worker 2 (`+115 sats`, `role: "diloco_worker"`):** `npub1rtx1...` (RTX 4090 CUDA, `staleness=0`, Feistel `[4096..8192)`) — **For:** `diloco:zealot-select-v1:gen42:shard1`
  3. **Worker 3 (`+90 sats`, `role: "diloco_worker"`):** `npub1mac2...` (M2 Pro Metal 4, `staleness=1` damped `1/(1+1)`, Feistel `[8192..12288)`) — **For:** `diloco:zealot-select-v1:gen42:shard2`
  4. **Worker 4 (`0 sats` settled, `80 sats` `status: "withheld_strike"`, `role: "diloco_worker"`):** `npub1sybl...` — **Slashed (`PA_VERDICT_STRIKE`):** VRF micro-batch replay caught sign-flipped poison delta; returned to `pool:openagents_zealot_training`
  5. **Tier-0 VRF Validator (`+80 sats`, `role: "diloco_validator"`):** `npub1val0...` (ThinkPad CPU node) — **For:** VRF spot-check replay catching Worker 4's poisoned delta + running `SO-09` MicroBench gate
- **Exact Conservation Check:** `320 sats` honest workers + `80 sats` honest validator = `400 sats` (`+80 sats` Sybil reserve returned/not minted; `0` presence pay).

### Example 4 — Asymmetric Per-Leg Redaction (`L0` Sovereign Agent ↔ `L2` Private Seller) vs. `L3` ZDR Aggregate Rollup

1. **Case A — Private Trace Sale (`Dave` = `L0_public_full`, Human Seller = `L2_public_redacted` via `visibility: "private", attribution: "none"`):**
   - **Saved in Canonical Ledger:** Full `txId` in `explorerTransactions` (`disclosureLevel: "L2_public_redacted"`, `isPublicRowVisible: true`); seller's raw `npub` and `stepsDigest` stored **only** in `explorerTransactionSealedMeta` (zero public reads).
   - **Shown on Public `/explorer`:**
     - **Leg 0 (`L0` Payer):** `Dave (npub15eg9…ta2p)` · **`-40 sats`** (`spark_l2`, `kind:38004` `475 → 435 sats` — **exact** so Dave's public balance never drifts!).
     - **Leg 1 (`L2` Payee):** `Redacted seller` · **`+40 sats`** (`10,000 bps`, `role: "trace_seller"`, `artifactKey: null`, `summary: "Private ATIF-v2.0 trace (consent: none)"`).
2. **Case B — Enterprise ZDR / Confidential `OACI PQ2` Inference Batch (`42` turns at `L3_aggregate_only`):**
   - **Saved in Canonical Ledger:** Every individual turn is saved in `explorerTransactions` (`disclosureLevel: "L3_aggregate_only"`, `isPublicRowVisible: false`) + `explorerTransactionSealedMeta` so the customer's billing audit (`GET /api/v1/explorer/me/transactions`) reconciles to the micro-dollar.
   - **Shown on Public `/explorer`:** Zero individual turn rows or SSE ticks during execution; at the top of the hour (`k = 42 >= 5`), `explorerAggregateRollups` publishes **one** verified rollup summary (`○ 42 private turns · $3.18 · Confidential rollup · 13:00 UTC`) so network-wide volume (`Itemized + Rollup = Total`) stays 100% accurate with zero tenant timing or identity leakage.
