import { Command, Query, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import {
  BriefingItemStatus,
  BriefingsListResponse,
  EMPTY_BRIEFINGS_LIST_RESPONSE
} from "@openagentsinc/shared/briefings.ts"
import {
  MuteBriefingTopicWireSchema,
  RunBriefingsNowWireSchema
} from "../services/clientWireSchemas.ts"
import {
  decodeResponseJsonOrElse,
  fetchSchemaJson,
  parseHttpErrorMessage
} from "../services/fetchSchemaJson.ts"

export const BriefingsTag = Query.Tag("openagents/Briefings")

export const BriefingsQueryError = Schema.TaggedStruct("BriefingsQueryError", {
  message: Schema.String
})
export type BriefingsQueryError = typeof BriefingsQueryError.Type

export const UpdateBriefingStatusAck = UiSchema.TaggedEnum({
  Updated: { itemId: Schema.String, status: BriefingItemStatus },
  Failed: { itemId: Schema.String, message: Schema.String }
})
export type UpdateBriefingStatusAck = typeof UpdateBriefingStatusAck.Type

export const MuteBriefingTopicAck = UiSchema.TaggedEnum({
  Muted: { topic: Schema.String, mutedItems: Schema.Number },
  Failed: { topic: Schema.String, message: Schema.String }
})
export type MuteBriefingTopicAck = typeof MuteBriefingTopicAck.Type

export const RunBriefingsNowAck = UiSchema.TaggedEnum({
  Completed: { ingestedCount: Schema.Number, sourcesChecked: Schema.Number },
  Failed: { message: Schema.String }
})
export type RunBriefingsNowAck = typeof RunBriefingsNowAck.Type

const toQueryError = (err: unknown): BriefingsQueryError => ({
  _tag: "BriefingsQueryError",
  message: err instanceof Error ? err.message : String(err)
})

export const fetchBriefingsRest = (): Effect.Effect<
  BriefingsListResponse,
  BriefingsQueryError
> =>
  Effect.tryPromise({
    try: () =>
      fetchSchemaJson("/api/briefings", BriefingsListResponse, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        errorFallback: "Failed to load briefings"
      }),
    catch: toQueryError
  })

export class BriefingsQuery extends Query.Service<BriefingsQuery>()(
  "openagents/BriefingsQuery",
  {
    args: {
      refresh: Schema.Number
    },
    success: BriefingsListResponse,
    error: BriefingsQueryError,
    tags: [BriefingsTag],
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() => fetchBriefingsRest())

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({
      items: [...EMPTY_BRIEFINGS_LIST_RESPONSE.items],
      sources: [...EMPTY_BRIEFINGS_LIST_RESPONSE.sources],
      mutedTopics: [...EMPTY_BRIEFINGS_LIST_RESPONSE.mutedTopics],
      unreadCount: EMPTY_BRIEFINGS_LIST_RESPONSE.unreadCount,
      checkedAtMs: EMPTY_BRIEFINGS_LIST_RESPONSE.checkedAtMs
    })
  )
}

