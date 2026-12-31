/**
 * Domain D1 Effuse Database Runtime & Reactive Topic Invalidation Helpers.
 */
import {
  Db,
  type DbApi,
  DbError,
  inferDialectFromUrl,
  type LiveQueryInvalidatorApi,
  makeDbService,
  Migrations,
  quoteIdentifierForDialect
} from "@openagentsinc/server-core/server"
import { Config, Effect, Exit, Option, Schema } from "effect"
import { WEB_MIGRATIONS } from "../../db/migrations/index.ts"
import { decodeRowFromSql } from "../../db/sqlCodec.ts"
import type { TableCatalogEntry } from "../../db/tableTypes.ts"

export class D1DatabaseConfigError extends Schema.TaggedError<D1DatabaseConfigError>()(
  "D1DatabaseConfigError",
  {
    appEnv: Schema.String,
    message: Schema.String
  }
) {}

export interface ResolvedD1DbRuntime {
  readonly db: DbApi
  readonly mode: "effuse_db" | "memory"
  readonly isPersistent: boolean
}

export function decodeCatalogRow<Doc>(
  tableSpec: TableCatalogEntry,
  sqlRow: Readonly<Record<string, unknown>>
): Doc {
  return decodeRowFromSql(tableSpec, sqlRow) as unknown as Doc
}

const normalizeOptionalConfig = (opt: Option.Option<string>): string =>
  Option.isSome(opt) ? opt.value.trim() : ""

export const readD1EnvConfigEffect = Effect.gen(function* () {
  const databaseUrlOpt = yield* Config.option(Config.String("DATABASE_URL"))
  const oaDatabaseUrlOpt = yield* Config.option(Config.String("OA_DATABASE_URL"))
  const appEnvOpt = yield* Config.option(Config.String("APP_ENV"))
  const vercelEnvOpt = yield* Config.option(Config.String("VERCEL_ENV"))
  const kServiceOpt = yield* Config.option(Config.String("K_SERVICE"))
  const oaEnforceCreditsOpt = yield* Config.option(Config.String("OA_ENFORCE_CREDITS"))
  const oaStarterMaxClaimsOpt = yield* Config.option(Config.String("OA_STARTER_MAX_CLAIMS"))

  const databaseUrl =
    normalizeOptionalConfig(databaseUrlOpt) || normalizeOptionalConfig(oaDatabaseUrlOpt)
  const rawAppEnv = normalizeOptionalConfig(appEnvOpt).toLowerCase()
  const rawVercelEnv = normalizeOptionalConfig(vercelEnvOpt).toLowerCase()
  const rawKService = normalizeOptionalConfig(kServiceOpt)

  const effectiveEnv =
    rawAppEnv.length > 0
      ? rawAppEnv
      : rawVercelEnv === "production" || rawKService.length > 0
        ? "production"
        : rawVercelEnv === "preview"
          ? "staging"
          : "development"

  return {
    databaseUrl,
    effectiveEnv,
    oaEnforceCredits: normalizeOptionalConfig(oaEnforceCreditsOpt).toLowerCase(),
    oaStarterMaxClaims: normalizeOptionalConfig(oaStarterMaxClaimsOpt)
  }
})

export const isStrictPersistentEnv = (effectiveEnv: string): boolean =>
  effectiveEnv === "production" || effectiveEnv === "staging"

export const resolveD1DbRuntimeFromEnv: Effect.Effect<
  ResolvedD1DbRuntime,
  D1DatabaseConfigError
