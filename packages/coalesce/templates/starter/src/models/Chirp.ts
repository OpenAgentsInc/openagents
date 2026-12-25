import { Model, Policy } from "@openagentsinc/coalesce/server"
import { Effect, Schema } from "effect"

export class ChirpSchema extends Schema.Class<ChirpSchema>("Chirp")({
  id: Schema.String,
  authorId: Schema.String,
  authorHandle: Schema.String,
  body: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(280)),
  createdAt: Schema.String,
  updatedAt: Schema.String
}) {}

export type ChirpRecord = typeof ChirpSchema.Type

export const Chirp = Model.define({
  name: "Chirp",
  table: "chirps",
  schema: ChirpSchema,
  relations: (rel) => ({
    author: rel.belongsTo("User", { foreignKey: "author_id" })
  })
})

export const ChirpPolicy = Policy.define("Chirp", {
  view: () => Effect.succeed(true),
  create: (ctx) => Effect.succeed(ctx.user !== null),
  update: (ctx, chirp: ChirpRecord) => Effect.succeed(ctx.user?.id === chirp.authorId),
  delete: (ctx, chirp: ChirpRecord) => Effect.succeed(ctx.user?.id === chirp.authorId)
})
