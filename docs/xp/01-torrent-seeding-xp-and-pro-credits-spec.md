# 01 · Torrent Seeding XP (`NIP-XP`) & OpenAgents Pro Credit Rewards

- **Status:** Proposed Specification (Ready for Implementation)
- **Date:** 2026-12-08
- **Scope:** `protocols/nostr/nips/openagents/`, `runtime/local/`, `runtime/project/`, `packages/shared/`, `packages/agent/`, `apps/desktop/`, `apps/web/confect/`, `apps/web/src/`, `apps/cli/`
- **Depends On:**
  - PirateFace BEP 52 Swarm Engine (`openagents-swarm`, `#14362`–`#14372`, [docs/pirateface-integration.md](../pirateface-integration.md))
  - Signed Nostr Experience Points ([protocols/nostr/nips/openagents/NIP-XP.md](../../protocols/nostr/nips/openagents/NIP-XP.md))
  - Convex ACID USD-Micro Credit Ledger (`apps/web/confect/tables/{creditGrants,creditLedger,accountBalances}.ts`, `#14229`)

---

## 1. Executive Summary & Goals

Every OpenAgents Desktop, CLI, and Pylon install already ships a native, pure-Coax BEP 52 BitTorrent v1+v2 engine (`openagents-swarm`) that automatically seeds verified open-weight models (`Qwen4-35B-A3B`, `Inkling-2-Mini`, `Parakeet TDT v3`, `Elephant-1`, `Mammoth-1`, and custom GGUF/Safetensors checkpoints) back to the [PirateFace](https://pirateface.co) mesh.

However, residential users have a real bandwidth, storage, and uptime cost to keeping 20–60 GB model checkpoints seeded. Without incentives, most users download and immediately close or disable seeding—leaving newly released or large quants under-seeded and forcing fallback to single-origin Hugging Face HTTPS.

This specification defines a **cryptographically verified Torrent Seeding XP & Pro Credit Rewards system** with four hard goals:

1. **Reward genuine, independently verified seeding — never spoofable self-reports:** Replace untrusted client-reported `uploadedBytesTotal` with active **16 KiB BEP 52 Merkle block challenges** from independent Swarm Checkers plus anti-collusion peer delivery receipts.
2. **Preserve NIP-XP's core integrity invariant (Two-Ledger Separation):**
   - **Ledger 1 (`NIP-XP`, new `swarm-seed` rule):** Permanent, non-spendable, signed Nostr XP awards (`3193`) derived strictly from verifiable third-party seeding evidence, advancing a user's `trainer-curve-v1` level (`floor(100 * n^1.5)`).
   - **Ledger 2 (OpenAgents Pro Credit Grants in Convex):** A separate, budget-capped promotional USD-credit reward program (`creditGrants` + `creditLedger` + `accountBalances.promoMicros`) that observes audited `swarm-seed` XP awards for verified OpenAgents accounts and mints expiring Pro USD credits (`$0.50`–`$25.00`/month cap) usable for OpenAgents Pro cloud turns and sandboxes.
3. **Prioritize swarm health (scarcity weighting):** Reward seeding large, under-seeded, pinned open-weight models (`< 10` active seeders) significantly more than already over-seeded small files.
4. **Zero gaming, zero runaway liability:** Defend against wash-seeding, fake telemetry, on-the-fly Hugging Face proxying, and Sybil account farms using hard mathematical bounds, GitHub/WorkOS identity anchors (matching `github_starter_100`), ASN/subnet diversity checks, and a hard global monthly USD budget circuit breaker.

---

## 2. Reconciling `NIP-XP` With Pro Credit Rewards

[NIP-XP](../../protocols/nostr/nips/openagents/NIP-XP.md) establishes a foundational rule that we **keep intact without weakening**:

> *"XP is evidence of verified accepted work. It is never a balance: it can't be spent, transferred, sold, or converted into sats, compute credits, or any permission... A quest purse settles through a separate payment contract, after acceptance and separately from it. Paying a purse never creates XP, and XP never unlocks a purse."*

Why keeping XP non-spendable is strictly better for torrent seeding rewards:

| Property | Bad Design ("Spend XP for Credits") | OpenAgents Two-Ledger Design (This Spec) |
| --- | --- | --- |
| **Reputation integrity** | Spending XP resets user level/history and turns XP into a fungible shitcoin. | XP stays permanent, cumulative, auditable evidence on Nostr (`trainer-curve-v1`). |
| **Financial liability** | Unbounded conversion rate creates uncapped USD liability if farming occurs. | Pro Credit grants have a **hard global monthly pool cap**, **per-account caps**, and **30-day expiry** managed independently in Convex. |
| **Revocation & fraud response** | Once "converted," clawed-back XP leaves inconsistent balances. | A `3194` NIP-XP revocation drops the XP *and* triggers automated freezing/expiry of unspent Pro credit grants issued for that award ID. |
| **v1 UI compliance** | Risk of leaking token/sats metaphors into v1 UI. | UI cleanly separates **XP & Level** (community contribution) from **Earned Pro Credits (`$X.XX`)** (USD promotional credits only — zero sats/Bitcoin/Lightning in v1 UI). |

---

## 3. System Architecture & End-to-End Flow

```mermaid
flowchart TB
    subgraph Seeder["User Device (Desktop / CLI / Pylon)"]
        Engine["openagents-swarm (Pure Coax BEP 52)\nSeeds ~/.openagents/models/ O_RDONLY\nExposes seeder_pubkey via BEP 10 ext + NIP-PYLON"]
        Key["Seeder Identity Keypair\n(Linked via NIP-XP 13195 <-> OpenAgents Account)"]
    end

    subgraph Network["Swarm & Discovery Layer"]
        PF["PirateFace Trackers & API\n(/api/files/<piecesRoot>, seeder counts)"]
        Relay["Nostr Relays (wss://relay.openagents.com)\n30193 Quests · 3202/1985 Check Receipts · 3193 Awards · 3194 Revocations"]
    end

    subgraph Verification["Independent Verification Layer (Zero Self-Attestation)"]
        Checker["OpenAgents Swarm Checkers\n(Multi-region trusted checker pubkeys)\nDial seeders -> random 16 KiB BEP 52 Merkle challenges\nLatency-gated against HF proxying"]
        Leechers["Authenticated OpenAgents Leechers\nOptional peer-signed delivery receipts\n(distinct account + distinct /24 & ASN)"]
    end

    subgraph Settlement["Two-Ledger Settlement"]
        Referee["OpenAgents NIP-XP Referee\n(650a2a22...)\nValidates swarm-seed rule -> signs 3193 XP Award"]
        ProReward["OpenAgents Pro Reward Worker (Convex)\nVerifies 3193 Award + Account Link + Sybil & Budget Caps\nACID Tx: creditGrants + creditLedger + accountBalances.promoMicros"]
    end

    Engine -->|"Announces btmh + endpoint"| PF
    Engine -->|"Publishes signed btmh beacon (30200)"| Relay
    Checker -->|"Random BEP 52 16 KiB block challenge"| Engine
    Engine -->|"Block bytes + 16 KiB Merkle proof (< 250ms)"| Checker
    Engine -->|"Verified BEP 52 pieces"| Leechers
    Checker -->|"Signed Check Label (1985 openagents.swarm)"| Relay
    Leechers -->|"Signed Delivery Receipt (3202)"| Relay
    Relay --> Referee
    Referee -->|"Signed 3193 Award (immutable XP)"| Relay
    Relay --> ProReward
    Key -.->|"13195 bidirectional link + WorkOS bind"| ProReward
```

---

## 4. Proof-of-Seeding Verification Protocol

### 4.1 Why Self-Reported Telemetry Is Never Rewarded

Today, [desktopHostSwarmSync.ts](../../apps/desktop/src/main/psionic/desktopHostSwarmSync.ts) syncs `uploadedBytesTotal` and `activeTorrents` to `desktopHosts.swarmSummary`. Those values are useful for **read-only UI monitoring**, but **must never be used as authority for XP or Pro credits** because:
1. A modified client can report arbitrary `uploadedBytesTotal` JSON without serving a single byte.
2. Two attacker-controlled peers can transfer the same model back and forth ("wash-seeding") on a private loopback or cheap datacenter LAN to inflate upload ratios.
3. PirateFace's public tracker (`:6969`) does not cryptographically verify uploaded byte counts reported in tracker `announce` query parameters.

### 4.2 Primary Proof: Active BEP 52 Random-Block Challenges (Swarm Checkers)

Mirroring NIP-XP's existing `pylon-check` rule (where independent trusted checkers issue signed `1985` NIP-32 labels over Pylon work), OpenAgents operates **Swarm Checkers** across 2+ geographic regions:

1. **Discovery & Identity Binding:**
   - A participating seeder links a dedicated Nostr/Ed25519 **Seeder Key** (`seeder_pubkey`) to its OpenAgents account (via signed `13195` key link + WorkOS-authenticated binding in Convex).
   - During the BitTorrent BEP 10 extended handshake (`bt_ext_encode_handshake` in [torrent-swarm-engine.coax](../../runtime/local/torrent-swarm-engine.coax)), an OpenAgents seeder advertises an optional extension dict field:
     ```json
     "oa_seed": {
       "pk": "<64-hex seeder pubkey>",
       "ts": 1796740000,
       "sig": "<128-hex signature over 'oa:swarm:bind:v1|' || infohash_v2 || '|' || peer_id_hex || '|' || ts>"
     }
     ```
   - Alternatively, seeders behind NAT can dial out to Swarm Checkers or advertise reachable endpoints via signed `NIP-PYLON` `30200` beacons (`["btmh", "<64-hex>", "<host:port>"]` in [pylon-swarm-discovery.coax](../../runtime/local/pylon-swarm-discovery.coax)).
2. **Randomized Proof-of-Retrievability Challenge:**
   - At unpredictable intervals (Poisson schedule, e.g., mean 30–60 minutes per active seeder slot), a Swarm Checker connects to the seeder for a target pinned `btmh` (`piecesRoot`) and requests **`K = 8` uniformly random 16 KiB block offsets** spanning the full file byte length (including deep interior and tail pieces, never just Piece 0), plus BEP 52 Merkle sibling hashes (`HASH_REQUEST` / `HASHES`, or direct block verification against the checker's own pinned `piecesRoot` Merkle layer cache).
3. **Strict Anti-Proxy Latency & Freshness Gate:**
   - **Why latency matters:** A cheater with zero local disk storage could attempt to fetch the requested 16 KiB range on-the-fly from `https://huggingface.co` or PirateFace WebSeed when challenged.
   - **Mitigation:**
     - The checker issues all `K = 8` random 16 KiB block requests in a single pipelined burst across 8 widely separated piece indices (so a proxy would have to open/issue 8 separate HTTPS `Range` requests to HF CDN).
     - **Hard deadline:** All 8 Merkle-verified 16 KiB blocks must arrive within **`<= 750 ms`** of the pipelined request burst (after TCP/uTP handshake + RTT baseline subtraction, or `RTT + 350 ms` ceiling). A genuine local NVMe/SSD `pread` serves 128 KiB in `< 5 ms`; 8 cold remote HF CDN `Range` redirects fail the burst deadline reliably.
     - **Challenge entropy:** Random indices are drawn from a per-challenge CSPRNG nonce (`challenge_nonce`) that is never predictable in advance, preventing partial-file caching.
4. **NAT-Behind Seeder Support (Outbound Challenge Polling):**
   - Many residential Desktop users sit behind symmetric NAT without UPnP/NAT-PMP port forwarding.
   - Because `openagents-swarm seed` already supports **active outbound TCP peer dialing** (`oa_seed_dial_peer`, commit `7759c3ae58`), NAT-behind seeders remain eligible: when a Swarm Checker announces as a leecher on the target swarm (or publishes a short-lived challenge ticket over the OpenAgents control channel), the seeder dials out to the checker and serves the exact same `K = 8` BEP 52 block challenge burst!
5. **Signed Check Verdict (`kind: 1985` NIP-32 Label):**
   - Upon completing a challenge, the Swarm Checker publishes a signed NIP-32 `1985` event (matching `landing-xp.coax`'s `1985` pattern):
     - Namespace `["L", "openagents.swarm"]`
     - Label `["l", "seed-pass", "openagents.swarm"]` (or `"seed-fail"`)
     - Tags: `["p", "<seeder_pubkey>"]`, `["x", "<64-hex btmh>"]`, `["d", "<epoch_id>"]`
     - Content JSON (canonical, schema-validated):
       ```json
       {
         "v": 1,
         "type": "swarm-check",
         "btmh": "<64-hex infohashV2>",
         "pieces_root": "<64-hex piecesRoot>",
         "seeder": "<64-hex seeder_pubkey>",
         "epoch": "2026-W50",
         "checked_at": 1796740800,
         "challenge_nonce": "<32-hex>",
         "blocks_verified": 8,
         "burst_ms": 42,
         "observed_seeders": 4,
         "verdict": "seed-pass"
       }
       ```

### 4.3 Secondary Proof: Independent Leecher Delivery Receipts (`kind: 3202`)

Active availability challenges prove a seeder *can* serve a model reliably over time; **peer delivery receipts** additionally prove the seeder *actually delivered real gigabytes to real users*:

- When an authenticated OpenAgents Desktop/CLI leecher completes downloading `>= 256 MiB` of BEP 52 Merkle-verified pieces from a peer that authenticated its `oa_seed.pk` during the handshake, the leecher may emit a signed **Swarm Delivery Receipt (`kind: 3202`, tag `["t", "oa:swarm-delivery:v1"]`)**:
  ```json
  {
    "v": 1,
    "type": "swarm-delivery",
    "btmh": "<64-hex infohashV2>",
    "seeder": "<64-hex seeder_pubkey>",
    "leecher": "<64-hex leecher_pubkey>",
    "verified_bytes": 1073741824,
    "verified_pieces": 256,
    "sample_piece_indices": [0, 17, 104, 255],
    "started_at": 1796739000,
    "completed_at": 1796739420
  }
  ```
- **Strict Anti-Collusion Filters on Delivery Receipts:**
  1. `leecher != seeder` (self-delivery refused, matching `NIP-XP` anti-self-evidence).
  2. Leecher must be a **verified OpenAgents account** with a distinct `githubUserId` / `accountId` from the seeder.
  3. Leecher and seeder must be on **distinct `/24` IPv4 (or `/48` IPv6) prefixes AND distinct ASNs** (verified by the referee/checker metadata, preventing same-LAN or same-VPS-provider wash-seeding).
  4. **Pair cap:** At most **1 delivery receipt per `(seeder, leecher, btmh, epoch)`** counts toward a quest.
  5. **Delivery receipts alone never mint a quest without passing Checker availability probes** (or vice-versa for Delivery Quests), preventing isolated private-pair farming.

### 4.4 Scarcity & Model Tier Weighting

Not all seeded artifacts have equal value to the OpenAgents mesh. Each pinned catalog model (and eligible PirateFace repo) is assigned a frozen tier in the season's `30193` quest definition:

| Model Tier | Criteria | Example Pinned Models | Base Weekly Epoch XP | Scarcity Bonus (`observed_seeders < 5`) |
| --- | --- | --- | ---: | ---: |
| **Tier S (Flagship Heavy)** | `>= 25 GB` pinned GGUF/Safetensors | `Qwen4-35B-A3B Q4_K_M` (36 GB), `Q8_0` (59 GB), `Mammoth-1` (54.7 GB) | `120 XP` | `+60 XP` (`180 XP` max) |
| **Tier A (Core Local)** | `8 GB – 25 GB` pinned GGUF/Safetensors | `Inkling-2-Mini IQ4_NL` (17.6 GB), `AD-Q4_K` (16.5 GB), `Qwen4 UD-IQ2_XS` shards, `Elephant-1` (18.8 GB), `gpt-oss-20b` (13.8 GB) | `80 XP` | `+40 XP` (`120 XP` max) |
| **Tier B (Companion / Voice)** | `500 MB – 8 GB` pinned models | `Parakeet TDT v3` (2.5 GB), `Qwen4 MTP` (1.3 GB), `MMPROJ` (0.9 GB), `DSpark MTP` (636 MB) | `40 XP` | `+20 XP` (`60 XP` max) |
| **Community Pioneer (First Seed)** | Submitting & passing block-proofs for an unindexed open-weight repo (`models submit`) + passing 48h availability checks | Community GGUF/Safetensors repos | `150 XP` (one-time per repo) | — |

---

## 5. `NIP-XP` Extension: The `swarm-seed` Acceptance Rule

To keep the Nostr XP protocol clean, closed, and independently auditable, this spec adds one new acceptance rule — **`swarm-seed`** — to [protocols/nostr/nips/openagents/NIP-XP.md](../../protocols/nostr/nips/openagents/NIP-XP.md) (plus corresponding JSON schema additions in `protocols/nostr/nips/openagents/schemas/xp-{quest,award}.v1.json`).

### 5.1 Quest Shape (`kind: 30193`)

```json
{
  "v": 1,
  "requires": [],
  "type": "quest",
  "id": "swarm.qwen4-q4km.2026-w50",
  "version": 1,
  "season": {
    "id": "swarm-2026-q4",
    "opens_at": 1796601600,
    "closes_at": 1797206400
  },
  "title": "Seed Qwen4-35B-A3B Q4_K_M for Week 50",
  "objective": "Keep verified Qwen4-35B-A3B-Q4_K_M.gguf available on the PirateFace BEP 52 swarm and pass at least 12 independent randomized 16 KiB Merkle block checks across >= 4 distinct UTC days within the epoch.",
  "completions": "per-awardee",
  "max_awards": 5000,
  "acceptance": {
    "rule": "swarm-seed",
    "btmh": "d30bc8b84bbc05d88bded31c856bb75260608c24f26e2ef253946a7f351ffa6c",
    "pieces_root": "4689736b18cb45291bb85217a07074e5de390fe24843d8990f63da865063505f",
    "epoch": "2026-W50",
    "checkers": [
      "<64-hex checker-us-west pubkey>",
      "<64-hex checker-eu-central pubkey>"
    ],
    "min_passes": 12,
    "min_distinct_days": 4,
    "max_fail_ratio_bps": 1500,
    "min_delivery_receipts": 0
  },
  "reference": null,
  "award": {
    "seeder": 120
  }
}
```

### 5.2 Acceptance Conditions (Checked by Referee AND Every Reader)

A reader accepts a `swarm-seed` `3193` award if and only if **all** of the following hold:

1. **Frozen quest & season:** The `30193` quest event verifies, has no conflicting rewrite at its coordinate, and every cited evidence event falls inside `[season.opens_at, season.closes_at]`.
2. **Trusted independent checker:** Every cited `1985` `seed-pass` label is signed by a pubkey listed in `acceptance.checkers`, and that checker pubkey `!= seeder`.
3. **Exact content binding:** Every cited `1985` label names the exact `acceptance.btmh`, `acceptance.pieces_root`, `acceptance.epoch`, and `seeder` pubkey, with `blocks_verified >= 8`.
4. **Uptime & spacing thresholds:**
   - At least `min_passes` distinct `seed-pass` events (distinct `challenge_nonce` and `>= 20 minutes` apart, preventing burst spamming).
   - Spanning at least `min_distinct_days` distinct UTC calendar days within the epoch (proving sustained availability, not a 10-minute spike).
   - Fail ratio from the same checkers in the same epoch does not exceed `max_fail_ratio_bps` (e.g., `<= 15%` failed probes).
5. **Delivery threshold (for Delivery-tier quests where `min_delivery_receipts > 0`):** At least `min_delivery_receipts` valid `3202` receipts from distinct `leecher` pubkeys (`leecher != seeder`), each carrying `verified_bytes >= 256 MiB`.
6. **Rule-derived uniqueness key:**
   ```text
   swarm-seed:<epoch>:<btmh>:seeder:<seeder_pubkey>
   ```
   - Guarantees each `seeder_pubkey` can earn at most **one award per `(model, epoch)`** — replaying extra checks or idling longer never multiplies XP.
   - Total live awards on the quest version cannot exceed `max_awards` (`<= 10,000`), and per-award XP cannot exceed NIP-XP's `1,000` ceiling.
7. **Deterministic Leveling (`trainer-curve-v1`):** Cumulative verified XP across all NIP-XP rules (`kb-transfer`, `reproduce`, `playtest`, `eval-check`, `eval-adopt`, `pylon-check`, `swarm-seed`) continues to derive Trainer Level via the canonical curve from `docs/coder/guides/xp.md`:
   $$\text{XP}_{\text{cumulative}}(n) = \lfloor 100 \cdot n^{1.5} \rfloor$$

### 5.3 Example `3193` Award Event

```json
{
  "v": 1,
  "requires": [],
  "type": "award",
  "quest": {
    "id": "<30193 event id>",
    "pubkey": "650a2a22df20b1567b07b7ee069e7c4a7f5569b187844ff394870c424a75b5c7",
    "kind": 30193,
    "coordinate": "30193:650a2a22df20b1567b07b7ee069e7c4a7f5569b187844ff394870c424a75b5c7:swarm.qwen4-q4km.2026-w50@1"
  },
  "key": "swarm-seed:2026-W50:d30bc8b84bbc05d88bded31c856bb75260608c24f26e2ef253946a7f351ffa6c:seeder:<seeder_pubkey>",
  "accepted_at": 1797206500,
  "evidence": [
    {"id": "<1985 check #1>", "pubkey": "<checker1>", "kind": 1985},
    {"id": "<1985 check #2>", "pubkey": "<checker2>", "kind": 1985}
  ],
  "awardees": [
    {"role": "seeder", "pubkey": "<seeder_pubkey>", "xp": 120}
  ]
}
```

---

## 6. OpenAgents Pro Credit Reward Engine (Convex USD-Micro Ledger)

This is the **separate promotional settlement layer** that turns verified seeding participation into real **OpenAgents Pro USD credits** while keeping NIP-XP pure and financial risk strictly bounded.

### 6.1 Reward Structure (USD Credits Only — Expiring Promo Grants)

All amounts are represented internally in **integer USD micros** (`1_000_000 micros = $1.00`) matching [apps/web/confect/tables/creditGrants.ts](../../apps/web/confect/tables/creditGrants.ts) and [creditLedger.ts](../../apps/web/confect/tables/creditLedger.ts).

#### A. One-Time Seeding Milestones (Onboarding Flywheel)

| Milestone ID | Trigger (Audited `swarm-seed` XP) | Pro USD Credit Grant | Expiry | Limit |
| --- | --- | ---: | ---: | --- |
| `swarm_milestone_first_seed` | First verified `swarm-seed` `3193` award (`>= 40 XP`) | **`$2.00`** (`2_000_000` micros) | 30 days | Once per GitHub ID & account |
| `swarm_milestone_lvl2_seeder` | Cumulative `swarm-seed` XP `>= 300 XP` | **`$5.00`** (`5_000_000` micros) | 30 days | Once per GitHub ID & account |
| `swarm_milestone_lvl5_seeder` | Cumulative `swarm-seed` XP `>= 1,100 XP` | **`$15.00`** (`15_000_000` micros) | 30 days | Once per GitHub ID & account |
| `swarm_milestone_pioneer` | First verified Community Pioneer (`models submit` + 48h verified seeding) | **`$5.00`** (`5_000_000` micros) | 30 days | Once per GitHub ID & account |

#### B. Recurring Weekly Seeding Epoch Stipends (Sustained Mesh Health)

Every UTC week (`YYYY-Www`), a verified account with `>= 1` accepted `swarm-seed` `3193` award in that epoch qualifies for a recurring Pro credit grant scaled by verified epoch XP (bounded by a hard per-account cap and global pool cap):

| Weekly Verified `swarm-seed` XP | Weekly Pro Credit Grant | Monthly Cap (4 Weeks) |
| --- | ---: | ---: |
| `40 – 119 XP` (e.g., 1 Tier B/A model) | **`$1.00`** (`1_000_000` micros) | `$4.00` |
| `120 – 299 XP` (e.g., Qwen4 36 GB or 2+ Core models) | **`$3.00`** (`3_000_000` micros) | `$12.00` |
| `300+ XP` (e.g., Flagship + Multi-Model / Scarce Seeder) | **`$6.25`** (`6_250_000` micros) | **`$25.00` hard cap/month** |

- **Pro-rata pool scaling (Hard Budget Circuit Breaker):** Each month has a configured operator budget `MONTHLY_SWARM_REWARD_POOL_MICROS` (e.g., `$5,000/month` initial launch pool). If aggregate eligible claims in an epoch would exceed the remaining weekly slice (`pool / 4`), payouts either scale pro-rata with an explicit disclosure notice or queue into a fixed slot cap (`maxClaims`, just like `github_starter_100`'s 50-tester cap in `accounts.impl.ts`). **OpenAgents never faces unbounded credit liability.**
- **Credit Consumption Priority:** Just like existing promo credits (`accountBalances.promoMicros`), earned swarm credit grants expire after **30 days** (`expiresAtMs = grantedAtMs + 30 * 86_400_000`) and are consumed **nearest-expiry-first** before paid balances (`paidMsat`), preserving 100% compatibility with existing `apps/web/confect/shared/credits.ts` accounting conservation (`#14229`).

### 6.2 Convex Data Model Additions (`apps/web/confect/tables/`)

Reuse existing `creditGrants`, `creditLedger`, and `accountBalances` **without modifying their core conservation invariants**, and add three small tables:

1. **`xpIdentityLinks`** — Links a verified OpenAgents account (`accountId`, immutable `githubUserId`) to up to 4 verified Nostr/Ed25519 seeder pubkeys (`seederPubkey`), requiring a signed challenge proof from `seederPubkey` (and optional `13195` Nostr key link). Enforces uniqueness: one `seederPubkey` maps to at most one `accountId`, and one `githubUserId` owns at most one reward-eligible credit identity.
2. **`xpVerifiedAwards`** — Materialized cache of `NIP-XP` `3193` awards verified against the pinned OpenAgents Referee (`650a2a22...`), indexed by `awardEventId`, `uniquenessKey`, `seederPubkey`, `accountId`, `epoch`, and `revokedAtMs`.
3. **`swarmRewardEpochs`** — Tracks global weekly/monthly reward pool budgets (`budgetMicros`, `disbursedMicros`, `eligibleAccounts`, `status: "open" | "settled" | "paused"`), ensuring deterministic idempotent settlement.

### 6.3 Exact ACID Grant Transaction (Matching `#14229`)

When `settleSwarmRewardGrant` runs inside a Convex mutation:

1. **Idempotency key:** `grantId = "swarm_xp:" + scopeKey + ":" + accountId` (e.g., `swarm_xp:2026-W50:acc_123` or `swarm_xp:milestone:first_seed:acc_123`). Check `creditGrants.by_grantId`; if present, return no-op.
2. **Sybil identity anchor:** Require the account to have a verified, non-new **GitHub account (`githubUserId`)** (account age `>= 30 days` or active Pro billing / verified phone/passkey), and check that no *other* `accountId` with the same `githubUserId` already claimed `scopeKey`.
3. **Revocation check:** Confirm every backing `xpVerifiedAwards` row has `revokedAtMs === undefined` and verified signature from `LX_REFEREE`.
4. **Budget check:** Confirm `swarmRewardEpochs.disbursedMicros + grantMicros <= budgetMicros`.
5. **Single ACID commit:**
   - Insert `creditGrants` row (`grantType: "swarm_seed_epoch"` or `"swarm_seed_milestone"`, `initialMicros`, `remainingMicros`, `expiresAtMs: now + 30d`).
   - Append immutable `creditLedger` row (`kind: "grant"`, `deltaMicros: +grantMicros`, `reason: "swarm_seed_xp_reward:" + scopeKey`, `grantId`, `balanceAfterMicros`).
   - Call `syncAccountBalanceFromGrantsInTx` to update `accountBalances.promoMicros` and `promoNearestExpiryMs`.
   - Increment `swarmRewardEpochs.disbursedMicros`.

### 6.4 Revocation & Clawback Handling

If the OpenAgents Referee publishes a `3194` revocation for an award (e.g., post-hoc detection of coordinated Sybil farming):
1. `xpVerifiedAwards.revokedAtMs` is set immediately; user's displayed XP/level drops on recomputation.
2. Any **unspent** `remainingMicros` on the linked `creditGrants` row is zeroed inside an ACID transaction with a matching `creditLedger` debit adjustment (`reason: "swarm_award_revoked:" + awardEventId`), and the account's `swarmRewardEligible` flag can be quarantined pending review.

---

## 7. Security, Privacy & Anti-Gaming Threat Model

### 7.1 Mandatory Security Prerequisites (From Our Torrent Encryption Audit)

Before launching automated seeding rewards at scale, three security prerequisites in our current swarm stack MUST land (Wave XP-0):

1. **Enforce HTTPS on keyed trackers:** [torrent-swarm-engine.coax](../../runtime/local/torrent-swarm-engine.coax#L1297) currently permits cleartext `http://` when announcing to returned trackers. Refuse or upgrade to `https://` for any tracker URL containing a passkey segment (e.g., `:6970/<passkey>/announce`).
2. **Eliminate env-var secret passing:** [swarmSeedManager.ts](../../packages/agent/src/sidecars/swarmSeedManager.ts#L472) and [swarmOperations.ts](../../packages/agent/src/sidecars/swarmOperations.ts#L391) currently pass `PIRATEFACE_KEY` and `HF_TOKEN` via child process `env`. Switch to stdin control framing or inherited pipe FD, and back CLI keys with OS Keychain / Layer-1 `oa_loc1:` rather than plaintext `~/.config/pirateface/key`.
3. **Wire MSE/PE obfuscation & honest privacy disclosure:** Wire `vendor/coax` P6 MSE/PE handshake obfuscation (`prefer_encrypted`) into `openagents-swarm` to resist ISP DPI throttling, and disclose public IP visibility to trackers/peers clearly in the opt-in Seeding Rewards toggle and [docs/encryption/RFC-001](../encryption/RFC-001-openagents-encryption-and-pqc.md).

### 7.2 Anti-Gaming & Sybil Defense Matrix

| Attack Vector | How It Works | Concrete Defense in This Spec |
| --- | --- | --- |
| **Fake telemetry POST** | Attacker POSTs fabricated `uploadedBytesTotal` in `swarm-summary.json`. | `swarm-summary.json` is **read-only UI telemetry only** — zero XP and zero credits ever read from it. |
| **Wash-seeding (self-leech)** | Attacker runs 2 peers uploading to each other in a loop. | Primary XP comes from **independent OpenAgents Swarm Checkers**, not upload counters. Delivery receipts require distinct verified `githubUserId`, distinct `/24`/`/48` + distinct ASN, and cap at 1 receipt per `(seeder, leecher, btmh, epoch)`. |
| **HF / WebSeed proxying (diskless cheating)** | Attacker advertises 20 models with 0 GB on disk and fetches challenged blocks on demand from Hugging Face. | Pipelined `K = 8` uniformly random 16 KiB block requests across widely separated pieces with a **`<= 750 ms` burst deadline** (impossible over 8 cold HF CDN `Range` redirects). |
| **Partial-file / Piece-0 caching** | Attacker caches only the first few MB of a 36 GB GGUF. | Challenges sample uniformly across `[0, total_16k_blocks)` using CSPRNG `challenge_nonce`; failing `> 15%` of probes disqualifies the epoch. |
| **Sybil farm (100 fake accounts on 1 box)** | Attacker spins up 100 containers seeding the same file under 100 keys. | 1) Reward grants require verified **GitHub ID (`>= 30d` old) / Pro billing identity**, capped at **1 reward identity per `githubUserId`**. 2) Same `/24` IPv4 / `/48` IPv6 subnet capped to **<= 2 rewarded accounts per epoch** (allowing a household/office while killing datacenter farms). 3) Datacenter/hosting ASN heuristics can require higher delivery-receipt proof or be rate-limited. |
| **Key theft / hijacking another seeder's IP** | Attacker copies a legitimate seeder's IP:port into their own Nostr beacon to steal probe passes. | Seeder must sign the live challenge/handshake binding (`oa_seed.sig` over `infohash_v2 \|\| peer_id \|\| ts` or per-challenge nonce) with `seeder_pubkey` on the **exact TCP/uTP connection** serving the blocks. |
| **Privacy leak of seeded models** | User wants Pro credits without broadcasting their real name or model list on a public leaderboard. | Public leaderboard display strictly obeys NIP-XP `13193` `shown: false` (default). Convex `xpIdentityLinks` keeps the `accountId <-> seeder_pubkey` mapping private and encrypted at rest (`oa_v2:` KMS). |

---

## 8. Product & UX Surfaces

Every surface follows OpenAgents' Darklit design system (`@openagentsinc/ui`), honest disclosure rules, and USD-only v1 credit labeling:

1. **Desktop Settings -> Local Models -> Advanced & Swarm Client ([localModelsSwarmView.ts](../../apps/web/src/client/app/views/localModelsSwarmView.ts), [swarmClientView.ts](../../apps/web/src/client/app/views/swarmClientView.ts)):**
   - **Seeding Rewards toggle & status pill:** Shows linked Seeder Key status, current epoch check progress (e.g., `8 / 12 verified checks · 3 / 4 days`), current weekly tier (`$3.00/wk est.`), and cumulative **XP & Level** (e.g., `Level 3 · 540 XP`).
   - **Per-model scarcity badge:** Highlights under-seeded pinned models (`Scarce · +60 XP bonus`) in the Local Models list so users know which checkpoints help the community most.
   - **Explicit consent notice:** Plain-language disclosure when enabling Seeding Rewards explaining that seeding announces the machine's IP to public BitTorrent trackers/checkers and links a dedicated pseudonymous Seeder Key to the OpenAgents account for Pro credit grants.
2. **Account / Billing & Pro Credits View:**
   - Shows earned seeding credit grants transparently alongside starter/purchased credits (e.g., `+$3.00 · Swarm Seeding Reward (Week 50) · expires in 28d`), backed directly by `creditLedger` rows.
   - Never shows sats, Bitcoin, or Lightning; USD credits only.
3. **Mobile & Web Read-Only Swarm Monitor ([swarmReadOnlyView.ts](../../apps/web/src/client/app/views/swarmReadOnlyView.ts)):**
   - Displays current epoch check progress, XP/Level badge, and projected weekly Pro credit tier for each connected Desktop host.
4. **CLI (`openagents xp` & `openagents models seed`):**
   - `openagents xp status [--json]` — Derives verified XP & `trainer-curve-v1` level from signed Nostr awards (`3193`) + shows linked Pro credit grant history.
   - `openagents xp link --account` — Generates/binds a hardware-backed Seeder Key (`13195`) to the user's OpenAgents account.
   - `openagents models seed --rewards` — Enables `oa_seed` handshake proof signing and checker challenge serving.

---

## 9. Phased Implementation Roadmap (`Wave XP-0` → `Wave XP-4`)

| Wave | Scope & Deliverables | Target Files | Verification Gate |
| --- | --- | --- | --- |
| **Wave XP-0 · Security & Protocol Specs** | Enforce HTTPS on keyed `:6970` trackers; remove `PIRATEFACE_KEY`/`HF_TOKEN` from child `env`; wire P6 MSE/PE into `openagents-swarm`; add `swarm-seed` rule & schemas to `NIP-XP.md` + `schemas/xp-*.v1.json`; document swarm privacy boundary in `docs/encryption/RFC-001`. | `runtime/local/torrent-swarm-engine.coax`, `packages/agent/src/sidecars/{swarmSeedManager,swarmOperations}.ts`, `protocols/nostr/nips/openagents/{NIP-XP.md,schemas/*.json}`, `docs/encryption/RFC-001-openagents-encryption-and-pqc.md` | `#authority` Coax mutation sweep (`0` survivors) on tracker URL policy; unit tests verifying zero secret env vars and HTTPS-only `:6970`. |
| **Wave XP-1 · Seeder Identity & Active Checker Proof** | Add `oa_seed` signed BEP 10 extended handshake & challenge proof handler to `openagents-swarm`; implement `#authority` `runtime/local/swarm-xp-policy.coax` (verifying `swarm-seed` rule, burst deadline, distinct days, uniqueness keys, and `trainer-curve-v1`); build `openagents-swarm check` probe runner for Swarm Checkers. | `runtime/local/{torrent-swarm-engine,swarm-xp-policy}.coax`, `runtime/project/landing-xp.coax`, `apps/cli/{models,xp}.coax` | Live two-node E2E drill: real `openagents-swarm seed` passes 8-block random BEP 52 Merkle challenge in `< 100 ms`; diskless HF proxy fails burst deadline; tampered block rejected on byte 1. |
| **Wave XP-2 · Nostr Referee & Verified XP Ledger** | Run OpenAgents Swarm Checkers (2 regions) publishing signed `1985` `openagents.swarm` labels; wire Referee job issuing `30193` weekly quests and `3193` awards + `3194` revocations; extend `landing-xp.coax` and `packages/shared/src/xpLedger.ts` to derive `swarm-seed` XP & levels deterministically. | `packages/shared/src/xpLedger.ts`, `runtime/project/landing-xp.coax`, `apps/web/src/server/xp/` | Conformance fixture suite covering all abuse cases (self-check, burst spam, <4 days, fail ratio >15%, equivocation, revocation, key link mismatch). |
| **Wave XP-3 · Convex Pro Credit Reward Settlement** | Add `xpIdentityLinks`, `xpVerifiedAwards`, `swarmRewardEpochs` tables in `apps/web/confect/tables/`; implement ACID settlement into `creditGrants` + `creditLedger` + `accountBalances` with GitHub ID Sybil anchor, `/24` subnet cap, global monthly budget circuit breaker, and `3194` clawback handler. | `apps/web/confect/tables/{xpIdentityLinks,xpVerifiedAwards,swarmRewardEpochs}.ts`, `apps/web/confect/xpRewards.{spec,impl}.ts`, `apps/web/src/server/routes/xpRoutes.ts` | Convex transactional tests verifying exact USD-micro conservation (`#14229`), duplicate claim idempotency, budget cap enforcement, Sybil `/24` rejection, and `3194` unspent clawback. |
| **Wave XP-4 · Desktop, Web, Mobile & CLI UI** | Ship Seeding Rewards opt-in card, live check/day progress ring, XP & `trainer-curve-v1` badge, scarce-model bonus tags, Billing credit grant history rows, and `openagents xp` CLI commands. | `apps/web/src/client/app/views/{localModelsSwarmView,swarmClientView,swarmReadOnlyView}.ts`, `apps/desktop/src/main/psionic/{localModelController,swarmControllerHandlers}.ts`, `apps/cli/xp.coax` | Playwright UI tests + real Desktop packaged build E2E verification showing live opt-in, key link, verified check progress, XP display, and real Pro credit grant balance in USD. |

---

## 10. Open Questions for Owner Sign-Off

1. **Initial Monthly Pro Credit Budget Pool:** Confirm launch monthly budget cap (`MONTHLY_SWARM_REWARD_POOL_MICROS`, proposed default **`$5,000/month`** with **`$25/month`** per-account cap and **30-day** credit expiry).
2. **Datacenter / Cloud VPS Seeders:** Should headless Pylon / cloud GPU servers on hosting ASNs earn the same Pro credit tier as residential Desktop seeders, or only earn `NIP-XP` + delivery-receipt-gated credits to prevent cheap Hetzner/OVH credit farming? *(Recommended: allow `NIP-XP` freely on all ASNs, but require `>= 1` distinct-ASN real-user delivery receipt per epoch for datacenter ASNs to claim USD Pro credits.)*
3. **PirateFace Coordination:** Should OpenAgents share anonymized Swarm Checker availability signals back to `pirateface.co` (e.g., healthier verified seeder counts for the shared global model mesh)?
