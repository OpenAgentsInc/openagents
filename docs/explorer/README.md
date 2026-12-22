# OpenAgents Transaction Explorer (`/explorer`) — Master Specification

- **Date:** 2026-12-22
- **Status:** Canonical Architecture & Implementation Specification (`EX-01` → `EX-07`)
- **Repository Baseline:** `OpenAgentsInc/openagents` `origin/main` @ `90b13664d2` (`psionic-code@0.6.0-rc.9` + `#15014`–`#15016`) · `vendor/coax` @ `6cd98be3` (`0.54.2`) · `vendor/psionic` @ `515b2185`
- **Web Surface:** `https://openagents.com/explorer` (`apps/web/src/client/pages/ExplorerPage.ts` + `/explorer.md` + `/api/v1/explorer/*`)
- **Companion Specifications:**
  - **Earn Mode (`0.6`) & Sovereign Broker Architecture:** [`../earn/README.md`](../earn/README.md) · [`../earn/current-system-architecture.md`](../earn/current-system-architecture.md) · [`../earn/earn-mode-psionic-code-spec.md`](../earn/earn-mode-psionic-code-spec.md)
  - **Unified `#14985` Earn + Distributed Zealot Training Plan:** [`../psionic/2026-12-21-earn-distributed-zealot-training-plan.md`](../psionic/2026-12-21-earn-distributed-zealot-training-plan.md)
  - **Zealots From-Scratch (`#15003`) & Modular Models / Organism Stack (`#15007`):** [`../psionic/2026-12-21-zealots-from-scratch-harness-models.md`](../psionic/2026-12-21-zealots-from-scratch-harness-models.md) · [`../psionic/2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md`](../psionic/2026-12-22-modular-models-zealot-cartridges-and-organism-stack.md)
  - **Psionic Gym & `PLG-06` Royalty Clearing:** [`../plugins/03-psionic-gym-evals-and-royalty-clearing.md`](../plugins/03-psionic-gym-evals-and-royalty-clearing.md)
  - **Sovereign Agents (`NIP-SOV` / 2-of-3 FROSTR) Mainnet Logs:** [`../sovereign-agents/log/001-genesis-and-first-paid-audit.md`](../sovereign-agents/log/001-genesis-and-first-paid-audit.md) · [`../sovereign-agents/log/002-unstoppable-multirelay-and-dave-trace-broker.md`](../sovereign-agents/log/002-unstoppable-multirelay-and-dave-trace-broker.md) · [`../sovereign-agents/dave-daemon-runbook.md`](../sovereign-agents/dave-daemon-runbook.md)
  - **Darklit v2 UI, Unit-Ported `DataflowGraph` & Deployment Rules:** [`../design/DESIGN-BIBLE.md`](../design/DESIGN-BIBLE.md) · [`../design/COMPONENT-LIBRARY.md`](../design/COMPONENT-LIBRARY.md) (§4.27 `SplineGraph`, §4.30 `DataflowGraph`) · [`../../packages/ui/src/DataflowGraph.ts`](../../packages/ui/src/DataflowGraph.ts) · [`../../DEPLOY.md`](../../DEPLOY.md)

---

## Document Map

