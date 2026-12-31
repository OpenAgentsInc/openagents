/**
 * Shared Effuse `Db` + `Storage` + `BlobRegistryService` bootstrap and lazy
 * forward-only migration helpers for Domains `D4..D6` (`#15133`).
 */
import {
  Db,
  type DbApi,
  type DbError,
  makeDbService,
  type MigrationDefinition,
  MigrationError,
  Migrations,
  type SqlDialect,
  Storage,
  type StorageApi
} from "@openagentsinc/server-core/server"
import { Config, ConfigProvider, Duration, Effect, Option, Schema } from "effect"
import {
  type BlobRegistryApi,
  BlobRegistryService,
  makeBlobRegistryService,
  migration0001CoreStorageAndRollups,
  migration0005D4DesktopFleetExec,
  migration0006D5GatewayMeshFleet,
  migration0007D6ExplorerLedger,
  type SqlRowCodecError,
  type TableCatalogEntry,
  upsertDocument
} from "../../db/index.ts"

export const upsertDomainDoc = (
  db: DbApi,
  tableSpec: TableCatalogEntry,
  doc: Readonly<Record<string, unknown>>,
  _opts?: { readonly nowMs?: number | undefined }
): Effect.Effect<string, DbError | SqlRowCodecError> =>
  upsertDocument(tableSpec, doc).pipe(Effect.provideService(Db, db))

const provideMemoryStorageEffect: Effect.Effect<StorageApi> = Effect.gen(function* () {
  return yield* Storage
}).pipe(Effect.provide(Storage.memoryDiskLayer(["private", "publicAssets", "artifacts"])))

