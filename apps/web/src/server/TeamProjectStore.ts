import {
  Db,
  type DbApi,
  LiveQueryInvalidator,
  type LiveQueryInvalidatorApi
} from "@openagentsinc/server-core/server"
import { Context, Effect, Layer } from "effect"
import {
  makeD1TeamsRepository,
  makeLazySqliteMemoryDb,
  resolveD1DbRuntimeFromEnv
} from "./domains/d1-accounts-billing/index.ts"
import {
  mapConvexProjectDoc,
  TeamProjectStoreError,
  type ActorIdentity,
  type ConvexProjectDoc,
  type PublicProjectProjection,
  type PublicTeamProjection,
  type TeamProjectStoreApi
} from "./lib/teamProjectStoreTypes.ts"

export {
  mapConvexProjectDoc,
  TeamProjectStoreError,
  type ActorIdentity,
  type ConvexProjectDoc,
  type PublicProjectProjection,
  type PublicTeamProjection,
  type TeamProjectStoreApi
}

export interface TeamProjectStoreEffuseDbConfig {
  readonly db: DbApi
  readonly mode?: TeamProjectStoreApi["mode"] | undefined
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
}

export class TeamProjectStore extends Context.Service<
  TeamProjectStore,
  TeamProjectStoreApi
>()("openagents/TeamProjectStore") {
  static readonly makeEffuseDb = (
    config: TeamProjectStoreEffuseDbConfig
  ): TeamProjectStoreApi =>
    TeamProjectStore.of(
      makeD1TeamsRepository({
        db: config.db,
        mode: config.mode ?? "effuse_db",
        liveQueryInvalidator: config.liveQueryInvalidator
      })
    )

  static readonly makeMemory = (options?: {
    readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
  }): TeamProjectStoreApi =>
    TeamProjectStore.makeEffuseDb({
      db: makeLazySqliteMemoryDb(),
      mode: "memory",
      liveQueryInvalidator: options?.liveQueryInvalidator
    })

  static readonly layerMemory = Layer.sync(TeamProjectStore, () =>
    TeamProjectStore.makeMemory()
  )

  static readonly layerEffuseDb = Layer.effect(
    TeamProjectStore,
    Effect.gen(function* () {
      const db = yield* Db
      const invalidatorOpt = yield* Effect.serviceOption(LiveQueryInvalidator)
      return TeamProjectStore.makeEffuseDb({
        db,
        mode: db.dialect === "sqlite" ? "memory" : "effuse_db",
        liveQueryInvalidator:
          invalidatorOpt._tag === "Some" ? invalidatorOpt.value : undefined
      })
    })
  )

  static readonly layerFromEnv: Layer.Layer<TeamProjectStore> = Layer.effect(
    TeamProjectStore,
    Effect.gen(function* () {
      const invalidatorOpt = yield* Effect.serviceOption(LiveQueryInvalidator)
      const resolved = yield* resolveD1DbRuntimeFromEnv.pipe(Effect.orDie)
      return TeamProjectStore.makeEffuseDb({
        db: resolved.db,
        mode: resolved.mode,
        liveQueryInvalidator:
          invalidatorOpt._tag === "Some" ? invalidatorOpt.value : undefined
      })
    })
  )
}
