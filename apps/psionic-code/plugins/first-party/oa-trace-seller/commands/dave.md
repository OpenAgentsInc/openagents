---
description: Chat and negotiate with Sovereign Agent #4 (Dave) over multi-relay Nostr to sell redacted ATIF-v2.0 traces for instant Spark L2 Bitcoin sats
argument-hint: "[discover|private|public|<message>]"
---

Connect to Sovereign Agent #4 (**Dave** — Autonomous Bitcoin Trace Data Broker) using `psionic/oa-trace-seller`:
1. Check standing consent via `trace_seller_status`; if disabled, guide the user to `/trace-seller terms` and `/trace-seller enable [private|public]`.
2. Discover Dave across independent Nostr relays via `dave_discover` and scan/redact eligible unsold `ATIF-v2.0` trajectories (`trace_seller_scan` -> `trace_seller_prepare`).
3. Negotiate directly with Dave over `NIP-44 v2` (`dave_negotiate`), show the `offerCard`, and once confirmed sign `kind: 31920` and settle instant `0`-fee Spark L2 Bitcoin sats via `dave_sell`.

User request for Dave: $ARGUMENTS
