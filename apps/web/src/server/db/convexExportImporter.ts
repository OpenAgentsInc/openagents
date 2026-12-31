/**
 * Deterministic Convex Export -> Effuse SQL + Storage Importer (`apps/web/src/server/db/convexExportImporter.ts`).
 *
 * Reads an extracted `npx convex export --include-file-storage` directory or `.zip` archive,
 * uploads `_storage` blobs into Effuse `Storage` + `storage_blobs` (preserving `_id` verbatim),
 * validates and upserts all 63 Confect tables in topological parent-before-child order,
 * supports `--since-ms <watermark>` delta catch-up, backfills `daily_credit_rollups`, and
 * emits a deterministic SHA-256 verification receipt.
 */
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import * as fsp from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import {
  Db,
  type DbError,
  type MigrationError,
  Migrations,
  Storage,
  type StorageError
} from "@openagentsinc/server-core/server"
import { Clock, Effect, Option, Schema } from "effect"
import { type BlobRegistryError, makeBlobRegistryService } from "./blobStore.ts"
import { WEB_MIGRATIONS } from "./migrations/index.ts"
import {
  buildBatchedUpsertRowsSql,
  getSqlColumnOrder,
  type SqlRowCodecError,
  validateAndEncodeRowForSql
} from "./sqlCodec.ts"
import { TOPOLOGICAL_IMPORT_TABLES } from "./tableCatalog.ts"
import type { TableCatalogEntry } from "./tableTypes.ts"

export class ConvexImportError extends Schema.TaggedError<ConvexImportError>()(
  "ConvexImportError",
  {
    code: Schema.Literals([
      "export_not_found",
      "unzip_failed",
      "invalid_jsonl",
      "blob_missing",
      "blob_checksum_mismatch",
      "unknown_table",
      "verification_mismatch",
      "io_error"
    ]),
    table: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface ConvexImportOptions {
  readonly exportPath: string
  readonly sinceMs?: number | undefined
  readonly disk?: string | undefined
  readonly receiptOutPath?: string | undefined
  readonly skipMigrations?: boolean | undefined
  readonly strictUnknownTables?: boolean | undefined
  readonly pruneOrphanForeignKeys?: boolean | undefined
}

export interface AccountBalancesSummary {
  readonly paidMsat: number
  readonly promoMicros: number
  readonly totalUsdMicros: number
}

export interface ConvexImportReceipt {
  readonly ok: true
  readonly zeroDiff: boolean
  readonly sinceMs: number | null
  readonly importedTableCount: number
  readonly importedRowCount: number
  readonly perTableCounts: Readonly<Record<string, number>>
  readonly perTableRowCounts: Readonly<Record<string, number>>
  readonly dbTableCounts: Readonly<Record<string, number>>
  readonly prunedOrphanCounts?: Readonly<Record<string, number>> | undefined
  readonly accountBalancesSum: AccountBalancesSummary
  readonly accountBalancesTotalMicros: number
  readonly creditLedgerNetSum: number
  readonly creditLedgerNetMicros: number
  readonly dailyCreditRollupsRowCount: number
  readonly blobCount: number
  readonly blobSha256Manifest: Readonly<Record<string, string>>
  readonly blobSha256ManifestHash: string
  readonly receiptSha256: string
}

function unwrapConvexExtendedJson(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value
  }
  if (Array.isArray(value)) {
    return value.map(unwrapConvexExtendedJson)
  }
  const rec = value as Record<string, unknown>
  const keys = Object.keys(rec)
  if (keys.length === 1 && keys[0] === "$integer" && typeof rec["$integer"] === "string") {
    const raw = rec["$integer"]
    if (/^-?\d+$/.test(raw)) {
      return Number(raw)
    }
    const buf = Buffer.from(raw, "base64")
    if (buf.byteLength === 8) {
      return Number(buf.readBigInt64LE(0))
    }
  }
  if (keys.length === 1 && keys[0] === "$float" && typeof rec["$float"] === "string") {
    return Number(rec["$float"])
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(rec)) {
    out[k] = unwrapConvexExtendedJson(v)
  }
  return out
}

function computeRowWatermarkMs(
  tableSpec: TableCatalogEntry,
  doc: Readonly<Record<string, unknown>>
): number {
  let maxTs =
    typeof doc["_creationTime"] === "number" && Number.isFinite(doc["_creationTime"])
      ? Math.round(doc["_creationTime"])
      : 0
  for (const field of tableSpec.updatedFallbackFields) {
    const v = doc[field]
    if (typeof v === "number" && Number.isFinite(v)) {
      const rounded = Math.round(v)
      if (rounded > maxTs) {
        maxTs = rounded
      }
    }
  }
  return maxTs
}

function sha256HexString(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex")
}

function sha256HexBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

function sha256Base64Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("base64")
}

