/**
 * Domain D2/D3 KMS Envelope Backfill & Deterministic Hydration Digest Verifier
 * (`conversations`, `turns`, `turn_events`) backed by Effuse SQL `Db` (`#15132`).
 */
import { createHash } from "node:crypto"
import type { DbApi } from "@openagentsinc/server-core/server"
import type { DurableTurnRequest, TurnCheckpointSnapshot } from "@openagentsinc/shared/turn-recovery.ts"
import { Effect } from "effect"
import type { EncryptionKeyServiceApi } from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope } from "./crypto/VaultCryptoV2.ts"
import {
  accountsTable,
  type BlobRegistryApi,
  conversationsTable,
  turnEventsTable,
  turnsTable
} from "./db/index.ts"
import {
  type ConversationSqlDoc,
  mapSqlToEventStoreError,
  type TurnEventSqlDoc,
  type TurnSqlDoc
} from "./domains/d2-d3-e2ee-conversations/conversationAccessSql.ts"
import { buildEffuseSessionEventStoreApi } from "./domains/d2-d3-e2ee-conversations/d3SessionEventStoreSql.ts"
import { queryCatalogDocs, upsertCatalogDoc } from "./domains/d2-d3-e2ee-conversations/runtimeEnv.ts"
import { EventStoreError, loadAllConversationEvents } from "./sessionEventCompaction.ts"
import {
  buildConvexSessionEventStoreApi,
  type LegacySessionRpcClient
} from "./sessionEventConvex.ts"
import {
  decryptConversationStrings,
  decryptDurableTurnRequest,
  decryptSessionFieldString,
  decryptTurnEventStrings,
  decryptTurnSnapshotPayload,
  encryptConversationStrings,
  encryptDurableTurnRequest,
  encryptSessionFieldString,
  encryptTurnEventStrings,
  encryptTurnSnapshotForBackfill,
  isAlreadySealedPayload,
  isOpaqueE2eeContext,
  type SessionEventStoreOptions,
  type SessionTenantContext
} from "./sessionEventCrypto.ts"

export type BackfillConvexConversationRow = ConversationSqlDoc
export type BackfillConvexTurnRow = TurnSqlDoc
export type BackfillConvexTurnEventRow = TurnEventSqlDoc

export interface BackfillAccountSummary {
  readonly accountId: string
  readonly email?: string | undefined
  readonly displayName?: string | undefined
  readonly githubLogin?: string | undefined
  readonly conversationSampleCount: number
}

export interface SessionEventsKmsBackfillOptions {
  readonly db?: DbApi | undefined
  readonly blobRegistry?: BlobRegistryApi | undefined
  readonly client?: LegacySessionRpcClient | undefined
  readonly encryptionService: EncryptionKeyServiceApi
  readonly dryRun?: boolean | undefined
  readonly accountId?: string | undefined
  readonly conversationId?: string | undefined
  readonly pageSize?: number | undefined
  readonly patchBatchSize?: number | undefined
  readonly maxPatchBatchBytes?: number | undefined
  readonly strict?: boolean | undefined
  readonly onProgress?: ((progress: SessionEventsKmsBackfillStats) => void) | undefined
}

export interface SessionEventsKmsBackfillStats {
  readonly dryRun: boolean
  readonly accountsScanned: number
  readonly conversationsScanned: number
  readonly conversationsSkippedE2ee: number
  readonly conversationsSkippedCmekLocked: number
  readonly conversationsAlreadySealed: number
  readonly conversationsNeedingBackfill: number
  readonly conversationsPatched: number
  readonly conversationsCasSkipped: number
  readonly turnsScanned: number
  readonly turnsSkippedE2ee: number
  readonly turnsAlreadySealed: number
  readonly turnsNeedingBackfill: number
  readonly turnsPatched: number
  readonly turnsCasSkipped: number
  readonly eventsScanned: number
  readonly eventsSkippedE2ee: number
  readonly eventsAlreadySealed: number
  readonly eventsNeedingBackfill: number
  readonly eventsPatched: number
  readonly eventsCasSkipped: number
}

