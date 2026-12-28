/**
 * SQLite-backed `ExplorerLedgerServiceApi` (`makeExplorerLedgerMemory`, `#15133` `EC-M2c`).
 *
 * Delegates 100% of ledger persistence and queries to `makeExplorerLedgerEffuseDb` on an
 * isolated `sqlite://:memory:` Effuse `Db` (zero duplicate in-memory `Map` stores), while
 * supporting standalone `node --experimental-strip-types scripts/explorer-backfill.ts`
 * execution via `node:module` `.js` -> `.ts` resolution hook before loading Effuse server.
 */
import * as nodeModule from "node:module"
import type { ExplorerTransactionV1 } from "@openagentsinc/shared/explorer.ts"
import { Effect } from "effect"
import type {
  ExplorerLedgerServiceApi,
  ExplorerLedgerServiceOptions,
  ExplorerSseEvent
} from "./explorerLedgerTypes.ts"
import { GENESIS_MAINNET_TRANSACTIONS } from "./genesisBackfillData.ts"

let tsExtensionHookInstalled = false

const ensureNodeStripTypesHook = (): void => {
  if (tsExtensionHookInstalled) return
  tsExtensionHookInstalled = true
  const isBundlerOrVite =
    typeof (import.meta as unknown as { readonly env?: unknown }).env === "object"
  if (isBundlerOrVite) return
  const registerHooks = (
    nodeModule as unknown as {
      readonly registerHooks?: (hooks: {
        readonly resolve: (
          specifier: string,
          context: unknown,
          nextResolve: (spec: string, ctx: unknown) => unknown
        ) => unknown
      }) => void
    }
  ).registerHooks
  if (typeof registerHooks === "function") {
    registerHooks({
      resolve(specifier, context, nextResolve) {
        try {
          return nextResolve(specifier, context)
        } catch (err) {
          if (specifier.startsWith(".") && specifier.endsWith(".js")) {
            return nextResolve(`${specifier.slice(0, -3)}.ts`, context)
          }
          throw err
        }
      }
    })
  }
}

const initialGenesisSnapshotJson = (seedGenesis: boolean): string =>
  seedGenesis
    ? JSON.stringify({
        envelopes: GENESIS_MAINNET_TRANSACTIONS.map((tx) => ({
          raw: tx,
          ownerAccountIds: [],
          ownerPubkeys: [],
          senderSigs: [],
          recipientSigs: [],
          hasRailOrShare2Proof: true,
          isGatewayAcid: false,
          ingestionSources: ["genesis_logs_001_002"],
          updatedAtMs: tx.settledAtMs
        })),
        royalties: [],
        cursors: []
      })
    : JSON.stringify({ envelopes: [], royalties: [], cursors: [] })

ensureNodeStripTypesHook()
const d6ExplorerSqlStorePromise = import(
  "../domains/d4-d6-fleet-gateway-explorer/d6ExplorerSqlStore.ts"
)

