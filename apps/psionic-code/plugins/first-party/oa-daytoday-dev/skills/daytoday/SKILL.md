---
name: daytoday
description: Day-to-Day Zeratul hybrid engineering mode with $0 ReAnchor profiles (Frugal, Balanced, Max-Speed) over oa.zealot.route-agy.v2 and RunBudgetLedger published-GA cost accounting.
---

# Day-to-Day Zeratul Dev Mode (`daytoday_status`, `daytoday_set_profile`)

Use `psionic/oa-daytoday-dev` to steer Zeratul's hybrid System-1 to System-2 routing for daily engineering:

1. **Profiles (`frugal` | `balanced` | `max-speed`)**:
   - `frugal`: stays local (`PQ4A` / `Zealot` / `Tassadar`, `$0.00`) unless `P(S2) >= 0.78` or stagnation fires.
   - `balanced` (default): local `$0` for fast tasks, `1-2` local S1 pre-survey steps then `Neon (high)` for multi-file forensics/audits, and `Carbon (high)` for coupled Coax/TS epics.
   - `max-speed`: aggressive Round-0/1 escalation to `Neon`/`Carbon (high)` inside the active `RunBudgetLedger` cap, auto-swapping to `frugal` at `85%` spend.
2. **Published GA Pricing Only**: Every estimate and live cost chip strictly uses published vendor GA On-Demand list rates (`Neon $3/$0.15/$15`, `Carbon $4/$0.20/$20`, `Helium $1.50/$0.075/$7.50` per `1M`; local `$0.00`).
3. **Slash Command**: `/daytoday [on|off|profile <frugal|balanced|max-speed>|budget <usd>|status]`.
