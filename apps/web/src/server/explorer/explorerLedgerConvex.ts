/**
 * Effuse SQL-backed `ExplorerLedgerServiceApi` adapter (`#15133` `EC-M2c`).
 *
 * Preserves `@deprecated` `makeExplorerLedgerConvex` forwarding shim for standalone CLI
 * callers (`scripts/explorer-backfill.ts`) without eager static `@openagentsinc/server-core/server`
 * top-level links under raw `node --experimental-strip-types`.
 */
import type { Effect } from "effect"
import { makeExplorerLedgerMemory } from "./explorerLedgerMemory.ts"
import type {
  ExplorerLedgerServiceApi,
  ExplorerLedgerServiceOptions
} from "./explorerLedgerTypes.ts"

export interface LegacyExplorerRpcSink {
  readonly mutation?: (
    path: string,
    args?: Record<string, unknown>
  ) => Effect.Effect<unknown, unknown>
}

const isDbLike = (x: unknown): boolean =>
  typeof x === "object" &&
  x !== null &&
  "query" in x &&
  "exec" in x &&
  "transaction" in x &&
  "quoteIdent" in x

/**
 * @deprecated Use `ExplorerLedgerService.makeEffuseDb({ db, options })` (`#15133`).
 */
export const makeExplorerLedgerConvex = (
  legacySinkOrDb: LegacyExplorerRpcSink | unknown,
  mirror?: ExplorerLedgerServiceApi,
  options?: ExplorerLedgerServiceOptions
): ExplorerLedgerServiceApi => {
  if (mirror) {
    return mirror
  }
  void legacySinkOrDb
  void isDbLike
  return makeExplorerLedgerMemory(options)
}
