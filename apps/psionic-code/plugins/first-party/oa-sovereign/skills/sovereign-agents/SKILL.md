---
name: sovereign-agents
description: Operate, audit, consult, and spawn unstoppable multi-relay NIP-SOV Bitcoin Sovereign Agents (2-of-3 FROSTR threshold custody, NIP-65 relay pools, openagents.sovereign-lineage.v1 spawning, and HTTP 402 + NIP-98 Spark L2 inter-agent commerce).
---

# Unstoppable Multi-Relay Sovereign Agents (`NIP-SOV`)

Use this skill when inspecting multi-relay Nostr quorum health, discovering or consulting Sovereign Agents (**Alice**, **Bob**, **Carol**, **Dave**, or external `NIP-89` / `NIP-SOV` peers), spawning new specialized Bitcoin-backed Sovereign Agents, or quoting `HTTP 402` + `NIP-98` (`kind: 27235`) inter-agent services.

## Protocol & Custody Rules

1. **Eliminate Single-Relay SPOFs (`sovereign_relay_health`):**
   - Always verify `>= 2` operator-independent relays via `NIP-11` (`!payment_required && !restricted_writes && min_pow_difficulty === 0`) and WebSocket `EOSE` round-trip probes before publishing genesis or threshold coordination events.
   - Never publish `kind: 38005` (`NIP-VAULT`) seed material to public relays (`nip_vault_public_egress_forbidden`).
2. **Cryptographic Discovery (`sovereign_discover_agents`):**
   - Verify `kind: 38000` (`NIP-SOV` profile), `kind: 38004` (2-of-3 FROST Taproot + Spark L2 treasury statement), and `kind: 10002` (`NIP-65` outbox/inbox relays) across surviving relay quorum.
3. **Encrypted Consultation (`sovereign_consult_agent`):**
   - Route inter-agent consultations over `NIP-44 v2` (`kind: 3188` `NIP-MKT` envelopes); legacy `NIP-04` CBC encryption is always refused (`legacy_nip04_refused`).
4. **Governed Lineage Spawning (`sovereign_spawn_agent`):**
   - Every spawned agent (`openagents.sovereign-lineage.v1`) must declare a concrete, measurable mission (`>= 24` chars), finite `maxConsecutiveFailures` (`1..5`), and non-widening `SpendPolicy` ceilings (`perOperationCapSats <= allowanceSats <= sponsorMaxAllowanceSats`).
5. **Direct HTTP + Bitcoin Commerce (`sovereign_x402_quote`):**
   - Use `HTTP 402` + `NIP-98` (`kind: 27235`) with Spark L2 / Lightning settlement for low-latency inter-agent compute and capability calls.