> = Effect.gen(function* () {
  const ambientDb = yield* Effect.serviceOption(Db)
  const cfg = yield* readD1EnvConfigEffect.pipe(
    Effect.orElseSucceed(() => ({
      databaseUrl: "",
      effectiveEnv: "development",
      oaEnforceCredits: "",
      oaStarterMaxClaims: ""
    }))
  )

  if (Option.isSome(ambientDb)) {
    const db = ambientDb.value
    if (isStrictPersistentEnv(cfg.effectiveEnv) && db.dialect === "sqlite") {
      return yield* new D1DatabaseConfigError({
        appEnv: cfg.effectiveEnv,
        message: `Refusing to run Domain D1 stores on SQLite in APP_ENV=${cfg.effectiveEnv}; configure a persistent PostgreSQL DATABASE_URL.`
      })
    }
    return {
      db,
      mode: db.dialect === "sqlite" ? ("memory" as const) : ("effuse_db" as const),
      isPersistent: db.dialect !== "sqlite"
    }
  }

  if (isStrictPersistentEnv(cfg.effectiveEnv)) {
    if (cfg.databaseUrl.length === 0) {
      return yield* new D1DatabaseConfigError({
        appEnv: cfg.effectiveEnv,
        message: `DATABASE_URL (or OA_DATABASE_URL) is required in APP_ENV=${cfg.effectiveEnv}; refusing silent in-memory fallback.`
      })
    }
    if (inferDialectFromUrl(cfg.databaseUrl) === "sqlite") {
      return yield* new D1DatabaseConfigError({
        appEnv: cfg.effectiveEnv,
        message: `SQLite DATABASE_URL is forbidden in APP_ENV=${cfg.effectiveEnv}; configure PostgreSQL 17.`
      })
    }
  }

  if (cfg.databaseUrl.length > 0) {
    const dialect = inferDialectFromUrl(cfg.databaseUrl)
    const svc = yield* makeDbService({
      dialect,
      writeUrl: cfg.databaseUrl
    })
    const isSqliteMem =
      dialect === "sqlite" &&
      (cfg.databaseUrl === ":memory:" ||
        cfg.databaseUrl === "sqlite::memory:" ||
        cfg.databaseUrl === "sqlite://:memory:")
    if (isSqliteMem || !isStrictPersistentEnv(cfg.effectiveEnv)) {
      yield* Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(
        Effect.provideService(Db, svc.api),
        Effect.catchTag("MigrationError", (err) =>
          err.code === "lock_busy"
            ? Effect.void
            : Effect.die(new Error(`D1 migration failed: ${err.message}`))
        ),
        Effect.catchTag("DbError", (err) =>
          Effect.die(new Error(`D1 migration DB error: ${err.message}`))
        )
      )
    }
    return {
      db: svc.api,
      mode: isSqliteMem ? ("memory" as const) : ("effuse_db" as const),
      isPersistent: !isSqliteMem
    }
  }

  const db = makeLazySqliteMemoryDb()
  return {
    db,
    mode: "memory",
    isPersistent: false
  }
})

type LazyDbState =
  | { readonly tag: "uninitialized" }
  | {
      readonly tag: "initializing"
      readonly waiters: Array<(exit: Exit.Exit<DbApi, DbError>) => void>
    }
  | { readonly tag: "ready"; readonly db: DbApi }

