/**
 * Shared Effuse SQL Runtime, Ambient Service Resolution, Lazy `:memory:` Isolation,
 * and Dual-Dialect Catalog Row Helpers for Domains D2 & D3 (`#15132`).
 */
import {
  Broadcast,
  type BroadcastHub,
  createLiveQueryInvalidator,
  Db,
  type DbApi,
  type DbConfig,
  DbError,
  inferDialectFromUrl,
  LiveQueryInvalidator,
  type LiveQueryInvalidatorApi,
  makeDbService,
  type MigrationError,
  Migrations,
  Storage,
  type StorageApi,
  type StorageError
} from "@openagentsinc/server-core/server"
import { Config, ConfigProvider, Effect, Layer, ManagedRuntime, Option, Schema } from "effect"
import {
  type BlobRegistryApi,
  BlobRegistryError,
  BlobRegistryService,
  buildBatchedUpsertRowsSql,
  buildUpsertRowSql,
  decodeRowFromSql,
  encodeRowForSql,
  makeBlobRegistryService,
  SqlRowCodecError,
  type TableCatalogEntry,
  WEB_MIGRATIONS
} from "../../db/index.ts"

export class D2D3ConfigError extends Schema.TaggedError<D2D3ConfigError>()(
  "D2D3ConfigError",
  {
    code: Schema.Literals(["missing_persistent_database_url", "invalid_database_url"]),
    status: Schema.Int,
    message: Schema.String
  }
) {}

export interface EffuseDbDeps {
  readonly db: DbApi
  readonly blobRegistry: BlobRegistryApi
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
  readonly broadcastHub?: BroadcastHub | undefined
  readonly isEphemeralMemory?: boolean | undefined
}

export interface BootedEffuseDeps extends EffuseDbDeps {
  readonly storage: StorageApi
  readonly closeAll: Effect.Effect<void>
}

export function isMemorySqliteUrl(url: string): boolean {
  const trimmed = url.trim().toLowerCase()
  return (
    trimmed.length === 0 ||
    trimmed === ":memory:" ||
    trimmed === "sqlite::memory:" ||
    trimmed === "sqlite://:memory:" ||
    trimmed.includes("mode=memory")
  )
}

export const resolveEffuseDbConfigFromEnv = (
  envOverride?: Readonly<Record<string, string | undefined>> | undefined
): Effect.Effect<
  { readonly dbConfig: DbConfig; readonly isMemorySqlite: boolean },
  D2D3ConfigError
> =>
  Effect.gen(function* () {
    const provider =
      envOverride !== undefined
        ? ConfigProvider.fromUnknown(envOverride)
        : ConfigProvider.fromEnv()

    const readString = (name: string): Effect.Effect<string> =>
      Config.withDefault(Config.String(name), "")
        .parse(provider)
        .pipe(Effect.orElseSucceed(() => ""))

    const primaryUrl = (yield* readString("DATABASE_URL")).trim()
    const fallbackUrl = (yield* readString("OA_DATABASE_URL")).trim()
    const appEnv = (yield* readString("APP_ENV")).trim().toLowerCase()

    const configuredUrl = primaryUrl.length > 0 ? primaryUrl : fallbackUrl
    const requiresPersistentDb = appEnv === "production" || appEnv === "staging"

    if (requiresPersistentDb && (configuredUrl.length === 0 || isMemorySqliteUrl(configuredUrl))) {
      return yield* new D2D3ConfigError({
        code: "missing_persistent_database_url",
        status: 503,
        message: `Refusing to boot D2/D3 store in APP_ENV=${appEnv} without a persistent DATABASE_URL or OA_DATABASE_URL.`
      })
    }

    const resolvedUrl = configuredUrl.length > 0 ? configuredUrl : "sqlite://:memory:"
    const isMemory = isMemorySqliteUrl(resolvedUrl)
    return {
      dbConfig: {
        dialect: inferDialectFromUrl(resolvedUrl),
        writeUrl: resolvedUrl
      },
      isMemorySqlite: isMemory
    }
  })

