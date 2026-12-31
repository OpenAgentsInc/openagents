#!/usr/bin/env -S node --experimental-strip-types
/**
 * Deterministic Convex Export -> Effuse SQL + Storage Migration CLI
 * (`apps/web/scripts/migrate-convex-export-to-effuse.ts`).
 *
 * Executable directly via `node --experimental-strip-types apps/web/scripts/migrate-convex-export-to-effuse.ts`
 * and importable programmatically (`importConvexExportToEffuse`) in Vitest / Effect pipelines.
 *
 * CLI Flags:
 *   --export-path <dir-or-zip>     Path to `npx convex export --include-file-storage` directory or `.zip`
 *   --database-url <url>           Target Effuse `DATABASE_URL` (`postgres://...` or `sqlite://...`)
 *   --storage-root <dir>           Local blob storage root (defaults to `<cwd>/.effuse-storage` when unset)
 *   --since-ms <epoch-ms>          Optional incremental delta catch-up watermark
 *   --receipt-out <file.json>      Optional output path for deterministic JSON verification receipt
 *   --dump-schema <schema.sql>     Dump canonical Effuse schema SQL and exit
 */
import * as fs from "node:fs"
import { registerHooks } from "node:module"
import * as path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Effect, Layer } from "effect"
import type {
  ConvexImportError,
  ConvexImportOptions,
  ConvexImportReceipt
} from "../src/server/db/convexExportImporter.ts"

// Register lightweight `.js` -> `.ts` workspace source resolver when executed directly under Node 24 `--experimental-strip-types`
const HOOK_KEY = Symbol.for("@openagentsinc/web/migrate-convex-ts-esm-hook")
if (!(globalThis as Record<symbol, unknown>)[HOOK_KEY]) {
  ;(globalThis as Record<symbol, unknown>)[HOOK_KEY] = true
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context)
      } catch (err) {
        if (
          (specifier.startsWith("./") || specifier.startsWith("../")) &&
          context.parentURL?.startsWith("file://") &&
          specifier.endsWith(".js")
        ) {
          const tsCandidate = path.resolve(
            path.dirname(fileURLToPath(context.parentURL)),
            `${specifier.slice(0, -3)}.ts`
          )
          if (fs.existsSync(tsCandidate)) {
            return nextResolve(pathToFileURL(tsCandidate).href, context)
          }
        }
        throw err
      }
    }
  })
}

export type { ConvexImportError, ConvexImportOptions, ConvexImportReceipt }

export const importConvexExportToEffuse = (options: ConvexImportOptions) =>
  Effect.gen(function* () {
    const mod = yield* Effect.promise(() => import("../src/server/db/convexExportImporter.ts"))
    return yield* mod.importConvexExportToEffuse(options)
  })

interface CliArgs {
  readonly exportPath?: string | undefined
  readonly databaseUrl: string
  readonly storageRoot?: string | undefined
  readonly sinceMs?: number | undefined
  readonly receiptOutPath?: string | undefined
  readonly dumpSchemaPath?: string | undefined
  readonly allowUnknownTables?: boolean | undefined
  readonly pruneFkOrphans?: boolean | undefined
}

function parseCliArgs(argv: ReadonlyArray<string>): CliArgs {
  let exportPath: string | undefined
  let databaseUrl = process.env["DATABASE_URL"] ?? "sqlite://:memory:"
  let storageRoot: string | undefined
  let sinceMs: number | undefined
  let receiptOutPath: string | undefined
  let dumpSchemaPath: string | undefined
  let allowUnknownTables = false
  let pruneFkOrphans = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    const next = argv[i + 1]
    if (arg === "--export-path" && next) {
      exportPath = next
      i += 1
    } else if (arg === "--database-url" && next) {
      databaseUrl = next
      i += 1
    } else if (arg === "--storage-root" && next) {
      storageRoot = next
      i += 1
    } else if (arg === "--since-ms" && next) {
      const parsed = Number(next)
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new RangeError(`Invalid --since-ms watermark: ${next}`)
      }
      sinceMs = Math.round(parsed)
      i += 1
    } else if (arg === "--receipt-out" && next) {
      receiptOutPath = next
      i += 1
    } else if (arg === "--dump-schema" && next) {
      dumpSchemaPath = next
      i += 1
    } else if (arg === "--allow-unknown-tables") {
      allowUnknownTables = true
    } else if (arg === "--prune-fk-orphans") {
      pruneFkOrphans = true
    }
  }

  return {
    ...(exportPath !== undefined ? { exportPath } : {}),
    databaseUrl,
    ...(storageRoot !== undefined ? { storageRoot } : {}),
    ...(sinceMs !== undefined ? { sinceMs } : {}),
    ...(receiptOutPath !== undefined ? { receiptOutPath } : {}),
    ...(dumpSchemaPath !== undefined ? { dumpSchemaPath } : {}),
    ...(allowUnknownTables ? { allowUnknownTables: true } : {}),
    ...(pruneFkOrphans ? { pruneFkOrphans: true } : {})
  }
}

