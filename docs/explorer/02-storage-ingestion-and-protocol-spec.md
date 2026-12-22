# 02 — Storage Schema, Zero-Drop Ingestion & Protocol Specification

- **Parent Index:** [`README.md`](./README.md)
- **Companion Docs:** [`01-taxonomy-and-who-gets-paid-for-what.md`](./01-taxonomy-and-who-gets-paid-for-what.md) · [`03-web-ui-api-and-implementation-plan.md`](./03-web-ui-api-and-implementation-plan.md)

---

## 1. Registered Wire Schemas (`protocols/proto/explorer/`)

Per `AGENTS.md` (*Protocol & wire registry*), all wire and stored shapes start in `protocols/proto/` and register in `protocols/proto/registry.json` (verified by `./vendor/coax/coax/web/tool.sh wire-check`).

### 1.1 Canonical Transaction Envelope — `openagents.explorer.tx.v1`
**Path:** `protocols/proto/explorer/explorer-tx-v1.json`  
**TypeScript Codec:** `packages/shared/src/explorer.ts`  
**`#authority` Conservation & Anchor Kernel:** `runtime/local/kernels/explorer-conservation.coax` (`0` surviving mutants)

```json
{
  "schema": "openagents.explorer.tx.v1",
  "txId": "tx_019beb41_5f8747d9",
  "settlementAnchorKey": "spark:5f8747d9-769b-5aab-b442-1cb41c7793e3",
  "parentTxId": null,
  "family": "earn_lanes",
  "txKind": "earn_trace_sale",
  "status": "settled",
  "rail": "spark_l2",
  "primaryUnit": "sats",
  "realBitcoinMoved": true,
  "verificationTier": "tier_3_rail_or_share2_verified",
  "createdAtMs": 1797818581000,
  "settledAtMs": 1797818582000,
  "summary": "Dave purchased 1 ATIF-v2.0 coding trace (CC-BY-4.0)",
  "work": {
    "workKind": "atif_trace",
    "primaryArtifactKey": "atif:53d53110a8c94e12f001928374655647382910abcef0123456789abcdef01234",
    "artifactLabel": "coder-new-20261011T190709Z-53d53110",
    "metrics": {
      "traceCount": 1,
      "stepCount": 5,
      "toolCallCount": 3,
      "outcomeScore": 1.0,
      "visibility": "public"
    }
  },
  "conservation": {
    "grossInMsat": 25000,
    "settledPayeesMsat": 25000,
    "feeMsat": 0,
    "buyerRefundMsat": 0,
    "carriedForwardMsat": 0,
    "grossInUsdMicros": 0,
    "settledPayeesUsdMicros": 0,
    "feeUsdMicros": 0,
    "buyerRefundUsdMicros": 0,
    "conserved": true
  },
  "legs": [
    {
      "legIdx": 0,
      "direction": "debit",
      "actorKey": "npub:npub15eg9g6vzzgew594zwjusnct63ykjg3sj6vwej55dxg7kt5uhekgqwqta2p",
      "counterpartyActorKey": "npub:npub1cketmjqnr9rk9dl48fs66j43dacdw9qrnrd8kyvtyapgt6smunmqqtvm02",
      "role": "trace_buyer",
      "shareBps": 10000,
      "amountMsat": 25000,
      "amountSats": 25,
      "amountUsdMicros": 0,
      "status": "settled",
      "workKind": "atif_trace",
      "artifactKey": "atif:53d53110a8c94e12f001928374655647382910abcef0123456789abcdef01234",
      "memo": "Quote daveq_56f85771a61b47de809d7d1bbe55fafa"
    },
    {
      "legIdx": 1,
      "direction": "credit",
      "actorKey": "npub:npub1cketmjqnr9rk9dl48fs66j43dacdw9qrnrd8kyvtyapgt6smunmqqtvm02",
      "counterpartyActorKey": "npub:npub15eg9g6vzzgew594zwjusnct63ykjg3sj6vwej55dxg7kt5uhekgqwqta2p",
      "role": "trace_seller",
      "shareBps": 10000,
      "amountMsat": 25000,
      "amountSats": 25,
      "amountUsdMicros": 0,
      "status": "settled",
      "workKind": "atif_trace",
      "artifactKey": "atif:53d53110a8c94e12f001928374655647382910abcef0123456789abcdef01234",
      "memo": "ATIF-v2.0 5 steps · CC-BY-4.0"
    }
  ],
  "proofs": [
    {
      "kind": "spark_transfer",
      "ref": "5f8747d9-769b-5aab-b442-1cb41c7793e3",
      "signerPubkeyHex": "a6505469821232ea16a274b909e17a892d244612d31d99528d323d65d397cd90",
      "verifiedAtMs": 1797818582000
    },
    {
      "kind": "nostr_kind_31920",
      "ref": "9d948c4952fca629c6b3960388d0f7656e29cb3f933a8542293f111b37cb7b1c",
      "relayHint": "wss://offchain.pub",
      "verifiedAtMs": 1797818581500
    },
    {
      "kind": "nostr_kind_38004",
      "ref": "b059909873ffbb6bfef1c77fec095afe59e0660bb35a0fb88097fd1fabd14618",
      "relayHint": "wss://relay.primal.net",
      "verifiedAtMs": 1797818582100
    }
  ]
}
```