export class DomainDbBootError extends Schema.TaggedError<DomainDbBootError>()(
  "DomainDbBootError",
  {
    code: Schema.Literals([
      "missing_database_url_in_production",
      "ephemeral_database_forbidden_in_production",
      "db_init_failed",
      "migration_failed"
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export const D4_MIGRATIONS: ReadonlyArray<MigrationDefinition> = [
  migration0001CoreStorageAndRollups,
  migration0005D4DesktopFleetExec
]

export const D5_MIGRATIONS: ReadonlyArray<MigrationDefinition> = [
  migration0001CoreStorageAndRollups,
  migration0006D5GatewayMeshFleet
]

export const D6_MIGRATIONS: ReadonlyArray<MigrationDefinition> = [
  migration0001CoreStorageAndRollups,
  migration0007D6ExplorerLedger
]

export const D4_D6_MIGRATIONS: ReadonlyArray<MigrationDefinition> = [
  migration0001CoreStorageAndRollups,
  migration0005D4DesktopFleetExec,
  migration0006D5GatewayMeshFleet,
  migration0007D6ExplorerLedger
]

const appliedMigrationsByDb = new WeakMap<DbApi, Set<string>>()

const inferDialectFromUrl = (url: string): SqlDialect => {
  const lower = url.trim().toLowerCase()
  if (lower.startsWith("postgres://") || lower.startsWith("postgresql://")) {
    return "postgres"
  }
  if (lower.startsWith("mysql://")) {
    return "mysql"
  }
  return "sqlite"
}

export const isEphemeralSqliteUrl = (url: string): boolean => {
  const lower = url.trim().toLowerCase()
  return (
    lower.length === 0 ||
    lower === ":memory:" ||
    lower === "sqlite://:memory:" ||
    lower.includes("mode=memory") ||
    lower.startsWith("sqlite:")
  )
}

const isStrictCloudEnv = (appEnv: string): boolean => {
  const clean = appEnv.trim().toLowerCase()
  return clean === "production" || clean === "staging"
}

/**
 * Idempotently runs the required forward-only domain migrations on `db` at most
 * once per `(DbApi, migrationId)`, retrying briefly if a peer replica holds the
 * PostgreSQL advisory migration lock.
 */
export const ensureDomainMigrations = (
  db: DbApi,
  migrations: ReadonlyArray<MigrationDefinition>
): Effect.Effect<void, DomainDbBootError> =>
  Effect.gen(function* () {
    let applied = appliedMigrationsByDb.get(db)
    if (!applied) {
      applied = new Set<string>()
      appliedMigrationsByDb.set(db, applied)
    }
    const missing = migrations.filter((m) => !applied.has(m.id))
    if (missing.length === 0) {
      return
    }

    const runOnce = Migrations.run(migrations, { env: "development" }).pipe(
      Effect.provideService(Db, db)
    )

    let attempt = 0
    while (true) {
      const outcome = yield* runOnce.pipe(
        Effect.map(() => ({ ok: true as const })),
        Effect.catch((err: DbError | MigrationError) =>
          Effect.succeed({ ok: false as const, err })
        )
      )
      if (outcome.ok) {
        for (const m of migrations) {
          applied.add(m.id)
        }
        return
      }
      if (
        outcome.err instanceof MigrationError &&
        outcome.err.code === "lock_busy" &&
        attempt < 40
      ) {
        attempt += 1
        yield* Effect.sleep(Duration.millis(15))
        continue
      }
      return yield* new DomainDbBootError({
        code: "migration_failed",
        message: `Failed applying domain migrations (${migrations.map((m) => m.id).join(", ")}): ${outcome.err.message}`,
        cause: outcome.err
      })
    }
  })

export interface DomainDbBundle {
  readonly db: DbApi
  readonly storage: StorageApi
  readonly blobRegistry: BlobRegistryApi
  readonly closeAll: Effect.Effect<void>
}

/**
 * Creates a fresh isolated `sqlite://:memory:` `DbApi` + memory `Storage` +
 * `BlobRegistryApi` inside Effect with migrations applied. Zero `Effect.run*`.
 */
export const createIsolatedMemoryDbBundleEffect = (
  migrations: ReadonlyArray<MigrationDefinition>
): Effect.Effect<DomainDbBundle, DomainDbBootError> =>
  Effect.gen(function* () {
    const built = yield* makeDbService({
      dialect: "sqlite",
      writeUrl: "sqlite://:memory:"
    })
    yield* ensureDomainMigrations(built.api, migrations)
    const storage = yield* provideMemoryStorageEffect
    const blobRegistry = yield* makeBlobRegistryService.pipe(
      Effect.provideService(Db, built.api),
      Effect.provideService(Storage, storage)
    )
    return {
      db: built.api,
      storage,
      blobRegistry,
      closeAll: built.closeAll
    }
  })

const readConfigString = (key: string): Effect.Effect<string> =>
  Effect.suspend(() =>
    Config.withDefault(Config.String(key), "").parse(ConfigProvider.fromEnv())
  ).pipe(Effect.orElseSucceed(() => ""))

/**
 * Resolves `Db` + `BlobRegistryService` from the current Effect context when provided,
 * or boots from `DATABASE_URL ?? OA_DATABASE_URL` (failing closed in `production` /
 * `staging` when no persistent PostgreSQL/MySQL URL is configured).
 */
export const resolveDomainDbFromEnv = (
  migrations: ReadonlyArray<MigrationDefinition>,
  envOverride?: Readonly<Record<string, string | undefined>>
): Effect.Effect<
  {
    readonly db: DbApi
    readonly blobRegistry: BlobRegistryApi
    readonly mode: "effuse" | "memory"
  },
  DomainDbBootError
> =>
  Effect.gen(function* () {
    const existingDbOpt = yield* Effect.serviceOption(Db)
    if (Option.isSome(existingDbOpt)) {
      const db = existingDbOpt.value
      yield* ensureDomainMigrations(db, migrations)
      const existingBlobOpt = yield* Effect.serviceOption(BlobRegistryService)
      if (Option.isSome(existingBlobOpt)) {
        return { db, blobRegistry: existingBlobOpt.value, mode: "effuse" as const }
      }
      const existingStorageOpt = yield* Effect.serviceOption(Storage)
      const storage = Option.isSome(existingStorageOpt)
        ? existingStorageOpt.value
        : yield* provideMemoryStorageEffect
      const blobRegistry = yield* makeBlobRegistryService.pipe(
        Effect.provideService(Db, db),
        Effect.provideService(Storage, storage)
      )
      return { db, blobRegistry, mode: "effuse" as const }
    }

    const appEnv =
      (envOverride?.["APP_ENV"] ??
        envOverride?.["OA_APP_ENV"] ??
        (yield* readConfigString("APP_ENV"))) ||
      (yield* readConfigString("OA_APP_ENV"))
    const dbUrl = (
      envOverride?.["DATABASE_URL"] ??
      envOverride?.["OA_DATABASE_URL"] ??
      ((yield* readConfigString("DATABASE_URL")) || (yield* readConfigString("OA_DATABASE_URL")))
    ).trim()

    if (isStrictCloudEnv(appEnv)) {
      if (dbUrl.length === 0) {
        return yield* new DomainDbBootError({
          code: "missing_database_url_in_production",
          message: `DATABASE_URL (or OA_DATABASE_URL) is required when APP_ENV=${appEnv}.`
        })
      }
      if (isEphemeralSqliteUrl(dbUrl)) {
        return yield* new DomainDbBootError({
          code: "ephemeral_database_forbidden_in_production",
          message: `Ephemeral SQLite DATABASE_URL ("${dbUrl}") is forbidden when APP_ENV=${appEnv}.`
        })
      }
    }

    if (dbUrl.length > 0 && !dbUrl.includes(":memory:")) {
      const dialect = inferDialectFromUrl(dbUrl)
      const built = yield* makeDbService({
        dialect,
        writeUrl: dbUrl
      })
      yield* ensureDomainMigrations(built.api, migrations)
      const existingStorageOpt = yield* Effect.serviceOption(Storage)
      const storage = Option.isSome(existingStorageOpt)
        ? existingStorageOpt.value
        : yield* provideMemoryStorageEffect
      const blobRegistry = yield* makeBlobRegistryService.pipe(
        Effect.provideService(Db, built.api),
        Effect.provideService(Storage, storage)
      )
      return { db: built.api, blobRegistry, mode: "effuse" as const }
    }

    const mem = yield* createIsolatedMemoryDbBundleEffect(migrations)
    return { db: mem.db, blobRegistry: mem.blobRegistry, mode: "memory" as const }
  })

export const sqlBoolParam = (db: DbApi, value: boolean): boolean | number =>
  db.dialect === "sqlite" ? (value ? 1 : 0) : value

export const decodeSqlBool = (raw: unknown): boolean =>
  raw === true || raw === 1 || raw === 1n || raw === "1" || raw === "t" || raw === "true"

export const decodeSqlInt = (raw: unknown, fallback = 0): number => {
  if (typeof raw === "number" && Number.isFinite(raw)) return Math.trunc(raw)
  if (typeof raw === "bigint") return Number(raw)
  if (typeof raw === "string" && raw.trim().length > 0) {
    const n = Number(raw.trim())
    if (Number.isFinite(n)) return Math.trunc(n)
  }
  return fallback
}

export const decodeSqlNullableInt = (raw: unknown): number | null => {
  if (raw === null || raw === undefined) return null
  return decodeSqlInt(raw, 0)
}

export const decodeSqlFloat = (raw: unknown, fallback = 0): number => {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw
  if (typeof raw === "bigint") return Number(raw)
  if (typeof raw === "string" && raw.trim().length > 0) {
    const n = Number(raw.trim())
    if (Number.isFinite(n)) return n
  }
  return fallback
}