export const makeExplorerLedgerMemory = (
  options: ExplorerLedgerServiceOptions = {}
): ExplorerLedgerServiceApi => {
  let backing: ExplorerLedgerServiceApi | null = null
  let backingPromise: Promise<ExplorerLedgerServiceApi> | null = null
  const listeners = new Set<(ev: ExplorerSseEvent) => void>()
  const queuedPublicHydrations: Array<{
    readonly tx: ExplorerTransactionV1
    readonly meta?:
      | {
          readonly updatedAtMs?: number | undefined
          readonly ingestionSources?: ReadonlyArray<string> | undefined
        }
      | undefined
  }> = []
  let queuedSnapshot: string | null = null
  let cachedSnapshot = initialGenesisSnapshotJson(options.seedGenesis !== false)

  const getBacking: Effect.Effect<ExplorerLedgerServiceApi> = Effect.suspend(() => {
    if (backing !== null) return Effect.succeed(backing)
    if (backingPromise === null) {
      backingPromise = (async () => {
        const mod = await d6ExplorerSqlStorePromise
        const created = mod.makeExplorerLedgerEffuseDb({ options, mode: "memory" })
        created.subscribeEvents((ev) => {
          for (const fn of listeners) fn(ev)
        })
        if (queuedSnapshot !== null) {
          created.hydrateDurableStateSnapshot(queuedSnapshot)
          queuedSnapshot = null
        }
        while (queuedPublicHydrations.length > 0) {
          const item = queuedPublicHydrations.shift()!
          created.hydratePublicTransaction(item.tx, item.meta)
        }
        backing = created
        return created
      })()
    }
    return Effect.promise(() => backingPromise!)
  })

  const withSyncSnapshot = <A, E>(
    run: (svc: ExplorerLedgerServiceApi) => Effect.Effect<A, E>
  ): Effect.Effect<A, E> =>
    Effect.flatMap(getBacking, (svc) =>
      run(svc).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            cachedSnapshot = svc.exportDurableStateSnapshot()
          })
        )
      )
    )

  return {
    mode: "memory",
    seedGenesisMainnetPool: () => withSyncSnapshot((s) => s.seedGenesisMainnetPool()),
    recordTransaction: (raw, opts) => withSyncSnapshot((s) => s.recordTransaction(raw, opts)),
    ingestAttestations: (att, opts) => withSyncSnapshot((s) => s.ingestAttestations(att, opts)),
    flushClosedRollupEpochs: (nowMs) => withSyncSnapshot((s) => s.flushClosedRollupEpochs(nowMs)),
    getStats: (nowMs) => Effect.flatMap(getBacking, (s) => s.getStats(nowMs)),
    listTransactions: (q) => Effect.flatMap(getBacking, (s) => s.listTransactions(q)),
    getPublicTransaction: (id, opts) =>
      Effect.flatMap(getBacking, (s) => s.getPublicTransaction(id, opts)),
    listRollups: (q) => Effect.flatMap(getBacking, (s) => s.listRollups(q)),
    getActor: (id, opts) => Effect.flatMap(getBacking, (s) => s.getActor(id, opts)),
    upsertSovereignActorMetadata: (inp) =>
      withSyncSnapshot((s) => s.upsertSovereignActorMetadata(inp)),
    getArtifact: (key) => Effect.flatMap(getBacking, (s) => s.getArtifact(key)),
    getGraph: (q) => Effect.flatMap(getBacking, (s) => s.getGraph(q)),
    listOwnerTransactions: (owner) =>
      Effect.flatMap(getBacking, (s) => s.listOwnerTransactions(owner)),
    changeDisclosure: (inp) => withSyncSnapshot((s) => s.changeDisclosure(inp)),
    accrueRoyaltyMsat: (inp) => withSyncSnapshot((s) => s.accrueRoyaltyMsat(inp)),
    recordRoyaltySweep: (inp) => withSyncSnapshot((s) => s.recordRoyaltySweep(inp)),
    getRoyaltyLedger: (pk) => Effect.flatMap(getBacking, (s) => s.getRoyaltyLedger(pk)),
    getIngestionCursor: (src) => Effect.flatMap(getBacking, (s) => s.getIngestionCursor(src)),
    advanceIngestionCursor: (cur) => withSyncSnapshot((s) => s.advanceIngestionCursor(cur)),
    subscribeEvents: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    hydratePublicTransaction: (tx, meta) => {
      if (backing) {
        backing.hydratePublicTransaction(tx, meta)
      } else {
        queuedPublicHydrations.push({ tx, meta })
      }
    },
    exportDurableStateSnapshot: () =>
      backing ? backing.exportDurableStateSnapshot() : cachedSnapshot,
    hydrateDurableStateSnapshot: (serialized) => {
      cachedSnapshot = serialized
      if (backing) {
        backing.hydrateDurableStateSnapshot(serialized)
      } else {
        queuedSnapshot = serialized
      }
    }
  }
}
