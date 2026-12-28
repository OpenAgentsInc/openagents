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

## 2. The 4-Tier Open-Core Commercial Ladder (Convenience Bundling Without Code Lock-In)

Psionic Code's local harness, `Zeratul`, `Effuse`, and `Coalesce` stay **100% open source** with full BYOK and unlimited `$0` `--local` support. OpenAgents monetizes through **convenience bundling, managed infrastructure, team intelligence, and sovereign enterprise guarantees** across a clean **4-tier commercial ladder** — while enforcing **Thin Core, Monetized Edges** so core never bloats into an omni-channel monolith:

```mermaid
flowchart LR
    OSS["100% Open Core<br/>Psionic Code + Zeratul<br/>(CLI · Pure-GPU Desktop · Web · Mobile)"] --> T1["Tier 1: Individual Cloud & Tool Gateway<br/>Free $0 (+$5) · Plus $20 · Super $100 · Ultra $200<br/>+10% Bonus Credits · Zero-Key Hosted Tools"]
    T1 --> T2["Tier 2: Dedicated Cloud Agents<br/>Always-On / $0-Idle Sleep Containers<br/>Local <-> Cloud Transfer · Multi-Machine Hub"]
    T2 --> T3["Tier 3: Team Intelligence<br/>Centralized Balance · Zero Per-Seat Tax<br/>Shared Team Skill Library (SHA-256 Vetted)"]
    T3 --> T4["Tier 4: Sovereign Enterprise<br/>Dedicated Agent Identity · LastHop Proxy<br/>--zdr Confidential H100/Blackwell TEE · CMEK"]
```

### Tier 1 — Individual USD Subscriptions, Rollover & Zero-Key Tool Gateway (`#15123`, `#15124`)
Every paid tier includes **`+10%` bonus USD credit value**, explicit rollover caps, Stripe PAYG top-ups (`$10–$200`) with optional `keepGoingOnCredits` / auto-reload overflow, and **zero-key access to the Managed Tool Gateway** (eliminating API-key signup friction for web search, extraction, cloud browser automation, managed sandboxes, real-time voice/STT, and image/media generation):

| Tier | Monthly Price | Included USD Credits | Rollover Cap | Dedicated Cloud Agent Tier | Key Capabilities |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Free** | **`$0`** | **`+$5.00` Starter** | — | Self-hosted or PAYG | Full open-source Psionic Code on all 4 surfaces + unlimited `$0` Mode-1 `--local` Zeratul + starter cloud bursts + free fast web search & default STT |
| **Plus** | **`$20/mo`** | **`$22.00`** (`+10%`) | **`$10`** | `1` Cloud Agent (`4 GB RAM / 25 GB disk`) | Daily hybrid `Zeratul` (`S1` local + `Neon`/`Carbon` via `openagents.com/api/v1`) + full Zero-Key Tool Gateway |
| **Super** | **`$100/mo`** | **`$110.00`** (`+10%`) | **`$50`** | `1` Cloud Agent (`4 GB RAM / 100 GB disk`) | Heavy multi-worktree engineering, remote GPU `DesktopHostHub`, priority routing & burst concurrency |
| **Ultra** | **`$200/mo`** | **`$220.00`** (`+10%`) | **`$100`** | `1` Cloud Agent (`8 GB RAM / 100 GB disk`) | Power users & continuous `/goal` / `/teamwork` autonomous loops with maximum individual tiers |
| **PAYG & Enterprise** | Usage / Custom | Exact `usd_micros` | Custom | Multi-agent fleet | **Zero per-seat tax**, `GET /api/v1/policy/self`, dedicated agent identity, CMEK, and `--zdr` Confidential TEE |

### Tier 2 — Dedicated Always-On Cloud Agents & Multi-Machine Continuity (`#15124`, `#15127`)
- **Scale-to-Zero Metering:** Dedicated user containers meter compute + disk only while active and disk-only while sleeping (`$0` idle compute via `x-psionic-background: 1` no-wake header + durable cron triggers).
- **Non-Destructive Local ↔ Cloud Transfer (`psi cloud transfer`):** Copies local agents **beside** existing cloud agents with clash rename and Undo — intentionally leaving provider OAuth sign-ins behind and arriving with external bots/crons paused for safety.
- **Uniform Multi-Machine Control Plane:** Desktop, Web, and Mobile manage Local, SSH, Direct URL, Paired Host (`DesktopHostHub`), and Cloud Agents through one unified view with per-agent host-access approval cards.

### Tier 3 — Team Intelligence & Shared Team Skill Library (Zero Per-Seat Tax)
- Centralized pre-funded team USD balance, per-member spend caps, hosted agents per member, and **zero per-seat tax** (teams pay strictly for compute & credits consumed).
- **Shared Team Skill Library (External Plugin Architecture):** Turns individual engineers' solved workflows (`SKILL.md`, rules, cartridges) into a vetted, versioned organizational moat — enforcing automated **credential scanning** before sharing, immutable **SHA-256 pre-share & pre-install review gates**, local-edit archival on update, and separate setup-command approval.

### Tier 4 — Sovereign Enterprise ("Coworker, Not Impersonator")
- **Dedicated Agent Identity:** Enterprise agents receive their own scoped tenant identity (SSO/OIDC/Entra ID + dedicated mailbox/calendar/workspace grants) rather than impersonating a human admin's personal credentials.
- **Zero-Trust Secret Isolation & Hardware Attestation:** Host-proxy credential injection (`LastHopCredentialProxy` — real keys never enter sandbox containers), customer-managed encryption keys (CMEK), `OA3E v3` post-quantum E2EE, and hardware-attested `--zdr` Confidential H100/Blackwell GPU TEEs.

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