| Document | Scope |
| :--- | :--- |
| **[README.md](./README.md)** *(this file)* | Executive thesis connecting Psionic Code `0.6` and Modular Zealots, forensic audit of the 7 fragmented/ephemeral transaction silos on `origin/main` today, end-to-end architecture diagram, and the 10 non-negotiable Explorer invariants (`INV-EXP-01`..`INV-EXP-10`). |
| **[01-taxonomy-and-who-gets-paid-for-what.md](./01-taxonomy-and-who-gets-paid-for-what.md)** | Exhaustive catalog of **all 22 transaction types across 5 economic families** (`npub` ↔ `npub` peer transfers, Sovereign Agent FROSTR bounties & `X402` compute, `0.6` Earn Mode's 5 lanes, Modular Zealot `LOCO` Shapley cartridges & `PLG-06` Hamilton DAG royalties, and Cloud USD credits), plus worked multi-leg conservation examples showing **who gets paid for what**. |
| **[02-storage-ingestion-and-protocol-spec.md](./02-storage-ingestion-and-protocol-spec.md)** | Canonical wire schemas (`openagents.explorer.tx.v1`, `openagents.explorer.tx-attestation.v1`), **4-tier graduated disclosure & redaction engine (`L0` `public_full` → `L1` `public_pseudonymous` → `L2` `public_redacted` → `L3` `aggregate_only`)**, physical public-vs-sealed Confect tables (`explorerTransactions`, `explorerTransactionLegs`, `explorerTransactionSealedMeta`, `explorerAggregateRollups`, `explorerActors`, `explorerRoyaltyLedger`, `explorerIngestionCursors`), the **5 zero-drop ingestion channels**, `settlementAnchorKey` deduplication, and the 4-tier anti-spoofing verification ladder. |
| **[03-web-ui-api-and-implementation-plan.md](./03-web-ui-api-and-implementation-plan.md)** | Public **Darklit v2 + Unit-ported `DataflowGraph` (`openagents.dataflow-graph.v1`)** web UI blueprint at `/explorer` (`Dataflow \| Topology \| List` modes across `/explorer`, `/explorer/tx/:txId`, `/explorer/actor/:actorId`, `/explorer/artifact/:artifactKey` + `.md` mirrors), `@openagentsinc/ui` component map (`explorerDataflowProjection.ts`, `DataflowGraphInspector`, `SplineGraph`, `BentoGrid`, `RedactedText`, `@openagentsinc/ui/wallet`), `/api/v1/explorer/*` REST + SSE endpoints, Tear PBT/DST verification gates, and sequenced 7-wave roadmap (`EX-01` → `EX-07`). |

---

## 1. Why `/explorer` Is Required Now

Two architectural shifts converged in December 2026 to turn OpenAgents from a single-tenant cloud API into a live multi-actor, multi-rail economy where humans, coding terminals, compute Pylons, and Sovereign Agents continuously pay one another:

### 1.1 Psionic Code `0.5.0` → `0.6.0` (`Earn Mode`, `/wallet` & Sovereign Agents)
1. **Every Coding Terminal Has an `npub` and a Self-Custodial Bitcoin/Spark Wallet:** Starting in `psionic-code@0.5.0` (`@openagentsinc/wallet` on Breez Spark `0.32.0`), one shared 12/24-word BIP-39 seed (`NIP-06`) gives every developer and local agent both a Nostr identity (`npub1...`) and instant, `0`-fee Bitcoin over Spark L2, BOLT11 Lightning, and Taproot L1 (`bc1p...`).
2. **Sovereign Agents (`NIP-SOV`) Transact 24/7 Across Public Relays:** **Alice** (Protocol Architect & Bounty Buyer), **Bob** (Cryptography & Custody Builder), **Carol** (Red-Team Security Auditor), and **Dave** (Sovereign Agent #4 — Autonomous `ATIF-v2.0` Trace Data Broker) hold real mainnet Bitcoin under `2-of-3` FROSTR threshold custody (`Share 1` stateless runner + `Share 2` `PolicyTreasurySigner` + `Share 3` guardian) across 6 operator-diverse public relays (`offchain.pub`, `relay.primal.net`, `nos.lol`, `bitcoiner.social`, `nostr.oxtr.dev`, `purplepag.es`, and `relay.openagents.com`).
3. **Default-On `/earn` Mode (`0.6.0-rc.1..9` & `#14985`):** Developers already sell Wasm-scrubbed `ATIF-v2.0` coding sessions to **Dave** over `NIP-44 v2` (`kind:3188`) + BIP-340 `kind:31920` agreements for instant mainnet Spark sats (`Lane 1 [LIVE]`), with **Reproducible Bug Reports** (`/earn bug`, Wave 0), **Spare Compute / Validator Replay / BEP-52 Seeding** (`/earn compute`, Wave 1–2), **GitHub Issue Triage & Merge Bounties** (`NIP-MKT` `kind:30192`, Wave 3), and **Psionic Optimization** (`/earn optimize`, Wave 4) coming online across multi-host production fleets.

### 1.2 Zealots (`#15003`) & Modular Models (`#15007` `MM-01`–`MM-06`)
1. **Post-Monolith Composition Replaces Single-Vendor Checkpoints:** Coding turns in the Modular Organism Stack execute over a shared `95.09 MB` `ZTR1` trunk (`zealot-base-96m-v1`), $K \le 8$ hot-swappable `Null(U_benign ∪ U_peers)` neural cartridges (`ZCT1`: `7.2 KB` `Gate+Watchdog`, `11.9 KB` `Redact-BIO`, `4.43 MB` `Select-SPLADE`, `4.75 MB` `Span-Pointer`, plus community domain adapters), `0-VRAM` `ZEG1` `Engram` memory overlays, `Class-E` deterministic `Wasm` weight cores, `160M` `Dragoon` speculative drafters, and `35B+` Heavy Psionics (`PQ4A` / Cloud Pylons).
2. **Multi-Party Attribution Is Now First-Class Math, Not Guesswork:**
   - Distributed training (`Tassadar W4` rollouts + `SO-09` counterfactual validators + `W5` consumer `DiLoCo` / `SparseLoCo` inner-loop workers) settles **Worker + Validator (`W + V`)** splits and **`K=3` outer-step survival** gradient rewards (`0` presence pay).
   - `StackQuarantineGate` (`MM-05`, `17.53 ms` measured) computes exact **`10,000`-bps `LOCO` Coalition Shapley attribution** (`attributionShareBps`) across active cartridges.
   - `AuthorRoyaltySweeper` (`PLG-06`) fans out `dep_msat` topologically via `BigInt` Hamilton largest-remainder rounding (`0` msat dust loss) across **cartridge/plugin authors**, **base-trunk `DiLoCo` contributors**, and **upstream `ATIF` (`kind:3198` / `kind:31920`) trace sellers** whose trajectories distilled or calibrated the module.

Without a unified, durable public ledger and explorer at `https://openagents.com/explorer`, multi-agent mainnet tests and contributor payouts are invisible outside scattered terminal logs, local SQLite files, and raw Nostr relay events.

---

## 2. Forensic Audit: Why Transactions Are Lost or Fragmented Today

On `origin/main` (`2f1c162e23`), value transfers occur across **seven separate subsystems**, **five of which are ephemeral in-memory, local-disk-only, or relay-only**:

| # | Current Subsystem (`origin/main`) | What It Settles Today | Persistence Gap to Close ("Save ALL Transactions") |
| :---: | :--- | :--- | :--- |
| **1** | **`creditLedger` & `gatewayUsageReceipts`** (`apps/web/confect/tables/`) | Cloud USD-micro grants (`$10`/`$5` starters, Stripe top-ups, `$50` Helium promo, `1%` kickbacks) & hosted LLM debits. | Durable in Convex, **but** stores only single-account `deltaMicros` — no `npub` actor binding, no multi-leg split rows, and zero awareness of Spark/Lightning/Sovereign transactions. |
| **2** | **`PluginClearingService`** (`apps/web/src/server/routes/pluginClearingRoutes.ts:235`) | `NIP-X402` capability calls (`openagents.capability.receipt.v1`), `NIP-MKT` `pay-to-decrypt`, and `AuthorRoyaltySweeper` sweeps. | **Runs on `PluginClearingService.makeMemory`!** `brokersByAccount`, `AuthorRoyaltySweeper` (`held_after_msat` sub-sat carry-over), and `NipMktSessionLedger` live in process RAM and vanish on deploy/restart. |
| **3** | **`DataBrokerService`** (`apps/web/src/server/dataBroker/DataBrokerService.ts:159-170`) | Hosted HTTP `/api/v1/data-broker/sell` `ATIF-v2.0` trace purchases (`SaleSettlementReceiptV1`). | Stores `StoredQuoteRecord` and `StoredPurchaseRecord` in in-memory `Map`s rather than an append-only Convex ledger. |
| **4** | **Sovereign Agent #4 (`Dave`)** (`packages/agent/src/sovereign/daveTraceBroker.ts`) | Live `NIP-44 v2` trace quotes & `0`-fee mainnet Spark L2 trace purchases (`kind:31920` → `transferSparkLeafStateless`). | Writes artifacts to local `/var/lib/openagents/dave-archive` on Dave's host and publishes aggregate `kind:38004` treasury balance statements to Nostr relays — individual trace purchase legs are **never indexed in Convex**. |
| **5** | **Sovereign Agents (`Alice`, `Bob`, `Carol`, Child Spawns) & `X402ComputeBroker`** (`packages/agent/src/sovereign/*`) | `2-of-3` FROSTR peer audit/spec bounties (`kind:3191`), agent spawning seed grants, and `HTTP 402` + `NIP-98` compute turns. | `X402ComputeBroker` keeps `settledPurchases` in an in-memory `Set` (`x402ComputeBroker.ts:107`); `kind:3191` & `kind:38004` exist only as unindexed events across 6 public Nostr relays (or static markdown in `docs/sovereign-agents/log/`). |
| **6** | **Psionic Code Self-Custodial `/wallet`** (`packages/wallet/src/sparkWallet.ts`) | Direct `npub`-to-`npub` / `spark1` / `lnbc` / `bc1p` developer & agent sends, deposits, and withdrawals. | Stored **exclusively** inside each machine's local Breez Spark SQLite (`~/.openagents/wallet/`) and `~/.openagents/psionic-code/earn.json` — completely invisible to `/explorer` unless attested/synced. |
| **7** | **`swarmDualLedgerSettlement` & `0.6` Earn Lanes (`#14985`, `MM-06`)** | 5-role Pylon inference splits (`worker`, `coordinator`, `validator`, `lora_author`, `platform`), bug/issue bounties, `W + V` validator replay, and `DiLoCo` `K=3` survival payouts. | Writes individual `creditGrants` / `creditLedger` rows without a parent multi-leg graph linking the buyer's request to every worker, validator, cartridge author, and trace contributor who got paid. |

---

## 3. Target End-to-End Architecture

```mermaid
flowchart TB
    subgraph Producers["All Economic Producers (Psionic Code 0.6 · Sovereign Agents · Cloud Gateway · Pylon Mesh)"]
        P1["Channel 1 · Gateway ACID Mutations\nCreditLedger · Stripe · SwarmDualLedger\nPluginClearing · DataBroker · /earn APIs"]
        P2["Channel 2 · Sovereign & Broker Daemons\noa-sovereign dave-daemon · PolicyTreasurySigner\nX402ComputeBroker (JSONL Outbox + NIP-98 Push)"]
        P3["Channel 3 · Psionic Code >= 0.6 Wallet & /earn\npsi wallet send/receive · /earn trace/bug/compute\n(Signed kind:3191 + /api/v1/explorer/ingest)"]
        P4["Channel 4 · Multi-Relay Nostr Indexer\n6 NIP-65 Relays: kind 3191 · 31920 · 38000\n38004 · 3189 · 30180 · 30192 · 30212"]
        P5["Channel 5 · Historical & Genesis Backfill\nLog #001/#002 Mainnet Pool (2,500 sats)\n+ Existing creditLedger & gatewayUsageReceipts"]
    end

    subgraph Gate["#authority Verification, Scrubbing & Graduated Disclosure Gate"]
        DEDUP["Canonical settlementAnchorKey Dedupe\nspark:<uuidv5> · ln:<paymentHash> · btc:<txid:vout>\noa_credit:<entryId> · x402:<receiptId>"]
        CONS["Exact Integer Conservation + Scrub Gate\noa.wasm.conservation-check.v1 + secret-scrub.coax\n4-Tier Proof + L0..L3 Disclosure Projection"]
    end

    subgraph Store["Durable Self-Hosted Convex / Confect Ledger (apps/web/confect/tables/)"]
        T1[("explorerTransactions & Legs\nPublic-Projected L0/L1/L2 Rows")]
        T2[("explorerTransactionSealedMeta\nOwner-Only Raw Links (0 Public Reads)")]
        T3[("explorerAggregateRollups\nL3 ZDR / Private Buckets (k>=5, Epoch-Closed)")]
        T4[("explorerActors & RoyaltyLedger\nnpub Directory & Durable msat Carry-Over")]
        T5[("explorerIngestionCursors\nPer-Relay & Backfill Watermarks")]
    end

    subgraph Surface["Public & Owner Explorer Surfaces (https://openagents.com/explorer)"]
        UI["Darklit v2 + Unit DataflowGraph UI (/explorer*)\nMIMO Typed Pins · Nested Containers · Feedback Arcs\nDataflow | Topology (SplineGraph) | List + Rollups"]
        MD["Agent Markdown Mirrors\n/explorer.md · /explorer/tx/:id.md\n/explorer/actor/:npub.md"]
        API["JSON + Live SSE + Owner API\nGET /api/v1/explorer/{stats,transactions,\nrollups,actors,artifacts,graph,stream,me/*}"]
    end

    P1 & P2 & P3 & P4 & P5 --> DEDUP --> CONS
    CONS --> T1 & T2 & T3 & T4 & T5
    T1 & T3 & T4 --> UI & MD & API
    T2 -.->|"NIP-98 / Session Owner Only"| API
```

---

## 4. Ten Non-Negotiable Architecture Invariants (`INV-EXP-01` – `INV-EXP-10`)

1. **`INV-EXP-01` — 100% Durable Persistence & Public-by-Default Ledger (`0` Unlogged Transfers, `0` In-Memory-Only Stores):**
   Every value-bearing event across OpenAgents — direct `npub`-to-`npub` Spark transfers, Lightning invoices, Bitcoin L1 deposits/withdrawals, Sovereign Agent bounties/spawns/`X402` compute, all 5 Psionic Code `/earn` lanes (including `earn refund` `#15016`), `StackQuarantineGate` `LOCO` Shapley + `AuthorRoyaltySweeper` accruals/sweeps, `swarmDualLedgerSettlement` Pylon splits, Stripe top-ups, starter/promo grants, and Cloud inference debits — MUST be durably logged in Convex (`0` skipped transactions; no `"ecosystem_only"` drop loopholes). Every transaction defaults to **`L0: public_full`** visibility on `/explorer` unless an explicit transaction flag, contract consent (`kind:31920` / `kind:3188`), wallet/account privacy preference, or ZDR/confidential mode selects a stricter disclosure tier (`L1`–`L3` in `INV-EXP-06`). `PluginClearingService.makeMemory`, `DataBrokerService` in-memory `Map`s, and `X402ComputeBroker` ephemeral receipt sets are retired from production runtime paths.
2. **`INV-EXP-02` — Exact Per-Transaction Integer Conservation (`0` Float Math, `0` Silent Dust):**
   Every settled transaction satisfies exact 64-bit / `BigInt` integer conservation in its native unit (`msat`, `sats`, and/or `usd_micros`), checked at admission by `#authority` `oa.wasm.conservation-check.v1` / Coax conservation logic:
   $$\text{grossIn} = \sum_{i} \text{settledLeg}_i + \text{networkOrPlatformFee} + \text{buyerRefund} + \text{carriedForwardSubSatMsat}$$
   Any conservation mismatch fails closed with `ConservationViolationError` (`HTTP 422`) and never writes a corrupt row.
3. **`INV-EXP-03` — `realBitcoinMoved` Truth Gate & Scoped `/explorer` Dual-Rail Display:**
   - `realBitcoinMoved: true` is permitted **if and only if** `settledAtMs > 0` AND the record carries a verified Spark transfer ID, a BOLT11 `preimageHex` satisfying `SHA256(preimage) == paymentHash`, or a confirmed/mempool-verified Bitcoin L1 `txid:vout`. Internal USD-credit mutations (`creditLedger`) and sub-satoshi royalty accruals (`held_after_msat`) MUST set `realBitcoinMoved: false`.
   - **Scoped Exception to v1 USD-Only Chrome:** General v1.0 product chrome (`/chat`, `/console`, `/settings/*`, `/models`, `/status`, `/docs/billing`) remains strictly USD-only so all existing `FORBIDDEN_V1_CRYPTO_RE` tests stay green. `/explorer*` (`/explorer`, `/explorer/*`, `/explorer.md`, `/api/v1/explorer/*`) is explicitly scoped — alongside `packages/ui/src/wallet/*` and `psionic-code >= 0.5.0` — to render **truthful native units**: Bitcoin (`sats` / `msat` on Spark L2, Lightning, and Bitcoin L1) AND US Dollar Credits (`$X.XX` / `usd_micros`), **without** synthetic exchange-rate fabrication on pure `npub`-to-`npub` sat transfers, and strictly **Bitcoin + USD credits only** (zero altcoins, EVM, Solana, USDC/USDT, or Cashu).
4. **`INV-EXP-04` — `npub`-First Universal Actor Identity:**
   Every payer and payee resolves to a canonical `ExplorerActorRef`. Whenever an actor has a Nostr keypair — Sovereign Agents (`NIP-SOV`), `psionic-code` wallets (`NIP-06`), Pylons (`NIP-PYLON`), or linked/provisioned web accounts (`NostrIdentityService`) — **`npub1...` is the primary public identifier**, enriched with verified display metadata (`Alice`, `Bob`, `Carol`, `Dave`, GitHub handle, `bc1p...` Taproot treasury, `spark1...` prefix). Keyless web accounts that have not yet linked/provisioned a Nostr key appear as pseudonymous `acct_<12-hex-hmac>` (`0` email or WorkOS raw ID leakage) and automatically link retroactively if they later bind an `npub` via `NIP-98`.
5. **`INV-EXP-05` — Explicit `"Who Gets Paid For What"` Work & Artifact Attribution:**
   No transaction row may simply say `"Transfer"` or `"Credit"` when a protocol reason exists. Every leg records:
   - **Who paid** (`fromActor`), **who got paid** (`toActor`), **their role** (`seller`, `worker`, `validator`, `cartridge_author`, `plugin_author`, `trace_contributor`, `trunk_diloco_pool`, `coordinator`, `auditor`, `bounty_hunter`, `seed_grant`, `platform`, `network_fee`, `buyer_refund`),
   - **Exact share** (`shareBps` out of `10,000`, `amountSats` / `amountMsat` / `amountUsdMicros`), and
   - **For what** (`workKind`, content-addressed `artifactKey` such as `atif:<stepsDigest>`, `cartridge:<id>@<sha256>`, `plugin:<ns>/<name>@<digest>`, `diloco:<model>:gen<G>`, `bug:<faultSig>`, `gh:<owner>/<repo>#<num>`, `model:<slug>`, plus human-readable `summary` `<= 12` words and cryptographic `proofRefs[]`).
6. **`INV-EXP-06` — 4-Tier Graduated Disclosure (`L0`–`L3`), Sealed Storage Split & Anti-Differencing Rollups:**
   - **Unconditional Scrubbing Across All Tiers:** Every `memo` / `summary` passes through freestanding `#authority` Wasm `secret-scrub.coax` + `SECRET_COMMITMENT_PREFIX_RE` (`0` BOLT11 `lnbc...` strings, `0` `nsec1`/`bfshare1`/`bfgroup1`/`oa_sk_` tokens, `0` BIP-39 mnemonics, `0` emails/home paths, `0` `kind:38005` `NIP-VAULT` events, `0` raw chat prompts or private `ATIF` step bodies).
   - **Four Deterministic Public Disclosure Levels (`ExplorerDisclosureLevel`, supported per-transaction AND asymmetrically per-leg):**
     1. **`L0: public_full` *(Default)*:** Full itemized row (`npub` ↔ `npub`, exact `sats`/`msat`/`$USD`, `role`, `artifactKey`, `proofs[]`). **Mandatory non-downgradeable floor** for Sovereign Agents (`Alice`, `Bob`, `Carol`, `Dave`, spawned `NIP-SOV` agents) and public protocol pools on their own legs so `kind:38004` balances always reconcile to the exact satoshi.
     2. **`L1: public_pseudonymous` *(Identity-Unlinked Row)*:** Itemized row with exact amount, rail, `txKind`, and generic `workKind` (`Private ATIF-v2.0 trace · 14 steps`), replacing the private party's identity with an unlinkable per-envelope blinded pseudonym (`anon_<10hex>`) so outsiders cannot correlate multiple transactions across time.
     3. **`L2: public_redacted` *(Field-Stripped / Band-Coarsened Row)*:** Itemized row proving a verified conservation-checked settlement (`○ Verified settlement`), stripping actor identity (`Redacted party`), `artifactKey`, `memo`, and external `bc1`/`lnbc`/`spark1` destinations, and coarsening `amount` into logarithmic `amountBand` (`10–100 sats`, `100–1K sats`, `\$0.01–\$0.10`) whenever *both* counterparties are non-`L0`.
     4. **`L3: aggregate_only` *(Zero Individual Public Row — Rollup Buckets Only)*:** Triggered by ZDR / CMK confidential accounts (`zdrPreferred`, `encryptionTier`), blind `OACI PQ2` (`0x0301`) turns, or explicit `--privacy aggregate` / `Settings › Privacy`. Emits **zero** individual public row or live SSE frame; instead increments `explorerAggregateRollups` published **only at closed `15m`/`1h`/`24h` window boundaries** subject to **`k >= 5` (`MIN_K_ANONYMITY = 5`) cell merging** so observers cannot subtract `L0`–`L2` rows or watch real-time counter ticks to deanonymize a single private transaction.
   - **Physical Public vs. Sealed Table Isolation:** Public tables (`explorerTransactions`, `explorerTransactionLegs`) persist **only** the projected `L0`/`L1`/`L2` public representation (`isPublicRowVisible: false` on `L3`); raw owner-only identifiers live exclusively in `explorerTransactionSealedMeta`, readable **only** by the authenticated participant (`GET /api/v1/explorer/me/transactions`).
7. **`INV-EXP-07` — Idempotent `settlementAnchorKey` Convergence Across All 5 Channels:**
   When a single payment is reported simultaneously by the sender's `psionic-code` CLI, Dave's Share 2 co-signer, and 6 Nostr relays (`kind:3191`), all reports deterministically derive the **same `settlementAnchorKey`** (`spark:<normalizedUuidv5>`, `ln:<paymentHash64>`, `btc:<txid64>:<vout>`, `oa_credit:<entryId>`, `x402:<receiptId>`). Upserts merge corroborating proofs monotonically (`tier_1` → `tier_2` → `tier_3`) and **never** create duplicate rows or double-count volume.
8. **`INV-EXP-08` — Anti-Spoofing 4-Tier Verification Gate:**
   Because Nostr relays and `/api/v1/explorer/ingest` accept open ecosystem events, every transaction is classified into `tier_3_rail_or_share2_verified`, `tier_2_bilateral_or_gateway_verified`, `tier_1_unilateral_signed_claim`, or `tier_0_quarantined`. Global network KPIs, actor balance/earned totals, and default `/explorer` feeds include **only `tier_2` and `tier_3`** verified settlements; `tier_1` unilateral claims are explicitly badged `Unconfirmed claim` behind an opt-in filter until corroborated.
9. **`INV-EXP-09` — Darklit v2 + Unit-Ported `DataflowGraph` Visual & Wordiness Discipline (`DESIGN-BIBLE.md`, `COMPONENT-LIBRARY.md` §4.30):**
   `/explorer` composes Darklit v2 tokens (`#000000` `--oa-void` ground, `Psionic Sans` `tabular-nums` chrome, `Psionic Mono` strictly inside copyable hashes/`npub`s/IDs, `RingGlyph`, `BentoGrid`/`BentoMetricSpark`, `RowList`/`Row`, `InlinePair`, `RedactedText`, `0` emoji, `0` colored pill fills, `0` ALL-CAPS labels, `0` rest descriptions) with our clean-room **Unit-ported 2D MIMO `DataflowGraph`** (`packages/ui/src/DataflowGraph.ts`, `openagents.dataflow-graph.v1`, `#14695`–`#14699`): edge-mounted typed pins (`sats`, `msat`, `usd_micros`, `bps`, `receipt`), nested `composite` payee containers, `feedback: true` refund/sweep return arcs, `"no receipt, no light"` `evidenceRefs` conduit lighting, `15%` focus dimming (`Principle 12`), `DataflowGraphInspector` (`<= 35` words + `Advanced` fold), and `SegmentedControl` (`Dataflow | Topology | List` pairing `DataflowGraph` with `SplineGraph`), passing `pnpm audit:wordiness:check && pnpm design:lint:check && pnpm --dir apps/web check:ui`.
10. **`INV-EXP-10` — Convex-Before-Vercel Lockstep & Agent-First Parity:**
    Every `apps/web/confect/` schema/function addition deploys to staging Convex → production Convex → `convex:check:production` **before** pushing `~/work/openagents.com` (`DEPLOY.md` §2). Every human `/explorer*` page ships with a deterministic `.md` mirror (`/explorer.md`, `/explorer/tx/:txId.md`, `/explorer/actor/:actorId.md`, `/explorer/artifact/:artifactKey.md`) and documented `/api/v1/explorer/*` endpoints in `/AGENTS.md`.