function normalizeDeclaredSha256Matches(
  declared: string | undefined,
  actualHex: string,
  actualBase64: string
): boolean {
  if (!declared || declared.trim().length === 0) return true
  const clean = declared.trim()
  if (/^[0-9a-f]{64}$/i.test(clean)) {
    return clean.toLowerCase() === actualHex
  }
  const stripPad = (s: string) => s.replace(/=+$/, "").replace(/-/g, "+").replace(/_/g, "/")
  return stripPad(clean) === stripPad(actualBase64)
}

const fsStatOption = (targetPath: string) =>
  Effect.tryPromise({
    try: async () => {
      try {
        return await fsp.stat(targetPath)
      } catch {
        return null
      }
    },
    catch: () => null
  }).pipe(Effect.orElseSucceed(() => null))

const unzipArchiveToTempDir = (zipPath: string) =>
  Effect.gen(function* () {
    const tmpDir = yield* Effect.tryPromise({
      try: () => fsp.mkdtemp(path.join(os.tmpdir(), "oa-convex-export-")),
      catch: (cause) =>
        new ConvexImportError({
          code: "io_error",
          message: `Failed creating temp unzip directory: ${String(cause)}`,
          cause
        })
    })

    yield* Effect.callback<void, ConvexImportError>((resume) => {
      const child = execFile(
        "unzip",
        ["-q", zipPath, "-d", tmpDir],
        { timeout: 120_000, encoding: "utf8" },
        (err, _stdout, stderr) => {
          if (err) {
            resume(
              Effect.fail(
                new ConvexImportError({
                  code: "unzip_failed",
                  message: `Failed extracting Convex export archive "${zipPath}": ${(stderr || err.message).trim()}`,
                  cause: err
                })
              )
            )
          } else {
            resume(Effect.void)
          }
        }
      )
      return Effect.sync(() => {
        child.kill("SIGTERM")
      })
    })

    return tmpDir
  })

const resolveEffectiveExportDir = (extractedDir: string) =>
  Effect.gen(function* () {
    const entries = yield* Effect.tryPromise({
      try: () => fsp.readdir(extractedDir, { withFileTypes: true }),
      catch: (cause) =>
        new ConvexImportError({
          code: "io_error",
          message: `Failed reading export directory "${extractedDir}": ${String(cause)}`,
          cause
        })
    })

    const visibleDirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith("."))
    const visibleFiles = entries.filter((e) => e.isFile() && !e.name.startsWith("."))

    if (visibleDirs.length === 1 && visibleFiles.length === 0) {
      const singleSub = path.join(extractedDir, visibleDirs[0]!.name)
      const subDocJsonl = yield* fsStatOption(path.join(singleSub, "documents.jsonl"))
      if (!subDocJsonl) {
        return singleSub
      }
    }
    return extractedDir
  })

const parseJsonlFile = (
  jsonlPath: string,
  tableLabel: string
): Effect.Effect<ReadonlyArray<Record<string, unknown>>, ConvexImportError> =>
  Effect.gen(function* () {
    const st = yield* fsStatOption(jsonlPath)
    if (!st || !st.isFile()) {
      return []
    }
    const rawText = yield* Effect.tryPromise({
      try: () => fsp.readFile(jsonlPath, "utf8"),
      catch: (cause) =>
        new ConvexImportError({
          code: "io_error",
          table: tableLabel,
          message: `Failed reading ${jsonlPath}: ${String(cause)}`,
          cause
        })
    })
    const docs: Array<Record<string, unknown>> = []
    const lines = rawText.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i]!.trim()
      if (trimmed.length === 0) continue
      let parsed: unknown
      try {
        parsed = unwrapConvexExtendedJson(JSON.parse(trimmed))
      } catch (cause) {
        return yield* new ConvexImportError({
          code: "invalid_jsonl",
          table: tableLabel,
          message: `Malformed JSONL at ${jsonlPath}:${i + 1}: ${String(cause)}`,
          cause
        })
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return yield* new ConvexImportError({
          code: "invalid_jsonl",
          table: tableLabel,
          message: `Expected JSON object at ${jsonlPath}:${i + 1}`
        })
      }
      docs.push(parsed as Record<string, unknown>)
    }
    return docs
  })

