// Firm reason: 1 (Effect v4 client Query & Command services for Project-scoped Interactions).
import { Command, Query, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import {
  AttentionInboxResponse,
  AttentionRoutingRulesResponse,
  CreateInteractionResponse,
  EMPTY_ATTENTION_INBOX_RESPONSE,
  EMPTY_PROJECT_INTERACTIONS_RESPONSE,
  InteractionDeliveryChannel,
  InteractionRecord,
  InteractionResumeMode,
  ProjectInteractionsListResponse,
  ResolveInteractionResponse,
  RouteInteractionResponse
} from "@openagentsinc/shared/interactions.ts"
import {
  decodeResponseJson,
  fetchSchemaJson,
  parseHttpErrorMessage
} from "../services/fetchSchemaJson.ts"

export const ProjectInteractionsTag = Query.Tag("openagents/ProjectInteractions")
export const AttentionInboxTag = Query.Tag("openagents/AttentionInbox")
export const AttentionRulesTag = Query.Tag("openagents/AttentionRules")

export const InteractionQueryError = Schema.TaggedStruct("InteractionQueryError", {
  message: Schema.String
})
export type InteractionQueryError = typeof InteractionQueryError.Type

export const InteractionMutationAck = UiSchema.TaggedEnum({
  Ok: { message: Schema.String },
  Failed: { message: Schema.String }
})
export type InteractionMutationAck = typeof InteractionMutationAck.Type

const toQueryError = (err: unknown): InteractionQueryError => ({
  _tag: "InteractionQueryError",
  message: err instanceof Error ? err.message : String(err)
})

export class ProjectInteractionsQuery extends Query.Service<ProjectInteractionsQuery>()(
  "openagents/ProjectInteractionsQuery",
  {
    args: {
      projectId: Schema.String,
      refresh: Schema.Number
    },
    success: ProjectInteractionsListResponse,
    error: InteractionQueryError,
    tags: [ProjectInteractionsTag],
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId }) =>
    Effect.tryPromise({
      try: () =>
        fetchSchemaJson(
          `/api/projects/${encodeURIComponent(projectId)}/interactions`,
          ProjectInteractionsListResponse,
          {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            errorFallback: "Failed to load project interactions"
          }
        ),
      catch: toQueryError
    })
  )

  static readonly layerSsr = this.toLayer(({ projectId }) =>
    Effect.succeed(EMPTY_PROJECT_INTERACTIONS_RESPONSE(projectId))
  )
}

export class CreateProjectInteractionCommand extends Command.Service<CreateProjectInteractionCommand>()(
  "openagents/CreateProjectInteraction",
  {
    args: {
      projectId: Schema.String,
      channel: InteractionDeliveryChannel,
      recipientRef: Schema.optional(Schema.String),
      prompt: Schema.String,
      resumeMode: InteractionResumeMode,
      targetId: Schema.optional(Schema.String)
    },
    success: InteractionMutationAck,
    mode: "queue",
    invalidates: () => [ProjectInteractionsTag]
  }
) {
  static readonly layerBrowser = this.toLayer(
    ({ projectId, channel, recipientRef, prompt, resumeMode, targetId }) =>
      Effect.promise(async (): Promise<InteractionMutationAck> => {
        try {
          const res = await defaultApiHttpBoundary.fetch(
            `/api/projects/${encodeURIComponent(projectId)}/interactions`,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: "application/json"
              },
              credentials: "same-origin",
              body: JSON.stringify({
                channel,
                ...(recipientRef ? { recipientRef } : {}),
                prompt,
                resumeMode,
                ...(targetId ? { targetId } : {})
              }),
              timeoutMs: 15_000
            }
          )
          if (!res.ok) {
            return InteractionMutationAck.Failed({
              message: await parseHttpErrorMessage(res, "Failed to create interaction")
            })
          }
          const decoded = await decodeResponseJson(res, CreateInteractionResponse)
          const deliv = decoded.delivery
          const note =
            deliv.channel === "in_app"
              ? `Created decision card (${decoded.interaction.interactionId}).`
              : deliv.delivered
                ? `Sent [ASK] via ${deliv.channel} to ${deliv.recipient}.`
                : `Created [ASK] for ${deliv.recipient} (${deliv.mode}).`
          return InteractionMutationAck.Ok({ message: note })
        } catch (err) {
          return InteractionMutationAck.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        }
      })
  )

  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(InteractionMutationAck.Ok({ message: "Created interaction." }))
  )
}

