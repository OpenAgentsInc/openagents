#!/usr/bin/env node
/**
 * Idempotent Cloud KMS (`oa_v2:`) backfill & hydration verifier for historical
 * Convex `conversations`, `turns`, and `turnEvents` rows.
 *
 * Usage:
 *   pnpm --dir apps/web run backfill:kms -- --list-accounts [filter]
 *   pnpm --dir apps/web run backfill:kms -- --account-id <id> --dry-run
 *   pnpm --dir apps/web run backfill:kms -- --account-id <id>
 *   pnpm --dir apps/web run backfill:kms -- --all-accounts --dry-run
 *   pnpm --dir apps/web run backfill:kms -- --all-accounts
 */
import { Effect } from "effect"
import { ConvexAdminClient, resolveConvexAdminEnv } from "../src/server/ConvexAdminClient.ts"
import {
  ConvexTenantDekStore,
  makeEncryptionKeyService
} from "../src/server/crypto/EncryptionKeyService.ts"
import {
  computeAccountSessionHydrationDigest,
  listAccountsForKmsBackfill,
  runSessionEventsKmsBackfill
} from "../src/server/sessionEventBackfill.ts"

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
    pageSize
  }
}

const main = async (): Promise<void> => {
  const flags = parseFlags(process.argv.slice(2))
  const convexEnv = resolveConvexAdminEnv()
  if (!convexEnv) {
    throw new Error(
      "Missing CONVEX_URL / CONVEX_DEPLOY_KEY (or CONVEX_SELF_HOSTED_URL / CONVEX_SELF_HOSTED_ADMIN_KEY)."
    )
  }

  const client = ConvexAdminClient.make(convexEnv)

  if (flags.listAccounts) {
    const accounts = await Effect.runPromise(
      listAccountsForKmsBackfill(client, {
        ...(flags.listQuery ? { query: flags.listQuery } : {}),
        ...(flags.accountId ? { accountId: flags.accountId } : {}),
        limit: 100
      })
    )
    process.stdout.write(`${JSON.stringify({ accounts }, null, 2)}\n`)
    return
  }

  const buildFreshEncryptionService = () =>
    makeEncryptionKeyService({
      store: new ConvexTenantDekStore(client)
    })

  const encryptionService = buildFreshEncryptionService()
  const kmsStatus = await Effect.runPromise(
    encryptionService.getStatus({ accountId: flags.accountId || "system_backfill" })
  )

  if (!flags.allowLocalKms && (!kmsStatus.cloudKmsConfigured || kmsStatus.kmsProvider === "local_dev")) {
    throw new Error(
      `Refusing KMS backfill without active Cloud KMS (got kmsProvider=${kmsStatus.kmsProvider}, cloudKmsConfigured=${String(kmsStatus.cloudKmsConfigured)}). Set OA_KMS_KEY_RESOURCE or pass --allow-local-kms for local testing.`
    )
  }

  if (flags.digestOnly) {
    if (!flags.accountId) {
      throw new Error("--digest requires --account-id <id>")
    }
    const report = await Effect.runPromise(
      computeAccountSessionHydrationDigest({
        client,
        encryptionService,
        accountId: flags.accountId,
        ...(flags.conversationId ? { conversationId: flags.conversationId } : {})
      })
    )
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
    throw new Error(
      "Specify an explicit target scope: --account-id <id>, --conversation-id <id>, or --all-accounts."
    )
  }

  const shouldVerifyAccountHydration =
    flags.verifyHydration && !flags.dryRun && flags.accountId.length > 0

  const preDigest = shouldVerifyAccountHydration
    ? await Effect.runPromise(
        computeAccountSessionHydrationDigest({
          client,
          encryptionService: buildFreshEncryptionService(),
          accountId: flags.accountId,
          ...(flags.conversationId ? { conversationId: flags.conversationId } : {})
        })
      )
    : null

  let lastLoggedConvCount = 0
  const stats = await Effect.runPromise(
    runSessionEventsKmsBackfill({
      client,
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
  )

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
    // Re-instantiate a cold EncryptionKeyService to force fresh Cloud KMS DEK unwrap + Convex reads
    const postDigest = await Effect.runPromise(
      computeAccountSessionHydrationDigest({
        client,
        encryptionService: buildFreshEncryptionService(),
        accountId: flags.accountId,
        ...(flags.conversationId ? { conversationId: flags.conversationId } : {})
      })
    )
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
        kmsProvider: kmsStatus.kmsProvider,
        activeKeyEpoch: kmsStatus.activeKeyEpoch,
        stats,
        ...(hydrationVerification ? { hydrationVerification } : {})
      },
      null,
      2
    )}\n`
  )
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
