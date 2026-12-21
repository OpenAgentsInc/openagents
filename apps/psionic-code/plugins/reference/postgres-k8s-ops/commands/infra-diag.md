---
description: Run read-only PostgreSQL EXPLAIN plans and Kubernetes workload triage via secretless shims
argument-hint: "<sql | namespace/resource>"
---

Analyze PostgreSQL performance via `pg_diagnose_query`, inspect Kubernetes pods/events via `k8s_pod_triage`, and stage reversible runbooks via `infra_remediation_plan`.

Diagnostics target: $ARGUMENTS
