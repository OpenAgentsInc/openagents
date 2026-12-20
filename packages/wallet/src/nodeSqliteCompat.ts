import Module from "node:module"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"

export interface NodeSqliteCompatOptions {
  /** When true, redirects every SQLite database path to `:memory:`. */
  readonly forceInMemory?: boolean | undefined
}

let installed = false
let forceInMemoryGlobal = false
let wasmTimerHygieneInstalled = false
let activeBreezConnections = 0
const trackedBreezTimers = new Set<ReturnType<typeof setTimeout>>()

/**
 * Tracks fire-and-forget `globalThis.setTimeout` handles created inside
 * `@breeztech/breez-sdk-spark`'s `tokio_with_wasm` glue (`__wbg_setTimeout_*`,
 * which discards the returned timer handle and never calls `clearTimeout` on
 * `sdk.disconnect()`). While at least one SDK connection is active, timers
 * remain ref'd normally; once all SDK connections disconnect (or if a timer is
 * scheduled after disconnect), the leaked handles are `.unref()`'d so Node
 * exits naturally without hanging for 60–150s or needing `process.exit(0)`.
 */
export const installBreezWasmTimerHygiene = (): void => {
  if (wasmTimerHygieneInstalled) return
  wasmTimerHygieneInstalled = true

  const origSetTimeout = globalThis.setTimeout
  const origClearTimeout = globalThis.clearTimeout

  const wrappedSetTimeout = function patchedBreezSetTimeout(
    callback: (...args: ReadonlyArray<unknown>) => void,
    delay?: number,
    ...args: ReadonlyArray<unknown>
  ): ReturnType<typeof setTimeout> {
    let handle!: ReturnType<typeof setTimeout>
    const wrappedCallback = (...cbArgs: ReadonlyArray<unknown>): void => {
      trackedBreezTimers.delete(handle)
      callback(...cbArgs)
    }
    const typedOrigSetTimeout = origSetTimeout as (
      fn: (...cbArgs: ReadonlyArray<unknown>) => void,
      ms?: number,
      ...rest: ReadonlyArray<unknown>
    ) => ReturnType<typeof setTimeout>
    handle = typedOrigSetTimeout(wrappedCallback, delay, ...args)
    const stack = new Error().stack
    if (stack && stack.includes("breez_sdk_spark_wasm")) {
      if (activeBreezConnections <= 0) {
        if (typeof (handle as { unref?: () => void }).unref === "function") {
          ;(handle as { unref: () => void }).unref()
        }
      } else {
        trackedBreezTimers.add(handle)
      }
    }
    return handle
  }

  // Preserve symbols such as `util.promisify.custom` on `globalThis.setTimeout`.
  for (const sym of Object.getOwnPropertySymbols(origSetTimeout)) {
    const desc = Object.getOwnPropertyDescriptor(origSetTimeout, sym)
    if (desc) {
      Object.defineProperty(wrappedSetTimeout, sym, desc)
    }
  }

  const wrappedClearTimeout = function patchedBreezClearTimeout(
    id: ReturnType<typeof setTimeout> | string | number | undefined
  ): void {
    if (id !== undefined) {
      trackedBreezTimers.delete(id as ReturnType<typeof setTimeout>)
    }
    origClearTimeout.call(globalThis, id as ReturnType<typeof setTimeout>)
  }

  globalThis.setTimeout = wrappedSetTimeout as unknown as typeof setTimeout
  globalThis.clearTimeout = wrappedClearTimeout as unknown as typeof clearTimeout
}

export const registerBreezSdkConnection = (): void => {
  activeBreezConnections += 1
}

export const unregisterBreezSdkConnection = (): void => {
  activeBreezConnections = Math.max(0, activeBreezConnections - 1)
  if (activeBreezConnections === 0) {
    for (const handle of trackedBreezTimers) {
      if (typeof (handle as { unref?: () => void }).unref === "function") {
        ;(handle as { unref: () => void }).unref()
      }
    }
    trackedBreezTimers.clear()
  }
}

