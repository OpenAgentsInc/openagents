import { Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  clampConfidenceGeneralizationScope,
  computeMemoryContentDigest,
  computeMemoryEventDigest,
  filterMemoryFactsByPredicate,
  formatPredicateScopeBadges,
  matchesMemoryApplicabilityPredicate,
  MEMORY_GENESIS_DIGEST,
  MEMORY_UNBOUNDED_UNTIL_MS,
  MemoryApplicabilityPredicate,
  MemoryFactRecordSchema,
  MemoryFeedbackKind,
  MemoryGeneralizationScope,
  MemoryTurnContextDescriptor,
  RememberMemoryFactRequest,
  ReviseMemoryFactRequest,
  scanMemoryWriteForSecrets,
  verifyMemoryEventChain,
  type MemoryChainEventLike
} from "../src/memory-ledger.ts"

const makeCeoBrevityPredicate = (
  overrides?: Partial<MemoryApplicabilityPredicate>
): MemoryApplicabilityPredicate => ({
  audiences: ["role:ceo"],
  surfaces: ["email_outbound"],
  taskKinds: ["status_update"],
  channelIds: [],
  inferredWhy: "CEO skims executive status updates; lead with decision and 2 bullets.",
  generalizationScope: "predicate_scoped",
  confidence: 0.84,
  evidenceEventIds: ["ifb_ceo_001"],
  feedbackKind: "implicit_draft_diff",
  ...overrides
})

