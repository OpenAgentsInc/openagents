/**
 * Shared Effuse `Db` Runtime, Lazy `:memory:` SQLite Adapter, Team RBAC Queries &
 * `afterCommit` LiveQuery Invalidation Helpers for Domains D7 & D8 (`EC-M2d`, `#15134`).
 */
import {
  Db,
  type DbApi,
  DbError,
  type LiveQueryInvalidatorApi,
  LiveQueryInvalidator,
  makeDbService,
  Migrations,
  quoteIdentifierForDialect,
  type SqlDialect,
  Storage
} from "@openagentsinc/server-core/server"
import { Deferred, Effect, Option, Scope } from "effect"
import {
  type BlobRegistryApi,
  BlobRegistryService,
  makeBlobRegistryService
} from "../../db/blobStore.ts"
import { WEB_MIGRATIONS } from "../../db/migrations/index.ts"
import {
  buildUpsertRowSql,
  decodeRowFromSql,
  encodeRowForSql
} from "../../db/sqlCodec.ts"
import type { TableCatalogEntry } from "../../db/tableTypes.ts"

export interface EffuseDomainDeps {
  readonly db: DbApi
  readonly blobRegistry?: BlobRegistryApi | undefined
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
}

export interface ResolvedEffuseEnvDeps extends EffuseDomainDeps {
  readonly blobRegistry: BlobRegistryApi
  readonly mode: "effuse" | "memory"
}

/**
 * Structural RPC client shape retained strictly for `@deprecated` `makeConvex` / `layerConvex`
 * test shims in unowned test suites, with `0` legacy Convex admin client imports.
 */
export interface LegacyRpcErrorLike {
  readonly status: number
  readonly message: string
  readonly errorData?: unknown
}

export interface LegacyRpcClientLike {
  readonly url: string
  readonly query: <T = unknown>(
    path: string,
    args?: Record<string, unknown>
  ) => Effect.Effect<T, LegacyRpcErrorLike>
  readonly mutation: <T = unknown>(
    path: string,
    args?: Record<string, unknown>
  ) => Effect.Effect<T, LegacyRpcErrorLike>
}

export interface LegacyRpcConfigLike {
  readonly convexUrl: string
  readonly deployKey: string
  readonly fetchImpl?: typeof fetch | undefined
}

export const makeStructuralHttpRpcClient = (
  config: LegacyRpcConfigLike
): LegacyRpcClientLike => {
  const baseUrl = config.convexUrl.trim().replace(/\/+$/, "")
  const deployKey = config.deployKey.trim()
  const fetchFn = config.fetchImpl ?? fetch

  const stripUndefinedDeep = (value: unknown): unknown => {
    if (value === undefined) return undefined
    if (typeof value === "number") return Number.isFinite(value) ? value : undefined
    if (value === null || typeof value !== "object") return value
    if (Array.isArray(value)) {
      return value.map((item) => {
        const cleaned = stripUndefinedDeep(item)
        return cleaned === undefined ? null : cleaned
      })
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const cleaned = stripUndefinedDeep(v)
      if (cleaned !== undefined) out[k] = cleaned
    }
    return out
  }

  const call = <T>(
    kind: "query" | "mutation",
    fnPath: string,
    args: Record<string, unknown> = {}
  ): Effect.Effect<T, LegacyRpcErrorLike> =>
    Effect.tryPromise({
      try: async () => {
        const res = await fetchFn(`${baseUrl}/api/${kind}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Convex ${deployKey}`
          },
          body: JSON.stringify({
            path: fnPath,
            args: stripUndefinedDeep(args) ?? {},
            format: "json"
          })
        })
        const text = await res.text()
        if (!res.ok) {
          throw { status: res.status, message: `RPC ${kind} ${fnPath} failed (${res.status}): ${text.slice(0, 300)}` }
        }
        const parsed = JSON.parse(text) as
          | { readonly status: "success"; readonly value: T }
          | { readonly status: "error"; readonly errorMessage?: string; readonly errorData?: unknown }
        if (parsed.status === "error") {
          throw {
            status: 500,
            message: parsed.errorMessage ?? `RPC ${kind} ${fnPath} returned status=error`,
            errorData: parsed.errorData
          }
        }
        return parsed.value
      },
      catch: (err): LegacyRpcErrorLike => {
        if (err && typeof err === "object" && "status" in err && "message" in err) {
          return err as LegacyRpcErrorLike
        }
        return { status: 502, message: String(err) }
      }
    })

  return {
    url: baseUrl,
    query: (p, a) => call("query", p, a),
    mutation: (p, a) => call("mutation", p, a)
  }
}

