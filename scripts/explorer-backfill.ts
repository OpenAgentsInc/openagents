#!/usr/bin/env node
/**
 * Channel 5 — Deterministic Genesis & Historical Effuse SQL Ledger Backfill (`#15020` `EX-03`, `#15137` `EC-M3c`).
 *
 * Idempotently imports:
 *   1. All 24 real mainnet settlements from Sovereign Agent Logs `#001` & `#002`
 *      verifying exact `2,500-sat` ecosystem conservation (`Alice 150`, `Bob 550`,
 *      `Carol 350`, `Dave 475`, `Psionic Code 175`, `Compute DVM 0`, `X402 Compute 800`).
 *   2. Existing production/staging `credit_ledger` (`grant` & `debit`) SQL rows via
 *      Effuse `Db` when `DATABASE_URL` or `OA_DATABASE_URL` (or `--db <url>`) is configured.
 *
 * Usage:
 *   node --experimental-strip-types scripts/explorer-backfill.ts [--genesis-only] [--dry-run] [--db <url>] [--account-id <id>] [--json]
 */
import fs from "node:fs"
import { registerHooks } from "node:module"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Data, Effect } from "effect"
import {
  recordCreditDebitInExplorer,
  recordCreditGrantInExplorer
} from "../apps/web/src/server/explorer/explorerChannel1Hooks.ts"
import { makeExplorerLedgerMemory } from "../apps/web/src/server/explorer/explorerLedgerMemory.ts"
import type { ExplorerLedgerServiceApi } from "../apps/web/src/server/explorer/explorerLedgerTypes.ts"
import {
  GENESIS_CONSERVED_POOL_SATS,
  GENESIS_EXPECTED_BALANCES_SATS,
  GENESIS_MAINNET_TRANSACTIONS
} from "../apps/web/src/server/explorer/genesisBackfillData.ts"

class ExplorerBackfillDbError extends Data.TaggedError("ExplorerBackfillDbError")<{
  readonly message: string
}> {}

export interface ExplorerBackfillSummary {
  readonly mode: "memory" | "effuse"
  readonly dryRun: boolean
  readonly genesisTransactionsTotal: number
  readonly genesisCreatedCount: number
  readonly conservedPoolSats: number
  readonly actorBalancesSats: Readonly<Record<string, number>>
  readonly creditLedgerRowsBackfilled: number
}

interface CreditLedgerDecodedDoc {
  readonly _id: string
  readonly entryId: string
  readonly accountId: string
  readonly kind: string
  readonly amountMicros: number
  readonly reason: string
  readonly model?: string | undefined
  readonly grantId?: string | undefined
  readonly inputTokens?: number | undefined
  readonly outputTokens?: number | undefined
  readonly cachedTokens?: number | undefined
  readonly reasoningTokens?: number | undefined
  readonly createdAtMs: number
}

let tsHooksRegistered = false