const isPlainParamObject = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== "object" || v === null) return false
  if (Array.isArray(v) || ArrayBuffer.isView(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

const sanitizeSqlValue = (v: unknown): SQLInputValue => {
  if (v === undefined || v === null) return null
  if (typeof v === "boolean") return v ? 1 : 0
  return v as SQLInputValue
}

type PreparedStatementLike = {
  readonly pluck: (toggle?: boolean) => PreparedStatementLike
  readonly raw: (toggle?: boolean) => PreparedStatementLike
  readonly run: (...args: ReadonlyArray<unknown>) => unknown
  readonly get: (...args: ReadonlyArray<unknown>) => unknown
  readonly all: (...args: ReadonlyArray<unknown>) => ReadonlyArray<unknown>
}

type TransactionFn<Args extends ReadonlyArray<unknown>, R> = ((...args: Args) => R) & {
  readonly default: (...args: Args) => R
  readonly deferred: (...args: Args) => R
  readonly immediate: (...args: Args) => R
  readonly exclusive: (...args: Args) => R
}

export class BetterSqlite3OnNodeSqlite {
  private readonly db: DatabaseSync
  private spCounter = 0

  constructor(filename: string) {
    const target = forceInMemoryGlobal || filename === ":memory:" ? ":memory:" : filename
    this.db = new DatabaseSync(target)
  }

  exec(sql: string): this {
    this.db.exec(sql)
    return this
  }

  pragma(expr: string, opts?: { readonly simple?: boolean | undefined }): unknown {
    const sql = `PRAGMA ${expr}`
    try {
      const stmt = this.db.prepare(sql)
      const rows = stmt.all() as Array<Record<string, unknown>>
      if (opts?.simple === true) {
        const first = rows[0]
        if (!first) return undefined
        const values = Object.values(first)
        return values.length > 0 ? values[0] : undefined
      }
      return rows.map((row) => ({ ...row }))
    } catch {
      this.db.exec(sql)
      return opts?.simple === true ? undefined : []
    }
  }

  prepare(sql: string): PreparedStatementLike {
    const stmt = this.db.prepare(sql)
    const stmtWithBare = stmt as unknown as {
      setAllowBareNamedParameters?: (allow: boolean) => void
      run: (...args: ReadonlyArray<unknown>) => unknown
      get: (...args: ReadonlyArray<unknown>) => Record<string, unknown> | undefined
      all: (...args: ReadonlyArray<unknown>) => Array<Record<string, unknown>>
    }
    stmtWithBare.setAllowBareNamedParameters?.(true)

    let pluckMode = false
    let rawMode = false

    const normalizeArgs = (args: ReadonlyArray<unknown>): Array<unknown> => {
      if (args.length === 1 && Array.isArray(args[0])) {
        return (args[0] as ReadonlyArray<unknown>).map(sanitizeSqlValue)
      }
      if (args.length === 1 && isPlainParamObject(args[0])) {
        const cleanObj: Record<string, SQLInputValue> = {}
        for (const [k, val] of Object.entries(args[0])) {
          cleanObj[k] = sanitizeSqlValue(val)
        }
        return [cleanObj]
      }
      const out: Array<unknown> = []
      for (const a of args) {
        if (isPlainParamObject(a)) {
          const cleanObj: Record<string, SQLInputValue> = {}
          for (const [k, val] of Object.entries(a)) {
            cleanObj[k] = sanitizeSqlValue(val)
          }
          out.push(cleanObj)
        } else {
          out.push(sanitizeSqlValue(a))
        }
      }
      return out
    }

    const wrapper: PreparedStatementLike = {
      pluck: (toggle = true) => {
        pluckMode = toggle
        return wrapper
      },
      raw: (toggle = true) => {
        rawMode = toggle
        return wrapper
      },
      run: (...args) => stmtWithBare.run(...normalizeArgs(args)),
      get: (...args) => {
        const row = stmtWithBare.get(...normalizeArgs(args))
        if (row === undefined) return undefined
        if (pluckMode) return Object.values(row)[0]
        if (rawMode) return Object.values(row)
        return row
      },
      all: (...args) => {
        const rows = stmtWithBare.all(...normalizeArgs(args))
        if (pluckMode) return rows.map((r) => Object.values(r)[0])
        if (rawMode) return rows.map((r) => Object.values(r))
        return rows
      }
    }
    return wrapper
  }

  transaction<Args extends ReadonlyArray<unknown>, R>(
    fn: (...args: Args) => R
  ): TransactionFn<Args, R> {
    const runTx = (...args: Args): R => {
      const sp = `oa_breez_sp_${++this.spCounter}`
      this.db.exec(`SAVEPOINT ${sp}`)
      try {
        const res = fn(...args)
        this.db.exec(`RELEASE SAVEPOINT ${sp}`)
        return res
      } catch (err) {
        try {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`)
          this.db.exec(`RELEASE SAVEPOINT ${sp}`)
        } catch {
          // ignore cleanup failure
        }
        throw err
      }
    }
    return Object.assign(runTx, {
      default: runTx,
      deferred: runTx,
      immediate: runTx,
      exclusive: runTx
    })
  }

  close(): void {
    this.db.close()
  }
}

/**
 * Satisfies `@breeztech/breez-sdk-spark/nodejs`'s `require("better-sqlite3")` storage
 * hook using Node >= 24's built-in `node:sqlite` (`DatabaseSync`) with zero C++ `node-gyp`
 * compilation across macOS, Linux, and Windows.
 */
export const installBetterSqliteNodeCompat = (opts?: NodeSqliteCompatOptions): void => {
  if (opts?.forceInMemory !== undefined) {
    forceInMemoryGlobal = opts.forceInMemory
  }
  installBreezWasmTimerHygiene()
  if (installed) return
  installed = true

  const modAny = Module as unknown as {
    _load?: (request: string, parent: unknown, isMain: boolean) => unknown
    prototype: {
      require?: (id: string) => unknown
    }
  }
  if (typeof modAny._load === "function") {
    const origLoad = modAny._load
    modAny._load = function patchedLoad(request: string, parent: unknown, isMain: boolean): unknown {
      if (request === "better-sqlite3") {
        return BetterSqlite3OnNodeSqlite
      }
      return origLoad.call(this, request, parent, isMain)
    }
  }
  if (typeof modAny.prototype?.require === "function") {
    const origRequire = modAny.prototype.require
    modAny.prototype.require = function patchedRequire(id: string): unknown {
      if (id === "better-sqlite3") {
        return BetterSqlite3OnNodeSqlite
      }
      return origRequire.call(this, id)
    }
  }
}
