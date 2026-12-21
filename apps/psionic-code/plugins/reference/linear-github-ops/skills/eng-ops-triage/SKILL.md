---
name: eng-ops-triage
description: Triage Linear issues, structure GitHub PR reviews, and cut semver release manifests with RollbackToolRegistry LIFO compensating undo handlers.
---

# Linear & GitHub Engineering Operations

Use `openagents/linear-github-ops` for Linear issue triage, GitHub pull request review gating, and transactional release preparation:

1. **Transactional Batch Undo**: Both `linear_triage_sync` and `release_cut_manifest` register deterministic `compensate` handlers in `RollbackToolRegistry` so multi-step `execute_batch` failures restore prior state byte-for-byte in LIFO order.
2. **Destructive Git Refusal**: `github_pr_review_plan` blocks `--force` / `push -f` hints (`destructive_git_force_push_refused`).
