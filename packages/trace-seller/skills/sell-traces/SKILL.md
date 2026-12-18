---
name: sell-traces
description: Prepare, redact, value, and sell local Psionic Code coding trajectories (ATIF-v2.0) to the OpenAgents Data Broker for instant Bitcoin settlement into the embedded self-custodial Spark wallet (v0.4+ opt-in plugin).
---

# `/sell-traces` — Sell Coding Traces to OpenAgents for Bitcoin (v0.4+)

Use this skill when the user asks to value or sell their coding sessions/traces to OpenAgents, inspect their Trace Seller status, or check/withdraw sats from their embedded Spark wallet.

## Mandatory Safety & Consent Rules

1. **Check plugin enablement & standing consent first:** Call `trace_seller_status`. If `config.enabled` is `false` or `acceptedTermsVersion` is `null`, explain the `2026-12-v1` Trace Purchase Terms (`private` training-only vs. `public` `+25%` `CC-BY-4.0` bonus) and ask the user to enable the plugin (`psionic trace-seller enable --accept-terms 2026-12-v1`). Never fabricate consent.
2. **Inert scan & deterministic redaction before network calls:**
   - Call `trace_seller_scan` to list eligible unsold local trajectories (`>= 4` steps and `>= 2` tool calls).
   - Confirm whether the user wants `visibility: "private"` (default; OpenAgents training/eval only, never published) or `visibility: "public"` (`+25%` payout multiplier; also redistributable under `CC-BY-4.0` with `npub` or `anonymous` attribution).
   - Call `trace_seller_prepare` on the selected files. If the fail-closed secret tripwire rejects a session, report the rule hit and **never** attempt to bypass or strip the tripwire.
3. **Transparent Bitcoin quote before selling:**
   - Call `trace_seller_estimate` with the prepared `stepsDigests` and display the exact `totalPayoutSats`, per-trace breakdown, and visibility grant to the user.
   - Once the user confirms selling (or if they explicitly instructed `"prepare and sell my eligible traces"`), call `trace_seller_sell` with `quoteId`:
     - Creates a `spark_bolt11` invoice in the embedded Breez Spark wallet for `totalPayoutSats`,
     - Automatically signs `TraceSaleAgreementV1` (`kind: 31920`) with the agent's `NIP-06` (`m/44'/1237'/0'/0/0`) key bound to the user's accepted `termsSha256`,
     - Uploads the redacted `ATIF-v2.0` traces and verifies instant satoshi settlement (`paymentPreimage`).
4. **Outbound withdrawals always require explicit confirmation:** Never call `spark_wallet_withdraw` unless the user explicitly provided the destination address/invoice and confirmed the withdrawal amount in sats.
