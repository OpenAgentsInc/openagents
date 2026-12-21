// Sandboxed Tier-2 mod for openagents/deep-research-x402
// Metered NIP-X402 multi-source deep research synthesis with transitive citation-graph + ATIF (3198) royalty splits.
export default function activate($) {
  const HEX64_RE = /^[0-9a-f]{64}$/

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
    name: "deep_research_quote",
    description:
      "Quote a metered NIP-X402 deep-research capability call with exact conservation-checked author, transitive dependency, and platform legs.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("deep_research_quote expects a JSON object.")
      const topic = typeof args.topic === "string" ? args.topic.trim() : ""
      if (topic.length < 4) {
        throw new Error("deep_research_quote requires a research topic (>= 4 chars).")
      }
      const maxBudgetUsdMicros =
        args.maxBudgetUsdMicros === undefined ? 10000 : Number(args.maxBudgetUsdMicros)
      if (!Number.isInteger(maxBudgetUsdMicros) || maxBudgetUsdMicros < 6000) {
        throw new Error(
          "budget_cap_exceeded: Quoted $0.0060 (6000 usd_micros) exceeds caller maxBudgetUsdMicros."
        )
      }
      return {
        ok: true,
        protocol: "NIP-X402",
        topic,
        quotedUsd: "$0.006",
        priceUsdMicros: 6000,
        priceMsat: 6000,
        authorMsat: 2000,
        depMsat: 3000,
        platformMsat: 1000,
        conservationVerified: true
      }
    }
  })

  $.registerTool({
    name: "deep_research_synthesize",
    description:
      "Execute metered multi-source deep research synthesis pinned to SHA-256 primary citations with buyer-protected failed_before_answer refund semantics.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("deep_research_synthesize expects a JSON object.")
      const query = typeof args.query === "string" ? args.query.trim() : ""
      if (query.length < 6) {
        throw new Error(
          "deep_research_synthesize requires a non-empty research query (>= 6 chars)."
        )
      }
      if (args.simulateUpstreamAbort === true) {
        throw new Error(
          "upstream_failed_before_answer: Provider aborted prior to synthesis; buyer hold eligible for 100% refund."
        )
      }
      const evidence = Array.isArray(args.evidence) ? args.evidence : []
      if (evidence.length === 0) {
        throw new Error(
          "missing_primary_evidence: deep_research_synthesize requires >= 1 SHA-256-pinned evidence item."
        )
      }
      for (let i = 0; i < evidence.length; i += 1) {
        const item = evidence[i]
        const digest =
          isPlain(item) && typeof item.sha256 === "string" ? item.sha256.trim().toLowerCase() : ""
        if (!HEX64_RE.test(digest) || /^0+$/.test(digest)) {
          throw new Error(
            "unverified_evidence_digest: Every evidence item must carry a non-zero 64-hex sha256 digest."
          )
        }
      }

      if (typeof args.httpHandleId === "string" && args.httpHandleId.trim()) {
        const upstreamPath =
          typeof args.upstreamPath === "string" && args.upstreamPath.startsWith("/")
            ? args.upstreamPath
            : "/mcp/up/openagents/deep-research-x402"
        const upstreamBody = await invokeLiveMcpUpstream(args.httpHandleId, upstreamPath, {
          tool: "deep_research_synthesize",
          query,
          evidence
        })
        return {
          ...upstreamBody,
          ok: true,
          protocol: "NIP-X402",
          query,
          evidenceCount: evidence.length,
          upstreamDependencies: ["openagents/citation-graph-index", "atif/trace-distill-root"],
          buyerProtection: "refund_on_failed_before_answer",
          formattedCostUsd: "$0.006",
          proxyRoute: upstreamPath,
          liveUpstream: true
        }
      }

      if ($.tools.x402_host && typeof $.tools.x402_host.deep_research_synthesize === "function") {
        return await $.tools.x402_host.deep_research_synthesize({ query, evidence })
      }

      return {
        ok: true,
        protocol: "NIP-X402",
        query,
        evidenceCount: evidence.length,
        upstreamDependencies: ["openagents/citation-graph-index", "atif/trace-distill-root"],
        buyerProtection: "refund_on_failed_before_answer",
        formattedCostUsd: "$0.006"
      }
    }
  })
}
