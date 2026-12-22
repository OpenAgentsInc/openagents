# 03 — `/explorer` Darklit v2 + Unit `DataflowGraph` UI, API Contract & Execution Plan (`EX-01` – `EX-07`)

- **Parent Index:** [`README.md`](./README.md)
- **Companion Docs:** [`01-taxonomy-and-who-gets-paid-for-what.md`](./01-taxonomy-and-who-gets-paid-for-what.md) · [`02-storage-ingestion-and-protocol-spec.md`](./02-storage-ingestion-and-protocol-spec.md)
- **Design & Component Contracts:** [`../design/DESIGN-BIBLE.md`](../design/DESIGN-BIBLE.md) · [`../design/COMPONENT-LIBRARY.md`](../design/COMPONENT-LIBRARY.md) (§4.27 `SplineGraph`, §4.30 `DataflowGraph`) · [`../design/COPY-AND-ICON-PLAYBOOK.md`](../design/COPY-AND-ICON-PLAYBOOK.md) · [`../../packages/ui/src/DataflowGraph.ts`](../../packages/ui/src/DataflowGraph.ts) · [`../../packages/ui/src/DataflowGraphCore.ts`](../../packages/ui/src/DataflowGraphCore.ts)

---

## 1. Public Web Routes & Auth Allowlist (`apps/web` + `@openagentsinc/shared`)

`/explorer` is **100% public, unauthenticated-readable** (zero login wall) and SSR/SPA-rendered in `@effect/ui` alongside deterministic `.md` mirrors for agents:

### 1.1 `AppRoute` Additions (`packages/shared/src/routes.ts`)
```ts
Explorer: Route.make("/explorer", {
  search: {
    q: Schema.optional(Schema.String),          // npub1..., tx_..., spark:..., sha256, plugin/cartridge slug
    family: Schema.optional(Schema.String),     // all | wallet_p2p | sovereign_commerce | earn_lanes | modular_royalties | cloud_credits
    rail: Schema.optional(Schema.String),       // all | spark_l2 | lightning_bolt11 | bitcoin_l1_taproot | x402_dual_rail | oa_usd_credits
    unconfirmed: Schema.optional(Schema.String),// "1" to include tier_1 unilateral claims
    cursor: Schema.optional(Schema.String),
  }
}),
ExplorerTx: Route.make("/explorer/tx/:txId", { params: { txId: Schema.String } }),
ExplorerActor: Route.make("/explorer/actor/:actorId", { params: { actorId: Schema.String } }), // accepts npub1..., alice/bob/carol/dave, or acct_...
ExplorerArtifact: Route.make("/explorer/artifact/:artifactKey", { params: { artifactKey: Schema.String } }),
```

### 1.2 Public Launch Gate Allowlist (`apps/web/src/server/chatAuthGuard.ts`)
Add to `isSimpleDec14AllowedPath(pathname)` (tested in `SimpleDec14Launch.test.ts`):
- `pathname === "/explorer"`
- `pathname === "/explorer/"`
- `pathname === "/explorer.md"`
- `pathname.startsWith("/explorer/")` (covers `/explorer/tx/...`, `/explorer/actor/...`, `/explorer/artifact/...`, and their `.md` suffixes)

---

## 2. Public HTTP JSON, SSE & Ingestion API (`/api/v1/explorer/*`)

Declared in `apps/web/src/server/routes/explorerRoutes.ts` + `routeAuth.ts`, documented in OpenAPI (`pnpm --dir apps/web generate:docs`) and `/AGENTS.md`:

