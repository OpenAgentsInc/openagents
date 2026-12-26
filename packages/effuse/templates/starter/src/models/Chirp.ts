import { type DefinedModel, Model, Policy } from "@openagentsinc/effuse/server"
import { Effect, Schema } from "effect"

export const CreateChirpInput = Schema.Struct({
  body: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(280)))
})
export type CreateChirpInput = Schema.Schema.Type<typeof CreateChirpInput>

export const ChirpSchema = Schema.Struct({
  id: Schema.String,
  authorId: Schema.String,
  authorHandle: Schema.String,
  body: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(280))),
  createdAt: Schema.String,
  updatedAt: Schema.String
})

export type ChirpRecord = Schema.Schema.Type<typeof ChirpSchema>

export const Chirp: DefinedModel<ChirpRecord> = Model.define("Chirp", {
  table: "chirps",
  schema: ChirpSchema
})

export const ChirpPolicy = Policy.define<
  { readonly id: string } | null | undefined,
  ChirpRecord
>("Chirp", {
  view: () => Effect.succeed(true),
  create: (actor) => Effect.succeed(actor !== null && actor !== undefined),
  update: (actor, chirp) => Effect.succeed(actor?.id === chirp.authorId),
  delete: (actor, chirp) => Effect.succeed(actor?.id === chirp.authorId)
})
