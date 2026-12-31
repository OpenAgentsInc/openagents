/**
 * Effuse Runtime & Driver Hardening Suite (`#15129`, `EC-M0`):
 *
 * 1. Gap G1a — `Db` Semaphore Pool Ceiling (`active + idle <= maxConnections` under 50-fiber burst),
 *    `DbError(code: "pool_exhausted")` on `acquireTimeoutMs`, and deadlock-free nested `SAVEPOINT` / `:memory:`.
 * 2. Gap G1b — Real Unix domain socket (`/tmp/.../.s.PGSQL.5432` & `postgres://user:pass@/db?host=...`)
 *    PostgreSQL v3 handshake & Extended Query execution.
 * 3. Gap G1c — `@anomaly/tear/pbt/vitest` concurrent `SERIALIZABLE` (`SQLSTATE 40001` / `40P01`)
 *    credit-transfer conservation PBT (`0` lost cents, `afterCommit` / `LiveQueryInvalidator` fired
 *    strictly once per winning commit and `0` times on retried/aborted attempts).
 * 4. Gap G1d — Streaming `db.withCursor` on PostgreSQL (`DECLARE ... NO SCROLL CURSOR` +
 *    `FETCH FORWARD <batchSize>` + `CLOSE`) and SQLite (`stmt.iterate()` chunks).
 * 5. Gap G2 & G3 — `createEffuseLiveClient` auto-reconnect on forced `1001`/`1006` disconnect,
 *    `resolveUrl` auth refresh, `pingIntervalMs`, channel + `LiveQuery` replay with `lastKnownDigest`
 *    -> `live_query.unchanged` deduplication, `BroadcastPayloadTooLargeError`, and `createEffuseRpcClient`
 *    idempotent retries (`Idempotency-Key` preserved across `502`/`503`/`504`/network errors).
 * 6. Gap G4 — `StorageDisk.temporaryUploadUrl` S3/GCS SigV4 `PUT` (`UNSIGNED-PAYLOAD`) and local/memory
 *    HMAC-SHA256 `PUT` upload verification (`Storage.handleSignedUploadRequest`) loopback HTTP E2E.
 * 7. Gap G7 — `EffuseApp.define({ requirePersistentDbInProduction: true })` fail-closed boot guard.
 */
import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as http from "node:http"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { Duration, Effect, Exit, Layer, Result, Schema } from "effect"
import { describe, expect, it } from "vitest"
import {
  createEffuseLiveClient,
  createEffuseRpcClient,
  EffuseRpcClientError,
  IDEMPOTENCY_KEY_HEADER,
  type EffuseLiveConnectionState,
  type EffuseLiveQuerySnapshotFrame,
  type EffuseLiveQueryUnchangedFrame
} from "../src/index.js"
import {
  assertPgNotifyPayloadBounded,
  BroadcastError,
  BroadcastPayloadTooLargeError,
  createBroadcastHub,
  createChannelRegistry,
  createLiveQueryInvalidator,
  createPostgresListenNotifyBackplane,
  Db,
  type DbCursor,
  DbError,
  DEFAULT_PG_NOTIFY_SAFE_PAYLOAD_BYTES,
  DEFAULT_SIGNED_UPLOAD_PATH,
  EffuseApp,
  EffuseResponse,
  LiveQuery,
  makeDbLayer,
  normalizePgConfig,
  PG_NOTIFY_MAX_PAYLOAD_BYTES,
  PgWireClient,
  Storage,
  type PreUpgradeMiddleware
} from "../src/server/index.js"
import { VirtualClock, VirtualClockLayer } from "../src/testing/index.js"

function waitUntil(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const tick = () => {
      if (predicate()) return resolve()
      if (Date.now() - start >= timeoutMs) {
        return reject(new Error(`Timed out after ${timeoutMs}ms waiting for condition`))
      }
      setTimeout(tick, 10)
    }
    tick()
  })
}

interface MockPgColumnSpec {
  readonly name: string
  readonly oid: number
}

interface MockPgQueryResponse {
  readonly tag: string
  readonly columns?: ReadonlyArray<MockPgColumnSpec> | undefined
  readonly rows?: ReadonlyArray<ReadonlyArray<string | null>> | undefined
}

class MockPgSqlError extends Error {
  readonly sqlState: string
  constructor(sqlState: string, message: string) {
    super(message)
    this.sqlState = sqlState
  }
}

interface MockPgConnectionCtx {
  readonly pid: number
  txStatus: "I" | "T" | "E"
  readonly cursors: Map<
    string,
    {
      readonly columns: ReadonlyArray<MockPgColumnSpec>
      readonly rows: ReadonlyArray<ReadonlyArray<string | null>>
      offset: number
    }
  >
  readonly state: Record<string, unknown>
}

function buildPgBackendMsg(typeChar: string, body: Buffer): Buffer {
  const out = Buffer.allocUnsafe(1 + 4 + body.length)
  out[0] = typeChar.charCodeAt(0)
  out.writeInt32BE(4 + body.length, 1)
  body.copy(out, 5)
  return out
}

function encodePgRowDescription(cols: ReadonlyArray<MockPgColumnSpec>): Buffer {
  const parts: Array<Buffer> = []
  const countBuf = Buffer.allocUnsafe(2)
  countBuf.writeInt16BE(cols.length, 0)
  parts.push(countBuf)
  for (const col of cols) {
    const nameBuf = Buffer.from(`${col.name}\0`, "utf8")
    const meta = Buffer.alloc(18)
    meta.writeInt32BE(col.oid, 6)
    meta.writeInt16BE(-1, 10)
    meta.writeInt32BE(-1, 12)
    meta.writeInt16BE(0, 16)
    parts.push(nameBuf, meta)
  }
  return buildPgBackendMsg("T", Buffer.concat(parts))
}

function encodePgDataRow(values: ReadonlyArray<string | null>): Buffer {
  const parts: Array<Buffer> = []
  const countBuf = Buffer.allocUnsafe(2)
  countBuf.writeInt16BE(values.length, 0)
  parts.push(countBuf)
  for (const val of values) {
    if (val === null) {
      const lenBuf = Buffer.allocUnsafe(4)
      lenBuf.writeInt32BE(-1, 0)
      parts.push(lenBuf)
    } else {
      const dataBuf = Buffer.from(val, "utf8")
      const lenBuf = Buffer.allocUnsafe(4)
      lenBuf.writeInt32BE(dataBuf.length, 0)
      parts.push(lenBuf, dataBuf)
    }
  }
  return buildPgBackendMsg("D", Buffer.concat(parts))
}

function encodePgErrorResponse(sqlState: string, message: string): Buffer {
  const body = Buffer.concat([
    Buffer.from("S", "utf8"),
    Buffer.from("ERROR\0", "utf8"),
    Buffer.from("C", "utf8"),
    Buffer.from(`${sqlState}\0`, "utf8"),
    Buffer.from("M", "utf8"),
    Buffer.from(`${message}\0`, "utf8"),
    Buffer.from([0])
  ])
  return buildPgBackendMsg("E", body)
}

