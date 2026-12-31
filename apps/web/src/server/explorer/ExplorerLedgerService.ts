/**
 * Canonical OpenAgents Transaction Explorer Ledger Service (`#15019` `EX-02`, `#15133` `EC-M2c`).
 *
 * Backed by Effuse `Db` (`sqlite://:memory:` or PostgreSQL 17 `PgWireClient`) across all
 * 7 Domain-D6 SQL tables.
 */
import type { DbApi } from "@openagentsinc/server-core/server"
import { Config, Context, Effect, Layer, Option } from "effect"
import {
  D6_MIGRATIONS,
  makeExplorerLedgerEffuseDb,
  resolveDomainDbFromEnv
} from "../domains/d4-d6-fleet-gateway-explorer/index.ts"
import {
   makeExplorerLedgerConvex,
  type LegacyExplorerRpcSink
} from "./explorerLedgerConvex.ts"
import { makeExplorerLedgerMemory } from "./explorerLedgerMemory.ts"
import {
  ExplorerLedgerError,
  type ExplorerActorDetail,
  type ExplorerIngestionCursor,
  type ExplorerLedgerServiceApi,
  type ExplorerLedgerServiceOptions,
  type ExplorerRoyaltyLedgerEntry,
  type ExplorerSseEvent,
  type ExplorerTransactionsPage,
  type ExplorerTransactionsQuery,
  type RecordExplorerTxOptions,
  type RecordExplorerTxResult
} from "./explorerLedgerTypes.ts"

export {
  ExplorerLedgerError,
  type ExplorerActorDetail,
  type ExplorerIngestionCursor,
  type ExplorerLedgerServiceApi,
  type ExplorerLedgerServiceOptions,
  type ExplorerRoyaltyLedgerEntry,
  type ExplorerSseEvent,
  type ExplorerTransactionsPage,
  type ExplorerTransactionsQuery,
  type RecordExplorerTxOptions,
  type RecordExplorerTxResult
}

export class ExplorerLedgerService extends Context.Service<
  ExplorerLedgerService,
  ExplorerLedgerServiceApi
>()("openagents/ExplorerLedgerService") {
  static readonly makeEffuseDb = (deps: {
    readonly db: DbApi
    readonly options?: ExplorerLedgerServiceOptions | undefined
  }): ExplorerLedgerServiceApi =>
    ExplorerLedgerService.of(
      makeExplorerLedgerEffuseDb({
        db: deps.db,
        options: deps.options,
        mode: "convex"
      })
    )

  static readonly makeMemory = (
    options: ExplorerLedgerServiceOptions = {}
  ): ExplorerLedgerServiceApi => ExplorerLedgerService.of(makeExplorerLedgerMemory(options))

  /**
   * @deprecated Use `ExplorerLedgerService.makeEffuseDb({ db, options })` (`#15133`).
   */
  static readonly makeConvex = (
    sink: LegacyExplorerRpcSink | DbApi,
    options: ExplorerLedgerServiceOptions = {}
  ): ExplorerLedgerServiceApi =>
    ExplorerLedgerService.of(makeExplorerLedgerConvex(sink, undefined, options))

  static readonly layerEffuseDb = (deps: {
    readonly db: DbApi
    readonly options?: ExplorerLedgerServiceOptions | undefined
  }): Layer.Layer<ExplorerLedgerService> =>
    Layer.sync(ExplorerLedgerService, () => ExplorerLedgerService.makeEffuseDb(deps))

  static readonly layerMemory = (
    options?: ExplorerLedgerServiceOptions
  ): Layer.Layer<ExplorerLedgerService> =>
    Layer.sync(ExplorerLedgerService, () => ExplorerLedgerService.makeMemory(options))

  static readonly layerFromEnv: Layer.Layer<ExplorerLedgerService> = Layer.effect(
    ExplorerLedgerService,
    Effect.gen(function* () {
      const blindSaltOpt = yield* Config.option(Config.String("OA_EXPLORER_BLIND_SALT")).pipe(
        Effect.orElseSucceed(() => Option.none<string>())
      )
      const sealSecretOpt = yield* Config.option(Config.String("OA_SESSION_SECRET")).pipe(
        Effect.orElseSucceed(() => Option.none<string>())
      )
      const svcOpts: ExplorerLedgerServiceOptions = {
        seedGenesis: true,
        blindSaltSecret: Option.getOrUndefined(blindSaltOpt),
        sealEncryptionSecret: Option.getOrUndefined(sealSecretOpt)
      }
      const resolved = yield* resolveDomainDbFromEnv(D6_MIGRATIONS).pipe(Effect.orDie)
      return ExplorerLedgerService.of(
        makeExplorerLedgerEffuseDb({
          db: resolved.db,
          options: svcOpts,
          mode: resolved.mode === "effuse" ? "convex" : "memory"
        })
      )
    })
  )
}