### 1.2 Signed Client / Daemon Attestation — `openagents.explorer.tx-attestation.v1`
**Path:** `protocols/proto/explorer/explorer-tx-attestation-v1.json`  
Used by self-custodial `psionic-code` wallets (`wallet send` / `wallet receive` / `/earn`), `oa-sovereign dave-daemon`, `PolicyTreasurySigner`, and `X402ComputeBroker` to report off-gateway transfers over **both** `POST /api/v1/explorer/ingest` (authenticated via `NIP-98` `kind:27235` or OpenAgents bearer token) and public `NIP-65` Nostr relays (`kind: 3191` with `["t", "oa:explorer-tx:v1"]`). Note: when the sender requests `disclosureLevel` in `{L1_public_pseudonymous, L2_public_redacted, L3_aggregate_only}`, the client submits ONLY to authenticated `POST /api/v1/explorer/ingest` over TLS (never broadcasting unredacted private transfers onto public Nostr relays!).

### 1.3 Owner Disclosure Update — `openagents.explorer.disclosure-change.v1`
**Path:** `protocols/proto/explorer/explorer-disclosure-change-v1.json`  
Signed `NIP-98` / session request allowing a verified human/team participant to **reveal** (`L3/L2/L1 -> L0`) or **tighten** (`L0 -> L1/L2/L3`) their own leg's public projection on `explorerTransactions` / `explorerTransactionLegs` without mutating the immutable settlement math (`Sovereign Transparency Floor` refuses any attempt to downgrade a `NIP-SOV` Sovereign Agent or `pool:openagents_*` leg below `L0_public_full`).

---

## 1A. Four-Tier Graduated Disclosure & Projection Engine (`INV-EXP-06`)

**Core Rule:** **100% of transactions are logged in the canonical ledger**, and **100% default to `L0_public_full`**, unless a transaction, contract (`kind:31920` / `kind:3188`), wallet/account preference, or confidential/ZDR setting explicitly specifies a stricter tier. Projection runs **at write time** inside `projectForPublicExplorer(rawTx)` before any row touches public-facing Confect tables:

