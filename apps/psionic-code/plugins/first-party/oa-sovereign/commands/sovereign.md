---
description: Inspect multi-relay NIP-SOV Sovereign Agent health, discover Alice/Bob/Carol/Dave, or run sovereign operations
argument-hint: "[health|discover|consult|spawn|x402] [args]"
---

Run the requested Sovereign Agent (`NIP-SOV`) multi-relay workflow using `psionic/oa-sovereign` tools:
1. Check multi-relay `NIP-11` + `EOSE` quorum health via `sovereign_relay_health` when diagnosing relay reachability.
2. Discover and verify active `NIP-SOV` Sovereign Agents (`kind: 38000`, `kind: 38004` 2-of-3 FROST Spark treasury, `kind: 10002` `NIP-65` relays) via `sovereign_discover_agents`.
3. For consultation, spawning, or `HTTP 402` + `NIP-98` quotes, invoke `sovereign_consult_agent`, `sovereign_spawn_agent`, or `sovereign_x402_quote` with bounded `SpendPolicy` guardrails.

Operator request: $ARGUMENTS