export function makeLazySqliteMemoryDb(
  onReady?: ((db: DbApi) => Effect.Effect<void, DbError>) | undefined
): DbApi {
  let state: LazyDbState = { tag: "uninitialized" }
  let pendingFailCommit = false
  let pendingSeverQuery = false

  const ensureReady: Effect.Effect<DbApi, DbError> = Effect.suspend(() => {
    if (state.tag === "ready") {
      return Effect.succeed(state.db)
    }
    if (state.tag === "initializing") {
      const waiters = state.waiters
      return Effect.callback<DbApi, DbError>((resume) => {
        waiters.push((exit) => resume(exit))
      })
    }

    const waiters: Array<(exit: Exit.Exit<DbApi, DbError>) => void> = []
    state = { tag: "initializing", waiters }

    const boot = Effect.gen(function* () {
      const svc = yield* makeDbService({
        dialect: "sqlite",
        writeUrl: "sqlite://:memory:"
      })
      yield* Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(
        Effect.provideService(Db, svc.api),
        Effect.mapError(
          (err) =>
            err instanceof DbError
              ? err
              : new DbError({
                  code: "query_error",
                  dialect: "sqlite",
                  message: `Memory SQLite migration failed: ${err.message}`,
                  cause: err
                })
        )
      )
      if (onReady !== undefined) {
        yield* onReady(svc.api)
      }
      if (pendingFailCommit) {
        pendingFailCommit = false
        svc.api.failNextCommitWithUnknownOnceForTest()
      }
      if (pendingSeverQuery) {
        pendingSeverQuery = false
        svc.api.severNextQueryOnceForTest()
      }
      return svc.api
    })

    return Effect.exit(boot).pipe(
      Effect.flatMap((exit) => {
        if (Exit.isSuccess(exit)) {
          state = { tag: "ready", db: exit.value }
          for (const w of waiters) w(exit)
          return Effect.succeed(exit.value)
        }
        state = { tag: "uninitialized" }
        for (const w of waiters) w(exit)
        return Effect.failCause(exit.cause)
      })
    )
  })

  return {
    dialect: "sqlite",
    quoteIdent: (identifier: string) => quoteIdentifierForDialect("sqlite", identifier),
    query: (sql, params, options) =>
      ensureReady.pipe(Effect.flatMap((db) => db.query(sql, params, options))),
    exec: (sql, params, options) =>
      ensureReady.pipe(Effect.flatMap((db) => db.exec(sql, params, options))),
    transaction: (effect, options) =>
      ensureReady.pipe(Effect.flatMap((db) => db.transaction(effect, options))),
    observeTransaction: (observer) =>
      ensureReady.pipe(
        Effect.orDie,
        Effect.flatMap((db) => db.observeTransaction(observer))
      ),
    withWriter: (effect) =>
      ensureReady.pipe(
        Effect.orDie,
        Effect.flatMap((db) => db.withWriter(effect))
      ),
    withCursor: (sql, params, use) =>
      ensureReady.pipe(Effect.flatMap((db) => db.withCursor(sql, params, use))),
    markStickyWriter: () =>
      ensureReady.pipe(
        Effect.orDie,
        Effect.flatMap((db) => db.markStickyWriter())
      ),
    stats: () =>
      state.tag === "ready"
        ? state.db.stats()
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
        ? state.db.inspectPool()
        : {
            activeWriters: 0,
            activeReaders: 0,
            idleWriters: 0,
            idleReaders: 0,
            maxConnections: 1,
            writerBackendPids: []
          },
    failNextCommitWithUnknownOnceForTest: () => {
      if (state.tag === "ready") state.db.failNextCommitWithUnknownOnceForTest()
      else pendingFailCommit = true
    },
    severNextQueryOnceForTest: () => {
      if (state.tag === "ready") state.db.severNextQueryOnceForTest()
      else pendingSeverQuery = true
    }
  }
}

export function scheduleAfterCommitInvalidation(
  db: DbApi,
  invalidator: LiveQueryInvalidatorApi | undefined,
  topics: ReadonlyArray<string>
): Effect.Effect<void> {
  if (!invalidator || topics.length === 0) return Effect.void
  const deduped = Array.from(new Set(topics.map((t) => t.trim()).filter((t) => t.length > 0)))
  if (deduped.length === 0) return Effect.void
  return db.observeTransaction((outcome) =>
    outcome === "committed"
      ? Effect.ignore(invalidator.invalidateTopics(deduped))
      : Effect.void
  )
}

export const d1Topics = {
  accountMe: (accountId: string): string => `account:me:${accountId}`,
  accountCredits: (accountId: string): string => `account:credits:${accountId}`,
  teamsForAccount: (accountId: string): string => `teams:account:${accountId}`,
  team: (teamId: string): string => `team:${teamId}`,
  publicProject: (teamSlug: string, projectSlug: string): string =>
    `publicProject:${teamSlug.toLowerCase()}:${projectSlug.toLowerCase()}`,
  publicProjectsAll: "publicProjects:all"
} as const