const ensureNodeTsResolveHooks = (): void => {
  if (tsHooksRegistered) return
  tsHooksRegistered = true
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context)
      } catch (err) {
        if (specifier === "@openagentsinc/server-core/server") {
          const entry = path.join(repoRoot, "packages/effuse/src/server/index.ts")
          if (fs.existsSync(entry)) {
            return nextResolve(pathToFileURL(entry).href, context)
          }
        }
        if (
          (specifier.startsWith("./") || specifier.startsWith("../")) &&
          context.parentURL?.startsWith("file://")
        ) {
          const parentDir = path.dirname(fileURLToPath(context.parentURL))
          const candidates: Array<string> = []
          if (specifier.endsWith(".js")) {
            const stem = specifier.slice(0, -3)
            candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`)
          } else if (specifier.endsWith(".mjs")) {
            candidates.push(`${specifier.slice(0, -4)}.mts`)
          } else if (!/\.(?:[cm]?[jt]sx?|json|node)$/i.test(specifier)) {
            candidates.push(`${specifier}.ts`, `${specifier}.mts`, `${specifier}/index.ts`)
          }
          for (const candidate of candidates) {
            const fullPath = path.resolve(parentDir, candidate)
            if (fs.existsSync(fullPath)) {
              return nextResolve(pathToFileURL(fullPath).href, context)
            }
          }
        }
        throw err
      }
    }
  })
}

const loadEffuseExplorerDeps = () =>
  Effect.tryPromise({
    try: async () => {
      ensureNodeTsResolveHooks()
      const [effuseServer, dbCatalog, explorerSvc] = await Promise.all([
        import("../packages/effuse/src/server/index.ts"),
        import("../apps/web/src/server/db/index.ts"),
        import("../apps/web/src/server/explorer/ExplorerLedgerService.ts")
      ])
      return { effuseServer, dbCatalog, explorerSvc }
    },
    catch: (err) =>
      new ExplorerBackfillDbError({
        message: err instanceof Error ? err.message : String(err)
      })
  })

export const runExplorerBackfillEffect = (opts?: {
  readonly ledger?: ExplorerLedgerServiceApi | undefined
  readonly dbUrl?: string | undefined
  readonly genesisOnly?: boolean | undefined
  readonly dryRun?: boolean | undefined
  readonly creditAccountIds?: ReadonlyArray<string> | undefined
}): Effect.Effect<ExplorerBackfillSummary, ExplorerBackfillDbError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const dryRun = opts?.dryRun === true
      const resolvedDbUrl = (
        opts?.dbUrl ??
        process.env["DATABASE_URL"] ??
        process.env["OA_DATABASE_URL"] ??
        ""
      ).trim()
      const shouldConnectDb = !opts?.genesisOnly && resolvedDbUrl.length > 0

      let activeDb: import("../packages/effuse/src/server/index.ts").DbApi | null = null
      let loadedDeps:
        | Effect.Effect.Success<ReturnType<typeof loadEffuseExplorerDeps>>
        | null = null

      if (shouldConnectDb) {
        const deps = yield* loadEffuseExplorerDeps()
        loadedDeps = deps
        const { Db, inferDialectFromUrl, makeDbService, Migrations } = deps.effuseServer
        const built = yield* Effect.acquireRelease(
          makeDbService({
            dialect: inferDialectFromUrl(resolvedDbUrl),
            writeUrl: resolvedDbUrl
          }),
          (handle) => handle.closeAll
        )
        if (!dryRun) {
          yield* Migrations.run(deps.dbCatalog.WEB_MIGRATIONS, { env: "development" }).pipe(
            Effect.provideService(Db, Db.of(built.api)),
            Effect.mapError(
              (err) =>
                new ExplorerBackfillDbError({
                  message: `Migration failed: ${err.message}`
                })
            )
          )
        }
        activeDb = built.api
      }

      const memoryMirror = makeExplorerLedgerMemory({ seedGenesis: false })
      const ledger: ExplorerLedgerServiceApi =
        opts?.ledger ??
        (activeDb && loadedDeps && !dryRun
          ? loadedDeps.explorerSvc.ExplorerLedgerService.makeEffuseDb({
              db: activeDb,
              options: { seedGenesis: false }
            })
          : memoryMirror)

      const seedRes = yield* ledger.seedGenesisMainnetPool().pipe(
        Effect.mapError(
          (err) =>
            new ExplorerBackfillDbError({
              message: err instanceof Error ? err.message : String(err)
            })
        )
      )

      const actorBalancesSats: Record<string, number> = {}
      let sumBalances = 0
      for (const [actorKey, expectedSats] of Object.entries(GENESIS_EXPECTED_BALANCES_SATS)) {
        const detail = yield* ledger.getActor(actorKey).pipe(
          Effect.mapError(
            (err) =>
              new ExplorerBackfillDbError({
                message: err instanceof Error ? err.message : String(err)
              })
          )
        )
        if (!detail) {
          return yield* new ExplorerBackfillDbError({
            message: `Genesis backfill missing actor ${actorKey}`
          })
        }
        const netSats = detail.actor.totalReceivedSats - detail.actor.totalSentSats
        if (netSats !== expectedSats) {
          return yield* new ExplorerBackfillDbError({
            message: `Genesis conservation mismatch for ${actorKey}: expected ${expectedSats} sats, got ${netSats} sats`
          })
        }
        actorBalancesSats[actorKey] = netSats
        sumBalances += netSats
      }
      if (sumBalances !== GENESIS_CONSERVED_POOL_SATS) {
        return yield* new ExplorerBackfillDbError({
          message: `Total Genesis pool mismatch: expected ${GENESIS_CONSERVED_POOL_SATS} sats, got ${sumBalances} sats`
        })
      }

      yield* ledger
        .advanceIngestionCursor({
          sourceId: "backfill:sovereign_logs_001_002",
          lastEventCreatedAtSec: Math.floor(Date.parse("2026-12-21T02:03:02.000Z") / 1000),
          lastEventId: "5f8747d9-769b-5aab-b442-1cb41c7793e3",
          ch103SetDigest: null,
          processedCount: GENESIS_MAINNET_TRANSACTIONS.length,
          updatedAtMs: Date.now()
        })
        .pipe(
          Effect.mapError(
            (err) =>
              new ExplorerBackfillDbError({
                message: err instanceof Error ? err.message : String(err)
              })
          )
        )

      let creditLedgerRowsBackfilled = 0
      if (activeDb && loadedDeps && !opts?.genesisOnly) {
        const q = activeDb.quoteIdent
        const { creditLedgerTable, decodeRowFromSql } = loadedDeps.dbCatalog
        const tableSql = q(creditLedgerTable.sqlName)
        const accountFilter =
          opts?.creditAccountIds && opts.creditAccountIds.length > 0
            ? opts.creditAccountIds
            : null

        const ingestDecodedEntries = (entries: ReadonlyArray<CreditLedgerDecodedDoc>) =>
          Effect.gen(function* () {
            for (const entry of entries) {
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
                  inputTokens: entry.inputTokens ?? 0,
                  outputTokens: (entry.outputTokens ?? 0) + (entry.reasoningTokens ?? 0),
                  cachedTokens: entry.cachedTokens ?? 0,
                  nowMs: entry.createdAtMs
                })
                creditLedgerRowsBackfilled += 1
              }
            }
          })

        const queryCreditPage = (
          whereSql: string,
          params: ReadonlyArray<unknown>
        ): Effect.Effect<ReadonlyArray<CreditLedgerDecodedDoc>> =>
          activeDb
            .query<Record<string, unknown>>(
              `SELECT * FROM ${tableSql} ${whereSql}`,
              params
            )
            .pipe(
              Effect.map((rows) =>
                rows.map((row) => decodeRowFromSql<CreditLedgerDecodedDoc>(creditLedgerTable, row))
              ),
              Effect.orElseSucceed((): ReadonlyArray<CreditLedgerDecodedDoc> => [])
            )

        const pageLimit = 200
        if (accountFilter) {
          for (const accountId of accountFilter) {
            let offset = 0
            for (;;) {
              const rows = yield* queryCreditPage(
                `WHERE ${q("account_id")} = ? AND ${q("kind")} IN ('grant', 'debit') ORDER BY ${q("created_at_ms")} ASC, ${q("id")} ASC LIMIT ? OFFSET ?`,
                [accountId, pageLimit, offset]
              )
              if (rows.length === 0) break
              yield* ingestDecodedEntries(rows)
              if (rows.length < pageLimit) break
              offset += rows.length
            }
          }
        } else {
          let offset = 0
          for (;;) {
            const rows = yield* queryCreditPage(
              `WHERE ${q("kind")} IN ('grant', 'debit') ORDER BY ${q("created_at_ms")} ASC, ${q("id")} ASC LIMIT ? OFFSET ?`,
              [pageLimit, offset]
            )
            if (rows.length === 0) break
            yield* ingestDecodedEntries(rows)
            if (rows.length < pageLimit) break
            offset += rows.length
          }
        }

        yield* ledger
          .advanceIngestionCursor({
            sourceId: "backfill:credit_ledger",
            lastEventCreatedAtSec: Math.floor(Date.now() / 1000),
            lastEventId: null,
            ch103SetDigest: null,
            processedCount: creditLedgerRowsBackfilled,
            updatedAtMs: Date.now()
          })
          .pipe(Effect.ignore)
      }

      const effectiveMode: ExplorerBackfillSummary["mode"] =
        activeDb !== null && !dryRun ? "effuse" : "memory"

      return {
        mode: effectiveMode,
        dryRun,
        genesisTransactionsTotal: GENESIS_MAINNET_TRANSACTIONS.length,
        genesisCreatedCount: seedRes.seededCount,
        conservedPoolSats: sumBalances,
        actorBalancesSats,
        creditLedgerRowsBackfilled
      }
    })
  )

interface ExplorerCliArgs {
  readonly genesisOnly: boolean
  readonly dryRun: boolean
  readonly json: boolean
  readonly dbUrl?: string | undefined
  readonly creditAccountIds: ReadonlyArray<string>
}

const parseExplorerCliArgs = (argv: ReadonlyArray<string>): ExplorerCliArgs => {
  let genesisOnly = false
  let dryRun = false
  let json = false
  let dbUrl: string | undefined
  const creditAccountIds: Array<string> = []

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === "--") continue
    if (arg === "--genesis-only") {
      genesisOnly = true
    } else if (arg === "--dry-run") {
      dryRun = true
    } else if (arg === "--json") {
      json = true
    } else if (arg === "--db" && argv[i + 1]) {
      dbUrl = argv[++i]!.trim()
    } else if (arg.startsWith("--db=")) {
      dbUrl = arg.slice("--db=".length).trim()
    } else if (arg === "--account-id" && argv[i + 1]) {
      creditAccountIds.push(argv[++i]!.trim())
    } else if (arg.startsWith("--account-id=")) {
      creditAccountIds.push(arg.slice("--account-id=".length).trim())
    } else {
      throw new Error(`Unknown CLI flag: ${arg}`)
    }
  }

  return {
    genesisOnly,
    dryRun,
    json,
    ...(dbUrl ? { dbUrl } : {}),
    creditAccountIds
  }
}

const isDirectMain =
  typeof process.argv[1] === "string" &&
  process.argv[1].endsWith("explorer-backfill.ts")

if (isDirectMain) {
  const cli = parseExplorerCliArgs(process.argv.slice(2))
  const summary = await Effect.runPromise(
    runExplorerBackfillEffect({
      genesisOnly: cli.genesisOnly,
      dryRun: cli.dryRun,
      ...(cli.dbUrl ? { dbUrl: cli.dbUrl } : {}),
      ...(cli.creditAccountIds.length > 0 ? { creditAccountIds: cli.creditAccountIds } : {})
    })
  )
  if (cli.json) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
  } else {
    process.stdout.write(
      `[explorer-backfill] OK (${summary.mode}) — ${summary.genesisTransactionsTotal} Genesis txs verified (${summary.conservedPoolSats} sats conserved across 7 wallets, credit_ledger rows=${summary.creditLedgerRowsBackfilled}).\n`
    )
  }
}
