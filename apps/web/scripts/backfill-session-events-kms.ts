#!/usr/bin/env node
/**
 * Idempotent Cloud KMS (`oa_v2:`) backfill & hydration verifier for historical
 * Effuse SQL `conversations`, `turns`, and `turn_events` rows (`#15137` `EC-M3c`).
 *
 * Usage:
 *   pnpm --dir apps/web run backfill:kms -- --list-accounts [filter] [--allow-local-kms]
 *   pnpm --dir apps/web run backfill:kms -- --account-id <id> --dry-run
 *   pnpm --dir apps/web run backfill:kms -- --account-id <id>
 *   pnpm --dir apps/web run backfill:kms -- --all-accounts --dry-run
 *   pnpm --dir apps/web run backfill:kms -- --all-accounts
 */
import fs from "node:fs"
import { registerHooks } from "node:module"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Context, Effect, Layer } from "effect"

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (err) {
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        context.parentURL?.startsWith("file://")
      ) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL))
        const candidates: Array<string> = []
        if (specifier.endsWith(".js")) {
          const stem = specifier.slice(0, -3)
          candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`)
        } else if (specifier.endsWith(".mjs")) {
          candidates.push(`${specifier.slice(0, -4)}.mts`)
        } else if (!/\.(?:[cm]?[jt]sx?|json|node)$/i.test(specifier)) {
          candidates.push(`${specifier}.ts`, `${specifier}.mts`, `${specifier}/index.ts`)
        }
        for (const candidate of candidates) {
          const fullPath = path.resolve(parentDir, candidate)
          if (fs.existsSync(fullPath)) {
            return nextResolve(pathToFileURL(fullPath).href, context)
          }
        }
      }
      throw err
    }
  }
})

interface CliFlags {
  readonly dryRun: boolean
  readonly listAccounts: boolean
  readonly listQuery: string
  readonly digestOnly: boolean
  readonly accountId: string
  readonly conversationId: string
  readonly allAccounts: boolean
  readonly verifyHydration: boolean
  readonly allowLocalKms: boolean
  readonly strict: boolean
  readonly batchSize: number
  readonly pageSize: number
  readonly dbUrl: string
}

const parseFlags = (argv: ReadonlyArray<string>): CliFlags => {
  let dryRun = false
  let listAccounts = false
  let listQuery = ""
  let digestOnly = false
  let accountId = ""
  let conversationId = ""
  let allAccounts = false
  let verifyHydration = true
  let allowLocalKms = false
  let strict = false
  let batchSize = 25
  let pageSize = 50
  let dbUrl = ""

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === "--") {
      continue
    } else if (arg === "--dry-run") {
      dryRun = true
    } else if (arg === "--list-accounts") {
      listAccounts = true
      const next = argv[i + 1]
      if (next && !next.startsWith("--")) {
        listQuery = next
        i += 1
      }
    } else if (arg === "--digest") {
      digestOnly = true
    } else if (arg === "--account-id" && argv[i + 1]) {
      accountId = argv[++i]!.trim()
    } else if (arg === "--conversation-id" && argv[i + 1]) {
      conversationId = argv[++i]!.trim()
    } else if (arg === "--all-accounts") {
      allAccounts = true
    } else if (arg === "--no-verify-hydration") {
      verifyHydration = false
    } else if (arg === "--verify-hydration") {
      verifyHydration = true
    } else if (arg === "--allow-local-kms") {
      allowLocalKms = true
    } else if (arg === "--strict") {
      strict = true
    } else if (arg === "--batch-size" && argv[i + 1]) {
      batchSize = Math.max(1, Number(argv[++i]))
    } else if (arg === "--page-size" && argv[i + 1]) {
      pageSize = Math.max(1, Number(argv[++i]))
    } else if (arg === "--db" && argv[i + 1]) {
      dbUrl = argv[++i]!.trim()
    } else if (arg.startsWith("--db=")) {
      dbUrl = arg.slice("--db=".length).trim()
    } else {
      throw new Error(`Unknown CLI flag: ${arg}`)
    }
  }

  return {
    dryRun,
    listAccounts,
    listQuery,
    digestOnly,
    accountId,
    conversationId,
    allAccounts,
    verifyHydration,
    allowLocalKms,
    strict,
    batchSize,
    pageSize,
    dbUrl
  }
}

const main = async (): Promise<void> => {
  const flags = parseFlags(process.argv.slice(2))

  const configuredDbUrl = (
    flags.dbUrl ||
    process.env["DATABASE_URL"] ||
    process.env["OA_DATABASE_URL"] ||
    ""
  ).trim()
  const appEnv = (process.env["APP_ENV"] || process.env["OA_APP_ENV"] || "")
    .trim()
    .toLowerCase()
  const isStrictCloudEnv = appEnv === "production" || appEnv === "staging"

  if (isStrictCloudEnv && configuredDbUrl.length === 0) {
    throw new Error(
      `Missing DATABASE_URL or OA_DATABASE_URL in APP_ENV=${appEnv}.`
    )
  }
  if (configuredDbUrl.length === 0 && !flags.allowLocalKms) {
    throw new Error(
      "Missing DATABASE_URL or OA_DATABASE_URL (or pass --db <url> / --allow-local-kms for local verification)."
    )
  }

  const resolvedDbUrl = configuredDbUrl.length > 0 ? configuredDbUrl : "sqlite://:memory:"

  const [
    { Db, inferDialectFromUrl, makeDbService, Migrations, Storage },
    { LocalDevKmsAdapter },
    { EffuseDekStoreLive, makeEncryptionKeyService, TenantDekStoreService },
    { BlobRegistryService, makeBlobRegistryService, WEB_MIGRATIONS },
    {
      computeAccountSessionHydrationDigest,
      listAccountsForKmsBackfill,
      runSessionEventsKmsBackfill
    }
  ] = await Promise.all([
    import("@openagentsinc/server-core/server"),
    import("../src/server/crypto/CloudKmsProvider.ts"),
    import("../src/server/crypto/EncryptionKeyService.ts"),
    import("../src/server/db/index.ts"),
    import("../src/server/sessionEventBackfill.ts")
  ])

  const program = Effect.scoped(
    Effect.gen(function* () {
      const scope = yield* Effect.scope
      const builtDb = yield* Effect.acquireRelease(
        makeDbService({
          dialect: inferDialectFromUrl(resolvedDbUrl),
          writeUrl: resolvedDbUrl
        }),
        (handle) => handle.closeAll
      )

      const dbLayer = Layer.succeed(Db, Db.of(builtDb.api))
      const storageLayer = Storage.memoryDiskLayer(["private", "publicAssets", "artifacts"])
      const blobLayer = Layer.effect(BlobRegistryService, makeBlobRegistryService).pipe(
        Layer.provide(Layer.mergeAll(dbLayer, storageLayer))
      )
      const baseLayer = Layer.mergeAll(
        dbLayer,
        storageLayer,
        blobLayer,
        EffuseDekStoreLive.pipe(Layer.provide(dbLayer))
      )

      const ctx = yield* Layer.buildWithScope(baseLayer, scope)
      yield* Migrations.run(WEB_MIGRATIONS, { env: "development" }).pipe(
        Effect.provideService(Db, Context.get(ctx, Db))
      )
      const blobRegistry = Context.get(ctx, BlobRegistryService)
      const dekStoreSvc = Context.get(ctx, TenantDekStoreService)

      const db = builtDb.api

      if (flags.listAccounts) {
        const accounts = yield* listAccountsForKmsBackfill(db, {
          ...(flags.listQuery ? { query: flags.listQuery } : {}),
          ...(flags.accountId ? { accountId: flags.accountId } : {}),
          limit: 100
        })
        process.stdout.write(`${JSON.stringify({ accounts }, null, 2)}\n`)
        return
      }

      const hasExplicitCloudKms = (process.env["OA_KMS_KEY_RESOURCE"] ?? "").trim().length > 0
      const localKmsAdapter =
        flags.allowLocalKms && !hasExplicitCloudKms ? new LocalDevKmsAdapter() : null
      const localKmsOverride = localKmsAdapter
        ? {
            kmsProvider: {
              providerKind: "gcp_kms" as const,
              wrapDek: (res: string, dek: Buffer) => localKmsAdapter.wrapDek(res, dek),
              unwrapDek: (res: string, wrapped: string) =>
                localKmsAdapter.unwrapDek(res, wrapped),
              verifyKeyAccess: (res: string) => localKmsAdapter.verifyKeyAccess(res)
            },
            defaultKeyResource: "local-dev://oa-backfill-kek"
          }
        : {}

      const buildFreshEncryptionService = () =>
        makeEncryptionKeyService({
          db,
          store: dekStoreSvc.raw,
          ...localKmsOverride
        })

      const encryptionService = buildFreshEncryptionService()
      const kmsStatus = yield* encryptionService.getStatus({
        accountId: flags.accountId || "system_backfill"
      })

      if (
        !flags.allowLocalKms &&
        (!kmsStatus.cloudKmsConfigured || kmsStatus.kmsProvider === "local_dev")
      ) {
        return yield* Effect.fail(
          new Error(
            `Refusing KMS backfill without active Cloud KMS (got kmsProvider=${kmsStatus.kmsProvider}, cloudKmsConfigured=${String(kmsStatus.cloudKmsConfigured)}). Set OA_KMS_KEY_RESOURCE or pass --allow-local-kms for local testing.`
          )
        )
      }

      if (flags.digestOnly) {
        if (!flags.accountId) {
          return yield* Effect.fail(new Error("--digest requires --account-id <id>"))
        }
        const report = yield* computeAccountSessionHydrationDigest({
          db,
          blobRegistry,
          encryptionService,
          accountId: flags.accountId,
          ...(flags.conversationId ? { conversationId: flags.conversationId } : {})
        })
        process.stdout.write(
          `${JSON.stringify(
            {
              accountId: report.accountId,
              conversationCount: report.conversationCount,
              totalTurns: report.totalTurns,
              totalEvents: report.totalEvents,
              overallSha256: report.overallSha256
            },
            null,
            2
          )}\n`
        )
        return
      }

      if (!flags.accountId && !flags.conversationId && !flags.allAccounts) {
        return yield* Effect.fail(
          new Error(
            "Specify an explicit target scope: --account-id <id>, --conversation-id <id>, or --all-accounts."
          )
        )
      }

      const shouldVerifyAccountHydration =
        flags.verifyHydration && !flags.dryRun && flags.accountId.length > 0

      const preDigest = shouldVerifyAccountHydration
        ? yield* computeAccountSessionHydrationDigest({
            db,
            blobRegistry,
            encryptionService: buildFreshEncryptionService(),
            accountId: flags.accountId,
            ...(flags.conversationId ? { conversationId: flags.conversationId } : {})
          })
        : null

      let lastLoggedConvCount = 0
      const stats = yield* runSessionEventsKmsBackfill({
        db,
        blobRegistry,
        encryptionService,
        dryRun: flags.dryRun,
        ...(flags.accountId ? { accountId: flags.accountId } : {}),
        ...(flags.conversationId ? { conversationId: flags.conversationId } : {}),
        pageSize: flags.pageSize,
        patchBatchSize: flags.batchSize,
        strict: flags.strict,
        onProgress: (progress) => {
          if (progress.conversationsScanned - lastLoggedConvCount >= 25) {
            lastLoggedConvCount = progress.conversationsScanned
            process.stderr.write(
              `[backfill] scanned convs=${progress.conversationsScanned} turns=${progress.turnsScanned} events=${progress.eventsScanned} patched=(${progress.conversationsPatched}/${progress.turnsPatched}/${progress.eventsPatched})\n`
            )
          }
        }
      })

      let hydrationVerification: {
        readonly verified: boolean
        readonly conversationCount: number
        readonly totalTurns: number
        readonly totalEvents: number
        readonly preSha256: string
        readonly postSha256: string
        readonly mismatchedConversationIds: ReadonlyArray<string>
      } | null = null

      if (preDigest !== null) {
        // Re-instantiate a cold EncryptionKeyService to force fresh KMS DEK unwrap + Effuse SQL reads
        const postDigest = yield* computeAccountSessionHydrationDigest({
          db,
          blobRegistry,
          encryptionService: buildFreshEncryptionService(),
          accountId: flags.accountId,
          ...(flags.conversationId ? { conversationId: flags.conversationId } : {})
        })
        const mismatched: Array<string> = []
        const allIds = new Set([
          ...Object.keys(preDigest.perConversationSha256),
          ...Object.keys(postDigest.perConversationSha256)
        ])
        for (const id of allIds) {
          if (preDigest.perConversationSha256[id] !== postDigest.perConversationSha256[id]) {
            mismatched.push(id)
          }
        }
        const verified =
          mismatched.length === 0 && preDigest.overallSha256 === postDigest.overallSha256
        hydrationVerification = {
          verified,
          conversationCount: postDigest.conversationCount,
          totalTurns: postDigest.totalTurns,
          totalEvents: postDigest.totalEvents,
          preSha256: preDigest.overallSha256,
          postSha256: postDigest.overallSha256,
          mismatchedConversationIds: mismatched
        }
        if (!verified) {
          process.stdout.write(
            `${JSON.stringify({ kmsStatus, stats, hydrationVerification }, null, 2)}\n`
          )
          process.exitCode = 1
          return
        }
      }

      process.stdout.write(
        `${JSON.stringify(
          {
            kmsProvider: localKmsAdapter ? "local_dev" : kmsStatus.kmsProvider,
            activeKeyEpoch: kmsStatus.activeKeyEpoch,
            stats,
            ...(hydrationVerification ? { hydrationVerification } : {})
          },
          null,
          2
        )}\n`
      )
    })
  )

  await Effect.runPromise(program)
}

main().catch((err) => {
  const detail =
    err instanceof Error
      ? err.message
      : typeof err === "object" && err !== null && "message" in err
        ? String((err as { readonly message: unknown }).message)
        : JSON.stringify(err)
  process.stderr.write(`[backfill] fatal: ${detail}\n`)
  process.exitCode = 1
})
