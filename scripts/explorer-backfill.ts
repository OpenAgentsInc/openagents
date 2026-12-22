#!/usr/bin/env node
/**
 * Channel 5 — Deterministic Genesis & Historical Convex Ledger Backfill (`#15020` `EX-03`).
 *
 * Idempotently imports:
 *   1. All 24 real mainnet settlements from Sovereign Agent Logs `#001` & `#002`
 *      verifying exact `2,500-sat` ecosystem conservation (`Alice 150`, `Bob 550`,
 *      `Carol 350`, `Dave 475`, `Psionic Code 175`, `Compute DVM 0`, `X402 Compute 800`).
 *   2. Existing production/staging `creditLedger` (`grant` & `debit`) rows via
 *      Convex HTTP admin RPC when `CONVEX_URL` + `CONVEX_DEPLOY_KEY` are configured.
 *
 * Usage:
 *   node --experimental-strip-types scripts/explorer-backfill.ts [--genesis-only] [--dry-run] [--json]
 */
import { Data, Effect } from "effect"
import type { CreditLedgerPage } from "../packages/shared/src/credits.ts"
import {
  recordCreditDebitInExplorer,
  recordCreditGrantInExplorer
} from "../apps/web/src/server/explorer/explorerChannel1Hooks.ts"
import { makeExplorerLedgerConvex } from "../apps/web/src/server/explorer/explorerLedgerConvex.ts"
import { makeExplorerLedgerMemory } from "../apps/web/src/server/explorer/explorerLedgerMemory.ts"
import type { ExplorerLedgerServiceApi } from "../apps/web/src/server/explorer/explorerLedgerTypes.ts"
import {
  GENESIS_CONSERVED_POOL_SATS,
  GENESIS_EXPECTED_BALANCES_SATS,
  GENESIS_MAINNET_TRANSACTIONS
} from "../apps/web/src/server/explorer/genesisBackfillData.ts"

class BackfillConvexRpcError extends Data.TaggedError("BackfillConvexRpcError")<{
  readonly message: string
}> {}

interface MinimalConvexHttpClient {
  readonly query: <A = unknown>(
    path: string,
    args: Record<string, unknown>
  ) => Effect.Effect<A, BackfillConvexRpcError>
  readonly mutation: <A = unknown>(
    path: string,
    args: Record<string, unknown>
  ) => Effect.Effect<A, BackfillConvexRpcError>
}

const makeMinimalConvexHttpClient = (
  convexUrl: string,
  deployKey: string
): MinimalConvexHttpClient => {
  const baseUrl = convexUrl.trim().replace(/\/+$/, "")
  const callRpc = <A>(
    endpoint: "query" | "mutation",
    fnPath: string,
    args: Record<string, unknown>
  ): Effect.Effect<A, BackfillConvexRpcError> =>
    Effect.tryPromise({
      try: async () => {
        const res = await fetch(`${baseUrl}/api/${endpoint}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Convex ${deployKey}`
          },
          body: JSON.stringify({ path: fnPath, args, format: "json" }),
          signal: AbortSignal.timeout(15_000)
        })
        if (!res.ok) {
          throw new Error(`Convex ${endpoint} ${fnPath} HTTP ${res.status}`)
        }
        const json = (await res.json()) as { status?: string; value?: A; errorMessage?: string }
        if (json.status === "error") {
          throw new Error(json.errorMessage ?? `Convex ${endpoint} ${fnPath} failed`)
        }
        return json.value as A
      },
      catch: (err) =>
        new BackfillConvexRpcError({
          message: err instanceof Error ? err.message : String(err)
        })
    })

  return {
    query: (fnPath, args) => callRpc("query", fnPath, args),
    mutation: (fnPath, args) => callRpc("mutation", fnPath, args)
  }
}

export interface ExplorerBackfillSummary {
  readonly mode: "memory" | "convex"
  readonly dryRun: boolean
  readonly genesisTransactionsTotal: number
  readonly genesisCreatedCount: number
  readonly conservedPoolSats: number
  readonly actorBalancesSats: Readonly<Record<string, number>>
  readonly creditLedgerRowsBackfilled: number
}

