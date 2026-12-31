/**
 * Domain D5 `gateway_task_budgets` Concurrent Cap-Safety Property Suite (`#15133` `EC-M2c`).
 *
 * Uses `@anomaly/tear/pbt` + `@anomaly/tear/pbt/vitest` to prove that arbitrary parallel
 * waves of `holdTaskBudget`, `settleTaskBudgetHold`, `settleStreamingBudgetDelta`, and
 * `closeTaskBudget` against `GatewayV1Service.makeEffuseDb` NEVER violate:
 *   1. `spent_usd_micros >= 0 && reserved_usd_micros >= 0`
 *   2. `spent_usd_micros + reserved_usd_micros <= cap_usd_micros`
 *   3. `spent_usd_micros <= cap_usd_micros`
 *   4. Exact conservation against accepted streaming deltas + settled hold actuals
 * across both `sqlite://:memory:` and live PostgreSQL 17 (`PgWireClient`).
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import type { Gen } from "@anomaly/tear/pbt"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { type DbApi, makeDbService } from "@openagentsinc/server-core/server"
import { Effect } from "effect"
import { afterAll, beforeAll, describe, expect } from "vitest"
import {
  createIsolatedMemoryDbBundleEffect,
  D5_MIGRATIONS,
  ensureDomainMigrations
} from "../server/domains/d4-d6-fleet-gateway-explorer/index.ts"
import { GatewayV1Service } from "../server/GatewayV1Service.ts"

interface EphemeralPgCluster {
  readonly dbUrl: string
  readonly stop: () => Promise<void>
}

async function allocateFreeLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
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
          if (fs.existsSync(path.join(binDir, "initdb"))) dirs.push(binDir)
        }
      }
    }
  }
  for (const sysDir of [
    "/usr/lib/postgresql/17/bin",
    "/usr/lib/postgresql/16/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin"
  ]) {
    if (fs.existsSync(path.join(sysDir, "initdb"))) dirs.push(sysDir)
  }
  return dirs
}

async function startEphemeralPostgres17(): Promise<EphemeralPgCluster | null> {
  const binDirs = discoverPostgresBinDirs()
  if (binDirs.length === 0) return null

  let selectedPostgresBin: string | null = null
  let baseDir = ""
  let dataDir = ""
  let sockDir = ""

  for (const binDir of binDirs) {
    const candidateBase = fs.mkdtempSync(path.join(os.tmpdir(), "oa-d5-pbt-pg-"))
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
      const s = chunk.toString("utf8")
      stderrAcc += s
      if (s.includes("database system is ready to accept connections")) {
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

  const dbUrl = `postgres://postgres@127.0.0.1:${port}/postgres`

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

  return { dbUrl, stop }
}

type BudgetWaveOp =
  | { readonly kind: "stream_delta"; readonly deltaMicros: number }
  | {
      readonly kind: "hold_and_settle"
      readonly estMicros: number
      readonly actualMicros: number
      readonly settleHold: boolean
    }
  | { readonly kind: "close" }

const opGen: Gen<BudgetWaveOp> = gen.oneOf(
  gen.record({
    kind: gen.constant("stream_delta" as const),
    deltaMicros: gen.int({ min: 1, max: 120_000 })
  }),
  gen.record({
    kind: gen.constant("hold_and_settle" as const),
    estMicros: gen.int({ min: 500, max: 120_000 }),
    actualMicros: gen.int({ min: 0, max: 120_000 }),
    settleHold: gen.bool()
  }),
  gen.record({
    kind: gen.constant("close" as const)
  })
)

const waveListGen = gen.array(gen.array(opGen, { minLength: 2, maxLength: 8 }), {
  minLength: 1,
  maxLength: 4
})

async function runConcurrentBudgetScenario(
  db: DbApi,
  capMicros: number,
  waves: ReadonlyArray<ReadonlyArray<BudgetWaveOp>>,
  runKey: string
): Promise<void> {
  const gw = await Effect.runPromise(GatewayV1Service.makeEffuseDb({ db }))
  const accountId = `acct_pbt_${runKey}`
  const created = (await Effect.runPromise(
    gw.createTaskBudget({
      accountId,
      keyId: "key_pbt_1",
      label: "Concurrent Budget Cap Invariant",
      capUsd: capMicros / 1_000_000
    })
  )) as { readonly id: string; readonly cap_usd: string }

  const expectedCapMicros = Math.round(Number(created.cap_usd) * 1_000_000)
  let expectedAcceptedStreamMicros = 0
  let expectedOpenReservedMicros = 0
  let expectedSettledHoldActualMicros = 0

  interface WaveOutcome {
    readonly acceptedDelta: number
    readonly reservedDelta: number
    readonly actualHoldSpent: number
  }

  for (const wave of waves) {
    // Run every operation inside the wave concurrently across fibers!
    const waveEffects: ReadonlyArray<Effect.Effect<WaveOutcome>> = wave.map((op) => {
      if (op.kind === "stream_delta") {
        return gw
          .settleStreamingBudgetDelta({
            accountId,
            budgetId: created.id,
            deltaMicros: op.deltaMicros
          })
          .pipe(
            Effect.map(
              (res): WaveOutcome => ({
                acceptedDelta: res.settledMicros,
                reservedDelta: 0,
                actualHoldSpent: 0
              })
            ),
            Effect.catch(() =>
              Effect.succeed<WaveOutcome>({
                acceptedDelta: 0,
                reservedDelta: 0,
                actualHoldSpent: 0
              })
            )
          )
      }
      if (op.kind === "hold_and_settle") {
        // Bound actualMicros <= estMicros so holds model realistic conservative pre-turn reservations
        const boundedActual = Math.min(op.estMicros, op.actualMicros)
        return gw
          .holdTaskBudget({
            accountId,
            budgetId: created.id,
            estMicros: op.estMicros
          })
          .pipe(
            Effect.flatMap((hold): Effect.Effect<WaveOutcome> => {
              if (!op.settleHold) {
                return Effect.succeed<WaveOutcome>({
                  acceptedDelta: 0,
                  reservedDelta: hold.holdMicros,
                  actualHoldSpent: 0
                })
              }
              return gw
                .settleTaskBudgetHold({
                  accountId,
                  budgetId: created.id,
                  holdMicros: hold.holdMicros,
                  actualMicros: boundedActual
                })
                .pipe(
                  Effect.as<WaveOutcome>({
                    acceptedDelta: 0,
                    reservedDelta: 0,
                    actualHoldSpent: boundedActual
                  })
                )
            }),
            Effect.catch(() =>
              Effect.succeed<WaveOutcome>({
                acceptedDelta: 0,
                reservedDelta: 0,
                actualHoldSpent: 0
              })
            )
          )
      }
      return gw
        .closeTaskBudget({
          accountId,
          keyId: "key_pbt_1",
          budgetId: created.id
        })
        .pipe(
          Effect.as<WaveOutcome>({
            acceptedDelta: 0,
            reservedDelta: 0,
            actualHoldSpent: 0
          }),
          Effect.catch(() =>
            Effect.succeed<WaveOutcome>({
              acceptedDelta: 0,
              reservedDelta: 0,
              actualHoldSpent: 0
            })
          )
        )
    })

    const outcomes = await Effect.runPromise(
      Effect.all(waveEffects, { concurrency: "unbounded" })
    )
    for (const o of outcomes) {
      expectedAcceptedStreamMicros += o.acceptedDelta
      expectedOpenReservedMicros += o.reservedDelta
      expectedSettledHoldActualMicros += o.actualHoldSpent
    }

    const q = db.quoteIdent
    const rows = await Effect.runPromise(
      db.query<Record<string, unknown>>(
        `SELECT * FROM ${q("gateway_task_budgets")} WHERE ${q("budget_id")} = ? LIMIT 1`,
        [created.id],
        { role: "write" }
      )
    )
    expect(rows.length).toBe(1)
    const row = rows[0]!
    const spent = Number(row["spent_usd_micros"])
    const reserved = Number(row["reserved_usd_micros"])
    const cap = Number(row["cap_usd_micros"])

    expect(cap).toBe(expectedCapMicros)
    expect(spent).toBeGreaterThanOrEqual(0)
    expect(reserved).toBeGreaterThanOrEqual(0)
    // Core safety invariants: parallel streaming settlements & holds NEVER exceed cap_usd_micros!
    expect(spent).toBeLessThanOrEqual(cap)
    expect(spent + reserved).toBeLessThanOrEqual(cap)
    expect(spent).toBe(expectedAcceptedStreamMicros + expectedSettledHoldActualMicros)
    expect(reserved).toBe(expectedOpenReservedMicros)
  }
}

describe("Domain D5 gateway_task_budgets concurrent cap-safety PBT (#15133)", () => {
  let pgCluster: EphemeralPgCluster | null = null
  let pgService: { readonly api: DbApi; readonly closeAll: Effect.Effect<void> } | null = null
  let runSeq = 0

  beforeAll(async () => {
    pgCluster = await startEphemeralPostgres17()
    if (!pgCluster) {
      throw new Error("PostgreSQL 17 binary must be available for D5GatewayBudget.pbt.test.ts")
    }
    pgService = await Effect.runPromise(
      makeDbService({ dialect: "postgres", writeUrl: pgCluster.dbUrl })
    )
    await Effect.runPromise(ensureDomainMigrations(pgService.api, D5_MIGRATIONS))
  }, 45_000)

  afterAll(async () => {
    if (pgService) {
      await Effect.runPromise(pgService.closeAll)
      pgService = null
    }
    if (pgCluster) {
      await pgCluster.stop()
      pgCluster = null
    }
  })

  propTest(
    "sqlite://:memory: — parallel streaming deltas, holds, settlements, and closes never exceed cap_usd_micros",
    { maxRuns: 50, slowCaseMs: null, timeout: 45_000 },
    property(
      gen.int({ min: 1_000, max: 300_000 }),
      waveListGen,
      async (capMicros, waves) => {
        runSeq += 1
        const bundle = await Effect.runPromise(createIsolatedMemoryDbBundleEffect(D5_MIGRATIONS))
        try {
          await runConcurrentBudgetScenario(bundle.db, capMicros, waves, `sq_${runSeq}`)
        } finally {
          await Effect.runPromise(bundle.closeAll)
        }
      }
    )
  )

  propTest(
    "PostgreSQL 17 (PgWireClient) — parallel SERIALIZABLE streaming deltas, holds, settlements, and closes never exceed cap_usd_micros",
    { maxRuns: 25, slowCaseMs: null, timeout: 60_000 },
    property(
      gen.int({ min: 1_000, max: 300_000 }),
      waveListGen,
      async (capMicros, waves) => {
        runSeq += 1
        await runConcurrentBudgetScenario(pgService!.api, capMicros, waves, `pg_${runSeq}`)
      }
    )
  )
})
