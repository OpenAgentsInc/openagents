import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { Db, type DbApi } from "../src/server/db.ts"
import { Migration, Migrations } from "../src/server/migrations.ts"

describe("Migrations.run PostgreSQL pooled advisory lock safety", () => {
  it("uses transaction-scoped pg_try_advisory_xact_lock and fast-paths already-applied ledgers", async () => {
    const executedSql: Array<{ readonly inTx: boolean; readonly sql: string }> = []
    const ledgerRows: Array<{ id: string; batch: number; checksum: string; applied_at: string }> = []
    let txDepth = 0

    const mockPostgresDb: DbApi = {
      dialect: "postgres",
      quoteIdent: (id) => `"${id.replace(/"/g, '""')}"`,
      query: <Row = Record<string, unknown>>(sql: string, params?: ReadonlyArray<unknown>) =>
        Effect.sync(() => {
          executedSql.push({ inTx: txDepth > 0, sql })
          if (sql.includes("pg_try_advisory_lock(")) {
            throw new Error("Forbidden session-scoped pg_try_advisory_lock on pooled Db!")
          }
          if (sql.includes("pg_try_advisory_xact_lock")) {
            expect(txDepth).toBeGreaterThan(0)
            return [{ locked: true }] as unknown as ReadonlyArray<Row>
          }
          if (sql.includes('FROM "_effuse_migrations"')) {
            return [...ledgerRows] as unknown as ReadonlyArray<Row>
          }
          void params
          return [] as unknown as ReadonlyArray<Row>
        }),
      exec: (sql: string, params?: ReadonlyArray<unknown>) =>
        Effect.sync(() => {
          executedSql.push({ inTx: txDepth > 0, sql })
          if (sql.startsWith('INSERT INTO "_effuse_migrations"') && params) {
            ledgerRows.push({
              id: String(params[0]),
              batch: Number(params[1]),
              checksum: String(params[2]),
              applied_at: String(params[3])
            })
          }
          return { rowCount: 1 }
        }),
      transaction: (eff) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            txDepth += 1
          }),
          () => eff,
          () =>
            Effect.sync(() => {
              txDepth -= 1
            })
        ),
      observeTransaction: () => Effect.void,
      withWriter: (eff) => eff,
      withCursor: (_sql, _params, use) =>
        use({
          nextBatch: () => Effect.succeed([]),
          close: () => Effect.void
        }),
      markStickyWriter: () => Effect.void,
      stats: () => ({
        writerQueries: 0,
        readerQueries: 0,
        idlePings: 0,
        lostConnectionRetries: 0,
        conflictRetries: 0,
        passwordProviderCalls: 0,
        sqliteBeginImmediateCount: 0
      }),
      inspectPool: () => ({
        activeWriters: 0,
        activeReaders: 0,
        idleWriters: 1,
        idleReaders: 0,
        maxConnections: 4,
        writerBackendPids: [1001]
      }),
      failNextCommitWithUnknownOnceForTest: () => {},
      severNextQueryOnceForTest: () => {}
    }

    const m1 = Migration.define({
      id: "0001_init",
      up: (s) =>
        s.createTable("widgets", (t) => {
          t.string("id").primary()
        })
    })

    const first = await Effect.runPromise(
      Migrations.run([m1]).pipe(Effect.provideService(Db, mockPostgresDb))
    )
    expect(first.applied).toEqual(["0001_init"])
    expect(
      executedSql.some((e) => e.sql.includes("pg_try_advisory_xact_lock") && e.inTx)
    ).toBe(true)

    const countBeforeFastPath = executedSql.length
    const second = await Effect.runPromise(
      Migrations.run([m1]).pipe(Effect.provideService(Db, mockPostgresDb))
    )
    expect(second.applied).toEqual([])
    expect(second.batch).toBe(1)
    const fastPathQueries = executedSql.slice(countBeforeFastPath)
    expect(fastPathQueries.some((e) => e.sql.includes("advisory"))).toBe(false)
  })
})