export interface AccountHydrationDigestReport {
  readonly accountId: string
  readonly conversationCount: number
  readonly totalTurns: number
  readonly totalEvents: number
  readonly overallSha256: string
  readonly perConversationSha256: Readonly<Record<string, string>>
}

const DEFAULT_PAGE_SIZE = 50

const stableJson = (value: unknown): string =>
  JSON.stringify(value, (_k, v) => {
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      const sorted: Record<string, unknown> = {}
      for (const key of Object.keys(v as Record<string, unknown>).sort()) {
        const prop = (v as Record<string, unknown>)[key]
        if (prop !== undefined) sorted[key] = prop
      }
      return sorted
    }
    return v
  })

const sha256Hex = (input: string): string => createHash("sha256").update(input, "utf8").digest("hex")

const snapshotNeedsEncryption = (snapshot: TurnCheckpointSnapshot): boolean => {
  if (snapshot.workspace) {
    const wsAlready =
      snapshot.workspace.repos.length === 1 &&
      isVaultCryptoV2Envelope(snapshot.workspace.repos[0]?.patch)
    if (!wsAlready) return true
  }
  if (snapshot.gitCheckpoint && !isVaultCryptoV2Envelope(snapshot.gitCheckpoint.error)) {
    return true
  }
  if (
    typeof snapshot.lastResumeReason === "string" &&
    snapshot.lastResumeReason.length > 0 &&
    !isAlreadySealedPayload(snapshot.lastResumeReason)
  ) {
    return true
  }
  return false
}

const isDbApi = (candidate: unknown): candidate is DbApi =>
  typeof candidate === "object" &&
  candidate !== null &&
  "dialect" in candidate &&
  "query" in candidate &&
  "transaction" in candidate

export const listAccountsForKmsBackfill = (
  dbOrClient: DbApi | LegacySessionRpcClient,
  opts?: {
    readonly query?: string | undefined
    readonly accountId?: string | undefined
    readonly limit?: number | undefined
  }
): Effect.Effect<ReadonlyArray<BackfillAccountSummary>, EventStoreError> => {
  if (!isDbApi(dbOrClient)) {
    return dbOrClient
      .query<ReadonlyArray<BackfillAccountSummary>>(
        "encryptionKeys:listAccountsForBackfillInternal",
        {
          ...(opts?.query ? { query: opts.query } : {}),
          ...(opts?.accountId ? { accountId: opts.accountId } : {}),
          ...(opts?.limit !== undefined ? { limit: opts.limit } : {})
        }
      )
      .pipe(Effect.mapError((err) => new EventStoreError(err.message, err.status)))
  }

  const db = dbOrClient
  const q = db.quoteIdent
  const cap = Math.min(Math.max(Math.trunc(opts?.limit ?? 50), 1), 500)
  const search = opts?.query?.trim().toLowerCase() ?? ""

  return Effect.gen(function* () {
    const acctRows = opts?.accountId
      ? yield* queryCatalogDocs<{
          readonly _id: string
          readonly accountId: string
          readonly email?: string | undefined
          readonly displayName?: string | undefined
          readonly githubLogin?: string | undefined
        }>(db, accountsTable, `WHERE ${q("account_id")} = ? LIMIT ?`, [opts.accountId, cap]).pipe(
          Effect.mapError(mapSqlToEventStoreError)
        )
      : yield* queryCatalogDocs<{
          readonly _id: string
          readonly accountId: string
          readonly email?: string | undefined
          readonly displayName?: string | undefined
          readonly githubLogin?: string | undefined
        }>(db, accountsTable, `LIMIT 1000`, []).pipe(Effect.mapError(mapSqlToEventStoreError))

    const filtered = acctRows
      .filter((a) => {
        if (search.length === 0) return true
        const hay = `${a.accountId} ${a.email ?? ""} ${a.displayName ?? ""} ${a.githubLogin ?? ""}`.toLowerCase()
        return hay.includes(search)
      })
      .slice(0, cap)

    const out: Array<BackfillAccountSummary> = []
    for (const a of filtered) {
      const countRows = yield* db
        .query<{ readonly cnt: number | string }>(
          `SELECT COUNT(*) AS ${q("cnt")} FROM ${q(conversationsTable.sqlName)} WHERE ${q("account_id")} = ?`,
          [a.accountId]
        )
        .pipe(Effect.mapError(mapSqlToEventStoreError))
      out.push({
        accountId: a.accountId,
        ...(a.email !== undefined ? { email: a.email } : {}),
        ...(a.displayName !== undefined ? { displayName: a.displayName } : {}),
        ...(a.githubLogin !== undefined ? { githubLogin: a.githubLogin } : {}),
        conversationSampleCount: Number(countRows[0]?.cnt ?? 0)
      })
    }
    return out
  })
}

