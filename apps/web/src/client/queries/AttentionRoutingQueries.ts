// Firm reason: 1 (Effect v4 client Query & Command services for Global Attention Inbox routing rules and session routing, #14384).
import { Command, Query, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import {
  AttentionRoutingRule,
  AttentionRoutingRulesResponse,
  RouteInteractionResponse
} from "@openagentsinc/shared/interactions.ts"
import {
  decodeResponseJson,
  fetchSchemaJson,
  parseHttpErrorMessage
} from "../services/fetchSchemaJson.ts"

export const AttentionRoutingTag = Query.Tag("openagents/ProjectInteractions")

export const AttentionRoutingQueryError = Schema.TaggedStruct("AttentionRoutingQueryError", {
  message: Schema.String
})
export type AttentionRoutingQueryError = typeof AttentionRoutingQueryError.Type

export const AttentionRoutingMutationAck = UiSchema.TaggedEnum({
  Ok: { message: Schema.String },
  Failed: { message: Schema.String }
})
export type AttentionRoutingMutationAck = typeof AttentionRoutingMutationAck.Type

const toQueryError = (err: unknown): AttentionRoutingQueryError => ({
  _tag: "AttentionRoutingQueryError",
  message: err instanceof Error ? err.message : String(err)
})

const CreateRuleWireSchema = Schema.Struct({
  rule: AttentionRoutingRule
})

const DeleteRuleWireSchema = Schema.Struct({
  deleted: Schema.Boolean
})

export class AttentionRoutingRulesQuery extends Query.Service<AttentionRoutingRulesQuery>()(
  "openagents/AttentionRoutingRulesQuery",
  {
    args: {
      refresh: Schema.Number
    },
    success: AttentionRoutingRulesResponse,
    error: AttentionRoutingQueryError,
    tags: [AttentionRoutingTag],
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() =>
    Effect.tryPromise({
      try: () =>
        fetchSchemaJson(
          "/api/projections/attention/rules",
          AttentionRoutingRulesResponse,
          {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            errorFallback: "Failed to load attention routing rules"
          }
        ),
      catch: toQueryError
    })
  )

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({ rules: [] })
  )
}

export class CreateAttentionRoutingRuleCommand extends Command.Service<CreateAttentionRoutingRuleCommand>()(
  "openagents/CreateAttentionRoutingRule",
  {
    args: {
      senderPattern: Schema.String,
      subjectContains: Schema.optional(Schema.String),
      targetProjectId: Schema.String,
      targetConversationId: Schema.optional(Schema.String)
    },
    success: AttentionRoutingMutationAck,
    mode: "queue",
    invalidates: () => [AttentionRoutingTag]
  }
) {
  static readonly layerBrowser = this.toLayer((args) =>
    Effect.promise(async (): Promise<AttentionRoutingMutationAck> => {
      try {
        const res = await fetch("/api/projections/attention/rules", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          credentials: "same-origin",
          body: JSON.stringify({
            senderPattern: args.senderPattern,
            ...(args.subjectContains ? { subjectContains: args.subjectContains } : {}),
            targetProjectId: args.targetProjectId,
            ...(args.targetConversationId
              ? { targetConversationId: args.targetConversationId }
              : {})
          })
        })
        if (!res.ok) {
          return AttentionRoutingMutationAck.Failed({
            message: await parseHttpErrorMessage(res, "Failed to save routing rule")
          })
        }
        const out = await decodeResponseJson(res, CreateRuleWireSchema)
        return AttentionRoutingMutationAck.Ok({
          message: `Saved routing rule for "${out.rule.senderPattern}".`
        })
      } catch (err) {
        return AttentionRoutingMutationAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )

  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(AttentionRoutingMutationAck.Ok({ message: "Saved routing rule." }))
  )
}

export class DeleteAttentionRoutingRuleCommand extends Command.Service<DeleteAttentionRoutingRuleCommand>()(
  "openagents/DeleteAttentionRoutingRule",
  {
    args: {
      ruleId: Schema.String
    },
    success: AttentionRoutingMutationAck,
    mode: "queue",
    invalidates: () => [AttentionRoutingTag]
  }
) {
  static readonly layerBrowser = this.toLayer(({ ruleId }) =>
    Effect.promise(async (): Promise<AttentionRoutingMutationAck> => {
      try {
        const res = await fetch(
          `/api/projections/attention/rules/${encodeURIComponent(ruleId)}`,
          {
            method: "DELETE",
            headers: { accept: "application/json" },
            credentials: "same-origin"
          }
        )
        if (!res.ok) {
          return AttentionRoutingMutationAck.Failed({
            message: await parseHttpErrorMessage(res, "Failed to delete routing rule")
          })
        }
        await decodeResponseJson(res, DeleteRuleWireSchema)
        return AttentionRoutingMutationAck.Ok({ message: "Removed routing rule." })
      } catch (err) {
        return AttentionRoutingMutationAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )

  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(AttentionRoutingMutationAck.Ok({ message: "Removed routing rule." }))
  )
}

export class RouteAttentionInteractionCommand extends Command.Service<RouteAttentionInteractionCommand>()(
  "openagents/RouteAttentionInteraction",
  {
    args: {
      interactionId: Schema.String,
      sourceProjectId: Schema.optional(Schema.String),
      targetProjectId: Schema.String,
      targetConversationId: Schema.optional(Schema.String),
      saveAsRule: Schema.Boolean,
      senderPattern: Schema.optional(Schema.String)
    },
    success: AttentionRoutingMutationAck,
    mode: "queue",
    invalidates: () => [AttentionRoutingTag]
  }
) {
  static readonly layerBrowser = this.toLayer((args) =>
    Effect.promise(async (): Promise<AttentionRoutingMutationAck> => {
      try {
        const res = await fetch(
          `/api/projections/attention/${encodeURIComponent(args.interactionId)}/route`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json"
            },
            credentials: "same-origin",
            body: JSON.stringify({
              ...(args.sourceProjectId ? { sourceProjectId: args.sourceProjectId } : {}),
              targetProjectId: args.targetProjectId,
              ...(args.targetConversationId
                ? { targetConversationId: args.targetConversationId }
                : {}),
              saveAsRule: args.saveAsRule,
              ...(args.senderPattern ? { senderPattern: args.senderPattern } : {})
            })
          }
        )
        if (!res.ok) {
          return AttentionRoutingMutationAck.Failed({
            message: await parseHttpErrorMessage(res, "Failed to route interaction")
          })
        }
        const out = await decodeResponseJson(res, RouteInteractionResponse)
        return AttentionRoutingMutationAck.Ok({
          message: `Routed ask to session ${out.routedConversationId}.`
        })
      } catch (err) {
        return AttentionRoutingMutationAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
  )

  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(AttentionRoutingMutationAck.Ok({ message: "Routed ask." }))
  )
}

export const AttentionRoutingQueriesBrowser = Layer.mergeAll(
  AttentionRoutingRulesQuery.layerBrowser
)

export const AttentionRoutingQueriesSsr = Layer.mergeAll(
  AttentionRoutingRulesQuery.layerSsr
)

export const AttentionRoutingCommandsBrowser = Layer.mergeAll(
  CreateAttentionRoutingRuleCommand.layerBrowser,
  DeleteAttentionRoutingRuleCommand.layerBrowser,
  RouteAttentionInteractionCommand.layerBrowser
)

export const AttentionRoutingCommandsNoop = Layer.mergeAll(
  CreateAttentionRoutingRuleCommand.layerNoop,
  DeleteAttentionRoutingRuleCommand.layerNoop,
  RouteAttentionInteractionCommand.layerNoop
)
