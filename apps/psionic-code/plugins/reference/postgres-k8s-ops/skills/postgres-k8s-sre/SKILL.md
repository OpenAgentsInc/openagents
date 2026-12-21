---
name: postgres-k8s-sre
description: Diagnose PostgreSQL query plans and Kubernetes cluster incidents via Last-Hop /mcp/up/plugin secret injection and PluginCliShimBroker with zero credentials in child environments.
---

# Secretless Postgres & Kubernetes Diagnostics

Use `openagents/postgres-k8s-ops` for database query-plan analysis and Kubernetes workload triage:

1. **Read-Only SQL Fence**: `pg_diagnose_query` enforces `SELECT | WITH | EXPLAIN` and rejects `DROP`, `TRUNCATE`, `DELETE`, `ALTER`, and embedded `postgres://user:pass@` DSNs.
2. **Scoped `PluginCliShimBroker`**: `k8s_pod_triage` restricts `kubectl` shims to read-only inspection subcommands and blocks `secrets` resource dumps (`forbidden_k8s_resource`).