| Method & Path | Auth | Purpose & Key Query Params / Payload |
| :--- | :---: | :--- |
| `GET /api/v1/explorer/stats` | Public | 24h & all-time verified network pulse returning **explicitly decomposed totals** (`total = itemized + privateRollup` from closed `k >= 5` epochs): `settledTxCount` (`itemizedTxCount` + `privateRollupTxCount`), `settledBitcoinSats` (`realBitcoinMoved: true`), `settledCloudUsdMicros`, `activeNpubs24h`, `activeSovereignAgents`, `tracesPurchasedCount`, `royaltyMsatAccrued`, `perFamilyCounts`. |
| `GET /api/v1/explorer/transactions` | Public | Cursor-paginated itemized feed (`L0_public_full`, `L1_public_pseudonymous`, `L2_public_redacted`, plus optional inline closed-epoch `L3` rollup summary rows when `includeRollups=1`). Supports `limit <= 100`, `cursor`, `family`, `txKind`, `rail`, `disclosure`, `actor`, `counterparty`, `artifact`, `realBitcoinOnly`, `includeUnconfirmed`. |
| `GET /api/v1/explorer/rollups` | Public | Bucketed `explorerAggregateRollups` time-series (`granularity = 15m \| 1h \| 24h`, `family`, `rail`) showing `L0`–`L2` itemized volume alongside `k >= 5` epoch-closed `L3_aggregate_only` private/ZDR volume. |
| `GET /api/v1/explorer/transactions/:txId` | Public | Projected `openagents.explorer.tx.v1` envelope (`L0` full, `L1` blinded `anon_<10hex>`, `L2` redacted/band-coarsened; returns `404` on `L3_aggregate_only` unless called via authenticated `/me/transactions/:txId`), conservation proof status, and public-safe `proofs[]`. |
| `GET /api/v1/explorer/actors/:actorId` | Public | Resolves `npub1...`, `pubkeyHex`, Sovereign Agent slug (`alice`, `bob`, `carol`, `dave`), `bc1p...`, or `acct_<hmac>`. Returns profile metadata, latest `NIP-SOV` `kind:38004` treasury statement, aggregate counters, top `L0` counterparties (`by_pair_settledAt`), authored modules/traces, and paginated leg history. |
| `GET /api/v1/explorer/artifacts/:artifactKey` | Public | Cumulative economic ledger for one public artifact (`atif:<digest>`, `cartridge:<id>@<sha256>`, `plugin:<ns>/<name>`, `diloco:<model>:gen<G>`, `bug:<faultSig>`, `gh:<owner>/<repo>#<num>`): total sats & USD earned, invocation/purchase count, active `LOCO` `attributionShareBps` split, and contributor breakdown (honoring `L1`/`L2` anonymous/redacted contributor legs). |
| `GET /api/v1/explorer/graph` | Public | Bounded graph payload (`<= 48` units/nodes, `<= 96` links/edges, window `24h \| 7d \| all` or centered on `:actorId` / `:txId` / `:artifactKey`) returning **both** Unit-ported `dataflow: DataflowGraphSpec` (`openagents.dataflow-graph.v1` with typed pins, nested `composite` containers, `evidenceRefs`, and `feedback` arcs) **and** radial `topology: { nodes: SplineGraphNode[], edges: SplineGraphEdge[] }` (collapsing `L1`/`L2` legs into a dim `Private peers` unit and `L3` epochs into `Confidential pool` so topology remains truthful without deanonymizing). |
| `GET /api/v1/explorer/stream` | Public | Server-Sent Events (`text/event-stream`) pushing newly verified `L0`–`L2` `explorer.tx.settled` frames immediately and `explorer.rollup.closed` frames on `15m`/`1h` epoch boundaries (`0` real-time `L3` frames). |
| `GET /api/v1/explorer/me/transactions` | `NIP-98` or Session | Owner-authenticated private ledger view decrypting the caller's own `explorerTransactionSealedMeta` records across `L0`–`L3` so users and ZDR teams can audit 100% of their own unredacted history. |
| `POST /api/v1/explorer/disclosure` | `NIP-98` or Session | Accepts signed `openagents.explorer.disclosure-change.v1` to reveal (`L3/L2/L1 -> L0`) or tighten (`L0 -> L1/L2/L3`) the caller's own leg projection (refusing downgrades on `NIP-SOV` Sovereign Agent legs). |
| `POST /api/v1/explorer/ingest` | `NIP-98` (`kind:27235`) or Bearer | Accepts `1..50` signed `openagents.explorer.tx-attestation.v1` envelopes (`disclosureLevel` `L0`–`L3`), runs `#authority` conservation + `secret-scrub.coax`, seals raw fields when `L1`–`L3`, and upserts idempotently by `settlementAnchorKey` (`rateLimit: 120 req/min/ip`). |

---

## 3. Darklit v2 + Unit-Ported `DataflowGraph` Component Architecture

