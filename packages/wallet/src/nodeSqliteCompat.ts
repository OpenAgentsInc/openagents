import Module from "node:module"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"

interface NodeSqliteCompatOptions {
  /** When true, redirects every SQLite database path to `:memory:` (100% RAM, zero disk files). */
  readonly forceInMemory?: boolean
}

let installed = false
let forceInMemoryGlobal = false

function isPlainParamObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null) return false
  if (Array.isArray(v) || ArrayBuffer.isView(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

function sanitizeSqlValue(v: unknown): SQLInputValue {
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

  pragma(expr: string): unknown {
    this.db.exec(`PRAGMA ${expr}`)
    return undefined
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
          // ignore rollback cleanup failure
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
 * compilation across macOS, Linux, and Windows, and optional `:memory:` zero-disk mode.
 */
export function installBetterSqliteNodeCompat(opts?: NodeSqliteCompatOptions): void {
  if (opts?.forceInMemory !== undefined) {
    forceInMemoryGlobal = opts.forceInMemory
  }
  if (installed) return
  installed = true

  const modAny = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown
  }
  const origLoad = modAny._load
  let nativeCtor: unknown = null
  let checkedNative = false

  modAny._load = function patchedLoad(request: string, parent: unknown, isMain: boolean): unknown {
    if (request === "better-sqlite3") {
      if (forceInMemoryGlobal) {
        return BetterSqlite3OnNodeSqlite
      }
      if (!checkedNative) {
        checkedNative = true
        try {
          const Ctor = origLoad.call(this, request, parent, isMain) as new (
            f: string
          ) => { close: () => void }
          const probe = new Ctor(":memory:")
          probe.close()
          nativeCtor = Ctor
        } catch {
          nativeCtor = null
        }
      }
      return nativeCtor ?? BetterSqlite3OnNodeSqlite
    }
    return origLoad.call(this, request, parent, isMain)
  }
}
