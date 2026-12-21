---
name: sell-traces
description: Prepare, redact, negotiate with Sovereign Agent #4 (Dave) over multi-relay Nostr (or HTTP Data Broker), and sell local Psionic Code coding trajectories (ATIF-v2.0) for instant zero-fee Bitcoin sats over Spark L2 into /wallet (v0.5+ opt-in plugin).
---

# `/dave`, `/broker` & `/sell-traces` — Sell Coding Traces for Bitcoin (v0.5+)

Use this skill when the user asks to chat/negotiate with **Dave** (Sovereign Agent #4 — Autonomous Bitcoin Trace Data Broker), value or sell their coding trajectories (`ATIF-v2.0`), inspect Trace Seller status, or check/withdraw sats from their Spark wallet.

## Mandatory Safety & Consent Rules

1. **Check plugin enablement & standing consent first:** Call `trace_seller_status`. If `config.enabled` is `false` or `acceptedTermsVersion` is `null`, explain the `2026-12-v1` Trace Purchase Terms (`private` training-only vs. `public` `+25%` `CC-BY-4.0` bonus) and ask the user to run `/trace-seller enable [private|public]`. Never fabricate consent.
2. **Inert scan & fail-closed redaction before network calls:**
   - Call `trace_seller_scan` to list eligible unsold local trajectories (`>= 4` steps and `>= 2` tool calls).
   - Call `trace_seller_prepare` with `visibility: "private"` or `"public"`. If the fail-closed `atifTraceTripwire` rejects a session, report the rule hit and **never** attempt to bypass the tripwire.
3. **Sovereign Agent #4 ("Dave") Multi-Relay Nostr Negotiation (Preferred `/dave` & `/broker` Flow):**
   - Call `dave_discover` to inspect Dave's `NIP-SOV` `npub`, verified 2-of-3 FROST Spark treasury balance, `NIP-65` relays, and active trace demand tags.
   - Call `dave_negotiate` with `stepsDigests` and a crisp `sellerMessage` describing the trajectories; show the returned `offerCard` to the user.
   - Once confirmed (or when explicitly asked to sell), call `dave_sell` with `quoteId` to sign `openagents.trace-sale-agreement.v1` (`kind: 31920`, `rail: "spark_l2"`) with the shared macOS Keychain BIP-39 `npub` and receive instant, `0`-fee Bitcoin sats over Spark L2 straight into `/wallet`!
4. **HTTP Data Broker Fallback (`trace_seller_estimate` -> `trace_seller_sell`):** Remains supported for BOLT11 invoice settlement against `openagents.com/api/v1/data-broker`.
5. **Outbound withdrawals always require explicit confirmation:** Never call `spark_wallet_withdraw` unless the user explicitly provided the destination and confirmed the amount in sats.