function startMockPgWireServer(options: {
  readonly socketPath?: string | undefined
  readonly onExecute: (
    sql: string,
    params: ReadonlyArray<string | null>,
    conn: MockPgConnectionCtx
  ) => Promise<MockPgQueryResponse> | MockPgQueryResponse
}): Promise<{
  readonly port: number
  readonly socketPath: string | undefined
  readonly peakConcurrentConnections: () => number
  readonly totalAcceptedConnections: () => number
  readonly startupParamsLog: ReadonlyArray<Record<string, string>>
  readonly executedStatements: ReadonlyArray<{ readonly pid: number; readonly sql: string; readonly params: ReadonlyArray<string | null> }>
  readonly close: () => Promise<void>
}> {
  return new Promise((resolve, reject) => {
    let nextPid = 5000
    let activeCount = 0
    let peakCount = 0
    let totalAccepted = 0
    const sockets = new Set<net.Socket>()
    const startupParamsLog: Array<Record<string, string>> = []
    const executedStatements: Array<{
      readonly pid: number
      readonly sql: string
      readonly params: ReadonlyArray<string | null>
    }> = []

    const authOk = buildPgBackendMsg("R", Buffer.from([0, 0, 0, 0]))
    const cmdComplete = (tag: string) => buildPgBackendMsg("C", Buffer.from(`${tag}\0`, "utf8"))
    const ready = (txStatus: "I" | "T" | "E") =>
      buildPgBackendMsg("Z", Buffer.from([txStatus.charCodeAt(0)]))

    const server = net.createServer((socket) => {
      const pid = ++nextPid
      totalAccepted += 1
      activeCount += 1
      if (activeCount > peakCount) peakCount = activeCount
      sockets.add(socket)

      const connCtx: MockPgConnectionCtx = {
        pid,
        txStatus: "I",
        cursors: new Map(),
        state: {}
      }

      let started = false
      let buf: Buffer = Buffer.alloc(0)
      let processing = Promise.resolve()
      let parsedSql = ""
      let boundParams: Array<string | null> = []
      let extendedFailed = false

      let decremented = false
      const markClosed = () => {
        if (!decremented) {
          decremented = true
          activeCount = Math.max(0, activeCount - 1)
        }
        sockets.delete(socket)
      }
      socket.on("close", markClosed)
      socket.on("error", markClosed)

      const runStatement = async (
        rawSql: string,
        params: ReadonlyArray<string | null>
      ): Promise<MockPgQueryResponse> => {
        const trimmed = rawSql.trim().replace(/;+\s*$/, "")
        executedStatements.push({ pid, sql: trimmed, params })

        const declareMatch = /^DECLARE\s+([A-Za-z0-9_]+)\s+NO\s+SCROLL\s+CURSOR\s+FOR\s+([\s\S]+)$/i.exec(
          trimmed
        )
        if (declareMatch) {
          const curName = declareMatch[1]!
          const innerSql = declareMatch[2]!
          const evaluated = await options.onExecute(innerSql, params, connCtx)
          connCtx.cursors.set(curName, {
            columns: evaluated.columns ?? [],
            rows: evaluated.rows ?? [],
            offset: 0
          })
          return { tag: "DECLARE CURSOR" }
        }

        const fetchMatch = /^FETCH\s+FORWARD\s+(\d+)\s+FROM\s+([A-Za-z0-9_]+)$/i.exec(trimmed)
        if (fetchMatch) {
          const count = Number(fetchMatch[1]!)
          const curName = fetchMatch[2]!
          const cur = connCtx.cursors.get(curName)
          if (!cur) {
            throw new MockPgSqlError("34000", `cursor "${curName}" does not exist`)
          }
          const slice = cur.rows.slice(cur.offset, cur.offset + count)
          cur.offset += slice.length
          return {
            tag: `FETCH ${slice.length}`,
            columns: cur.columns,
            rows: slice
          }
        }

        const closeMatch = /^CLOSE\s+([A-Za-z0-9_]+)$/i.exec(trimmed)
        if (closeMatch) {
          connCtx.cursors.delete(closeMatch[1]!)
          return { tag: "CLOSE CURSOR" }
        }

        if (/^SELECT\s+1$/i.test(trimmed)) {
          return {
            tag: "SELECT 1",
            columns: [{ name: "?column?", oid: 23 }],
            rows: [["1"]]
          }
        }

        return await options.onExecute(trimmed, params, connCtx)
      }

      const drainFrames = async () => {
        if (!started) {
          if (buf.length < 8) return
          const proto = buf.readInt32BE(4)
          if (proto === 80877103) {
            buf = buf.subarray(8)
            socket.write(Buffer.from("N", "utf8"))
            if (buf.length < 8) return
          }
          const len2 = buf.readInt32BE(0)
          if (buf.length < len2) return
          const paramRegion = buf.subarray(8, len2)
          buf = buf.subarray(len2)

          const kv: Record<string, string> = {}
          let off = 0
          const tokens: Array<string> = []
          while (off < paramRegion.length) {
            const nul = paramRegion.indexOf(0, off)
            if (nul === -1 || nul === off) break
            tokens.push(paramRegion.subarray(off, nul).toString("utf8"))
            off = nul + 1
          }
          for (let i = 0; i + 1 < tokens.length; i += 2) {
            kv[tokens[i]!] = tokens[i + 1]!
          }
          startupParamsLog.push(kv)
          started = true

          const keyData = Buffer.allocUnsafe(8)
          keyData.writeInt32BE(pid, 0)
          keyData.writeInt32BE(0x12345678, 4)
          socket.write(Buffer.concat([authOk, buildPgBackendMsg("K", keyData), ready("I")]))
        }

        while (buf.length >= 5) {
          const msgType = String.fromCharCode(buf[0]!)
          const msgLen = buf.readInt32BE(1)
          if (buf.length < 1 + msgLen) break
          const body = buf.subarray(5, 1 + msgLen)
          buf = buf.subarray(1 + msgLen)

          if (msgType === "X") {
            socket.end()
            return
          }

          if (msgType === "Q") {
            const nul = body.indexOf(0)
            const sql = body.subarray(0, nul === -1 ? body.length : nul).toString("utf8")
            try {
              const res = await runStatement(sql, [])
              const out: Array<Buffer> = []
              if (res.columns && res.columns.length > 0) {
                out.push(encodePgRowDescription(res.columns))
                for (const r of res.rows ?? []) {
                  out.push(encodePgDataRow(r))
                }
              }
              out.push(cmdComplete(res.tag), ready(connCtx.txStatus))
              if (!socket.destroyed) socket.write(Buffer.concat(out))
            } catch (err) {
              const sqlState = err instanceof MockPgSqlError ? err.sqlState : "XX000"
              const message = err instanceof Error ? err.message : String(err)
              if (connCtx.txStatus === "T") connCtx.txStatus = "E"
              if (!socket.destroyed) {
                socket.write(Buffer.concat([encodePgErrorResponse(sqlState, message), ready(connCtx.txStatus)]))
              }
            }
            continue
          }

          if (msgType === "P") {
            extendedFailed = false
            const stmtEnd = body.indexOf(0)
            const sqlStart = stmtEnd + 1
            const sqlEnd = body.indexOf(0, sqlStart)
            parsedSql = body.subarray(sqlStart, sqlEnd === -1 ? body.length : sqlEnd).toString("utf8")
            if (!socket.destroyed) socket.write(buildPgBackendMsg("1", Buffer.alloc(0)))
            continue
          }

          if (msgType === "B") {
            if (extendedFailed) continue
            let off = body.indexOf(0) + 1
            off = body.indexOf(0, off) + 1
            const fmtCount = body.readInt16BE(off)
            off += 2 + fmtCount * 2
            const paramCount = body.readInt16BE(off)
            off += 2
            boundParams = []
            for (let i = 0; i < paramCount; i++) {
              const pLen = body.readInt32BE(off)
              off += 4
              if (pLen === -1) {
                boundParams.push(null)
              } else {
                boundParams.push(body.subarray(off, off + pLen).toString("utf8"))
                off += pLen
              }
            }
            if (!socket.destroyed) socket.write(buildPgBackendMsg("2", Buffer.alloc(0)))
            continue
          }

          if (msgType === "D") {
            continue
          }

          if (msgType === "E") {
            if (extendedFailed) continue
            try {
              const res = await runStatement(parsedSql, boundParams)
              const out: Array<Buffer> = []
              if (res.columns && res.columns.length > 0) {
                out.push(encodePgRowDescription(res.columns))
                for (const r of res.rows ?? []) {
                  out.push(encodePgDataRow(r))
                }
              } else {
                out.push(buildPgBackendMsg("n", Buffer.alloc(0)))
              }
              out.push(cmdComplete(res.tag))
              if (!socket.destroyed) socket.write(Buffer.concat(out))
            } catch (err) {
              extendedFailed = true
              const sqlState = err instanceof MockPgSqlError ? err.sqlState : "XX000"
              const message = err instanceof Error ? err.message : String(err)
              if (connCtx.txStatus === "T") connCtx.txStatus = "E"
              if (!socket.destroyed) {
                socket.write(encodePgErrorResponse(sqlState, message))
              }
            }
            continue
          }

          if (msgType === "S") {
            extendedFailed = false
            if (!socket.destroyed) socket.write(ready(connCtx.txStatus))
          }
        }
      }

      socket.on("data", (chunk: Buffer) => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk])
        processing = processing.then(drainFrames, drainFrames)
      })
    })

    server.once("error", reject)
    const closeFn = () =>
      new Promise<void>((res) => {
        for (const s of sockets) s.destroy()
        server.close(() => res())
      })

    if (options.socketPath) {
      server.listen(options.socketPath, () => {
        resolve({
          port: 0,
          socketPath: options.socketPath,
          peakConcurrentConnections: () => peakCount,
          totalAcceptedConnections: () => totalAccepted,
          startupParamsLog,
          executedStatements,
          close: closeFn
        })
      })
    } else {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as net.AddressInfo
        resolve({
          port: addr.port,
          socketPath: undefined,
          peakConcurrentConnections: () => peakCount,
          totalAcceptedConnections: () => totalAccepted,
          startupParamsLog,
          executedStatements,
          close: closeFn
        })
      })
    }
  })
}

