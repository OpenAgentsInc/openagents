import { Query } from "effect/ui"
import { Effect, Layer, Schema, Stream } from "effect"
import refs from "../../../confect/_generated/refs.ts"
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  MobilePushSettingsResult,
  normalizeNotificationPreferences
} from "@openagentsinc/shared/mobile-notifications.ts"
import { ConvexBrowserClient } from "../services/ConvexClientLayer.ts"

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
      const res = await fetch("/api/mobile/push/devices", {
        method: "GET",
        headers: { accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store"
      })
      if (!res.ok) {
        const errPayload = (await res.json().catch(() => null)) as { error?: string } | null
        throw new Error(
          errPayload?.error || `Failed to load notification settings (HTTP ${res.status}).`
        )
      }
      const raw = (await res.json()) as Partial<MobilePushSettingsResult>
      return {
        preferences: normalizeNotificationPreferences(
          DEFAULT_NOTIFICATION_PREFERENCES,
          raw.preferences
        ),
        devices: Array.isArray(raw.devices) ? [...raw.devices] : [],
        updatedAtMs: typeof raw.updatedAtMs === "number" ? raw.updatedAtMs : Date.now()
      }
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
