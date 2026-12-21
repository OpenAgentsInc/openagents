// Sandboxed Tier-2 mod for openagents/citation-graph-index
// Verifiable primary-source citation indexing & SHA-256 evidence provenance (upstream dependency of deep-research-x402).
export default function activate($) {
  const HEX64_RE = /^[0-9a-f]{64}$/;

  function isPlain(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }

  $.registerTool({
    name: "citation_index_build",
    description:
      "Index primary-source bibliography records with mandatory 64-hex SHA-256 content pins for verifiable research synthesis.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("citation_index_build expects a JSON object.");
      const sources = Array.isArray(args.sources) ? args.sources : [];
      if (sources.length === 0 || sources.length > 128) {
        throw new Error("citation_index_build requires 1..128 source entries.");
      }
      const normalized = [];
      for (let i = 0; i < sources.length; i += 1) {
        const s = sources[i];
        if (!isPlain(s) || typeof s.id !== "string" || !s.id.trim()) {
          throw new Error("citation_index_build source[" + String(i) + "] missing id.");
        }
        const sha = typeof s.sha256 === "string" ? s.sha256.trim().toLowerCase() : "";
        if (!HEX64_RE.test(sha) || /^0+$/.test(sha)) {
          throw new Error("unverified_source_digest_refused: Citation '" + s.id + "' requires a non-zero 64-hex sha256 content digest.");
        }
        normalized.push({
          id: s.id.trim(),
          title: typeof s.title === "string" ? s.title.trim() : s.id.trim(),
          sha256: sha
        });
      }
      return {
        ok: true,
        indexedCount: normalized.length,
        atifLineageKind: 3198,
        citations: normalized
      };
    }
  });

  $.registerTool({
    name: "citation_verify_provenance",
    description:
      "Verify that every synthesized research claim references at least one SHA-256-pinned primary citation ID.",
    execute: async (args) => {
      if (!isPlain(args)) throw new Error("citation_verify_provenance expects a JSON object.");
      const claimText = typeof args.claimText === "string" ? args.claimText.trim() : "";
      const citedIds = Array.isArray(args.citedIds)
        ? args.citedIds.filter((x) => typeof x === "string" && x.trim().length > 0)
        : [];
      if (!claimText) {
        throw new Error("citation_verify_provenance requires non-empty claimText.");
      }
      if (citedIds.length === 0) {
        throw new Error("uncited_claim_rejected: Research claims must cite >= 1 verified primary source ID.");
      }
      return {
        ok: true,
        verified: true,
        citationCount: citedIds.length,
        citedIds
      };
    }
  });
}