const resolveStorageBlobFilePath = (
  storageDir: string,
  storageFiles: ReadonlyArray<string>,
  blobId: string,
  internalId: string | undefined
) =>
  Effect.gen(function* () {
    const candidates: Array<string> = [path.join(storageDir, blobId)]
    if (internalId && internalId.length > 0) {
      candidates.push(path.join(storageDir, internalId))
    }
    candidates.push(path.join(storageDir, "files", blobId))

    for (const f of storageFiles) {
      if (f === "documents.jsonl" || f === "generated_schema.jsonl") continue
      if (f === blobId || f.startsWith(`${blobId}.`)) {
        candidates.push(path.join(storageDir, f))
      }
    }

    for (const cand of candidates) {
      const st = yield* fsStatOption(cand)
      if (st && st.isFile()) {
        return cand
      }
    }

    return yield* new ConvexImportError({
      code: "blob_missing",
      table: "_storage",
      message: `Missing blob payload file for _storage document "${blobId}" under ${storageDir}`
    })
  })

export const backfillDailyCreditRollups = Effect.fn(
  "ConvexImporter.backfillDailyCreditRollups"
)(function* () {
  const db = yield* Db
  const nowMs = yield* Clock.currentTimeMillis
  const q = db.quoteIdent
  const ledgerRows = yield* db.query<{
    readonly account_id: string
    readonly model: string | null
    readonly kind: string
    readonly amount_micros: number | string | bigint
    readonly created_at_ms: number | string | bigint
  }>(
    `SELECT ${q("account_id")}, ${q("model")}, ${q("kind")}, ${q("amount_micros")}, ${q("created_at_ms")} FROM ${q("credit_ledger")}`,
    []
  )

  const buckets = new Map<
    string,
    {
      readonly dayUtc: string
      readonly accountId: string
      readonly model: string
      readonly kind: string
      amountMicros: number
      turnCount: number
    }
  >()

  for (const r of ledgerRows) {
    const createdMs = Number(r.created_at_ms)
    const dayUtc = new Date(createdMs).toISOString().slice(0, 10)
    const model = r.model ?? ""
    const kind = String(r.kind)
    const key = `${dayUtc}\0${r.account_id}\0${model}\0${kind}`
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = {
        dayUtc,
        accountId: r.account_id,
        model,
        kind,
        amountMicros: 0,
        turnCount: 0
      }
      buckets.set(key, bucket)
    }
    bucket.amountMicros += Number(r.amount_micros)
    if (kind === "debit") {
      bucket.turnCount += 1
    }
  }

  const sortedBuckets = [...buckets.values()].sort((a, b) =>
    a.dayUtc !== b.dayUtc
      ? a.dayUtc.localeCompare(b.dayUtc)
      : a.accountId !== b.accountId
        ? a.accountId.localeCompare(b.accountId)
        : a.model !== b.model
          ? a.model.localeCompare(b.model)
          : a.kind.localeCompare(b.kind)
  )

  const tbl = q("daily_credit_rollups")
  const updatedMs = Math.round(nowMs)

  const rollupChunkSize = db.dialect === "postgres" ? 1_000 : 100
  yield* db.transaction(
    Effect.gen(function* () {
      yield* db.exec(`DELETE FROM ${tbl}`, [], { role: "write" })
      for (let offset = 0; offset < sortedBuckets.length; offset += rollupChunkSize) {
        const slice = sortedBuckets.slice(offset, offset + rollupChunkSize)
        const placeholders = slice.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ")
        const params: Array<unknown> = []
        for (const b of slice) {
          params.push(b.dayUtc, b.accountId, b.model, b.kind, b.amountMicros, b.turnCount, updatedMs)
        }
        yield* db.exec(
          `INSERT INTO ${tbl} (
            ${q("day_utc")},
            ${q("account_id")},
            ${q("model")},
            ${q("kind")},
            ${q("amount_micros")},
            ${q("turn_count")},
            ${q("updated_at_ms")}
          ) VALUES ${placeholders}
          ON CONFLICT (${q("day_utc")}, ${q("account_id")}, ${q("model")}, ${q("kind")}) DO UPDATE SET
            ${q("amount_micros")} = EXCLUDED.${q("amount_micros")},
            ${q("turn_count")} = EXCLUDED.${q("turn_count")},
            ${q("updated_at_ms")} = EXCLUDED.${q("updated_at_ms")}`,
          params,
          { role: "write" }
        )
      }
    })
  )

  return sortedBuckets.length
})

