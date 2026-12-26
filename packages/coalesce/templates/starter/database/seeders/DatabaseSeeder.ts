import { Effect } from "effect"
import { ChirpFactory } from "../factories/ChirpFactory.ts"

export const DatabaseSeeder = {
  name: "DatabaseSeeder",
  run: () =>
    Effect.gen(function* () {
      return yield* ChirpFactory.createMany(3, {
        authorId: "usr_demo",
        authorHandle: "@coalesce"
      })
    })
} as const