describe("1. Gap G1a & G1b — Bounded Pool Semaphore, pool_exhausted & Unix Domain Sockets (#15129)", () => {
  it("bounds active + idle connections to <= maxConnections under 50-fiber burst and fails closed with DbError(pool_exhausted)", async () => {
    let queryDelayMs = 8
    const pgSrv = await startMockPgWireServer({
      onExecute: async (sql, _params, conn) => {
        if (/^BEGIN\b/i.test(sql)) {
          conn.txStatus = "T"
          return { tag: "BEGIN" }
        }
        if (/^COMMIT\b/i.test(sql) || /^ROLLBACK\b/i.test(sql)) {
          conn.txStatus = "I"
          return { tag: sql.toUpperCase() }
        }
        if (/^SAVEPOINT\b/i.test(sql) || /^RELEASE\s+SAVEPOINT\b/i.test(sql)) {
          return { tag: "SAVEPOINT" }
        }
        await new Promise((r) => setTimeout(r, queryDelayMs))
        return {
          tag: "SELECT 1",
          columns: [{ name: "worker_pid", oid: 23 }],
          rows: [[String(conn.pid)]]
        }
      }
    })

    try {
      const maxConnections = 4
      const burstLayer = makeDbLayer({
        dialect: "postgres",
        writeUrl: `postgres://effuse:secret@127.0.0.1:${pgSrv.port}/effuse_burst`,
        maxConnections,
        acquireTimeoutMs: 5_000
      })

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const db = yield* Db
            const observedTotals: Array<number> = []

            const results = yield* Effect.all(
              Array.from({ length: 50 }, (_, idx) =>
                Effect.gen(function* () {
                  const rows = yield* db.query<{ worker_pid: number }>(
                    "SELECT $1 AS worker_pid",
                    [idx]
                  )
                  const snap = db.inspectPool()
                  observedTotals.push(snap.activeWriters + snap.idleWriters)
                  expect(snap.activeWriters + snap.idleWriters).toBeLessThanOrEqual(maxConnections)
                  return rows[0]?.worker_pid ?? 0
                })
              ),
              { concurrency: "unbounded" }
            )

            expect(results).toHaveLength(50)
            expect(Math.max(...observedTotals)).toBeLessThanOrEqual(maxConnections)
            expect(pgSrv.peakConcurrentConnections()).toBeLessThanOrEqual(maxConnections)
            expect(pgSrv.totalAcceptedConnections()).toBeLessThanOrEqual(maxConnections)

            const finalSnap = db.inspectPool()
            expect(finalSnap.activeWriters).toBe(0)
            expect(finalSnap.idleWriters).toBeLessThanOrEqual(maxConnections)
          }).pipe(Effect.provide(burstLayer))
        )
      )

      // Nested SAVEPOINT on maxConnections = 1 reuses parentTx.conn without deadlocking!
      const singleConnLayer = makeDbLayer({
        dialect: "postgres",
        writeUrl: `postgres://effuse:secret@127.0.0.1:${pgSrv.port}/effuse_nested`,
        maxConnections: 1,
        acquireTimeoutMs: 250
      })
      const nestedResult = await Effect.runPromise(
        Effect.gen(function* () {
          const db = yield* Db
          return yield* db.transaction(
            Effect.gen(function* () {
              const outer = yield* db.query<{ worker_pid: number }>("SELECT 1", [])
              const inner = yield* db.transaction(
                db.query<{ worker_pid: number }>("SELECT 1", [])
              )
              return outer[0]?.worker_pid === inner[0]?.worker_pid
            })
          )
        }).pipe(Effect.provide(singleConnLayer))
      )
      expect(nestedResult).toBe(true)

      // Exhaustion check: 2 slow queries hold all 2 permits while 3rd fiber fails closed with pool_exhausted
      queryDelayMs = 200
      const tightLayer = makeDbLayer({
        dialect: "postgres",
        writeUrl: `postgres://effuse:secret@127.0.0.1:${pgSrv.port}/effuse_exhaust`,
        maxConnections: 2,
        acquireTimeoutMs: 45
      })

      await Effect.runPromise(
        Effect.gen(function* () {
          const db = yield* Db
          const outcomes = yield* Effect.all(
            [
              Effect.exit(db.query("SELECT $1", [1])),
              Effect.exit(db.query("SELECT $1", [2])),
              Effect.delay(Effect.exit(db.query("SELECT $1", [3])), Duration.millis(10))
            ],
            { concurrency: "unbounded" }
          )

          const failures = outcomes.filter(Exit.isFailure)
          expect(failures.length).toBe(1)
          const errOpt = Exit.findErrorOption(failures[0]!)
          expect(errOpt._tag).toBe("Some")
          if (errOpt._tag === "Some") {
            expect(errOpt.value).toBeInstanceOf(DbError)
            expect(errOpt.value.code).toBe("pool_exhausted")
          }
        }).pipe(Effect.provide(tightLayer))
      )
    } finally {
      await pgSrv.close()
    }
  })

  it("connects PgWireClient and Db cleanly over Unix domain sockets (/tmp/*.s.PGSQL.5432 & ?host=/cloudsql/...)", async () => {
    const cloudSqlCfg = normalizePgConfig({
      url: "postgres://oa_web:secret@/openagents_prod?host=/cloudsql/openagentsgemini:us-central1:khala-sync-pg"
    })
    expect(cloudSqlCfg.socketPath).toBe(
      "/cloudsql/openagentsgemini:us-central1:khala-sync-pg/.s.PGSQL.5432"
    )
    expect(cloudSqlCfg.user).toBe("oa_web")
    expect(cloudSqlCfg.database).toBe("openagents_prod")
    expect(cloudSqlCfg.ssl).toBe(false)

    const explicitSockCfg = normalizePgConfig({
      host: "/cloudsql/openagentsgemini:us-central1:khala-sync-pg/.s.PGSQL.5432",
      user: "oa_web",
      database: "openagents_prod"
    })
    expect(explicitSockCfg.socketPath).toBe(
      "/cloudsql/openagentsgemini:us-central1:khala-sync-pg/.s.PGSQL.5432"
    )

    // Real Unix domain socket in short /tmp directory (<= 104 bytes on macOS sun_path)
    const sockDir = fs.mkdtempSync(path.join("/tmp", "oa-pg-"))
    const socketPath = path.join(sockDir, ".s.PGSQL.5432")
    const pgUds = await startMockPgWireServer({
      socketPath,
      onExecute: async (_sql, params) => ({
        tag: "SELECT 1",
        columns: [
          { name: "greeting", oid: 25 },
          { name: "num", oid: 23 }
        ],
        rows: [[`uds:${params[0] ?? "none"}`, params[1] ?? "0"]]
      })
    })

    try {
      // 1. Direct PgWireClient.connect({ host: socketPath })
      const directClient = await Effect.runPromise(
        PgWireClient.connect({
          host: socketPath,
          user: "uds_user",
          database: "uds_db"
        })
      )
      try {
        const res = await Effect.runPromise(
          directClient.query<{ greeting: string; num: number }>(
            "SELECT $1 AS greeting, $2 AS num",
            ["direct", 42]
          )
        )
        expect(res.rows).toEqual([{ greeting: "uds:direct", num: 42 }])
      } finally {
        await Effect.runPromise(directClient.close())
      }

      // 2. Db layer with Cloud SQL URL form `postgres://user:pass@/db?host=<sockDir>`
      const udsDbLayer = makeDbLayer({
        dialect: "postgres",
        writeUrl: `postgres://cloud_app:pw@/khala_db?host=${encodeURIComponent(sockDir)}`
      })
      const rows = await Effect.runPromise(
        Effect.gen(function* () {
          const db = yield* Db
          return yield* db.query<{ greeting: string; num: number }>(
            "SELECT ? AS greeting, ? AS num",
            ["via-url", 99]
          )
        }).pipe(Effect.provide(udsDbLayer))
      )
      expect(rows).toEqual([{ greeting: "uds:via-url", num: 99 }])
      expect(pgUds.startupParamsLog.some((p) => p["user"] === "cloud_app" && p["database"] === "khala_db")).toBe(
        true
      )
    } finally {
      await pgUds.close()
      fs.rmSync(sockDir, { recursive: true, force: true })
    }
  })
})

