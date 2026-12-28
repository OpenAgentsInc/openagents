---
name: issue-closer
description: Run a budgeted multi-worktree GitHub issue closing sprint with disjoint file-ownership waves and fail-closed verification receipts.
usage: "--budget <usd> --profile <frugal|balanced|max-speed>"
---

Call `issue_plan_dag` first to filter owner-blocked issues and build collision-free `../oa-ic-<issue>` waves bound to `RunBudgetLedger`. Before any `gh issue close`, call `issue_verify_closure_gate` with 100% of acceptance checkboxes and exact command + output receipts.
