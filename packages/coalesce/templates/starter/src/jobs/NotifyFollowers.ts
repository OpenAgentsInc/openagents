import { Job } from "@openagentsinc/coalesce/server"
import { Effect, Schema } from "effect"

export const NotifyFollowersPayload = Schema.Struct({
  chirpId: Schema.String,
  authorId: Schema.String
})
export type NotifyFollowersPayload = Schema.Schema.Type<typeof NotifyFollowersPayload>

export const NotifyFollowers = Job.define({
  name: "chirps.notify-followers",
  queue: "default",
  schema: NotifyFollowersPayload,
  tries: 3,
  backoff: ["5 seconds", "30 seconds", "120 seconds"],
  uniqueFor: "60 seconds",
  uniqueKey: (payload) => `notify:${payload.chirpId}`,
  handle: Effect.fn("NotifyFollowers.handle")(function* (_payload: NotifyFollowersPayload) {
    yield* Effect.void
  })
})
