import { describe, expect, it } from "vitest"
import {
  buildColleagueContextEnvelope,
  COLLEAGUE_RUBRIC_CRITERIA,
  lintColleagueDraft
} from "./colleague-communication.ts"
import {
  clampInterjectThreshold,
  computeEffectiveInterjectThreshold,
  computeNextBackoffUntilMs,
  evaluateTriageBackoffState,
  evaluateTriageStage0,
  evaluateTriageStage2Route,
  OPERATOR_TRIAGE_BACKOFF_WINDOW_MS,
  OPERATOR_TRIAGE_DEFAULT_THRESHOLD
} from "./operator-triage-policy.ts"

describe("operator-triage-policy (TypeScript mirror of #authority Coax)", () => {
  it("clamps interjectThreshold into [0.60, 0.95] with 0.78 default", () => {
    expect(OPERATOR_TRIAGE_DEFAULT_THRESHOLD).toBe(0.78)
    expect(clampInterjectThreshold(0.2)).toBe(0.6)
    expect(clampInterjectThreshold(0.5999)).toBe(0.6)
    expect(clampInterjectThreshold(0.6)).toBe(0.6)
    expect(clampInterjectThreshold(0.78)).toBe(0.78)
    expect(clampInterjectThreshold(0.95)).toBe(0.95)
    expect(clampInterjectThreshold(0.99)).toBe(0.95)
  })

  it("applies +0.15 human-conversation deference within 90s and streak boosts capped at 0.98", () => {
    const base = computeEffectiveInterjectThreshold({
      distinctHumansRecent: 1,
      latestHumanAgeSec: 10,
      mentionedOperator: false,
      ignoredAmbientStreak: 0
    })
    expect(base.effectiveThreshold).toBe(0.78)
    expect(base.humanDeferenceApplied).toBe(false)

    const deferred = computeEffectiveInterjectThreshold({
      distinctHumansRecent: 2,
      latestHumanAgeSec: 90,
      mentionedOperator: false,
      ignoredAmbientStreak: 0
    })
    expect(deferred.effectiveThreshold).toBe(0.93)
    expect(deferred.humanDeferenceApplied).toBe(true)

    const stale = computeEffectiveInterjectThreshold({
      distinctHumansRecent: 2,
      latestHumanAgeSec: 91,
      mentionedOperator: false,
      ignoredAmbientStreak: 0
    })
    expect(stale.effectiveThreshold).toBe(0.78)
    expect(stale.humanDeferenceApplied).toBe(false)

    const mentioned = computeEffectiveInterjectThreshold({
      distinctHumansRecent: 3,
      latestHumanAgeSec: 15,
      mentionedOperator: true,
      ignoredAmbientStreak: 0
    })
    expect(mentioned.effectiveThreshold).toBe(0.78)
    expect(mentioned.humanDeferenceApplied).toBe(false)

    const streak1 = computeEffectiveInterjectThreshold({
      distinctHumansRecent: 0,
      latestHumanAgeSec: 0,
      mentionedOperator: false,
      ignoredAmbientStreak: 1
    })
    expect(streak1.effectiveThreshold).toBe(0.83)

    const streak2 = computeEffectiveInterjectThreshold({
      distinctHumansRecent: 0,
      latestHumanAgeSec: 0,
      mentionedOperator: false,
      ignoredAmbientStreak: 2
    })
    expect(streak2.effectiveThreshold).toBe(0.88)

    const capped = computeEffectiveInterjectThreshold({
      baseThreshold: 0.85,
      distinctHumansRecent: 2,
      latestHumanAgeSec: 10,
      mentionedOperator: false,
      ignoredAmbientStreak: 2
    })
    expect(capped.effectiveThreshold).toBe(0.98)
    expect(capped.cappedAtCeiling).toBe(true)
  })

  it("enforces rolling 3/h and 12/24h caps with explicit @mention bypass and 24h backoff", () => {
    expect(
      evaluateTriageStage0({
        isExplicitMention: false,
        ambientActive: true,
        isOwnBot: false,
        isSuppressed: false,
        budgetOk: true,
        cooldownOk: true,
        postsLastHour: 3,
        postsLast24h: 3
      })
    ).toEqual({ admitted: false, explicitBypass: false, denialReason: "hourly_cap_reached" })

    expect(
      evaluateTriageStage0({
        isExplicitMention: false,
        ambientActive: true,
        isOwnBot: false,
        isSuppressed: false,
        budgetOk: true,
        cooldownOk: true,
        postsLastHour: 0,
        postsLast24h: 12
      })
    ).toEqual({ admitted: false, explicitBypass: false, denialReason: "daily_cap_reached" })

    expect(
      evaluateTriageStage0({
        isExplicitMention: true,
        ambientActive: false,
        isOwnBot: false,
        isSuppressed: false,
        budgetOk: true,
        cooldownOk: false,
        postsLastHour: 10,
        postsLast24h: 50
      })
    ).toEqual({ admitted: true, explicitBypass: true, denialReason: null })

    const nowMs = 1_700_000_000_000
    const untilMs = computeNextBackoffUntilMs(3, nowMs)
    expect(untilMs).toBe(nowMs + OPERATOR_TRIAGE_BACKOFF_WINDOW_MS)
    expect(
      evaluateTriageBackoffState({
        ignoredAmbientStreak: 3,
        backoffUntilMs: untilMs,
        nowMs: nowMs + 1000
      })
    ).toMatchObject({ state: "internal_only_24h", internalOnly: true, calibrationFlagged: true })

    const downgraded = evaluateTriageStage2Route({
      pMissionImpact: 0.92,
      pInterjectNow: 0.95,
      effectiveThreshold: 0.78,
      recommendedMode: "PROPOSE_IN_THREAD",
      internalActionUseful: false,
      backoffInternalOnly: true,
      postsLastHour: 0,
      postsLast24h: 0,
      isExplicitMention: false
    })
    expect(downgraded.finalMode).toBe("SILENT_ACT_INTERNAL")
    expect(downgraded.downgradedByBackoff).toBe(true)
  })
})

