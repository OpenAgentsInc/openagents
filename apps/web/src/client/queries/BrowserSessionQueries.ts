import { Command, Query, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import {
  EMPTY_BROWSER_SESSIONS_LIST_RESPONSE,
  type BrowserSessionsListResponse
} from "@openagentsinc/shared/browser-policy.ts"
import { BrowserSessionsListResponseSchema } from "@openagentsinc/shared/browser-policy-schema.ts"

export const BrowserSessionsTag = Query.Tag("openagents/BrowserSessions")

export const BrowserSessionsQueryError = Schema.TaggedStruct("BrowserSessionsQueryError", {
  message: Schema.String
})
export type BrowserSessionsQueryError = typeof BrowserSessionsQueryError.Type

export const WipeBrowserSessionAck = UiSchema.TaggedEnum({
  Wiped: { sessionId: Schema.String },
  Failed: { sessionId: Schema.String, message: Schema.String }
})
export type WipeBrowserSessionAck = typeof WipeBrowserSessionAck.Type

const toQueryError = (err: unknown): BrowserSessionsQueryError => ({
  _tag: "BrowserSessionsQueryError",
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

export const fetchBrowserSessionsRest = (): Effect.Effect<
  BrowserSessionsListResponse,
  BrowserSessionsQueryError
> =>
  Effect.tryPromise({
    try: async (): Promise<BrowserSessionsListResponse> => {
      const res = await fetch("/api/browser-sessions", {
        method: "GET",
        headers: { accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store"
      })
      if (!res.ok) {
        throw new Error(await parseErrorMessage(res, "Failed to load browser sessions"))
      }
      const raw = (await res.json()) as unknown
      return Schema.decodeUnknownSync(BrowserSessionsListResponseSchema)(raw)
    },
    catch: toQueryError
  })

export class BrowserSessionsQuery extends Query.Service<BrowserSessionsQuery>()(
  "openagents/BrowserSessionsQuery",
  {
    args: {
      refresh: Schema.Number
    },
    success: BrowserSessionsListResponseSchema,
    error: BrowserSessionsQueryError,
    tags: [BrowserSessionsTag],
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() => fetchBrowserSessionsRest())

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({
      sessions: [...EMPTY_BROWSER_SESSIONS_LIST_RESPONSE.sessions],
      policy: {
        managed: EMPTY_BROWSER_SESSIONS_LIST_RESPONSE.policy.managed,
        allowExternalBrowserSessions:
          EMPTY_BROWSER_SESSIONS_LIST_RESPONSE.policy.allowExternalBrowserSessions,
        allowedBrowserOrigins: EMPTY_BROWSER_SESSIONS_LIST_RESPONSE.policy.allowedBrowserOrigins
          ? [...EMPTY_BROWSER_SESSIONS_LIST_RESPONSE.policy.allowedBrowserOrigins]
          : null
      },
      checkedAtMs: EMPTY_BROWSER_SESSIONS_LIST_RESPONSE.checkedAtMs
    })
  )
}

export class WipeBrowserSessionCommand extends Command.Service<WipeBrowserSessionCommand>()(
  "openagents/WipeBrowserSession",
  {
    args: { sessionId: Schema.String },
    success: WipeBrowserSessionAck,
    mode: "switch",
    invalidates: () => [BrowserSessionsTag]
  }
) {
  static readonly runHttp = ({
    sessionId
  }: {
    readonly sessionId: string
  }): Effect.Effect<WipeBrowserSessionAck> =>
    Effect.tryPromise({
      try: async (): Promise<WipeBrowserSessionAck> => {
        const res = await fetch(
          `/api/browser-sessions/${encodeURIComponent(sessionId)}`,
          {
            method: "DELETE",
            headers: { accept: "application/json" },
            credentials: "same-origin"
          }
        )
        if (!res.ok) {
          return WipeBrowserSessionAck.Failed({
            sessionId,
            message: await parseErrorMessage(res, "Could not wipe browser session")
          })
        }
        return WipeBrowserSessionAck.Wiped({ sessionId })
      },
      catch: (err) =>
        WipeBrowserSessionAck.Failed({
          sessionId,
          message: err instanceof Error ? err.message : String(err)
        })
    }).pipe(Effect.catch((ack) => Effect.succeed(ack)))

  static readonly layerBrowser = this.toLayer((args) => WipeBrowserSessionCommand.runHttp(args))
  static readonly layerDesktop = this.toLayer((args) => WipeBrowserSessionCommand.runHttp(args))
  static readonly layerNoop = this.toLayer(({ sessionId }) =>
    Effect.succeed(
      WipeBrowserSessionAck.Failed({ sessionId, message: "Unavailable during SSR" })
    )
  )
}

export const BrowserSessionQueriesBrowser = Layer.mergeAll(BrowserSessionsQuery.layerBrowser)
export const BrowserSessionQueriesSsr = Layer.mergeAll(BrowserSessionsQuery.layerSsr)

export const BrowserSessionCommandsBrowser = Layer.mergeAll(
  WipeBrowserSessionCommand.layerBrowser
)
export const BrowserSessionCommandsDesktop = Layer.mergeAll(
  WipeBrowserSessionCommand.layerDesktop
)
export const BrowserSessionCommandsNoop = Layer.mergeAll(WipeBrowserSessionCommand.layerNoop)
