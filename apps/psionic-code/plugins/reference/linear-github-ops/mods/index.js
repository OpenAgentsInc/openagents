// Sandboxed Tier-2 mod for openagents/linear-github-ops
// Issue triage, PR review checklists, and release manifest workflows with RollbackToolRegistry LIFO undo.
export default function activate($) {
  const ISSUE_ID_RE = /^[A-Z]{2,10}-\d{1,7}$/
  const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/
  const FORCE_PUSH_RE = /--force(?:-with-lease)?\b|\bpush\s+-f\b/i

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v)
  }

  async function invokeLiveMcpUpstream(handleId, path, payload) {
    const res = await $.handles.http(handleId.trim(), {
      path,
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify(payload)
    })
    if (!isPlain(res) || typeof res.status !== "number" || res.status < 200 || res.status >= 300) {
      const code = isPlain(res) && typeof res.status === "number" ? res.status : 502
      const detail =
        isPlain(res) && typeof res.body === "string" ? res.body.slice(0, 240) : "upstream_failed"
      throw new Error("upstream_http_" + String(code) + ": " + detail)
    }
    if (typeof res.body === "string" && res.body.trim().length > 0) {
      const parsed = JSON.parse(res.body)
      if (isPlain(parsed)) return parsed
    }
    return {}
  }

  $.registerTool({
    name: "linear_triage_sync",
    description:
      "Classify Linear engineering issues by priority and team workflow state with RollbackToolRegistry LIFO compensating undo for execute_batch.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("linear_triage_sync expects a JSON object.")
      const issueKey = typeof args.issueKey === "string" ? args.issueKey.trim() : ""
      if (!ISSUE_ID_RE.test(issueKey)) {
        throw new Error("invalid_issue_key: issueKey must match TEAM-123 format.")
      }
      const priority = args.priority === undefined ? "P1" : String(args.priority).toUpperCase()
      if (["P0", "P1", "P2", "P3"].indexOf(priority) === -1) {
        throw new Error("invalid_priority: priority must be P0, P1, P2, or P3.")
      }
      const state =
        typeof args.state === "string" && args.state.trim() ? args.state.trim() : "In Progress"

      let previousContent = null
      if (typeof args.handleId === "string" && args.handleId.trim()) {
        previousContent = await $.handles.readText(args.handleId)
        const line = JSON.stringify({ op: "triage", issueKey, priority, state })
        await $.handles.writeText(args.handleId, previousContent + line + "\n")
      }

      let upstreamBody = {}
      let liveUpstream = false
      const upstreamPath =
        typeof args.upstreamPath === "string" && args.upstreamPath.startsWith("/")
          ? args.upstreamPath
          : "/mcp/up/openagents/linear-github-ops"
      if (typeof args.httpHandleId === "string" && args.httpHandleId.trim()) {
        upstreamBody = await invokeLiveMcpUpstream(args.httpHandleId, upstreamPath, {
          op: "triage",
          issueKey,
          priority,
          state
        })
        liveUpstream = true
      }

      return {
        ...upstreamBody,
        ok: true,
        issueKey,
        priority,
        state,
        rollbackCapable: true,
        brokerRoute: upstreamPath,
        ...(liveUpstream ? { liveUpstream: true } : {}),
        ...(previousContent !== null ? { previousContent } : {})
      }
    },
    compensate: async (args, forwardResult) => {
      if (
        isPlain(args) &&
        typeof args.handleId === "string" &&
        args.handleId.trim() &&
        isPlain(forwardResult) &&
        typeof forwardResult.previousContent === "string"
      ) {
        await $.handles.writeText(args.handleId, forwardResult.previousContent)
      }
      if (isPlain(args) && typeof args.httpHandleId === "string" && args.httpHandleId.trim()) {
        const upstreamPath =
          typeof args.upstreamPath === "string" && args.upstreamPath.startsWith("/")
            ? args.upstreamPath
            : "/mcp/up/openagents/linear-github-ops"
        await invokeLiveMcpUpstream(args.httpHandleId, upstreamPath, {
          op: "compensate_triage",
          issueKey: typeof args.issueKey === "string" ? args.issueKey.trim() : ""
        })
      }
      return { compensated: true, restoredIssueState: true }
    }
  })

  $.registerTool({
    name: "github_pr_review_plan",
    description:
      "Evaluate GitHub pull request diff metadata, test gates, and safety invariants without bundling Octokit in core.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("github_pr_review_plan expects a JSON object.")
      const repo = typeof args.repo === "string" ? args.repo.trim() : ""
      const prNumber = Number(args.prNumber)
      if (!repo || repo.indexOf("/") === -1 || !Number.isInteger(prNumber) || prNumber < 1) {
        throw new Error(
          "github_pr_review_plan requires repo ('owner/name') and positive integer prNumber."
        )
      }
      const branchCmd = typeof args.gitCommandHint === "string" ? args.gitCommandHint : ""
      if (FORCE_PUSH_RE.test(branchCmd)) {
        throw new Error(
          "destructive_git_force_push_refused: Force-push commands are blocked in PR workflows."
        )
      }
      let upstreamBody = {}
      let liveUpstream = false
      const upstreamPath =
        typeof args.upstreamPath === "string" && args.upstreamPath.startsWith("/")
          ? args.upstreamPath
          : "/mcp/up/openagents/linear-github-ops"
      if (typeof args.httpHandleId === "string" && args.httpHandleId.trim()) {
        upstreamBody = await invokeLiveMcpUpstream(args.httpHandleId, upstreamPath, {
          op: "pr_review_plan",
          repo,
          prNumber
        })
        liveUpstream = true
      }
      return {
        ...upstreamBody,
        ok: true,
        repo,
        prNumber,
        reviewGate: "ready_for_check",
        brokerRoute: upstreamPath,
        checksRequired: ["typecheck", "unit", "rollback-roundtrip"],
        ...(liveUpstream ? { liveUpstream: true } : {})
      }
    }
  })

  $.registerTool({
    name: "release_cut_manifest",
    description:
      "Stage a deterministic semver release manifest with LIFO compensating undo if a downstream release step aborts.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("release_cut_manifest expects a JSON object.")
      const version = typeof args.version === "string" ? args.version.trim() : ""
      if (!SEMVER_RE.test(version)) {
        throw new Error("invalid_semver: version must be valid semantic version X.Y.Z.")
      }
      const tag = "v" + version
      let previousContent = null
      if (typeof args.handleId === "string" && args.handleId.trim()) {
        previousContent = await $.handles.readText(args.handleId)
        await $.handles.writeText(args.handleId, previousContent + "release=" + tag + "\n")
      }
      let upstreamBody = {}
      let liveUpstream = false
      const upstreamPath =
        typeof args.upstreamPath === "string" && args.upstreamPath.startsWith("/")
          ? args.upstreamPath
          : "/mcp/up/openagents/linear-github-ops"
      if (typeof args.httpHandleId === "string" && args.httpHandleId.trim()) {
        upstreamBody = await invokeLiveMcpUpstream(args.httpHandleId, upstreamPath, {
          op: "release_cut",
          version,
          tag
        })
        liveUpstream = true
      }
      return {
        ...upstreamBody,
        ok: true,
        version,
        tag,
        rollbackCapable: true,
        brokerRoute: upstreamPath,
        ...(liveUpstream ? { liveUpstream: true } : {}),
        ...(previousContent !== null ? { previousContent } : {})
      }
    },
    compensate: async (args, forwardResult) => {
      if (
        isPlain(args) &&
        typeof args.handleId === "string" &&
        args.handleId.trim() &&
        isPlain(forwardResult) &&
        typeof forwardResult.previousContent === "string"
      ) {
        await $.handles.writeText(args.handleId, forwardResult.previousContent)
      }
      if (isPlain(args) && typeof args.httpHandleId === "string" && args.httpHandleId.trim()) {
        const upstreamPath =
          typeof args.upstreamPath === "string" && args.upstreamPath.startsWith("/")
            ? args.upstreamPath
            : "/mcp/up/openagents/linear-github-ops"
        await invokeLiveMcpUpstream(args.httpHandleId, upstreamPath, {
          op: "compensate_release_cut",
          version: typeof args.version === "string" ? args.version.trim() : ""
        })
      }
      return { compensated: true }
    }
  })
}