export const sqlBool = (dialect: SqlDialect, value: boolean): boolean | number =>
  dialect === "sqlite" ? (value ? 1 : 0) : value

export const asBool = (raw: unknown): boolean =>
  raw === true || raw === 1 || raw === 1n || raw === "1" || raw === "t" || raw === "true"

export const asNum = (raw: unknown, fallback = 0): number => {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw === 0 ? 0 : raw
  if (typeof raw === "bigint") return Number(raw)
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Number(raw.trim())
    if (Number.isFinite(parsed)) return parsed === 0 ? 0 : parsed
  }
  return fallback
}

export const asOptNum = (raw: unknown): number | undefined =>
  raw === null || raw === undefined ? undefined : asNum(raw)

export const asOptStr = (raw: unknown): string | undefined =>
  typeof raw === "string" ? raw : undefined

export const asJson = <T>(raw: unknown, fallback: T): T => {
  if (raw === null || raw === undefined) return fallback
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as T
    } catch (err) {
      void err
      return fallback
    }
  }
  return raw as T
}

export const stripInternalRowFields = <Doc extends Record<string, unknown>>(
  doc: Doc
): Omit<Doc, "_id" | "_creationTime"> => {
  const copy: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(doc)) {
    if (k !== "_id" && k !== "_creationTime" && v !== undefined) {
      copy[k] = v
    }
  }
  return copy as Omit<Doc, "_id" | "_creationTime">
}

export const upsertCatalogRow = (
  db: DbApi,
  tableSpec: TableCatalogEntry,
  doc: Readonly<Record<string, unknown>>,
  nowMs: number
): Effect.Effect<string, DbError> =>
  Effect.suspend(() => {
    const encoded = encodeRowForSql(tableSpec, doc, {
      dialect: db.dialect,
      nowMs
    })
    const built = buildUpsertRowSql(tableSpec, encoded, db.dialect)
    return db.exec(built.sql, built.params, { role: "write" }).pipe(
      Effect.as(String(encoded["id"]))
    )
  })

export const selectDecodedRows = <Doc extends Record<string, unknown>>(
  db: DbApi,
  tableSpec: TableCatalogEntry,
  whereAndOrderSql = "",
  params: ReadonlyArray<unknown> = []
): Effect.Effect<ReadonlyArray<Doc>, DbError> => {
  const q = db.quoteIdent
  const suffix = whereAndOrderSql.trim().length > 0 ? ` ${whereAndOrderSql.trim()}` : ""
  return db
    .query<Record<string, unknown>>(`SELECT * FROM ${q(tableSpec.sqlName)}${suffix}`, params)
    .pipe(Effect.map((rows) => rows.map((r) => decodeRowFromSql<Doc>(tableSpec, r))))
}

export const selectFirstDecodedRow = <Doc extends Record<string, unknown>>(
  db: DbApi,
  tableSpec: TableCatalogEntry,
  whereAndOrderSql: string,
  params: ReadonlyArray<unknown>
): Effect.Effect<Doc | null, DbError> =>
  selectDecodedRows<Doc>(db, tableSpec, `${whereAndOrderSql} LIMIT 1`, params).pipe(
    Effect.map((rows) => rows[0] ?? null)
  )

export const notifyTopicsAfterCommit = (
  db: DbApi,
  invalidator: LiveQueryInvalidatorApi | undefined,
  topics: ReadonlyArray<string>
): Effect.Effect<void> => {
  if (!invalidator || topics.length === 0) return Effect.void
  const uniqueTopics = [...new Set(topics.map((t) => t.trim()).filter((t) => t.length > 0))]
  if (uniqueTopics.length === 0) return Effect.void
  return db.observeTransaction((outcome) =>
    outcome === "committed"
      ? invalidator.invalidateTopics(uniqueTopics).pipe(Effect.asVoid)
      : Effect.void
  )
}