const buildMemoryStorageService = (): StorageApi => {
  const layer = Storage.memoryDiskLayer(["private", "publicAssets", "artifacts"])
  const rt = ManagedRuntime.make(layer)
  const memoryDiskCache = new Map<string, ReturnType<StorageApi["disk"]>>()
  const resolveDisk = (name?: string) => {
    const key = name ?? "private"
    const existing = memoryDiskCache.get(key)
    if (existing) return existing
    let resolved!: ReturnType<StorageApi["disk"]>
    // Storage.memoryDiskLayer is purely synchronous (`Layer.sync`)
    void rt.runPromise(
      Effect.map(Storage, (svc) => {
        resolved = svc.disk(name)
      })
    )
    if (resolved) {
      memoryDiskCache.set(key, resolved)
      return resolved
    }
    throw new BlobRegistryError({
      code: "invalid_input",
      message: `Failed to initialize in-memory storage disk "${key}".`
    })
  }
  return {
    disk: resolveDisk,
    putFile: (prefix, file, options) => resolveDisk().putFile(prefix, file, options),
    openInRoot: (rootDir, rel) =>
      Effect.flatMap(Storage, (s) => s.openInRoot(rootDir, rel)).pipe(
        Effect.provide(layer)
      ),
    handleSignedUploadRequest: (disk, req, opts) => disk.handleSignedUploadRequest(req, opts)
  }
}

export const makeBlobRegistryFromDbAndStorage = (
  db: DbApi,
  storage?: StorageApi | undefined
): Effect.Effect<BlobRegistryApi> => {
  const storageLayer =
    storage !== undefined
      ? Layer.succeed(Storage, Storage.of(storage))
      : Storage.memoryDiskLayer(["private", "publicAssets", "artifacts"])
  return makeBlobRegistryService.pipe(
    Effect.provide(Layer.mergeAll(Layer.succeed(Db, Db.of(db)), storageLayer))
  )
}

export const bootMigratedEffuseDeps = (
  config: DbConfig
): Effect.Effect<BootedEffuseDeps, DbError | StorageError | MigrationError> =>
  Effect.gen(function* () {
    const builtDb = yield* makeDbService(config)
    const dbLayer = Layer.succeed(Db, Db.of(builtDb.api))
    const storageLayer = Storage.memoryDiskLayer(["private", "publicAssets", "artifacts"])
    const combinedLayer = Layer.mergeAll(dbLayer, storageLayer)

    const booted = yield* Effect.gen(function* () {
      yield* Migrations.run(WEB_MIGRATIONS, { env: "development" })
      const storage = yield* Storage
      const blobRegistry = yield* makeBlobRegistryService
      return { storage, blobRegistry }
    }).pipe(Effect.provide(combinedLayer))

    return {
      db: builtDb.api,
      storage: booted.storage,
      blobRegistry: booted.blobRegistry,
      isEphemeralMemory: isMemorySqliteUrl(config.writeUrl),
      closeAll: builtDb.closeAll
    }
  })

export interface LazyIsolatedEffuseHandle {
  readonly getDeps: () => Effect.Effect<
    EffuseDbDeps,
    DbError | StorageError | MigrationError
  >
  readonly close: () => Effect.Effect<void>
}

/**
 * Creates a concurrency-safe, lazily booted isolated `sqlite://:memory:` `Db` + `Storage` +
 * `BlobRegistryService` per `makeMemory()` call. Zero duplicate `Map` state machines!
 */