describe("2. Gap G1c — @anomaly/tear PBT: Concurrent SERIALIZABLE 40001/40P01 Retry & Ledger Conservation (#15129)", () => {
  /**
   * Multi-connection in-memory PostgreSQL v3 Optimistic Serializable Snapshot Isolation (SSI)
   * ledger engine: concurrent transactions reading overlapping accounts at snapshot epoch `E`
   * raise genuine `SQLSTATE 40001` (`serialization_failure`) or `40P01` (`deadlock_detected`)
   * when an overlapping transaction commits first!
   */
  async function withSerializablePgLedgerServer<A>(
    initialBalances: Readonly<Record<string, number>>,
    run: (port: number, serverInspection: {
      readonly balances: () => Record<string, number>
      readonly ledgerEntries: () => ReadonlyArray<{ from: string; to: string; cents: number }>
      readonly raisedConflicts: () => number
      readonly beginStatements: () => ReadonlyArray<string>
    }) => Promise<A>
  ): Promise<A> {
    const committedBalances = new Map<string, { cents: number; version: number }>()
    for (const [acct, cents] of Object.entries(initialBalances)) {
      committedBalances.set(acct, { cents, version: 0 })
    }
    const committedLedger: Array<{ from: string; to: string; cents: number }> = []
    let commitVersion = 0
    let raisedConflicts = 0
    const beginStatements: Array<string> = []

    interface TxOverlay {
      readonly snapshotVersion: number
      readonly readSet: Map<string, number>
      readonly stagedBalances: Map<string, number>
      readonly stagedLedger: Array<{ from: string; to: string; cents: number }>
    }

    const srv = await startMockPgWireServer({
      onExecute: async (sql, params, conn) => {
        if (/^BEGIN\b/i.test(sql)) {
          beginStatements.push(sql)
          conn.txStatus = "T"
          const overlay: TxOverlay = {
            snapshotVersion: commitVersion,
            readSet: new Map(),
            stagedBalances: new Map(),
            stagedLedger: []
          }
          conn.state["tx"] = overlay
          return { tag: "BEGIN" }
        }

        if (/^ROLLBACK$/i.test(sql)) {
          conn.txStatus = "I"
          delete conn.state["tx"]
          return { tag: "ROLLBACK" }
        }

        if (/^COMMIT$/i.test(sql)) {
          const tx = conn.state["tx"] as TxOverlay | undefined
          delete conn.state["tx"]
          if (!tx || conn.txStatus === "E") {
            conn.txStatus = "I"
            return { tag: "ROLLBACK" }
          }
          // SSI validation: if any read account changed since tx read it, abort with 40001 / 40P01!
          for (const [acct, seenVer] of tx.readSet.entries()) {
            const current = committedBalances.get(acct)
            if (current && current.version !== seenVer) {
              raisedConflicts += 1
              conn.txStatus = "E"
              const code = raisedConflicts % 3 === 0 ? "40P01" : "40001"
              throw new MockPgSqlError(
                code,
                code === "40P01"
                  ? "deadlock detected during concurrent ledger commit"
                  : "could not serialize access due to read/write dependencies among transactions"
              )
            }
          }
          commitVersion += 1
          for (const [acct, nextCents] of tx.stagedBalances.entries()) {
            committedBalances.set(acct, { cents: nextCents, version: commitVersion })
          }
          committedLedger.push(...tx.stagedLedger)
          conn.txStatus = "I"
          return { tag: "COMMIT" }
        }

        const tx = conn.state["tx"] as TxOverlay | undefined
        if (/^SELECT\s+cents\s+FROM\s+account_balances\s+WHERE\s+id\s*=\s*\$1$/i.test(sql)) {
          const id = params[0] ?? ""
          await new Promise((r) => setTimeout(r, 1))
          if (tx) {
            if (tx.stagedBalances.has(id)) {
              return {
                tag: "SELECT 1",
                columns: [{ name: "cents", oid: 23 }],
                rows: [[String(tx.stagedBalances.get(id)!)]]
              }
            }
            const cur = committedBalances.get(id)
            if (!cur) return { tag: "SELECT 0", columns: [{ name: "cents", oid: 23 }], rows: [] }
            tx.readSet.set(id, cur.version)
            return {
              tag: "SELECT 1",
              columns: [{ name: "cents", oid: 23 }],
              rows: [[String(cur.cents)]]
            }
          }
          const cur = committedBalances.get(id)
          return {
            tag: cur ? "SELECT 1" : "SELECT 0",
            columns: [{ name: "cents", oid: 23 }],
            rows: cur ? [[String(cur.cents)]] : []
          }
        }

        if (/^UPDATE\s+account_balances\s+SET\s+cents\s*=\s*\$1\s+WHERE\s+id\s*=\s*\$2$/i.test(sql)) {
          const nextCents = Number(params[0] ?? "0")
          const id = params[1] ?? ""
          if (!tx) {
            throw new MockPgSqlError("25P01", "UPDATE outside transaction")
          }
          // Also detect immediate write-write conflict 50% of the time mid-tx (before COMMIT) so both mid-tx and commit-time 40001/40P01 paths are exercised!
          const cur = committedBalances.get(id)
          const seenVer = tx.readSet.get(id)
          if (cur && seenVer !== undefined && cur.version !== seenVer && (raisedConflicts & 1) === 0) {
            raisedConflicts += 1
            throw new MockPgSqlError(
              "40001",
              "could not serialize access due to concurrent update"
            )
          }
          tx.stagedBalances.set(id, nextCents)
          return { tag: "UPDATE 1" }
        }

        if (/^INSERT\s+INTO\s+credit_ledger/i.test(sql)) {
          if (!tx) throw new MockPgSqlError("25P01", "INSERT outside transaction")
          tx.stagedLedger.push({
            from: params[0] ?? "",
            to: params[1] ?? "",
            cents: Number(params[2] ?? "0")
          })
          return { tag: "INSERT 0 1" }
        }

        return { tag: "OK" }
      }
    })

    try {
      return await run(srv.port, {
        balances: () => {
          const out: Record<string, number> = {}
          for (const [k, v] of committedBalances.entries()) out[k] = v.cents
          return out
        },
        ledgerEntries: () => [...committedLedger],
        raisedConflicts: () => raisedConflicts,
        beginStatements: () => [...beginStatements]
      })
    } finally {
      await srv.close()
    }
  }

  it("fails closed with DbError(sqlState: 40001) and 0 afterCommit emissions when maxConflictRetries = 0", async () => {
    await withSerializablePgLedgerServer({ a: 100, b: 100 }, async (port, insp) => {
      const layer = makeDbLayer({
        dialect: "postgres",
        writeUrl: `postgres://effuse:pw@127.0.0.1:${port}/ledger`,
        maxConnections: 4
      })

      let committedInvalidations = 0
      const exits = await Effect.runPromise(
        Effect.gen(function* () {
          const db = yield* Db
          const transferOnce = (from: string, to: string, cents: number) =>
            db.transaction(
              Effect.gen(function* () {
                const fRows = yield* db.query<{ cents: number }>(
                  "SELECT cents FROM account_balances WHERE id = ?",
                  [from]
                )
                const tRows = yield* db.query<{ cents: number }>(
                  "SELECT cents FROM account_balances WHERE id = ?",
                  [to]
                )
                yield* db.exec("UPDATE account_balances SET cents = ? WHERE id = ?", [
                  fRows[0]!.cents - cents,
                  from
                ])
                yield* db.exec("UPDATE account_balances SET cents = ? WHERE id = ?", [
                  tRows[0]!.cents + cents,
                  to
                ])
                yield* db.observeTransaction((o) => {
                  if (o === "committed") committedInvalidations += 1
                })
              }),
              { isolationLevel: "serializable", maxConflictRetries: 0 }
            )

          return yield* Effect.all(
            [Effect.exit(transferOnce("a", "b", 10)), Effect.exit(transferOnce("a", "b", 20))],
            { concurrency: "unbounded" }
          )
        }).pipe(Effect.provide(layer))
      )

      expect(insp.beginStatements().every((s) => s === "BEGIN ISOLATION LEVEL SERIALIZABLE")).toBe(
        true
      )
      expect(insp.raisedConflicts()).toBeGreaterThanOrEqual(1)
      const succeeded = exits.filter(Exit.isSuccess).length
      const failed = exits.filter(Exit.isFailure)
      expect(succeeded).toBe(1)
      expect(failed.length).toBe(1)
      expect(committedInvalidations).toBe(1)
      expect(insp.balances()["a"]! + insp.balances()["b"]!).toBe(200)
    })
  })

  propTest(
    "@anomaly/tear PBT: concurrent SERIALIZABLE credit transfers conserve 100% of cents and fire afterCommit/LiveQuery strictly once per winning commit",
    property(
      gen.array(
        gen.record({
          fromIdx: gen.int({ min: 0, max: 2 }),
          toOffset: gen.int({ min: 1, max: 2 }),
          cents: gen.int({ min: 1, max: 40 })
        }),
        { minLength: 3, maxLength: 6 }
      ),
      async (ops, cx) => {
        const accounts = ["acct_0", "acct_1", "acct_2"] as const
        const initialCents = 100
        const expectedTotalCents = accounts.length * initialCents

        await withSerializablePgLedgerServer(
          { acct_0: initialCents, acct_1: initialCents, acct_2: initialCents },
          async (port, insp) => {
            const registry = createChannelRegistry()
            const hub = createBroadcastHub({ registry })
            const invalidator = createLiveQueryInvalidator(hub)
            let broadcastEvents = 0
            await Effect.runPromise(
              hub.subscribeSocket({
                channel: "__effuse_lq__.ledger",
                socket: {
                  socketId: "probe_lq",
                  send: () => {
                    broadcastEvents += 1
                  }
                },
                ctx: {
                  socketId: "probe_lq",
                  auth: { requireActor: () => Effect.die("unused") }
                }
              })
            )

            const layer = makeDbLayer({
              dialect: "postgres",
              writeUrl: `postgres://effuse:pw@127.0.0.1:${port}/ledger_pbt`,
              maxConnections: 6
            })

            let observerCommittedCount = 0

            const results = await Effect.runPromise(
              Effect.gen(function* () {
                const db = yield* Db
                const out = yield* Effect.all(
                  ops.map((op) => {
                    const from = accounts[op.fromIdx]!
                    const to = accounts[(op.fromIdx + op.toOffset) % accounts.length]!
                    return db.transaction(
                      Effect.gen(function* () {
                        const [fromRow] = yield* db.query<{ cents: number }>(
                          "SELECT cents FROM account_balances WHERE id = ?",
                          [from]
                        )
                        const [toRow] = yield* db.query<{ cents: number }>(
                          "SELECT cents FROM account_balances WHERE id = ?",
                          [to]
                        )
                        if (fromRow!.cents < op.cents) {
                          return { applied: false as const }
                        }
                        yield* db.exec("UPDATE account_balances SET cents = ? WHERE id = ?", [
                          fromRow!.cents - op.cents,
                          from
                        ])
                        yield* db.exec("UPDATE account_balances SET cents = ? WHERE id = ?", [
                          toRow!.cents + op.cents,
                          to
                        ])
                        yield* db.exec(
                          "INSERT INTO credit_ledger (from_id, to_id, cents) VALUES (?, ?, ?)",
                          [from, to, op.cents]
                        )
                        yield* invalidator.invalidateTopic("ledger")
                        yield* db.observeTransaction((outcome) => {
                          if (outcome === "committed") {
                            observerCommittedCount += 1
                          }
                        })
                        return { applied: true as const }
                      }),
                      {
                        isolationLevel: "serializable",
                        maxConflictRetries: 12,
                        retryInitialDelayMs: 1,
                        retryMaxDelayMs: 8
                      }
                    )
                  }),
                  { concurrency: "unbounded" }
                )
                return { outcomes: out, retries: db.stats().conflictRetries }
              }).pipe(Effect.provide(layer))
            )

            const finalBalances = insp.balances()
            const finalSum = Object.values(finalBalances).reduce((a, b) => a + b, 0)
            expect(finalSum).toBe(expectedTotalCents)
            for (const bal of Object.values(finalBalances)) {
              expect(bal).toBeGreaterThanOrEqual(0)
            }

            // Recompute exact expected balances from committed ledger entries
            const expectedFromLedger: Record<string, number> = {
              acct_0: initialCents,
              acct_1: initialCents,
              acct_2: initialCents
            }
            for (const entry of insp.ledgerEntries()) {
              expectedFromLedger[entry.from]! -= entry.cents
              expectedFromLedger[entry.to]! += entry.cents
            }
            expect(finalBalances).toEqual(expectedFromLedger)

            const appliedTransfers = results.outcomes.filter((r) => r.applied).length
            expect(insp.ledgerEntries().length).toBe(appliedTransfers)
            // Every retried/aborted attempt emitted 0 afterCommit / LiveQuery invalidations!
            expect(observerCommittedCount).toBe(appliedTransfers)
            expect(broadcastEvents).toBe(appliedTransfers)

            cx.collect(results.retries > 0 ? "had-40001-retries" : "zero-conflict")
          }
        )
      }
    )
  )
})