export class ResolveProjectInteractionCommand extends Command.Service<ResolveProjectInteractionCommand>()(
  "openagents/ResolveProjectInteraction",
  {
    args: {
      projectId: Schema.String,
      interactionId: Schema.String,
      choiceId: Schema.optional(Schema.String),
      freeformText: Schema.optional(Schema.String),
      injectIntoSession: Schema.Boolean
    },
    success: InteractionMutationAck,
    mode: "queue",
    invalidates: () => [ProjectInteractionsTag]
  }
) {
  static readonly layerBrowser = this.toLayer(
    ({ projectId, interactionId, choiceId, freeformText, injectIntoSession }) =>
      Effect.promise(async (): Promise<InteractionMutationAck> => {
        try {
          const res = await defaultApiHttpBoundary.fetch(
            `/api/projects/${encodeURIComponent(projectId)}/interactions/${encodeURIComponent(
              interactionId
            )}/resolve`,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: "application/json"
              },
              credentials: "same-origin",
              body: JSON.stringify({
                ...(choiceId ? { choiceId } : {}),
                ...(freeformText ? { freeformText } : {}),
                injectIntoSession
              }),
              timeoutMs: 15_000
            }
          )
          if (!res.ok) {
            return InteractionMutationAck.Failed({
              message: await parseHttpErrorMessage(res, "Failed to resolve interaction")
            })
          }
          const decoded = await decodeResponseJson(res, ResolveInteractionResponse)
          return InteractionMutationAck.Ok({
            message: decoded.resumedSession
              ? "Fed decision into session and resumed execution."
              : "Interaction resolved."
          })
        } catch (err) {
          return InteractionMutationAck.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        }
      })
  )

  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(InteractionMutationAck.Ok({ message: "Interaction resolved." }))
  )
}

const WithdrawWireSchema = Schema.Struct({
  interaction: InteractionRecord
})