| Tier (`ExplorerDisclosureLevel`) | When Selected | What Is Saved in Ledger | What Public `/explorer` Shows |
| :--- | :--- | :--- | :--- |
| **`L0_public_full`** *(Default)* | Default for all Sovereign Agents, `/earn`, `npub`↔`npub` sends, `PLG-06` / `LOCO` Shapley royalties, and bounties (`attribution: "npub"`). **Mandatory floor for Sovereign Agents & protocol pools.** | Full projected row in `explorerTransactions` + `explorerTransactionLegs` (`isPublicRowVisible: true`). | Full itemized row + `SplineGraph` edge: `npub` payer → `npub` payee, exact `sats`/`msat`/`$USD`, `shareBps`, `role`, `artifactKey`, and `proofs[]`. |
| **`L1_public_pseudonymous`** | `kind:31920` `attribution: "anonymous"`, standard unlinked Cloud web accounts (`acct_<12hex>`), or `psi wallet send --privacy pseudonymous`. | Blinded per-envelope `anon_<10hex>` (`SHA256(blindSalt \|\| rawActorKey)`) in public tables; raw owner mapping isolated in `explorerTransactionSealedMeta`. | Itemized row in feed with **exact** amount, rail, `txKind`, and generic `workKind` (`Private ATIF-v2.0 trace · 14 steps`), but actor `npub` & identifiable repo/file labels replaced by unlinkable `anon_<10hex>`. |
| **`L2_public_redacted`** | `kind:31920` `attribution: "none"`, private `NIP-MKT` (`kind:3188` `pay-to-decrypt`) contracts, private Enterprise `team:*` capability runs, or `psi wallet send --privacy redacted` (e.g. cold-storage withdrawals). | Masked row in public tables (`actorKey: "redacted"`, `artifactKey: null`, `memo: null`); raw details isolated in `explorerTransactionSealedMeta`. | Itemized `○ Verified settlement` row proving exact conservation passed. Strips private actor (`Redacted party`), `artifactKey`, `memo`, and external `bc1`/`lnbc`/`spark1` strings; coarsens `amount` into logarithmic `amountBand` (`10–100 sats`, `100–1K sats`, `$0.01–$0.10`) **iff** both sides are non-`L0` (keeps exact amount if counterparty is a `L0` Sovereign Agent). |
| **`L3_aggregate_only`** | Accounts/teams with `zdrPreferred: true` or `encryptionTier: "cmk" \| "strict_zdr"`, blind `OACI PQ2` (`0x0301`) confidential inference, or `--privacy aggregate` / `Settings › Privacy › Aggregate only`. | Canonical row stored with `isPublicRowVisible: false` + `explorerTransactionSealedMeta` + staged increment for `explorerAggregateRollups`. | **Zero individual row** in `/explorer` feed, actor pages, or SSE stream. Published **only inside closed-window (`15m`/`1h`/`24h`) `explorerAggregateRollups` buckets** once **`txCount >= 5` (`MIN_K_ANONYMITY = 5`)**! |

### Anti-De-Anonymization Guarantees on `L3_aggregate_only`
1. **Closed-Epoch Flush (Defeats Real-Time Counter Differencing):** `L3` transactions never bump `/api/v1/explorer/stats` or `/api/v1/explorer/rollups` on the millisecond they settle; staged `L3` counters merge into public `explorerAggregateRollups` strictly on deterministic `15m` / `1h` / `24h` UTC boundaries.
2. **`k >= 5` Cell Coalescing (Defeats `N = 1` Bucket Subtraction):** If a closed `15m` or `1h` `(family, txKind, rail)` cell contains `1 <= txCount < 5` `L3` transactions, that narrow cell is held back and folded into the coarser `(family, 24h)` rollup (or carried until `txCount >= 5`), guaranteeing an adversary can never subtract visible `L0`–`L2` rows from a total to isolate one private transaction's exact amount or timestamp.
3. **Asymmetric Per-Leg Composition:** In a multi-leg transaction, `tx.disclosureLevel` is the coarsest envelope hint while each leg carries its own `legDisclosureLevel`. A `L0` Sovereign Agent paying a `L1`/`L2` human seller keeps the Sovereign Agent's leg at `L0` (`Dave · -40 sats`) and projects only the human seller's leg to `L1`/`L2` (`Redacted seller · +40 sats`). (Because Sovereign Agents cannot participate in `L3` hidden outflows, `L3_aggregate_only` applies strictly to transactions whose legs contain zero `NIP-SOV` Sovereign Agents or public bounty escrows.)

---

## 2. Durable Confect / Convex Schema (`apps/web/confect/tables/`)

To support instant `< 50 ms` queries across millions of multi-leg transactions with **zero full-table scans** and **hard physical separation between public projections and sealed private metadata**, the Explorer adds **seven Confect tables**:

### 2.1 `explorerTransactions.ts` — Canonical Parent Envelopes
Stores one immutable document per deduplicated economic event (only `status`, `settledAtMs`, `verificationTier`, and `proofs[]` may advance monotonically as corroborations arrive):