export function createLazyIsolatedEffuseDeps(): LazyIsolatedEffuseHandle {
  const bootRuntime = ManagedRuntime.make(Layer.empty)
  let inflight: Promise<BootedEffuseDeps> | null = null
  let bootedSync: BootedEffuseDeps | null = null

  const getDeps: LazyIsolatedEffuseHandle["getDeps"] = () => {
    if (bootedSync !== null) {
      return Effect.succeed(bootedSync)
    }
    return Effect.tryPromise({
      try: () => {
        if (inflight === null) {
          inflight = bootRuntime
            .runPromise(
              bootMigratedEffuseDeps({
                dialect: "sqlite",
                writeUrl: "sqlite://:memory:"
              })
            )
            .then((res) => {
              bootedSync = res
              return res
            })
            .catch((err) => {
              inflight = null
              throw err
            })
        }
        return inflight
      },
      catch: (cause) =>
        cause instanceof DbError
          ? cause
          : new DbError({
              code: "connect_failed",
              dialect: "sqlite",
              message: `Failed to initialize isolated SQLite :memory: store: ${cause instanceof Error ? cause.message : String(cause)}`,
              cause
            })
    })
  }

  const close: LazyIsolatedEffuseHandle["close"] = () =>
    Effect.gen(function* () {
      if (bootedSync !== null) {
        const current = bootedSync
        bootedSync = null
        inflight = null
        yield* current.closeAll
      }
      yield* Effect.promise(() => bootRuntime.dispose()).pipe(Effect.ignore)
    })

  return { getDeps, close }
}

/**
 * Resolves Effuse `Db` + `BlobRegistryService` (+ optional `LiveQueryInvalidator` / `Broadcast`)
 * from ambient Effect context first, falling back to `DATABASE_URL ?? OA_DATABASE_URL` (with
 * fail-closed production/staging guard and scoped connection cleanup).
 */
export const acquireAmbientOrEnvEffuseDeps = (
  envOverride?: Readonly<Record<string, string | undefined>> | undefined
) =>
  Effect.gen(function* () {
    const ambientDbOpt = yield* Effect.serviceOption(Db)
    const ambientBlobOpt = yield* Effect.serviceOption(BlobRegistryService)
    const ambientStorageOpt = yield* Effect.serviceOption(Storage)
    const ambientInvalidatorOpt = yield* Effect.serviceOption(LiveQueryInvalidator)
    const ambientBroadcastOpt = yield* Effect.serviceOption(Broadcast)

    const broadcastHub = Option.isSome(ambientBroadcastOpt)
      ? ambientBroadcastOpt.value
      : undefined
    const liveQueryInvalidator = Option.isSome(ambientInvalidatorOpt)
      ? ambientInvalidatorOpt.value
      : broadcastHub !== undefined
        ? createLiveQueryInvalidator(broadcastHub)
        : undefined

    if (Option.isSome(ambientDbOpt)) {
      const db = ambientDbOpt.value
      const blobRegistry = Option.isSome(ambientBlobOpt)
        ? ambientBlobOpt.value
        : yield* makeBlobRegistryFromDbAndStorage(
            db,
            Option.isSome(ambientStorageOpt) ? ambientStorageOpt.value : undefined
          )
      return {
        db,
        blobRegistry,
        liveQueryInvalidator,
        broadcastHub,
        isEphemeralMemory: false
      } satisfies EffuseDbDeps
    }

    const resolvedCfg = yield* resolveEffuseDbConfigFromEnv(envOverride)
    const booted = yield* Effect.acquireRelease(
      bootMigratedEffuseDeps(resolvedCfg.dbConfig),
      (handle) => handle.closeAll
    )
    return {
      db: booted.db,
      blobRegistry: Option.isSome(ambientBlobOpt) ? ambientBlobOpt.value : booted.blobRegistry,
      liveQueryInvalidator,
      broadcastHub,
      isEphemeralMemory: resolvedCfg.isMemorySqlite
    } satisfies EffuseDbDeps
  })

// ---- Dual-Dialect Catalog Row Helpers ----

export const upsertCatalogDoc = <Doc extends Record<string, unknown>>(
  db: DbApi,
  tableSpec: TableCatalogEntry,
  doc: Readonly<Record<string, unknown>>,
  nowMs?: number | undefined
): Effect.Effect<Doc, DbError | SqlRowCodecError> =>
  Effect.gen(function* () {
    const encoded = yield* Effect.try({
      try: () => encodeRowForSql(tableSpec, doc, { dialect: db.dialect, nowMs }),
      catch: (cause) =>
        cause instanceof SqlRowCodecError
          ? cause
          : new SqlRowCodecError({
              code: "invalid_document",
              table: tableSpec.sqlName,
              message: String(cause),
              cause
            })
    })
    const stmt = buildUpsertRowSql(tableSpec, encoded, db.dialect)
    yield* db.exec(stmt.sql, stmt.params, { role: "write" })
    return yield* Effect.try({
      try: () => decodeRowFromSql<Doc>(tableSpec, encoded),
      catch: (cause) =>
        cause instanceof SqlRowCodecError
          ? cause
          : new SqlRowCodecError({
              code: "invalid_document",
              table: tableSpec.sqlName,
              message: String(cause),
              cause
            })
    })
  })

