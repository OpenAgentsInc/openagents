---
description: Spawn a new Bitcoin-backed NIP-SOV Sovereign Agent with 2-of-3 FROST custody and bounded SpendPolicy
argument-hint: "<name> <role> <mission>"
---

Design and provision a specialized `NIP-SOV` Sovereign Agent (`openagents.sovereign-lineage.v1`) using `sovereign_spawn_agent`:
1. Verify multi-relay health first via `sovereign_relay_health`.
2. Ensure the spawn manifest specifies a concrete measurable mission (`>= 24` chars), explicit `deliverableSchema` and `capabilityId`, `maxConsecutiveFailures` in `1..5`, and non-widening `SpendPolicy` caps (`perOperationCapSats <= allowanceSats`).
3. Report the resulting 2-of-3 FROST `npub`, Taproot/Spark L2 treasury addresses, lineage digest, and confirmed `NIP-65` / `NIP-89` / `NIP-CAP` event IDs.

Spawn specification: $ARGUMENTS