```ts
// apps/web/confect/tables/explorerTransactions.ts
export default Table.make(() =>
  Schema.Struct({
    txId: Schema.String, // "tx_<sortableHexTs>_<8hexAnchorHash>"
    settlementAnchorKey: Schema.String, // unique deterministic idempotency key
    parentTxId: Schema.NullOr(Schema.String), // links royalty sweep -> parent capability call, or refund -> hold
    family: ExplorerTxFamilySchema, // "wallet_p2p" | "sovereign_commerce" | "earn_lanes" | "modular_royalties" | "cloud_credits"
    txKind: ExplorerTxKindSchema, // one of the 22 canonical txKinds in Doc 01
    status: ExplorerTxStatusSchema, // "pending" | "escrowed_k3_quarantine" | "settled" | "refunded" | "slashed_strike"
    rail: ExplorerRailSchema, // "spark_l2" | "lightning_bolt11" | "bitcoin_l1_taproot" | "x402_dual_rail" | "oa_usd_credits" | "oa_promo_credits" | "stripe_usd_topup" | "oa_sponsorship_pool"
    primaryUnit: Schema.Literals(["sats", "msat", "usd_micros"]),
    realBitcoinMoved: Schema.Boolean,
    verificationTier: ExplorerVerificationTierSchema, // "tier_3_rail_or_share2_verified" | "tier_2_bilateral_or_gateway_verified" | "tier_1_unilateral_signed_claim" | "tier_0_quarantined"
    disclosureLevel: ExplorerDisclosureLevelSchema, // "L0_public_full" | "L1_public_pseudonymous" | "L2_public_redacted" | "L3_aggregate_only"
    isPublicRowVisible: Schema.Boolean, // true iff verificationTier in {tier_2, tier_3} AND disclosureLevel != "L3_aggregate_only"
    primaryPayerActorKey: Schema.String, // already projected ("npub:...", "anon_...", or "redacted")
    primaryPayeeActorKey: Schema.String, // already projected
    legCount: Schema.Number,
    primaryArtifactKey: Schema.NullOr(Schema.String), // null when L2/L3 strips artifact identity
    artifactLabel: Schema.NullOr(Schema.String),
    workKind: Schema.String,
    summary: Schema.String, // secret-scrubbed & disclosure-projected, <= 120 chars
    amountBand: Schema.NullOr(Schema.String), // e.g. "10_100_sats" when L2 coarsens bilateral private amount
    grossSats: Schema.NullOr(Schema.Number), // exact on L0/L1 (and L2 with Sovereign counterparty); null on bilateral L2/L3 public projection
    grossMsat: Schema.NullOr(Schema.Number),
    feeSats: Schema.NullOr(Schema.Number),
    grossUsdMicros: Schema.NullOr(Schema.Number),
    conservationVerified: Schema.Boolean, // always verified by #authority kernel BEFORE redaction!
    conservationJson: Schema.NullOr(Schema.String), // null on bilateral L2/L3
    workMetricsJson: Schema.NullOr(Schema.String), // canonical work scores/token counts (0 prompts)
    proofsJson: Schema.String, // public-safe proofs (strips linkable txids on L2/L3, keeping commitment hash)
    ingestionSources: Schema.Array(Schema.String),
    createdAtMs: Schema.Number,
    settledAtMs: Schema.Number,
    updatedAtMs: Schema.Number,
  })
)
  .index("by_txId", ["txId"])
  .index("by_settlementAnchorKey", ["settlementAnchorKey"])
  .index("by_public_settledAt", ["isPublicRowVisible", "settledAtMs"])
  .index("by_family_settledAt", ["isPublicRowVisible", "family", "settledAtMs"])
  .index("by_txKind_settledAt", ["isPublicRowVisible", "txKind", "settledAtMs"])
  .index("by_rail_settledAt", ["isPublicRowVisible", "rail", "settledAtMs"])
  .index("by_artifact_settledAt", ["primaryArtifactKey", "isPublicRowVisible", "settledAtMs"])
  .index("by_parentTxId", ["parentTxId", "settledAtMs"]);
```

### 2.2 `explorerTransactionLegs.ts` — Indexed Per-Actor & Per-Artifact Fan-Out Rows
Because Convex indexes scalar fields rather than arbitrary nested array elements, every leg in `tx.legs[]` writes one row into `explorerTransactionLegs` inside the **exact same ACID Convex mutation** as `explorerTransactions`:

```ts
// apps/web/confect/tables/explorerTransactionLegs.ts
export default Table.make(() =>
  Schema.Struct({
    legId: Schema.String, // "${txId}:${legIdx}"
    txId: Schema.String,
    legIdx: Schema.Number,
    family: ExplorerTxFamilySchema,
    txKind: ExplorerTxKindSchema,
    rail: ExplorerRailSchema,
    realBitcoinMoved: Schema.Boolean,
    legDisclosureLevel: ExplorerDisclosureLevelSchema,
    isPublicRowVisible: Schema.Boolean,
    direction: Schema.Literals(["debit", "credit", "fee", "refund", "withheld"]),
    actorKey: Schema.String, // projected: "npub:npub1..." | "anon_<10hex>" | "redacted" | "pool:openagents_..."
    counterpartyActorKey: Schema.NullOr(Schema.String),
    pairKey: Schema.NullOr(Schema.String), // sorted "${actorA}<->${actorB}" (populated only when both legs are L0!)
    role: ExplorerLegRoleSchema,
    shareBps: Schema.Number, // 0..10000
    amountBand: Schema.NullOr(Schema.String),
    amountSats: Schema.NullOr(Schema.Number),
    amountMsat: Schema.NullOr(Schema.Number),
    amountUsdMicros: Schema.NullOr(Schema.Number),
    status: Schema.Literals(["pending", "escrowed", "settled", "refunded", "withheld_strike"]),
    workKind: Schema.String,
    artifactKey: Schema.NullOr(Schema.String),
    memo: Schema.NullOr(Schema.String), // secret-scrubbed & stripped on L2/L3
    settledAtMs: Schema.Number,
  })
)
  .index("by_txId_legIdx", ["txId", "legIdx"])
  .index("by_actor_settledAt", ["actorKey", "isPublicRowVisible", "settledAtMs"])
  .index("by_actor_direction_settledAt", ["actorKey", "direction", "isPublicRowVisible", "settledAtMs"])
  .index("by_pair_settledAt", ["pairKey", "isPublicRowVisible", "settledAtMs"])
  .index("by_artifact_settledAt", ["artifactKey", "isPublicRowVisible", "settledAtMs"])
  .index("by_role_settledAt", ["role", "isPublicRowVisible", "settledAtMs"]);
```

Notice `by_pair_settledAt` (`pairKey = sort(actorA, actorB).join("<->")`): querying **"every transaction between Alice (`npub1jg8...`) and Bob (`npub1gkk...`)"** or **"every sale from developer `npub1cket...` to Dave (`npub15eg...`)"** executes in a single $O(\log N)$ index range scan!

### 2.3 `explorerActors.ts` — Universal `npub` / Sovereign Agent / Account Directory
Maps `actorKey`, `npub`, `pubkeyHex`, `taprootAddress` (`bc1p...`), `sparkAddress` (`spark1...`), Sovereign Agent slug (`alice`, `bob`, `carol`, `dave`), and HMAC-pseudonymized `accountId` onto one canonical actor profile with live rolled-up counters:
- Indexes: `by_actorKey`, `by_npub`, `by_pubkeyHex`, `by_slug`, `by_taprootAddress`, `by_sparkAddressHash`, `by_accountId`, `by_actorKind_lastActiveMs`.
- **Retroactive Account ↔ `npub` Unification:** When a user links their `psionic-code` `npub` to their OpenAgents Cloud account via `POST /api/v1/auth/nip98` (`NostrIdentityRoutes`), `explorerActors` links `accountId` → `npub` so their profile can optionally unify Cloud USD usage and Spark L2 earnings without exposing their email.

### 2.4 `explorerRoyaltyLedger.ts` — Durable Sub-Satoshi Carry-Over & Idempotent Sweeps
Retires `PluginClearingService.makeMemory` (`apps/web/src/server/routes/pluginClearingRoutes.ts:235`):
- Persists per-`authorPubkey` `heldMsat` (`0..999`), `pendingSweepMsat`, `lifetimeAccruedMsat`, `lifetimeSweptSats`, and idempotent `(receiptsDigest, authorPubkey)` sweep locks in Convex so sub-satoshi `LOCO` Shapley cartridge royalties and `ATIF` trace royalties **never reset to zero across server deploys**.

### 2.5 `explorerIngestionCursors.ts` — Relay & Backfill Watermarks
Stores monotonic `(sourceId, lastEventCreatedAtSec, lastEventId, ch103SetDigest, updatedAtMs)` cursors across all 6 `DEFAULT_SOVEREIGN_RELAY_URLS` plus historical backfill cursors (`creditLedger`, `gatewayUsageReceipts`, `sovereign_logs_001_002`).

### 2.6 `explorerTransactionSealedMeta.ts` — Owner-Only Private Metadata Vault (`0` Public Queries)
Physically isolates unredacted `L1` / `L2` / `L3` linkage (`ownerActorKey`, `ownerAccountId`, `ownerPubkeyHex`, `blindSaltHex`, envelope-encrypted `oa_v2:` `sealedPayloadCiphertext` holding raw amounts, counterparty `npub`/`spark1`, and private `artifactKey`) from `explorerTransactions`. Enforced by static architecture check (`check-architecture.mjs`): `explorerRoutes.ts` public handlers may **never** import or query `explorerTransactionSealedMeta`; only authenticated `GET /api/v1/explorer/me/transactions` and `POST /api/v1/explorer/disclosure` may access rows matching the caller's verified `accountId` or `NIP-98` `pubkeyHex`.

