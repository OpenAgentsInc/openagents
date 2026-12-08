import { describe, expect, it } from "@effect/vitest"
import { ConfigProvider, Duration, Effect, Fiber, Layer } from "effect"
import { TestClock } from "effect/testing"
import { makeTestApiHttpClientLayer } from "@openagentsinc/shared/effect-http-client.ts"
import {
  COLLEAGUE_RUBRIC_CRITERIA,
  lintColleagueDraft
} from "@openagentsinc/shared/colleague-communication.ts"
import {
  ColleagueCriticError,
  ColleagueModeCriticService,
  ColleagueModelCriticBackend
} from "../server/ColleagueModeCritic.ts"
import {
  AmbientDecisionGate,
  SlackAmbientTriageService,
  type AmbientDecisionGateOutput,
  type SlackAmbientTriageInput
} from "../server/slack/SlackAmbientTriage.ts"
import {
  assembleSlackTurnPinnedContext,
  makeSlackTurnBridge,
  type SlackTurnExecutionInput
} from "../server/slack/SlackTurnBridge.ts"
import type { SlackWebApiClient } from "../server/slack/SlackWebApiClient.ts"
import type { SessionHub } from "../server/SessionHub.ts"
import type { SessionEventStoreApi } from "../server/SessionEventStore.ts"

const makeBaseEvent = (
  overrides: Partial<SlackAmbientTriageInput> = {}
): SlackAmbientTriageInput => ({
  operatorId: "opr_infra_1",
  teamId: "team_acme",
  channelId: "C_INFRA",
  threadTs: "1700000000.000100",
  messageTs: "1700000000.000100",
  roleTitle: "Compute Infra Operator",
  mission: "Eliminate idle GPU spend without slowing engineering.",
  activeGoals: [{ goalId: "goal_idle_gpu", title: "Cut idle GPU spend by 15%", status: "in_progress" }],
  openPromises: [{ promiseId: "prm_gpu_audit", title: "Audit us-west H100 idle nodes", status: "open" }],
  isExplicitMention: false,
  ambientActive: true,
  isOwnBot: false,
  isSuppressed: false,
  budgetOk: true,
  cooldownOk: true,
  senderSlackUserId: "U_ALICE",
  senderLabel: "Alice",
  text: "Are any staging H100 nodes still sitting idle overnight?",
  ...overrides
})

const makeHighSignalDecision = (
  overrides: Partial<AmbientDecisionGateOutput> = {}
): AmbientDecisionGateOutput => ({
  pMissionImpact: 0.91,
  pInterjectNow: 0.86,
  recommendedMode: "PROPOSE_IN_THREAD",
  internalActionUseful: true,
  matchedGoalOrPromiseId: "goal_idle_gpu",
  source: "custom_decision_gate",
  inputTokens: 420,
  latencyMs: 35,
  ...overrides
})