export const computeAccountSessionHydrationDigest = (params: {
  readonly db?: DbApi | undefined
  readonly blobRegistry?: BlobRegistryApi | undefined
  readonly client?: LegacySessionRpcClient | undefined
  readonly encryptionService: EncryptionKeyServiceApi
  readonly accountId: string
  readonly conversationId?: string | undefined
}): Effect.Effect<AccountHydrationDigestReport, EventStoreError> =>
  Effect.gen(function* () {
    const store =
      params.db !== undefined
        ? buildEffuseSessionEventStoreApi({
            db: params.db,
            blobRegistry: params.blobRegistry,
            encryptionService: params.encryptionService,
            encryptAtRest: true
          })
        : params.client !== undefined
          ? buildConvexSessionEventStoreApi(params.client, {
              encryptionService: params.encryptionService,
              encryptAtRest: true
            })
          : yield* Effect.fail(
              new EventStoreError("computeAccountSessionHydrationDigest requires db.", 500)
            )

    const convIds: Array<string> = []
    if (params.db !== undefined) {
      const q = params.db.quoteIdent
      const docs = params.conversationId
        ? yield* queryCatalogDocs<ConversationSqlDoc>(
            params.db,
            conversationsTable,
            `WHERE ${q("account_id")} = ? AND ${q("external_id")} = ?`,
            [params.accountId, params.conversationId]
          ).pipe(Effect.mapError(mapSqlToEventStoreError))
        : yield* queryCatalogDocs<ConversationSqlDoc>(
            params.db,
            conversationsTable,
            `WHERE ${q("account_id")} = ?`,
            [params.accountId]
          ).pipe(Effect.mapError(mapSqlToEventStoreError))
      for (const doc of docs) convIds.push(doc.externalId)
    } else if (params.client !== undefined) {
      let cursor: string | null = null
      for (;;) {
        const queryArgs: Record<string, unknown> = {
          accountId: params.accountId,
          ...(params.conversationId ? { externalId: params.conversationId } : {}),
          cursor,
          limit: 100
        }
        const page: {
          readonly page: ReadonlyArray<ConversationSqlDoc>
          readonly isDone: boolean
          readonly continueCursor: string
        } = yield* params.client
          .query<{
            readonly page: ReadonlyArray<ConversationSqlDoc>
            readonly isDone: boolean
            readonly continueCursor: string
          }>("encryptionKeys:listConversationsPageForBackfillInternal", queryArgs)
          .pipe(Effect.mapError((err) => new EventStoreError(err.message, err.status)))
        for (const doc of page.page) convIds.push(doc.externalId)
        if (page.isDone || page.page.length === 0) break
        cursor = page.continueCursor
      }
    }

    convIds.sort()
    const perConversationSha256: Record<string, string> = {}
    let totalTurns = 0
    let totalEvents = 0

    for (const convId of convIds) {
      const conv = yield* store.getConversation(params.accountId, convId)
      const turns = yield* store.listTurns(params.accountId, convId)
      const events = yield* loadAllConversationEvents(store, params.accountId, convId)
      totalTurns += turns.length
      totalEvents += events.length

      const normalizedTurns = turns.map((t) => ({
        ...t,
        workspace: t.workspace || t.request.cwd
      }))

      perConversationSha256[convId] = sha256Hex(
        stableJson({
          conversation: conv,
          turns: normalizedTurns,
          events
        })
      )
    }

    return {
      accountId: params.accountId,
      conversationCount: convIds.length,
      totalTurns,
      totalEvents,
      overallSha256: sha256Hex(stableJson(perConversationSha256)),
      perConversationSha256
    }
  })