describe("Predicate-Scoped Memory Ledger (Phase O3, #14565)", () => {
  it("validates Effect v4 schemas for predicate, feedback kind, generalization scope, and turn context", () => {
    expect(Schema.decodeUnknownSync(MemoryGeneralizationScope)("predicate_scoped")).toBe(
      "predicate_scoped"
    )
    expect(Schema.decodeUnknownSync(MemoryFeedbackKind)("implicit_draft_diff")).toBe(
      "implicit_draft_diff"
    )

    const predicate = makeCeoBrevityPredicate()
    expect(Schema.decodeUnknownSync(MemoryApplicabilityPredicate)(predicate)).toEqual(predicate)

    const turnCtx = {
      audienceTags: ["role:ceo", "user:U01CEO"],
      surface: "email_outbound",
      taskKind: "status_update",
      operatorId: "opr_cs_01"
    }
    expect(Schema.decodeUnknownSync(MemoryTurnContextDescriptor)(turnCtx)).toEqual(turnCtx)

    const rememberReq = Schema.decodeUnknownSync(RememberMemoryFactRequest)({
      scope: "team",
      ownerKey: "team_acme",
      key: "operator/cs/ceo_brevity",
      text: "Keep CEO status updates under 3 bullets.",
      predicate
    })
    expect(rememberReq.predicate?.audiences).toEqual(["role:ceo"])

    const reviseReq = Schema.decodeUnknownSync(ReviseMemoryFactRequest)({
      scope: "team",
      ownerKey: "team_acme",
      key: "operator/cs/ceo_brevity",
      text: "Keep CEO status updates under 2 bullets.",
      reason: "update",
      predicate
    })
    expect(reviseReq.predicate?.generalizationScope).toBe("predicate_scoped")

    const fact = Schema.decodeUnknownSync(MemoryFactRecordSchema)({
      factId: "mf_0123456789abcdef0123",
      accountId: "acct_1",
      scope: "team",
      ownerKey: "team_acme",
      key: "operator/cs/ceo_brevity",
      version: 1,
      text: "Keep CEO status updates under 3 bullets.",
      state: "current",
      reason: "none",
      eventSeq: 0,
      sourceKind: "event",
      sourceRef: "implicit_diff:ifb_ceo_001",
      predicate,
      validFromMs: 0,
      validUntilMs: MEMORY_UNBOUNDED_UNTIL_MS,
      createdMs: 1_000,
      updatedMs: 1_000
    })
    expect(fact.predicate?.inferredWhy).toContain("CEO skims")
  })

  it("clamps confidence < 0.70 fail-closed to predicate_scoped or narrow_instance, never team_wide", () => {
    const lowConfidenceWithAxes = clampConfidenceGeneralizationScope(
      makeCeoBrevityPredicate({
        generalizationScope: "team_wide",
        confidence: 0.69
      })
    )
    expect(lowConfidenceWithAxes.generalizationScope).toBe("predicate_scoped")
    expect(lowConfidenceWithAxes.confidence).toBe(0.69)

    const lowConfidenceRoleWide = clampConfidenceGeneralizationScope(
      makeCeoBrevityPredicate({
        generalizationScope: "role_wide",
        confidence: 0.42
      })
    )
    expect(lowConfidenceRoleWide.generalizationScope).toBe("predicate_scoped")

    const lowConfidenceNoConcreteAxes = clampConfidenceGeneralizationScope({
      audiences: ["*"],
      surfaces: ["*"],
      taskKinds: [],
      channelIds: [],
      inferredWhy: "Uncertain preference",
      generalizationScope: "team_wide",
      confidence: 0.55,
      evidenceEventIds: ["ev_1"],
      feedbackKind: "explicit_correction"
    })
    expect(lowConfidenceNoConcreteAxes.generalizationScope).toBe("narrow_instance")

    const highConfidenceTeamWide = clampConfidenceGeneralizationScope({
      audiences: ["*"],
      surfaces: ["*"],
      taskKinds: ["*"],
      channelIds: [],
      inferredWhy: "Explicit org-wide policy",
      generalizationScope: "team_wide",
      confidence: 0.92,
      evidenceEventIds: ["ev_2"],
      feedbackKind: "explicit_correction"
    })
    expect(highConfidenceTeamWide.generalizationScope).toBe("team_wide")
  })

  it("enforces deterministic CEO brevity non-over-generalization across axes", () => {
    const ceoPredicate = makeCeoBrevityPredicate()

    // Matches next CEO outbound status update
    expect(
      matchesMemoryApplicabilityPredicate(ceoPredicate, {
        audienceTags: ["ROLE:CEO", "user:U_CEO"],
        surface: "email_outbound",
        taskKind: "status_update"
      })
    ).toBe(true)

    // Does NOT match an engineering RFC reply in Slack
    expect(
      matchesMemoryApplicabilityPredicate(ceoPredicate, {
        audienceTags: ["role:engineer", "team:platform"],
        surface: "slack_public",
        taskKind: "rfc_review",
        channelId: "C_ENG"
      })
    ).toBe(false)

    // Does NOT match a CEO RFC review (taskKind mismatch)
    expect(
      matchesMemoryApplicabilityPredicate(ceoPredicate, {
        audienceTags: ["role:ceo"],
        surface: "email_outbound",
        taskKind: "rfc_review"
      })
    ).toBe(false)

    // Does NOT match when turnContext is missing (fail closed)
    expect(matchesMemoryApplicabilityPredicate(ceoPredicate, undefined)).toBe(false)

    // Legacy unscoped fact (predicate === undefined) always matches
    expect(matchesMemoryApplicabilityPredicate(undefined, undefined)).toBe(true)

    const facts = [
      { id: "legacy", predicate: undefined },
      { id: "ceo_brevity", predicate: ceoPredicate },
      {
        id: "eng_rfc_detail",
        predicate: makeCeoBrevityPredicate({
          audiences: ["role:engineer"],
          surfaces: ["slack_public", "pr_comment"],
          taskKinds: ["rfc_review"],
          inferredWhy: "Engineers expect full tradeoff tables on RFCs"
        })
      }
    ]

    const forCeoUpdate = filterMemoryFactsByPredicate(facts, {
      audienceTags: ["role:ceo"],
      surface: "email_outbound",
      taskKind: "status_update"
    })
    expect(forCeoUpdate.map((f) => f.id)).toEqual(["legacy", "ceo_brevity"])

    const forEngRfc = filterMemoryFactsByPredicate(facts, {
      audienceTags: ["role:engineer"],
      surface: "slack_public",
      taskKind: "rfc_review"
    })
    expect(forEngRfc.map((f) => f.id)).toEqual(["legacy", "eng_rfc_detail"])
  })

  it("formats concise Scope Badges for UI display", () => {
    const badges = formatPredicateScopeBadges(makeCeoBrevityPredicate())
    expect(badges).toEqual(["CEO", "Outbound Email", "Status Update"])
  })

  it("preserves 100% backward-compatible hash-chain verification and detects predicate tampering & redaction", () => {
    // Seq 0: Legacy event without predicate
    const c0 = computeMemoryContentDigest({
      key: "deploy_port",
      text: "3220",
      sourceRef: "conv:c1"
    })
    const base0 = {
      accountId: "acct_1",
      sequence: 0,
      op: "remember" as const,
      scope: "team" as const,
      ownerKey: "team_acme",
      key: "deploy_port",
      reason: "none" as const,
      sourceKind: "event" as const,
      sourceRef: "conv:c1",
      validFromMs: 0,
      validUntilMs: MEMORY_UNBOUNDED_UNTIL_MS,
      contentDigest: c0,
      previousDigest: MEMORY_GENESIS_DIGEST,
      createdMs: 1_000
    }
    const ev0: MemoryChainEventLike = {
      ...base0,
      text: "3220",
      redacted: false,
      digest: computeMemoryEventDigest(base0)
    }

    // Seq 1: Predicate-scoped event
    const pred1 = makeCeoBrevityPredicate()
    const c1 = computeMemoryContentDigest({
      key: "ceo_brevity",
      text: "Keep CEO updates concise.",
      sourceRef: "implicit_diff:ifb_1",
      predicate: pred1
    })
    const base1 = {
      accountId: "acct_1",
      sequence: 1,
      op: "remember" as const,
      scope: "team" as const,
      ownerKey: "team_acme",
      key: "ceo_brevity",
      reason: "none" as const,
      sourceKind: "event" as const,
      sourceRef: "implicit_diff:ifb_1",
      validFromMs: 0,
      validUntilMs: MEMORY_UNBOUNDED_UNTIL_MS,
      contentDigest: c1,
      previousDigest: ev0.digest,
      createdMs: 2_000
    }
    const ev1: MemoryChainEventLike = {
      ...base1,
      text: "Keep CEO updates concise.",
      predicate: pred1,
      redacted: false,
      digest: computeMemoryEventDigest(base1)
    }

    // Mixed legacy + predicate chain verifies cleanly
    expect(verifyMemoryEventChain("team", "team_acme", [ev0, ev1]).ok).toBe(true)

    // Tampering with predicate audiences is cryptographically caught
    const tamperedEv1: MemoryChainEventLike = {
      ...ev1,
      predicate: { ...pred1, audiences: ["*"] }
    }
    const tamperRes = verifyMemoryEventChain("team", "team_acme", [ev0, tamperedEv1])
    expect(tamperRes.ok).toBe(false)
    expect(tamperRes.status).toBe("content")

    // Seq 2: Forget ceo_brevity scrubs both text and predicate while keeping chain verified
    const c2 = computeMemoryContentDigest({
      key: "ceo_brevity",
      text: "",
      sourceRef: "forget:1"
    })
    const base2 = {
      accountId: "acct_1",
      sequence: 2,
      op: "forget" as const,
      scope: "team" as const,
      ownerKey: "team_acme",
      key: "ceo_brevity",
      reason: "none" as const,
      sourceKind: "event" as const,
      sourceRef: "forget:1",
      validFromMs: 0,
      validUntilMs: 1,
      contentDigest: c2,
      previousDigest: ev1.digest,
      createdMs: 3_000
    }
    const ev2: MemoryChainEventLike = {
      ...base2,
      text: "",
      redacted: false,
      digest: computeMemoryEventDigest(base2)
    }
    const redactedEv1: MemoryChainEventLike = {
      ...ev1,
      text: "",
      predicate: undefined,
      redacted: true
    }

    const postForget = verifyMemoryEventChain("team", "team_acme", [ev0, redactedEv1, ev2])
    expect(postForget.ok).toBe(true)
    expect(postForget.redactedCount).toBe(1)

    // Unredacted predicate on a forgotten event is caught as exposed
    const exposedEv1: MemoryChainEventLike = {
      ...ev1,
      text: "",
      predicate: pred1,
      redacted: true
    }
    const exposedRes = verifyMemoryEventChain("team", "team_acme", [ev0, exposedEv1, ev2])
    expect(exposedRes.ok).toBe(false)
    expect(exposedRes.status).toBe("exposed")
  })

  it("scans predicate fields fail-closed for secret material", () => {
    const secretInWhy = scanMemoryWriteForSecrets({
      key: "ceo_brevity",
      text: "Keep updates concise.",
      predicate: makeCeoBrevityPredicate({
        inferredWhy: "Uses key sk-ant-api03-supersecret1234"
      })
    })
    expect(secretInWhy.ok).toBe(false)
    if (!secretInWhy.ok) {
      expect(secretInWhy.field).toBe("predicate.inferredWhy")
      expect(secretInWhy.rule).toBe("anthropic_api_key")
    }

    const secretInAudience = scanMemoryWriteForSecrets({
      key: "ceo_brevity",
      text: "Keep updates concise.",
      predicate: makeCeoBrevityPredicate({
        audiences: ["ghp_1234567890abcdef123456"]
      })
    })
    expect(secretInAudience.ok).toBe(false)
    if (!secretInAudience.ok) {
      expect(secretInAudience.field).toBe("predicate.audiences")
    }
  })
})
