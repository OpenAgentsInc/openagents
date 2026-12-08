// Client host controller mounting TeamOperatorsPanel inside TeamsPage (Phase O1 #14563).
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema, Stream } from "effect"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { extractMessageFromRawBody } from "@openagentsinc/shared/error-format.ts"
import {
  OperatorInboxOutboundPolicy,
  OperatorRoleTemplateId,
  OperatorStatus,
  PromiseSourceSurface,
  TeamOperatorsOverviewResponse
} from "@openagentsinc/shared/operator-roles.ts"
import { SlackExecutionTarget } from "@openagentsinc/shared/slack-agent.ts"
import { TeamOperatorsPanel } from "@openagentsinc/ui/workbench"

export const TeamOperatorsHostProps = Schema.Struct({
  teamId: Schema.String,
  teamName: Schema.String,
  canManage: Schema.Boolean
})
export type TeamOperatorsHostProps = typeof TeamOperatorsHostProps.Type

const LoadOperatorsResult = UiSchema.TaggedEnum({
  Loaded: { overview: TeamOperatorsOverviewResponse },
  Failed: { message: Schema.String }
})
type LoadOperatorsResult = typeof LoadOperatorsResult.Type

const OperatorsMutationResult = UiSchema.TaggedEnum({
  Succeeded: { notice: Schema.String },
  Failed: { message: Schema.String }
})
type OperatorsMutationResult = typeof OperatorsMutationResult.Type

const TeamOperatorsHostModel = Schema.Struct({
  loadedTeamId: Schema.String,
  overview: Schema.NullOr(TeamOperatorsOverviewResponse),
  loading: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})

const TeamOperatorsHostMessage = UiSchema.TaggedEnum({
  AutoLoad: { teamId: Schema.String },
  SettledLoad: { result: LoadOperatorsResult },
  SettledMutation: { result: OperatorsMutationResult },
  RequestedRefresh: {},
  RequestedHireOperator: {
    templateId: OperatorRoleTemplateId,
    displayName: Schema.String,
    roleTitle: Schema.String,
    mission: Schema.String,
    goals: Schema.Array(Schema.Struct({ title: Schema.String, successCriteria: Schema.String })),
    ownedSlackChannelIds: Schema.Array(Schema.String),
    inboxEnabled: Schema.Boolean,
    inboxEmail: Schema.String,
    outboundPolicy: OperatorInboxOutboundPolicy,
    executionTarget: SlackExecutionTarget,
    baseModel: Schema.String,
    stakeholderName: Schema.String,
    stakeholderRole: Schema.String,
    monthlyBudgetUsdMicros: Schema.Number,
    ambientInterjectThreshold: Schema.Number,
    runOnboardingDiscovery: Schema.Boolean
  },
  RequestedSetOperatorStatus: { operatorId: Schema.String, status: OperatorStatus },
  RequestedRunDiscovery: { operatorId: Schema.String },
  RequestedCreatePromise: {
    operatorId: Schema.String,
    title: Schema.String,
    outcomeDefinition: Schema.String,
    promisedToLabel: Schema.String,
    sourceSurface: PromiseSourceSurface
  },
  RequestedVerifyPromise: { promiseId: Schema.String, closedEvidenceRef: Schema.String },
  RequestedSnoozePromise: { promiseId: Schema.String, snoozeMs: Schema.Number },
  RequestedCancelPromise: { promiseId: Schema.String },
  RequestedSweepPromises: {},
  RequestedCompleteHandoff: { handoffId: Schema.String, closedEvidenceRef: Schema.String }
})
type TeamOperatorsHostMessage = typeof TeamOperatorsHostMessage.Type

const decodeOverviewJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(TeamOperatorsOverviewResponse)
)

const readHttpError = (status: number, rawBody: string, fallback: string): string => {
  const msg = extractMessageFromRawBody(rawBody)
  return msg.length > 0 ? msg : `${fallback} (HTTP ${status})`
}

const LoadOperatorsCmd = Command.make(
  "openagents/TeamOperatorsLoad",
  { args: { teamId: Schema.String }, mode: "switch" },
  ({ teamId }) =>
    Effect.promise(async () => {
      try {
        const res = await defaultApiHttpBoundary.request({
          method: "GET",
          url: `/api/teams/${encodeURIComponent(teamId)}/operators`,
          credentials: "same-origin",
          cache: "no-store",
          timeoutMs: 15_000
        })
        if (!res.ok) {
          return TeamOperatorsHostMessage.SettledLoad({
            result: LoadOperatorsResult.Failed({
              message: readHttpError(res.status, res.text, "Failed to load Operators")
            })
          })
        }
        const overview = decodeOverviewJson(res.text)
        return TeamOperatorsHostMessage.SettledLoad({
          result: LoadOperatorsResult.Loaded({ overview })
        })
      } catch (err) {
        return TeamOperatorsHostMessage.SettledLoad({
          result: LoadOperatorsResult.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        })
      }
    })
)