### 2.7 `explorerAggregateRollups.ts` — Epoch-Closed `k >= 5` Rollup Buckets (`L3` + Global Totals)
Stores verified bucketed volume across `granularity: "15m" | "1h" | "24h" | "all_time"` keyed by `(granularity, windowStartMs, family, txKind, rail)`:
- Tracks **both** `itemizedTxCount` / `itemizedSats` / `itemizedUsdMicros` (`L0`–`L2`) **and** `privateRollupTxCount` / `privateRollupSats` / `privateRollupUsdMicros` (`L3_aggregate_only`).
- `isPublished: boolean` flips to `true` on `L3` sub-buckets **only after `windowEndMs <= nowMs`** AND **`privateRollupTxCount >= 5` (`MIN_K_ANONYMITY`)**; sub-threshold `15m`/`1h` cells automatically coalesce into `(granularity: "24h", txKind: "all_in_family")` so `100%` of transaction volume is accounted for with zero single-transaction exposure.

---

## 3. Canonical `settlementAnchorKey` Deduplication Rules (`INV-EXP-07`)

Every ingestion path computes `settlementAnchorKey` deterministically **before** touching the database so multiple observers of the same transfer converge on **one** `txId`:

| Rail / Event Source | Canonical `settlementAnchorKey` Formula | Why Duplicate Rows Are Impossible |
| :--- | :--- | :--- |
| **Spark L2 Transfer** (`@openagentsinc/wallet`, `Dave`, `Alice`/`Bob`/`Carol`, `AuthorRoyaltySweeper`) | `spark:${normalizeSparkTransferId(transferId)}` (lowercase RFC-4122 UUID / UUIDv5) | Sender `psionic-code` attestation, recipient `syncWallet()`, Dave's Share 2 receipt, and `kind:3191` all carry the exact same Spark `transferId`. |
| **BOLT11 / LNURL Lightning** | `ln:${paymentHashLowerHex64}` | Every BOLT11 invoice and preimage settles against one global 32-byte `payment_hash`. |
| **Bitcoin Layer-1 / Taproot** | `btc:${txidLowerHex64}:${vout}` | Bitcoin outpoints `(txid, vout)` are globally unique on mainnet. |
| **`NIP-X402` / Capability Clearing** | `x402:${receiptId}` (`pr_<32hex>` or deterministic `SHA256(challengeId \|\| requestDigest)`) | Both `X402ComputeBroker` and `PluginClearingService` bind one receipt per consumed challenge. |
| **DiLoCo `K=3` Outer-Step Payout** | `diloco:${modelSlug}:gen${outerGen}` | One outer generation emits one deterministic multi-worker/validator survival batch. |
| **Swarm Dual-Ledger Turn Split** | `swarm_usd:${receiptId}` | Matches `SwarmTurnSettlementInput.receiptId` (`swarmDualLedgerSettlement.ts`). |
| **Cloud Credit Grant / Debit** | `oa_credit:${creditLedger.entryId}` | Matches the unique `by_entryId` key in `creditLedger.ts`. |
| **Sponsored Helium Concierge Turn** | `oa_sponsor:${requestId}` | Matches `InferenceRoutes` request ID on `X-OpenAgents-Surface: earn-concierge`. |

---

## 4. The Five Zero-Drop Ingestion Channels

### Channel 1 — Gateway ACID Same-Mutation Hooks (`apps/web/src/server/`)
Every server-side settlement service in `apps/web` calls `ExplorerLedgerWriter.recordInMutation(...)` inside the **same Convex transaction**:
1. `CreditLedgerService.ts` (`grant` & `debit` mutations, starter grants, Stripe webhooks in `stripeCreditsRoutes.ts`, referral kickbacks).
2. `InferenceRoutes.ts` (`earn-concierge` `$0.00` user / `$250/day` sponsored Gemini Helium turns + `gatewayUsageReceipts`).
3. `PluginClearingService` (`pluginClearingRoutes.ts` upgraded from `makeMemory` to `PluginClearingService.layerConvex`, recording `capability_x402_split`, `refundX402`, and `author_royalty_sweep`).
4. `DataBrokerService.ts` (upgraded from in-memory `Map`s to Convex, recording HTTP `earn_trace_sale` rows).
5. `swarmDualLedgerSettlement.ts` (recording parent `pylon_swarm_nleg_settlement` + all `1..8` worker/coordinator/validator/LoRA/platform legs).
6. Upcoming `#14985` Wave 0–4 routes (`/api/v1/earn/{bug-reports,compute,bounties,optimize}`).