export class UpdateBriefingStatusCommand extends Command.Service<UpdateBriefingStatusCommand>()(
  "openagents/UpdateBriefingStatus",
  {
    args: {
      itemId: Schema.String,
      status: BriefingItemStatus
    },
    success: UpdateBriefingStatusAck,
    mode: "queue",
    invalidates: () => [BriefingsTag]
  }
) {
  static readonly runHttp = ({
    itemId,
    status
  }: {
    readonly itemId: string
    readonly status: BriefingItemStatus
  }): Effect.Effect<UpdateBriefingStatusAck> =>
    Effect.tryPromise({
      try: async (): Promise<UpdateBriefingStatusAck> => {
        const res = await fetch(`/api/briefings/${encodeURIComponent(itemId)}`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          credentials: "same-origin",
          body: JSON.stringify({ status })
        })
        if (!res.ok) {
          return UpdateBriefingStatusAck.Failed({
            itemId,
            message: await parseHttpErrorMessage(res, "Could not update briefing")
          })
        }
        return UpdateBriefingStatusAck.Updated({ itemId, status })
      },
      catch: (err) =>
        UpdateBriefingStatusAck.Failed({
          itemId,
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

  static readonly layerBrowser = this.toLayer((args) =>
    UpdateBriefingStatusCommand.runHttp(args)
  )
  static readonly layerNoop = this.toLayer(({ itemId, status }) =>
    Effect.succeed(UpdateBriefingStatusAck.Updated({ itemId, status }))
  )
}

export class MuteBriefingTopicCommand extends Command.Service<MuteBriefingTopicCommand>()(
  "openagents/MuteBriefingTopic",
  {
    args: {
      topic: Schema.String,
      subscriptionId: Schema.optional(Schema.String)
    },
    success: MuteBriefingTopicAck,
    mode: "queue",
    invalidates: () => [BriefingsTag]
  }
) {
  static readonly runHttp = ({
    topic,
    subscriptionId
  }: {
    readonly topic: string
    readonly subscriptionId?: string | undefined
  }): Effect.Effect<MuteBriefingTopicAck> =>
    Effect.tryPromise({
      try: async (): Promise<MuteBriefingTopicAck> => {
        const res = await fetch("/api/briefings/mute", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          credentials: "same-origin",
          body: JSON.stringify({
            topic,
            ...(subscriptionId !== undefined ? { subscriptionId } : {})
          })
        })
        if (!res.ok) {
          return MuteBriefingTopicAck.Failed({
            topic,
            message: await parseHttpErrorMessage(res, "Could not mute topic")
          })
        }
        const json = await decodeResponseJsonOrElse(res, MuteBriefingTopicWireSchema, () => ({}))
        return MuteBriefingTopicAck.Muted({
          topic: typeof json.topic === "string" ? json.topic : topic,
          mutedItems: typeof json.mutedItems === "number" ? json.mutedItems : 0
        })
      },
      catch: (err) =>
        MuteBriefingTopicAck.Failed({
          topic,
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

  static readonly layerBrowser = this.toLayer((args) =>
    MuteBriefingTopicCommand.runHttp(args)
  )
  static readonly layerNoop = this.toLayer(({ topic }) =>
    Effect.succeed(MuteBriefingTopicAck.Muted({ topic, mutedItems: 0 }))
  )
}

export class RunBriefingsNowCommand extends Command.Service<RunBriefingsNowCommand>()(
  "openagents/RunBriefingsNow",
  {
    args: {},
    success: RunBriefingsNowAck,
    mode: "switch",
    invalidates: () => [BriefingsTag]
  }
) {
  static readonly runHttp = (): Effect.Effect<RunBriefingsNowAck> =>
    Effect.tryPromise({
      try: async (): Promise<RunBriefingsNowAck> => {
        const res = await fetch("/api/briefings/run", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json"
          },
          credentials: "same-origin",
          body: JSON.stringify({})
        })
        if (!res.ok) {
          return RunBriefingsNowAck.Failed({
            message: await parseHttpErrorMessage(res, "Could not refresh briefings")
          })
        }
        const json = await decodeResponseJsonOrElse(res, RunBriefingsNowWireSchema, () => ({}))
        return RunBriefingsNowAck.Completed({
          ingestedCount: typeof json.ingestedCount === "number" ? json.ingestedCount : 0,
          sourcesChecked: typeof json.sourcesChecked === "number" ? json.sourcesChecked : 0
        })
      },
      catch: (err) =>
        RunBriefingsNowAck.Failed({
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

  static readonly layerBrowser = this.toLayer(() => RunBriefingsNowCommand.runHttp())
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(RunBriefingsNowAck.Completed({ ingestedCount: 0, sourcesChecked: 0 }))
  )
}

export const BriefingsQueriesBrowser = Layer.mergeAll(BriefingsQuery.layerBrowser)
export const BriefingsQueriesSsr = Layer.mergeAll(BriefingsQuery.layerSsr)

export const BriefingCommandsBrowser = Layer.mergeAll(
  UpdateBriefingStatusCommand.layerBrowser,
  MuteBriefingTopicCommand.layerBrowser,
  RunBriefingsNowCommand.layerBrowser
)

export const BriefingCommandsNoop = Layer.mergeAll(
  UpdateBriefingStatusCommand.layerNoop,
  MuteBriefingTopicCommand.layerNoop,
  RunBriefingsNowCommand.layerNoop
)
