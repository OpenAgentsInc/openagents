import { Query } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import {
  AgentRuntimesListResponse,
  EMPTY_AGENT_RUNTIMES_LIST_RESPONSE
} from "@openagentsinc/shared/agent-runtimes.ts"

export const RuntimesTag = Query.Tag("openagents/AgentRuntimes")

export const RuntimesQueryError = Schema.TaggedStruct("RuntimesQueryError", {
  message: Schema.String
})
export type RuntimesQueryError = typeof RuntimesQueryError.Type

const toQueryError = (err: unknown): RuntimesQueryError => ({
  _tag: "RuntimesQueryError",
  message: err instanceof Error ? err.message : String(err)
})

export const fetchRuntimesRest = (
  teamId?: string | null
): Effect.Effect<AgentRuntimesListResponse, RuntimesQueryError> =>
  Effect.tryPromise({
    try: async (): Promise<AgentRuntimesListResponse> => {
      const cleanTeam = (teamId ?? "").trim()
      const url =
        cleanTeam.length > 0
          ? `/api/runtimes?teamId=${encodeURIComponent(cleanTeam)}`
          : "/api/runtimes"
      const res = await fetch(url, {
        method: "GET",
        headers: { accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store"
      })
      if (!res.ok) {
        const errPayload = (await res.json().catch(() => null)) as { error?: string } | null
        throw new Error(
          errPayload?.error || `Failed to load connected runtimes (HTTP ${res.status}).`
        )
      }
      const raw = (await res.json()) as unknown
      return Schema.decodeUnknownSync(AgentRuntimesListResponse)(raw)
    },
    catch: toQueryError
  })

export class RuntimesQuery extends Query.Service<RuntimesQuery>()(
  "openagents/RuntimesQuery",
  {
    args: {
      refresh: Schema.Number,
      teamId: Schema.optional(Schema.NullOr(Schema.String))
    },
    success: AgentRuntimesListResponse,
    error: RuntimesQueryError,
    tags: [RuntimesTag],
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(({ teamId }) => fetchRuntimesRest(teamId))

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed(EMPTY_AGENT_RUNTIMES_LIST_RESPONSE)
  )
}

export const RuntimeQueriesBrowser = Layer.mergeAll(RuntimesQuery.layerBrowser)
export const RuntimeQueriesSsr = Layer.mergeAll(RuntimesQuery.layerSsr)