### Channel 2 — Sovereign Daemons & `X402ComputeBroker` Crash-Safe Outbox (`packages/agent/src/sovereign/`)
`DaveSovereignBrokerDaemon` (`oa-sovereign dave-daemon`), `PolicyTreasurySigner` (`Share 2`), `mainnetTrioCoordinator.ts`, `spawnSovereignAgent`, and `X402ComputeBroker`:
1. Append every signed `openagents.explorer.tx-attestation.v1` line to `<stateDir>/explorer-outbox.jsonl` (`fsync` before acknowledging settlement) so **zero receipts can be lost even if `openagents.com` is temporarily unreachable**.
2. Background flusher posts batches (`<= 50` attestations, `timeout 15s`, exponential backoff) authenticated via `NIP-98` (`kind:27235`) to `POST /api/v1/explorer/ingest`, advancing `<stateDir>/explorer-outbox.cursor` only upon HTTP `200` confirmation.
3. Simultaneously publish `kind:3191` / `kind:38004` to `MultiRelayPool` (6 independent relays).

### Channel 3 — Psionic Code `>= 0.6.0` Self-Custodial Wallet & `/earn` Sync (`apps/psionic-code/` + `@openagentsinc/wallet`)
How peer-to-peer `npub`-to-`npub` transfers and external mobile Lightning deposits get saved when no OpenAgents server mediated the transfer:
1. **Outbound `wallet send` / `/wallet` / `wallet_send` Tool:**
   - When `SparkWalletService.send()` settles (`transferId` / `paymentHash` / `txid`), `walletRuntime.ts` constructs a secret-scrubbed `openagents.explorer.tx-attestation.v1` signed with the wallet's `NIP-06` schnorr key (`npub`), resolving recipient `npub` when sent to an `npub` / `NIP-SOV` agent or recording `spark1`prefix / `external_ln` / `bc1p` when sent externally.
   - Enqueues into `~/.openagents/wallet/explorer-outbox.jsonl` (`0600`) and flushes asynchronously via proxy-aware `installHardenedNetworkFetch()` (`#15013`) to `POST /api/v1/explorer/ingest` **and** `MultiRelayPool` (`kind:3191`).
2. **Inbound Deposits & Missed Offline Payments (`syncWallet` Reconciliation):**
   - During `psionic-code wallet status --sync`, `psionic-code earn status`, and TUI `/wallet` sync, any newly settled payment in `breezSdk.listPayments()` whose `paymentId` is not yet marked synced in `~/.openagents/wallet/explorer-synced.json` is attested to `/api/v1/explorer/ingest` (`settlementAnchorKey` guarantees zero duplicates if the sender already attested it!).
3. **Graduated Privacy Flags (`--privacy` & `wallet policy` — `0` Dropped Transactions):**
   - **100% of wallet and `/earn` transactions are logged** (there is **no** `"skip logging"` / `"ecosystem_only"` drop mode).
   - Default disclosure is **`L0_public_full`** across `/earn`, Sovereign Agent interactions, bounties, and `npub`-to-`npub` transfers (`attribution` in `kind:31920` automatically maps `"npub" -> L0`, `"anonymous" -> L1`, `"none" -> L2`).
   - Users and agents can pass `--privacy <full|pseudonymous|redacted|aggregate>` on `psionic-code wallet send` (or set a default in `psionic-code wallet policy --explorer-disclosure <level>` / `Settings › Privacy` on Web):
     - `full` (`L0`): publishes `kind:3191` to `MultiRelayPool` + `POST /api/v1/explorer/ingest`.
     - `pseudonymous` (`L1`), `redacted` (`L2`), or `aggregate` (`L3`): skips public Nostr relay broadcast and posts **exclusively over TLS** to `POST /api/v1/explorer/ingest` so `ExplorerLedgerWriter` seals raw identifiers in `explorerTransactionSealedMeta` and projects only the requested `L1`/`L2`/`L3` representation publicly.

