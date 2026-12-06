// Firm reason: 1 (Focused @effect/ui host component isolating ProjectInteractionsQuery and interaction commands from ProjectWorkspacePage.ts).
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  EMPTY_PROJECT_INTERACTIONS_RESPONSE,
  InteractionDeliveryChannel,
  InteractionResumeMode
} from "@openagentsinc/shared/interactions.ts"
import { ProjectInteractionsPanel } from "@openagentsinc/ui/workbench"
import {
  CreateProjectInteractionCommand,
  InteractionMutationAck,
  ProjectInteractionsQuery,
  ResolveProjectInteractionCommand,
  WithdrawProjectInteractionCommand
} from "../queries/InteractionQueries.ts"

export const ProjectInteractionsHostProps = Schema.Struct({
  projectId: Schema.String,
  refresh: Schema.Number,
  defaultTargetConversationId: Schema.NullOr(Schema.String)
})
export type ProjectInteractionsHostProps = typeof ProjectInteractionsHostProps.Type

export const ProjectInteractionsHostModel = Schema.Struct({
  localRefreshNonce: Schema.Number,
  busyInteractionId: Schema.NullOr(Schema.String),
  creatingAsk: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
})
export type ProjectInteractionsHostModel = typeof ProjectInteractionsHostModel.Type

export const ProjectInteractionsHostMessage = UiSchema.TaggedEnum({
  RequestedCreateInteraction: {
    channel: InteractionDeliveryChannel,
    recipientRef: Schema.optional(Schema.String),
    prompt: Schema.String,
    resumeMode: InteractionResumeMode,
    targetId: Schema.optional(Schema.String)
  },
  RequestedResolveInteraction: {
    interactionId: Schema.String,
    choiceId: Schema.optional(Schema.String),
    freeformText: Schema.optional(Schema.String),
    injectIntoSession: Schema.Boolean
  },
  RequestedWithdrawInteraction: { interactionId: Schema.String },
  SettledMutation: { result: InteractionMutationAck },
  RequestedOpenSession: { conversationId: Schema.String }
})
export type ProjectInteractionsHostMessage = typeof ProjectInteractionsHostMessage.Type

export const ProjectInteractionsHostEvents = UiSchema.TaggedEnum({
  RequestedOpenSession: { conversationId: Schema.String },
  ChangedInteractions: { notice: Schema.String },
  InteractionError: { message: Schema.String }
})
export type ProjectInteractionsHostEvents = typeof ProjectInteractionsHostEvents.Type

export const ProjectInteractionsHost = Html.component({
  name: "ProjectInteractionsHost",
  props: ProjectInteractionsHostProps,
  model: ProjectInteractionsHostModel,
  message: ProjectInteractionsHostMessage,
  events: ProjectInteractionsHostEvents,
  restore: false,
  queries: {
    interactions: {
      query: ProjectInteractionsQuery,
      args: ({ props, model }) => ({
        projectId: props.projectId,
        refresh: props.refresh + model.localRefreshNonce
      })
    }
  }
}).make({
  init: () => ({
    localRefreshNonce: 0,
    busyInteractionId: null,
    creatingAsk: false,
    error: null
  }),

  update: {
    RequestedCreateInteraction: ($, { channel, recipientRef, prompt, resumeMode, targetId }) =>
      $.evolve({ creatingAsk: true, error: null }).run(
        Command.map(
          CreateProjectInteractionCommand.make({
            projectId: $.props.projectId,
            channel,
            ...(recipientRef !== undefined ? { recipientRef } : {}),
            prompt,
            resumeMode,
            ...(targetId !== undefined ? { targetId } : {})
          }),
          (result) => ProjectInteractionsHostMessage.SettledMutation({ result })
        )
      ),

    RequestedResolveInteraction: ($, { interactionId, choiceId, freeformText, injectIntoSession }) =>
      $.evolve({ busyInteractionId: interactionId, error: null }).run(
        Command.map(
          ResolveProjectInteractionCommand.make({
            projectId: $.props.projectId,
            interactionId,
            ...(choiceId !== undefined ? { choiceId } : {}),
            ...(freeformText !== undefined ? { freeformText } : {}),
            injectIntoSession
          }),
          (result) => ProjectInteractionsHostMessage.SettledMutation({ result })
        )
      ),

    RequestedWithdrawInteraction: ($, { interactionId }) =>
      $.evolve({ busyInteractionId: interactionId, error: null }).run(
        Command.map(
          WithdrawProjectInteractionCommand.make({
            projectId: $.props.projectId,
            interactionId
          }),
          (result) => ProjectInteractionsHostMessage.SettledMutation({ result })
        )
      ),

    SettledMutation: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({
            busyInteractionId: null,
            creatingAsk: false,
            error: result.message
          }).emit(ProjectInteractionsHostEvents.InteractionError({ message: result.message }))
        : $.evolve({
            busyInteractionId: null,
            creatingAsk: false,
            localRefreshNonce: $.model.localRefreshNonce + 1,
            error: null
          }).emit(ProjectInteractionsHostEvents.ChangedInteractions({ notice: result.message })),

    RequestedOpenSession: ($, { conversationId }) =>
      $.emit(ProjectInteractionsHostEvents.RequestedOpenSession({ conversationId }))
  },

  view: (h, model) => {
    const res = h.queries.interactions
    const snap = AsyncResult.isSuccess(res)
      ? res.value
      : EMPTY_PROJECT_INTERACTIONS_RESPONSE(h.props.projectId)

    return ProjectInteractionsPanel(h, {
      key: `project-interactions-panel-${h.props.projectId}`,
      props: {
        interactions: snap.interactions,
        busyInteractionId: model.busyInteractionId,
        creatingAsk: model.creatingAsk,
        defaultTargetConversationId: h.props.defaultTargetConversationId
      },
      onEmit: {
        RequestedCreateInteraction: (ev) =>
          ProjectInteractionsHostMessage.RequestedCreateInteraction(ev),
        RequestedResolveInteraction: (ev) =>
          ProjectInteractionsHostMessage.RequestedResolveInteraction(ev),
        RequestedWithdrawInteraction: ({ interactionId }) =>
          ProjectInteractionsHostMessage.RequestedWithdrawInteraction({ interactionId }),
        RequestedOpenSession: ({ conversationId }) =>
          ProjectInteractionsHostMessage.RequestedOpenSession({ conversationId })
      }
    })
  }
})
