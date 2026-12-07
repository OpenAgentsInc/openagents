// Firm reason: 1 (Focused @effect/ui host component connecting GlobalAttentionInboxPanel to AttentionInboxQuery, AttentionRoutingRulesQuery, and mutation commands, #14384).
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { EMPTY_ATTENTION_INBOX_RESPONSE } from "@openagentsinc/shared/interactions.ts"
import {
  AttentionTargetProjectItem,
  AttentionTargetSessionItem,
  GlobalAttentionInboxPanel
} from "@openagentsinc/ui/workbench"
import { Alert } from "@openagentsinc/ui/primitives"
import {
  AttentionRoutingRulesQuery,
  CreateAttentionRoutingRuleCommand,
  DeleteAttentionRoutingRuleCommand,
  RouteAttentionInteractionCommand
} from "../queries/AttentionRoutingQueries.ts"
import {
  AttentionInboxQuery,
  ResolveProjectInteractionCommand
} from "../queries/InteractionQueries.ts"

export const GlobalAttentionInboxHostProps = Schema.Struct({
  refresh: Schema.Number,
  projects: Schema.Array(AttentionTargetProjectItem),
  sessions: Schema.Array(AttentionTargetSessionItem),
  currentAccountId: Schema.NullOr(Schema.String),
  currentUserEmail: Schema.NullOr(Schema.String)
})
export type GlobalAttentionInboxHostProps = typeof GlobalAttentionInboxHostProps.Type

export const GlobalAttentionInboxHostModel = Schema.Struct({
  localRefreshNonce: Schema.Number,
  busyInteractionId: Schema.NullOr(Schema.String),
  creatingRule: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String)
})
export type GlobalAttentionInboxHostModel = typeof GlobalAttentionInboxHostModel.Type

export const GlobalAttentionInboxHostMessage = UiSchema.TaggedEnum({
  RequestedResolveInteraction: {
    interactionId: Schema.String,
    projectId: Schema.optional(Schema.String),
    choiceId: Schema.optional(Schema.String),
    freeformText: Schema.optional(Schema.String),
    injectIntoSession: Schema.Boolean
  },
  RequestedRouteInteraction: {
    interactionId: Schema.String,
    sourceProjectId: Schema.optional(Schema.String),
    targetProjectId: Schema.String,
    targetConversationId: Schema.optional(Schema.String),
    saveAsRule: Schema.Boolean,
    senderPattern: Schema.optional(Schema.String)
  },
  RequestedCreateRule: {
    senderPattern: Schema.String,
    subjectContains: Schema.optional(Schema.String),
    targetProjectId: Schema.String,
    targetConversationId: Schema.optional(Schema.String)
  },
  RequestedDeleteRule: { ruleId: Schema.String },
  SettledMutation: { ok: Schema.Boolean, message: Schema.String },
  RequestedOpenSession: { conversationId: Schema.String }
})
export type GlobalAttentionInboxHostMessage = typeof GlobalAttentionInboxHostMessage.Type

export const GlobalAttentionInboxHostEvents = UiSchema.TaggedEnum({
  RequestedOpenSession: { conversationId: Schema.String }
})
export type GlobalAttentionInboxHostEvents = typeof GlobalAttentionInboxHostEvents.Type

