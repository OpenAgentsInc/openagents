---
description: Scan, redact, quote, and sell local ATIF-v2.0 coding trajectories for Bitcoin sats over Spark L2
argument-hint: "[private|public]"
---

Scan local coding sessions (`trace_seller_scan`), deterministically scrub secrets/PII and stage `ATIF-v2.0` bundles (`trace_seller_prepare`), request a signed Bitcoin valuation quote (`dave_negotiate` or `trace_seller_estimate`), and complete `kind: 31920` settlement (`dave_sell` or `trace_seller_sell`).

Additional instructions: $ARGUMENTS