describe("Operators Phase O2 (#14564) — SlackAmbientTriageService", () => {
  it.effect(
    "enforces rolling 1h (max 3) and 24h (max 12) channel caps under TestClock while explicit @mention bypasses ambient caps",
    () =>
      Effect.gen(function*() {
        let gateCalls = 0
        const layer = SlackAmbientTriageService.Live.pipe(
          Layer.provide(
            AmbientDecisionGate.fromHandler(() =>
              Effect.sync(() => {
                gateCalls += 1
                return makeHighSignalDecision()
              })
            )
          )
        )

        yield* Effect.gen(function*() {
          const triage = yield* SlackAmbientTriageService

          // 3 ambient posts in hour 1 succeed (acknowledge each so 30m backoff does not trigger)
          for (let i = 1; i <= 3; i += 1) {
            const msgTs = `170000000${i}.000001`
            const res = yield* triage.triageEvent(makeBaseEvent({ messageTs: msgTs, threadTs: msgTs }))
            expect(res.stage0Admitted).toBe(true)
            expect(res.finalMode).toBe("PROPOSE_IN_THREAD")
            yield* triage.recordHumanEngagement({
              operatorId: "opr_infra_1",
              channelId: "C_INFRA",
              postTs: msgTs
            })
          }
          expect(gateCalls).toBe(3)

          // 4th unmentioned ambient message within the same hour is denied at Stage 0 (0 LLM calls)
          const cappedHour = yield* triage.triageEvent(
            makeBaseEvent({ messageTs: "1700000004.000001", threadTs: "1700000004.000001" })
          )
          expect(cappedHour.stage0Admitted).toBe(false)
          expect(cappedHour.stage0DenialReason).toBe("hourly_cap_reached")
          expect(cappedHour.finalMode).toBe("SILENT_ABSORB")
          expect(cappedHour.downgradedByRateCap).toBe(true)
          expect(gateCalls).toBe(3)

          // Explicit @mention bypasses hourly ambient cap immediately
          const explicit = yield* triage.triageEvent(
            makeBaseEvent({
              isExplicitMention: true,
              ambientActive: false,
              messageTs: "1700000005.000001",
              threadTs: "1700000005.000001"
            })
          )
          expect(explicit.stage0Admitted).toBe(true)
          expect(explicit.finalMode).toBe("PROPOSE_IN_THREAD")
          expect(explicit.receipt.decisionSource).toBe("explicit_mention")

          // Fill hours 2, 3, and 4 (3 posts each = 12 total within 24h)
          for (let hour = 2; hour <= 4; hour += 1) {
            yield* TestClock.adjust(Duration.minutes(61))
            for (let j = 1; j <= 3; j += 1) {
              const msgTs = `170000${hour}${j}.000001`
              const res = yield* triage.triageEvent(makeBaseEvent({ messageTs: msgTs, threadTs: msgTs }))
              expect(res.stage0Admitted).toBe(true)
              expect(res.finalMode).toBe("PROPOSE_IN_THREAD")
              yield* triage.recordHumanEngagement({
                operatorId: "opr_infra_1",
                channelId: "C_INFRA",
                postTs: msgTs
              })
            }
          }
          expect(gateCalls).toBe(12)

          // Advance 61m (hourly bucket empty, but 12 posts still in last 24h) -> daily cap denies at Stage 0
          yield* TestClock.adjust(Duration.minutes(61))
          const cappedDay = yield* triage.triageEvent(
            makeBaseEvent({ messageTs: "1700009999.000001", threadTs: "1700009999.000001" })
          )
          expect(cappedDay.stage0Admitted).toBe(false)
          expect(cappedDay.stage0DenialReason).toBe("daily_cap_reached")
          expect(cappedDay.finalMode).toBe("SILENT_ABSORB")
          expect(gateCalls).toBe(12)

          // Advance 24h -> rolling 24h window clears and ambient posting resumes
          yield* TestClock.adjust(Duration.hours(24))
          const recovered = yield* triage.triageEvent(
            makeBaseEvent({ messageTs: "1700099999.000001", threadTs: "1700099999.000001" })
          )
          expect(recovered.stage0Admitted).toBe(true)
          expect(recovered.finalMode).toBe("PROPOSE_IN_THREAD")
          expect(gateCalls).toBe(13)
        }).pipe(Effect.provide(layer))
      })
  )

  it.effect(
    "applies +0.15 human-conversation deference boost within 90s and expires after 91s under TestClock",
    () =>
      Effect.gen(function*() {
        const layer = SlackAmbientTriageService.Live.pipe(
          Layer.provide(
            AmbientDecisionGate.fromHandler(() =>
              Effect.succeed(
                makeHighSignalDecision({
                  pMissionImpact: 0.85,
                  pInterjectNow: 0.86,
                  recommendedMode: "PROPOSE_IN_THREAD",
                  internalActionUseful: true
                })
              )
            )
          )
        )

        yield* Effect.gen(function*() {
          const triage = yield* SlackAmbientTriageService
          const threadTs = "1700000100.000100"

          // Human #1 speaks in thread
          yield* triage.recordHumanThreadActivity({
            operatorId: "opr_infra_1",
            channelId: "C_INFRA",
            threadTs,
            slackUserId: "U_ALICE",
            mentionedOperator: false
          })

          // 30s later, Human #2 speaks without mentioning Operator -> 2 distinct humans within 90s!
          yield* TestClock.adjust(Duration.seconds(30))
          const deferred = yield* triage.triageEvent(
            makeBaseEvent({
              threadTs,
              messageTs: "1700000130.000200",
              senderSlackUserId: "U_BOB",
              senderLabel: "Bob"
            })
          )
          // Base 0.78 + 0.15 deference = 0.93 > pInterjectNow (0.86) -> stays silent (SILENT_ACT_INTERNAL)
          expect(deferred.humanDeferenceApplied).toBe(true)
          expect(deferred.effectiveThreshold).toBe(0.93)
          expect(deferred.finalMode).toBe("SILENT_ACT_INTERNAL")

          // Advance 91 seconds -> prior human activity falls outside 90s window
          yield* TestClock.adjust(Duration.seconds(91))
          const afterWindow = yield* triage.triageEvent(
            makeBaseEvent({
              threadTs,
              messageTs: "1700000221.000300",
              senderSlackUserId: "U_CAROL",
              senderLabel: "Carol"
            })
          )
          expect(afterWindow.humanDeferenceApplied).toBe(false)
          expect(afterWindow.effectiveThreshold).toBe(0.78)
          expect(afterWindow.finalMode).toBe("PROPOSE_IN_THREAD")
        }).pipe(Effect.provide(layer))
      })
  )

  it.effect(
    "runs 30m ignored-post FiberMap check (1 -> +0.05, 2 -> +0.10, 3 -> 24h SILENT_ACT_INTERNAL + calibration flag) and recovers after 24h",
    () =>
      Effect.gen(function*() {
        const layer = SlackAmbientTriageService.Live.pipe(
          Layer.provide(
            AmbientDecisionGate.fromHandler(() =>
              Effect.succeed(
                makeHighSignalDecision({
                  pMissionImpact: 0.92,
                  pInterjectNow: 0.91,
                  recommendedMode: "PROPOSE_IN_THREAD",
                  internalActionUseful: false
                })
              )
            )
          )
        )

        yield* Effect.gen(function*() {
          const triage = yield* SlackAmbientTriageService

          // Post #1 unacknowledged for 30m -> streak 1 (+0.05 => 0.83)
          const p1 = yield* triage.triageEvent(makeBaseEvent({ messageTs: "1700010001.0001", threadTs: "1700010001.0001" }))
          expect(p1.finalMode).toBe("PROPOSE_IN_THREAD")
          yield* TestClock.adjust(Duration.minutes(30))
          const st1 = yield* triage.getChannelState("opr_infra_1", "C_INFRA")
          expect(st1.ignoredAmbientStreak).toBe(1)

          // Post #2 sees effectiveThreshold = 0.83 (0.78 + 0.05), still posts at 0.91, then ignored 30m -> streak 2
          const p2 = yield* triage.triageEvent(makeBaseEvent({ messageTs: "1700010002.0001", threadTs: "1700010002.0001" }))
          expect(p2.effectiveThreshold).toBe(0.83)
          expect(p2.finalMode).toBe("PROPOSE_IN_THREAD")
          yield* TestClock.adjust(Duration.minutes(30))
          const st2 = yield* triage.getChannelState("opr_infra_1", "C_INFRA")
          expect(st2.ignoredAmbientStreak).toBe(2)

          // Advance 2m so hour cap rolls cleanly before post #3
          yield* TestClock.adjust(Duration.minutes(5))

          // Post #3 sees effectiveThreshold = 0.88 (0.78 + 0.10), posts at 0.91, then ignored 30m -> streak 3 + 24h backoff!
          const p3 = yield* triage.triageEvent(makeBaseEvent({ messageTs: "1700010003.0001", threadTs: "1700010003.0001" }))
          expect(p3.effectiveThreshold).toBe(0.88)
          expect(p3.finalMode).toBe("PROPOSE_IN_THREAD")
          yield* TestClock.adjust(Duration.minutes(30))
          const st3 = yield* triage.getChannelState("opr_infra_1", "C_INFRA")
          expect(st3.ignoredAmbientStreak).toBe(3)
          expect(st3.calibrationFlagged).toBe(true)
          expect(st3.backoffUntilMs).toBeGreaterThan(0)

          // Advance 61m so hourly cap is clean, still well inside 24h backoff -> auto-downgraded to SILENT_ACT_INTERNAL!
          yield* TestClock.adjust(Duration.minutes(61))
          const backedOff = yield* triage.triageEvent(
            makeBaseEvent({ messageTs: "1700010004.0001", threadTs: "1700010004.0001" })
          )
          expect(backedOff.backoffState).toBe("internal_only_24h")
          expect(backedOff.calibrationFlagged).toBe(true)
          expect(backedOff.finalMode).toBe("SILENT_ACT_INTERNAL")
          expect(backedOff.downgradedByBackoff).toBe(true)

          // Advance remaining 23h -> 24h backoff expires cleanly and channel recovers to PROPOSE_IN_THREAD!
          yield* TestClock.adjust(Duration.hours(23))
          const recovered = yield* triage.triageEvent(
            makeBaseEvent({ messageTs: "1700010005.0001", threadTs: "1700010005.0001" })
          )
          expect(recovered.backoffState).toBe("none")
          expect(recovered.calibrationFlagged).toBe(false)
          expect(recovered.ignoredAmbientStreak).toBe(0)
          expect(recovered.effectiveThreshold).toBe(0.78)
          expect(recovered.finalMode).toBe("PROPOSE_IN_THREAD")

          // Positive human engagement cancels pending 30m check fiber so streak stays 0
          yield* triage.recordHumanEngagement({
            operatorId: "opr_infra_1",
            channelId: "C_INFRA",
            postTs: "1700010005.0001"
          })
          yield* TestClock.adjust(Duration.minutes(35))
          const stAfterEng = yield* triage.getChannelState("opr_infra_1", "C_INFRA")
          expect(stAfterEng.ignoredAmbientStreak).toBe(0)
        }).pipe(Effect.provide(layer))
      })
  )

  it.effect(
    "calls gemini-decision-1 via ApiHttpClient + Config.Redacted, decodes via Schema.fromJsonString, logs triage_decision_v1 receipts, and fails closed to SILENT_ABSORB on HTTP errors",
    () =>
      Effect.gen(function*() {
        const capturedRequests: Array<{
          readonly url: string
          readonly apiKeyHeader: string | undefined
          readonly body: Record<string, unknown>
        }> = []
        let failNext = false

        const testHttp = makeTestApiHttpClientLayer((req) => {
          const parsedBody = req.bodyText ? (JSON.parse(req.bodyText) as Record<string, unknown>) : {}
          capturedRequests.push({
            url: req.url.toString(),
            apiKeyHeader: req.headers["x-goog-api-key"],
            body: parsedBody
          })
          if (failNext) {
            return { status: 503, body: { error: "service unavailable" } }
          }
          return {
            status: 200,
            body: {
              answers: {
                mission_impact: { noul: 0.93, confidence: 0.94 },
                interject_now: { noul: 0.89, confidence: 0.9 },
                internal_action_useful: { noul: 0.82, confidence: 0.85 },
                recommended_mode: { choice: "PROPOSE_IN_THREAD", confidence: 0.91 },
                matched_goal_or_promise: { choice: "goal_idle_gpu", confidence: 0.88 }
              },
              usage: { total_input_tokens: 612 }
            }
          }
        })

        const cfgLayer = ConfigProvider.layer(
          ConfigProvider.fromEnvRecord({
            OA_GEMINI_DECISIONS_KEY: "secret-gemini-decision-key"
          })
        )

        const fullLayer = SlackAmbientTriageService.GeminiLive.pipe(
          Layer.provide(testHttp),
          Layer.provide(cfgLayer)
        )

        yield* Effect.gen(function*() {
          const triage = yield* SlackAmbientTriageService

          const okRes = yield* triage.triageEvent(
            makeBaseEvent({ messageTs: "1700020001.0001", threadTs: "1700020001.0001" })
          )
          expect(okRes.finalMode).toBe("PROPOSE_IN_THREAD")
          expect(okRes.matchedGoalOrPromiseId).toBe("goal_idle_gpu")
          expect(okRes.receipt.schemaVersion).toBe("triage_decision_v1")
          expect(okRes.receipt.decisionSource).toBe("gemini-decision-1")

          expect(capturedRequests).toHaveLength(1)
          expect(capturedRequests[0]!.url).toBe(
            "https://generativelanguage.googleapis.com/v1beta/decisions"
          )
          expect(capturedRequests[0]!.apiKeyHeader).toBe("secret-gemini-decision-key")
          expect(capturedRequests[0]!.body["model"]).toBe("gemini-decision-1")

          // HTTP 503 degrades fail-closed to SILENT_ABSORB
          failNext = true
          const degraded = yield* triage.triageEvent(
            makeBaseEvent({ messageTs: "1700020002.0001", threadTs: "1700020002.0001" })
          )
          expect(degraded.finalMode).toBe("SILENT_ABSORB")
          expect(degraded.receipt.decisionSource).toBe("fallback_silence")

          const receipts = yield* triage.listAuditLogs({ operatorId: "opr_infra_1" })
          expect(receipts).toHaveLength(2)
          expect(receipts[0]!.finalMode).toBe("PROPOSE_IN_THREAD")
          expect(receipts[1]!.finalMode).toBe("SILENT_ABSORB")
        }).pipe(Effect.provide(fullLayer))
      })
  )
})

