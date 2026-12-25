import { Broadcast, Job } from "@openagentsinc/coalesce/server"
import { Effect, Schema } from "effect"

export const NotifyFollowersPayload = Schema.Struct({
  chirpId: Schema.String,
  authorId: Schema.String
})
export type NotifyFollowersPayload = typeof NotifyFollowersPayload.Type

export const NotifyFollowers = Job.define({
  name: "chirps.notify-followers",
  queue: "default",
  schema: NotifyFollowersPayload,
  tries: 3,
  backoffSeconds: [5, 30, 120],
  uniqueForSeconds: 60,
  uniqueKey: (payload) => `notify:${payload.chirpId}`,
  handle: Effect.fn("NotifyFollowers.handle")(function* (payload: NotifyFollowersPayload) {
    const broadcast = yield* Broadcast
    yield* broadcast.publish("chirps.public", "chirp.published", {
      chirpId: payload.chirpId,
      authorId: payload.authorId
    })
  })
})