describe("3. Gap G1d — Streaming db.withCursor on PostgreSQL (DECLARE/FETCH/CLOSE) & SQLite (stmt.iterate) (#15129)", () => {
  it("streams bounded batches via DECLARE ... NO SCROLL CURSOR + FETCH FORWARD + CLOSE on PostgreSQL and cleans up on early exit", async () => {
    const totalRows = 135
    const pgCursorSrv = await startMockPgWireServer({
      onExecute: async (sql, params, conn) => {
        if (/^BEGIN\b/i.test(sql)) {
          conn.txStatus = "T"
          return { tag: "BEGIN" }
        }
        if (/^COMMIT\b/i.test(sql) || /^ROLLBACK\b/i.test(sql)) {
          conn.txStatus = "I"
          return { tag: sql.toUpperCase() }
        }
        if (/^SELECT\s+id,\s*label\s+FROM\s+events/i.test(sql)) {
          const prefix = params[0] ?? "ev"
          const rows = Array.from({ length: totalRows }, (_, i) => [
            String(i + 1),
            `${prefix}_${i + 1}`
          ])
          return {
            tag: `SELECT ${totalRows}`,
            columns: [
              { name: "id", oid: 23 },
              { name: "label", oid: 25 }
            ],
            rows
          }
        }
        return { tag: "OK" }
      }
    })

    try {
      const pgLayer = makeDbLayer({
        dialect: "postgres",
        writeUrl: `postgres://effuse:pw@127.0.0.1:${pgCursorSrv.port}/cursor_db`,
        maxConnections: 2
      })

      const collected = await Effect.runPromise(
        Effect.gen(function* () {
          const db = yield* Db
          // 1. Full streaming scan in batches of 40 (40 + 40 + 40 + 15 = 135)
          const batches: Array<number> = []
          const fullItems: Array<{ id: number; label: string }> = []
          yield* db.withCursor(
            "SELECT id, label FROM events WHERE kind = ? ORDER BY id ASC",
            ["turn"],
            (cursor: DbCursor<{ id: number; label: string }>) =>
              Effect.gen(function* () {
                while (true) {
                  const batch = yield* cursor.nextBatch(40)
                  if (batch.length === 0) break
                  batches.push(batch.length)
                  fullItems.push(...batch)
                }
              })
          )

          // 2. Early exit after 1st batch — must still execute CLOSE + COMMIT + releaseConnection!
          const firstTen = yield* db.withCursor(
            "SELECT id, label FROM events WHERE kind = ? ORDER BY id ASC",
            ["early"],
            (cursor: DbCursor<{ id: number; label: string }>) => cursor.nextBatch(10)
          )

          return { batches, fullCount: fullItems.length, firstTen, pool: db.inspectPool() }
        }).pipe(Effect.provide(pgLayer))
      )

      expect(collected.batches).toEqual([40, 40, 40, 15])
      expect(collected.fullCount).toBe(135)
      expect(collected.firstTen).toHaveLength(10)
      expect(collected.firstTen[0]).toEqual({ id: 1, label: "early_1" })
      expect(collected.pool.activeWriters).toBe(0)

      const sqlLog = pgCursorSrv.executedStatements.map((s) => s.sql)
      expect(sqlLog.some((s) => /^BEGIN READ ONLY$/i.test(s))).toBe(true)
      expect(
        sqlLog.some((s) =>
          /^DECLARE effuse_cur_1 NO SCROLL CURSOR FOR SELECT id, label FROM events WHERE kind = \$1 ORDER BY id ASC$/i.test(
            s
          )
        )
      ).toBe(true)
      expect(sqlLog.filter((s) => /^FETCH FORWARD 40 FROM effuse_cur_1$/i.test(s)).length).toBe(4)
      expect(sqlLog.filter((s) => /^CLOSE effuse_cur_\d+$/i.test(s)).length).toBe(2)
    } finally {
      await pgCursorSrv.close()
    }
  })

  it("streams SQLite stmt.iterate() chunks without deadlocking nested writes on :memory: (maxConnections = 1)", async () => {
    const sqliteLayer = makeDbLayer({
      dialect: "sqlite",
      writeUrl: ":memory:",
      maxConnections: 1,
      acquireTimeoutMs: 500
    })

    const summary = await Effect.runPromise(
      Effect.gen(function* () {
        const db = yield* Db
        yield* db.exec("CREATE TABLE raw_items (id INTEGER PRIMARY KEY, processed INTEGER NOT NULL)")
        for (let i = 1; i <= 95; i++) {
          yield* db.exec("INSERT INTO raw_items (id, processed) VALUES (?, 0)", [i])
        }

        const batchLengths: Array<number> = []
        yield* db.withCursor(
          "SELECT id, processed FROM raw_items ORDER BY id ASC",
          [],
          (cursor: DbCursor<{ id: number; processed: number }>) =>
            Effect.gen(function* () {
              while (true) {
                const batch = yield* cursor.nextBatch(30)
                if (batch.length === 0) break
                batchLengths.push(batch.length)
                // Mutate inside open cursor on single-connection :memory: without deadlocking!
                yield* db.exec("UPDATE raw_items SET processed = 1 WHERE id = ?", [batch[0]!.id])
              }
            })
        )

        const updated = yield* db.query<{ cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM raw_items WHERE processed = 1"
        )
        return { batchLengths, updatedCount: updated[0]?.cnt ?? 0 }
      }).pipe(Effect.provide(sqliteLayer))
    )

    expect(summary.batchLengths).toEqual([30, 30, 30, 5])
    expect(summary.updatedCount).toBe(4)
  })
})