export type TeamMemberRole = "owner" | "admin" | "member" | "viewer"

export const canManageTeamRole = (role: TeamMemberRole | null): boolean =>
  role === "owner" || role === "admin"

export const getActiveTeamMemberRole = (
  db: DbApi,
  teamId: string,
  accountId: string
): Effect.Effect<TeamMemberRole | null, DbError> =>
  Effect.gen(function* () {
    const cleanTeamId = teamId.trim()
    const cleanAccountId = accountId.trim()
    if (cleanTeamId.length === 0 || cleanAccountId.length === 0) return null
    const q = db.quoteIdent
    const rows = yield* db.query<Record<string, unknown>>(
      `SELECT ${q("role")} FROM ${q("team_members")} WHERE ${q("team_id")} = ? AND ${q("account_id")} = ? LIMIT 1`,
      [cleanTeamId, cleanAccountId]
    )
    const role = rows[0]?.["role"]
    if (role === "owner" || role === "admin" || role === "member" || role === "viewer") {
      return role
    }
    const ownerRows = yield* db.query<Record<string, unknown>>(
      `SELECT ${q("owner_account_id")} FROM ${q("teams")} WHERE ${q("team_id")} = ? AND ${q("status")} = ? LIMIT 1`,
      [cleanTeamId, "active"]
    )
    if (ownerRows[0]?.["owner_account_id"] === cleanAccountId) {
      return "owner"
    }
    return null
  })

export const listAccountTeamIds = (
  db: DbApi,
  accountId: string
): Effect.Effect<ReadonlyArray<string>, DbError> =>
  Effect.gen(function* () {
    const cleanAccountId = accountId.trim()
    if (cleanAccountId.length === 0) return []
    const q = db.quoteIdent
    const memberRows = yield* db.query<Record<string, unknown>>(
      `SELECT DISTINCT ${q("team_id")} FROM ${q("team_members")} WHERE ${q("account_id")} = ?`,
      [cleanAccountId]
    )
    const ownerRows = yield* db.query<Record<string, unknown>>(
      `SELECT DISTINCT ${q("team_id")} FROM ${q("teams")} WHERE ${q("owner_account_id")} = ? AND ${q("status")} = ?`,
      [cleanAccountId, "active"]
    )
    const out = new Set<string>()
    for (const r of memberRows) {
      if (typeof r["team_id"] === "string" && r["team_id"].length > 0) out.add(r["team_id"])
    }
    for (const r of ownerRows) {
      if (typeof r["team_id"] === "string" && r["team_id"].length > 0) out.add(r["team_id"])
    }
    return [...out]
  })

export const listTeamMemberAccountIds = (
  db: DbApi,
  teamId: string
): Effect.Effect<ReadonlyArray<string>, DbError> =>
  Effect.gen(function* () {
    const cleanTeamId = teamId.trim()
    if (cleanTeamId.length === 0) return []
    const q = db.quoteIdent
    const rows = yield* db.query<Record<string, unknown>>(
      `SELECT DISTINCT ${q("account_id")} FROM ${q("team_members")} WHERE ${q("team_id")} = ?`,
      [cleanTeamId]
    )
    const out = new Set<string>()
    for (const r of rows) {
      if (typeof r["account_id"] === "string" && r["account_id"].length > 0) out.add(r["account_id"])
    }
    return [...out]
  })

const buildMemoryBlobRegistryForDb = (db: DbApi): Effect.Effect<BlobRegistryApi> =>
  makeBlobRegistryService.pipe(
    Effect.provide(Storage.memoryDiskLayer()),
    Effect.provideService(Db, db)
  )

/**
 * Creates a synchronous `{ db, blobRegistry }` pair backed by an isolated `sqlite://:memory:`
 * Effuse `Db` + `WEB_MIGRATIONS` + `Storage.memoryDiskLayer()` initialized lazily on first
 * Effect execution with zero `Effect.run*` calls and zero in-memory `Map` duplicates.
 */
