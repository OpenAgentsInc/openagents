import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import {
  CloudToLocalHydrationBundleV1Schema,
  LocalToCloudPromotionRequestV1Schema,
  OPENAGENTS_HANDOFF_CLOUD_TO_LOCAL_BUNDLE_SCHEMA_ID,
  OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_SCHEMA_ID,
  admitLocalToCloudPromotion,
  admitOptInCloudEscalation,
  buildLocalToCloudPreview,
  formatHandoffUsdMicros,
  scrubHandoffText,
  type HandoffSymbolicStateLedger
} from "./openagents-handoff.ts"

const SAMPLE_LEDGER: HandoffSymbolicStateLedger = {
  goalContract: {
    verbatimPrompt: "Migrate auth check without leaking sk_live_9999999999abcdef123456",
    acceptanceChecks: ["pnpm test passes", "zero cloud egress in Local"]
  },
  compactionImmuneConstraints: [
    { scopePath: "runtime/agent/mode-authority.coax", rule: "0 surviving mutants" }
  ],
  confirmedInvariants: [
    { id: "inv-1", fact: "Local defaults to $0.00", witnessSeq: 4 }
  ],
  activeHypotheses: [
    {
      id: "hyp-1",
      claim: "Token AKIAIOSFODNN7EXAMPLE was in a sample fixture",
      distinguishingProbe: "rg AKIA packages/"
    }
  ],
  falsifiedDeadEnds: [
    {
      approachSignature: "silent-background-sync",
      counterexampleSummary: "Violates #authority mode-authority.coax",
      witnessSeq: 7
    }
  ],
  subgoals: [
    {
      id: "sg-1",
      title: "Add promotion gate",
      verifyCommand: "coax mutate runtime/agent/mode-authority.coax",
      status: "verified_locked",
      lockedAtSeq: 9
    }
  ]
}