export class WithdrawProjectInteractionCommand extends Command.Service<WithdrawProjectInteractionCommand>()(
  "openagents/WithdrawProjectInteraction",
  {
    args: {
      projectId: Schema.String,
      interactionId: Schema.String
    },
    success: InteractionMutationAck,
    mode: "queue",
    invalidates: () => [ProjectInteractionsTag]
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, interactionId }) =>
    Effect.promise(async (): Promise<InteractionMutationAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/projects/${encodeURIComponent(projectId)}/interactions/${encodeURIComponent(
            interactionId
          )}/withdraw`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json"
            },
            credentials: "same-origin",
            body: JSON.stringify({}),
            timeoutMs: 15_000
          }
        )
        if (!res.ok) {
          return InteractionMutationAck.Failed({
            message: await parseHttpErrorMessage(res, "Failed to withdraw interaction")
          })
        }
        await decodeResponseJson(res, WithdrawWireSchema)
        return InteractionMutationAck.Ok({ message: "Interaction withdrawn." })
      } catch (err) {
        return InteractionMutationAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )

  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(InteractionMutationAck.Ok({ message: "Interaction withdrawn." }))
  )
}

export class AttentionInboxQuery extends Query.Service<AttentionInboxQuery>()(
  "openagents/AttentionInboxQuery",
  {
    args: {
      refresh: Schema.Number
    },
    success: AttentionInboxResponse,
    error: InteractionQueryError,
    tags: [AttentionInboxTag],
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() =>
    Effect.tryPromise({
      try: () =>
        fetchSchemaJson("/api/projections/attention", AttentionInboxResponse, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          errorFallback: "Failed to load attention inbox"
        }),
      catch: toQueryError
    })
  )

  static readonly layerSsr = this.toLayer(() => Effect.succeed(EMPTY_ATTENTION_INBOX_RESPONSE))
}

export class AttentionRoutingRulesQuery extends Query.Service<AttentionRoutingRulesQuery>()(
  "openagents/AttentionRoutingRulesQuery",
  {
    args: {
      refresh: Schema.Number
    },
    success: AttentionRoutingRulesResponse,
    error: InteractionQueryError,
    tags: [AttentionRulesTag],
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() =>
    Effect.tryPromise({
      try: () =>
        fetchSchemaJson("/api/projections/attention/rules", AttentionRoutingRulesResponse, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          errorFallback: "Failed to load routing rules"
        }),
      catch: toQueryError
    })
  )

  static readonly layerSsr = this.toLayer(() => Effect.succeed({ rules: [] }))
}

export class RouteAttentionInteractionCommand extends Command.Service<RouteAttentionInteractionCommand>()(
  "openagents/RouteAttentionInteraction",
  {
    args: {
      interactionId: Schema.String,
      sourceProjectId: Schema.optional(Schema.String),
      targetProjectId: Schema.String,
      targetConversationId: Schema.optional(Schema.String),
      saveAsRule: Schema.optional(Schema.Boolean),
      senderPattern: Schema.optional(Schema.String)
    },
    success: InteractionMutationAck,
    mode: "queue",
    invalidates: () => [AttentionInboxTag, AttentionRulesTag, ProjectInteractionsTag]
  }
) {
  static readonly layerBrowser = this.toLayer(
    ({
      interactionId,
      saveAsRule,
      senderPattern,
      sourceProjectId,
      targetConversationId,
      targetProjectId
    }) =>
      Effect.promise(async (): Promise<InteractionMutationAck> => {
        try {
          const res = await defaultApiHttpBoundary.fetch(
            `/api/projections/attention/${encodeURIComponent(interactionId)}/route`,
            {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: "application/json"
              },
              credentials: "same-origin",
              body: JSON.stringify({
                ...(sourceProjectId ? { sourceProjectId } : {}),
                targetProjectId,
                ...(targetConversationId ? { targetConversationId } : {}),
                ...(saveAsRule !== undefined ? { saveAsRule } : {}),
                ...(senderPattern ? { senderPattern } : {})
              }),
              timeoutMs: 15_000
            }
          )
          if (!res.ok) {
            return InteractionMutationAck.Failed({
              message: await parseHttpErrorMessage(res, "Failed to route ask")
            })
          }
          const decoded = await decodeResponseJson(res, RouteInteractionResponse)
          return InteractionMutationAck.Ok({
            message: decoded.createdRule
              ? "Routed ask and saved standing routing rule."
              : "Routed ask to target session."
          })
        } catch (err) {
          return InteractionMutationAck.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        }
      })
  )

  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(InteractionMutationAck.Ok({ message: "Routed ask." }))
  )
}

export class DeleteAttentionRoutingRuleCommand extends Command.Service<DeleteAttentionRoutingRuleCommand>()(
  "openagents/DeleteAttentionRoutingRule",
  {
    args: {
      ruleId: Schema.String
    },
    success: InteractionMutationAck,
    mode: "queue",
    invalidates: () => [AttentionRulesTag]
  }
) {
  static readonly layerBrowser = this.toLayer(({ ruleId }) =>
    Effect.promise(async (): Promise<InteractionMutationAck> => {
      try {
        const res = await defaultApiHttpBoundary.fetch(
          `/api/projections/attention/rules/${encodeURIComponent(ruleId)}`,
          {
            method: "DELETE",
            headers: { accept: "application/json" },
            credentials: "same-origin",
            timeoutMs: 15_000
          }
        )
        if (!res.ok) {
          return InteractionMutationAck.Failed({
            message: await parseHttpErrorMessage(res, "Failed to delete rule")
          })
        }
        return InteractionMutationAck.Ok({ message: "Routing rule deleted." })
      } catch (err) {
        return InteractionMutationAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )

  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(InteractionMutationAck.Ok({ message: "Routing rule deleted." }))
  )
}

import {
  ProPrimitivesCommandsBrowser,
  ProPrimitivesCommandsNoop,
  ProPrimitivesQueriesBrowser,
  ProPrimitivesQueriesSsr
} from "./ProPrimitivesQueries.ts"

export const InteractionQueriesBrowser = Layer.mergeAll(
  ProjectInteractionsQuery.layerBrowser,
  AttentionInboxQuery.layerBrowser,
  AttentionRoutingRulesQuery.layerBrowser,
  ProPrimitivesQueriesBrowser
)

export const InteractionQueriesSsr = Layer.mergeAll(
  ProjectInteractionsQuery.layerSsr,
  AttentionInboxQuery.layerSsr,
  AttentionRoutingRulesQuery.layerSsr,
  ProPrimitivesQueriesSsr
)

export const InteractionCommandsBrowser = Layer.mergeAll(
  CreateProjectInteractionCommand.layerBrowser,
  ResolveProjectInteractionCommand.layerBrowser,
  WithdrawProjectInteractionCommand.layerBrowser,
  RouteAttentionInteractionCommand.layerBrowser,
  DeleteAttentionRoutingRuleCommand.layerBrowser,
  ProPrimitivesCommandsBrowser
)

export const InteractionCommandsNoop = Layer.mergeAll(
  CreateProjectInteractionCommand.layerNoop,
  ResolveProjectInteractionCommand.layerNoop,
  WithdrawProjectInteractionCommand.layerNoop,
  RouteAttentionInteractionCommand.layerNoop,
  DeleteAttentionRoutingRuleCommand.layerNoop,
  ProPrimitivesCommandsNoop
)