describe("colleague-communication rubric, 4-slot envelope, and anti-assistant lint", () => {
  it("exposes the 5 ranked Colleague Rubric criteria", () => {
    expect(COLLEAGUE_RUBRIC_CRITERIA.map((c) => c.label)).toEqual([
      "Point & Stance",
      "Context Selection",
      "Economy",
      "Voice & Fit",
      "Groundedness"
    ])
    expect(COLLEAGUE_RUBRIC_CRITERIA.map((c) => c.priority)).toEqual([1, 2, 3, 4, 5])
  })

  it("builds a deduplicated 4-slot context-bank envelope bounded to <= 40 facts", () => {
    const rawFacts = Array.from({ length: 48 }, (_, i) => ({
      factId: `f_${i}`,
      timestampIso: "2026-12-08T10:00:00Z",
      source: "memory",
      text: i % 10 === 0 ? "Repeated duplicate fact about GPU quota" : `Unique atomic fact #${i}`
    }))

    const env = buildColleagueContextEnvelope({
      operatorRole: {
        displayName: "Nova",
        roleTitle: "Compute Infra Operator",
        mission: "Eliminate idle GPU spend without slowing engineering.",
        ownedDomains: ["gpu_monitoring"],
        deferredDomains: ["production_teardown"]
      },
      activeThread: [
        { authorLabel: "Alice", authorRole: "Infra Lead", text: "Are any H100 nodes idle?" }
      ],
      contextBank: rawFacts,
      stakeholderOwners: [
        { displayName: "Alice", slackUserId: "U_ALICE", reviewAuthorityDomains: ["production_teardown"] }
      ],
      audienceMaxWords: 90
    })

    expect(env.operatorRoleSlot).toContain("<operator_role>")
    expect(env.activeThreadSlot).toContain("<active_thread>")
    expect(env.contextBankSlot).toContain("<context_bank>")
    expect(env.contextBankSlot).toContain("use only the 1–3 facts")
    expect(env.colleagueContractSlot).toContain("<colleague_contract>")
    expect(env.colleagueContractSlot).toContain("<= 90 words")
    expect(env.colleagueContractSlot).toContain("Alice (<@U_ALICE>)")
    expect(env.includedFactCount).toBeLessThanOrEqual(40)
    expect(env.deduplicatedCount).toBeGreaterThanOrEqual(4)
  })

  it("strips robotic assistant/recap openers and detects habit + behavior flags accurately", () => {
    const robotic = lintColleagueDraft({
      draftText:
        "Great question! Here is a summary of what everyone discussed: we have decided to migrate tonight, though let's hold off for now. I ran the tests and everything passed.",
      maxWords: 90,
      verifiedToolReceipts: []
    })

    expect(robotic.wasRewritten).toBe(true)
    expect(robotic.rewrittenText).not.toContain("Great question!")
    expect(robotic.rewrittenText).not.toContain("Here is a summary")
    expect(robotic.assistantHabitFlags).toEqual(
      expect.arrayContaining(["recap", "group_decision", "reflexive_holdoff"])
    )
    expect(robotic.ungroundedToolClaims).toContain("ran_tests")
    expect(robotic.passed).toBe(false)

    const colleague = lintColleagueDraft({
      draftText:
        "One option is terminating the 2 idle A100 nodes in us-west (idle 38h, ~$420/wk). Alternatively we could snapshot first—I haven't verified whether @alice's eval job finished. Defer to @alice on teardown.",
      maxWords: 90,
      verifiedToolReceipts: ["pylon.list_nodes"]
    })

    expect(colleague.wasRewritten).toBe(false)
    expect(colleague.assistantHabitFlags).toEqual([])
    expect(colleague.colleagueBehaviorFlags).toEqual(
      expect.arrayContaining(["floats_possibility", "states_uncertainty", "new_idea"])
    )
    expect(colleague.ungroundedToolClaims).toEqual([])
    expect(colleague.passed).toBe(true)
  })
})
