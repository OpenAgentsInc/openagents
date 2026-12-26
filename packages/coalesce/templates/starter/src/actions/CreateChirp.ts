import {
  Db,
  type DbError,
  type ModelError,
  Queue,
  type QueueError
} from "@openagentsinc/coalesce/server"
import { Context, Effect, Layer, Schema } from "effect"
import { NotifyFollowers } from "../jobs/NotifyFollowers.ts"
import { Chirp, type ChirpRecord } from "../models/Chirp.ts"
import { ChirpFeedTelemetry } from "../services/index.ts"

export const CreateChirpInput = Schema.Struct({
  body: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(280)))
})
export type CreateChirpInput = Schema.Schema.Type<typeof CreateChirpInput>

export interface CreateChirpParams {
  readonly authorId: string
  readonly authorHandle: string
  readonly body: string
}

export interface CreateChirpShape {
  readonly execute: (
    params: CreateChirpParams
  ) => Effect.Effect<ChirpRecord, DbError | ModelError | QueueError, Db>
}

export class CreateChirp extends Context.Service<CreateChirp, CreateChirpShape>()(
  "app/actions/CreateChirp"
) {}

export const CreateChirpLive = Layer.effect(
  CreateChirp,
  Effect.gen(function* () {
    const telemetry = yield* ChirpFeedTelemetry
    const queue = yield* Queue

    return CreateChirp.of({
      execute: Effect.fn("CreateChirp.execute")(function* (params) {
        const now = new Date().toISOString()
        const created = yield* Chirp.create({
          id: `chp_${crypto.randomUUID()}`,
          authorId: params.authorId,
          authorHandle: params.authorHandle,
          body: params.body,
          createdAt: now,
          updatedAt: now
        })

        yield* queue.dispatch(NotifyFollowers, {
          chirpId: created.id,
          authorId: created.authorId
        })
        yield* telemetry.recordPublished(created.id)
        return created
      })
    })
  })
)
