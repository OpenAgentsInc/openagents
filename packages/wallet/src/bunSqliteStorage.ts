import Module from "node:module"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import {
  BetterSqlite3OnNodeSqlite,
  installBetterSqliteNodeCompat,
  installBreezWasmTimerHygiene,
  type NodeSqliteCompatOptions
} from "./nodeSqliteCompat.ts"

export interface BunSqliteStatementLike {
  readonly run: (...params: ReadonlyArray<unknown>) => unknown
  readonly get: (...params: ReadonlyArray<unknown>) => Record<string, unknown> | null | undefined
  readonly all: (...params: ReadonlyArray<unknown>) => ReadonlyArray<Record<string, unknown>>
  readonly values?: (...params: ReadonlyArray<unknown>) => ReadonlyArray<ReadonlyArray<unknown>>
}

export interface BunSqliteDatabaseLike {
  readonly exec: (sql: string) => unknown
  readonly query: (sql: string) => BunSqliteStatementLike
  readonly prepare?: (sql: string) => BunSqliteStatementLike
  readonly close: () => void
}

export type BunSqliteDatabaseConstructor = new (filename: string) => BunSqliteDatabaseLike

export interface BunSqliteStorageOptions extends NodeSqliteCompatOptions {
  readonly bunDatabaseCtor?: BunSqliteDatabaseConstructor | undefined
}

export type ActiveSqliteBackend = "bun:sqlite" | "node:sqlite"

let cachedBunCtor: BunSqliteDatabaseConstructor | null = null
let activeBackend: ActiveSqliteBackend | null = null
let forceInMemoryBun = false
let bunHookInstalled = false

export function isBunRuntime(): boolean {
  const g = globalThis as Record<string, unknown>
  return typeof g["Bun"] !== "undefined" || typeof process.versions?.["bun"] === "string"
}

const isPlainParamObject = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== "object" || v === null) return false
  if (Array.isArray(v) || ArrayBuffer.isView(v)) return false
  const proto = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

const sanitizeBunSqlValue = (v: unknown): unknown => {
  if (v === undefined || v === null) return null
  if (typeof v === "boolean") return v ? 1 : 0
  return v
}

function extractSqlNamedParamPrefixes(sql: string): ReadonlyMap<string, ":" | "@" | "$"> {
  const map = new Map<string, ":" | "@" | "$">()
  const re = /([:@$])([A-Za-z_][A-Za-z0-9_]*)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(sql)) !== null) {
    const prefix = m[1] as ":" | "@" | "$"
    const bare = m[2]!
    if (!map.has(bare)) {
      map.set(bare, prefix)
    }
  }
  return map
}

function normalizeBunNamedObject(
  raw: Record<string, unknown>,
  prefixes: ReadonlyMap<string, ":" | "@" | "$">
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    const clean = sanitizeBunSqlValue(value)
    if (key.startsWith(":") || key.startsWith("@") || key.startsWith("$")) {
      out[key] = clean
    } else {
      const prefix = prefixes.get(key) ?? "$"
      out[`${prefix}${key}`] = clean
    }
  }
  return out
}

type PreparedStatementCompat = {
  readonly pluck: (toggle?: boolean) => PreparedStatementCompat
  readonly raw: (toggle?: boolean) => PreparedStatementCompat
  readonly run: (...args: ReadonlyArray<unknown>) => unknown
  readonly get: (...args: ReadonlyArray<unknown>) => unknown
  readonly all: (...args: ReadonlyArray<unknown>) => ReadonlyArray<unknown>
}

type TransactionCompat<Args extends ReadonlyArray<unknown>, R> = ((...args: Args) => R) & {
  readonly default: (...args: Args) => R
  readonly deferred: (...args: Args) => R
  readonly immediate: (...args: Args) => R
  readonly exclusive: (...args: Args) => R
}

/**
 * Native `bun:sqlite`-backed `better-sqlite3` compatibility adapter for Breez Spark SDK
 * `0.32.0` (`Storage` + `TreeStore`), preserving `< 50 ms` `bun build --compile` startup
 * with zero C++ native addon compilation.
 */
export class BetterSqlite3OnBunSqlite {
  private readonly db: BunSqliteDatabaseLike
  private spCounter = 0

  constructor(filename: string, explicitCtor?: BunSqliteDatabaseConstructor) {
    const Ctor = explicitCtor ?? cachedBunCtor
    if (!Ctor) {
      throw new Error("bun:sqlite Database constructor is not initialized.")
    }
    const target = forceInMemoryBun || filename === ":memory:" ? ":memory:" : filename
    this.db = new Ctor(target)
  }

  exec(sql: string): this {
    this.db.exec(sql)
    return this
  }

  pragma(expr: string, opts?: { readonly simple?: boolean | undefined }): unknown {
    const sql = `PRAGMA ${expr}`
    try {
      const stmt = this.db.query(sql)
      const rows = stmt.all()
      if (opts?.simple === true) {
        const first = rows[0]
        if (!first) return undefined
        const vals = Object.values(first)
        return vals.length > 0 ? vals[0] : undefined
      }
      return rows.map((row) => ({ ...row }))
    } catch {
      this.db.exec(sql)
      return opts?.simple === true ? undefined : []
    }
  }

