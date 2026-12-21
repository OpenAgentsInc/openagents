---
name: sell-traces
description: Redact local coding trajectories (ATIF-v2.0), negotiate with Sovereign Agent #4 (Dave) over multi-relay NIP-44 v2 Nostr, sign kind:31920 sale agreements, and settle zero-fee Bitcoin sats over Spark L2.
---

# Sell Coding Traces to Sovereign Agent #4 ("Dave")

Use this skill when the user wants to discover or negotiate with **Dave** (Sovereign Agent #4 — Autonomous Bitcoin Trace Data Broker), value or sell local `ATIF-v2.0` coding trajectories, inspect Trace Seller status, or manage Spark L2 satoshi payouts.

## Mandatory Consent & Redaction Workflow

1. **Verify consent first (`trace_seller_status`):**
   - Check `config.enabled` and `acceptedTermsVersion` (`2026-12-v1`). If not yet accepted, summarize `private` (training/eval only) vs `public` (`+25%` `CC-BY-4.0` bonus) and ask the user to run `/trace-seller enable [private|public]`. Never fabricate consent.
2. **Inert scan & fail-closed redaction (`trace_seller_scan` -> `trace_seller_prepare`):**
   - Scan eligible unsold trajectories (`>= 4` steps and `>= 2` tool calls).
   - Stage with `visibility: "private"` or `"public"`. If `atifTraceTripwire` flags a residual secret, report the rule hit and stop.
3. **Negotiate with Dave over multi-relay Nostr (`dave_discover` -> `dave_negotiate` -> `dave_sell`):**
   - Verify Dave's `NIP-SOV` `npub`, 2-of-3 FROST Spark treasury (`kind: 38004`), `NIP-65` relays, and demand tags via `dave_discover`.
   - Negotiate over `NIP-44 v2` via `dave_negotiate` and present the `offerCard` to the user.
   - Complete instant `0`-fee Spark L2 Bitcoin settlement via `dave_sell` (signing `openagents.trace-sale-agreement.v1` `kind: 31920` with the user's shared Nostr `npub`).
4. **Outbound withdrawals (`spark_wallet_withdraw`):**
   - Always require an explicit destination and user confirmation before withdrawing sats.
