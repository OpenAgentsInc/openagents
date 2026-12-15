import Module from "node:module"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"

interface NodeSqliteCompatOptions {
  /** When true, redirects every SQLite database path to `:memory:` (100% RAM, zero disk files). */
  readonly forceInMemory?: boolean
}

let installed = false
let forceInMemoryGlobal = false

class BetterSqlite3OnNodeSqlite {
  private readonly db: DatabaseSync

  constructor(filename: string) {
    const target = forceInMemoryGlobal || filename === ":memory:" ? ":memory:" : filename
    this.db = new DatabaseSync(target)
  }

  exec(sql: string): this {
    this.db.exec(sql)
    return this
  }

  pragma(expr: string): void {
    this.db.exec(`PRAGMA ${expr}`)
  }

  prepare(sql: string): {
    readonly run: (...args: ReadonlyArray<unknown>) => unknown
    readonly get: (...args: ReadonlyArray<unknown>) => unknown
    readonly all: (...args: ReadonlyArray<unknown>) => ReadonlyArray<unknown>
  } {
    const stmt = this.db.prepare(sql)
    const normalize = (args: ReadonlyArray<unknown>): Array<SQLInputValue> => {
      const flat = args.length === 1 && Array.isArray(args[0]) ? (args[0] as ReadonlyArray<unknown>) : args
      return flat.map((v) => {
        if (v === undefined) return null
        return v as SQLInputValue
      })
    }
    return {
      run: (...args) => stmt.run(...normalize(args)),
      get: (...args) => stmt.get(...normalize(args)),
      all: (...args) => stmt.all(...normalize(args))
    }
  }

  transaction<Args extends ReadonlyArray<unknown>, R>(
    fn: (...args: Args) => R
  ): (...args: Args) => R {
    let spCounter = 0
    return (...args: Args): R => {
      const sp = `oa_breez_sp_${++spCounter}`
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
