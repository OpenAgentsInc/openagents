import { Command, Query, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import {
  ConsumerAppsListResponseSchema,
  ConsumerOAuthProviderKind,
  EMPTY_CONSUMER_APPS_LIST_RESPONSE,
  type ConsumerAppsListResponse
} from "@openagentsinc/shared/consumer-oauth.ts"

export const ConsumerAppsTag = Query.Tag("openagents/ConsumerApps")

export const ConsumerAppsQueryError = Schema.TaggedStruct("ConsumerAppsQueryError", {
  message: Schema.String
})
export type ConsumerAppsQueryError = typeof ConsumerAppsQueryError.Type

export const DisconnectConsumerAppAck = UiSchema.TaggedEnum({
  Disconnected: { provider: ConsumerOAuthProviderKind },
  Failed: { provider: ConsumerOAuthProviderKind, message: Schema.String }
})
export type DisconnectConsumerAppAck = typeof DisconnectConsumerAppAck.Type

const toQueryError = (err: unknown): ConsumerAppsQueryError => ({
  _tag: "ConsumerAppsQueryError",
  message: err instanceof Error ? err.message : String(err)
})

const parseErrorMessage = async (res: Response, fallback: string): Promise<string> => {
  try {
    const json = (await res.json()) as { readonly error?: unknown; readonly message?: unknown }
    if (typeof json.error === "string" && json.error.trim().length > 0) return json.error.trim()
    if (typeof json.message === "string" && json.message.trim().length > 0) return json.message.trim()
  } catch {
    // ignore
  }
  return `${fallback} (HTTP ${res.status})`
}

export const fetchConsumerAppsRest = (): Effect.Effect<
  ConsumerAppsListResponse,
  ConsumerAppsQueryError
> =>
  Effect.tryPromise({
    try: async (): Promise<ConsumerAppsListResponse> => {
      const res = await fetch("/api/consumer-apps", {
        method: "GET",
        headers: { accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store"
      })
      if (!res.ok) {
        throw new Error(await parseErrorMessage(res, "Failed to load connected consumer apps"))
      }
      const raw = (await res.json()) as unknown
      return Schema.decodeUnknownSync(ConsumerAppsListResponseSchema)(raw)
    },
    catch: toQueryError
  })

export class ConsumerAppsQuery extends Query.Service<ConsumerAppsQuery>()(
  "openagents/ConsumerAppsQuery",
  {
    args: {
      refresh: Schema.Number
    },
    success: ConsumerAppsListResponseSchema,
    error: ConsumerAppsQueryError,
    tags: [ConsumerAppsTag],
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() => fetchConsumerAppsRest())

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({
      connections: [...EMPTY_CONSUMER_APPS_LIST_RESPONSE.connections],
      providers: EMPTY_CONSUMER_APPS_LIST_RESPONSE.providers.map((p) => ({
        ...p,
        defaultScopes: [...p.defaultScopes]
      })),
      checkedAtMs: EMPTY_CONSUMER_APPS_LIST_RESPONSE.checkedAtMs
    })
  )
}

export class DisconnectConsumerAppCommand extends Command.Service<DisconnectConsumerAppCommand>()(
  "openagents/DisconnectConsumerApp",
  {
    args: { provider: ConsumerOAuthProviderKind },
    success: DisconnectConsumerAppAck,
    mode: "switch",
    invalidates: () => [ConsumerAppsTag]
  }
) {
  static readonly runHttp = ({
    provider
  }: {
    readonly provider: ConsumerOAuthProviderKind
  }): Effect.Effect<DisconnectConsumerAppAck> =>
    Effect.tryPromise({
      try: async (): Promise<DisconnectConsumerAppAck> => {
        const res = await fetch(`/api/consumer-apps/${encodeURIComponent(provider)}`, {
          method: "DELETE",
          headers: { accept: "application/json" },
          credentials: "same-origin"
        })
        if (!res.ok) {
          return DisconnectConsumerAppAck.Failed({
            provider,
            message: await parseErrorMessage(res, "Could not disconnect consumer app")
          })
        }
        return DisconnectConsumerAppAck.Disconnected({ provider })
      },
      catch: (err) =>
        DisconnectConsumerAppAck.Failed({
          provider,
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

  static readonly layerBrowser = this.toLayer((args) => DisconnectConsumerAppCommand.runHttp(args))
  static readonly layerDesktop = this.toLayer((args) => DisconnectConsumerAppCommand.runHttp(args))
  static readonly layerNoop = this.toLayer(({ provider }) =>
    Effect.succeed(
      DisconnectConsumerAppAck.Failed({ provider, message: "Unavailable during SSR" })
    )
  )
}

export const ConsumerAppsQueriesBrowser = Layer.mergeAll(ConsumerAppsQuery.layerBrowser)
export const ConsumerAppsQueriesSsr = Layer.mergeAll(ConsumerAppsQuery.layerSsr)

export const ConsumerAppsCommandsBrowser = Layer.mergeAll(
  DisconnectConsumerAppCommand.layerBrowser
)
export const ConsumerAppsCommandsDesktop = Layer.mergeAll(
  DisconnectConsumerAppCommand.layerDesktop
)
export const ConsumerAppsCommandsNoop = Layer.mergeAll(
  DisconnectConsumerAppCommand.layerNoop
)