  prepare(sql: string): PreparedStatementCompat {
    const stmt = this.db.prepare ? this.db.prepare(sql) : this.db.query(sql)
    const prefixes = extractSqlNamedParamPrefixes(sql)
    let pluckMode = false
    let rawMode = false

    const normalizeArgs = (args: ReadonlyArray<unknown>): Array<unknown> => {
      if (args.length === 1 && Array.isArray(args[0])) {
        return (args[0] as ReadonlyArray<unknown>).map(sanitizeBunSqlValue)
      }
      if (args.length === 1 && isPlainParamObject(args[0])) {
        return [normalizeBunNamedObject(args[0], prefixes)]
      }
      return args.map((item) =>
        isPlainParamObject(item)
          ? normalizeBunNamedObject(item, prefixes)
          : sanitizeBunSqlValue(item)
      )
    }

    const wrapper: PreparedStatementCompat = {
      pluck: (toggle = true) => {
        pluckMode = toggle
        return wrapper
      },
      raw: (toggle = true) => {
        rawMode = toggle
        return wrapper
      },
      run: (...args) => stmt.run(...normalizeArgs(args)),
      get: (...args) => {
        const row = stmt.get(...normalizeArgs(args))
        if (row === undefined || row === null) return undefined
        if (pluckMode) return Object.values(row)[0]
        if (rawMode) return Object.values(row)
        return row
      },
      all: (...args) => {
        const norm = normalizeArgs(args)
        if (rawMode && typeof stmt.values === "function") {
          return stmt.values(...norm)
        }
        const rows = stmt.all(...norm)
        if (pluckMode) return rows.map((r) => Object.values(r)[0])
        if (rawMode) return rows.map((r) => Object.values(r))
        return rows
      }
    }
    return wrapper
  }

  transaction<Args extends ReadonlyArray<unknown>, R>(
    fn: (...args: Args) => R
  ): TransactionCompat<Args, R> {
    const runTx = (...args: Args): R => {
      const sp = `oa_breez_bun_sp_${++this.spCounter}`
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

async function tryLoadBunSqliteConstructor(): Promise<BunSqliteDatabaseConstructor | null> {
  if (cachedBunCtor) return cachedBunCtor
  if (!isBunRuntime()) return null
  try {
    const spec = ["bun", "sqlite"].join(":")
    const mod = (await import(spec)) as { readonly Database?: BunSqliteDatabaseConstructor }
    if (typeof mod.Database === "function") {
      cachedBunCtor = mod.Database
      return cachedBunCtor
    }
  } catch {
    // Fall back to node:sqlite compatibility layer
  }
  return null
}

function patchModuleRequireForBunSqlite(): void {
  if (bunHookInstalled) return
  bunHookInstalled = true
  const modAny = Module as unknown as {
    _load?: (request: string, parent: unknown, isMain: boolean) => unknown
    prototype: { require?: (id: string) => unknown }
  }
  if (typeof modAny._load === "function") {
    const origLoad = modAny._load
    modAny._load = function patchedBunLoad(
      request: string,
      parent: unknown,
      isMain: boolean
    ): unknown {
      if (request === "better-sqlite3") {
        return cachedBunCtor ? BetterSqlite3OnBunSqlite : BetterSqlite3OnNodeSqlite
      }
      return origLoad.call(this, request, parent, isMain)
    }
  }
  if (typeof modAny.prototype?.require === "function") {
    const origRequire = modAny.prototype.require
    modAny.prototype.require = function patchedBunRequire(id: string): unknown {
      if (id === "better-sqlite3") {
        return cachedBunCtor ? BetterSqlite3OnBunSqlite : BetterSqlite3OnNodeSqlite
      }
      return origRequire.call(this, id)
    }
  }
}

/**
 * Installs the native `bun:sqlite` storage/tree-store hook when running under Bun
 * (including `bun build --compile` standalone binaries) with seamless fallback to
 * `node:sqlite` (`installBetterSqliteNodeCompat`) on Node >= 24 / Vitest.
 */
export async function installBreezSqliteStorageAdapter(
  options?: BunSqliteStorageOptions
): Promise<ActiveSqliteBackend> {
  if (options?.forceInMemory !== undefined) {
    forceInMemoryBun = options.forceInMemory
  }
  installBreezWasmTimerHygiene()

  const ctor = options?.bunDatabaseCtor ?? (await tryLoadBunSqliteConstructor())
  if (ctor) {
    cachedBunCtor = ctor
    patchModuleRequireForBunSqlite()
    activeBackend = "bun:sqlite"
    return "bun:sqlite"
  }

  installBetterSqliteNodeCompat(options)
  activeBackend = "node:sqlite"
  return "node:sqlite"
}

export function getActiveBreezSqliteBackend(): ActiveSqliteBackend | null {
  return activeBackend
}

/**
 * Lazily opens Breez Spark `0.32.0`'s SQLite `Storage` and `TreeStore` instances
 * against the active `bun:sqlite` (or `node:sqlite` fallback) backend without
 * eagerly loading the `12.85 MB` WASM module at CLI boot.
 */
export async function openBreezSqliteStores(
  storageDir: string,
  options?: BunSqliteStorageOptions
): Promise<{
  readonly backend: ActiveSqliteBackend
  readonly storage: unknown
  readonly treeStore: unknown
}> {
  const backend = await installBreezSqliteStorageAdapter(options)
  const req = Module.createRequire(fileURLToPath(import.meta.url))
  const entryPath = req.resolve("@breeztech/breez-sdk-spark")
  const nodejsDir = path.dirname(entryPath)
  const storagePkg = req(path.join(nodejsDir, "storage", "index.cjs")) as {
    readonly createDefaultStorage: (dir: string) => Promise<unknown>
  }
  const treeStorePkg = req(path.join(nodejsDir, "tree-store", "index.cjs")) as {
    readonly createDefaultTreeStore: (dir: string) => Promise<unknown>
  }
  const [storage, treeStore] = await Promise.all([
    storagePkg.createDefaultStorage(storageDir),
    treeStorePkg.createDefaultTreeStore(storageDir)
  ])
  return { backend, storage, treeStore }
}