describe("4. Gap G2 & G3 — Auto-Reconnecting LiveClient, lastKnownDigest Deduplication, PgNotify Guard & RpcClient (#15129)", () => {
  it("reconnects after forced 1001/1006 drop, refreshes resolveUrl token, replays channels + LiveQuery with lastKnownDigest -> live_query.unchanged, and sends keepalive pings", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const db = yield* Db
          yield* db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL)")
          yield* db.exec("INSERT INTO notes (body) VALUES ('Initial durable note')")

          let currentValidToken = "tok_gen_1"
          const seenTokens: Array<string> = []

          const wsAuthGuard: PreUpgradeMiddleware = (req) => {
            const host = req.host ?? "localhost"
            // Extract token from header or query
            const tokenHdr = req.headers["x-ws-auth"] ?? ""
            seenTokens.push(tokenHdr)
            if (tokenHdr !== currentValidToken) {
              return Effect.succeed({
                allow: false as const,
                status: 401 as const,
                reason: `Expired token on ${host}`
              })
            }
            return Effect.succeed({
              allow: true as const,
              actor: { id: "acct_live_1" }
            })
          }

          const notesQuery = LiveQuery.define({
            name: "notes:list",
            argsSchema: Schema.Struct({}),
            resultSchema: Schema.Array(Schema.Struct({ id: Schema.Number, body: Schema.String })),
            topics: () => ["notes:all"],
            run: () =>
              Effect.gen(function* () {
                const d = yield* Db
                return yield* d.query<{ id: number; body: string }>(
                  "SELECT id, body FROM notes ORDER BY id ASC"
                )
              })
          })

          const makeApp = () =>
            EffuseApp.define({
              name: "resilient-ws-app",
              channels: (ch) => {
                ch.public("stream.deltas")
              },
              realtime: {
                liveQueries: [notesQuery],
                preUpgradeMiddleware: [wsAuthGuard]
              }
            })

          const app1 = makeApp()
          let server = yield* app1.listen({ port: 0, installSignalHandlers: false })
          let activeApp = app1
          const boundPort = server.port

          let urlResolveCalls = 0
          const stateLog: Array<EffuseLiveConnectionState> = []
          const createdSockets: Array<WebSocket> = []
          let pongCount = 0

          const client = createEffuseLiveClient({
            resolveUrl: async () => {
              urlResolveCalls += 1
              return `${server.wsUrl!}?attempt=${urlResolveCalls}`
            },
            webSocketFactory: (url) => {
              const sock = new globalThis.WebSocket(url, {
                headers: { "x-ws-auth": currentValidToken }
              } as unknown as Array<string>)
              sock.addEventListener("message", (ev) => {
                if (typeof ev.data === "string" && ev.data.includes('"type":"pong"')) {
                  pongCount += 1
                }
              })
              createdSockets.push(sock)
              return sock as unknown as ReturnType<
                NonNullable<Parameters<typeof createEffuseLiveClient>[0]["webSocketFactory"]>
              >
            },
            reconnect: {
              initialDelayMs: 20,
              maxDelayMs: 60,
              random: () => 0.25
            },
            pingIntervalMs: 25,
            onConnectionStateChange: (st) => {
              stateLog.push(st)
            }
          })

          try {
            yield* Effect.promise(() => client.connect())

            const snapshots: Array<EffuseLiveQuerySnapshotFrame<ReadonlyArray<{ id: number; body: string }>>> = []
            const unchangedFrames: Array<EffuseLiveQueryUnchangedFrame> = []
            const deltaEvents: Array<unknown> = []

            client.subscribeChannel("stream.deltas", {
              onEvent: (_ev, payload) => {
                deltaEvents.push(payload)
              }
            })

            client.watchQuery<ReadonlyArray<{ id: number; body: string }>>(
              "notes:list",
              {},
              {
                onSnapshot: (snap) => snapshots.push(snap),
                onUnchanged: (ack) => unchangedFrames.push(ack)
              }
            )

            // Wait for initial snapshot + at least 1 keepalive pong
            yield* Effect.promise(() => waitUntil(() => snapshots.length === 1 && pongCount >= 1))
            expect(snapshots[0]!.version).toBe(1)
            expect(snapshots[0]!.digest).toMatch(/^[0-9a-f]{64}$/)
            expect(snapshots[0]!.data).toEqual([{ id: 1, body: "Initial durable note" }])

            // Rotate auth token & restart server on same port (sends 1001 Going Away to client!)
            currentValidToken = "tok_gen_2"
            yield* server.close()
            const app2 = makeApp()
            activeApp = app2
            server = yield* app2.listen({ port: boundPort, installSignalHandlers: false })

            // Client auto-reconnects, calls resolveUrl, replays LiveQuery with lastKnownDigest -> receives live_query.unchanged!
            yield* Effect.promise(() =>
              waitUntil(() => client.connectionState() === "connected" && unchangedFrames.length === 1)
            )
            expect(urlResolveCalls).toBeGreaterThanOrEqual(2)
            expect(seenTokens).toContain("tok_gen_2")
            expect(stateLog).toContain("reconnecting")
            // Crucial: unchanged data did NOT trigger a duplicate snapshot re-transfer!
            expect(snapshots.length).toBe(1)
            expect(unchangedFrames[0]!.digest).toBe(snapshots[0]!.digest)

            // Subsequent mutation + channel broadcast after reconnect delivers seamlessly!
            yield* db.transaction(
              Effect.gen(function* () {
                yield* db.exec("INSERT INTO notes (body) VALUES ('Post-reconnect note')")
                yield* activeApp.liveQueryInvalidator.invalidateTopic("notes:all")
              })
            )
            yield* activeApp.broadcastHub.broadcast({
              channel: "stream.deltas",
              event: "chunk",
              payload: { token: "hello" }
            })

            yield* Effect.promise(() =>
              waitUntil(() => snapshots.length === 2 && deltaEvents.length === 1)
            )
            expect(snapshots[1]!.data).toEqual([
              { id: 1, body: "Initial durable note" },
              { id: 2, body: "Post-reconnect note" }
            ])
            expect(deltaEvents[0]).toEqual({ token: "hello" })

            // Explicit close() stops all reconnects permanently
            const connectsBeforeClose = createdSockets.length
            client.close()
            expect(client.connectionState()).toBe("closed")
            yield* Effect.promise(() => new Promise((r) => setTimeout(r, 70)))
            expect(createdSockets.length).toBe(connectsBeforeClose)
          } finally {
            client.close()
            yield* server.close()
          }
        }).pipe(Effect.provide(makeDbLayer({ dialect: "sqlite", writeUrl: ":memory:" })))
      )
    )
  })

  it("executes schema-decoded queries, preserves Idempotency-Key across 502/503/504/network retries in createEffuseRpcClient, and exposes BroadcastPayloadTooLargeError", async () => {
    // 1. BroadcastPayloadTooLargeError structured diagnostics at 7,900 default & 8,000 ceiling
    const guardFail = await Effect.runPromise(
      Effect.result(
        assertPgNotifyPayloadBounded("x".repeat(DEFAULT_PG_NOTIFY_SAFE_PAYLOAD_BYTES + 10), "conv.stream")
      )
    )
    expect(Result.isFailure(guardFail)).toBe(true)
    if (Result.isFailure(guardFail)) {
      expect(guardFail.failure).toBeInstanceOf(BroadcastPayloadTooLargeError)
      expect(guardFail.failure.code).toBe("payload_too_large")
      expect(guardFail.failure.maxPayloadBytes).toBe(7_900)
      expect(guardFail.failure.payloadBytes).toBe(7_910)
    }

    const pgBackplane = createPostgresListenNotifyBackplane({
      postgres: { host: "127.0.0.1", port: 1 },
      maxPayloadBytes: PG_NOTIFY_MAX_PAYLOAD_BYTES
    })
    const bpFail = await Effect.runPromise(
      Effect.result(
        pgBackplane.publish({
          originNodeId: "n1",
          envelope: {
            channel: "conv.stream",
            event: "delta",
            payload: { chunk: "y".repeat(8_050) },
            sentAtIso: "2026-12-28T00:00:00.000Z"
          }
        })
      )
    )
    expect(Result.isFailure(bpFail)).toBe(true)
    if (Result.isFailure(bpFail)) {
      expect(bpFail.failure).toBeInstanceOf(BroadcastError)
      expect(bpFail.failure.status).toBe(413)
      expect(bpFail.failure.cause).toBeInstanceOf(BroadcastPayloadTooLargeError)
    }

    // 2. createEffuseRpcClient query + idempotent mutate retries
    const seenIdempotencyKeys: Array<string> = []
    const seenAuthHeaders: Array<string> = []
    const settledIdempotencyMap = new Map<string, { readonly transferId: string; readonly cents: number }>()
    let mutateAttempts = 0

    const app = EffuseApp.define({
      name: "rpc-client-test-app",
      routes: (router) => {
        router.get("/api/accounts/balance", (ctx) => {
          seenAuthHeaders.push(ctx.request.header("authorization") ?? "")
          const accountId = ctx.query["accountId"] ?? "unknown"
          return EffuseResponse.json({ accountId, balanceFormatted: "$25.00", cents: 2_500 })
        })

        router.post("/api/transfers", (ctx) => {
          mutateAttempts += 1
          const idemKey = ctx.request.header(IDEMPOTENCY_KEY_HEADER) ?? ""
          seenIdempotencyKeys.push(idemKey)

          if (mutateAttempts === 1) {
            return EffuseResponse.json({ error: "Upstream gateway restarting" }, { status: 502 })
          }
          if (mutateAttempts === 2) {
            return EffuseResponse.json({ error: "Replica draining" }, { status: 503 })
          }

          const existing = settledIdempotencyMap.get(idemKey)
          if (existing) {
            return EffuseResponse.json(existing)
          }
          const body = ctx.body as { readonly cents?: number }
          const created = {
            transferId: `tx_${settledIdempotencyMap.size + 1}`,
            cents: body.cents ?? 0
          }
          settledIdempotencyMap.set(idemKey, created)
          return EffuseResponse.json(created, { status: 201 })
        })
      }
    })

    let networkFlakeOnce = true
    const rpc = createEffuseRpcClient({
      baseUrl: "http://localhost:3000",
      getHeaders: async () => ({ Authorization: "Bearer oa_tok_live" }),
      retry: { maxRetries: 3, initialDelayMs: 1, maxDelayMs: 5 },
      fetchImpl: async (input, init) => {
        const urlStr = typeof input === "string" ? input : input.toString()
        if (networkFlakeOnce && urlStr.includes("/api/accounts/balance")) {
          networkFlakeOnce = false
          throw new TypeError("Simulated transient socket reset")
        }
        return app.handle(new Request(urlStr, init))
      }
    })

    const balance = await rpc.query("/api/accounts/balance", {
      params: { accountId: "acct_77" },
      responseSchema: Schema.Struct({
        accountId: Schema.String,
        balanceFormatted: Schema.String,
        cents: Schema.Int
      })
    })
    expect(balance).toEqual({
      accountId: "acct_77",
      balanceFormatted: "$25.00",
      cents: 2_500
    })
    expect(seenAuthHeaders).toEqual(["Bearer oa_tok_live"])

    const receipt = await rpc.mutate("/api/transfers", {
      body: { cents: 500 },
      responseSchema: Schema.Struct({
        transferId: Schema.String,
        cents: Schema.Int
      })
    })
    expect(receipt).toEqual({ transferId: "tx_1", cents: 500 })
    expect(mutateAttempts).toBe(3)
    expect(seenIdempotencyKeys).toHaveLength(3)
    expect(seenIdempotencyKeys[0]!.length).toBeGreaterThanOrEqual(16)
    // Exact same Idempotency-Key preserved across all 3 attempts!
    expect(new Set(seenIdempotencyKeys).size).toBe(1)
    expect(settledIdempotencyMap.size).toBe(1)

    // Schema mismatch surfaces EffuseRpcClientError(code: "validation_error")
    await expect(
      rpc.query("/api/accounts/balance", {
        params: { accountId: "acct_77" },
        responseSchema: Schema.Struct({ cents: Schema.String })
      })
    ).rejects.toMatchObject({
      _tag: "EffuseRpcClientError",
      code: "validation_error"
    } satisfies Partial<EffuseRpcClientError>)
  })
})

