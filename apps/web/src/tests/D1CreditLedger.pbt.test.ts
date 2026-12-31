/**
 * `@anomaly/tear` Property-Based Conservation & Concurrent `SERIALIZABLE` Retry Suite
 * for Domain D1 USD Credit Ledger (`apps/web/src/tests/D1CreditLedger.pbt.test.ts`, `#15131`).
 *
 * Drives `>= 30` seeded runs of concurrent multi-fiber waves mixing:
 *   - `grantCredits` (including duplicate `grantId` idempotency collisions)
 *   - `claimGitHubStarter` (`$10.00` starter grant contention on identical GitHub user IDs)
 *   - `deduct` (including duplicate `idempotencyKey` / `turnId` replays)
 *   - `reserveCredits` -> `settleReservation` (`actual < reserved` refund, `actual === reserved`,
 *     `actual > reserved` overage, and duplicate settlement replays)
 *   - `refundCredits` (including duplicate `refundId` replays)
 *
 * Verifies on BOTH `sqlite://:memory:` and live PostgreSQL 17 (`SERIALIZABLE` `40001` retries):
 *   1. `0` negative balances (`summary.balanceUsdMicros >= 0` and `0 <= remaining_micros <= initial_micros`
 *      for every `credit_grants` row).
 *   2. `0` lost or duplicated cents (`SUM(credit_ledger.delta_micros) === summary.balanceUsdMicros`).
 *   3. Exact agreement between `account_balances.promo_micros`, `SUM(credit_grants.remaining_micros)`,
 *      and `SUM(credit_ledger.delta_micros)`.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  Db,
  type DbApi,
  makeDbService,
  Migrations
} from "@openagentsinc/server-core/server"
import { STARTER_CREDIT_MICROS } from "@openagentsinc/shared/credits.ts"
import { Effect } from "effect"
import { afterAll, beforeAll, describe, expect } from "vitest"
import { CreditLedgerService } from "../server/CreditLedgerService.ts"
import { WEB_MIGRATIONS } from "../server/db/migrations/index.ts"

interface EphemeralPgCluster {
  readonly adminUrl: string
  readonly createIsolatedDatabase: (dbName: string) => Promise<string>
  readonly stop: () => Promise<void>
}

function discoverPostgresBinDirs(): ReadonlyArray<string> {
  const dirs: Array<string> = []
  for (const brewCellar of ["/opt/homebrew/Cellar", "/usr/local/Cellar"]) {
    if (fs.existsSync(brewCellar)) {
      for (const pkg of ["postgresql@17", "postgresql@16", "postgresql"]) {
        const pkgDir = path.join(brewCellar, pkg)
        if (!fs.existsSync(pkgDir)) continue
        for (const ver of fs.readdirSync(pkgDir).sort().reverse()) {
          const binDir = path.join(pkgDir, ver, "bin")
          if (fs.existsSync(path.join(binDir, "initdb"))) {
            dirs.push(binDir)
          }
        }
      }
    }
  }
  const nixStore = "/nix/store"
  if (fs.existsSync(nixStore)) {
    try {
      for (const entry of fs.readdirSync(nixStore)) {
        if (entry.includes("postgresql") && !entry.endsWith(".drv")) {
          const binDir = path.join(nixStore, entry, "bin")
          if (
            fs.existsSync(path.join(binDir, "initdb")) &&
            fs.existsSync(path.join(binDir, "postgres"))
          ) {
            dirs.push(binDir)
          }
        }
      }
    } catch {
      // ignore unreadable /nix/store entries
    }
  }
  for (const sysDir of [
    "/usr/lib/postgresql/17/bin",
    "/usr/lib/postgresql/16/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin"
  ]) {
    if (fs.existsSync(path.join(sysDir, "initdb"))) {
      dirs.push(sysDir)
    }
  }
  return dirs
}

function allocateFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

async function startEphemeralPostgres17(): Promise<EphemeralPgCluster | null> {
  const binDirs = discoverPostgresBinDirs()
  if (binDirs.length === 0) return null

  let selectedPostgresBin: string | null = null
  let baseDir = ""
  let dataDir = ""
  let sockDir = ""

  for (const binDir of binDirs) {
    const candidateBase = fs.mkdtempSync(path.join(os.tmpdir(), "oa-d1-pbt-pg-"))
    const candidateData = path.join(candidateBase, "data")
    const candidateSock = path.join(candidateBase, "sock")
    fs.mkdirSync(candidateSock, { recursive: true })
    try {
      execFileSync(
        path.join(binDir, "initdb"),
        ["-D", candidateData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"],
        { stdio: "pipe", timeout: 30_000 }
      )
      selectedPostgresBin = path.join(binDir, "postgres")
      baseDir = candidateBase
      dataDir = candidateData
      sockDir = candidateSock
      break
    } catch {
      fs.rmSync(candidateBase, { recursive: true, force: true })
    }
  }
  if (!selectedPostgresBin) return null

  const port = await allocateFreeLoopbackPort()
  const proc: ChildProcess = spawn(
    selectedPostgresBin,
    ["-D", dataDir, "-k", sockDir, "-h", "127.0.0.1", "-p", String(port), "-F"],
    { stdio: ["ignore", "pipe", "pipe"] }
  )

  await new Promise<void>((resolve, reject) => {
    let stderrAcc = ""
    // arch-allow-timer: hard 15s abort guard while waiting for local PostgreSQL 17 socket readiness
    const timeoutId = setTimeout(() => {
      proc.kill("SIGKILL")
      reject(new Error(`PostgreSQL 17 startup timed out: ${stderrAcc}`))
    }, 15_000)

    const onText = (chunk: Buffer) => {
      stderrAcc += chunk.toString("utf8")
      if (stderrAcc.includes("database system is ready to accept connections")) {
        clearTimeout(timeoutId)
        resolve()
      }
    }
    proc.stdout?.on("data", onText)
    proc.stderr?.on("data", onText)
    proc.once("exit", (code) => {
      clearTimeout(timeoutId)
      reject(new Error(`PostgreSQL 17 exited prematurely (${code}): ${stderrAcc}`))
    })
  })

  const adminUrl = `postgres://postgres@127.0.0.1:${port}/postgres`
  const createIsolatedDatabase = async (dbName: string): Promise<string> => {
    const safeName = dbName.replace(/[^a-z0-9_]/gi, "_").toLowerCase()
    const svc = await Effect.runPromise(makeDbService({ dialect: "postgres", writeUrl: adminUrl }))
    try {
      await Effect.runPromise(
        svc.api.exec(`DROP DATABASE IF EXISTS "${safeName}"`, [], { role: "write" })
      )
      await Effect.runPromise(
        svc.api.exec(`CREATE DATABASE "${safeName}"`, [], { role: "write" })
      )
    } finally {
      await Effect.runPromise(svc.closeAll)
    }
    return `postgres://postgres@127.0.0.1:${port}/${safeName}`
  }

  const stop = async (): Promise<void> => {
    if (proc.exitCode === null && !proc.killed) {
      await new Promise<void>((resolve) => {
        proc.once("exit", () => resolve())
        proc.kill("SIGINT")
        // arch-allow-timer: hard 5s kill fallback for ephemeral postgres shutdown
        setTimeout(() => {
          if (proc.exitCode === null) proc.kill("SIGKILL")
          resolve()
        }, 5_000)
      })
    }
    fs.rmSync(baseDir, { recursive: true, force: true })
  }

  return { adminUrl, createIsolatedDatabase, stop }
}

type LedgerOp =
  | { readonly kind: "grant"; readonly keySlot: number; readonly amountMicros: number }
  | { readonly kind: "starter_claim"; readonly ghSlot: number }
  | { readonly kind: "deduct"; readonly keySlot: number; readonly amountMicros: number }
  | {
      readonly kind: "reserve_and_settle"
      readonly keySlot: number
      readonly reserveMicros: number
      readonly actualMicros: number
      readonly replaySettle: boolean
    }
  | { readonly kind: "refund"; readonly keySlot: number; readonly amountMicros: number }

const arbLedgerOp = gen.oneOf<LedgerOp>([
  gen.record({
    kind: gen.constant("grant" as const),
    keySlot: gen.int({ min: 1, max: 6 }),
    amountMicros: gen.int({ min: 50_000, max: 2_500_000 })
  }),
  gen.record({
    kind: gen.constant("starter_claim" as const),
    ghSlot: gen.int({ min: 1, max: 2 })
  }),
  gen.record({
    kind: gen.constant("deduct" as const),
    keySlot: gen.int({ min: 1, max: 8 }),
    amountMicros: gen.int({ min: 25_000, max: 1_800_000 })
  }),
  gen.record({
    kind: gen.constant("reserve_and_settle" as const),
    keySlot: gen.int({ min: 1, max: 6 }),
    reserveMicros: gen.int({ min: 50_000, max: 1_200_000 }),
    actualMicros: gen.int({ min: 0, max: 1_600_000 }),
    replaySettle: gen.bool()
  }),
  gen.record({
    kind: gen.constant("refund" as const),
    keySlot: gen.int({ min: 1, max: 5 }),
    amountMicros: gen.int({ min: 10_000, max: 600_000 })
  })
])

const arbConcurrentWaves = gen.array(gen.array(arbLedgerOp, { minLength: 2, maxLength: 5 }), {
  minLength: 2,
  maxLength: 4
})

const parseSqlInt = (raw: unknown): number => {
  if (typeof raw === "number") return Math.trunc(raw)
  if (typeof raw === "bigint") return Number(raw)
  if (typeof raw === "string" && raw.trim().length > 0) return Number(raw.trim())
  return 0
}

async function runConservationWavesOnDb(
  db: DbApi,
  accountId: string,
  waves: ReadonlyArray<ReadonlyArray<LedgerOp>>
): Promise<void> {
  const nowMs = 1_800_000_000_000
  const expiresAtMs = nowMs + 30 * 86_400_000
  const oldGhCreatedMs = nowMs - 365 * 86_400_000
  const ledger = CreditLedgerService.makeEffuseDb({
    db,
    enforceBalance: true,
    maxStarterClaims: 50,
    requireExistingTeam: false
  })

  // Track exact net inflows - outflows reported by successful non-duplicate return values!
  let expectedNetMicros = 0

  for (let wIdx = 0; wIdx < waves.length; wIdx++) {
    const wave = waves[wIdx]!
    const effects = wave.map((op, opIdx) =>
      Effect.gen(function* () {
        const ts = nowMs + wIdx * 1_000 + opIdx
        switch (op.kind) {
          case "grant": {
            const res = yield* ledger.grantCredits!({
              accountId,
              grantId: `g_${accountId}_${op.keySlot}`,
              amountMicros: op.amountMicros,
              expiresAtMs,
              reason: "pbt_grant",
              nowMs: ts
            })
            if (res.ok && !res.alreadyGranted) {
              expectedNetMicros += res.amountMicros
            }
            return
          }
          case "starter_claim": {
            const res = yield* ledger.claimGitHubStarter({
              accountId,
              githubUserId: `gh_${accountId}_${op.ghSlot}`,
              githubLogin: `pbt_user_${op.ghSlot}`,
              githubCreatedAtMs: oldGhCreatedMs,
              nowMs: ts
            })
            if (res.ok && !res.alreadyClaimedBySelf) {
              expectedNetMicros += STARTER_CREDIT_MICROS
            }
            return
          }
          case "deduct": {
            const res = yield* ledger.deduct({
              accountId,
              amountMicros: op.amountMicros,
              reason: "pbt_deduct",
              model: "google/gemini-4-neon",
              idempotencyKey: `idem_${accountId}_${op.keySlot}`,
              inputTokens: 1_000,
              outputTokens: 200,
              nowMs: ts
            })
            if (res.ok && !res.alreadyDeducted) {
              expectedNetMicros -= res.deductedMicros
            }
            return
          }
          case "reserve_and_settle": {
            const resId = `resv_${accountId}_${op.keySlot}`
            const r = yield* ledger.reserveCredits({
              accountId,
              reservationId: resId,
              amountMicros: op.reserveMicros,
              reason: "pbt_reserve",
              model: "google/gemini-4-neon",
              nowMs: ts
            })
            if (r.ok && !r.alreadyReserved) {
              expectedNetMicros -= r.reservedMicros
            }
            if (r.ok) {
              const s = yield* ledger.settleReservation({
                accountId,
                reservationId: resId,
                actualMicros: op.actualMicros,
                model: "google/gemini-4-neon",
                inputTokens: 500,
                outputTokens: 100,
                nowMs: ts + 1
              })
              if (s.ok && !s.alreadySettled) {
                expectedNetMicros += s.refundedMicros - s.extraDeductedMicros
              }
              if (op.replaySettle) {
                const replay = yield* ledger.settleReservation({
                  accountId,
                  reservationId: resId,
                  actualMicros: op.actualMicros,
                  model: "google/gemini-4-neon",
                  nowMs: ts + 2
                })
                expect(replay.ok).toBe(true)
                expect(replay.alreadySettled).toBe(true)
              }
            }
            return
          }
          case "refund": {
            const rf = yield* ledger.refundCredits({
              accountId,
              refundId: `rf_${accountId}_${op.keySlot}`,
              amountMicros: op.amountMicros,
              reason: "pbt_refund",
              expiresAtMs,
              nowMs: ts
            })
            if (rf.ok && !rf.alreadyRefunded) {
              expectedNetMicros += rf.refundedMicros
            }
            return
          }
        }
      })
    )

    await Effect.runPromise(Effect.all(effects, { concurrency: "unbounded" }))

    const [summary, grants, ledgerSumRows, balanceRows] = await Effect.runPromise(
      Effect.all([
        ledger.getAccountSummary(accountId, nowMs + (wIdx + 1) * 2_000),
        ledger.listGrants!(accountId),
        db.query<Record<string, unknown>>(
          `SELECT COALESCE(SUM(${db.quoteIdent("delta_micros")}), 0) AS net_delta FROM ${db.quoteIdent("credit_ledger")} WHERE ${db.quoteIdent("account_id")} = ?`,
          [accountId]
        ),
        db.query<Record<string, unknown>>(
          `SELECT ${db.quoteIdent("promo_micros")} FROM ${db.quoteIdent("account_balances")} WHERE ${db.quoteIdent("account_id")} = ? LIMIT 1`,
          [accountId]
        )
      ])
    )

    // Invariant 1: 0 negative balances and 0 grant overdrafts
    expect(summary.balanceUsdMicros).toBeGreaterThanOrEqual(0)
    let sumGrantRemaining = 0
    for (const g of grants) {
      expect(g.remainingMicros).toBeGreaterThanOrEqual(0)
      expect(g.remainingMicros).toBeLessThanOrEqual(g.initialMicros)
      sumGrantRemaining += g.remainingMicros
    }

    // Invariant 2: Exact cent/micro conservation across grants, account_balances, credit_ledger, and return values!
    const sqlLedgerNet = parseSqlInt(ledgerSumRows[0]?.["net_delta"])
    const sqlStoredPromo = balanceRows[0] ? parseSqlInt(balanceRows[0]["promo_micros"]) : 0

    expect(summary.balanceUsdMicros).toBe(expectedNetMicros)
    expect(sumGrantRemaining).toBe(expectedNetMicros)
    expect(sqlLedgerNet).toBe(expectedNetMicros)
    expect(sqlStoredPromo).toBe(expectedNetMicros)
  }
}

describe("Domain D1 CreditLedger @anomaly/tear Property-Based Conservation Suite (#15131)", () => {
  let pgCluster: EphemeralPgCluster | null = null
  let pgSharedDb: { readonly api: DbApi; readonly closeAll: Effect.Effect<void> } | null = null
  let runSeq = 0

  beforeAll(async () => {
    pgCluster = await startEphemeralPostgres17()
    if (pgCluster) {
      const pgUrl = await pgCluster.createIsolatedDatabase("d1_credit_ledger_pbt")
      pgSharedDb = await Effect.runPromise(
        makeDbService({ dialect: "postgres", writeUrl: pgUrl, maxConnections: 8 })
      )
      await Effect.runPromise(
        Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(
          Effect.provideService(Db, pgSharedDb.api)
        )
      )
    }
  }, 60_000)

  afterAll(async () => {
    if (pgSharedDb) {
      await Effect.runPromise(pgSharedDb.closeAll)
      pgSharedDb = null
    }
    if (pgCluster) {
      await pgCluster.stop()
      pgCluster = null
    }
  }, 30_000)

  propTest(
    "SQLite :memory: — preserves 0 negative balances and exact cent conservation across >=30 concurrent waves",
    { maxRuns: 30, timeout: 60_000 },
    property(arbConcurrentWaves, async (waves) => {
      runSeq += 1
      const svc = await Effect.runPromise(
        makeDbService({ dialect: "sqlite", writeUrl: "sqlite://:memory:" })
      )
      try {
        await Effect.runPromise(
          Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(
            Effect.provideService(Db, svc.api)
          )
        )
        await runConservationWavesOnDb(svc.api, `acct_sqlite_pbt_${runSeq}`, waves)
      } finally {
        await Effect.runPromise(svc.closeAll)
      }
    })
  )

  propTest(
    "PostgreSQL 17 SERIALIZABLE (40001 retries) — preserves 0 negative balances and exact cent conservation across >=25 concurrent waves",
    { maxRuns: 25, timeout: 60_000 },
    property(arbConcurrentWaves, async (waves) => {
      expect(pgSharedDb, "PostgreSQL 17 must be running").not.toBeNull()
      runSeq += 1
      await runConservationWavesOnDb(pgSharedDb!.api, `acct_pg17_pbt_${runSeq}`, waves)
    })
  )
})