export const upsertCatalogDocsBatch = <Doc extends Record<string, unknown>>(
  db: DbApi,
  tableSpec: TableCatalogEntry,
  docs: ReadonlyArray<Readonly<Record<string, unknown>>>,
  nowMs?: number | undefined
): Effect.Effect<ReadonlyArray<Doc>, DbError | SqlRowCodecError> =>
  Effect.gen(function* () {
    if (docs.length === 0) return []
    const encodedRows: Array<Record<string, unknown>> = []
    for (const doc of docs) {
      const enc = yield* Effect.try({
        try: () => encodeRowForSql(tableSpec, doc, { dialect: db.dialect, nowMs }),
        catch: (cause) =>
          cause instanceof SqlRowCodecError
            ? cause
            : new SqlRowCodecError({
                code: "invalid_document",
                table: tableSpec.sqlName,
                message: String(cause),
                cause
              })
      })
      encodedRows.push(enc)
    }

    const colCount = Math.max(1, tableSpec.columns.length + 3)
    const maxRowsPerStmt = Math.max(1, Math.floor((db.dialect === "sqlite" ? 30_000 : 60_000) / colCount))
    for (let offset = 0; offset < encodedRows.length; offset += maxRowsPerStmt) {
      const slice = encodedRows.slice(offset, offset + maxRowsPerStmt)
      const stmt = buildBatchedUpsertRowsSql(tableSpec, slice, db.dialect)
      yield* db.exec(stmt.sql, stmt.params, { role: "write" })
    }

    return yield* Effect.try({
      try: () => encodedRows.map((enc) => decodeRowFromSql<Doc>(tableSpec, enc)),
      catch: (cause) =>
        cause instanceof SqlRowCodecError
          ? cause
          : new SqlRowCodecError({
              code: "invalid_document",
              table: tableSpec.sqlName,
              message: String(cause),
              cause
            })
    })
  })

export const queryCatalogDocs = <Doc extends Record<string, unknown>>(
  db: DbApi,
  tableSpec: TableCatalogEntry,
  whereAndOrderSql = "",
  params: ReadonlyArray<unknown> = []
): Effect.Effect<ReadonlyArray<Doc>, DbError | SqlRowCodecError> =>
  Effect.gen(function* () {
    const q = db.quoteIdent
    const suffix = whereAndOrderSql.trim().length > 0 ? ` ${whereAndOrderSql.trim()}` : ""
    const rows = yield* db.query<Record<string, unknown>>(
      `SELECT * FROM ${q(tableSpec.sqlName)}${suffix}`,
      params
    )
    return yield* Effect.try({
      try: () => rows.map((row) => decodeRowFromSql<Doc>(tableSpec, row)),
      catch: (cause) =>
        cause instanceof SqlRowCodecError
          ? cause
          : new SqlRowCodecError({
              code: "invalid_document",
              table: tableSpec.sqlName,
              message: String(cause),
              cause
            })
    })
  })

export const queryFirstCatalogDoc = <Doc extends Record<string, unknown>>(
  db: DbApi,
  tableSpec: TableCatalogEntry,
  whereAndOrderSql: string,
  params: ReadonlyArray<unknown> = []
): Effect.Effect<Doc | null, DbError | SqlRowCodecError> =>
  Effect.map(
    queryCatalogDocs<Doc>(db, tableSpec, `${whereAndOrderSql.trim()} LIMIT 1`, params),
    (docs) => docs[0] ?? null
  )

export { buildMemoryStorageService }
