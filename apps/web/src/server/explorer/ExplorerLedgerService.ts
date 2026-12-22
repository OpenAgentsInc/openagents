/**
 * Canonical OpenAgents Transaction Explorer Ledger Service (`#15019` `EX-02`, `#15022` `EX-05`).
 *
 * Composes:
 *   - `makeExplorerLedgerMemory` (`./explorerLedgerMemory.ts`)
 *   - `makeExplorerLedgerConvex` (`./explorerLedgerConvex.ts`)
 *   - `ExplorerLedgerService.layerFromEnv` (Convex when configured, in-memory Genesis fallback otherwise)
 */
import { Config, Context, Effect, Layer, Option } from "effect"
import {
  ConvexAdminClient,
  resolveConvexAdminEnv,
  type ConvexAdminClientApi
} from "../ConvexAdminClient.ts"
import { makeExplorerLedgerConvex } from "./explorerLedgerConvex.ts"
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
  static readonly makeMemory = (
    options: ExplorerLedgerServiceOptions = {}
  ): ExplorerLedgerServiceApi => ExplorerLedgerService.of(makeExplorerLedgerMemory(options))

  static readonly makeConvex = (
    convex: ConvexAdminClientApi,
    options: ExplorerLedgerServiceOptions = {}
  ): ExplorerLedgerServiceApi =>
    ExplorerLedgerService.of(
      makeExplorerLedgerConvex(convex, makeExplorerLedgerMemory(options), options)
    )

  static readonly layerMemory = (
    options?: ExplorerLedgerServiceOptions
  ): Layer.Layer<ExplorerLedgerService> =>
    Layer.sync(ExplorerLedgerService, () => ExplorerLedgerService.makeMemory(options))

  static readonly layerConvex = (
    convex: ConvexAdminClientApi,
    options?: ExplorerLedgerServiceOptions
  ): Layer.Layer<ExplorerLedgerService> =>
    Layer.sync(ExplorerLedgerService, () => ExplorerLedgerService.makeConvex(convex, options))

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
      const convexEnv = resolveConvexAdminEnv()
      if (convexEnv !== null) {
        return ExplorerLedgerService.makeConvex(ConvexAdminClient.make(convexEnv), svcOpts)
      }
      return ExplorerLedgerService.makeMemory(svcOpts)
    })
  )
}
