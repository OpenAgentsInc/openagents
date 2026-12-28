/**
 * End-to-End Verification Suite for `#15130` (`EC-M1`):
 *   1. 100% AST parity against all 63 `apps/web/confect/tables/*.ts` files (987 fields, 205 indexes)
 *   2. Forward-only `Migrations.run`, `Migrations.fresh`, & `schema.sql` boot on BOTH `node:sqlite`
 *      (`:memory:`) and real PostgreSQL 17 (`initdb` + `postgres` via `PgWireClient`)
 *   3. Representative Effect Schema row codec round-trips across all 63 tables on SQLite + PostgreSQL 17
 *   4. Deterministic `importConvexExportToEffuse` (directory + `.zip` + CLI subprocess + idempotency +
 *      `--since-ms` delta catch-up + `ON DELETE CASCADE` + `BlobRegistryService` + `verifyCoaxPersistedCompat`)
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import * as fs from "node:fs"
import * as net from "node:net"
import * as os from "node:os"
import * as path from "node:path"
import { fileURLToPath } from "node:url"
import {
  Db,
  Inflector,
  makeDbService,
  Migrations,
  normalizeSqlPlaceholders,
  Storage
} from "@openagentsinc/effuse/server"
import { Duration, Effect, Layer, Option, Result } from "effect"
import ts from "typescript"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { importConvexExportToEffuse as cliImportConvexExport } from "../../scripts/migrate-convex-export-to-effuse.ts"
import {
  ALL_DOMAIN_SQL_INDEXES,
  BlobRegistryLive,
  BlobRegistryService,
  buildUpsertRowSql,
  CORE_INFRA_SQL_INDEXES,
  CORE_INFRA_SQL_TABLES,
  decodeAndValidateRowFromSql,
  importConvexExportToEffuse,
  TABLE_CATALOG,
  TABLE_CATALOG_BY_CONFECT_NAME,
  TOPOLOGICAL_IMPORT_TABLES,
  type TableCatalogEntry,
  validateAndEncodeRowForSql,
  verifyCoaxPersistedCompat,
  WEB_MIGRATIONS
} from "../server/db/index.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(HERE, "../..")
const MONOREPO_ROOT = path.resolve(WEB_ROOT, "../..")
const CONFECT_TABLES_DIR = path.join(WEB_ROOT, "confect/tables")
const SCHEMA_SQL_PATH = path.join(WEB_ROOT, "database/schema/schema.sql")

interface EphemeralPgCluster {
  readonly baseDir: string
  readonly port: number
  readonly adminUrl: string
  readonly createIsolatedDatabase: (dbName: string) => Promise<string>
  readonly stop: () => Promise<void>
}

async function allocateFreeLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close((err) => (err ? reject(err) : resolve(port)))
    })
  })
}

function discoverPostgresBinDirs(): ReadonlyArray<string> {
  const dirs: Array<string> = []
  for (const brewCellar of ["/opt/homebrew/Cellar", "/usr/local/Cellar"]) {
    if (fs.existsSync(brewCellar)) {
      for (const pkg of ["postgresql@17", "postgresql@16", "postgresql"]) {
        const pkgDir = path.join(brewCellar, pkg)
        if (!fs.existsSync(pkgDir)) continue
        for (const ver of fs.readdirSync(pkgDir).sort().reverse()) {
          const binDir = path.join(pkgDir, ver, "bin")
          if (fs.existsSync(path.join(binDir, "initdb"))) {
            dirs.push(binDir)
          }
        }
      }
    }
  }
  for (const sysDir of [
    "/usr/lib/postgresql/17/bin",
    "/usr/lib/postgresql/16/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin"
  ]) {
    if (fs.existsSync(path.join(sysDir, "initdb"))) {
      dirs.push(sysDir)
    }
  }
  return dirs
}

async function startEphemeralPostgres17(): Promise<EphemeralPgCluster | null> {
  const binDirs = discoverPostgresBinDirs()
  if (binDirs.length === 0) {
    return null
  }

  let selectedPostgresBin: string | null = null
  let baseDir = ""
  let dataDir = ""
  let sockDir = ""

  for (const binDir of binDirs) {
    const candidateBase = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ec-m1-pg-"))
    const candidateData = path.join(candidateBase, "data")
    const candidateSock = path.join(candidateBase, "sock")
    fs.mkdirSync(candidateSock, { recursive: true })
    try {
      execFileSync(
        path.join(binDir, "initdb"),
        ["-D", candidateData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"],
        { stdio: "pipe", timeout: 30_000 }
      )
      selectedPostgresBin = path.join(binDir, "postgres")
      baseDir = candidateBase
      dataDir = candidateData
      sockDir = candidateSock
      break
    } catch {
      fs.rmSync(candidateBase, { recursive: true, force: true })
    }
  }

  if (!selectedPostgresBin) {
    return null
  }

  const port = await allocateFreeLoopbackPort()
  const proc: ChildProcess = spawn(
    selectedPostgresBin,
    ["-D", dataDir, "-k", sockDir, "-h", "127.0.0.1", "-p", String(port), "-F"],
    { stdio: ["ignore", "pipe", "pipe"] }
  )

  await new Promise<void>((resolve, reject) => {
    let stderrAcc = ""
    // arch-allow-timer: hard 15s abort guard while waiting for local PostgreSQL 17 socket readiness
    const timeoutId = setTimeout(() => {
      proc.kill("SIGKILL")
      reject(new Error(`PostgreSQL 17 startup timed out: ${stderrAcc}`))
    }, 15_000)

    const onText = (chunk: Buffer) => {
      const s = chunk.toString("utf8")
      stderrAcc += s
      if (s.includes("database system is ready to accept connections")) {
        clearTimeout(timeoutId)
        resolve()
      }
    }
    proc.stdout?.on("data", onText)
    proc.stderr?.on("data", onText)
    proc.once("exit", (code) => {
      clearTimeout(timeoutId)
      reject(new Error(`PostgreSQL 17 exited prematurely (${code}): ${stderrAcc}`))
    })
  })

  const adminUrl = `postgres://postgres@127.0.0.1:${port}/postgres`

  const createIsolatedDatabase = async (dbName: string): Promise<string> => {
    const safeName = dbName.replace(/[^a-z0-9_]/gi, "_").toLowerCase()
    const svc = Effect.runSync(makeDbService({ dialect: "postgres", writeUrl: adminUrl }))
    try {
      await Effect.runPromise(
        svc.api.exec(`DROP DATABASE IF EXISTS "${safeName}"`, [], { role: "write" })
      )
      await Effect.runPromise(
        svc.api.exec(`CREATE DATABASE "${safeName}"`, [], { role: "write" })
      )
    } finally {
      await Effect.runPromise(svc.closeAll)
    }
    return `postgres://postgres@127.0.0.1:${port}/${safeName}`
  }

  const stop = async (): Promise<void> => {
    if (proc.exitCode === null && !proc.killed) {
      await new Promise<void>((resolve) => {
        proc.once("exit", () => resolve())
        proc.kill("SIGINT")
        // arch-allow-timer: hard 5s kill fallback for ephemeral postgres shutdown
        setTimeout(() => {
          if (proc.exitCode === null) proc.kill("SIGKILL")
          resolve()
        }, 5_000)
      })
    }
    fs.rmSync(baseDir, { recursive: true, force: true })
  }

  return { baseDir, port, adminUrl, createIsolatedDatabase, stop }
}

function makeScopedDbLayer(writeUrl: string) {
  return Layer.effect(
    Db,
    Effect.acquireRelease(makeDbService({ writeUrl }), (svc) => svc.closeAll).pipe(
      Effect.map((svc) => svc.api)
    )
  )
}

function extractRepresentativeScalar(
  table: TableCatalogEntry,
  camelName: string,
  kind: string,
  variant: 0 | 1
): unknown {
  const fieldSchema = (table.fieldsSchema.fields as Record<string, { readonly ast?: unknown }>)[
    camelName
  ]

  function unwrapAst(ast: any): any {
    let cur = ast
    while (cur && typeof cur === "object" && cur._tag === "Union" && Array.isArray(cur.types)) {
      const nonUndefinedNull = cur.types.filter(
        (t: any) =>
          !(
            t._tag === "Undefined" ||
            t._tag === "UndefinedKeyword" ||
            t._tag === "Null" ||
            t._tag === "Void" ||
            t._tag === "VoidKeyword" ||
            (t._tag === "Literal" && t.literal === null)
          )
      )
      if (nonUndefinedNull.length === 0) break
      cur = nonUndefinedNull[variant % nonUndefinedNull.length]
    }
    return cur
  }

  function sampleFromAst(ast: any): unknown {
    const core = unwrapAst(ast)
    if (!core) return "val"
    if (core._tag === "Literal") return core.literal
    if (core._tag === "String" || core._tag === "StringKeyword") {
      if (table.sqlName === "conversations" && camelName === "externalId") {
        return `conv_rep_${variant}`
      }
      if (camelName === "conversationId") return `conv_rep_${variant}`
      if (camelName === "accountId") return `acc_rep_${variant}`
      if (camelName === "uploadId") return `upl_rep_${variant}`
      return `${camelName}_${variant}`
    }
    if (core._tag === "Number" || core._tag === "NumberKeyword") {
      if (kind === "float") return variant === 0 ? 142.75 : 0
      if (/Ms$/i.test(camelName) || /At$/i.test(camelName)) return 1_766_900_000_000 + variant * 1_000
      return variant === 0 ? 42 : 0
    }
    if (core._tag === "Boolean" || core._tag === "BooleanKeyword") return variant === 0
    if (core._tag === "Arrays") {
      const elemAst =
        core.rest?.[0]?.type ?? core.rest?.[0] ?? core.elements?.[0]?.type ?? core.elements?.[0]
      return variant === 0 ? [sampleFromAst(elemAst)] : []
    }
    if (core._tag === "Objects" || core._tag === "TypeLiteral") {
      const out: Record<string, unknown> = {}
      for (const prop of core.propertySignatures ?? []) {
        const key = String(prop.name)
        const isOpt = Boolean(prop.isOptional || prop.type?.context?.isOptional)
        if (isOpt && variant === 1) continue
        out[key] = sampleFromAst(prop.type)
      }
      if (Array.isArray(core.indexSignatures) && core.indexSignatures.length > 0) {
        out["ctrl+k"] = sampleFromAst(core.indexSignatures[0].type)
      }
      return out
    }
    if (core._tag === "Unknown" || core._tag === "Any") {
      return variant === 0 ? { nested: "payload", ok: true } : "scalar"
    }
    if (core._tag === "Declaration" || core._tag === "Suspend") {
      return "val"
    }
    return "val"
  }

  return sampleFromAst(fieldSchema?.ast)
}

function buildRepresentativeDocument(
  table: TableCatalogEntry,
  variant: 0 | 1
): Record<string, unknown> {
  const doc: Record<string, unknown> = {
    _id: variant === 0 ? `jd7legacy${table.idPrefix}0001` : `${table.idPrefix}_01940000aabbccddeeff0011`,
    _creationTime: 1_766_900_000_123 + variant * 500
  }

  for (const colSpec of table.columns) {
    if (colSpec.isOptional && variant === 1) {
      continue
    }
    if (colSpec.isNullable && !colSpec.isOptional && variant === 1) {
      doc[colSpec.camelName] = null
      continue
    }
    doc[colSpec.camelName] = extractRepresentativeScalar(
      table,
      colSpec.camelName,
      colSpec.kind,
      variant
    )
  }

  return doc
}

let pgCluster: EphemeralPgCluster | null = null

beforeAll(async () => {
  pgCluster = await startEphemeralPostgres17()
}, 60_000)

afterAll(async () => {
  if (pgCluster) {
    await pgCluster.stop()
    pgCluster = null
  }
}, 30_000)

describe("EC-M1 (#15130): 63-Table Confect -> Effuse SQL Schema, Codec & Importer", () => {
  it("registers 100% of all 63 apps/web/confect/tables/*.ts files, 987 fields, and 205 indexes with <=63-char PG identifiers", () => {
    const filesOnDisk = fs
      .readdirSync(CONFECT_TABLES_DIR)
      .filter((f) => f.endsWith(".ts"))
      .sort()

    expect(filesOnDisk.length).toBe(63)
    expect(TABLE_CATALOG.length).toBe(63)
    expect(ALL_DOMAIN_SQL_INDEXES.length).toBe(205)

    const catalogConfectNames = [...TABLE_CATALOG_BY_CONFECT_NAME.keys()].sort()
    expect(catalogConfectNames).toEqual(filesOnDisk.map((f) => f.replace(/\.ts$/, "")))

    let astFieldTotal = 0
    let astIndexTotal = 0
    const globalSqlIndexNames = new Set<string>()

    for (const file of filesOnDisk) {
      const confectName = file.replace(/\.ts$/, "")
      const catalogEntry = TABLE_CATALOG_BY_CONFECT_NAME.get(confectName)
      expect(catalogEntry, `missing catalog entry for ${confectName}`).toBeDefined()

      const src = fs.readFileSync(path.join(CONFECT_TABLES_DIR, file), "utf8")
      const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true)
      const astFields: Array<{ readonly camelName: string; readonly sqlName: string; readonly expr: string }> = []
      const astIndexes: Array<{ readonly name: string; readonly cols: ReadonlyArray<string> }> = []

      const visit = (node: ts.Node): void => {
        // Visit children first so chained `.index("first", ...).index("second", ...)` preserves source order
        ts.forEachChild(node, visit)

        if (ts.isCallExpression(node)) {
          if (
            ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === "index"
          ) {
            const idxNameNode = node.arguments[0]
            const colsNode = node.arguments[1]
            if (
              idxNameNode &&
              ts.isStringLiteral(idxNameNode) &&
              colsNode &&
              ts.isArrayLiteralExpression(colsNode)
            ) {
              astIndexes.push({
                name: idxNameNode.text,
                cols: colsNode.elements
                  .filter(ts.isStringLiteral)
                  .map((el) => el.text)
              })
            }
          }

          if (
            ts.isPropertyAccessExpression(node.expression) &&
            ts.isIdentifier(node.expression.expression) &&
            node.expression.expression.text === "Schema" &&
            node.expression.name.text === "Struct"
          ) {
            let p: ts.Node | undefined = node.parent
            let isTableRoot = false
            while (p) {
              if (
                ts.isCallExpression(p) &&
                ts.isPropertyAccessExpression(p.expression) &&
                ts.isIdentifier(p.expression.expression) &&
                p.expression.expression.text === "Table"
              ) {
                isTableRoot = true
              }
              if (ts.isVariableDeclaration(p)) {
                isTableRoot = false
                break
              }
              p = p.parent
            }
            const arg0 = node.arguments[0]
            if (isTableRoot && arg0 && ts.isObjectLiteralExpression(arg0)) {
              for (const prop of arg0.properties) {
                if (ts.isPropertyAssignment(prop)) {
                  const camelName = prop.name.getText(sf)
                  astFields.push({
                    camelName,
                    sqlName: Inflector.snakeCase(camelName),
                    expr: prop.initializer.getText(sf).replace(/\s+/g, " ")
                  })
                }
              }
            }
          }
        }
      }
      visit(sf)

      astFieldTotal += astFields.length
      astIndexTotal += astIndexes.length

      expect(
        catalogEntry!.columns.map((c) => ({ camelName: c.camelName, sqlName: c.sqlName })),
        `column mismatch on ${confectName}`
      ).toEqual(astFields.map((f) => ({ camelName: f.camelName, sqlName: f.sqlName })))

      for (let i = 0; i < astFields.length; i++) {
        const astF = astFields[i]!
        const catF = catalogEntry!.columns[i]!
        const expectOpt = astF.expr.startsWith("Schema.optional(")
        const expectNull = astF.expr.includes("Schema.NullOr(")
        const expectBlob = astF.expr.includes('Id("_storage")')
        expect(catF.isOptional, `${confectName}.${catF.camelName} isOptional`).toBe(expectOpt)
        expect(catF.isNullable, `${confectName}.${catF.camelName} isNullable`).toBe(expectNull)
        expect(catF.isBlobStorageRef, `${confectName}.${catF.camelName} isBlobStorageRef`).toBe(
          expectBlob
        )
      }

      expect(
        catalogEntry!.indexes.map((ix) => ({ name: ix.confectName, cols: ix.confectColumns })),
        `index mismatch on ${confectName}`
      ).toEqual(astIndexes)

      for (const ix of catalogEntry!.indexes) {
        expect(
          ix.sqlName.length,
          `PostgreSQL NAMEDATALEN > 63 on ${ix.sqlName}`
        ).toBeLessThanOrEqual(63)
        expect(globalSqlIndexNames.has(ix.sqlName), `duplicate SQL index ${ix.sqlName}`).toBe(
          false
        )
        globalSqlIndexNames.add(ix.sqlName)
      }
    }

    expect(astFieldTotal).toBe(987)
    expect(astIndexTotal).toBe(205)
  })

  it("applies migrate, migrate:fresh, and schema.sql cleanly on both node:sqlite (:memory:) and PostgreSQL 17", async () => {
    expect(fs.existsSync(SCHEMA_SQL_PATH)).toBe(true)

    const verifyDialectMigrations = async (writeUrl: string, useSchemaSql: boolean) => {
      const layer = makeScopedDbLayer(writeUrl)
      return await Effect.runPromise(
        Effect.gen(function* () {
          const db = yield* Db
          const firstRun = yield* Migrations.run(WEB_MIGRATIONS, {
            env: "staging",
            ...(useSchemaSql ? { schemaSqlPath: SCHEMA_SQL_PATH } : {})
          })
          expect(firstRun.ok).toBe(true)

          // Second run is a 0-step no-op
          const secondRun = yield* Migrations.run(WEB_MIGRATIONS, { env: "staging" })
          expect(secondRun.applied).toEqual([])

          if (!useSchemaSql) {
            const freshRun = yield* Migrations.fresh(WEB_MIGRATIONS, { env: "development" })
            expect(freshRun.applied.length).toBe(9)
          }

          const appliedLedger = yield* Migrations.applied()
          expect(appliedLedger.map((r) => r.id)).toEqual(WEB_MIGRATIONS.map((m) => m.id))

          if (db.dialect === "sqlite") {
            const tables = yield* db.query<{ readonly name: string }>(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC"
            )
            const indexes = yield* db.query<{ readonly name: string }>(
              "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%' ORDER BY name ASC"
            )
            return {
              tables: tables.map((t) => t.name),
              indexes: indexes.map((i) => i.name)
            }
          } else {
            const tables = yield* db.query<{ readonly tablename: string }>(
              "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename ASC"
            )
            const indexes = yield* db.query<{ readonly indexname: string }>(
              "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE 'idx_%' ORDER BY indexname ASC"
            )
            return {
              tables: tables.map((t) => t.tablename),
              indexes: indexes.map((i) => i.indexname)
            }
          }
        }).pipe(Effect.provide(layer), Effect.scoped)
      )
    }

    const expectedTables = [
      "_effuse_migrations",
      ...CORE_INFRA_SQL_TABLES,
      ...TABLE_CATALOG.map((t) => t.sqlName)
    ].sort()
    const expectedIndexes = [
      ...CORE_INFRA_SQL_INDEXES,
      ...ALL_DOMAIN_SQL_INDEXES.map((i) => i.sqlName)
    ].sort()

    // 1. SQLite `:memory:` via Migrations.run + Migrations.fresh
    const sqliteMigrated = await verifyDialectMigrations("sqlite://:memory:", false)
    expect(sqliteMigrated.tables).toEqual(expectedTables)
    expect(sqliteMigrated.indexes).toEqual(expectedIndexes)

    // 2. SQLite `:memory:` fast-boot from committed `apps/web/database/schema/schema.sql`
    const sqliteFromDump = await verifyDialectMigrations("sqlite://:memory:", true)
    expect(sqliteFromDump.tables).toEqual(expectedTables)
    expect(sqliteFromDump.indexes).toEqual(expectedIndexes)

    // 3. PgWireClient `$1..$N` placeholder normalization check on upsert SQL across all 63 tables
    for (const table of TOPOLOGICAL_IMPORT_TABLES) {
      const sample = buildRepresentativeDocument(table, 0)
      const encoded = await Effect.runPromise(validateAndEncodeRowForSql(table, sample))
      const upsert = buildUpsertRowSql(table, encoded, "postgres")
      const normalized = normalizeSqlPlaceholders(upsert.sql, upsert.params, "postgres")
      expect(normalized.sql).not.toContain("?")
      expect(normalized.sql).toContain(`$${upsert.params.length}`)
      expect(normalized.params.length).toBe(upsert.params.length)
    }

    // 4. Live PostgreSQL 17 verification (via PgWireClient)
    expect(pgCluster, "local PostgreSQL 17 binary must be available for live PG17 parity").not.toBeNull()
    if (pgCluster) {
      const pgUrl1 = await pgCluster.createIsolatedDatabase("oa_ec_m1_mig")
      const pgMigrated = await verifyDialectMigrations(pgUrl1, false)
      expect(pgMigrated.tables).toEqual(expectedTables)
      expect(pgMigrated.indexes).toEqual(expectedIndexes)

      const pgUrl2 = await pgCluster.createIsolatedDatabase("oa_ec_m1_dump")
      const pgFromDump = await verifyDialectMigrations(pgUrl2, true)
      expect(pgFromDump.tables).toEqual(expectedTables)
      expect(pgFromDump.indexes).toEqual(expectedIndexes)
    }
  }, 45_000)

  it("round-trips representative rows across all 63 tables identically on node:sqlite and PostgreSQL 17", async () => {
    const runAll63RoundTrips = async (writeUrl: string) => {
      const layer = makeScopedDbLayer(writeUrl)
      await Effect.runPromise(
        Effect.gen(function* () {
          const db = yield* Db
          const q = db.quoteIdent
          yield* Migrations.run(WEB_MIGRATIONS, { env: "development" })

          for (const variant of [0, 1] as const) {
            for (const table of TOPOLOGICAL_IMPORT_TABLES) {
              const doc = buildRepresentativeDocument(table, variant)
              const encoded = yield* validateAndEncodeRowForSql(table, doc)
              const upsert = buildUpsertRowSql(table, encoded, db.dialect)
              yield* db.exec(upsert.sql, upsert.params, { role: "write" })

              const rows = yield* db.query<Record<string, unknown>>(
                `SELECT * FROM ${q(table.sqlName)} WHERE ${q("id")} = ? LIMIT 1`,
                [String(doc["_id"])]
              )
              expect(rows.length, `row missing in ${table.sqlName}`).toBe(1)
              const decoded = yield* decodeAndValidateRowFromSql(table, rows[0]!)
              expect(decoded, `round-trip mismatch on ${table.confectName} variant=${variant}`).toEqual(
                doc
              )
            }
          }
        }).pipe(Effect.provide(layer), Effect.scoped)
      )
    }

    await runAll63RoundTrips("sqlite://:memory:")
    if (pgCluster) {
      const pgUrl = await pgCluster.createIsolatedDatabase("oa_ec_m1_roundtrip")
      await runAll63RoundTrips(pgUrl)
    }
  }, 45_000)

  it("imports multi-domain Convex exports (dir + .zip + CLI), enforces idempotency, --since-ms catch-up, BlobRegistryService, and ON DELETE CASCADE on SQLite + PG17", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ec-m1-export-"))
    try {
      const exportDir = path.join(tmpRoot, "convex-export")
      fs.mkdirSync(path.join(exportDir, "_storage"), { recursive: true })

      const writeJsonl = (tableDir: string, rows: ReadonlyArray<Record<string, unknown>>) => {
        const dir = path.join(exportDir, tableDir)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(
          path.join(dir, "documents.jsonl"),
          `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`,
          "utf8"
        )
      }

      // 3 realistic offloaded blobs (>128 KiB event, >64 KiB checkpoint, >256 KiB stdout)
      const eventBlobBytes = Buffer.alloc(130 * 1024, "e")
      const checkpointBlobBytes = Buffer.alloc(66 * 1024, "c")
      const stdoutBlobBytes = Buffer.alloc(260 * 1024, "s")

      const shaHex = (b: Uint8Array) => createHash("sha256").update(b).digest("hex")
      const shaB64 = (b: Uint8Array) => createHash("sha256").update(b).digest("base64")

      fs.writeFileSync(path.join(exportDir, "_storage", "kg2blob_event_01"), eventBlobBytes)
      fs.writeFileSync(
        path.join(exportDir, "_storage", "kg2blob_ckpt_01.bin"),
        checkpointBlobBytes
      )
      fs.writeFileSync(path.join(exportDir, "_storage", "kg2blob_stdout_01"), stdoutBlobBytes)

      writeJsonl("_storage", [
        {
          _id: "kg2blob_event_01",
          _creationTime: 1_766_800_000_100,
          sha256: shaB64(eventBlobBytes), // Base64 format emitted by Convex internal _storage
          size: eventBlobBytes.byteLength,
          contentType: "text/plain; charset=utf-8"
        },
        {
          _id: "kg2blob_ckpt_01",
          _creationTime: 1_766_800_000_200,
          sha256: shaHex(checkpointBlobBytes), // Hex format
          size: checkpointBlobBytes.byteLength,
          contentType: "application/octet-stream"
        },
        {
          _id: "kg2blob_stdout_01",
          _creationTime: 1_766_800_000_300,
          sha256: shaB64(stdoutBlobBytes),
          size: stdoutBlobBytes.byteLength,
          contentType: "text/plain"
        }
      ])

      const oa3eCiphertextEnvelope =
        '{"v":3,"alg":"OA3E-MLKEM768-X25519-AES256GCM","aad":"acc_alice:conv_e2ee_1:turn_1:epoch=2","ct":"YWJjZGVm"}'

      writeJsonl("accounts", [
        {
          _id: "jd7acc_alice",
          _creationTime: 1_766_800_001_000,
          accountId: "acc_alice",
          email: "alice@openagents.com",
          plan: "pro",
          encryptionTier: "e2ee_pq",
          zdrPreferred: true,
          preferences: {
            defaultModel: "google/gemini-4-neon",
            activityLogMode: "show_all"
          },
          billingEmail: null,
          updatedMs: 1_766_800_001_500
        },
        {
          _id: "jd7acc_bob",
          _creationTime: 1_766_800_002_000,
          accountId: "acc_bob",
          email: "bob@openagents.com",
          updatedMs: 1_766_800_002_000
        }
      ])

      writeJsonl("accountBalances", [
        {
          _id: "jd7bal_alice",
          _creationTime: 1_766_800_001_100,
          accountId: "acc_alice",
          paidMsat: 25_000_000_000, // $25.00 in msat-equivalent micros * 1000
          promoMicros: 95_000_000, // $95.00
          promoNearestExpiryMs: 1_767_100_000_000,
          updatedMs: 1_766_800_010_000
        },
        {
          _id: "jd7bal_bob",
          _creationTime: 1_766_800_002_100,
          accountId: "acc_bob",
          paidMsat: 0,
          promoMicros: 100_000_000,
          promoNearestExpiryMs: null,
          updatedMs: 1_766_800_002_100
        }
      ])

      writeJsonl("creditGrants", [
        {
          _id: "jd7grt_alice",
          _creationTime: 1_766_800_001_200,
          grantId: "github_starter_100:acc_alice",
          grantType: "github_starter_100",
          accountId: "acc_alice",
          allowedModels: ["google/gemini-4-neon", "psionic/qwen4"],
          githubUserId: "10001",
          githubLogin: "alice",
          initialMicros: 100_000_000,
          remainingMicros: 95_000_000,
          grantedAtMs: 1_766_800_001_200,
          expiresAtMs: 1_767_100_000_000,
          updatedMs: 1_766_800_010_000
        }
      ])

      writeJsonl("creditLedger", [
        {
          _id: "jd7led_1",
          _creationTime: 1_766_800_001_200,
          entryId: "cl_grant_alice",
          accountId: "acc_alice",
          kind: "grant",
          deltaMicros: 100_000_000,
          amountMicros: 100_000_000,
          balanceAfterMicros: 100_000_000,
          reason: "github_starter_100",
          grantId: "github_starter_100:acc_alice",
          createdAtMs: 1_766_800_001_200
        },
        {
          _id: "jd7led_2",
          _creationTime: 1_766_800_010_000,
          entryId: "cl_debit_turn_1",
          accountId: "acc_alice",
          kind: "debit",
          deltaMicros: -5_000_000,
          amountMicros: 5_000_000,
          balanceAfterMicros: 95_000_000,
          reason: "cloud_turn",
          model: "google/gemini-4-neon",
          conversationId: "conv_e2ee_1",
          turnId: "turn_1",
          inputTokens: 12_000,
          outputTokens: 3_000,
          cachedTokens: 4_000,
          reasoningTokens: 1_000,
          createdAtMs: 1_766_800_010_000
        }
      ])

      writeJsonl("conversations", [
        {
          _id: "jd7conv_alice_1",
          _creationTime: 1_766_800_005_000.4,
          accountId: "acc_alice",
          externalId: "conv_e2ee_1",
          title: "",
          pinned: true,
          archived: false,
          revision: 2,
          sourceDevice: "dev_mac_1",
          workspace: "/Users/alice/work/openagents",
          lastEventSeq: 2,
          encryptionTier: "e2ee_pq",
          keyEpoch: 2,
          ciphertextEnvelope: oa3eCiphertextEnvelope,
          deviceId: "dev_mac_1",
          createdMs: 1_766_800_005_000,
          updatedMs: 1_766_800_010_000
        },
        {
          _id: "jd7conv_bob_1",
          _creationTime: 1_766_800_006_000,
          accountId: "acc_bob",
          externalId: "conv_e2ee_1", // Same externalId on different account proves tenant-scoped FK!
          title: "Bob thread",
          pinned: false,
          archived: false,
          revision: 1,
          sourceDevice: "web",
          workspace: "/work/bob",
          lastEventSeq: 0,
          createdMs: 1_766_800_006_000,
          updatedMs: 1_766_800_006_000
        }
      ])

      writeJsonl("turns", [
        {
          _id: "jd7turn_alice_1",
          _creationTime: 1_766_800_006_000,
          accountId: "acc_alice",
          turnId: "turn_1",
          conversationId: "conv_e2ee_1",
          ordinal: 1,
          state: 3,
          stopRequested: false,
          request: {
            task: "Migrate Convex to Effuse",
            cwd: "/Users/alice/work/openagents",
            model: "google/gemini-4-neon"
          },
          snapshot: {
            resumeAttempts: 0
          },
          checkpointRef: "refs/oa/checkpoints/turn_1",
          checkpointStorageId: "kg2blob_ckpt_01",
          model: "google/gemini-4-neon",
          compute: "cloud",
          costMsat: 5_000_000_000,
          workspace: "/Users/alice/work/openagents",
          stopReason: "end_turn",
          error: "",
          encryptionTier: "e2ee_pq",
          keyEpoch: 2,
          ciphertextEnvelope: oa3eCiphertextEnvelope,
          deviceId: "dev_mac_1",
          deviceOpSeq: 7,
          createdMs: 1_766_800_006_000,
          updatedMs: 1_766_800_010_000
        },
        {
          _id: "jd7turn_bob_1",
          _creationTime: 1_766_800_006_500,
          accountId: "acc_bob",
          turnId: "turn_bob_1",
          conversationId: "conv_e2ee_1",
          ordinal: 1,
          state: 3,
          stopRequested: false,
          request: { task: "Bob task", cwd: "/work/bob" },
          snapshot: { resumeAttempts: 0 },
          model: "google/gemini-4-neon",
          compute: "local",
          costMsat: 0,
          workspace: "/work/bob",
          stopReason: "end_turn",
          error: "",
          createdMs: 1_766_800_006_500,
          updatedMs: 1_766_800_006_600
        }
      ])

      writeJsonl("turnEvents", [
        {
          _id: "jd7evt_alice_1",
          _creationTime: 1_766_800_007_000,
          accountId: "acc_alice",
          conversationId: "conv_e2ee_1",
          turnId: "turn_1",
          sequence: 1,
          kind: "tool_result",
          text: "",
          blobStorageId: "kg2blob_event_01",
          blobByteLength: eventBlobBytes.byteLength,
          toolId: "call_1",
          toolName: "bash",
          toolArgs: '{"cmd":"pnpm test"}',
          diff: "",
          failed: false,
          approvalStatus: "",
          compute: "cloud",
          model: "google/gemini-4-neon",
          costMsat: 5_000_000_000,
          sourceDevice: "dev_mac_1",
          workspace: "/Users/alice/work/openagents",
          usage: {
            input: 12_000,
            output: 3_000,
            cacheRead: 4_000,
            cacheWrite: 0,
            reasoning: 1_000,
            costUsdMicros: 5_000_000
          },
          stopReason: "end_turn",
          encryptionTier: "e2ee_pq",
          keyEpoch: 2,
          ciphertextEnvelope: oa3eCiphertextEnvelope,
          deviceId: "dev_mac_1",
          deviceOpSeq: 8,
          createdMs: 1_766_800_007_000
        }
      ])

      writeJsonl("streamDeltas", [
        {
          _id: "jd7sdel_alice_1",
          _creationTime: 1_766_800_006_500,
          accountId: "acc_alice",
          conversationId: "conv_e2ee_1",
          turnId: "turn_1",
          deltaSeq: 1,
          kind: "text_delta",
          text: "",
          encryptionTier: "e2ee_pq",
          keyEpoch: 2,
          ciphertextEnvelope: oa3eCiphertextEnvelope,
          deviceId: "dev_mac_1",
          deviceOpSeq: 7,
          createdMs: 1_766_800_006_500
        }
      ])

      writeJsonl("desktopExecs", [
        {
          _id: "jd7dexc_1",
          _creationTime: 1_766_800_008_000,
          accountId: "acc_alice",
          hostId: "host_mac_studio",
          execId: "exec_1",
          grantId: "grant_1",
          epoch: 1,
          status: "completed",
          command: "pnpm verify",
          cwd: "/Users/alice/work/openagents",
          timeoutMs: 60_000,
          exitCode: 0,
          signal: null,
          stdout: "[offloaded]",
          stdoutStorageId: "kg2blob_stdout_01",
          stderr: "",
          truncated: false,
          durationMs: 1_450,
          createdMs: 1_766_800_008_000,
          completedMs: 1_766_800_009_450
        }
      ])

      writeJsonl("explorerTransactions", [
        {
          _id: "jd7xtx_1",
          _creationTime: 1_766_800_010_000,
          txId: "xtx_credit_debit_1",
          settlementAnchorKey: "oa_credit:cl_debit_turn_1",
          parentTxId: null,
          family: "cloud_credits",
          txKind: "cloud_inference_or_sponsored_turn",
          status: "settled",
          rail: "oa_usd_credits",
          primaryUnit: "usd_micros",
          realBitcoinMoved: false,
          verificationTier: "tier_2_bilateral_or_gateway_verified",
          disclosureLevel: "L1_public_pseudonymous",
          isPublicRowVisible: true,
          primaryPayerActorKey: "actor:acc_alice",
          primaryPayeeActorKey: "actor:oa_gateway",
          legCount: 2,
          primaryArtifactKey: null,
          artifactLabel: null,
          workKind: "cloud_turn",
          summary: "Cloud turn inference settlement",
          amountBand: null,
          grossSats: null,
          grossMsat: null,
          feeSats: null,
          grossUsdMicros: 5_000_000,
          conservationVerified: true,
          conservationJson: '{"balanced":true}',
          workMetricsJson: null,
          proofsJson: "[]",
          ingestionSources: ["credit_ledger"],
          createdAtMs: 1_766_800_010_000,
          settledAtMs: 1_766_800_010_000,
          updatedAtMs: 1_766_800_010_000
        }
      ])

      writeJsonl("atifTraceUploads", [
        {
          _id: "jd7atup_1",
          _creationTime: 1_766_800_011_000,
          uploadId: "trup_01",
          accountId: "acc_alice",
          tags: ["bench"],
          totalChunks: 1,
          totalBytes: 12,
          expectedSha256: shaHex(Buffer.from("hello-traces")),
          createdMs: 1_766_800_011_000,
          expiresMs: 1_766_886_411_000
        }
      ])

      writeJsonl("atifTraceUploadChunks", [
        {
          _id: "jd7atuc_1",
          _creationTime: 1_766_800_011_100,
          uploadId: "trup_01",
          accountId: "acc_alice",
          chunkIndex: 0,
          sha256: shaHex(Buffer.from("hello-traces")),
          data: Buffer.from("hello-traces").toString("base64"),
          byteLength: 12,
          createdMs: 1_766_800_011_100
        }
      ])

      // Package a `.zip` export archive too so we verify `.zip` extraction E2E
      const zipPath = path.join(tmpRoot, "convex-export.zip")
      execFileSync("zip", ["-rq", zipPath, "."], { cwd: exportDir, timeout: 30_000 })

      const verifyFullImportAndCascade = async (writeUrl: string, useZip: boolean) => {
        const dbLayer = makeScopedDbLayer(writeUrl)
        const storageLayer = Storage.memoryDiskLayer()
        const fullLayer = Layer.mergeAll(
          dbLayer,
          storageLayer,
          Layer.provide(BlobRegistryLive, Layer.merge(dbLayer, storageLayer))
        )

        await Effect.runPromise(
          Effect.gen(function* () {
            const db = yield* Db
            const blobRegistry = yield* BlobRegistryService
            const q = db.quoteIdent

            // 1. Initial full import
            const r1 = yield* importConvexExportToEffuse({
              exportPath: useZip ? zipPath : exportDir
            })
            expect(r1.ok).toBe(true)
            expect(r1.zeroDiff).toBe(true)
            expect(r1.blobCount).toBe(3)
            expect(r1.accountBalancesSum).toEqual({
              paidMsat: 25_000_000_000,
              promoMicros: 195_000_000,
              totalUsdMicros: 220_000_000
            })
            expect(r1.creditLedgerNetSum).toBe(95_000_000)
            expect(r1.dailyCreditRollupsRowCount).toBe(2)

            // 2. Verify BlobRegistryService reads exact bytes, presigned URLs, and SHA-256
            const loadedEventBlob = yield* blobRegistry.getBlobBytes("kg2blob_event_01")
            expect(loadedEventBlob.metadata.byteLength).toBe(130 * 1024)
            expect(loadedEventBlob.metadata.sha256).toBe(shaHex(eventBlobBytes))
            expect(Buffer.compare(Buffer.from(loadedEventBlob.bytes), eventBlobBytes)).toBe(0)
            const tempUrl = yield* blobRegistry.getBlobTemporaryUrl("kg2blob_event_01", {
              expiresIn: Duration.minutes(5)
            })
            expect(tempUrl.length).toBeGreaterThan(10)

            // 3. Verify OA3E v3 E2EE AAD envelope fields stayed byte-identical
            const turnEventConv = TABLE_CATALOG_BY_CONFECT_NAME.get("turnEvents")!
            const rawEventRows = yield* db.query<Record<string, unknown>>(
              `SELECT * FROM ${q("turn_events")} WHERE ${q("id")} = ?`,
              ["jd7evt_alice_1"]
            )
            const decodedEvt = yield* decodeAndValidateRowFromSql(turnEventConv, rawEventRows[0]!)
            expect(decodedEvt["ciphertextEnvelope"]).toBe(oa3eCiphertextEnvelope)
            expect(decodedEvt["accountId"]).toBe("acc_alice")
            expect(decodedEvt["conversationId"]).toBe("conv_e2ee_1")
            expect(decodedEvt["turnId"]).toBe("turn_1")
            expect(decodedEvt["keyEpoch"]).toBe(2)
            expect(decodedEvt["deviceId"]).toBe("dev_mac_1")
            expect(decodedEvt["deviceOpSeq"]).toBe(8)

            // 4. Re-run full import -> 100% idempotent (zero duplicate rows, identical receiptSha256)
            const r2 = yield* importConvexExportToEffuse({
              exportPath: useZip ? zipPath : exportDir
            })
            expect(r2.receiptSha256).toBe(r1.receiptSha256)
            expect(r2.dbTableCounts).toEqual(r1.dbTableCounts)

            // 5. Verify ON DELETE CASCADE: deleting Alice's conversation cascades ONLY to Alice's turns/events/deltas
            yield* db.exec(
              `DELETE FROM ${q("conversations")} WHERE ${q("id")} = ?`,
              ["jd7conv_alice_1"],
              { role: "write" }
            )
            const aliceTurnsLeft = yield* db.query<{ readonly c: number | string }>(
              `SELECT COUNT(*) AS c FROM ${q("turns")} WHERE ${q("account_id")} = ?`,
              ["acc_alice"]
            )
            const bobTurnsLeft = yield* db.query<{ readonly c: number | string }>(
              `SELECT COUNT(*) AS c FROM ${q("turns")} WHERE ${q("account_id")} = ?`,
              ["acc_bob"]
            )
            const aliceEventsLeft = yield* db.query<{ readonly c: number | string }>(
              `SELECT COUNT(*) AS c FROM ${q("turn_events")} WHERE ${q("account_id")} = ?`,
              ["acc_alice"]
            )
            const aliceDeltasLeft = yield* db.query<{ readonly c: number | string }>(
              `SELECT COUNT(*) AS c FROM ${q("stream_deltas")} WHERE ${q("account_id")} = ?`,
              ["acc_alice"]
            )
            expect(Number(aliceTurnsLeft[0]?.c ?? -1)).toBe(0)
            expect(Number(aliceEventsLeft[0]?.c ?? -1)).toBe(0)
            expect(Number(aliceDeltasLeft[0]?.c ?? -1)).toBe(0)
            expect(Number(bobTurnsLeft[0]?.c ?? -1)).toBe(1) // Tenant-isolated!

            // Deleting ATIF upload session cascades to chunks
            yield* db.exec(
              `DELETE FROM ${q("atif_trace_uploads")} WHERE ${q("id")} = ?`,
              ["jd7atup_1"],
              { role: "write" }
            )
            const chunksLeft = yield* db.query<{ readonly c: number | string }>(
              `SELECT COUNT(*) AS c FROM ${q("atif_trace_upload_chunks")}`
            )
            expect(Number(chunksLeft[0]?.c ?? -1)).toBe(0)

            // Verify BlobRegistryService deleteBlob removes both object & SQL metadata
            const deletedBlob = yield* blobRegistry.deleteBlob("kg2blob_stdout_01")
            expect(deletedBlob).toBe(true)
            const afterDeleteOpt = yield* blobRegistry.getBlobMetadata("kg2blob_stdout_01")
            expect(Option.isNone(afterDeleteOpt)).toBe(true)
          }).pipe(Effect.provide(fullLayer), Effect.scoped)
        )
      }

      await verifyFullImportAndCascade("sqlite://:memory:", false)
      if (pgCluster) {
        const pgUrl = await pgCluster.createIsolatedDatabase("oa_ec_m1_import")
        await verifyFullImportAndCascade(pgUrl, true)
      }

      // 6. Test `--since-ms` incremental watermark delta catch-up + real CLI subprocess execution
      const sqliteFile = path.join(tmpRoot, "effuse-cli.sqlite")
      const storageRoot = path.join(tmpRoot, "effuse-blobs")
      const receiptPath = path.join(tmpRoot, "receipt-initial.json")

      const cliOut = execFileSync(
        process.execPath,
        [
          "--experimental-strip-types",
          path.join(WEB_ROOT, "scripts/migrate-convex-export-to-effuse.ts"),
          "--export-path",
          zipPath,
          "--database-url",
          `sqlite://${sqliteFile}`,
          "--storage-root",
          storageRoot,
          "--receipt-out",
          receiptPath
        ],
        { cwd: WEB_ROOT, encoding: "utf8", timeout: 60_000 }
      )
      const cliReceipt = JSON.parse(cliOut.trim()) as {
        readonly ok: boolean
        readonly zeroDiff: boolean
        readonly blobCount: number
      }
      expect(cliReceipt.ok).toBe(true)
      expect(cliReceipt.zeroDiff).toBe(true)
      expect(cliReceipt.blobCount).toBe(3)
      expect(fs.existsSync(receiptPath)).toBe(true)

      // Append post-watermark mutations (`watermark = 1_766_800_050_000`) to exportDir and run `--since-ms`
      const watermarkMs = 1_766_800_050_000
      const deltaBlobBytes = Buffer.from("incremental-delta-blob-payload", "utf8")
      fs.writeFileSync(path.join(exportDir, "_storage", "kg2blob_delta_02"), deltaBlobBytes)
      fs.appendFileSync(
        path.join(exportDir, "_storage", "documents.jsonl"),
        `${JSON.stringify({
          _id: "kg2blob_delta_02",
          _creationTime: watermarkMs + 100,
          sha256: shaHex(deltaBlobBytes),
          size: deltaBlobBytes.byteLength,
          contentType: "text/plain"
        })}\n`
      )
      // Update Alice's balance & append a second debit in creditLedger after watermarkMs
      writeJsonl("accountBalances", [
        {
          _id: "jd7bal_alice",
          _creationTime: 1_766_800_001_100,
          accountId: "acc_alice",
          paidMsat: 25_000_000_000,
          promoMicros: 92_000_000, // -$3.00 new debit
          promoNearestExpiryMs: 1_767_100_000_000,
          updatedMs: watermarkMs + 500
        },
        {
          _id: "jd7bal_bob",
          _creationTime: 1_766_800_002_100,
          accountId: "acc_bob",
          paidMsat: 0,
          promoMicros: 100_000_000,
          promoNearestExpiryMs: null,
          updatedMs: 1_766_800_002_100
        }
      ])
      fs.appendFileSync(
        path.join(exportDir, "creditLedger", "documents.jsonl"),
        `${JSON.stringify({
          _id: "jd7led_3",
          _creationTime: watermarkMs + 500,
          entryId: "cl_debit_turn_2",
          accountId: "acc_alice",
          kind: "debit",
          deltaMicros: -3_000_000,
          amountMicros: 3_000_000,
          balanceAfterMicros: 92_000_000,
          reason: "cloud_turn",
          model: "google/gemini-4-neon",
          createdAtMs: watermarkMs + 500
        })}\n`
      )

      const deltaLayer = Layer.merge(
        makeScopedDbLayer(`sqlite://${sqliteFile}`),
        Storage.layer({
          defaultDisk: "local",
          disks: { local: { driver: "local", root: storageRoot } }
        })
      )
      const deltaReceipt = await Effect.runPromise(
        cliImportConvexExport({
          exportPath: exportDir,
          sinceMs: watermarkMs
        }).pipe(Effect.provide(deltaLayer), Effect.scoped)
      )
      expect(deltaReceipt.zeroDiff).toBe(true)
      expect(deltaReceipt.sinceMs).toBe(watermarkMs)
      expect(deltaReceipt.perTableCounts["accountBalances"]).toBe(1) // Only Alice's updated balance replayed!
      expect(deltaReceipt.perTableCounts["creditLedger"]).toBe(1) // Only new debit replayed!
      expect(deltaReceipt.dbTableCounts["creditLedger"]).toBe(3) // Total 3 entries in DB!
      expect(deltaReceipt.creditLedgerNetSum).toBe(92_000_000)
      expect(deltaReceipt.accountBalancesSum.promoMicros).toBe(192_000_000)
      expect(deltaReceipt.blobCount).toBe(4)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  }, 60_000)

  it("verifies real #persisted Coax struct compatibility via verifyCoaxPersistedCompat", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-ec-m1-coax-compat-"))
    try {
      const coaxBin = path.join(MONOREPO_ROOT, "vendor/coax/coax/bin/coax")
      const candidatePath = path.join(MONOREPO_ROOT, "runtime/local/coalesce/ota-pmu1.coax")
      const baselineSurfacePath = path.join(tmpDir, "ota-pmu1.surface")

      const emittedSurface = execFileSync(coaxBin, ["compat", "--emit", candidatePath], {
        cwd: MONOREPO_ROOT,
        encoding: "utf8",
        timeout: 30_000
      })
      fs.writeFileSync(baselineSurfacePath, emittedSurface, "utf8")

      const okRes = await Effect.runPromise(
        verifyCoaxPersistedCompat({
          baselineSurfacePath,
          candidateCoaxPath: candidatePath,
          coaxBinPath: coaxBin,
          cwd: MONOREPO_ROOT
        })
      )
      expect(okRes.compatible).toBe(true)

      // Breaking persisted field type change MUST fail closed with MigrationError(code: "compat_failed")
      const brokenCandidate = path.join(tmpDir, "broken-ota.coax")
      fs.writeFileSync(
        brokenCandidate,
        `OtaPsb1ContinuationV1 :: struct #persisted {\n  schema_version: string;\n}\n`,
        "utf8"
      )
      const failRes = await Effect.runPromise(
        Effect.result(
          verifyCoaxPersistedCompat({
            baselineSurfacePath,
            candidateCoaxPath: brokenCandidate,
            coaxBinPath: coaxBin,
            cwd: MONOREPO_ROOT
          })
        )
      )
      expect(Result.isFailure(failRes)).toBe(true)
      if (Result.isFailure(failRes)) {
        expect(failRes.failure.code).toBe("compat_failed")
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 30_000)
})