describe("openagents-handoff (#14603 U3)", () => {
  it("validates LocalToCloudPromotionRequestV1 and CloudToLocalHydrationBundleV1 Effect schemas", () => {
    const req = Schema.decodeUnknownSync(LocalToCloudPromotionRequestV1Schema)({
      schema: OPENAGENTS_HANDOFF_LOCAL_TO_CLOUD_SCHEMA_ID,
      localThreadId: "local_thr_1",
      title: "Refactor router",
      explicitUserConfirmed: true,
      hasAuthenticatedSession: true,
      messageIds: ["m1", "m2"],
      messages: [
        { id: "m1", role: "user", content: "Check routing policy", createdAtMs: 1_000 },
        { id: "m2", role: "assistant", content: "Policy verified locally.", createdAtMs: 2_000 }
      ],
      includeSymbolicLedger: true,
      symbolicLedger: SAMPLE_LEDGER,
      includeProjectContext: true,
      projectContext: {
        name: "openagents",
        cwd: "/repo/openagents",
        branch: "main"
      },
      maxUsdCostMicros: 500_000,
      estimatedCostUsdMicros: 50_000
    })
    expect(req.localThreadId).toBe("local_thr_1")
    expect(req.maxUsdCostMicros).toBe(500_000)

    const bundle = Schema.decodeUnknownSync(CloudToLocalHydrationBundleV1Schema)({
      schema: OPENAGENTS_HANDOFF_CLOUD_TO_LOCAL_BUNDLE_SCHEMA_ID,
      cloudConversationId: "conv_cloud_1",
      localThreadId: "local_thr_1",
      title: "Refactor router",
      mode: "local",
      costUsdMicros: 0,
      offlineCapable: true,
      messages: req.messages,
      symbolicLedger: SAMPLE_LEDGER,
      hydratedAtMs: 3_000
    })
    expect(bundle.mode).toBe("local")
    expect(bundle.costUsdMicros).toBe(0)
    expect(bundle.offlineCapable).toBe(true)
    expect(bundle.symbolicLedger?.subgoals[0]?.status).toBe("verified_locked")
  })

  it("enforces fail-closed Local -> Cloud promotion admission matching #authority mode-authority.coax", () => {
    expect(
      admitLocalToCloudPromotion({
        hasAuthenticatedSession: true,
        explicitUserConfirmed: false,
        selectedMessageCount: 2,
        balanceUsdMicros: 1_000_000,
        estimatedCostUsdMicros: 10_000,
        maxUsdCostMicros: 500_000
      })
    ).toMatchObject({
      allowed: false,
      verdict: "deny_confirm",
      httpStatus: 403
    })

    expect(
      admitLocalToCloudPromotion({
        hasAuthenticatedSession: false,
        explicitUserConfirmed: true,
        selectedMessageCount: 2,
        balanceUsdMicros: 1_000_000,
        estimatedCostUsdMicros: 10_000,
        maxUsdCostMicros: 500_000
      })
    ).toMatchObject({
      allowed: false,
      verdict: "deny_auth",
      httpStatus: 401
    })

    expect(
      admitLocalToCloudPromotion({
        hasAuthenticatedSession: true,
        explicitUserConfirmed: true,
        offlineForced: true,
        selectedMessageCount: 2,
        balanceUsdMicros: 1_000_000,
        estimatedCostUsdMicros: 10_000,
        maxUsdCostMicros: 500_000
      })
    ).toMatchObject({
      allowed: false,
      verdict: "deny_offline",
      httpStatus: 403
    })

    expect(
      admitLocalToCloudPromotion({
        hasAuthenticatedSession: true,
        explicitUserConfirmed: true,
        selectedMessageCount: 0,
        balanceUsdMicros: 1_000_000,
        estimatedCostUsdMicros: 10_000,
        maxUsdCostMicros: 500_000
      })
    ).toMatchObject({
      allowed: false,
      verdict: "deny_empty",
      httpStatus: 400
    })

    expect(
      admitLocalToCloudPromotion({
        hasAuthenticatedSession: true,
        explicitUserConfirmed: true,
        selectedMessageCount: 2,
        balanceUsdMicros: 1_000_000,
        estimatedCostUsdMicros: 500_001,
        maxUsdCostMicros: 500_000
      })
    ).toMatchObject({
      allowed: false,
      verdict: "deny_cap",
      httpStatus: 402
    })

    expect(
      admitLocalToCloudPromotion({
        hasAuthenticatedSession: true,
        explicitUserConfirmed: true,
        selectedMessageCount: 2,
        balanceUsdMicros: 49_999,
        estimatedCostUsdMicros: 50_000,
        maxUsdCostMicros: 500_000
      })
    ).toMatchObject({
      allowed: false,
      verdict: "deny_insufficient",
      httpStatus: 402
    })

    expect(
      admitLocalToCloudPromotion({
        hasAuthenticatedSession: true,
        explicitUserConfirmed: true,
        selectedMessageCount: -1,
        balanceUsdMicros: 1_000_000,
        estimatedCostUsdMicros: 10_000,
        maxUsdCostMicros: 500_000
      })
    ).toMatchObject({
      allowed: false,
      verdict: "deny_invalid",
      httpStatus: 400
    })

    const admitted = admitLocalToCloudPromotion({
      hasAuthenticatedSession: true,
      explicitUserConfirmed: true,
      selectedMessageCount: 2,
      balanceUsdMicros: 2_500_000,
      estimatedCostUsdMicros: 50_000,
      maxUsdCostMicros: 500_000
    })
    expect(admitted).toMatchObject({
      allowed: true,
      verdict: "allow",
      httpStatus: 200,
      balanceUsdFormatted: "$2.50",
      estimatedCostUsdFormatted: "$0.05",
      maxUsdCostFormatted: "$0.50"
    })
  })

  it("enforces zero silent egress, calibrated loss L(cloud) < L(local), and USD caps on opt-in escalation", () => {
    // Zero silent egress in Local when explicitEscalationEnabled is false
    expect(
      admitOptInCloudEscalation({
        mode: "local",
        explicitEscalationEnabled: false,
        hasAuth: true,
        localConfidenceBps: 3_000,
        minLocalConfidenceBps: 8_000,
        expectedLossLocalMicros: 200_000,
        expectedLossCloudMicros: 20_000,
        balanceUsdMicros: 5_000_000,
        estimatedCostUsdMicros: 15_000
      })
    ).toMatchObject({
      allowed: false,
      shouldEscalate: false,
      verdict: "deny_disabled"
    })

    // Stay local when local confidence is sufficient
    expect(
      admitOptInCloudEscalation({
        mode: "local",
        explicitEscalationEnabled: true,
        hasAuth: true,
        localConfidenceBps: 8_500,
        minLocalConfidenceBps: 8_000,
        expectedLossLocalMicros: 200_000,
        expectedLossCloudMicros: 20_000,
        balanceUsdMicros: 5_000_000,
        estimatedCostUsdMicros: 15_000
      })
    ).toMatchObject({
      allowed: false,
      shouldEscalate: false,
      verdict: "stay_local"
    })

    // Stay local when L(cloud) >= L(local)
    expect(
      admitOptInCloudEscalation({
        mode: "local",
        explicitEscalationEnabled: true,
        hasAuth: true,
        localConfidenceBps: 5_000,
        minLocalConfidenceBps: 8_000,
        expectedLossLocalMicros: 50_000,
        expectedLossCloudMicros: 50_000,
        balanceUsdMicros: 5_000_000,
        estimatedCostUsdMicros: 15_000
      })
    ).toMatchObject({
      allowed: false,
      shouldEscalate: false,
      verdict: "stay_local"
    })

    // Deny when USD spend cap or balance is exceeded
    expect(
      admitOptInCloudEscalation({
        mode: "local",
        explicitEscalationEnabled: true,
        hasAuth: true,
        localConfidenceBps: 4_000,
        minLocalConfidenceBps: 8_000,
        expectedLossLocalMicros: 200_000,
        expectedLossCloudMicros: 20_000,
        balanceUsdMicros: 5_000_000,
        estimatedCostUsdMicros: 100_000,
        maxUsdCostMicros: 50_000
      })
    ).toMatchObject({
      allowed: false,
      shouldEscalate: false,
      verdict: "deny_cap"
    })

    expect(
      admitOptInCloudEscalation({
        mode: "local",
        explicitEscalationEnabled: true,
        hasAuth: true,
        localConfidenceBps: 4_000,
        minLocalConfidenceBps: 8_000,
        expectedLossLocalMicros: 200_000,
        expectedLossCloudMicros: 20_000,
        balanceUsdMicros: 10_000,
        estimatedCostUsdMicros: 15_000
      })
    ).toMatchObject({
      allowed: false,
      shouldEscalate: false,
      verdict: "deny_insufficient"
    })

    // Invalid inputs fail closed
    expect(
      admitOptInCloudEscalation({
        mode: "unknown",
        explicitEscalationEnabled: true,
        hasAuth: true,
        localConfidenceBps: 4_000,
        minLocalConfidenceBps: 8_000,
        expectedLossLocalMicros: 200_000,
        expectedLossCloudMicros: 20_000,
        balanceUsdMicros: 5_000_000,
        estimatedCostUsdMicros: 15_000
      })
    ).toMatchObject({
      allowed: false,
      verdict: "deny_invalid"
    })

    // Admitted opt-in escalation when enabled, authed, low confidence, L(cloud) < L(local), within USD balance & cap
    const ok = admitOptInCloudEscalation({
      mode: "local",
      explicitEscalationEnabled: true,
      hasAuth: true,
      localConfidenceBps: 4_200,
      minLocalConfidenceBps: 8_000,
      expectedLossLocalMicros: 200_000,
      expectedLossCloudMicros: 35_000,
      balanceUsdMicros: 10_000_000,
      estimatedCostUsdMicros: 20_000,
      maxUsdCostMicros: 100_000
    })
    expect(ok).toMatchObject({
      allowed: true,
      shouldEscalate: true,
      verdict: "allow",
      balanceUsdFormatted: "$10.00",
      estimatedCostUsdFormatted: "$0.02"
    })
    expect(formatHandoffUsdMicros(10_000_000).toLowerCase()).not.toMatch(/sat|bitcoin|lightning|wallet/)
  })

  it("selectively filters messageIds and scrubs secrets from messages, QSymbolicStateLedger, and project context", () => {
    const res = buildLocalToCloudPreview({
      messageIds: ["m1", "m3"],
      messages: [
        {
          id: "m1",
          role: "user",
          content: "Use key sk-proj-1234567890abcdefghijklmnop for test",
          createdAtMs: 1_000
        },
        {
          id: "m2",
          role: "assistant",
          content: "Private unselected note that must never be uploaded",
          createdAtMs: 2_000
        },
        {
          id: "m3",
          role: "assistant",
          content: "Confirmed API_TOKEN=supersecretvalue99 is isolated",
          createdAtMs: 3_000
        }
      ],
      includeSymbolicLedger: true,
      symbolicLedger: SAMPLE_LEDGER,
      includeProjectContext: true,
      projectContext: {
        name: "openagents",
        instructions: "Never expose AKIAIOSFODNN7EXAMPLE"
      }
    })

    expect(res.selectedMessages.map((m) => m.id)).toEqual(["m1", "m3"])
    expect(res.selectedMessages.some((m) => m.content.includes("Private unselected"))).toBe(false)
    expect(res.selectedMessages[0]?.content).not.toContain("sk-proj-1234567890abcdefghijklmnop")
    expect(res.selectedMessages[1]?.content).not.toContain("supersecretvalue99")
    expect(res.symbolicLedger?.goalContract.verbatimPrompt).not.toContain("sk_live_9999999999abcdef123456")
    expect(res.symbolicLedger?.activeHypotheses[0]?.claim).not.toContain("AKIAIOSFODNN7EXAMPLE")
    expect(res.projectContext?.instructions).not.toContain("AKIAIOSFODNN7EXAMPLE")
    expect(res.redactedSecretCount).toBeGreaterThanOrEqual(4)
    expect(res.previewSummary.selectedMessageCount).toBe(2)
    expect(res.previewSummary.includesSymbolicLedger).toBe(true)
    expect(res.previewSummary.includesProjectContext).toBe(true)
    expect(scrubHandoffText("clean text").redactedCount).toBe(0)
  })
})