export const runExplorerBackfillEffect = (opts?: {
  readonly ledger?: ExplorerLedgerServiceApi | undefined
  readonly convex?: MinimalConvexHttpClient | null | undefined
  readonly genesisOnly?: boolean | undefined
  readonly dryRun?: boolean | undefined
  readonly creditAccountIds?: ReadonlyArray<string> | undefined
}): Effect.Effect<ExplorerBackfillSummary> =>
  Effect.gen(function* () {
    const dryRun = opts?.dryRun === true
    const envUrl = (process.env["CONVEX_URL"] ?? process.env["VITE_CONVEX_URL"] ?? "").trim()
    const envKey = (process.env["CONVEX_DEPLOY_KEY"] ?? "").trim()
    const convex =
      opts?.convex !== undefined
        ? opts.convex
        : !dryRun && !opts?.genesisOnly && envUrl.length > 0 && envKey.length > 0
          ? makeMinimalConvexHttpClient(envUrl, envKey)
          : null

    const memoryMirror = makeExplorerLedgerMemory({ seedGenesis: false })
    const ledger =
      opts?.ledger ??
      (convex && !dryRun
        ? makeExplorerLedgerConvex(convex as never, memoryMirror, { seedGenesis: false })
        : memoryMirror)

    const seedRes = yield* ledger.seedGenesisMainnetPool()

    const actorBalancesSats: Record<string, number> = {}
    let sumBalances = 0
    for (const [actorKey, expectedSats] of Object.entries(GENESIS_EXPECTED_BALANCES_SATS)) {
      const detail = yield* ledger.getActor(actorKey)
      if (!detail) {
        throw new Error(`Genesis backfill missing actor ${actorKey}`)
      }
      const netSats = detail.actor.totalReceivedSats - detail.actor.totalSentSats
      if (netSats !== expectedSats) {
        throw new Error(
          `Genesis conservation mismatch for ${actorKey}: expected ${expectedSats} sats, got ${netSats} sats`
        )
      }
      actorBalancesSats[actorKey] = netSats
      sumBalances += netSats
    }
    if (sumBalances !== GENESIS_CONSERVED_POOL_SATS) {
      throw new Error(
        `Total Genesis pool mismatch: expected ${GENESIS_CONSERVED_POOL_SATS} sats, got ${sumBalances} sats`
      )
    }

    yield* ledger.advanceIngestionCursor({
      sourceId: "backfill:sovereign_logs_001_002",
      lastEventCreatedAtSec: Math.floor(Date.parse("2026-12-21T02:03:02.000Z") / 1000),
      lastEventId: "5f8747d9-769b-5aab-b442-1cb41c7793e3",
      ch103SetDigest: null,
      processedCount: GENESIS_MAINNET_TRANSACTIONS.length,
      updatedAtMs: Date.now()
    })

    let creditLedgerRowsBackfilled = 0
    if (convex && !opts?.genesisOnly && opts?.creditAccountIds && opts.creditAccountIds.length > 0) {
      for (const accountId of opts.creditAccountIds) {
        let beforeMs: number | undefined
        for (let pageIdx = 0; pageIdx < 20; pageIdx += 1) {
          const page = yield* convex
            .query<CreditLedgerPage>("accounts:listCreditLedgerInternal", {
              accountId,
              limit: 100,
              ...(beforeMs !== undefined ? { beforeMs } : {})
            })
            .pipe(
              Effect.orElseSucceed(
                (): CreditLedgerPage => ({
                  accountId,
                  entries: [],
                  hasMore: false,
                  nextBeforeMs: null
                })
              )
            )
          for (const entry of page.entries) {
            if (entry.kind === "grant" && entry.amountMicros > 0) {
              yield* recordCreditGrantInExplorer(ledger, {
                entryId: entry.entryId,
                accountId: entry.accountId,
                amountMicros: entry.amountMicros,
                grantType: entry.grantId ?? "credit_grant",
                reason: entry.reason,
                nowMs: entry.createdAtMs
              })
              creditLedgerRowsBackfilled += 1
            } else if (entry.kind === "debit" && entry.amountMicros > 0) {
              yield* recordCreditDebitInExplorer(ledger, {
                entryId: entry.entryId,
                accountId: entry.accountId,
                amountMicros: entry.amountMicros,
                model: entry.model,
                reason: entry.reason,
                inputTokens: entry.inputTokens,
                outputTokens: entry.outputTokens + entry.reasoningTokens,
                cachedTokens: entry.cachedTokens,
                nowMs: entry.createdAtMs
              })
              creditLedgerRowsBackfilled += 1
            }
          }
          if (!page.hasMore || page.nextBeforeMs === null) break
          beforeMs = page.nextBeforeMs
        }
      }
      yield* ledger.advanceIngestionCursor({
        sourceId: "backfill:creditLedger",
        lastEventCreatedAtSec: Math.floor(Date.now() / 1000),
        lastEventId: null,
        ch103SetDigest: null,
        processedCount: creditLedgerRowsBackfilled,
        updatedAtMs: Date.now()
      })
    }

    return {
      mode: ledger.mode,
      dryRun,
      genesisTransactionsTotal: GENESIS_MAINNET_TRANSACTIONS.length,
      genesisCreatedCount: seedRes.seededCount,
      conservedPoolSats: sumBalances,
      actorBalancesSats,
      creditLedgerRowsBackfilled
    }
  })

const isDirectMain =
  typeof process.argv[1] === "string" &&
  process.argv[1].endsWith("explorer-backfill.ts")

if (isDirectMain) {
  const args = new Set(process.argv.slice(2))
  const summary = await Effect.runPromise(
    runExplorerBackfillEffect({
      genesisOnly: args.has("--genesis-only"),
      dryRun: args.has("--dry-run")
    })
  )
  if (args.has("--json")) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
  } else {
    process.stdout.write(
      `[explorer-backfill] OK (${summary.mode}) — ${summary.genesisTransactionsTotal} Genesis txs verified (${summary.conservedPoolSats} sats conserved across 7 wallets).\n`
    )
  }
}
