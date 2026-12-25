import { Seeder } from "@openagentsinc/coalesce/server"
import { Effect } from "effect"
import { ChirpFactory } from "../factories/ChirpFactory.ts"

export const DatabaseSeeder = Seeder.define({
  name: "DatabaseSeeder",
  run: () =>
    Effect.gen(function* () {
      yield* ChirpFactory.createMany(3, {
        authorId: "usr_demo",
        authorHandle: "@coalesce"
      })
    })
})