export const GlobalAttentionInboxHost = Html.component({
  name: "GlobalAttentionInboxHost",
  props: GlobalAttentionInboxHostProps,
  model: GlobalAttentionInboxHostModel,
  message: GlobalAttentionInboxHostMessage,
  events: GlobalAttentionInboxHostEvents,
  restore: false,
  queries: {
    inbox: {
      query: AttentionInboxQuery,
      args: ({ props, model }) => ({
        refresh: props.refresh + model.localRefreshNonce
      })
    },
    rules: {
      query: AttentionRoutingRulesQuery,
      args: ({ props, model }) => ({
        refresh: props.refresh + model.localRefreshNonce
      })
    }
  }
}).make({
  init: () => ({
    localRefreshNonce: 0,
    busyInteractionId: null,
    creatingRule: false,
    notice: null,
    error: null
  }),

  update: {
    RequestedResolveInteraction: (
      $,
      { interactionId, projectId, choiceId, freeformText, injectIntoSession }
    ) => {
      const targetProj = projectId || $.props.projects[0]?.id || ""
      if (!targetProj) {
        return $.evolve({ error: "Select or create a project before resolving this ask." })
      }
      return $.evolve({ busyInteractionId: interactionId, error: null, notice: null }).run(
        Command.map(
          ResolveProjectInteractionCommand.make({
            projectId: targetProj,
            interactionId,
            ...(choiceId !== undefined ? { choiceId } : {}),
            ...(freeformText !== undefined ? { freeformText } : {}),
            injectIntoSession
          }),
          (result) =>
            GlobalAttentionInboxHostMessage.SettledMutation({
              ok: result._tag === "Ok",
              message: result.message
            })
        )
      )
    },

    RequestedRouteInteraction: (
      $,
      { interactionId, sourceProjectId, targetProjectId, targetConversationId, saveAsRule, senderPattern }
    ) =>
      $.evolve({ busyInteractionId: interactionId, error: null, notice: null }).run(
        Command.map(
          RouteAttentionInteractionCommand.make({
            interactionId,
            ...(sourceProjectId !== undefined ? { sourceProjectId } : {}),
            targetProjectId,
            ...(targetConversationId !== undefined ? { targetConversationId } : {}),
            saveAsRule,
            ...(senderPattern !== undefined ? { senderPattern } : {})
          }),
          (result) =>
            GlobalAttentionInboxHostMessage.SettledMutation({
              ok: result._tag === "Ok",
              message: result.message
            })
        )
      ),

    RequestedCreateRule: (
      $,
      { senderPattern, subjectContains, targetProjectId, targetConversationId }
    ) =>
      $.evolve({ creatingRule: true, error: null, notice: null }).run(
        Command.map(
          CreateAttentionRoutingRuleCommand.make({
            senderPattern,
            ...(subjectContains !== undefined ? { subjectContains } : {}),
            targetProjectId,
            ...(targetConversationId !== undefined ? { targetConversationId } : {})
          }),
          (result) =>
            GlobalAttentionInboxHostMessage.SettledMutation({
              ok: result._tag === "Ok",
              message: result.message
            })
        )
      ),

    RequestedDeleteRule: ($, { ruleId }) =>
      $.evolve({ creatingRule: true, error: null, notice: null }).run(
        Command.map(
          DeleteAttentionRoutingRuleCommand.make({ ruleId }),
          (result) =>
            GlobalAttentionInboxHostMessage.SettledMutation({
              ok: result._tag === "Ok",
              message: result.message
            })
        )
      ),

    SettledMutation: ($, { ok, message }) =>
      !ok
        ? $.evolve({
            busyInteractionId: null,
            creatingRule: false,
            error: message,
            notice: null
          })
        : $.evolve({
            busyInteractionId: null,
            creatingRule: false,
            localRefreshNonce: $.model.localRefreshNonce + 1,
            error: null,
            notice: message
          }),

    RequestedOpenSession: ($, { conversationId }) =>
      $.emit(GlobalAttentionInboxHostEvents.RequestedOpenSession({ conversationId }))
  },

  view: (h, model) => {
    const inboxRes = h.queries.inbox
    const rulesRes = h.queries.rules
    const inboxSnap = AsyncResult.isSuccess(inboxRes)
      ? inboxRes.value
      : EMPTY_ATTENTION_INBOX_RESPONSE
    const rulesSnap = AsyncResult.isSuccess(rulesRes) ? rulesRes.value.rules : []

    return h.div
      .attrs({ "data-testid": "global-attention-inbox-host" })
      .class("flex-1 overflow-y-auto bg-background")
      .children(
        model.error
          ? h.div.class("mx-auto max-w-4xl px-4 pt-4").children(
              Alert(h, {
                color: "danger",
                variant: "soft",
                title: "Action failed",
                description: model.error
              })
            )
          : null,
        model.notice
          ? h.div
              .attrs({ "data-testid": "global-attention-notice" })
              .class("mx-auto max-w-4xl px-4 pt-4")
              .children(
                Alert(h, {
                  color: "primary",
                  variant: "soft",
                  title: "Updated",
                  description: model.notice
                })
              )
          : null,
        GlobalAttentionInboxPanel(h, {
          key: "global-attention-inbox-panel",
          props: {
            interactions: inboxSnap.interactions,
            rules: rulesSnap,
            projects: h.props.projects,
            sessions: h.props.sessions,
            currentAccountId: h.props.currentAccountId,
            currentUserEmail: h.props.currentUserEmail,
            busyInteractionId: model.busyInteractionId,
            creatingRule: model.creatingRule
          },
          onEmit: {
            RequestedResolveInteraction: (ev) =>
              GlobalAttentionInboxHostMessage.RequestedResolveInteraction(ev),
            RequestedRouteInteraction: (ev) =>
              GlobalAttentionInboxHostMessage.RequestedRouteInteraction(ev),
            RequestedCreateRule: (ev) =>
              GlobalAttentionInboxHostMessage.RequestedCreateRule(ev),
            RequestedDeleteRule: (ev) =>
              GlobalAttentionInboxHostMessage.RequestedDeleteRule(ev),
            RequestedOpenSession: (ev) =>
              GlobalAttentionInboxHostMessage.RequestedOpenSession(ev)
          }
        })
      )
  }
})