describe("5. Gap G4 — StorageDisk.temporaryUploadUrl S3/GCS SigV4 PUT & Local/Memory HMAC Loopback HTTP E2E (#15129)", () => {
  it("verifies S3 & GCS S3-interop SigV4 PUT URLs end-to-end via loopback HTTP PUT -> getBytes -> temporaryUrl", async () => {
    const accessKeyId = "GOOG1EXAMPLEACCESSKEY"
    const secretAccessKey = "example_gcs_interop_secret_key_42"
    const region = "auto"
    const s3Objects = new Map<string, { readonly bytes: Buffer; readonly contentType: string }>()

    const rfc3986Encode = (s: string): string =>
      encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    const sha256Hex = (data: string): string =>
      crypto.createHash("sha256").update(data, "utf8").digest("hex")
    const deriveSigV4SigningKey = (
      secret: string,
      dateStamp: string,
      reg: string,
      service: string
    ): Buffer => {
      const kDate = crypto.createHmac("sha256", `AWS4${secret}`).update(dateStamp, "utf8").digest()
      const kRegion = crypto.createHmac("sha256", kDate).update(reg, "utf8").digest()
      const kService = crypto.createHmac("sha256", kRegion).update(service, "utf8").digest()
      return crypto.createHmac("sha256", kService).update("aws4_request", "utf8").digest()
    }

    const verifyPresignedSigV4Request = (req: http.IncomingMessage): boolean => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`)
      const gotSig = url.searchParams.get("X-Amz-Signature") ?? ""
      const amzDate = url.searchParams.get("X-Amz-Date") ?? ""
      const cred = url.searchParams.get("X-Amz-Credential") ?? ""
      const signedHeadersRaw = url.searchParams.get("X-Amz-SignedHeaders") ?? ""
      const dateStamp = amzDate.slice(0, 8)
      const scope = cred.slice(cred.indexOf("/") + 1)

      const queryPairs: Array<readonly [string, string]> = []
      for (const [k, v] of url.searchParams.entries()) {
        if (k === "X-Amz-Signature") continue
        queryPairs.push([rfc3986Encode(k), rfc3986Encode(v)])
      }
      queryPairs.sort((a, b) =>
        a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0
      )
      const canonicalQuery = queryPairs.map(([k, v]) => `${k}=${v}`).join("&")
      const headerNames = signedHeadersRaw.split(";").filter((s) => s.length > 0)
      const canonicalHeaders = headerNames
        .map((h) => `${h}:${String(req.headers[h] ?? "").trim()}\n`)
        .join("")

      const canonicalReq = [
        (req.method ?? "GET").toUpperCase(),
        url.pathname,
        canonicalQuery,
        canonicalHeaders,
        signedHeadersRaw,
        "UNSIGNED-PAYLOAD"
      ].join("\n")

      const stringToSign = [
        "AWS4-HMAC-SHA256",
        amzDate,
        scope,
        sha256Hex(canonicalReq)
      ].join("\n")
      const signingKey = deriveSigV4SigningKey(secretAccessKey, dateStamp, region, "s3")
      const expectedSig = crypto.createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex")
      return expectedSig === gotSig
    }

    const s3Server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`)
      if (url.searchParams.has("X-Amz-Signature") && !verifyPresignedSigV4Request(req)) {
        res.statusCode = 403
        res.end("SignatureDoesNotMatch")
        return
      }
      if (req.method === "PUT") {
        const chunks: Array<Buffer> = []
        req.on("data", (c: Buffer) => chunks.push(c))
        req.on("end", () => {
          s3Objects.set(url.pathname, {
            bytes: Buffer.concat(chunks),
            contentType: String(req.headers["content-type"] ?? "application/octet-stream")
          })
          res.statusCode = 200
          res.setHeader("ETag", '"etag-1"')
          res.end("")
        })
        return
      }
      if (req.method === "GET") {
        const found = s3Objects.get(url.pathname)
        if (!found) {
          res.statusCode = 404
          res.end("NoSuchKey")
          return
        }
        res.statusCode = 200
        res.setHeader("Content-Type", found.contentType)
        res.end(found.bytes)
        return
      }
      res.statusCode = 405
      res.end()
    })

    await new Promise<void>((resolve) => s3Server.listen(0, "127.0.0.1", () => resolve()))
    const s3Port = (s3Server.address() as net.AddressInfo).port

    try {
      const payload = new Uint8Array([0x00, 0xff, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      const payloadShaB64 = crypto.createHash("sha256").update(payload).digest("base64")

      const storageLayer = Storage.layer({
        defaultDisk: "loopbackS3",
        disks: {
          loopbackS3: {
            driver: "s3",
            bucket: "oa-prod-blobs",
            region,
            endpoint: `http://127.0.0.1:${s3Port}`,
            credentialsProvider: () => ({ accessKeyId, secretAccessKey })
          },
          gcsInterop: {
            driver: "s3",
            bucket: "openagentsgemini-oa-prod-blobs",
            region: "auto",
            endpoint: "https://storage.googleapis.com",
            credentialsProvider: () => ({ accessKeyId, secretAccessKey })
          }
        }
      })

      await Effect.runPromise(
        Effect.gen(function* () {
          const storage = yield* Storage
          const gcsReceipt = yield* storage.disk("gcsInterop").temporaryUploadUrl(
            "turns/conv_1/checkpoint.bin",
            {
              expiresIn: Duration.minutes(5),
              contentType: "application/octet-stream",
              contentLength: payload.byteLength
            }
          )
          const gcsParsed = new URL(gcsReceipt.url)
          expect(gcsParsed.origin).toBe("https://storage.googleapis.com")
          expect(gcsParsed.searchParams.get("X-Amz-SignedHeaders")).toBe(
            "content-length;content-type;host"
          )
          expect(gcsReceipt.method).toBe("PUT")
          expect(gcsReceipt.headers["content-type"]).toBe("application/octet-stream")

          // Full loopback HTTP PUT -> getBytes -> temporaryUrl GET round-trip!
          const disk = storage.disk("loopbackS3")
          const key = "events/acct_42/blob_01.bin"
          const uploadReceipt = yield* disk.temporaryUploadUrl(key, {
            expiresIn: Duration.minutes(5),
            contentType: "application/octet-stream",
            contentLength: payload.byteLength,
            sha256Base64: payloadShaB64
          })

          const putResp = yield* Effect.promise(() =>
            fetch(uploadReceipt.url, {
              method: uploadReceipt.method,
              headers: uploadReceipt.headers,
              body: payload
            })
          )
          expect(putResp.status).toBe(200)

          const roundTripped = yield* disk.getBytes(key)
          expect(Buffer.from(roundTripped).equals(Buffer.from(payload))).toBe(true)

          const downloadUrl = yield* disk.temporaryUrl(key, {
            expiresIn: Duration.minutes(5)
          })
          const getResp = yield* Effect.promise(() => fetch(downloadUrl))
          expect(getResp.status).toBe(200)
          const downloadedAb = yield* Effect.promise(() => getResp.arrayBuffer())
          const downloadedBytes = new Uint8Array(downloadedAb)
          expect(Buffer.from(downloadedBytes).equals(Buffer.from(payload))).toBe(true)
        }).pipe(Effect.provide(storageLayer))
      )
    } finally {
      await new Promise<void>((resolve) => s3Server.close(() => resolve()))
    }
  })

  it("verifies local (O_NOFOLLOW) and memory HMAC temporaryUploadUrl + handleSignedUploadRequest loopback HTTP PUT round-trip, expiry, MIME, size & symlink confinement", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "effuse-upload-local-"))
    const localRoot = path.join(tmpDir, "root")
    const outsideTarget = path.join(tmpDir, "outside.bin")
    fs.mkdirSync(localRoot, { recursive: true })
    fs.writeFileSync(outsideTarget, "SECRET")
    fs.symlinkSync(outsideTarget, path.join(localRoot, "escaped.bin"))

    const clockLayer = VirtualClockLayer("2026-12-28T12:00:00.000Z")
    const storageConfig = {
      defaultDisk: "localDisk",
      signingKey: "effuse-test-upload-hmac-key-32bytes!",
      disks: {
        localDisk: {
          driver: "local" as const,
          root: localRoot
        },
        memDisk: {
          driver: "memory" as const
        }
      }
    }
    const storageLayer = Storage.layer(storageConfig)

    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const storage = yield* Storage
          const localDisk = storage.disk("localDisk")
          const memDisk = storage.disk("memDisk")

          const app = EffuseApp.define({
            name: "signed-upload-loopback-app",
            routes: (router) => {
              router.put(DEFAULT_SIGNED_UPLOAD_PATH, (ctx) =>
                Effect.gen(function* () {
                  const targetDisk = ctx.query["disk"] === "memDisk" ? memDisk : localDisk
                  const webResp = yield* Storage.handleSignedUploadRequest(targetDisk, ctx.request)
                  const text = yield* Effect.promise(() => webResp.text())
                  const hdrs: Record<string, string> = {}
                  webResp.headers.forEach((v, k) => {
                    hdrs[k] = v
                  })
                  return new EffuseResponse({
                    statusCode: webResp.status,
                    headers: hdrs,
                    bodyPayload: text
                  })
                })
              )
            }
          })

          const server = yield* app.listen({ port: 0, installSignalHandlers: false })
          try {
            const binaryPayload = new Uint8Array(256)
            for (let i = 0; i < 256; i++) binaryPayload[i] = i

            // 1. Valid local disk loopback HTTP PUT -> getBytes
            const localUpload = yield* localDisk.temporaryUploadUrl("blobs/session_1/stdout.bin", {
              expiresIn: Duration.minutes(5),
              contentType: "application/octet-stream",
              maxContentLength: 1_024,
              baseUrl: server.url
            })
            const okPut = yield* Effect.promise(() =>
              fetch(localUpload.url, {
                method: localUpload.method,
                headers: localUpload.headers,
                body: binaryPayload
              })
            )
            expect(okPut.status).toBe(200)
            const storedLocal = yield* localDisk.getBytes("blobs/session_1/stdout.bin")
            expect(Buffer.from(storedLocal).equals(Buffer.from(binaryPayload))).toBe(true)

            // 2. Valid memory disk loopback HTTP PUT -> getBytes
            const memUpload = yield* memDisk.temporaryUploadUrl("traces/chunk_01.bin", {
              expiresIn: Duration.minutes(5),
              contentType: "application/octet-stream",
              contentLength: binaryPayload.byteLength,
              baseUrl: server.url
            })
            const memPut = yield* Effect.promise(() =>
              fetch(memUpload.url, {
                method: memUpload.method,
                headers: { "content-type": "application/octet-stream" },
                body: binaryPayload
              })
            )
            expect(memPut.status).toBe(200)
            const storedMem = yield* memDisk.getBytes("traces/chunk_01.bin")
            expect(Buffer.from(storedMem).equals(Buffer.from(binaryPayload))).toBe(true)

            // 3. Wrong Content-Type rejected (415)
            const wrongMime = yield* Effect.promise(() =>
              fetch(localUpload.url, {
                method: "PUT",
                headers: { "content-type": "text/html" },
                body: binaryPayload
              })
            )
            expect(wrongMime.status).toBe(415)

            // 4. Oversized payload > maxContentLength rejected (413)
            const oversized = yield* Effect.promise(() =>
              fetch(localUpload.url, {
                method: "PUT",
                headers: localUpload.headers,
                body: new Uint8Array(2_048)
              })
            )
            expect(oversized.status).toBe(413)

            // 5. Tampered signature rejected (403)
            const tampered = yield* Effect.promise(() =>
              fetch(localUpload.url.replace("stdout.bin", "evil.bin"), {
                method: "PUT",
                headers: localUpload.headers,
                body: binaryPayload
              })
            )
            expect(tampered.status).toBe(403)

            // 6. Symlink overwrite escape rejected by O_NOFOLLOW (403)
            const symlinkUpload = yield* localDisk.temporaryUploadUrl("escaped.bin", {
              expiresIn: Duration.minutes(5),
              baseUrl: server.url
            })
            const symlinkPut = yield* Effect.promise(() =>
              fetch(symlinkUpload.url, {
                method: "PUT",
                body: binaryPayload
              })
            )
            expect(symlinkPut.status).toBe(403)
            expect(fs.readFileSync(outsideTarget, "utf8")).toBe("SECRET")

            // 7. Expired upload token rejected after VirtualClock travel (403)
            yield* VirtualClock.travel("10 minutes")
            const expiredPut = yield* Effect.promise(() =>
              fetch(localUpload.url, {
                method: "PUT",
                headers: localUpload.headers,
                body: binaryPayload
              })
            )
            expect(expiredPut.status).toBe(403)
          } finally {
            yield* server.close()
          }
        }).pipe(Effect.provide(Layer.mergeAll(clockLayer, storageLayer)))
      )
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("6. Gap G7 — EffuseApp.define requirePersistentDbInProduction Boot Guard (#15129)", () => {
  it("fails closed with EffuseBootValidationError in staging/production when DATABASE_URL is missing or :memory:", async () => {
    const prodEnv = {
      APP_ENV: "production",
      APP_KEY: `base64:${Buffer.alloc(32, 9).toString("base64")}`,
      TRUSTED_HOSTS: "openagents.com"
    }

    const missingApp = EffuseApp.define({
      name: "effuse-prod-no-db",
      env: prodEnv,
      requirePersistentDbInProduction: true
    })
    expect(missingApp.validateBoot().some((i) => i.code === "missing_persistent_db")).toBe(true)
    const missingExit = await Effect.runPromise(Effect.result(missingApp.boot()))
    expect(Result.isFailure(missingExit)).toBe(true)

    for (const ephemeral of [":memory:", "sqlite::memory:", "sqlite://:memory:", "file::memory:?cache=shared"]) {
      const ephApp = EffuseApp.define({
        name: "effuse-prod-mem-db",
        env: { ...prodEnv, APP_ENV: "staging", DATABASE_URL: ephemeral },
        requirePersistentDbInProduction: true
      })
      expect(ephApp.validateBoot().some((i) => i.code === "ephemeral_db_forbidden")).toBe(true)
    }

    // Development allows :memory: even when requirePersistentDbInProduction: true
    const devMemApp = EffuseApp.define({
      name: "effuse-dev-mem-ok",
      env: { APP_ENV: "development", DATABASE_URL: "sqlite://:memory:" },
      requirePersistentDbInProduction: true
    })
    expect(devMemApp.validateBoot()).toEqual([])

    // Production with durable PostgreSQL URL passes cleanly
    const prodPgApp = EffuseApp.define({
      name: "effuse-prod-pg-ok",
      env: { ...prodEnv, DATABASE_URL: "postgres://app@10.0.0.5:5432/effuse_prod" },
      requirePersistentDbInProduction: true
    })
    expect(prodPgApp.validateBoot()).toEqual([])
  })
})