export const createLazyMemoryEffuseDeps = (): {
  readonly db: DbApi
  readonly blobRegistry: BlobRegistryApi
} => {
  type InitValue = { readonly db: DbApi; readonly blobRegistry: BlobRegistryApi }
  let state:
    | { readonly tag: "uninit" }
    | { readonly tag: "init"; readonly done: Deferred.Deferred<InitValue, DbError> }
    | { readonly tag: "ready"; readonly value: InitValue } = { tag: "uninit" }

  const initOnce: Effect.Effect<InitValue, DbError> = Effect.gen(function* () {
    const built = yield* makeDbService({
      dialect: "sqlite",
      writeUrl: ":memory:",
      maxConnections: 1
    })
    yield* Migrations.run(WEB_MIGRATIONS).pipe(
      Effect.provideService(Db, built.api),
      Effect.mapError(
        (cause) =>
          new DbError({
            code: "query_error",
            dialect: "sqlite",
            message: `Failed running WEB_MIGRATIONS on :memory: SQLite: ${String(cause)}`,
            cause
          })
      )
    )
    const blobRegistry = yield* buildMemoryBlobRegistryForDb(built.api)
    return { db: built.api, blobRegistry }
  })

  const ensureReady: Effect.Effect<InitValue, DbError> = Effect.gen(function* () {
    if (state.tag === "ready") return state.value
    if (state.tag === "init") return yield* Deferred.await(state.done)
    const done = yield* Deferred.make<InitValue, DbError>()
    state = { tag: "init", done }
    return yield* initOnce.pipe(
      Effect.onExit((exit) => {
        if (exit._tag === "Success") {
          state = { tag: "ready", value: exit.value }
        } else {
          state = { tag: "uninit" }
        }
        return Deferred.done(done, exit)
      })
    )
  })

  const dbProxy: DbApi = {
    dialect: "sqlite",
    query: (sql, params, options) =>
      Effect.flatMap(ensureReady, (r) => r.db.query(sql, params, options)),
    exec: (sql, params, options) =>
      Effect.flatMap(ensureReady, (r) => r.db.exec(sql, params, options)),
    transaction: (effect, options) =>
      Effect.flatMap(ensureReady, (r) => r.db.transaction(effect, options)),
    observeTransaction: (observer) =>
      Effect.flatMap(ensureReady.pipe(Effect.orDie), (r) => r.db.observeTransaction(observer)),
    withWriter: (effect) =>
      Effect.flatMap(ensureReady.pipe(Effect.orDie), (r) => r.db.withWriter(effect)),
    withCursor: (sql, params, use) =>
      Effect.flatMap(ensureReady, (r) => r.db.withCursor(sql, params, use)),
    quoteIdent: (identifier) => quoteIdentifierForDialect("sqlite", identifier),
    markStickyWriter: () =>
      Effect.flatMap(ensureReady.pipe(Effect.orDie), (r) => r.db.markStickyWriter()),
    stats: () =>
      state.tag === "ready"
        ? state.value.db.stats()
        : {
            writerQueries: 0,
            readerQueries: 0,
            idlePings: 0,
            lostConnectionRetries: 0,
            conflictRetries: 0,
            passwordProviderCalls: 0,
            sqliteBeginImmediateCount: 0
          },
    inspectPool: () =>
      state.tag === "ready"
        ? state.value.db.inspectPool()
        : {
            activeWriters: 0,
            activeReaders: 0,
            idleWriters: 0,
            idleReaders: 0,
            maxConnections: 1,
            writerBackendPids: []
          },
    failNextCommitWithUnknownOnceForTest: () => {
      if (state.tag === "ready") state.value.db.failNextCommitWithUnknownOnceForTest()
    },
    severNextQueryOnceForTest: () => {
      if (state.tag === "ready") state.value.db.severNextQueryOnceForTest()
    }
  }

  const blobProxy: BlobRegistryApi = {
    putBlob: (input) => Effect.flatMap(ensureReady, (r) => r.blobRegistry.putBlob(input)),
    getBlobMetadata: (blobId) =>
      Effect.flatMap(ensureReady, (r) => r.blobRegistry.getBlobMetadata(blobId)),
    getBlobBytes: (blobId) =>
      Effect.flatMap(ensureReady, (r) => r.blobRegistry.getBlobBytes(blobId)),
    getBlobTemporaryUrl: (blobId, options) =>
      Effect.flatMap(ensureReady, (r) => r.blobRegistry.getBlobTemporaryUrl(blobId, options)),
    deleteBlob: (blobId) =>
      Effect.flatMap(ensureReady, (r) => r.blobRegistry.deleteBlob(blobId))
  }

  return { db: dbProxy, blobRegistry: blobProxy }
}

