---
name: citation-verification
description: Build SHA-256-pinned primary-source citation indexes and verify claim-level provenance before emitting research conclusions.
---

# Verifiable Citation Index & Claim Provenance

Use `openagents/citation-graph-index` directly or as an upstream capability dependency to guarantee zero hallucinated citations:

1. **Content-Addressed Citations**: `citation_index_build` rejects unpinned or zero-hash sources (`unverified_source_digest_refused`).
2. **Mandatory Claim Grounding**: `citation_verify_provenance` rejects uncited assertions (`uncited_claim_rejected`).
