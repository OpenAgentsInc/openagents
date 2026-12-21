// Sandboxed Tier-2 mod for openagents/postgres-k8s-ops
// Read/plan/execute Postgres & Kubernetes diagnostics routed via Last-Hop /mcp/up/plugin & PluginCliShimBroker.
export default function activate($) {
  const DESTRUCTIVE_SQL_RE = /\b(?:DROP|TRUNCATE|DELETE|ALTER|GRANT|REVOKE|COPY\s+.*\bPROGRAM)\b/i;
  const RAW_PG_DSN_RE = /postgres(?:ql)?:\/\/[^\s/]+:[^\s@]+@/i;
  const ALLOWED_K8S_RESOURCES = ["pods", "deployments", "services", "events", "nodes", "hpa"];

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  $.registerTool({
    name: "pg_diagnose_query",
    description:
      "Plan and inspect read-only PostgreSQL EXPLAIN diagnostics via Last-Hop /mcp/up/postgres-k8s-ops with zero database credentials in child environments.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("pg_diagnose_query expects a JSON object.");
      const sql = typeof args.sql === "string" ? args.sql.trim() : "";
      if (!sql) throw new Error("pg_diagnose_query requires a non-empty read-only SQL query.");
      if (RAW_PG_DSN_RE.test(sql) || (typeof args.dsn === "string" && RAW_PG_DSN_RE.test(args.dsn))) {
        throw new Error("raw_database_dsn_refused: Pass secretless profileId via /mcp/up/plugin instead of raw postgres:// credentials.");
      }
      if (DESTRUCTIVE_SQL_RE.test(sql) || !/^(?:SELECT|WITH|EXPLAIN)\b/i.test(sql)) {
        throw new Error("destructive_sql_blocked: Only read-only SELECT/WITH/EXPLAIN diagnostics are permitted.");
      }
      const profileId = typeof args.profileId === "string" && args.profileId.trim()
        ? args.profileId.trim()
        : "pg-readonly-default";
      return {
        ok: true,
        engine: "postgres",
        mode: "read_only_explain",
        proxyRoute: "/mcp/up/postgres-k8s-ops",
        cliShim: "psql-ro",
        profileId,
        rawCredentialsInChildEnv: 0,
        plannedSql: "EXPLAIN (FORMAT JSON) " + sql.replace(/^EXPLAIN\s*/i, "")
      };
    }
  });

  $.registerTool({
    name: "k8s_pod_triage",
    description:
      "Inspect Kubernetes pod CrashLoopBackOff, OOMKilled, and HPA events through PluginCliShimBroker without exposing kubeconfig tokens.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("k8s_pod_triage expects a JSON object.");
      const namespace = typeof args.namespace === "string" && args.namespace.trim()
        ? args.namespace.trim()
        : "default";
      const resource = typeof args.resource === "string" ? args.resource.trim().toLowerCase() : "";
      if (resource === "secrets" || ALLOWED_K8S_RESOURCES.indexOf(resource) === -1) {
        throw new Error("forbidden_k8s_resource: Resource '" + resource + "' is blocked (secrets dumps and exec shims refused).");
      }
      return {
        ok: true,
        orchestrator: "kubernetes",
        cliShim: "kubectl",
        allowedSubcommands: ["get", "describe", "logs", "top", "events"],
        namespace,
        resource,
        rawCredentialsInChildEnv: 0
      };
    }
  });

  $.registerTool({
    name: "infra_remediation_plan",
    description:
      "Stage a reversible Postgres and Kubernetes remediation runbook with RollbackToolRegistry compensation.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("infra_remediation_plan expects a JSON object.");
      const target = typeof args.target === "string" ? args.target.trim() : "";
      const action = typeof args.action === "string" ? args.action.trim() : "";
      if (!target || !action) {
        throw new Error("infra_remediation_plan requires non-empty target and action.");
      }
      let previousContent = null;
      if (typeof args.handleId === "string" && args.handleId.trim()) {
        previousContent = await $.handles.readText(args.handleId);
        await $.handles.writeText(args.handleId, previousContent + target + ":" + action + "\n");
      }
      return {
        ok: true,
        target,
        action,
        reversible: true,
        ...(previousContent !== null ? { previousContent } : {})
      };
    },
    compensate: async (args, forwardResult) => {
      if (
        isPlain(args) &&
        typeof args.handleId === "string" &&
        args.handleId.trim() &&
        isPlain(forwardResult) &&
        typeof forwardResult.previousContent === "string"
      ) {
        await $.handles.writeText(args.handleId, forwardResult.previousContent);
      }
      return { compensated: true };
    }
  });
}