const MutateOperatorsCmd = Command.make(
  "openagents/TeamOperatorsMutate",
  {
    args: {
      method: Schema.Literals(["POST", "PATCH"]),
      url: Schema.String,
      bodyJson: Schema.String,
      successNotice: Schema.String
    },
    mode: "switch"
  },
  ({ method, url, bodyJson, successNotice }) =>
    Effect.promise(async () => {
      try {
        const res = await defaultApiHttpBoundary.request({
          method,
          url,
          headers: { "content-type": "application/json" },
          textBody: bodyJson,
          credentials: "same-origin",
          timeoutMs: 15_000
        })
        if (!res.ok) {
          return TeamOperatorsHostMessage.SettledMutation({
            result: OperatorsMutationResult.Failed({
              message: readHttpError(res.status, res.text, "Operator action failed")
            })
          })
        }
        return TeamOperatorsHostMessage.SettledMutation({
          result: OperatorsMutationResult.Succeeded({ notice: successNotice })
        })
      } catch (err) {
        return TeamOperatorsHostMessage.SettledMutation({
          result: OperatorsMutationResult.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        })
      }
    })
)

export const TeamOperatorsHost = Html.component({
  name: "TeamOperatorsHost",
  props: TeamOperatorsHostProps,
  model: TeamOperatorsHostModel,
  message: TeamOperatorsHostMessage,
  restore: (model) => ({
    ...model,
    loadedTeamId: "",
    loading: false,
    busy: false,
    error: null,
    notice: null
  })
}).make({
  init: () => ({
    loadedTeamId: "",
    overview: null,
    loading: false,
    busy: false,
    error: null,
    notice: null
  }),

  subscriptions: ({ props, model }) => {
    if (!props.teamId || model.loadedTeamId === props.teamId || model.loading) return []
    return [
      Subscription.make(
        `openagents/TeamOperatorsAutoLoad/${props.teamId}`,
        Stream.make(TeamOperatorsHostMessage.AutoLoad({ teamId: props.teamId }))
      )
    ]
  },

  update: {
    AutoLoad: ($, { teamId }) =>
      $.evolve({ loadedTeamId: teamId, loading: true, error: null }).run(
        LoadOperatorsCmd.make({ teamId })
      ),

    SettledLoad: ($, { result }) =>
      result._tag === "Loaded"
        ? $.evolve({ loading: false, overview: result.overview, error: null })
        : $.evolve({ loading: false, error: result.message }),

    SettledMutation: ($, { result }) =>
      result._tag === "Succeeded"
        ? $.evolve({ busy: false, error: null, notice: result.notice }).run(
            LoadOperatorsCmd.make({ teamId: $.props.teamId })
          )
        : $.evolve({ busy: false, error: result.message }),

    RequestedRefresh: ($) =>
      $.evolve({ loading: true, error: null }).run(
        LoadOperatorsCmd.make({ teamId: $.props.teamId })
      ),

    RequestedHireOperator: ($, payload) => {
      const nowMs = Date.now()
      const body = {
        templateId: payload.templateId,
        displayName: payload.displayName,
        roleTitle: payload.roleTitle,
        mission: payload.mission,
        firstMonthGoals: payload.goals,
        ownedSlackChannelIds: payload.ownedSlackChannelIds,
        inbox: payload.inboxEnabled
          ? {
              enabled: true,
              emailAddress: payload.inboxEmail,
              displayName: payload.displayName,
              allowedInboundPolicy: "any_verified_spf_dkim" as const,
              allowedOutboundPolicy: payload.outboundPolicy,
              allowlistedDomains: []
            }
          : null,
        executionTarget: payload.executionTarget,
        baseModel: payload.baseModel,
        stakeholderMap:
          payload.stakeholderName.length > 0
            ? [
                {
                  stakeholderId: `stk_${nowMs}`,
                  displayName: payload.stakeholderName,
                  orgRole: payload.stakeholderRole || "Hiring Manager",
                  ownedDomains: [payload.roleTitle],
                  communicationStyleNotes: ["Concise colleague updates"],
                  reviewAuthorityDomains: ["high_stakes_approvals"],
                  updatedMs: nowMs
                }
              ]
            : [],
        monthlyBudgetUsdMicros: payload.monthlyBudgetUsdMicros,
        ambientInterjectThreshold: payload.ambientInterjectThreshold,
        runOnboardingDiscovery: payload.runOnboardingDiscovery
      }
      return $.evolve({ busy: true, error: null, notice: null }).run(
        MutateOperatorsCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/operators`,
          bodyJson: JSON.stringify(body),
          successNotice: `Hired ${payload.displayName}.`
        })
      )
    },

    RequestedSetOperatorStatus: ($, { operatorId, status }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        MutateOperatorsCmd.make({
          method: "PATCH",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/operators/${encodeURIComponent(operatorId)}`,
          bodyJson: JSON.stringify({ status }),
          successNotice: `Updated operator status to ${status}.`
        })
      ),

    RequestedRunDiscovery: ($, { operatorId }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        MutateOperatorsCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/operators/${encodeURIComponent(operatorId)}/discovery`,
          bodyJson: "{}",
          successNotice: "Completed onboarding discovery and seeded starter promises."
        })
      ),

    RequestedCreatePromise: ($, payload) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        MutateOperatorsCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/operators/promises`,
          bodyJson: JSON.stringify({
            operatorId: payload.operatorId,
            title: payload.title,
            outcomeDefinition: payload.outcomeDefinition,
            sourceSurface: payload.sourceSurface,
            sourceThreadRef: `web:${$.props.teamId}`,
            promisedToLabel: payload.promisedToLabel,
            dueAtMs: Date.now() + 24 * 60 * 60 * 1_000
          }),
          successNotice: `Added promise "${payload.title}".`
        })
      ),

    RequestedVerifyPromise: ($, { promiseId, closedEvidenceRef }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        MutateOperatorsCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/operators/promises/${encodeURIComponent(promiseId)}/verify`,
          bodyJson: JSON.stringify({ closedEvidenceRef }),
          successNotice: "Marked promise verified done."
        })
      ),

    RequestedSnoozePromise: ($, { promiseId, snoozeMs }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        MutateOperatorsCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/operators/promises/${encodeURIComponent(promiseId)}/snooze`,
          bodyJson: JSON.stringify({ snoozeMs }),
          successNotice: "Snoozed promise follow-up by 4 hours."
        })
      ),

    RequestedCancelPromise: ($, { promiseId }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        MutateOperatorsCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/operators/promises/${encodeURIComponent(promiseId)}/cancel`,
          bodyJson: "{}",
          successNotice: "Cancelled promise."
        })
      ),

    RequestedSweepPromises: ($) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        MutateOperatorsCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/operators/promises/sweep`,
          bodyJson: "{}",
          successNotice: "Swept due promises."
        })
      ),

    RequestedCompleteHandoff: ($, { handoffId, closedEvidenceRef }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        MutateOperatorsCmd.make({
          method: "POST",
          url: `/api/teams/${encodeURIComponent($.props.teamId)}/operators/handoffs/${encodeURIComponent(handoffId)}/complete`,
          bodyJson: JSON.stringify({ closedEvidenceRef }),
          successNotice: "Completed handoff and closed correlated promise."
        })
      )
  },

  view: (h, model) => {
    const props = h.props
    return TeamOperatorsPanel(h, {
      key: `team-operators-panel-${props.teamId}`,
      props: {
        teamId: props.teamId,
        teamName: props.teamName,
        canManage: props.canManage,
        overview: model.overview,
        loading: model.loading,
        busy: model.busy,
        error: model.error,
        notice: model.notice
      },
      onEmit: {
        RequestedRefresh: () => TeamOperatorsHostMessage.RequestedRefresh(),
        RequestedHireOperator: (ev) => TeamOperatorsHostMessage.RequestedHireOperator(ev),
        RequestedSetOperatorStatus: (ev) => TeamOperatorsHostMessage.RequestedSetOperatorStatus(ev),
        RequestedRunDiscovery: (ev) => TeamOperatorsHostMessage.RequestedRunDiscovery(ev),
        RequestedCreatePromise: (ev) => TeamOperatorsHostMessage.RequestedCreatePromise(ev),
        RequestedVerifyPromise: (ev) => TeamOperatorsHostMessage.RequestedVerifyPromise(ev),
        RequestedSnoozePromise: (ev) => TeamOperatorsHostMessage.RequestedSnoozePromise(ev),
        RequestedCancelPromise: (ev) => TeamOperatorsHostMessage.RequestedCancelPromise(ev),
        RequestedSweepPromises: () => TeamOperatorsHostMessage.RequestedSweepPromises(),
        RequestedCompleteHandoff: (ev) => TeamOperatorsHostMessage.RequestedCompleteHandoff(ev)
      }
    })
  }
})
