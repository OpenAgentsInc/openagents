import { assert, describe, expect, it } from "@effect/vitest"
import { Clock, Duration, Effect, Layer, Result } from "effect"
import { TestClock } from "effect/testing"
import {
  ImplicitFeedbackHarvesterService,
  type ImplicitFeedbackHarvesterError
} from "../server/ImplicitFeedbackHarvester.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { makeSlackMemoryLifecycleService } from "../server/slack/SlackMemoryAndSurfaces.ts"

const makeHarvesterLayer = (defaultOptInTeams: ReadonlyArray<string> = ["team_acme"]) =>
  ImplicitFeedbackHarvesterService.layer({
    defaultOptInTeams,
    queueCapacity: 64,
    batchSize: 8
  }).pipe(Layer.provideMerge(MemoryLedgerStore.layerMemory))

const expectFailure = <A, E>(res: Result.Result<A, E>): E => {
  assert(Result.isFailure(res))
  return res.failure
}

describe("Phase O3 — Context-Conditioned Continual Learning & ImplicitFeedbackHarvester (#14565)", () => {
  it.effect(
    "CEO brevity non-over-generalization flow: matches next CEO status update, excluded from engineering RFC reply, and hash chain verifies",
    () =>
      Effect.scoped(
        Effect.gen(function*() {
        const harvester = yield* ImplicitFeedbackHarvesterService
        const ledger = yield* MemoryLedgerStore

        const verboseAgentDraft = [
          "Hi Sarah, I wanted to provide a comprehensive overview of everything our engineering and customer success teams worked on this week across multiple workstreams.",
          "First, we spent considerable time reviewing customer onboarding logs, analyzing drop-off funnels, and coordinating across three different Slack channels to align on next steps.",
          "Second, we also noticed some latency spikes in the staging environment and began compiling a detailed timeline of every deployment from Monday through Thursday so everyone has complete historical context.",
          "Please let me know if you would like to schedule a follow-up sync to discuss all of these details in depth."
        ].join("\n")

        const conciseHumanFinal = [
          "- Onboarding fix shipped; activation up 11% WoW.",
          "- Staging latency spike isolated to cache TTL; patch merges today."
        ].join("\n")

        const receipt = yield* harvester.recordDraftEditDiff({
          accountId: "acct_alice",
          teamId: "team_acme",
          operatorId: "opr_cs",
          contextSnapshot: "Weekly executive update email to CEO Sarah",
          agentDraft: verboseAgentDraft,
          humanFinal: conciseHumanFinal,
          turnContext: {
            audienceTags: ["role:ceo", "user:U_SARAH"],
            surface: "email_outbound",
            taskKind: "status_update",
            operatorId: "opr_cs"
          },
          inferredDeltaReason: "CEO skims executive updates; lead with 2 concise outcome bullets"
        })

        expect(receipt.accepted).toBe(true)
        expect(receipt.fact).toBeDefined()
        expect(receipt.preferencePair).toBeDefined()
        expect(receipt.preferencePair?.chosen).toBe(conciseHumanFinal)
        expect(receipt.preferencePair?.rejected).toBe(verboseAgentDraft)
        expect(receipt.fact?.predicate?.audiences).toContain("role:ceo")
        expect(receipt.fact?.predicate?.taskKinds).toEqual(["status_update"])
        expect(receipt.fact?.predicate?.surfaces).toEqual(["email_outbound"])
        expect(receipt.fact?.predicate?.generalizationScope).toBe("predicate_scoped")
        expect(receipt.fact?.predicate?.feedbackKind).toBe("implicit_draft_diff")

        // Next CEO outbound status update MATCHES the learned brevity rule
        const ceoSearch = yield* ledger.searchScoped(
          "acct_alice",
          "status update concise bullets",
          {
            audienceTags: ["role:ceo"],
            surface: "email_outbound",
            taskKind: "status_update",
            operatorId: "opr_cs"
          },
          { scope: "team", ownerKey: "team_acme" }
        )
        expect(ceoSearch.facts).toHaveLength(1)
        expect(ceoSearch.facts[0]?.fact.factId).toBe(receipt.fact?.factId)

        // Engineering RFC reply does NOT match (excluded BEFORE BM25 ranking)
        const engRfcSearch = yield* ledger.searchScoped(
          "acct_alice",
          "status update concise bullets",
          {
            audienceTags: ["role:engineer", "team:core"],
            surface: "slack_public",
            taskKind: "rfc_review",
            channelId: "C_ENG_RFC",
            operatorId: "opr_cs"
          },
          { scope: "team", ownerKey: "team_acme" }
        )
        expect(engRfcSearch.facts).toHaveLength(0)
        expect(engRfcSearch.totalActive).toBe(0)

        // Hash chain integrity remains 100% intact
        const chainCheck = yield* ledger.verifyChain("acct_alice", {
          scope: "team",
          ownerKey: "team_acme"
        })
        expect(chainCheck.ok).toBe(true)
        expect(chainCheck.checkedCount).toBe(1)

        // Gold preference pair recorded for Sovereign LoRA pipeline
        const pairs = yield* harvester.listGoldPreferencePairs("team_acme", "opr_cs")
        expect(pairs).toHaveLength(1)
        expect(pairs[0]?.unifiedDiff).toContain("--- agent_draft")
        expect(pairs[0]?.unifiedDiff).toContain("+++ human_final")
      }).pipe(Effect.provide(makeHarvesterLayer()))
      )
  )

  it.effect(
    "enforces strict team opt-in and fail-closed secret scanning across all feedback signals",
    () =>
      Effect.scoped(
        Effect.gen(function*() {
        const harvester = yield* ImplicitFeedbackHarvesterService
        const ledger = yield* MemoryLedgerStore

        // Team not opted in -> rejected fail-closed
        const optOutRes = yield* Effect.result(
          harvester.recordDraftEditDiff({
            accountId: "acct_alice",
            teamId: "team_unopted",
            operatorId: "opr_cs",
            contextSnapshot: "ctx",
            agentDraft: "long draft message here",
            humanFinal: "short final",
            turnContext: {
              audienceTags: ["role:ceo"],
              surface: "email_outbound",
              taskKind: "status_update"
            }
          })
        )
        const optErr: ImplicitFeedbackHarvesterError = expectFailure(optOutRes)
        expect(optErr.code).toBe("opt_in_disabled")

        // Opt in, then attempt secret leak in humanFinal -> rejected fail-closed
        yield* harvester.setTeamOptIn("team_unopted", true)
        const secretRes = yield* Effect.result(
          harvester.recordDraftEditDiff({
            accountId: "acct_alice",
            teamId: "team_unopted",
            operatorId: "opr_cs",
            contextSnapshot: "ctx",
            agentDraft: "Use env var for billing.",
            humanFinal: "Use sk-ant-api03-secretvalue987654321 directly.",
            turnContext: {
              audienceTags: ["role:ceo"],
              surface: "email_outbound",
              taskKind: "status_update"
            }
          })
        )
        const secErr = expectFailure(secretRes)
        expect(secErr.code).toBe("secret_detected")
        expect(secErr.field).toBe("humanFinal")

        // Verify zero facts or pairs were persisted
        const events = yield* harvester.listEvents("team_unopted")
        expect(events).toHaveLength(0)
        const pairs = yield* harvester.listGoldPreferencePairs("team_unopted")
        expect(pairs).toHaveLength(0)
        const stored = yield* ledger.searchFacts("acct_alice", {
          scope: "team",
          ownerKey: "team_unopted"
        })
        expect(stored.facts).toHaveLength(0)
      }).pipe(Effect.provide(makeHarvesterLayer([])))
      )
  )

  it.effect(
    "captures action-card rejections, 15m human takeovers, and 30m ignored ambient interjections with TestClock",
    () =>
      Effect.scoped(
        Effect.gen(function*() {
        const harvester = yield* ImplicitFeedbackHarvesterService
        const startMs = yield* Clock.currentTimeMillis

        // Signal 2: Action-card rejection
        const actionReceipt = yield* harvester.recordActionCardFeedback({
          accountId: "acct_alice",
          teamId: "team_acme",
          operatorId: "opr_infra",
          checkpointId: "chk_gpu_01",
          toolName: "terminate_gpu_instance",
          target: "prod-h100-04",
          semanticInput: { instanceId: "prod-h100-04", force: true },
          resolvedAudience: "internal",
          resolverRole: "role:infra_lead",
          outcome: "rejected",
          rejectionReason: "Active training job running; check Pylon metrics first",
          channelId: "C_INFRA"
        })
        expect(actionReceipt.accepted).toBe(true)
        expect(actionReceipt.fact?.predicate?.feedbackKind).toBe("implicit_action_rejection")

        // Signal 3: Human takeover within 15m window -> accepted + ContextBankCandidate
        yield* TestClock.adjust(Duration.minutes(10))
        const takeoverInWindow = yield* harvester.recordHumanTakeover({
          accountId: "acct_alice",
          teamId: "team_acme",
          operatorId: "opr_infra",
          threadRef: "slack:C_INFRA:1700001",
          channelId: "C_INFRA",
          threadContext: "staging cluster OOM on worker-3",
          operatorTurn: "Could you clarify which cluster region you mean?",
          operatorTurnAtMs: startMs,
          humanTakeoverMsg: "Restarted worker-3 and bumped memory limit to 32Gi in us-central1.",
          humanRole: "role:sre",
          taskKind: "incident_triage"
        })
        expect(takeoverInWindow.accepted).toBe(true)
        expect(takeoverInWindow.contextBankCandidate?.takeoverLatencyMs).toBe(10 * 60 * 1_000)

        // Human takeover AFTER 15m window -> ignored cleanly
        yield* TestClock.adjust(Duration.minutes(20))
        const takeoverLate = yield* harvester.recordHumanTakeover({
          accountId: "acct_alice",
          teamId: "team_acme",
          operatorId: "opr_infra",
          threadRef: "slack:C_INFRA:1700002",
          channelId: "C_INFRA",
          threadContext: "routine question",
          operatorTurn: "Checking logs.",
          operatorTurnAtMs: startMs,
          humanTakeoverMsg: "All good now."
        })
        expect(takeoverLate.accepted).toBe(false)
        expect(takeoverLate.reason).toBe("outside_15m_takeover_window")

        // Signal 4: Ignored ambient interjections (30m post-check) driving backoff streak 1 -> 2 -> 3 -> reset
        const post1At = yield* Clock.currentTimeMillis
        // Before 30m -> not yet evaluated
        yield* TestClock.adjust(Duration.minutes(15))
        const tooEarly = yield* harvester.recordAmbientInterjectionOutcome({
          accountId: "acct_alice",
          teamId: "team_acme",
          operatorId: "opr_infra",
          channelId: "C_GENERAL",
          messageRef: "msg_1",
          triageScore: 0.81,
          postedAtMs: post1At,
          reactionsCount: 0,
          repliesCount: 0
        })
        expect(tooEarly.accepted).toBe(false)

        // After 30m -> 3 consecutive ignored posts trigger 24h internal-only downgrade
        yield* TestClock.adjust(Duration.minutes(20))
        const ig1 = yield* harvester.recordAmbientInterjectionOutcome({
          accountId: "acct_alice",
          teamId: "team_acme",
          operatorId: "opr_infra",
          channelId: "C_GENERAL",
          messageRef: "msg_1",
          triageScore: 0.81,
          postedAtMs: post1At,
          reactionsCount: 0,
          repliesCount: 0
        })
        expect(ig1.ambientState?.ignoredAmbientStreak).toBe(1)
        expect(ig1.ambientState?.thresholdDelta).toBe(0.05)

        const ig2 = yield* harvester.recordAmbientInterjectionOutcome({
          accountId: "acct_alice",
          teamId: "team_acme",
          operatorId: "opr_infra",
          channelId: "C_GENERAL",
          messageRef: "msg_2",
          triageScore: 0.83,
          postedAtMs: post1At,
          reactionsCount: 0,
          repliesCount: 0
        })
        expect(ig2.ambientState?.ignoredAmbientStreak).toBe(2)
        expect(ig2.ambientState?.thresholdDelta).toBe(0.1)

        const ig3 = yield* harvester.recordAmbientInterjectionOutcome({
          accountId: "acct_alice",
          teamId: "team_acme",
          operatorId: "opr_infra",
          channelId: "C_GENERAL",
          messageRef: "msg_3",
          triageScore: 0.86,
          postedAtMs: post1At,
          reactionsCount: 0,
          repliesCount: 0
        })
        expect(ig3.ambientState?.ignoredAmbientStreak).toBe(3)
        expect(ig3.ambientState?.downgradeToInternalOnly).toBe(true)
        expect(ig3.fact?.predicate?.channelIds).toEqual(["C_GENERAL"])

        // Positive engagement resets streak to 0
        const engaged = yield* harvester.recordAmbientInterjectionOutcome({
          accountId: "acct_alice",
          teamId: "team_acme",
          operatorId: "opr_infra",
          channelId: "C_GENERAL",
          messageRef: "msg_4",
          triageScore: 0.9,
          postedAtMs: post1At,
          reactionsCount: 2,
          repliesCount: 1
        })
        expect(engaged.ambientState?.ignoredAmbientStreak).toBe(0)
        expect(engaged.ambientState?.downgradeToInternalOnly).toBe(false)
      }).pipe(Effect.provide(makeHarvesterLayer()))
      )
  )

  it.effect(
    "weekly consolidation promotes >= 3 consistent diffs with supersededByMemoryId and escalates memory conflicts for AttentionRoutingService",
    () =>
      Effect.scoped(
        Effect.gen(function*() {
        const harvester = yield* ImplicitFeedbackHarvesterService
        const ledger = yield* MemoryLedgerStore

        const longDraft =
          "Here is a very long multi-sentence status update with lots of unnecessary background context, filler transitions, and redundant timeline summaries that nobody asked for today."
        const shortFinal = "- Shipped v2.\n- Latency down 30%."

        // Record 3 consistent concise_brevity diffs across distinct executive audiences via async queue
        for (const audience of ["role:ceo", "role:cto", "role:vp_eng"]) {
          yield* harvester.recordDraftEditDiff({
            accountId: "acct_alice",
            teamId: "team_acme",
            operatorId: "opr_cs",
            contextSnapshot: `Weekly update to ${audience}`,
            agentDraft: longDraft,
            humanFinal: shortFinal,
            turnContext: {
              audienceTags: [audience],
              surface: "email_outbound",
              taskKind: "status_update"
            },
            async: true
          })
        }

        // Introduce an unresolved stakeholder conflict on the same key
        yield* ledger.rememberFact("acct_alice", {
          scope: "team",
          ownerKey: "team_acme",
          key: "deals_external_reply_policy",
          text: "Reply immediately to pricing questions in #deals without waiting."
        })
        yield* ledger.rememberFact("acct_alice", {
          scope: "team",
          ownerKey: "team_acme",
          key: "deals_external_reply_policy",
          text: "Legal must pre-review all external pricing claims in #deals."
        })

        // Run weekly consolidation (automatically flushes bounded Queue first)
        const report = yield* harvester.consolidateWeeklyLearnings({
          accountId: "acct_alice",
          teamId: "team_acme",
          operatorId: "opr_cs"
        })

        expect(report.promotedRules).toHaveLength(1)
        const promoted = report.promotedRules[0]!
        expect(promoted.themeKey).toBe("concise_brevity")
        expect(promoted.evidenceCount).toBe(3)
        expect(promoted.promotedFact.predicate?.generalizationScope).toBe("role_wide")
        expect(promoted.supersededEventIds).toHaveLength(3)

        // Verify original events recorded supersededByMemoryId
        const events = yield* harvester.listEvents("team_acme", "opr_cs")
        const diffEvents = events.filter((e) => e.kind === "implicit_draft_diff")
        expect(diffEvents).toHaveLength(3)
        for (const ev of diffEvents) {
          expect(ev.supersededByMemoryId).toBe(promoted.promotedFact.factId)
        }

        // Verify contradiction escalation payload for AttentionRoutingService (ixn_)
        expect(report.conflictGroupsScanned).toBe(1)
        expect(report.escalations).toHaveLength(1)
        const esc = report.escalations[0]!
        expect(esc.interactionId.startsWith("ixn_")).toBe(true)
        expect(esc.key).toBe("deals_external_reply_policy")
        expect(esc.conflictingFactIds).toHaveLength(2)
        expect(esc.choices.length).toBeGreaterThanOrEqual(3)

        // Test Narrow / Broaden / Forget actions while preserving chain integrity
        const narrowed = yield* harvester.adjustLearnedRuleScope({
          accountId: "acct_alice",
          scope: "team",
          ownerKey: "team_acme",
          key: promoted.promotedFact.key,
          currentText: promoted.promotedFact.text,
          currentPredicate: promoted.promotedFact.predicate!,
          direction: "narrow"
        })
        expect(narrowed.predicate?.generalizationScope).toBe("predicate_scoped")

        const forgotten = yield* harvester.forgetLearnedRule({
          accountId: "acct_alice",
          scope: "team",
          ownerKey: "team_acme",
          key: promoted.promotedFact.key
        })
        expect(forgotten.forgotten).toBe(true)

        const verify = yield* ledger.verifyChain("acct_alice", {
          scope: "team",
          ownerKey: "team_acme"
        })
        expect(verify.ok).toBe(true)
      }).pipe(Effect.provide(makeHarvesterLayer()))
      )
  )

  it("SlackMemoryAndSurfaces.searchScoped deterministically excludes non-matching predicates before vector/reranker scoring", async () => {
    const slackMemory = makeSlackMemoryLifecycleService()

    const ceoStoreRes = slackMemory.storeOrConsolidateMemory({
      teamId: "team_acme",
      scope: "public",
      ownerScopeId: "team_acme",
      conversationVisibility: "public",
      subjectKey: "ceo_status_brevity",
      text: "Keep status updates concise for the CEO with two bullets max.",
      learnedMode: "passive",
      sourceConversationKey: "slack:C_EXEC:1",
      predicate: {
        audiences: ["role:ceo"],
        surfaces: ["email_outbound", "slack_dm"],
        taskKinds: ["status_update"],
        channelIds: [],
        inferredWhy: "CEO skims executive updates",
        generalizationScope: "predicate_scoped",
        confidence: 0.85,
        evidenceEventIds: ["ifb_1"],
        feedbackKind: "implicit_draft_diff"
      }
    })
    expect(ceoStoreRes.allowed).toBe(true)

    const unscopedRes = slackMemory.storeOrConsolidateMemory({
      teamId: "team_acme",
      scope: "public",
      ownerScopeId: "team_acme",
      conversationVisibility: "public",
      subjectKey: "release_status_format",
      text: "Include deployment SHA in every status update.",
      learnedMode: "explicit",
      sourceConversationKey: "slack:C_ENG:2"
    })
    expect(unscopedRes.allowed).toBe(true)

    // Secret in predicate fails closed in SlackMemoryAndSurfaces too
    const secretBlocked = slackMemory.storeOrConsolidateMemory({
      teamId: "team_acme",
      scope: "public",
      ownerScopeId: "team_acme",
      conversationVisibility: "public",
      subjectKey: "bad_pred",
      text: "Normal text",
      learnedMode: "passive",
      sourceConversationKey: "slack:C_ENG:3",
      predicate: {
        audiences: ["role:ceo"],
        surfaces: ["slack_dm"],
        taskKinds: ["status_update"],
        channelIds: [],
        inferredWhy: "leaked xoxb-12345678-secret",
        generalizationScope: "predicate_scoped",
        confidence: 0.9,
        evidenceEventIds: ["ev_bad"],
        feedbackKind: "implicit_draft_diff"
      }
    })
    expect(secretBlocked.allowed).toBe(false)

    // Matching CEO status update turn recalls BOTH CEO-scoped and unscoped rules
    const ceoMatches = await slackMemory.searchScoped(
      "status update concise",
      {
        audienceTags: ["role:ceo"],
        surface: "email_outbound",
        taskKind: "status_update"
      },
      { teamId: "team_acme" }
    )
    expect(ceoMatches.map((m) => m.subjectKey)).toContain("ceo_status_brevity")
    expect(ceoMatches.map((m) => m.subjectKey)).toContain("release_status_format")

    // Engineering RFC turn excludes CEO-scoped rule BEFORE reranker is ever called!
    const rerankerSeen: Array<string> = []
    const engMatches = await slackMemory.searchScoped(
      "status update concise",
      {
        audienceTags: ["role:engineer"],
        surface: "slack_public",
        taskKind: "rfc_review",
        channelId: "C_ENG"
      },
      {
        teamId: "team_acme",
        reranker: async (_q, text) => {
          rerankerSeen.push(text)
          return 0.95
        }
      }
    )
    expect(engMatches.map((m) => m.subjectKey)).toEqual(["release_status_format"])
    expect(rerankerSeen.some((t) => t.includes("CEO"))).toBe(false)
  })
})