async function runCliMain(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2))
  const effuseServer = await import("@openagentsinc/server-core/server")
  const { WEB_MIGRATIONS } = await import("../src/server/db/migrations/index.ts")

  const dbScopedLayer = Layer.effect(
    effuseServer.Db,
    Effect.acquireRelease(
      effuseServer.makeDbService({ writeUrl: args.databaseUrl }),
      (svc) => svc.closeAll
    ).pipe(Effect.map((svc) => svc.api))
  )

  if (args.dumpSchemaPath) {
    const { TOPOLOGICAL_IMPORT_TABLES } = await import("../src/server/db/tableCatalog.ts")
    const { buildCanonicalSchemaSqlDump } = await import(
      "../src/server/db/migrations/ddlCompiler.ts"
    )
    const dumped = await Effect.runPromise(
      Effect.gen(function* () {
        yield* effuseServer.Migrations.run(WEB_MIGRATIONS, { env: "development" })
        const appliedRows = yield* effuseServer.Migrations.applied()
        const normalizedLedger = appliedRows.map((r) => ({
          ...r,
          applied_at: "2026-12-28T00:00:00.000Z"
        }))
        const sql = buildCanonicalSchemaSqlDump({
          orderedEntries: TOPOLOGICAL_IMPORT_TABLES,
          ledgerRows: normalizedLedger
        })
        const outAbs = path.resolve(args.dumpSchemaPath!)
        fs.mkdirSync(path.dirname(outAbs), { recursive: true })
        fs.writeFileSync(outAbs, sql, "utf8")
        return { migrationCount: normalizedLedger.length }
      }).pipe(Effect.provide(dbScopedLayer), Effect.scoped)
    )
    process.stdout.write(
      `${JSON.stringify({ ok: true, outputPath: args.dumpSchemaPath, migrationCount: dumped.migrationCount })}\n`
    )
    return
  }

  if (!args.exportPath) {
    throw new RangeError(
      "Missing required --export-path <dir-or-zip> (or --dump-schema <schema.sql>)."
    )
  }

  const s3Bucket = (process.env["OA_BLOB_S3_BUCKET"] ?? "").trim()
  const s3DiskCfg = s3Bucket
    ? ({
        driver: "s3" as const,
        bucket: s3Bucket,
        region: (process.env["OA_BLOB_S3_REGION"] ?? "").trim() || "auto",
        ...(process.env["OA_BLOB_S3_ENDPOINT"]?.trim()
          ? { endpoint: process.env["OA_BLOB_S3_ENDPOINT"]!.trim() }
          : {}),
        credentialsProvider: () => ({
          accessKeyId: (process.env["OA_BLOB_S3_ACCESS_KEY_ID"] ?? "").trim(),
          secretAccessKey: (process.env["OA_BLOB_S3_SECRET_ACCESS_KEY"] ?? "").trim()
        })
      })
    : undefined

  const storageLayer = s3DiskCfg
    ? effuseServer.Storage.layer({
        defaultDisk: "private",
        disks: {
          private: s3DiskCfg,
          publicAssets: s3DiskCfg,
          artifacts: s3DiskCfg
        }
      })
    : args.storageRoot
      ? effuseServer.Storage.layer({
          defaultDisk: "local",
          disks: {
            local: {
              driver: "local",
              root: path.resolve(args.storageRoot)
            }
          }
        })
      : effuseServer.Storage.memoryDiskLayer()

  const receipt = await Effect.runPromise(
    importConvexExportToEffuse({
      exportPath: args.exportPath,
      ...(s3DiskCfg ? { disk: "private" } : {}),
      ...(args.sinceMs !== undefined ? { sinceMs: args.sinceMs } : {}),
      ...(args.receiptOutPath !== undefined ? { receiptOutPath: args.receiptOutPath } : {}),
      ...(args.allowUnknownTables ? { strictUnknownTables: false } : {}),
      ...(args.pruneFkOrphans ? { pruneOrphanForeignKeys: true } : {})
    }).pipe(Effect.provide(Layer.merge(dbScopedLayer, storageLayer)), Effect.scoped)
  )

  process.stdout.write(`${JSON.stringify(receipt)}\n`)
}

const isDirectCli =
  typeof process.argv[1] === "string" &&
  process.argv[1].length > 0 &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isDirectCli) {
  runCliMain().catch((err) => {
    process.stderr.write(`migrate-convex-export-to-effuse failed: ${String(err)}\n`)
    process.exitCode = 1
  })
}