export const runSessionEventsKmsBackfill = (
  options: SessionEventsKmsBackfillOptions
): Effect.Effect<SessionEventsKmsBackfillStats, EventStoreError> =>
  Effect.gen(function* () {
    const db = options.db
    if (!db) {
      return yield* Effect.fail(
        new EventStoreError("runSessionEventsKmsBackfill requires an Effuse Db instance.", 500)
      )
    }
    const q = db.quoteIdent
    const dryRun = options.dryRun === true
    const pageSize = Math.min(Math.max(options.pageSize ?? DEFAULT_PAGE_SIZE, 1), 200)
    const storeOpts: SessionEventStoreOptions = {
      encryptionService: options.encryptionService,
      encryptAtRest: true
    }

    const touchedAccounts = new Set<string>()
    let conversationsScanned = 0
    let conversationsSkippedE2ee = 0
    let conversationsSkippedCmekLocked = 0
    let conversationsAlreadySealed = 0
    let conversationsNeedingBackfill = 0
    let conversationsPatched = 0
    let conversationsCasSkipped = 0

    let turnsScanned = 0
    let turnsSkippedE2ee = 0
    let turnsAlreadySealed = 0
    let turnsNeedingBackfill = 0
    let turnsPatched = 0
    let turnsCasSkipped = 0

    let eventsScanned = 0
    let eventsSkippedE2ee = 0
    let eventsAlreadySealed = 0
    let eventsNeedingBackfill = 0
    let eventsPatched = 0
    let eventsCasSkipped = 0

    const snapshotStats = (): SessionEventsKmsBackfillStats => ({
      dryRun,
      accountsScanned: touchedAccounts.size,
      conversationsScanned,
      conversationsSkippedE2ee,
      conversationsSkippedCmekLocked,
      conversationsAlreadySealed,
      conversationsNeedingBackfill,
      conversationsPatched,
      conversationsCasSkipped,
      turnsScanned,
      turnsSkippedE2ee,
      turnsAlreadySealed,
      turnsNeedingBackfill,
      turnsPatched,
      turnsCasSkipped,
      eventsScanned,
      eventsSkippedE2ee,
      eventsAlreadySealed,
      eventsNeedingBackfill,
      eventsPatched,
      eventsCasSkipped
    })

    const processConversation = (convDoc: ConversationSqlDoc) =>
      Effect.gen(function* () {
        touchedAccounts.add(convDoc.accountId)
        conversationsScanned += 1

        const convCtx: SessionTenantContext = {
          accountId: convDoc.accountId,
          teamId: convDoc.teamId,
          encryptionTier: convDoc.encryptionTier,
          ciphertextEnvelope: convDoc.ciphertextEnvelope
        }

        if (isOpaqueE2eeContext(convCtx)) {
          conversationsSkippedE2ee += 1
          return
        }

        // ---- 1. Conversation metadata strings ----
        const needsTitle = convDoc.title.length > 0 && !isAlreadySealedPayload(convDoc.title)
        const needsTriage =
          typeof convDoc.triageSummary === "string" &&
          convDoc.triageSummary.length > 0 &&
          !isAlreadySealedPayload(convDoc.triageSummary)
        const needsBlocked =
          typeof convDoc.blockedQuestion === "string" &&
          convDoc.blockedQuestion.length > 0 &&
          !isAlreadySealedPayload(convDoc.blockedQuestion)

        if (!needsTitle && !needsTriage && !needsBlocked) {
          conversationsAlreadySealed += 1
        } else {
          conversationsNeedingBackfill += 1
          const encConv = yield* encryptConversationStrings(
            storeOpts,
            convCtx,
            convDoc.externalId,
            {
              ...(needsTitle ? { title: convDoc.title } : {}),
              ...(needsTriage ? { triageSummary: convDoc.triageSummary } : {}),
              ...(needsBlocked ? { blockedQuestion: convDoc.blockedQuestion } : {})
            }
          )
          if (needsTitle && !isVaultCryptoV2Envelope(encConv.title)) {
            return yield* Effect.fail(
              new EventStoreError(
                `Refusing backfill: encryptionService did not produce oa_v2 envelope for conversation ${convDoc.externalId}`,
                500
              )
            )
          }
          const roundTripConv = yield* decryptConversationStrings(
            storeOpts,
            convCtx,
            convDoc.externalId,
            {
              title: encConv.title ?? convDoc.title,
              triageSummary:
                typeof encConv.triageSummary === "string"
                  ? encConv.triageSummary
                  : convDoc.triageSummary,
              blockedQuestion:
                typeof encConv.blockedQuestion === "string"
                  ? encConv.blockedQuestion
                  : convDoc.blockedQuestion
            }
          )
          if (
            roundTripConv.title !== convDoc.title ||
            roundTripConv.triageSummary !== convDoc.triageSummary ||
            roundTripConv.blockedQuestion !== convDoc.blockedQuestion
          ) {
            return yield* Effect.fail(
              new EventStoreError(
                `Round-trip mismatch before patching conversation ${convDoc.externalId}`,
                500
              )
            )
          }

          if (!dryRun) {
            const patched = yield* db
              .transaction(
                Effect.gen(function* () {
                  const liveRows = yield* queryCatalogDocs<ConversationSqlDoc>(
                    db,
                    conversationsTable,
                    `WHERE ${q("id")} = ? LIMIT 1`,
                    [convDoc._id]
                  )
                  const live = liveRows[0]
                  if (
                    !live ||
                    (needsTitle && live.title !== convDoc.title) ||
                    (needsTriage && live.triageSummary !== convDoc.triageSummary) ||
                    (needsBlocked && live.blockedQuestion !== convDoc.blockedQuestion)
                  ) {
                    return false
                  }
                  yield* upsertCatalogDoc<ConversationSqlDoc>(
                    db,
                    conversationsTable,
                    {
                      ...live,
                      ...(needsTitle && encConv.title !== undefined ? { title: encConv.title } : {}),
                      ...(needsTriage && typeof encConv.triageSummary === "string"
                        ? { triageSummary: encConv.triageSummary }
                        : {}),
                      ...(needsBlocked && typeof encConv.blockedQuestion === "string"
                        ? { blockedQuestion: encConv.blockedQuestion }
                        : {})
                    },
                    live.updatedMs
                  )
                  return true
                })
              )
              .pipe(Effect.mapError(mapSqlToEventStoreError))

            if (patched) conversationsPatched += 1
            else conversationsCasSkipped += 1
          }
        }

        // ---- 2. Turns (paginated by ordinal) ----
        let lastOrdinal = -1
        for (;;) {
          const turnRows = yield* queryCatalogDocs<TurnSqlDoc>(
            db,
            turnsTable,
            `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? AND ${q("ordinal")} > ? ORDER BY ${q("ordinal")} ASC LIMIT ?`,
            [convDoc.accountId, convDoc.externalId, lastOrdinal, pageSize]
          ).pipe(Effect.mapError(mapSqlToEventStoreError))

          if (turnRows.length === 0) break

          for (const turnDoc of turnRows) {
            lastOrdinal = turnDoc.ordinal
            turnsScanned += 1
            const turnCtx: SessionTenantContext = {
              accountId: convDoc.accountId,
              teamId: convDoc.teamId,
              encryptionTier: turnDoc.encryptionTier ?? convDoc.encryptionTier,
              ciphertextEnvelope: turnDoc.ciphertextEnvelope ?? convDoc.ciphertextEnvelope
            }
            if (isOpaqueE2eeContext(turnCtx)) {
              turnsSkippedE2ee += 1
              continue
            }

            const needsReq = !isAlreadySealedPayload(turnDoc.request.task)
            const needsWsOnly =
              !needsReq &&
              turnDoc.workspace.length > 0 &&
              !isAlreadySealedPayload(turnDoc.workspace)
            const needsSnap = snapshotNeedsEncryption(turnDoc.snapshot)
            const needsErr = turnDoc.error.length > 0 && !isAlreadySealedPayload(turnDoc.error)

            if (!needsReq && !needsWsOnly && !needsSnap && !needsErr) {
              turnsAlreadySealed += 1
              continue
            }

            turnsNeedingBackfill += 1

            const origReqAndWs = yield* decryptDurableTurnRequest(
              storeOpts,
              turnCtx,
              turnDoc.turnId,
              turnDoc.request,
              turnDoc.workspace
            )
            const origSnapshot = yield* decryptTurnSnapshotPayload(
              storeOpts,
              turnCtx,
              turnDoc.turnId,
              turnDoc.snapshot
            )
            const origError = yield* decryptSessionFieldString(storeOpts, {
              tableName: "turns",
              ctx: turnCtx,
              recordId: turnDoc.turnId,
              subPurpose: "error",
              stored: turnDoc.error
            })

            let nextRequest: DurableTurnRequest | undefined
            let nextWorkspace: string | undefined
            if (needsReq) {
              const encReq = yield* encryptDurableTurnRequest(
                storeOpts,
                turnCtx,
                turnDoc.turnId,
                turnDoc.request,
                turnDoc.workspace || turnDoc.request.cwd
              )
              if (!encReq.encrypted || !isVaultCryptoV2Envelope(encReq.request.task)) {
                return yield* Effect.fail(
                  new EventStoreError(
                    `Refusing backfill: turn ${turnDoc.turnId} request did not encrypt to oa_v2`,
                    500
                  )
                )
              }
              nextRequest = encReq.request
              nextWorkspace = encReq.workspace
            } else if (needsWsOnly) {
              const wsEnc = yield* encryptSessionFieldString(storeOpts, {
                tableName: "turns",
                ctx: turnCtx,
                recordId: turnDoc.turnId,
                subPurpose: "workspace",
                plaintext: turnDoc.workspace
              })
              nextWorkspace = wsEnc.value
            }

            let nextSnapshot: TurnCheckpointSnapshot | undefined
            if (needsSnap) {
              const snapEnc = yield* encryptTurnSnapshotForBackfill(
                storeOpts,
                turnCtx,
                turnDoc.turnId,
                turnDoc.checkpointRef,
                turnDoc.snapshot
              )
              if (snapEnc.encrypted) nextSnapshot = snapEnc.snapshot
            }

            let nextError: string | undefined
            if (needsErr) {
              const errEnc = yield* encryptSessionFieldString(storeOpts, {
                tableName: "turns",
                ctx: turnCtx,
                recordId: turnDoc.turnId,
                subPurpose: "error",
                plaintext: turnDoc.error
              })
              nextError = errEnc.value
            }

            const candidateRequest = nextRequest ?? turnDoc.request
            const candidateWorkspace = nextWorkspace ?? turnDoc.workspace
            const candidateSnapshot = nextSnapshot ?? turnDoc.snapshot
            const candidateError = nextError ?? turnDoc.error

            const decReqAndWs = yield* decryptDurableTurnRequest(
              storeOpts,
              turnCtx,
              turnDoc.turnId,
              candidateRequest,
              candidateWorkspace
            )
            const decSnapshot = yield* decryptTurnSnapshotPayload(
              storeOpts,
              turnCtx,
              turnDoc.turnId,
              candidateSnapshot
            )
            const decError = yield* decryptSessionFieldString(storeOpts, {
              tableName: "turns",
              ctx: turnCtx,
              recordId: turnDoc.turnId,
              subPurpose: "error",
              stored: candidateError
            })

            const expectedHydratedWs = origReqAndWs.workspace || origReqAndWs.request.cwd
            const actualHydratedWs = decReqAndWs.workspace || decReqAndWs.request.cwd
            if (
              stableJson(decReqAndWs.request) !== stableJson(origReqAndWs.request) ||
              actualHydratedWs !== expectedHydratedWs ||
              stableJson(decSnapshot) !== stableJson(origSnapshot) ||
              decError !== origError
            ) {
              return yield* Effect.fail(
                new EventStoreError(
                  `Round-trip mismatch before patching turn ${turnDoc.turnId}`,
                  500
                )
              )
            }

            if (!dryRun) {
              const patched = yield* db
                .transaction(
                  Effect.gen(function* () {
                    const liveRows = yield* queryCatalogDocs<TurnSqlDoc>(
                      db,
                      turnsTable,
                      `WHERE ${q("id")} = ? LIMIT 1`,
                      [turnDoc._id]
                    )
                    const live = liveRows[0]
                    if (!live || live.updatedMs !== turnDoc.updatedMs) {
                      return false
                    }
                    yield* upsertCatalogDoc<TurnSqlDoc>(
                      db,
                      turnsTable,
                      {
                        ...live,
                        request: candidateRequest,
                        workspace: candidateWorkspace,
                        snapshot: candidateSnapshot,
                        error: candidateError
                      },
                      live.updatedMs
                    )
                    return true
                  })
                )
                .pipe(Effect.mapError(mapSqlToEventStoreError))

              if (patched) turnsPatched += 1
              else turnsCasSkipped += 1
            }
          }
        }

        // ---- 3. TurnEvents (paginated by sequence) ----
        let lastSeq = 0
        for (;;) {
          const evRows = yield* queryCatalogDocs<TurnEventSqlDoc>(
            db,
            turnEventsTable,
            `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? AND ${q("sequence")} > ? ORDER BY ${q("sequence")} ASC LIMIT ?`,
            [convDoc.accountId, convDoc.externalId, lastSeq, Math.min(pageSize * 2, 200)]
          ).pipe(Effect.mapError(mapSqlToEventStoreError))

          if (evRows.length === 0) break

          for (const evDoc of evRows) {
            lastSeq = evDoc.sequence
            eventsScanned += 1
            const evCtx: SessionTenantContext = {
              accountId: evDoc.accountId || convDoc.accountId,
              teamId: convDoc.teamId,
              encryptionTier: evDoc.encryptionTier ?? convDoc.encryptionTier,
              ciphertextEnvelope: evDoc.ciphertextEnvelope ?? convDoc.ciphertextEnvelope
            }
            if (isOpaqueE2eeContext(evCtx)) {
              eventsSkippedE2ee += 1
              continue
            }

            const needsText = evDoc.text.length > 0 && !isAlreadySealedPayload(evDoc.text)
            const needsToolArgs =
              evDoc.toolArgs.length > 0 && !isAlreadySealedPayload(evDoc.toolArgs)
            const needsDiff = evDoc.diff.length > 0 && !isAlreadySealedPayload(evDoc.diff)

            if (!needsText && !needsToolArgs && !needsDiff) {
              eventsAlreadySealed += 1
              continue
            }

            eventsNeedingBackfill += 1

            const encEv = yield* encryptTurnEventStrings(
              storeOpts,
              evCtx,
              evDoc.conversationId,
              evDoc.turnId,
              {
                ...(needsText ? { text: evDoc.text } : {}),
                ...(needsToolArgs ? { toolArgs: evDoc.toolArgs } : {}),
                ...(needsDiff ? { diff: evDoc.diff } : {})
              }
            )
            if (
              (needsText && !isVaultCryptoV2Envelope(encEv.text)) ||
              (needsToolArgs && !isVaultCryptoV2Envelope(encEv.toolArgs)) ||
              (needsDiff && !isVaultCryptoV2Envelope(encEv.diff))
            ) {
              return yield* Effect.fail(
                new EventStoreError(
                  `Refusing backfill: event ${evDoc.conversationId}#${evDoc.sequence} did not encrypt to oa_v2`,
                  500
                )
              )
            }

            const decEv = yield* decryptTurnEventStrings(
              storeOpts,
              evCtx,
              evDoc.conversationId,
              evDoc.turnId,
              {
                text: encEv.text ?? evDoc.text,
                toolArgs: encEv.toolArgs ?? evDoc.toolArgs,
                diff: encEv.diff ?? evDoc.diff
              }
            )
            if (
              decEv.text !== evDoc.text ||
              decEv.toolArgs !== evDoc.toolArgs ||
              decEv.diff !== evDoc.diff
            ) {
              return yield* Effect.fail(
                new EventStoreError(
                  `Round-trip mismatch before patching event ${evDoc.conversationId}#${evDoc.sequence}`,
                  500
                )
              )
            }

            if (!dryRun) {
              const patched = yield* db
                .transaction(
                  Effect.gen(function* () {
                    const liveRows = yield* queryCatalogDocs<TurnEventSqlDoc>(
                      db,
                      turnEventsTable,
                      `WHERE ${q("id")} = ? LIMIT 1`,
                      [evDoc._id]
                    )
                    const live = liveRows[0]
                    if (
                      !live ||
                      (needsText && live.text !== evDoc.text) ||
                      (needsToolArgs && live.toolArgs !== evDoc.toolArgs) ||
                      (needsDiff && live.diff !== evDoc.diff)
                    ) {
                      return false
                    }
                    yield* upsertCatalogDoc<TurnEventSqlDoc>(
                      db,
                      turnEventsTable,
                      {
                        ...live,
                        ...(needsText && encEv.text !== undefined ? { text: encEv.text } : {}),
                        ...(needsToolArgs && encEv.toolArgs !== undefined
                          ? { toolArgs: encEv.toolArgs }
                          : {}),
                        ...(needsDiff && encEv.diff !== undefined ? { diff: encEv.diff } : {})
                      },
                      live.createdMs
                    )
                    return true
                  })
                )
                .pipe(Effect.mapError(mapSqlToEventStoreError))

              if (patched) eventsPatched += 1
              else eventsCasSkipped += 1
            }
          }
        }
      }).pipe(
        Effect.catch((err) => {
          if (err.status === 423 && options.strict !== true) {
            conversationsSkippedCmekLocked += 1
            return Effect.void
          }
          return Effect.fail(err)
        })
      )

    let lastId = ""
    for (;;) {
      const clauses: Array<string> = []
      const params: Array<unknown> = []
      if (options.accountId) {
        clauses.push(`${q("account_id")} = ?`)
        params.push(options.accountId)
      }
      if (options.conversationId) {
        clauses.push(`${q("external_id")} = ?`)
        params.push(options.conversationId)
      }
      if (lastId.length > 0) {
        clauses.push(`${q("id")} > ?`)
        params.push(lastId)
      }
      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")} ` : ""
      params.push(pageSize)

      const convRows = yield* queryCatalogDocs<ConversationSqlDoc>(
        db,
        conversationsTable,
        `${whereSql}ORDER BY ${q("id")} ASC LIMIT ?`,
        params
      ).pipe(Effect.mapError(mapSqlToEventStoreError))

      if (convRows.length === 0) break
      for (const convDoc of convRows) {
        lastId = convDoc._id
        yield* processConversation(convDoc)
        options.onProgress?.(snapshotStats())
      }
    }

    return snapshotStats()
  })
