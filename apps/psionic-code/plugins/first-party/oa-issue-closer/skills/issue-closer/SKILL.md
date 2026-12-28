---
name: issue-closer
description: Budgeted multi-worktree epic closer on Zeratul with RunBudgetLedger conservation, disjoint ../oa-ic-<issue> worktrees, coexistence-lock filtering, and fail-closed acceptance-box verification.
---

# Budgeted Multi-Worktree Issue Closer (`issue_plan_dag`, `issue_verify_closure_gate`)

Use `psionic/oa-issue-closer` to close batches of GitHub issues safely within an explicit published-GA USD budget:

1. **Plan Disjoint Waves (`issue_plan_dag`)**: Filters out `NEEDS_OWNER.md` / `status:blocked` items and files under active coexistence locks (e.g., Ironwood TPU plans or prod TEE locks), assigns isolated `../oa-ic-<issue>` worktrees, and partitions issues into collision-free parallel waves by touched file prefixes.
2. **Monotonic `RunBudgetLedger`**: Reserves per-issue leases (`70%` warn / `85%` auto-swap `max-speed -> frugal` / `100%` hard stop). Reuses `oa.zealot.route-agy.v2` + `$0` `ReAnchor` profiles first (never trains bespoke weights below `500` verified traces).
3. **Fail-Closed Closure Gate (`issue_verify_closure_gate`)**: Blocks `gh issue close` unless **100%** of acceptance checkboxes carry non-empty real command + observed output receipts and `prepush --replay HEAD` passed.