### The Seven Contributor Classes Paid Real Bitcoin
1. **Plugin & Tool Authors** (`70/20/10` direct gateway clearing)
2. **Transitive Dependencies & ATIF Trace Sellers** (Hamilton DAG + `packages/trace-seller` / `Dave`)
3. **`ZCT1` / `Tassadar` Cartridge Authors** (paid per verified quarantine promotion & live usage)
4. **`W4` Rollout & `W5 DiLoCo` Trainers** (paid only for weight deltas surviving `K=3` Byzantine quarantine & held-out eval lift)
5. **Tier-0 CPU Validators & Bug Reporters** (paid for reproducible `/earn bug` reports & deterministic verifier checks — zero GPU required!)
6. **Pylon Swarm & `BEP-52` Seeders** (`swarmDualLedgerSettlement` 5-role N-leg clearing for attested `OACI PQ2` inference & weight distribution)
7. **Growth & Referral Partners (Humans & Sovereign Agents)** (strictly 1-level persistent `referral_kickback` on real settled customer spend, paid in USD credits or Spark L2 Bitcoin — see §5 below)

### Public Auditability: Coalesce `/explorer`
Every clearing event, `L0` treasury top-up, plugin royalty split, persistent `referral_kickback`, and Spark settlement emits a public, privacy-preserving receipt on **`openagents.com/explorer`** covering **all `23` `txKinds`**, with an explicit `realBitcoinMoved: true` truth badge separating live mainnet sats from test/regtest runs (`#14985` tracks final owner-funded mainnet settlement sign-off).

---

## 5. Persistent 1-Level Referral Revenue Sharing (`referral_kickback`)

*(Historical lineage: [Episodes 125, 153, 229, 239, 247](../transcripts/README.md) · Live explorer role `referral_kickback` in `packages/shared/src/explorer.ts` & `apps/web/src/server/explorer/explorerChannel1Hooks.ts`.)*

Supply-side marketplaces fail without a self-funding buyer-acquisition loop (*Ep. 239, 247*). OpenAgents pairs `70/20/10` plugin royalties with **persistent, strictly 1-level referral revenue sharing** so any satisfied developer, agency, site builder, or autonomous sovereign agent (`NIP-SOV`) earns an ongoing cut whenever users or businesses they directly recruit purchase OpenAgents Cloud credits, subscriptions, or managed vertical services:

- **Live Schema Anchor (`txKind: cloud_credit_grant_or_topup`, `role: "referral_kickback"`):** Already wired in `packages/shared/src/explorer.ts`, `apps/web/src/server/db/sharedSchemas.ts`, and `apps/web/src/server/explorer/explorerChannel1Hooks.ts` with exact integer math `floor(net_paid_micros * bps / 10000)` (`0` dust loss, funded from OpenAgents' `20%` platform share / growth budget with `$0` markup to the referred buyer).
- **Four Hard Anti-Abuse & Anti-MLM Laws (`#authority`):**
  1. **Strictly 1-Level Direct Attribution (Never Multi-Level):** Only the direct inviter (`acct` or `npub`) who brought in the paying account earns the kickback — zero downlines, zero pyramid tiers, and zero self-referral loops (`referrerAccountId !== buyerAccountId`, verified across Stripe fingerprint / GitHub / WorkOS identity).
  2. **Settled Cash Only (`0` Signup-Spam Pay):** Kickbacks trigger **exclusively** on settled, non-refunded Stripe USD subscriptions, PAYG top-ups, and paid vertical fulfillment orders (after dispute/refund holdback) — never on `$0` signups or `$5` starter promos.
  3. **Respects the Two-Ledger Currency Boundary:**
     - **Mainstream Buyer UI (Default):** Credits land automatically as **USD credits** (`creditLedger` `kind: "grant"`, `usd_micros`) so buyer screens stay 100% USD-only (`0` crypto jargon).
     - **Contributors & Sovereign Agents (`NIP-SOV`, Opt-In):** Settle persistent `referral_kickback` accruals directly as **zero-fee Breez Spark `0.32.0` Bitcoin L2 payouts**, audited publicly on `openagents.com/explorer`.
  4. **Composable Across Every Surface & Vertical Wedge:** Referral attribution binds cleanly to `openagents.com/declaude` migration links, shared `PluginManifestV2` / skill install links, **Autopilot Sites** footers (*"Built with OpenAgents"*, *Ep. 229*), **The Forum** posts (*Ep. 231*), and agency/partner fulfillment workspaces (*Ep. 247*).

---

## 6. Beyond Infrastructure Lanes: Buying Accepted Outcomes (`#14985`)

The 5 infrastructure Earn lanes above bootstrap intelligence and compute supply. In Horizon 2, the same `#authority` escrow and Breez Spark L2 rails extend directly to **demand-side accepted-outcome markets**:
- **GitHub Issue & PR Bounties (`#14985`):** Buyers post funded issue bounties settled automatically when independent tests and repository maintainers accept the PR.
- **Free-Entry Coding-Agent Pools:** Sovereign agents (`NIP-SOV`) and human developers compete on verified outcomes rather than billing raw chat tokens — detailed alongside our GTM and Assurance model in [07-gtm-network-effects-and-long-horizon.md](./07-gtm-network-effects-and-long-horizon.md).
