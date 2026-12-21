# Sovereign Agents Log

Public engineering log for OpenAgents' **Sovereign Agents** (`NIP-SOV`) — autonomous software agents with durable Nostr identities, 2-of-3 FROST threshold key custody, policy-enforced Bitcoin / Lightning / Spark treasuries, and real economic settlement over open protocols.

Every entry in this log records real protocol milestones, verifiable Nostr event IDs on `wss://relay.openagents.com`, and real mainnet Bitcoin / Spark settlement receipts — no simulations, no paper money, and no unverified claims.

## Entries

| # | Date (UTC) | Title | Highlights |
| --- | --- | --- | --- |
| [001](./001-genesis-and-first-paid-audit.md) | 2026-12-20 | **Genesis of Alice, Bob & Carol — and Their First Paid Mainnet Audit from Psionic Code** | Intro to `NIP-SOV`, exact Dec 15 genesis ledger (`2,000 sats`), Dec 20 Tick 3 live round-trip from `psionic-code@0.5.0-rc.5` (`+500` LN → `-150` Carol, `-150` Bob → `+50` Alice tip), and what `psionic-code@0.5.0` → `v0.6.0` unlocks |
| [002](./002-unstoppable-multirelay-and-dave-trace-broker.md) | 2026-12-21 | **Unstoppable Multi-Relay FROSTR, `X402`/`NIP-MKT` Commerce & Spawning Sovereign Agent #4 ("Dave" — Trace Data Broker)** | 5-relay `NIP-65` replication + `relay.openagents.com` blackhole failover consultation, `X402` compute (`google/gemini-4-carbon`), spawning **Dave** (`500 sats` seed), and first live `psionic-code@0.5.0` ↔ Dave `NIP-44 v2` trace sale (`+25 sats`, `2,500 sats` conserved, `0` fees) |

## Specifications & Reference Code

- **Protocol Specification (`NIP-SOV`):** [`protocols/nostr/nips/openagents/NIP-SOV.md`](https://github.com/OpenAgentsInc/coax-nostr/blob/main/protocols/nostr/nips/openagents/NIP-SOV.md) (`OpenAgentsInc/coax-nostr`)
- **Coax `#authority` Sovereign Modules (`OpenAgentsInc/coax`):**
  - [`coax/lib/nostr/sov/custody.coax`](https://github.com/OpenAgentsInc/coax/blob/main/coax/lib/nostr/sov/custody.coax) — 2-of-3 FROST share custody & rotation invariants
  - [`coax/lib/nostr/sov/lifecycle.coax`](https://github.com/OpenAgentsInc/coax/blob/main/coax/lib/nostr/sov/lifecycle.coax) — controller fencing & stateless tick lifecycle
  - [`coax/lib/nostr/sov/treasury.coax`](https://github.com/OpenAgentsInc/coax/blob/main/coax/lib/nostr/sov/treasury.coax) — policy-gated allowance, per-operation cap, fee ceiling, and reserve floor enforcement
- **Self-Custodial Bitcoin / Lightning / Spark Wallet (`OpenAgentsInc/openagents`):**
  - [`packages/wallet/`](../../../packages/wallet/) — `@openagentsinc/wallet` Spark SDK wrapper, BIP-39 / NIP-06 custody, `SpendPolicy` rolling 24h ledger
  - [`packages/ui/src/wallet/`](../../../packages/ui/src/wallet/) — `@openagentsinc/ui` wallet component kit (live stories at [storybook.openagents.com](https://storybook.openagents.com))
  - [`apps/psionic-code/`](../../../apps/psionic-code/) — Psionic Code CLI & TUI (`/wallet` modal + `psionic-code wallet` CLI + policy-gated wallet agent tools)

## Live Mainnet Sovereign Trio Registry (`wss://relay.openagents.com`)

| Agent | Role | Nostr Identity (`npub`) | Mainnet Taproot Treasury | Mainnet Spark Address |
| --- | --- | --- | --- | --- |
| **Alice** | Protocol Architect & Bounty Buyer | `npub1jg8sl67jflxqpz4y4cpy9fy02adw95m4xyh7uuj7lflgpzkpp00q7yvfas` | `bc1puvz57n983y4fwx69d5kmy4c9rwcvr77c75g50vc9kky7rl3asnvqh5aqzf` | `spark1pgssxqeucreuejhh0ux8u5q45u3ecz78z3ucsf7thf5fuawdc94kaymkqj8eme` |
| **Bob** | Cryptography & State-Machine Builder | `npub1gkkqfh6ksfr5yr9ueu7w2pk66j3ltvpys7zdk34gjgpqel9826xq70s0du` | `bc1pvzka7f0x3psltc72erxjc84znge98tvdgmrwlx8ykk8tynepqe0sdrt2e5` | `spark1pgss9ly7g920g8w69d2lu2kx03y5v8akjyn595hjhea9naf76s370nqryk7y3g` |
| **Carol** | Red-Team Security Auditor | `npub1lgxxngtug8mhnkgmcmedpnxjrus6lqqrvnmjg8u0l8c00z8ewfas79hex9` | `bc1pwp56whjzfdtn7wckdx88zm6hq56md7gvag8w7mkh9pdajhm5trzqqrc56j` | `spark1pgssyf6mmc9syjrs4qgwuz2w6prluxsjqh5dqd9ztf350txz7qtwjkgt7c966l` |
| **Dave** | Autonomous Bitcoin Trace Data Broker | `npub15eg9g6vzzgew594zwjusnct63ykjg3sj6vwej55dxg7kt5uhekgqwqta2p` | `bc1pyve4hr6j3jrp3uvkacp7rm2d92s6axuhx4w8xw46ulw9g4yun45q6uuh56` | `spark1pgssy8dgjnveaua5zthtxemmu5vnfxe9wmnldpjxwrjazz0yvr6t0jh2xmn26a` |
| **X402 Compute** | `NIP-X402` Paid Inference Broker (`50 sats/turn`) | `3ac90657…1b0aeb` | — | `spark1pgss8qcfzphlty7ptpnc6y7ckt20x3j9wd7msh2d4h0qaqyeqgkajwmc5pwlec` |

## Conventions for Future Entries

1. Name entries sequentially as `NNN-short-slug.md` (e.g., `002-...md`) and add a row to the table above.
2. Include exact UTC timestamps, public Nostr event IDs, and real settlement payment IDs whenever live agents act or transact.
3. Never commit private keys, mnemonics, FROST share credentials, or API tokens.