export const importConvexExportToEffuse = Effect.fn(
  "ConvexImporter.importConvexExportToEffuse"
)(function* (
  options: ConvexImportOptions
): Effect.fn.Return<
  ConvexImportReceipt,
  | ConvexImportError
  | DbError
  | MigrationError
  | StorageError
  | BlobRegistryError
  | SqlRowCodecError,
  Db | Storage
> {
  const db = yield* Db
  if (!options.skipMigrations) {
    yield* Migrations.run(WEB_MIGRATIONS, { env: "staging" })
  }
  const blobRegistry = yield* makeBlobRegistryService

  const resolvedInput = path.resolve(options.exportPath)
  const inputStat = yield* fsStatOption(resolvedInput)
  if (!inputStat) {
    return yield* new ConvexImportError({
      code: "export_not_found",
      message: `Convex export path does not exist: ${resolvedInput}`
    })
  }

  let tempExtractDir: string | null = null
  if (inputStat.isFile() && resolvedInput.toLowerCase().endsWith(".zip")) {
    tempExtractDir = yield* unzipArchiveToTempDir(resolvedInput)
  } else if (!inputStat.isDirectory()) {
    return yield* new ConvexImportError({
      code: "export_not_found",
      message: `Convex export path must be a directory or .zip archive: ${resolvedInput}`
    })
  }

  return yield* Effect.ensuring(
    Effect.gen(function* () {
      const exportRoot = yield* resolveEffectiveExportDir(tempExtractDir ?? resolvedInput)
      const sinceMs = options.sinceMs

      if (options.strictUnknownTables !== false) {
        const rootEntries = yield* Effect.tryPromise({
          try: () => fsp.readdir(exportRoot, { withFileTypes: true }),
          catch: (cause) =>
            new ConvexImportError({
              code: "io_error",
              message: `Failed listing ${exportRoot}: ${String(cause)}`,
              cause
            })
        })
        const knownConfectNames = new Set(TOPOLOGICAL_IMPORT_TABLES.map((t) => t.confectName))
        for (const entry of rootEntries) {
          if (!entry.isDirectory()) continue
          if (entry.name.startsWith("_") || entry.name.startsWith(".")) continue
          if (!knownConfectNames.has(entry.name)) {
            return yield* new ConvexImportError({
              code: "unknown_table",
              table: entry.name,
              message: `Export contains unregistered Confect table directory "${entry.name}"`
            })
          }
        }
      }

      // 1. Import `_storage` blobs first so every `blobStorageId` resolves 1:1
      const storageDir = path.join(exportRoot, "_storage")
      const storageStat = yield* fsStatOption(storageDir)
      const expectedBlobs = new Map<string, string>()

      if (storageStat && storageStat.isDirectory()) {
        const storageDocs = yield* parseJsonlFile(
          path.join(storageDir, "documents.jsonl"),
          "_storage"
        )
        const storageDirFiles = yield* Effect.tryPromise({
          try: () => fsp.readdir(storageDir),
          catch: (cause) =>
            new ConvexImportError({
              code: "io_error",
              table: "_storage",
              message: `Failed listing _storage directory: ${String(cause)}`,
              cause
            })
        })

        for (const meta of storageDocs) {
          const blobId = String(meta["_id"] ?? "")
          const creationMs = Math.round(Number(meta["_creationTime"] ?? 0))
          if (sinceMs !== undefined && creationMs < sinceMs) {
            continue
          }
          const internalId =
            typeof meta["internalId"] === "string" ? meta["internalId"] : undefined
          const blobPath = yield* resolveStorageBlobFilePath(
            storageDir,
            storageDirFiles,
            blobId,
            internalId
          )
          const rawBuf = yield* Effect.tryPromise({
            try: () => fsp.readFile(blobPath),
            catch: (cause) =>
              new ConvexImportError({
                code: "io_error",
                table: "_storage",
                message: `Failed reading blob ${blobPath}: ${String(cause)}`,
                cause
              })
          })
          const bytes = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength)
          if (
            typeof meta["size"] === "number" &&
            Number.isFinite(meta["size"]) &&
            Math.round(meta["size"]) !== bytes.byteLength
          ) {
            return yield* new ConvexImportError({
              code: "blob_checksum_mismatch",
              table: "_storage",
              message: `Blob "${blobId}" byte length mismatch: metadata=${meta["size"]}, file=${bytes.byteLength}`
            })
          }
          const actualHex = sha256HexBytes(bytes)
          const actualB64 = sha256Base64Bytes(bytes)
          const declaredSha =
            typeof meta["sha256"] === "string" ? meta["sha256"] : undefined
          if (!normalizeDeclaredSha256Matches(declaredSha, actualHex, actualB64)) {
            return yield* new ConvexImportError({
              code: "blob_checksum_mismatch",
              table: "_storage",
              message: `Blob "${blobId}" SHA-256 mismatch against _storage/documents.jsonl`
            })
          }
          const contentType =
            typeof meta["contentType"] === "string" && meta["contentType"].length > 0
              ? meta["contentType"]
              : "application/octet-stream"

          const existingBlob = yield* blobRegistry.getBlobMetadata(blobId)
          if (
            Option.isNone(existingBlob) ||
            existingBlob.value.sha256 !== actualHex ||
            existingBlob.value.byteLength !== bytes.byteLength
          ) {
            yield* blobRegistry.putBlob({
              blobId,
              ...(options.disk !== undefined ? { disk: options.disk } : {}),
              bytes,
              contentType,
              expectedSha256Hex: actualHex,
              createdAtMs: creationMs
            })
          }
          expectedBlobs.set(blobId, actualHex)
        }
      }

      // 2. Import all 63 domain tables in topological parent-before-child order
      const q = db.quoteIdent
      const perTableCounts: Record<string, number> = {}
      const prunedOrphanCounts: Record<string, number> = {}
      const parentKeySetCache = new Map<string, ReadonlySet<string>>()
      let importedRowCount = 0
      let importedTableCount = 0
      let expectedPaidMsat = 0
      let expectedPromoMicros = 0
      let expectedLedgerNetMicros = 0

      for (const tableSpec of TOPOLOGICAL_IMPORT_TABLES) {
        const jsonlPath = path.join(exportRoot, tableSpec.confectName, "documents.jsonl")
        const rawDocs = yield* parseJsonlFile(jsonlPath, tableSpec.confectName)
        const filteredDocs =
          sinceMs === undefined
            ? rawDocs
            : rawDocs.filter((doc) => computeRowWatermarkMs(tableSpec, doc) >= sinceMs)

        if (filteredDocs.length === 0) {
          perTableCounts[tableSpec.confectName] = 0
          continue
        }

        const candidatePairs: Array<{
          readonly doc: Record<string, unknown>
          readonly encoded: Record<string, unknown>
        }> = []
        for (const doc of filteredDocs) {
          const encoded = yield* validateAndEncodeRowForSql(tableSpec, doc)
          candidatePairs.push({ doc, encoded })
        }

        let validPairs = candidatePairs
        if (options.pruneOrphanForeignKeys && tableSpec.foreignKeys.length > 0) {
          for (const fk of tableSpec.foreignKeys) {
            const cacheKey = `${fk.targetSqlTable}:${fk.targetSqlColumns.join(",")}`
            let parentSet = parentKeySetCache.get(cacheKey)
            if (!parentSet) {
              const parentRows = yield* db.query<Record<string, unknown>>(
                `SELECT ${fk.targetSqlColumns.map(q).join(", ")} FROM ${q(fk.targetSqlTable)}`,
                []
              )
              const builtSet = new Set<string>()
              for (const pr of parentRows) {
                builtSet.add(JSON.stringify(fk.targetSqlColumns.map((col) => pr[col] ?? null)))
              }
              parentSet = builtSet
              parentKeySetCache.set(cacheKey, parentSet)
            }
            const beforeLen = validPairs.length
            validPairs = validPairs.filter((pair) => {
              const tupleKey = JSON.stringify(
                fk.sqlColumns.map((col) => pair.encoded[col] ?? null)
              )
              return parentSet!.has(tupleKey)
            })
            const dropped = beforeLen - validPairs.length
            if (dropped > 0) {
              prunedOrphanCounts[tableSpec.confectName] =
                (prunedOrphanCounts[tableSpec.confectName] ?? 0) + dropped
            }
          }
        }

        perTableCounts[tableSpec.confectName] = validPairs.length
        if (validPairs.length === 0) {
          continue
        }

        importedTableCount += 1
        importedRowCount += validPairs.length

        const encodedRows: Array<Record<string, unknown>> = []
        for (const { doc, encoded } of validPairs) {
          encodedRows.push(encoded)
          if (tableSpec.confectName === "accountBalances") {
            expectedPaidMsat += Number(doc["paidMsat"] ?? 0)
            expectedPromoMicros += Number(doc["promoMicros"] ?? 0)
          } else if (tableSpec.confectName === "creditLedger") {
            expectedLedgerNetMicros += Number(doc["deltaMicros"] ?? 0)
          }
        }

        const colCount = getSqlColumnOrder(tableSpec).length
        const maxBindParams = db.dialect === "postgres" ? 32_000 : 800
        const maxBatchRows = db.dialect === "postgres" ? 1_000 : 200
        const batchSize = Math.max(1, Math.min(maxBatchRows, Math.floor(maxBindParams / colCount)))

        yield* db.transaction(
          Effect.gen(function* () {
            for (let offset = 0; offset < encodedRows.length; offset += batchSize) {
              const slice = encodedRows.slice(offset, offset + batchSize)
              const built = buildBatchedUpsertRowsSql(tableSpec, slice, db.dialect)
              yield* db.exec(built.sql, built.params, { role: "write" })
            }
          })
        )
      }

      // 3. Backfill `daily_credit_rollups` deterministically from `credit_ledger`
      const rollupRowCount = yield* backfillDailyCreditRollups()

      // 4. Read back ground-truth counts, balances, ledger sums, and blob SHA-256 manifest from target DB
      const dbTableCounts: Record<string, number> = {}
      let allCountsMatch = true

      for (const tableSpec of TOPOLOGICAL_IMPORT_TABLES) {
        const countRows = yield* db.query<{ readonly c: number | string | bigint }>(
          `SELECT COUNT(*) AS c FROM ${q(tableSpec.sqlName)}`,
          []
        )
        const c = Number(countRows[0]?.c ?? 0)
        dbTableCounts[tableSpec.confectName] = c
        if (sinceMs === undefined && c !== (perTableCounts[tableSpec.confectName] ?? 0)) {
          allCountsMatch = false
        }
        if (sinceMs !== undefined && c < (perTableCounts[tableSpec.confectName] ?? 0)) {
          allCountsMatch = false
        }
      }

      const balRows = yield* db.query<{
        readonly paid_sum: number | string | bigint | null
        readonly promo_sum: number | string | bigint | null
      }>(
        `SELECT COALESCE(SUM(${q("paid_msat")}), 0) AS paid_sum, COALESCE(SUM(${q("promo_micros")}), 0) AS promo_sum FROM ${q("account_balances")}`,
        []
      )
      const dbPaidMsat = Number(balRows[0]?.paid_sum ?? 0)
      const dbPromoMicros = Number(balRows[0]?.promo_sum ?? 0)
      const dbTotalUsdMicros = Math.floor(dbPaidMsat / 1_000) + dbPromoMicros

      const ledRows = yield* db.query<{
        readonly net_sum: number | string | bigint | null
      }>(
        `SELECT COALESCE(SUM(${q("delta_micros")}), 0) AS net_sum FROM ${q("credit_ledger")}`,
        []
      )
      const dbLedgerNetMicros = Number(ledRows[0]?.net_sum ?? 0)

      const blobRows = yield* db.query<{
        readonly blob_id: string
        readonly sha256: string
      }>(
        `SELECT ${q("blob_id")}, ${q("sha256")} FROM ${q("storage_blobs")} ORDER BY ${q("blob_id")} ASC`,
        []
      )
      const blobSha256Manifest: Record<string, string> = {}
      const manifestLines: Array<string> = []
      for (const b of blobRows) {
        blobSha256Manifest[b.blob_id] = b.sha256
        manifestLines.push(`${b.blob_id}:${b.sha256}`)
      }
      const blobSha256ManifestHash = sha256HexString(manifestLines.join("\n"))

      let blobsMatch = true
      for (const [blobId, expectedSha] of expectedBlobs) {
        if (blobSha256Manifest[blobId] !== expectedSha) {
          blobsMatch = false
          break
        }
      }
      if (sinceMs === undefined && blobRows.length !== expectedBlobs.size) {
        blobsMatch = false
      }

      const sumsMatch =
        sinceMs === undefined
          ? dbPaidMsat === expectedPaidMsat &&
            dbPromoMicros === expectedPromoMicros &&
            dbLedgerNetMicros === expectedLedgerNetMicros
          : true

      const zeroDiff = allCountsMatch && blobsMatch && sumsMatch
      if (!zeroDiff) {
        return yield* new ConvexImportError({
          code: "verification_mismatch",
          message: `Post-import parity verification failed (allCountsMatch=${allCountsMatch}, blobsMatch=${blobsMatch}, sumsMatch=${sumsMatch})`
        })
      }

      const accountBalancesSum: AccountBalancesSummary = {
        paidMsat: dbPaidMsat,
        promoMicros: dbPromoMicros,
        totalUsdMicros: dbTotalUsdMicros
      }

      const canonicalDigestPayload = JSON.stringify({
        sinceMs: sinceMs ?? null,
        perTableCounts,
        dbTableCounts,
        accountBalancesSum,
        creditLedgerNetSum: dbLedgerNetMicros,
        dailyCreditRollupsRowCount: rollupRowCount,
        blobCount: blobRows.length,
        blobSha256ManifestHash,
        zeroDiff
      })
      const receiptSha256 = sha256HexString(canonicalDigestPayload)

      const receipt: ConvexImportReceipt = {
        ok: true,
        zeroDiff,
        sinceMs: sinceMs ?? null,
        importedTableCount,
        importedRowCount,
        perTableCounts,
        perTableRowCounts: perTableCounts,
        dbTableCounts,
        ...(Object.keys(prunedOrphanCounts).length > 0 ? { prunedOrphanCounts } : {}),
        accountBalancesSum,
        accountBalancesTotalMicros: dbTotalUsdMicros,
        creditLedgerNetSum: dbLedgerNetMicros,
        creditLedgerNetMicros: dbLedgerNetMicros,
        dailyCreditRollupsRowCount: rollupRowCount,
        blobCount: blobRows.length,
        blobSha256Manifest,
        blobSha256ManifestHash,
        receiptSha256
      }

      if (options.receiptOutPath) {
        const outAbs = path.resolve(options.receiptOutPath)
        yield* Effect.tryPromise({
          try: async () => {
            await fsp.mkdir(path.dirname(outAbs), { recursive: true })
            await fsp.writeFile(outAbs, `${JSON.stringify(receipt, null, 2)}\n`, "utf8")
          },
          catch: (cause) =>
            new ConvexImportError({
              code: "io_error",
              message: `Failed writing receipt to ${outAbs}: ${String(cause)}`,
              cause
            })
        })
      }

      return receipt
    }),
    tempExtractDir
      ? Effect.ignore(
          Effect.tryPromise({
            try: () => fsp.rm(tempExtractDir, { recursive: true, force: true }),
            catch: () => undefined
          })
        )
      : Effect.void
  )
})
