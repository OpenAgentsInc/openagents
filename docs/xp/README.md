# OpenAgents XP — Experience Points, Verified Contribution & Torrent Seeding Rewards

This directory is the canonical home for OpenAgents' **Experience Points (XP)** specifications, combining the repository's existing signed Nostr **NIP-XP** protocol with **PirateFace BEP 52 torrent seeding verification** and **OpenAgents Pro USD credit reward grants**.

> [!IMPORTANT]
> **Two-Ledger Separation Rule:** Under [NIP-XP](../../protocols/nostr/nips/openagents/NIP-XP.md), **XP is immutable evidence of verified work — never a spendable balance**. XP is never burned, transferred, sold, or directly exchanged 1:1 for money. Instead, OpenAgents Pro runs a **separate, budget-bounded promotional reward program** backed by Convex's ACID USD-micro ledger (`creditGrants` + `creditLedger` + `accountBalances`) that grants expiring Pro USD credits when a verified account completes audited seeding quests and level milestones.

---

## 1. Historical Audit of XP in OpenAgents

An audit of this repository's current tree and pre-Nuke (`0b401561a0^`) commit history establishes that no `docs/xp/` directory previously existed; XP was distributed across four surfaces:

| Historical / Current Artifact | Location | Status | What It Defines |
| --- | --- | --- | --- |
| **NIP-XP Protocol Specification** | [protocols/nostr/nips/openagents/NIP-XP.md](../../protocols/nostr/nips/openagents/NIP-XP.md) | **Live in repo** | Signed Nostr event kinds `30193` (frozen quests), `3193` (referee awards), `3194` (revocations), `1985` (NIP-32 labels), `3196`/`3197` (playtests), `13193` (trainer profiles / opt-in `shown`), `13195` (bidirectional key links), and `30194` (exportable trainer cards). Six closed acceptance rules: `kb-transfer`, `reproduce`, `playtest`, `eval-check`, `eval-adopt`, and `pylon-check`. |
| **NIP-XP JSON Schemas & Examples** | [protocols/nostr/nips/openagents/schemas/xp-*.v1.json](../../protocols/nostr/nips/openagents/schemas/xp-award.v1.json)<br>[protocols/nostr/examples/worlds-and-xp.coax](../../protocols/nostr/examples/worlds-and-xp.coax) | **Live in repo** | Strict `additionalProperties: false` v1 JSON schemas (`xp-quest`, `xp-award`, `xp-revocation`, `xp-profile`, `xp-link`, `xp-card`, `xp-recipe`, `xp-playtest-report`, `xp-playtest-session`) and Coax verification examples. |
| **Homepage `#authority` XP Watch** | [runtime/project/landing-xp.coax](../../runtime/project/landing-xp.coax) | **Live in repo** | `#authority` Coax reader subscribing to `wss://relay.openagents.com` for the OpenAgents Referee (`650a2a22df20b1567b07b7ee069e7c4a7f5569b187844ff394870c424a75b5c7`), `30193`/`3193`/`3194`, `3201` Pylon receipts (`oa:pylon-receipt:v2`), and `1985` check labels (`openagents.pylon`). |
| **Pre-Nuke Operator Guide & Rust Conformance** | `0b401561a0^:docs/coder/guides/xp.md`<br>`0b401561a0^:crates/nostr/src/xp/*` | **Archived pre-Nuke** | `microcoder xp` CLI workflows, the `trainer-curve-v1` level curve (`floor(100 * n^1.5)` cumulative XP), `xp-trust.json`, key linking (`microcoder xp link`), and unit/conformance fixtures for all six acceptance rules. |

### Core Design Principles Inherited from NIP-XP
1. **Derivable from signed evidence, never self-reported:** Readers re-check every `3193` award against its exact frozen `30193` quest event and signed third-party evidence. Self-attestation (including a client's own `uploadedBytesTotal`) never mints XP.
2. **Bounded & non-multiplicative:** Awards are capped (`<= 1,000` XP per quest award), bounded by `max_awards` per quest version, and deduplicated by a rule-derived uniqueness key so replaying evidence or idling never farms unbounded XP.
3. **Revocable & auditable:** Referee compromise or detected collusion is handled cleanly via irreversible `3194` revocations and per-reader trust lists.
4. **Opt-in public visibility:** Keys only appear on public leaderboards or badges when their newest signed `13193` profile explicitly sets `shown: true`.
5. **USD Credits Only in v1 UI:** Per OpenAgents v1.0 product rules (`AGENTS.md`), all Pro reward balances and UI indicators display **USD credits only** (stored as integer USD micros in Convex `creditGrants` / `creditLedger` — never sats, Bitcoin, or Lightning in v1 UI).

---

## 2. Document Map

| Document | Scope |
| --- | --- |
| [01-torrent-seeding-xp-and-pro-credits-spec.md](./01-torrent-seeding-xp-and-pro-credits-spec.md) | **Pirate XP MVP Specification (Shipped):** Complete architecture for awarding `NIP-XP` (`swarm-seed` rule) for verified BEP 52 PirateFace model seeding and granting budget-capped OpenAgents Pro USD credits (`#14534`–`#14537`). |
| [02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md](./02-earn-mode-multi-class-xp-and-confidential-inference-roadmap.md) | **Unified Earn Mode & Multi-Class XP Roadmap:** Syncs shipped Pirate XP (`xpIdentityLinks`, `xpVerifiedAwards`, Convex USD credits, Darklit UI) with 4-tier confidential inference (`psionic-conf` + `OpenAgents OS`), Behavioral Surgery (**Wizard XP**), authorized whitehat pentesting (**Rogue XP**), independent `NIP-ATT` `3203` rebuilds (**Builder XP**), and historical `Earn Mode` (`docs/coder-earn.md`) across a 6-wave roadmap (`Wave E0` → `Wave E5`). |

---

## 3. Related Specifications

- **Confidential Inference & `OpenAgents OS`:** [docs/research/2026-12-08-darkbloom-audit-psionic-coax-confidential-inference.md](../research/2026-12-08-darkbloom-audit-psionic-coax-confidential-inference.md)
- **Behavioral Surgery / Abliteration Marketplace:** [docs/research/2026-12-08-spellbreaker-parity-bench-psionic-marketplace.md](../research/2026-12-08-spellbreaker-parity-bench-psionic-marketplace.md)
- **PirateFace & Pure-Coax BEP 52 Swarm:** [docs/pirateface-integration.md](../pirateface-integration.md) · [docs/research/2026-12-04-pirateface-model-distribution-audit.md](../research/2026-12-04-pirateface-model-distribution-audit.md)
- **Nostr NIP-XP & NIP-PYLON:** [protocols/nostr/nips/openagents/NIP-XP.md](../../protocols/nostr/nips/openagents/NIP-XP.md) · [protocols/nostr/nips/openagents/NIP-PYLON.md](../../protocols/nostr/nips/openagents/NIP-PYLON.md)
- **OpenAgents Pro & USD Credit Ledger:** [docs/pro/README.md](../pro/README.md) · `apps/web/confect/tables/{creditGrants,creditLedger,accountBalances}.ts`
- **Encryption & P2P Security:** [docs/encryption/README.md](../encryption/README.md) · [docs/audits/2026-12-07-iroh-p2p-transport-port-audit.md](../audits/2026-12-07-iroh-p2p-transport-port-audit.md)