export const isPersistentDbRequiredByEnv = (
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean => {
  const appEnv = (env["APP_ENV"] ?? env["OA_ENV"] ?? "").trim().toLowerCase()
  return appEnv === "production" || appEnv === "staging"
}

export const isMemoryDatabaseUrl = (rawUrl: string): boolean => {
  const lower = rawUrl.trim().toLowerCase()
  return lower.length === 0 || lower === ":memory:" || lower === "sqlite://:memory:" || lower === "sqlite::memory:"
}

/**
 * Resolves `Db`, `BlobRegistryService`, and optional `LiveQueryInvalidator` for `<Service>.layerFromEnv`:
 *   1. Uses `Db` from Effect context if present (`mode: "effuse"`).
 *   2. Otherwise inspects `DATABASE_URL ?? OA_DATABASE_URL`:
 *      - Fails closed when `APP_ENV` (or `OA_ENV`) is `production`/`staging` without a persistent DB URL.
 *      - Connects + runs `WEB_MIGRATIONS` when a persistent URL is configured (`mode: "effuse"`).
 *      - Uses an isolated lazy `:memory:` SQLite `Db` in local/test (`mode: "memory"`).
 */
export const resolveEffuseDbFromEnvOrContext = (
  env: Readonly<Record<string, string | undefined>> = process.env
): Effect.Effect<ResolvedEffuseEnvDeps> =>
  Effect.gen(function* () {
    const ctxDb = yield* Effect.serviceOption(Db)
    const ctxBlob = yield* Effect.serviceOption(BlobRegistryService)
    const ctxInvalidator = yield* Effect.serviceOption(LiveQueryInvalidator)
    const liveQueryInvalidator = Option.isSome(ctxInvalidator) ? ctxInvalidator.value : undefined

    if (Option.isSome(ctxDb)) {
      const db = ctxDb.value
      const blobRegistry = Option.isSome(ctxBlob)
        ? ctxBlob.value
        : yield* buildMemoryBlobRegistryForDb(db)
      return {
        db,
        blobRegistry,
        liveQueryInvalidator,
        mode: "effuse" as const
      }
    }

    const rawUrl = (env["DATABASE_URL"] ?? env["OA_DATABASE_URL"] ?? "").trim()
    if (isPersistentDbRequiredByEnv(env) && isMemoryDatabaseUrl(rawUrl)) {
      return yield* Effect.die(
        new DbError({
          code: "invalid_config",
          dialect: "sqlite",
          message:
            "Persistent DATABASE_URL (or OA_DATABASE_URL) is required when APP_ENV is production or staging; refusing to boot with :memory: SQLite."
        })
      )
    }

    if (!isMemoryDatabaseUrl(rawUrl)) {
      const scopeOpt = yield* Effect.serviceOption(Scope.Scope)
      const built = yield* makeDbService({ writeUrl: rawUrl }).pipe(Effect.orDie)
      if (Option.isSome(scopeOpt)) {
        yield* Scope.addFinalizer(scopeOpt.value, built.closeAll)
      }
      yield* Migrations.run(WEB_MIGRATIONS).pipe(
        Effect.provideService(Db, built.api),
        Effect.orDie
      )
      const blobRegistry = Option.isSome(ctxBlob)
        ? ctxBlob.value
        : yield* buildMemoryBlobRegistryForDb(built.api)
      return {
        db: built.api,
        blobRegistry,
        liveQueryInvalidator,
        mode: "effuse" as const
      }
    }

    const lazy = createLazyMemoryEffuseDeps()
    return {
      db: lazy.db,
      blobRegistry: Option.isSome(ctxBlob) ? ctxBlob.value : lazy.blobRegistry,
      liveQueryInvalidator,
      mode: "memory" as const
    }
  })