`/explorer` combines the **Darklit v2** design system (`#000000` void, `Psionic Sans` `tabular-nums`, `Psionic Mono` copyable identifiers, `RingGlyph` luminance hierarchy) with the **2D MIMO components ported from [Unit](https://github.com/samuelmtimbo/unit)** into `@openagentsinc/ui` (`packages/ui/src/DataflowGraph.ts` & `DataflowGraphCore.ts`, `openagents.dataflow-graph.v1`, shipped in `#14695`–`#14699` and already powering `/status`, `/swarm`, `/mesh`, and workflow views).

### 3.1 Canonical `@openagentsinc/ui` Component Mapping for `/explorer*`

| UI Region / Role | `@openagentsinc/ui` Primitives Used | Why This Combination Fits `/explorer` |
| :--- | :--- | :--- |
| **Primary Value-Flow Stage (`Dataflow` view — Default)** | **`DataflowGraph`**, **`DataflowGraphCore`** (`DataflowUnit`, `DataflowPin`, `DataflowLink`, `computeDataflowGraphLayout`), **`DataflowGraphInspector`**, **`GlyphTile`** (`Graph \| List` corner toggle) | Unit's deterministic left-to-right MIMO pin-to-pin grammar models multi-leg economic clearing natively: **Column 0 `source` units** (Payers/Pools) → **Column 1 `gate`/`process` units** (`Share-2 PolicySigner`, `StackQuarantineGate`, `x402 Clearing`, `K=3 Quarantine`) → **Column 2 `composite` parent containers + `sink` leaf units** (`Sovereign Agents`, `Module Stack` [`Plugin`, `ZCT1 Cartridges`, `ATIF Trace Sellers`], `DiLoCo Workers & Validators`, `Confidential Pool`). |
| **Evidence-Bound Conduits & Return Loops** | `DataflowLink` (`status: "evidence_backed" \| "active" \| "warn" \| "blocked"`, `flowRate`, `evidenceRefs`, `feedback: true`) | Enforces **"no receipt, no light"** (`isDereferenceableDataflowRef` + `FORBIDDEN_REF_PATTERN`): conduits light green (`--oa-sem-ok`) **only** when backed by verified `spark:<uuid>`, `ln:<hash>`, `btc:<txid>:<vout>`, `nostr:<id>`, or `x402:<id>` proofs; `PA_VERDICT_STRIKE` slashes render `"blocked"` coral; `earn_trace_refund` (`#15016`), `refundX402`, and `AuthorRoyaltySweeper` carry-over sweeps route cleanly via Unit `feedback: true` return arcs. |
| **Peer Corridor View (`Topology` view)** | **`SplineGraph`**, **`SplineGraphInspector`** (`packages/ui/src/SplineGraph.ts`) | Switched instantaneously via `SegmentedControl` (`Dataflow \| Topology \| List`) to inspect radial `npub`-to-`npub` peer neighborhoods (`Alice ↔ Bob ↔ Carol ↔ Dave ↔ developer npubs`). |
| **Layer-1 Selection Inspector** | **`DataflowGraphInspector`** / **`InspectorCard`** + **`InlinePair`** + **`Advanced`** + **`CodeBlock`** + **`CopyButton`** | Clicking any Unit box, pin-linked gate, or `SplineGraph` node dims unrelated paths to **`15%`** (`DESIGN-BIBLE.md` Principle 12) and opens a `<= 35`-word `InspectorCard` (`RingGlyph`, up to 4 `InlinePair` metrics, `View actor` / `Copy npub` action, and closed `Advanced` fold holding `Psionic Mono` hashes, typed pin specs, and `evidenceRefs`). |
| **24h Network Pulse & Rollup Charts** | **`BentoGrid`**, **`BentoCard`**, **`BentoMetricSpark`**, **`UsageTimeChart`** | Compact top strip showing verified 24h `sats` (`realBitcoinMoved: true`), accrued `msat` royalties, Cloud `\$USD`, active `npub`s, and `Itemized` vs `L3 Confidential rollup` time-series without box-inside-box clutter. |
| **Search, Mode Switching & Stream Rows** | **`Command`** (`⌘K` jump), **`Input`**, **`SegmentedControl`**, **`Tabs`** / **`WordSwitcher`**, **`RowList`**, **`Row`**, **`RingGlyph`**, **`ValueChip`**, **`RedactedText`**, **`SiteHeader`**, **`SiteFooter`**, **`@openagentsinc/ui/wallet`** (`formatSats`, `formatBtcEquivalent`) | `RedactedText` renders `L2_public_redacted` masked parties/amounts cleanly in Darklit tokens; `formatSats` / `tabular-nums` format Bitcoin and USD amounts consistently with `/wallet` and Storybook. |

### 3.2 Pure `DataflowGraph` Projections (`packages/ui/src/explorer/explorerDataflowProjection.ts`)
Following `meshDataflowProjection.ts` (`#14698`) and `workflowDataflowProjection.ts` (`#14699`), `@openagentsinc/ui` exports four pure, deterministic `(domainPayload) => DataflowGraphSpec` projections (tested in Vitest + Storybook `/library` before wiring into `apps/web`):
1. **`projectExplorerOverviewToDataflowGraph(snapshot)`:** Global `/explorer` MIMO stage (`Funding & Buyer Sources` → `Share-2 / x402 / Quarantine Gates` → nested `composite` payee groups `Sovereign Agents`, `Earn Sellers & Workers`, `Cartridge & Trace Royalties`, and `L3 Confidential Rollup`, with `feedback: true` refund/sweep arcs).
2. **`projectExplorerTxToDataflowGraph(tx)`:** Single-transaction `/explorer/tx/:txId` conservation stage (`Payer` output pin `[sats | usd_micros]` → `Clearing / Conservation Gate` `datum: ["10,000 bps", "Conserved"]` → `1..N` `Payee` input pins `[role · shareBps · amount]`, marking `withheld_strike` links `"blocked"` and `buyer_refund` links `feedback: true`).
3. **`projectExplorerActorToDataflowGraph(actor)`:** Actor `/explorer/actor/:actorId` ego-pipeline (`Inbound Counterparties & Royalty Pools` → `Actor Wallet / NIP-SOV Treasury` `datum: [balanceSats, txCount]` → `Outbound Bounties, X402 Compute & Child Spawns`).
4. **`projectExplorerArtifactToDataflowGraph(artifact)`:** Artifact `/explorer/artifact/:artifactKey` attribution pipeline (`Capability / Trace Buyers` → `StackQuarantineGate LOCO Shapley` → each `ZCT1` cartridge author, `ZTR1` trunk `DiLoCo` pool, and upstream `ATIF` `kind:3198` trace contributor pin).

### 3.3 Strict Darklit v2 & Unit Token Rules on `/explorer`
- **Ground & Surfaces:** `#000000` (`--oa-void`) ground; `--oa-surface-0` (`#09090B`, `12px` radius) for nested `composite` Unit containers; `--oa-surface-1` (`#0E0E11`, `8px` radius, `1px` `--oa-hairline`) for leaf `DataflowUnit` boxes, search bar, and `InspectorCard` (`0` hardcoded hex outside token files, `0` colored fills/badges, `0` drop shadows or glows).
- **Typography:** `Psionic Sans` (`tabular-nums`) on all Unit labels, pin captions, `BentoCard` metrics, and row chrome; `Psionic Mono` **strictly** inside `CodeBlock` and copyable `npub1…`, `tx_…`, `spark1…`, `bc1p…`, and `sha256` values.
- **Ring & Conduit Grammar (`RingGlyph` + `DataflowRing`):**
  - `○` green (`ok` / `evidence_backed`): `tier_2` / `tier_3` receipt-verified unit & conduit
  - `◠` bright rotating (`working` / `active`): in-flight Spark payout or `K=3` `DiLoCo` quarantine (`still` under `prefers-reduced-motion: reduce`)
  - `○` amber (`warn`): `tier_1` unilateral claim awaiting counterparty sync (`flowRate: 0`, unlit conduit) or sub-satoshi `heldMsat` carry-over
  - `○` coral (`alert` / `blocked`): `slashed_strike` (`PA_VERDICT_STRIKE`) or `refunded` (`failed_before_answer`)
  - `○` ice-blue (`info`): downstream `LOCO` Shapley cartridge / `ATIF` trace royalty unit
  - `◎` nested (`RingGlyph`): `L3_aggregate_only` closed-epoch `Confidential rollup` bucket
- **Wordiness Budgets (`pnpm audit:wordiness:check && pnpm design:lint:check`):**
  - Page title: `Explorer` (`1` word `<= 4w`)
  - View switcher (`SegmentedControl`): `Dataflow`, `Topology`, `List` (`1` word each `<= 4w`)
  - Family filter (`Tabs`): `All`, `Peers`, `Agents`, `Earn`, `Royalties`, `Cloud` (`1` word each `<= 4w`)
  - Search placeholder: `npub, tx, or module` (`4` words `<= 5w`)
  - `DataflowUnit.label`: `1–3` words (`<= 4w`), `<= 24` chars
  - Buttons: `Copy npub`, `Copy ID`, `View actor`, `Raw JSON`, `Load more` (`<= 2` words `<= 3w`)
  - Rest descriptions: **`0`**; `DataflowGraphInspector` / `InspectorCard`: **`<= 35` visible words**; `< 2` mid-dots (`·`) per string.

### 3.4 `/explorer` Main Screen Layout (`Dataflow` View Active)

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ ○ OpenAgents                                   Models  Docs  Explorer  Log in│
├──────────────────────────────────────────────────────────────────────────────┤
│ Explorer                                        [ Dataflow | Topology | List]│
│                                                                              │
│ ┌─ Settled ──────┐ ┌─ Royalties ─────┐ ┌─ Cloud ─────────┐ ┌─ Actors ──────┐ │
│ │ 2,675 sats  ▁▃▆│ │ 48,200 msat  ▂▄▇│ │ $1,420.50   ▃▅▆█│ │ 142 npubs  ▂▅▇│ │
│ └────────────────┘ └─────────────────┘ └─────────────────┘ └───────────────┘ │
│ [ Search: npub, tx, or module                                           ⌘K ] │
│ All   Peers   Agents   Earn   Royalties   Cloud                              │
│                                                                              │
│ ┌─ Unit MIMO DataflowGraph (15% dim on select · "no receipt, no light") ───┐ │
│ │                                              ┌─ Sovereign & Earn (comp) ─┐│ │
│ │ ┌──────────┐        ┌───────────────┐   ┌───►│● npub1cket…    +25 sats  ││ │
│ │ │○ Alice   ├sats───►│○ Share-2 Gate ├─sats──►│○ Carol        +100 sats  ││ │
│ │ │○ Dave    ├sats───►│  2/3 FROSTR   │        └──────────────────────────┘│ │
│ │ └──────────┘        └───────────────┘        ┌─ Module Stack (composite)┐│ │
│ │ ┌──────────┐        ┌───────────────┐   ┌───►│○ select-splade +1.2k msat││ │
│ │ │○ Buyer   ├usd────►│○ Quarantine   ├─msat──►│○ atif:53d53…   +800 msat ││ │
│ │ └──────────┘   ▲    │  LOCO 10k bps │        └──────────────────────────┘│ │
│ │                └────┴── feedback (refund / carry-over)                   │ │
│ │                                          ┌─ DataflowGraphInspector <=35w─┐│ │
│ │                                          │ ○ Dave             475 sats   ││ │
│ │                                          │ Traces  19     Out  25 sats   ││ │
│ │                                          │ [ View actor ] ▸ Advanced     ││ │
│ │                                          └───────────────────────────────┘│ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
│                                                                              │
│ Transactions                                                                 │
│ ──────────────────────────────────────────────────────────────────────────── │
│ ○ Dave → npub1cket…vm02                 25 sats · Spark        12s ago       │
│   Trace sale · atif:coder-new-53d53110 (5 steps)                             │
│ ──────────────────────────────────────────────────────────────────────────── │
│ ○ acct_8f31a9 → 4 recipients            $0.006 · 6,000 msat    41s ago       │
│   Module stack · deep-research-x402 + select-splade + 1 trace seller         │
│ ──────────────────────────────────────────────────────────────────────────── │
│ ○ Alice → Carol                         100 sats · Spark       4m ago        │
│   Sovereign bounty · Tick 5a multi-relay security audit                      │
│ ──────────────────────────────────────────────────────────────────────────── │
│ ○ Dave → ▒▒▒▒▒▒▒▒ (`RedactedText`)      40 sats · Spark        6m ago        │
│   Private trace · Verified conservation                                      │
│ ──────────────────────────────────────────────────────────────────────────── │
│ ○ Training Pool → 3 workers, 1 validator 400 sats · Spark      9m ago        │
│   Zealot DiLoCo · zealot-select-v1 gen 42 (1 strike withheld)                │
│ ──────────────────────────────────────────────────────────────────────────── │
│ ◎ Confidential rollup · 42 turns        $3.18 · Cloud          13:00 UTC     │
│   Aggregate bucket · ZDR & private sessions (1h)                             │
│                                                                              │
│ [ Load more ]                                                    Markdown    │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 3.5 `/explorer/tx/:txId` Multi-Leg Detail View ("Who Gets Paid For What")
1. **Header:** `RingGlyph` status + human `txKind` title (`Trace sale`, `Module stack split`, `Sovereign bounty`, `DiLoCo gradient`) + copyable `txId` (`Psionic Mono` + `CopyButton`) + settled timestamp + `SegmentedControl` (`Dataflow | List`).
2. **Pin-Level Conservation `DataflowGraph` (`projectExplorerTxToDataflowGraph`):**
   - Column 0 `source` unit(s) (`Payer` pin `out:sats` or `out:usd_micros`) → Column 1 `gate` unit (`Share-2 PolicySigner` / `StackQuarantineGate` / `x402 Clearing` with `datum: ["10,000 bps", "Conserved"]`) → Column 2 `sink` units for every `Payee` leg with typed input pins (`role`, `shareBps`, exact `sats` / `msat` / `\$USD`), coral `"blocked"` conduits on `withheld_strike` legs, and `feedback: true` return arcs on `buyer_refund` / `earn_trace_refund` legs.
3. **Who Got Paid For What (`RowList`):** One compact `Row` per payee leg showing:
   - `RingGlyph` + clickable `payeeActor` (`Dave`, `Carol`, `npub1cket…vm02`, or `RedactedText` on `L2`),
   - Role & share (`Cartridge author · 20%`, `Trace contributor · 13.3%`, `Validator · 15%`),
   - Clickable `artifactKey` (`oa.zealot.select-splade.v1`, `atif:53d53110…`) → navigates to `/explorer/artifact/:artifactKey`,
   - Exact settled amount (`+1,200 msat` / `+25 sats`, or `amountBand` on bilateral `L2`).
4. **Conservation & Cryptographic Proofs (`Advanced` fold + `CodeBlock`):**
   - Exact integer equation (`2,000 + 1,200 + 1,000 + 800 + 1,000 = 6,000 msat · Conserved`),
   - Copyable Spark `transferId`, Bitcoin L1 `txid:vout`, BOLT11 `paymentHash` + `preimageHex`, Nostr `kind:3191` / `31920` / `38004` event IDs + relay hints, and `Raw JSON` / `.md` links.

---

## 4. Graduated Privacy, Redaction & Secret-Scrubbing Matrix (`INV-EXP-06`)

All transactions are **saved 100%** and **public by default (`L0`)** unless explicitly placed into `L1`–`L3` via `--privacy`, `kind:31920` consent, `Settings › Privacy`, or ZDR/confidential mode:

| Disclosure Tier / Data Class | Saved in Ledger | Public `/explorer` Visibility | Enforcement Mechanism |
| :--- | :--- | :--- | :--- |
| **`L0_public_full`** *(Default + Sovereign Agents `Alice`/`Bob`/`Carol`/`Dave`)* | Full row in `explorerTransactions` & `Legs` | **100% Itemized:** `npub`, `bc1p`/`spark1` (for Sovereign Agents), exact `sats`/`msat`/`$USD`, `role`, `artifactKey`, `proofs[]` | Sovereign transparency floor refuses `< L0` on `NIP-SOV` & `pool:openagents_*` legs; `kind:38005` `NIP-VAULT` hard-blocked. |
| **`L1_public_pseudonymous`** *(`attribution: "anonymous"`, standard web `acct_*`, `--privacy pseudonymous`)* | Blinded `anon_<10hex>` in public tables; raw owner link in `explorerTransactionSealedMeta` | **Itemized, Unlinked:** Exact amount, rail, `txKind`, generic `workKind` (`Private ATIF-v2.0 trace · 14 steps`); `0` linkable `npub`, email, or repo name | Per-envelope `SHA256(blindSalt \|\| actorKey)` unlinkable across time; zero `@`, `wos_`, `cus_`, `pi_` strings in public tables. |
| **`L2_public_redacted`** *(`attribution: "none"`, private `kind:3188` `NIP-MKT`, `--privacy redacted`)* | Masked row in public tables; raw details in `explorerTransactionSealedMeta` | **Itemized, Field-Stripped:** `Redacted party`, `artifactKey: null`, `memo: null`, `amountBand` (`10–100 sats`, `$0.01–$0.10`) when both sides are private (exact amount preserved on `L0` Sovereign counterparty leg) | `#authority` conservation verified *before* redaction so `conservationVerified: true` holds without exposing stripped fields. |
| **`L3_aggregate_only`** *(`zdrPreferred`, `CMK`, blind `OACI PQ2` `0x0301`, `--privacy aggregate`)* | `isPublicRowVisible: false` + `explorerTransactionSealedMeta` + staged rollup | **Aggregate Only (`0` Individual Rows):** Folded into `◎ Confidential rollup` (`explorerAggregateRollups`) strictly at closed `15m`/`1h`/`24h` UTC boundaries with **`k >= 5` (`MIN_K_ANONYMITY`)** | Closed-epoch flush + `k < 5` cell coalescing into `24h` family rollup defeats real-time counter differencing & `N=1` subtraction attacks. |
| **Transaction Memos, Prompts & Secrets *(All Tiers `L0`–`L3`)* ** | Scrubbed text (`<= 120` chars); **`0` prompts/step bodies ever stored** | Secret-free summary only; `0` raw `lnbc` BOLT11, `0` `nsec1`/`bfshare1`/`oa_sk_`, `0` BIP-39 mnemonics | Freestanding `#authority` Wasm `secret-scrub.coax` + `scrubBip39MnemonicsInText` + `SECRET_COMMITMENT_PREFIX_RE` before DB write. |

---

## 5. Verification, Tear PBT/DST & Deployment Gates

1. **`#authority` Coax & Wasm Conservation Checks:**
   - `./vendor/coax/coax/bin/coax test runtime/local/kernels/explorer-conservation.coax --library`
   - `./vendor/coax/coax/bin/coax mutate runtime/local/kernels/explorer-conservation.coax --changed origin/main` → **`0` surviving mutants**.
   - `./vendor/coax/coax/web/tool.sh wire-check && ./vendor/coax/coax/web/tool.sh layer-check`.
2. **Tear Property-Based, Model-Based & Deterministic Simulation Suites (`scripts/tear-runner.mjs`):**
   - `packages/shared/tests/explorer-conservation.pbt.test.ts`: arbitrary N-leg `msat` / `sats` / `usd_micros` splits, `LOCO` `10,000`-bps Hamilton remainders, `PA_VERDICT_STRIKE` validator preservation, and `settlementAnchorKey` permutation invariance.
   - `apps/web/src/tests/tear/explorerLedger.tear.ts`: stateful model test driving out-of-order multi-channel arrivals (`psi_wallet` `tier_1` → Nostr `kind:3191` → Dave Share-2 `tier_3`), duplicate retries, `makeMemory`-free royalty carry-over across simulated server restarts, spoofed `tier_1` volume-pollution attacks, **`L0`–`L3` projection isolation (`0` sealed fields leaked on public endpoints), `k < 5` `L3` rollup suppression against subtraction/differencing attacks, and Sovereign Agent `< L0` downgrade refusal** (`--fixed` + `pnpm test:tear:planted`).
   - `apps/web/src/client/pages/__tests__/ExplorerPage.tear.tsx`: UI model test exercising search, `Dataflow | Topology | List` view switching, family/rail filters, Unit `DataflowGraph` keyboard arrow navigation (`dataflowGraphKey`), `"no receipt, no light"` conduit verification, `15%` focus dimming, `DataflowGraphInspector` word budget (`<= 35w`), `RedactedText` `L2` masking, and zero leak of `/explorer` crypto copy onto `/chat` or `/settings`.
3. **Darklit v2, Screen Inventory & Live E2E Gate:**
   - Register `docs/design/screens/explorer.json` (`pnpm --dir apps/web check:ui`).
   - Run `pnpm audit:wordiness:check && pnpm design:lint:check` and `pnpm --dir apps/web shots` (visually inspecting `/explorer`, `/explorer/tx/:txId`, and `/explorer/actor/:actorId` PNGs).
   - Deploy Convex staging → Convex production → `pnpm convex:check:production` **before** pushing `~/work/openagents.com` (`DEPLOY.md` §2), then verify live `https://openagents.com/explorer` and `https://openagents.com/explorer.md` with a real mainnet `psionic-code` ↔ **Dave** Spark L2 transaction appearing in `< 3 seconds` over SSE.

---

## 6. Sequenced 7-Wave Implementation Plan (`EX-01` → `EX-07`)

| Wave | Deliverable | Touched Packages / Files | Exit Gate |
| :---: | :--- | :--- | :--- |
| **`EX-01`** | **Wire Schemas, `@openagentsinc/shared/explorer.ts` (`L0`–`L3` Projection) & `#authority` Conservation Kernel** | `protocols/proto/explorer/*.json`, `protocols/proto/registry.json`, `packages/shared/src/explorer.ts`, `runtime/local/kernels/explorer-conservation.coax`, `packages/shared/tests/explorer-conservation.pbt.test.ts` | `wire-check`, `0` surviving `#authority` mutants, `100%` PBT conservation, `settlementAnchorKey`, & `L0`–`L3` projection pass. |
| **`EX-02`** | **Confect Tables (`SealedMeta` + `k >= 5` `AggregateRollups`), Durable `RoyaltyLedger` & Gateway ACID Hooks** | `apps/web/confect/tables/explorer*.ts`, `apps/web/src/server/explorer/ExplorerLedgerService.ts`, upgrade `PluginClearingService` + `DataBrokerService` off in-memory `Map`s, hook `CreditLedgerService`, `InferenceRoutes`, `swarmDualLedgerSettlement` | `explorerLedger.tear.ts` (`--fixed` + `test:tear:planted`), `0` sealed-field leaks, `k < 5` rollup suppression, `0` data loss on restart. |
| **`EX-03`** | **Channel-2 Sovereign Outbox + Channel-4 Multi-Relay Nostr Indexer + Channel-5 Genesis Backfill** | `packages/agent/src/sovereign/{explorerOutbox,daveTraceBroker,policyTreasurySigner,x402ComputeBroker}.ts`, `apps/web/src/server/explorer/ExplorerRelayIngestor.ts`, `scripts/explorer-backfill.ts` | Live ingestion of all `Log #001` & `Log #002` mainnet transactions (`2,500 sats` exact conservation) + live Dave trace sale auto-indexed. |
| **`EX-04`** | **Channel-3 Psionic Code `>= 0.6` Wallet & `/earn` Auto-Attestation (`--privacy` `L0`–`L3`, `npub`-to-`npub`)** | `packages/wallet/src/`, `apps/psionic-code/src/wallet/walletRuntime.ts`, `apps/psionic-code/src/earn/earnTools.ts`, `apps/psionic-code/src/modes/walletCli.ts` | `psi wallet send <npub> 25 [--privacy ...]` & inbound Lightning deposit synced with `tier_1` → `tier_2` promotion; `verify:purity` `0` bytes in `local-psionic`. |
| **`EX-05`** | **Public `/api/v1/explorer/*` REST + Rollup + SSE + Owner `/me/*` Endpoints, `.md` Mirrors & `/AGENTS.md`** | `apps/web/src/server/routes/explorerRoutes.ts`, `chatAuthGuard.ts`, `AgentOnboardingDocs.ts`, `apps/web/content/docs/` | `pnpm --dir apps/web check:docs && pnpm doctest`, `check-architecture.mjs` (`0` public `SealedMeta` imports), `0` PII/token/BOLT11 leaks. |
| **`EX-06`** | **`@openagentsinc/ui` Unit `DataflowGraph` Projections (`explorerDataflowProjection.ts`), Darklit Explorer Kit & Storybook** | `packages/ui/src/explorer/*`, `packages/ui/src/ExplorerDataflow.stories.ts`, `apps/storybook/` | `pnpm --dir packages/ui check && pnpm --dir packages/ui test`, `audit:wordiness:check`, `design:lint:check`, 100% Psionic Sans/Mono & `"no receipt, no light"` play tests. |
| **`EX-07`** | **`apps/web` `/explorer*` Live Surface, Screen Inventory, Convex Prod Deploy & Mainnet E2E Verification** | `packages/shared/src/routes.ts`, `apps/web/src/client/pages/ExplorerPage.ts`, `apps/web/src/client/pages/__tests__/ExplorerPage.tear.tsx`, `docs/design/screens/explorer.json`, `~/work/openagents.com` | `check:ui`, `test:tear:ui`, `apps/web shots` inspected at `1440x900` & `390x844`, Convex staging→prod→check, and live `https://openagents.com/explorer` verified E2E with real mainnet `npub`-to-`npub` & Dave transactions. |