### Channel 4 — Always-On Multi-Relay Nostr Indexer (`ExplorerRelayIngestor`)
Runs inside `apps/web` background worker / scheduled Convex action subscribing across all 6 `DEFAULT_SOVEREIGN_RELAY_URLS`:
- Filters: `kinds: [3189, 3191, 30180, 30192, 30212, 31920, 38000, 38004]` + `#t: ["oa:explorer-tx:v1", "oa:dave-trace-market:v1"]`.
- Explicitly **ignores and drops `kind: 38005`** (`NIP-VAULT`) if ever encountered on any relay (`INV-EXP-06`).
- Verifies BIP-340 Schnorr `id` + `sig` via `@openagentsinc/shared` pure-TS Schnorr verifier before admitting any event.

### Channel 5 — Deterministic Genesis & Ledger Backfill (`scripts/explorer-backfill.ts`)
Idempotent CLI script run once on deploy (and replayable anytime via `settlementAnchorKey`):
1. Imports all verified mainnet transactions from [`Log #001`](../sovereign-agents/log/001-genesis-and-first-paid-audit.md) and [`Log #002`](../sovereign-agents/log/002-unstoppable-multirelay-and-dave-trace-broker.md) (the `2,500-sat` mainnet Sovereign Agent pool across Alice, Bob, Carol, Dave, Compute DVM, `X402ComputeBroker`, and `psionic-code@0.5.0`, complete with real Spark UUIDs and Nostr event IDs).
2. Backfills existing `creditLedger` (`grant` & `debit`) and `gatewayUsageReceipts` rows from production Convex into `explorerTransactions` + `explorerTransactionLegs`.

---

## 5. Four-Tier Anti-Spoofing Verification Ladder (`INV-EXP-08`)

Because `/api/v1/explorer/ingest` and public Nostr relays are open to any BIP-340 keypair, a malicious script could publish a fake `kind:3191` claiming `npub1attacker` paid `npub1victim` `500,000,000 sats`. `/explorer` prevents fake volume pollution without sacrificing open `npub`-to-`npub` permissionlessness via **strict 4-tier proof classification**:

| Verification Tier | Required Cryptographic Evidence | Public Feed & Volume Treatment |
| :--- | :--- | :--- |
| **`tier_3_rail_or_share2_verified`** | **Highest Assurance.** Any of:<br>• BOLT11 `preimageHex` where `SHA256(preimage) === paymentHash`<br>• Bitcoin L1 `txid:vout` verified against mempool/block header<br>• Admitted Sovereign Agent Share 2 `PolicyTreasurySigner` co-signature + monotonic `kind:38004` balance transition (`inputBalance - amount - fee == remainingBalance`)<br>• Server-executed Breez Spark / `BrokerSparkPayoutDriver` treasury payout receipt | **Shown by default** (`○` green ring); **counted** in all global and actor volume KPIs; `realBitcoinMoved: true`. |
| **`tier_2_bilateral_or_gateway_verified`** | **High Assurance.** Any of:<br>• **Bilateral `npub` corroboration:** Both sender `npub` (`wallet send` attestation) AND recipient `npub` (`syncWallet` inbound receive attestation or signed `kind:31920` + receipt) signed matching `(settlementAnchorKey, amountSats)`<br>• ACID OpenAgents Cloud Gateway mutation (`CreditLedgerService`, `PluginClearingService`, `swarmDualLedgerSettlement`, Stripe webhook signature) | **Shown by default** (`○` green ring); **counted** in volume KPIs (`realBitcoinMoved` set per rail). |
| **`tier_1_unilateral_signed_claim`** | Valid BIP-340 signature from **one** `npub` (`sender` OR `recipient` alone) without Share-2 proof, BOLT11 preimage, L1 `txid`, or counterparty co-signature yet (e.g. `psionic-code` just sent sats to an offline `npub` whose wallet hasn't synced yet). | **Quarantined from default feed & excluded from global/actor KPI totals** (`isPublicFeedEligible: false`). Visible on direct `/explorer/tx/:txId` permalink and under opt-in `Unconfirmed` filter (`○` amber ring) until counterparty sync promotes it automatically to `tier_2`! |
| **`tier_0_quarantined`** | Failed BIP-340 signature, failed `#authority` conservation equation, secret-scrub tripwire hit (`422`), or replayed/rolled-back `kind:38001` state version. | **Rejected at ingress (`HTTP 422`)**; never displayed. |