describe("Operators Phase O2 (#14564) — ColleagueModeCriticService & SlackTurnBridge", () => {
  it.effect(
    "fails open to deterministic anti-assistant lint at 1500ms under TestClock and records habit/behavior telemetry",
    () =>
      Effect.gen(function*() {
        const slowBackend = ColleagueModelCriticBackend.fromHandler(() =>
          Effect.sleep(Duration.seconds(5)).pipe(
            Effect.as({ rewrittenText: "Should never arrive after 1500ms timeout" })
          )
        )
        const layer = ColleagueModeCriticService.Live.pipe(Layer.provide(slowBackend))

        yield* Effect.gen(function*() {
          const critic = yield* ColleagueModeCriticService

          const fiber = yield* critic
            .lintOutboundDraft({
              operatorId: "opr_infra_1",
              channelId: "C_INFRA",
              draftText:
                "Great question! Here is a summary of what everyone discussed: we have decided to turn off the staging nodes, though let's hold off for now. I ran the tests and verified it.",
              maxWords: 90,
              verifiedToolReceipts: []
            })
            .pipe(Effect.forkChild)

          // Advance TestClock exactly 1500ms -> Effect.timeoutOption triggers immediately
          yield* TestClock.adjust(Duration.millis(1500))
          const outcome = yield* Fiber.join(fiber)

          expect(outcome.timedOut).toBe(true)
          expect(outcome.source).toBe("deterministic_timeout_fallback")
          expect(outcome.finalText).not.toContain("Great question!")
          expect(outcome.finalText).not.toContain("Here is a summary")
          expect(outcome.assistantHabitFlags).toEqual(
            expect.arrayContaining(["recap", "group_decision", "reflexive_holdoff"])
          )
          expect(outcome.lint.ungroundedToolClaims).toContain("ran_tests")

          const telemetry = yield* critic.getRecentTelemetry(10)
          expect(telemetry).toHaveLength(1)
          expect(telemetry[0]!.timedOut).toBe(true)
          expect(telemetry[0]!.wasRewritten).toBe(true)
        }).pipe(Effect.provide(layer))
      })
  )

  it.effect(
    "supports ApiHttpClient critic backend with Config.Redacted and degrades cleanly on ColleagueCriticError",
    () =>
      Effect.gen(function*() {
        let authHeaderSeen: string | undefined
        const testHttp = makeTestApiHttpClientLayer((req) => {
          authHeaderSeen = req.headers["authorization"]
          return {
            status: 200,
            body: {
              rewrittenText:
                "One option is parking the 2 idle H100s in us-west (~$420/wk). I haven't verified whether Alice's benchmark finished yet—defer to @alice.",
              colleagueBehaviorFlags: ["floats_possibility", "states_uncertainty"],
              notes: "Tightened phrasing"
            }
          }
        })

        const cfgLayer = ConfigProvider.layer(
          ConfigProvider.fromEnvRecord({
            OA_OPERATOR_CRITIC_URL: "https://critic.openagents.test/v1/lint",
            OA_OPERATOR_CRITIC_API_KEY: "redacted-critic-token"
          })
        )

        const httpCriticLayer = ColleagueModeCriticService.HttpLive.pipe(
          Layer.provide(testHttp),
          Layer.provide(cfgLayer)
        )

        yield* Effect.gen(function*() {
          const critic = yield* ColleagueModeCriticService
          const out = yield* critic.lintOutboundDraft({
            operatorId: "opr_infra_1",
            channelId: "C_INFRA",
            draftText: "Great question! Let's shut down the idle H100s in us-west."
          })
          expect(authHeaderSeen).toBe("Bearer redacted-critic-token")
          expect(out.source).toBe("model_critic_plus_deterministic")
          expect(out.timedOut).toBe(false)
          expect(out.colleagueBehaviorFlags).toEqual(
            expect.arrayContaining(["floats_possibility", "states_uncertainty"])
          )
          expect(out.finalText).toContain("One option is parking")
        }).pipe(Effect.provide(httpCriticLayer))

        // Error fallback path
        const failingLayer = ColleagueModeCriticService.Live.pipe(
          Layer.provide(
            ColleagueModelCriticBackend.fromHandler(() =>
              Effect.fail(
                new ColleagueCriticError({
                  code: "critic_unavailable",
                  message: "local model offline"
                })
              )
            )
          )
        )

        yield* Effect.gen(function*() {
          const critic = yield* ColleagueModeCriticService
          const degraded = yield* critic.lintOutboundDraft({
            operatorId: "opr_infra_1",
            channelId: "C_INFRA",
            draftText: "Certainly! One option is scaling down node-7; alternatively we can pause the queue."
          })
          expect(degraded.source).toBe("deterministic_error_fallback")
          expect(degraded.finalText).not.toContain("Certainly!")
          expect(degraded.colleagueBehaviorFlags).toEqual(
            expect.arrayContaining(["floats_possibility", "new_idea"])
          )
        }).pipe(Effect.provide(failingLayer))
      })
  )

  it.effect(
    "wires 4-slot context-bank assembly and pre-send ColleagueModeCritic into SlackTurnBridge while preserving legacy turns",
    () =>
      Effect.gen(function*() {
        expect(COLLEAGUE_RUBRIC_CRITERIA).toHaveLength(5)
        expect(
          lintColleagueDraft({
            draftText: "One option is retrying with backoff; alternatively we can queue it."
          }).colleagueBehaviorFlags
        ).toEqual(expect.arrayContaining(["floats_possibility", "new_idea"]))

        const capturedInputs: Array<SlackTurnExecutionInput> = []
        const updatedCards: Array<string> = []

        const fakeSlackApi = {
          updateMessage: async (_tok: string, opts: { readonly text: string }) => {
            updatedCards.push(opts.text)
            return { ts: "1700030000.0001" }
          }
        } as unknown as SlackWebApiClient

        const critic = yield* ColleagueModeCriticService
        const bridge = makeSlackTurnBridge({
          slackApi: fakeSlackApi,
          hub: {} as SessionHub["Service"],
          eventStore: {} as SessionEventStoreApi,
          colleagueCritic: critic,
          customTurnRunner: async (inp) => {
            capturedInputs.push(inp)
            return {
              status: "completed",
              replyText:
                "Great question! One option is stopping node-4 (idle 40h); I haven't verified whether Bob's run is done.",
              costUsdMicros: 5_000,
              effectiveTarget: "cloud"
            }
          }
        })

        // 1. Legacy turn without colleagueContext keeps extraPinnedContext verbatim and does not alter reply
        const legacyBase: SlackTurnExecutionInput = {
          botToken: "xoxb-test",
          ownerAccountId: "acct_1",
          projectId: "prj_1",
          sessionId: "sesn_legacy",
          channelId: "C_ENG",
          threadTs: "1700030000.0001",
          statusMessageTs: "1700030000.0002",
          personaName: "OpenAgents",
          actorLabel: "Alice",
          prompt: "Check CI status",
          executionTarget: "cloud",
          model: "google/gemini-4-neon",
          tainted: false,
          extraPinnedContext: "Surface: Slack #eng"
        }
        expect(assembleSlackTurnPinnedContext(legacyBase).envelope).toBeNull()
        const legacyOut = yield* bridge.runOrSteerTurn(legacyBase)
        expect(capturedInputs[0]!.extraPinnedContext).toBe("Surface: Slack #eng")
        expect(legacyOut.replyText).toContain("Great question!")

        // 2. Operator turn with colleagueContext assembles 4-slot envelope and rewrites robotic opener
        const colleagueOut = yield* bridge.runOrSteerTurn({
          ...legacyBase,
          sessionId: "sesn_colleague",
          colleagueContext: {
            operatorId: "opr_infra_1",
            operatorRole: {
              displayName: "Nova",
              roleTitle: "Compute Infra Operator",
              mission: "Cut idle GPU waste.",
              ownedDomains: ["cost_monitoring"],
              deferredDomains: ["node_teardown"]
            },
            activeThread: [
              { authorLabel: "Bob", authorRole: "ML Eng", text: "us-west spend jumped today" }
            ],
            contextBank: [
              {
                factId: "f1",
                timestampIso: "2026-12-08T12:00:00Z",
                source: "pylon",
                text: "node-4 has been idle for 40h ($210/day)"
              },
              {
                factId: "f2",
                timestampIso: "2026-12-08T12:00:00Z",
                source: "pylon",
                text: "node-4 has been idle for 40h ($210/day)"
              }
            ],
            stakeholderOwners: [
              { displayName: "Bob", slackUserId: "U_BOB", reviewAuthorityDomains: ["node_teardown"] }
            ],
            audienceMaxWords: 90
          }
        })

        const assembledCtx = capturedInputs[1]!.extraPinnedContext ?? ""
        expect(assembledCtx).toContain("<operator_role>")
        expect(assembledCtx).toContain("<active_thread>")
        expect(assembledCtx).toContain("<context_bank>")
        expect(assembledCtx).toContain("use only the 1–3 facts")
        expect(assembledCtx).toContain("<colleague_contract>")
        expect(assembledCtx).toContain("Bob (<@U_BOB>)")
        expect(colleagueOut.replyText).not.toContain("Great question!")
        expect(colleagueOut.replyText).toContain("One option is stopping node-4")
        expect(updatedCards[1]).not.toContain("Great question!")
      }).pipe(Effect.provide(ColleagueModeCriticService.DeterministicLive))
  )
})
