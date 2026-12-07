// Firm reason: 1 (Confect / convex-test suite verifying Slack Agent workspace, channel binding, durable thread-session, and compliance activity log persistence).
import { Ref } from "@confect/core"
import workpoolTest from "@convex-dev/workpool/test"
import { describe, expect, it } from "@effect/vitest"
import { convexTest } from "convex-test"
import * as Effect from "effect/Effect"
import convexSchema from "../../confect/_generated/convexSchema"
import refs from "../../confect/_generated/refs"

const confectModules: Record<string, () => Promise<unknown>> = {
  ...import.meta.glob([
    "../../convex/**/*.ts",
    "../../convex/**/*.js",
    "!../../convex/**/*.*.*"
  ]),
  "../../convex/_generated/api.js": async () => ({})
}

const makeHarness = () => {
  const t = convexTest(convexSchema, confectModules)
  workpoolTest.register(t, "workpool")
  return {
    query: <Q extends Ref.AnyQuery>(ref: Q, ...args: Ref.OptionalArgs<Q>) =>
      Ref.runWithCodec(
        ref,
        (args[0] ?? {}) as Ref.Args<Q>,
        (fnRef, encodedArgs) =>
          (t.query as (fn: unknown, a: unknown) => Promise<unknown>)(fnRef, encodedArgs)
      ),
    mutation: <M extends Ref.AnyMutation>(ref: M, ...args: Ref.OptionalArgs<M>) =>
      Ref.runWithCodec(
        ref,
        (args[0] ?? {}) as Ref.Args<M>,
        (fnRef, encodedArgs) =>
          (t.mutation as (fn: unknown, a: unknown) => Promise<unknown>)(fnRef, encodedArgs)
      )
  }
}

describe("Slack Agent Confect Tables & Internal Specs", () => {
  it.effect(
    "persists encrypted workspace tokens, pre-join channel bindings, thread sessions, and activity logs",
    () =>
      Effect.gen(function*() {
        const db = makeHarness()
        const now = 1_796_574_000_000

        const ws = yield* db.mutation(refs.internal.slackAgent.upsertSlackWorkspaceInternal, {
          connectionId: "slkw_01",
          teamId: "team_oa",
          slackTeamId: "T_OA",
          slackTeamName: "OpenAgents HQ",
          botUserId: "U_BOT",
          botUserName: "OpenAgents",
          transportMode: "socket_and_http",
          botTokenEnc: "v1:iv:tag:ct_bot",
          appTokenEnc: "v1:iv:tag:ct_app",
          signingSecretEnc: "v1:iv:tag:ct_sig",
          keyVersion: "v1",
          dmPolicy: "enabled",
          defaultExecutionTarget: "self_hosted_agent_q",
          defaultModel: "agent-q/agent-q",
          teamMonthlyBudgetUsdMicros: 500_000_000,
          teamSpentMonthUsdMicros: 0,
          spentMonthKey: "2026-12",
          defaultChannelBudgetUsdMicros: 100_000_000,
          updatedByAccountId: "acct_owner",
          nowMs: now
        })
        expect(ws.slackTeamName).toBe("OpenAgents HQ")

        const bySlackTeam = yield* db.query(
          refs.internal.slackAgent.getSlackWorkspaceBySlackTeamInternal,
          { slackTeamId: "T_OA" }
        )
        expect(bySlackTeam?.teamId).toBe("team_oa")

        const ch1 = yield* db.mutation(
          refs.internal.slackAgent.upsertSlackChannelBindingInternal,
          {
            bindingId: "slkb_01",
            teamId: "team_oa",
            slackTeamId: "T_OA",
            slackChannelId: "C_ENG",
            slackChannelName: "eng-bugs",
            channelVisibility: "public",
            botJoined: false,
            projectId: "prj_main",
            agentPersonaName: "Q-Eng",
            executionTarget: "self_hosted_agent_q",
            model: "agent-q/agent-q",
            ambientMode: "active",
            ambientWindowMessages: 100,
            unmentionedCount: 0,
            allowSlackConnectReplies: false,
            allowGuestInvocations: false,
            allowPersonalConnectors: true,
            invocationPolicy: "workspace_members",
            monthlyBudgetUsdMicros: 100_000_000,
            spentMonthUsdMicros: 0,
            spentMonthKey: "2026-12",
            updatedByAccountId: "acct_owner",
            nowMs: now
          }
        )
        expect(ch1.revision).toBe(1)

        const thread = yield* db.mutation(
          refs.internal.slackAgent.upsertSlackThreadSessionInternal,
          {
            threadKey: "T_OA:C_ENG:1796574000.000100",
            teamId: "team_oa",
            slackTeamId: "T_OA",
            slackChannelId: "C_ENG",
            threadTs: "1796574000.000100",
            sessionId: "conv_slack_1",
            projectId: "prj_main",
            personaName: "Q-Eng",
            executionTarget: "self_hosted_agent_q",
            model: "agent-q/agent-q",
            tainted: false,
            archived: false,
            nowMs: now
          }
        )
        expect(thread.sessionId).toBe("conv_slack_1")

        yield* db.mutation(refs.internal.slackAgent.upsertSlackActivityInternal, {
          activityId: "slka_01",
          teamId: "team_oa",
          slackChannelId: "C_ENG",
          slackChannelName: "eng-bugs",
          threadTs: "1796574000.000100",
          sessionId: "conv_slack_1",
          surface: "thread",
          actorSlackUserId: "U_CHRIS",
          actorLabel: "chris",
          executionTarget: "self_hosted_agent_q",
          model: "agent-q/agent-q",
          tainted: false,
          status: "completed",
          costUsdMicros: 0,
          summary: "Fixed bug -> Done",
          nowMs: now
        })

        const logs = yield* db.query(refs.internal.slackAgent.listSlackActivityByTeamInternal, {
          teamId: "team_oa",
          limit: 10
        })
        expect(logs.length).toBe(1)
        expect(logs[0]?.costUsdMicros).toBe(0)
      })
  )
})
