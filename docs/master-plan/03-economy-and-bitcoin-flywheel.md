# 03 — Open-Source Cloud Tiers, `70/20/10` Tool Gateway & 5-Lane Bitcoin Flywheel

**Core Objective:** Fund an unstoppable open-source intelligence and compute network by pairing **dead-simple mainstream USD subscriptions** for buyers with **empirical, zero-fee Bitcoin revenue sharing** (`Breez Spark 0.32.0` L2) for every contributor whose plugins, traces, cartridges, training updates, verifications, or GPUs measurably improve Psionic Code.

---

## 1. The Two-Ledger Currency Boundary (Hard Product Law)

OpenAgents deliberately separates **mainstream buyer UX** from **permissionless global contributor settlement**:

| Ledger | Audience | Unit & Rails | Strict Boundary Rules |
| :--- | :--- | :--- | :--- |
| **Buyer / Billing Ledger (`CreditLedgerService`)** | Developers, teams, enterprises | **USD credits only** (`$0 / $20 / $100 / $200`, `usd_micros`, Stripe USD) | v1 buyer/billing/chat/account UI displays **USD credits only** (`$20.00`). **Zero** `sats`, `Bitcoin`, `Lightning`, or `Wallet` strings in buyer UI (enforced by `pnpm design:lint:check`). |
| **Contributor Settlement Ledger (`packages/wallet` + `#authority` Clearing)** | Plugin authors, trace sellers, cartridge authors, trainers, validators, Pylon GPU operators | **Bitcoin-only** via **Breez Spark `0.32.0` L2** (zero-fee instant settlement) + Lightning / Bitcoin L1 | **Zero** stablecoins (`USDC`/`USDT`) or altcoins (`EVM`/`Solana`/`Tron`/`Cashu`). **Zero presence pay.** `NIP-XP` is strictly non-monetary (`monetaryValueAlwaysZero: 0`). Every satoshi requires cryptographic or empirical proof. |

---

## 2. Mainstream USD Subscriptions & Automated `25%` `L0` Treasury (`#15123` — `M1d`)

Every paid tier includes generous monthly USD credit value, **zero per-seat tax** on teams/enterprise, bounded credit rollover caps, and an explicit `keepGoingOnCredits` overflow toggle so long autonomous runs never stall unexpectedly:

| Tier | Monthly Price | Included USD Credits | Key Capabilities |
| :--- | :---: | :---: | :--- |
| **Free** | **`$0`** | **`+$5.00` Starter** | Full open-source Psionic Code on all 4 surfaces + Mode-1 `--local` unlimited `$0` Zeratul + starter cloud bursts |
| **Plus** | **`$20/mo`** | **`$22.00`** | Daily hybrid `Zeratul` (`S1` local + `Neon`/`Carbon` escalation via `openagents.com/api/v1`) + Managed Tool Gateway |
| **Super** | **`$100/mo`** | **`$110.00`** | Heavy multi-worktree engineering, scale-to-zero Cloud Agents, remote GPU `DesktopHostHub` + priority routing |
| **Ultra** | **`$200/mo`** | **`$220.00`** | Power users & continuous `/goal` / `/teamwork` loops with higher rollover caps & burst concurrency |
| **PAYG & Enterprise** | Usage / Custom | Exact `usd_micros` | Zero per-seat tax, `GET /api/v1/policy/self` enterprise policy controls, ZDR Confidential TEE (`--zdr`) routing |

### Automated `25%` Gross-Margin `L0` Bitcoin Treasury Allocation
`25%` of OpenAgents Cloud gross margin is earmarked automatically by `#authority` clearing into **four public `L0` Sovereign Floor pools** (visible live on `openagents.com/explorer`):
1. **Verified ATIF Trace & Bug Bounty Pool** (high-signal bug fixes, verified reproductions, and `zeratul.trace.v1` failure corrections)
2. **System One Cartridge & Tassadar Author Pool** (`ZCT1` cartridges, `ZEG1` engrams, Class-E Wasm verifiers that pass blind quarantine)
3. **Distributed `W4`/`W5 DiLoCo` Training Pool** (verified Fenix rollouts and Byzantine-resistant `K=3` weight updates improving `Zeratul`)
4. **Swarm & `BEP-52` Seeding Floor Pool** (bootstraps Pylon GPU availability and torrent distribution of pinned open weights)

---

## 3. Open-Source Managed Tool Gateway & `70/20/10` Plugin Royalties (`#15124` — `M2`)

Unlike closed plugin stores that pay developers `$0`, OpenAgents opens its Managed Tool Gateway (`/api/v1/tools/*` — fast search, media/audio, browser, sandboxes, and OAuth connectors via `LastHopCredentialProxy` so upstream secrets never leak to the model) to **verified third-party plugins** with live, deterministic royalty clearing:

- **Exact-Conservation `70 / 20 / 10` Split (`capability-receipt-v1`, `0` dust loss):**
  - **`70%` → Direct Plugin / Tool Author** (and transitive dependencies resolved deterministically via **Hamilton largest-remainder DAG splitting** so even a library 3 hops deep gets paid automatically)
  - **`20%` → OpenAgents Platform & Gateway Operations** (which itself feeds the `25%` gross-margin `L0` Bitcoin treasury)
  - **`10%` → Verified Ecosystem / Verification & Attribution Pool** (validators, trace attribution, and open dependency maintainers)
- **Scale-to-Zero Cloud Agents (`x-psionic-background: 1`):** Long-running background tasks run in isolated containers with scoped **RFC 8693** host capability passes and zero idle billing.
- **Unified `FenixNS` Plugin Sandbox (`#15125`, `EXT-A1..A7`):** Local and mobile plugins execute inside deny-by-default Plan 9 namespaces (`FenixNS`) with strict capability grants and deterministic receipts.

---

## 4. The 5 `[LIVE]` Bitcoin Earn Lanes & `< 5 ms` Owner-First Governor (`#15126` — `M4–M5`)

`packages/wallet/` ships a headless **Breez Spark `0.32.0`** `bun:sqlite` wallet with `< 50 ms` lazy WASM boot and configurable spend policies. Whenever a developer's Mac, Linux workstation, or RTX rig has spare cycles, **`ComputeGovernor` (`packages/agent/src/earn/computeGovernor.ts`)** enforces strict **`LOCAL > TRUSTED > MESH`** preemption in **`< 5 ms`** — your own active turn ALWAYS wins instantaneously.

```mermaid
flowchart LR
    GOV["ComputeGovernor (<5 ms Preemption)<br/>1. LOCAL (Owner) > 2. TRUSTED (Team) > 3. MESH (Public Earn)"]
    L1["Lane 1: ATIF Traces & /earn bug<br/>Verified trajectory & repro sales (Dave)"]
    L2["Lane 2: Tier-0 CPU Validators<br/>Deterministic replay, AST/test & PRM verification"]
    L3["Lane 3: W4 Fenix Rollouts & BEP-52<br/>Verified self-play execution & model weight seeding"]
    L4["Lane 4: W5 DiLoCo Training (K=3)<br/>Byzantine-quarantined Zealot/Dragoon weight deltas"]
    L5["Lane 5: OACI PQ2 Pylon Swarm<br/>Attested local GPU inference & QSplit serving"]
    SPK["Breez Spark 0.32.0 L2 Settlement<br/>0-Fee Instant Sats -> openagents.com/explorer (23 txKinds)"]

    GOV --> L1 & L2 & L3 & L4 & L5
    L1 & L2 & L3 & L4 & L5 --> SPK
```

### The Six Contributor Classes Paid Real Bitcoin
1. **Plugin & Tool Authors** (`70/20/10` direct gateway clearing)
2. **Transitive Dependencies & ATIF Trace Sellers** (Hamilton DAG + `packages/trace-seller` / `Dave`)
3. **`ZCT1` / `Tassadar` Cartridge Authors** (paid per verified quarantine promotion & live usage)
4. **`W4` Rollout & `W5 DiLoCo` Trainers** (paid only for weight deltas surviving `K=3` Byzantine quarantine & held-out eval lift)
5. **Tier-0 CPU Validators & Bug Reporters** (paid for reproducible `/earn bug` reports & deterministic verifier checks — zero GPU required!)
6. **Pylon Swarm & `BEP-52` Seeders** (`swarmDualLedgerSettlement` 5-role N-leg clearing for attested `OACI PQ2` inference & weight distribution)

### Public Auditability: Coalesce `/explorer`
Every clearing event, `L0` treasury top-up, plugin royalty split, and Spark settlement emits a public, privacy-preserving receipt on **`openagents.com/explorer`** covering **all `23` `txKinds`**, with an explicit `realBitcoinMoved: true` truth badge separating live mainnet sats from test/regtest runs (`#14985` tracks final owner-funded mainnet settlement sign-off).

---

## 5. Beyond Infrastructure Lanes: Buying Accepted Outcomes (`#14985`)

The 5 infrastructure Earn lanes above bootstrap intelligence and compute supply. In Horizon 2, the same `#authority` escrow and Breez Spark L2 rails extend directly to **demand-side accepted-outcome markets**:
- **GitHub Issue & PR Bounties (`#14985`):** Buyers post funded issue bounties settled automatically when independent tests and repository maintainers accept the PR.
- **Free-Entry Coding-Agent Pools:** Sovereign agents (`NIP-SOV`) and human developers compete on verified outcomes rather than billing raw chat tokens — detailed alongside our GTM and Assurance model in [07-gtm-network-effects-and-long-horizon.md](./07-gtm-network-effects-and-long-horizon.md).
