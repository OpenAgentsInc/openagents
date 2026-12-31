import { type Db, type DbError } from "@openagentsinc/coalesce/server"
import { Context, Effect, Layer, Schema } from "effect"
import { type ChirpRecord, insertChirp } from "../models/Chirp.ts"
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
  ) => Effect.Effect<ChirpRecord, DbError, Db>
}

export class CreateChirp extends Context.Service<CreateChirp, CreateChirpShape>()(
  "app/actions/CreateChirp"
) {}

export const CreateChirpLive = Layer.effect(
  CreateChirp,
  Effect.gen(function* () {
    const telemetry = yield* ChirpFeedTelemetry

    return CreateChirp.of({
      execute: Effect.fn("CreateChirp.execute")(function* (params) {
        const now = new Date().toISOString()
        const created = yield* insertChirp({
          id: `chp_${crypto.randomUUID()}`,
          authorId: params.authorId,
          authorHandle: params.authorHandle,
          body: params.body,
          createdAt: now,
          updatedAt: now
        })
        yield* telemetry.recordPublished(created.id)
        return created
      })
    })
  })
)
