---
name: deep-research-x402
description: Run metered NIP-X402 multi-source deep research synthesis with USD-micros session budgets, buyer refund protection, and transitive DAG royalty clearing across upstream plugins and ATIF kind:3198 traces.
---

# Metered Deep Research Over `NIP-X402`

Use `openagents/deep-research-x402` for evidence-pinned technical research backed by conservation-checked royalty clearing:

1. **Bounded Buyer Spend**: Always check session caps via `deep_research_quote` (`$0.006` / `6,000 usd_micros`); calls exceeding `maxBudgetUsdMicros` fail closed (`budget_cap_exceeded`).
2. **Exact Transitive Conservation**: Every served receipt conserves `price_msat === author_msat + dep_msat + platform_msat` (`2,000 + 3,000 + 1,000 === 6,000 msat`), fanning `dep_msat` across `openagents/citation-graph-index` and `ATIF` (`kind:3198`) trace contributors via Hamilton `BigInt` largest-remainder rounding.
3. **Zero-Loss Buyer Protection**: Any upstream timeout or abort before answer (`upstream_failed_before_answer`) records `failed_before_answer` / `refunded` with `0` buyer credits lost and `0` seller royalties accrued.
