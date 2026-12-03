import { Query } from "effect/ui"
import { Effect, Layer, Schema, Stream } from "effect"
import refs from "../../../confect/_generated/refs.ts"
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  MobilePushSettingsResult,
  normalizeNotificationPreferences
} from "@openagentsinc/shared/mobile-notifications.ts"
import { ConvexBrowserClient } from "../services/ConvexClientLayer.ts"
import {
  MobilePushSettingsWireSchema,
  normalizeMobilePushSettingsWire
} from "../services/clientWireSchemas.ts"
import { fetchSchemaJson } from "../services/fetchSchemaJson.ts"

export const MobilePushSettingsTag = Query.Tag("openagents/MobilePushSettings")

export const MobilePushQueryError = Schema.TaggedStruct("MobilePushQueryError", {
  message: Schema.String
})
export type MobilePushQueryError = typeof MobilePushQueryError.Type

const toQueryError = (err: unknown): MobilePushQueryError => ({
  _tag: "MobilePushQueryError",
  message: err instanceof Error ? err.message : String(err)
})

const emptySettings = (): MobilePushSettingsResult => ({
  preferences: DEFAULT_NOTIFICATION_PREFERENCES,
  devices: [],
  updatedAtMs: 0
})

export const fetchMobilePushSettingsRest = (): Effect.Effect<
  MobilePushSettingsResult,
  MobilePushQueryError
> =>
  Effect.tryPromise({
    try: async () => {
      const raw = await fetchSchemaJson("/api/mobile/push/devices", MobilePushSettingsWireSchema, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        errorFallback: `Failed to load notification settings`
      }).catch(async (err) => {
        if (err instanceof Error && err.message.endsWith(")") && !err.message.endsWith(".")) {
          throw new Error(`${err.message}.`)
        }
        throw err
      })
      return normalizeMobilePushSettingsWire(raw)
    },
    catch: toQueryError
  })

export class MobilePushSettingsQuery extends Query.StreamService<MobilePushSettingsQuery>()(
  "openagents/MobilePushSettingsQuery",
  {
    args: {
      refresh: Schema.Number
    },
    success: MobilePushSettingsResult,
    error: MobilePushQueryError,
    tags: [MobilePushSettingsTag],
    idleTimeToLive: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() =>
    Stream.fromEffect(fetchMobilePushSettingsRest())
  )

  static readonly layerConvex: Layer.Layer<
    MobilePushSettingsQuery,
    never,
    ConvexBrowserClient
  > = this.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      return () =>
        Stream.unwrap(
          Effect.gen(function*() {
            const conn = yield* convex.getClient()
            if (conn === null) {
              return Stream.fromEffect(fetchMobilePushSettingsRest())
            }
            return conn.client.reactiveQuery(refs.public.notifications.getSettings, {}).pipe(
              Stream.map((res): MobilePushSettingsResult => ({
                preferences: normalizeNotificationPreferences(
                  DEFAULT_NOTIFICATION_PREFERENCES,
                  res.preferences
                ),
                devices: [...res.devices],
                updatedAtMs: res.updatedAtMs
              })),
              Stream.catch(() => Stream.fromEffect(fetchMobilePushSettingsRest()))
            )
          })
        )
    })
  )

  static readonly layerSsr = this.toLayer(() => Stream.succeed(emptySettings()))
}

export const MobilePushQueriesSsr = MobilePushSettingsQuery.layerSsr
export const MobilePushQueriesBrowser = MobilePushSettingsQuery.layerBrowser
export const MobilePushQueriesConvexBrowser = MobilePushSettingsQuery.layerConvex
