/**
 * Reusable `@anomaly/tear/host/db` (`DbGates`) storage-interleaving gate adapters
 * for SQLite (`node:sqlite` `DatabaseSync`) and Convex-style document stores (#14844).
 *
 * Wraps statement/document operations as `GatedConnection.submit` choice points on
 * Tear's `db` decision stream so concurrent read-modify-write workflows interleave
 * deterministically under PCT scheduling, shrink to minimal replays, and reproduce
 * identically under `--replay --twice`.
 */
import type { DatabaseSync, SQLInputValue } from "node:sqlite"
import type { DbGates, GatedConnection, LockProbe } from "@anomaly/tear/host/db"

const NOOP_LOCK_PROBE: LockProbe = {
  snapshot: async () => ({ waiting: new Set<string>(), edges: [] }),
  interrupt: async () => {},
  close: () => {}
}

export interface GatedSqliteConnection {
  readonly conn: GatedConnection
  readonly exec: (sql: string) => Promise<void>
  readonly get: <Row extends Record<string, unknown>>(
    sql: string,
    ...params: ReadonlyArray<SQLInputValue>
  ) => Promise<Row | undefined>
  readonly all: <Row extends Record<string, unknown>>(
    sql: string,
    ...params: ReadonlyArray<SQLInputValue>
  ) => Promise<ReadonlyArray<Row>>
  readonly run: (
    sql: string,
    ...params: ReadonlyArray<SQLInputValue>
  ) => Promise<{ readonly changes: number | bigint; readonly lastInsertRowid: number | bigint }>
}

/**
 * Registers a logical SQLite connection with `DbGates` so every SQL statement
 * (`exec`, `get`, `all`, `run`) parks as a Tear choice point on the `db` stream.
 */
export function createGatedSqliteConnection(
  gates: DbGates,
  db: DatabaseSync,
  serverId: string
): GatedSqliteConnection {
  const conn = gates.connection({
    serverId: () => serverId,
    probe: NOOP_LOCK_PROBE
  })

  const submitSync = <T>(sql: string, fn: () => T): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const handle = conn.submit({
        sql,
        gated: true,
        send: () => {
          try {
            const out = fn()
            handle.done()
            resolve(out)
          } catch (err) {
            const code = err instanceof Error ? err.message : String(err)
            handle.done(code)
            reject(err)
          }
        },
        fail: (err) => {
          reject(err)
        }
      })
    })

  return {
    conn,
    exec: (sql) => submitSync(sql, () => db.exec(sql)),
    get: <Row extends Record<string, unknown>>(
      sql: string,
      ...params: ReadonlyArray<SQLInputValue>
    ) =>
      submitSync(sql, () => db.prepare(sql).get(...params) as Row | undefined),
    all: <Row extends Record<string, unknown>>(
      sql: string,
      ...params: ReadonlyArray<SQLInputValue>
    ) =>
      submitSync(sql, () => db.prepare(sql).all(...params) as unknown as ReadonlyArray<Row>),
    run: (sql, ...params) =>
      submitSync(sql, () => db.prepare(sql).run(...params))
  }
}

export interface GatedDocumentStore<Doc extends Record<string, unknown>> {
  readonly conn: GatedConnection
  readonly get: (table: string, id: string) => Promise<Doc | undefined>
  readonly put: (table: string, id: string, doc: Doc) => Promise<void>
  readonly patch: (table: string, id: string, partial: Partial<Doc>) => Promise<Doc | undefined>
  readonly transact: (
    table: string,
    id: string,
    updater: (cur: Doc | undefined) => Doc
  ) => Promise<Doc>
  readonly remove: (table: string, id: string) => Promise<boolean>
  readonly readRaw: (table: string, id: string) => Doc | undefined
}

/**
 * Registers a logical Convex-style document-store connection with `DbGates` so
 * `get`, `put`, `patch`, and `remove` yield deterministically at storage boundaries.
 */
export function createGatedDocumentStore<Doc extends Record<string, unknown>>(
  gates: DbGates,
  backing: Map<string, Map<string, Doc>>,
  serverId: string
): GatedDocumentStore<Doc> {
  const conn = gates.connection({
    serverId: () => serverId,
    probe: NOOP_LOCK_PROBE
  })

  const tableMap = (table: string): Map<string, Doc> => {
    let m = backing.get(table)
    if (!m) {
      m = new Map<string, Doc>()
      backing.set(table, m)
    }
    return m
  }

  const submitOp = <T>(label: string, fn: () => T): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const handle = conn.submit({
        sql: label,
        gated: true,
        send: () => {
          try {
            const out = fn()
            handle.done()
            resolve(out)
          } catch (err) {
            handle.done(err instanceof Error ? err.message : String(err))
            reject(err)
          }
        },
        fail: (err) => reject(err)
      })
    })

  return {
    conn,
    get: (table, id) =>
      submitOp(`SELECT ${table}`, () => {
        const hit = tableMap(table).get(id)
        return hit ? ({ ...hit } as Doc) : undefined
      }),
    put: (table, id, doc) =>
      submitOp(`INSERT ${table}`, () => {
        tableMap(table).set(id, { ...doc } as Doc)
      }),
    patch: (table, id, partial) =>
      submitOp(`UPDATE ${table}`, () => {
        const m = tableMap(table)
        const cur = m.get(id)
        if (!cur) return undefined
        const next = { ...cur, ...partial } as Doc
        m.set(id, next)
        return { ...next } as Doc
      }),
    transact: (table, id, updater) =>
      submitOp(`UPDATE ${table}`, () => {
        const m = tableMap(table)
        const cur = m.get(id)
        const next = updater(cur ? ({ ...cur } as Doc) : undefined)
        m.set(id, { ...next } as Doc)
        return { ...next } as Doc
      }),
    remove: (table, id) =>
      submitOp(`DELETE ${table}`, () => tableMap(table).delete(id)),
    readRaw: (table, id) => {
      const hit = backing.get(table)?.get(id)
      return hit ? ({ ...hit } as Doc) : undefined
    }
  }
}
