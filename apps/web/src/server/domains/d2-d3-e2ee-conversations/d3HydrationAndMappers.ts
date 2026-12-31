/**
 * Domain D3 SQL Row <-> Wire Hydration, `> 1,000`-Event Atomic `ON DELETE CASCADE`
 * Conversation Deletion + `storage_blobs` Cleanup, `stream_deltas`, and Reactive Snapshot
 * Assembly (`#15132`).
 */
import {
  CC_EVENT_SCHEMA,
  type CloudChatEvent,
  type ConversationSummary
} from "@openagentsinc/shared/cloud-wire.ts"
import { stripStoredToolOutputMedia } from "@openagentsinc/shared/snapshot-compaction.ts"
import {
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL,
  type DurableTurnRecord
} from "@openagentsinc/shared/turn-recovery.ts"
import type { DbApi, LiveQueryInvalidatorApi } from "@openagentsinc/server-core/server"
import { Effect } from "effect"
import {
  type BlobRegistryApi,
  conversationsTable,
  streamDeltasTable,
  turnEventsTable,
  turnsTable
} from "../../db/index.ts"
import {
  EventStoreError,
  type RawStoredSessionInspection
} from "../../sessionEventCompaction.ts"
import {
  decryptConversationStrings,
  decryptDurableTurnRequest,
  decryptSessionFieldString,
  decryptTurnEventStrings,
  decryptTurnSnapshotPayload,
  type SessionEventStoreOptions,
  type SessionTenantContext
} from "../../sessionEventCrypto.ts"
import {
  type ConversationSqlDoc,
  findAccessibleConversationDocSql,
  mapSqlToEventStoreError,
  rehydrateTurnCheckpointBlob,
  rehydrateTurnEventBlob,
  STREAM_DELTAS_MAX_ROWS,
  type StreamDeltaSqlDoc,
  type TurnEventSqlDoc,
  type TurnSqlDoc
} from "./conversationAccessSql.ts"
import { queryCatalogDocs, queryFirstCatalogDoc, upsertCatalogDoc } from "./runtimeEnv.ts"

export const convDocTenantCtx = (doc: ConversationSqlDoc): SessionTenantContext => ({
  accountId: doc.accountId,
  teamId: doc.teamId,
  encryptionTier: doc.encryptionTier,
  ciphertextEnvelope: doc.ciphertextEnvelope
})

export const conversationDocToSummaryRaw = (doc: ConversationSqlDoc): ConversationSummary => ({
  id: doc.externalId,
  account: doc.accountId,
  revision: doc.revision,
  title: doc.title,
  ...(doc.triageSummary !== undefined ? { triageSummary: doc.triageSummary } : {}),
  ...(doc.blockedQuestion !== undefined ? { blockedQuestion: doc.blockedQuestion } : {}),
  sourceDevice: doc.sourceDevice,
  workspace: doc.workspace,
  ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
  ...(doc.projectId !== undefined ? { projectId: doc.projectId } : {}),
  ...(doc.access !== undefined ? { access: doc.access } : {}),
  ...(doc.memberAccountIds !== undefined ? { memberAccountIds: [...doc.memberAccountIds] } : {}),
  ...(doc.isShared !== undefined ? { isShared: doc.isShared } : {}),
  ...(doc.executionTarget === "cloud" || doc.executionTarget === "desktop"
    ? { executionTarget: doc.executionTarget }
    : {}),
  ...(doc.desktopHostId !== undefined && doc.desktopHostId.trim().length > 0
    ? { desktopHostId: doc.desktopHostId.trim() }
    : {}),
  ...(doc.branchName !== undefined && doc.branchName.trim().length > 0
    ? { branchName: doc.branchName.trim() }
    : {}),
  ...(doc.encryptionTier !== undefined ? { encryptionTier: doc.encryptionTier } : {}),
  ...(doc.keyEpoch !== undefined ? { keyEpoch: doc.keyEpoch } : {}),
  ...(doc.ciphertextEnvelope !== undefined ? { ciphertextEnvelope: doc.ciphertextEnvelope } : {}),
  ...(doc.deviceId !== undefined ? { deviceId: doc.deviceId } : {}),
  pinned: doc.pinned,
  archived: doc.archived,
  ...(doc.archivedAtMs !== undefined ? { archivedAtMs: doc.archivedAtMs } : {}),
  ...(doc.settledAtMs !== undefined ? { settledAtMs: doc.settledAtMs } : {}),
  ...(doc.snoozedUntilMs !== undefined ? { snoozedUntilMs: doc.snoozedUntilMs } : {}),
  ...(doc.autoSettleOptOut !== undefined ? { autoSettleOptOut: doc.autoSettleOptOut } : {}),
  ...(doc.forkedFromConversationId !== undefined
    ? { forkedFromConversationId: doc.forkedFromConversationId }
    : {}),
  ...(doc.forkedAtTurnId !== undefined ? { forkedAtTurnId: doc.forkedAtTurnId } : {}),
  ...(doc.lastReadAtMs !== undefined ? { lastReadAtMs: doc.lastReadAtMs } : {}),
  ...(doc.unread !== undefined ? { unread: doc.unread } : {}),
  ...(doc.parentSessionId !== undefined ? { parentSessionId: doc.parentSessionId } : {}),
  ...(doc.isSideChat !== undefined ? { isSideChat: doc.isSideChat } : {}),
  lastEventId: doc.lastEventSeq,
  ...(doc.activeTurnId !== undefined && doc.activeTurnId.length > 0
    ? { activeTurnId: doc.activeTurnId }
    : {}),
  createdAtMs: doc.createdMs,
  updatedAtMs: doc.updatedMs
})

export const hydrateConversationDoc = (
  options: SessionEventStoreOptions | undefined,
  doc: ConversationSqlDoc
): Effect.Effect<ConversationSummary, EventStoreError> =>
  Effect.gen(function* () {
    const ctx = convDocTenantCtx(doc)
    const dec = yield* decryptConversationStrings(options, ctx, doc.externalId, {
      title: doc.title,
      triageSummary: doc.triageSummary,
      blockedQuestion: doc.blockedQuestion
    })
    return {
      ...conversationDocToSummaryRaw(doc),
      title: dec.title,
      ...(dec.triageSummary !== undefined ? { triageSummary: dec.triageSummary } : {}),
      ...(dec.blockedQuestion !== undefined ? { blockedQuestion: dec.blockedQuestion } : {})
    }
  })

export const turnEventDocToCloudEventRaw = (doc: TurnEventSqlDoc): CloudChatEvent => ({
  schema: CC_EVENT_SCHEMA,
  eventId: doc.sequence,
  conversation: doc.conversationId,
  turn: doc.turnId,
  sequence: doc.sequence,
  kind: doc.kind,
  text: doc.text,
  toolId: doc.toolId,
  toolName: doc.toolName,
  toolArgs: doc.toolArgs,
  diff: doc.diff,
  failed: doc.failed,
  approvalStatus: doc.approvalStatus,
  ...(doc.ticket !== undefined ? { ticket: doc.ticket } : {}),
  ...(doc.question !== undefined ? { question: doc.question } : {}),
  ...(doc.options !== undefined ? { options: [...doc.options] } : {}),
  compute: doc.compute,
  model: doc.model,
  costMsat: doc.costMsat,
  sourceDevice: doc.sourceDevice,
  workspace: doc.workspace,
  usage: doc.usage,
  stopReason: doc.stopReason,
  ...(doc.encryptionTier !== undefined ? { encryptionTier: doc.encryptionTier } : {}),
  ...(doc.keyEpoch !== undefined ? { keyEpoch: doc.keyEpoch } : {}),
  ...(doc.ciphertextEnvelope !== undefined ? { ciphertextEnvelope: doc.ciphertextEnvelope } : {}),
  ...(doc.deviceId !== undefined ? { deviceId: doc.deviceId } : {}),
  ...(doc.deviceOpSeq !== undefined ? { deviceOpSeq: doc.deviceOpSeq } : {}),
  createdAtMs: doc.createdMs
})

export const hydrateTurnEventDoc = (
  options: SessionEventStoreOptions | undefined,
  blobRegistry: BlobRegistryApi | undefined,
  doc: TurnEventSqlDoc,
  ctx: SessionTenantContext
): Effect.Effect<CloudChatEvent, EventStoreError> =>
  Effect.gen(function* () {
    const blobHydrated = yield* rehydrateTurnEventBlob(blobRegistry, doc)
    const eventCtx: SessionTenantContext = {
      ...ctx,
      accountId: doc.accountId || ctx.accountId,
      encryptionTier: doc.encryptionTier ?? ctx.encryptionTier,
      ciphertextEnvelope: doc.ciphertextEnvelope ?? ctx.ciphertextEnvelope
    }
    const dec = yield* decryptTurnEventStrings(
      options,
      eventCtx,
      doc.conversationId,
      doc.turnId,
      {
        text: blobHydrated.text,
        toolArgs: doc.toolArgs,
        diff: blobHydrated.diff
      }
    )
    const built: CloudChatEvent = {
      ...turnEventDocToCloudEventRaw(doc),
      text: dec.text,
      toolArgs: dec.toolArgs,
      diff: dec.diff
    }
    return built.kind === "tool_result" ? stripStoredToolOutputMedia(built) : built
  })

export const turnDocToDurableRecordRaw = (doc: TurnSqlDoc): DurableTurnRecord => ({
  id: doc.turnId,
  account: doc.accountId,
  conversation: doc.conversationId,
  ordinal: doc.ordinal,
  state: doc.state,
  stopRequested: doc.stopRequested,
  request: doc.request,
  snapshot: doc.snapshot,
  ...(doc.checkpointRef !== undefined ? { checkpointRef: doc.checkpointRef } : {}),
  model: doc.model,
  compute: doc.compute,
  workspace: doc.workspace,
  stopReason: doc.stopReason,
  error: doc.error,
  createdAtMs: doc.createdMs,
  updatedAtMs: doc.updatedMs
})

export const hydrateTurnDoc = (
  options: SessionEventStoreOptions | undefined,
  blobRegistry: BlobRegistryApi | undefined,
  doc: TurnSqlDoc,
  ctx: SessionTenantContext
): Effect.Effect<DurableTurnRecord, EventStoreError> =>
  Effect.gen(function* () {
    const turnCtx: SessionTenantContext = {
      ...ctx,
      accountId: doc.accountId || ctx.accountId,
      encryptionTier: doc.encryptionTier ?? ctx.encryptionTier,
      ciphertextEnvelope: doc.ciphertextEnvelope ?? ctx.ciphertextEnvelope
    }
    const blobSnapshot = yield* rehydrateTurnCheckpointBlob(blobRegistry, doc)
    const reqAndWs = yield* decryptDurableTurnRequest(
      options,
      turnCtx,
      doc.turnId,
      doc.request,
      doc.workspace
    )
    const snapshot = yield* decryptTurnSnapshotPayload(
      options,
      turnCtx,
      doc.turnId,
      blobSnapshot
    )
    const error = yield* decryptSessionFieldString(options, {
      tableName: "turns",
      ctx: turnCtx,
      recordId: doc.turnId,
      subPurpose: "error",
      stored: doc.error
    })
    return {
      ...turnDocToDurableRecordRaw(doc),
      request: reqAndWs.request,
      workspace: reqAndWs.workspace,
      snapshot,
      error
    }
  })

export interface DeleteConversationCascadeResult {
  readonly deleted: boolean
  readonly conversationId: string
  readonly deletedBlobIds: ReadonlyArray<string>
}

/**
 * Deletes a conversation and ALL child `turns`, `turn_events`, and `stream_deltas`
 * via 1 atomic `DELETE FROM conversations` (`ON DELETE CASCADE`) SQL statement,
 * invalidates `LiveQuery` topics on `afterCommit`, and purges all referenced
 * `storage_blobs` (`blob_storage_id` + `checkpoint_storage_id`).
 */
export const deleteConversationCascadeSql = (params: {
  readonly db: DbApi
  readonly blobRegistry?: BlobRegistryApi | undefined
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
  readonly accountId: string
  readonly conversationId: string
  readonly options?: SessionEventStoreOptions | undefined
}): Effect.Effect<DeleteConversationCascadeResult, EventStoreError> =>
  Effect.gen(function* () {
    const { db, blobRegistry, liveQueryInvalidator, accountId, conversationId, options } = params
    const q = db.quoteIdent

    const txOut = yield* db
      .transaction(
        Effect.gen(function* () {
          const conv = yield* findAccessibleConversationDocSql(
            db,
            accountId,
            conversationId,
            true,
            options
          )
          if (conv === null) {
            return {
              deleted: false as const,
              blobIds: [] as ReadonlyArray<string>
            }
          }

          const ownerAccountId = conv.accountId
          const externalId = conv.externalId

          const eventBlobRows = yield* db.query<{ readonly blob_storage_id: string }>(
            `SELECT ${q("blob_storage_id")} FROM ${q(turnEventsTable.sqlName)} WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? AND ${q("blob_storage_id")} IS NOT NULL`,
            [ownerAccountId, externalId]
          )
          const checkpointBlobRows = yield* db.query<{ readonly checkpoint_storage_id: string }>(
            `SELECT ${q("checkpoint_storage_id")} FROM ${q(turnsTable.sqlName)} WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? AND ${q("checkpoint_storage_id")} IS NOT NULL`,
            [ownerAccountId, externalId]
          )

          const blobSet = new Set<string>()
          for (const r of eventBlobRows) {
            if (typeof r.blob_storage_id === "string" && r.blob_storage_id.length > 0) {
              blobSet.add(r.blob_storage_id)
            }
          }
          for (const r of checkpointBlobRows) {
            if (
              typeof r.checkpoint_storage_id === "string" &&
              r.checkpoint_storage_id.length > 0
            ) {
              blobSet.add(r.checkpoint_storage_id)
            }
          }

          // Single atomic DELETE — ON DELETE CASCADE cleans turns, turn_events, and stream_deltas!
          const delRes = yield* db.exec(
            `DELETE FROM ${q(conversationsTable.sqlName)} WHERE ${q("account_id")} = ? AND ${q("external_id")} = ?`,
            [ownerAccountId, externalId],
            { role: "write" }
          )

          if (delRes.rowCount > 0 && liveQueryInvalidator !== undefined) {
            const topics = [
              `conversations:account:${ownerAccountId}`,
              `conversation:snapshot:${externalId}`,
              ...(conv.teamId ? [`conversations:team:${conv.teamId}`] : [])
            ]
            yield* liveQueryInvalidator.invalidateTopics(topics)
          }

          return {
            deleted: delRes.rowCount > 0,
            blobIds: [...blobSet]
          }
        })
      )
      .pipe(Effect.mapError(mapSqlToEventStoreError))

    if (txOut.deleted && blobRegistry !== undefined && txOut.blobIds.length > 0) {
      for (const blobId of txOut.blobIds) {
        yield* blobRegistry.deleteBlob(blobId).pipe(Effect.ignore)
      }
    }

    return {
      deleted: txOut.deleted,
      conversationId,
      deletedBlobIds: txOut.blobIds
    }
  })

export const appendStreamDeltaSql = (params: {
  readonly db: DbApi
  readonly accountId: string
  readonly conversationId: string
  readonly turnId: string
  readonly deltaSeq: number
  readonly kind: "text_delta" | "thinking_delta" | "tool_progress"
  readonly text: string
  readonly encryptionTier?: StreamDeltaSqlDoc["encryptionTier"]
  readonly keyEpoch?: number | undefined
  readonly ciphertextEnvelope?: string | undefined
  readonly deviceId?: string | undefined
  readonly deviceOpSeq?: number | undefined
  readonly createdMs?: number | undefined
}): Effect.Effect<StreamDeltaSqlDoc, EventStoreError> => {
  const now = params.createdMs ?? Date.now()
  return upsertCatalogDoc<StreamDeltaSqlDoc>(
    params.db,
    streamDeltasTable,
    {
      accountId: params.accountId,
      conversationId: params.conversationId,
      turnId: params.turnId,
      deltaSeq: params.deltaSeq,
      kind: params.kind,
      text: params.text,
      ...(params.encryptionTier !== undefined ? { encryptionTier: params.encryptionTier } : {}),
      ...(params.keyEpoch !== undefined ? { keyEpoch: params.keyEpoch } : {}),
      ...(params.ciphertextEnvelope !== undefined
        ? { ciphertextEnvelope: params.ciphertextEnvelope }
        : {}),
      ...(params.deviceId !== undefined ? { deviceId: params.deviceId } : {}),
      ...(params.deviceOpSeq !== undefined ? { deviceOpSeq: params.deviceOpSeq } : {}),
      createdMs: now
    },
    now
  ).pipe(Effect.mapError(mapSqlToEventStoreError))
}

export const listStreamDeltasSql = (params: {
  readonly db: DbApi
  readonly ownerAccountId: string
  readonly turnId: string
  readonly limit?: number | undefined
}): Effect.Effect<ReadonlyArray<StreamDeltaSqlDoc>, EventStoreError> => {
  const q = params.db.quoteIdent
  const cap = Math.min(Math.max(Math.trunc(params.limit ?? STREAM_DELTAS_MAX_ROWS), 1), STREAM_DELTAS_MAX_ROWS)
  return queryCatalogDocs<StreamDeltaSqlDoc>(
    params.db,
    streamDeltasTable,
    `WHERE ${q("account_id")} = ? AND ${q("turn_id")} = ? ORDER BY ${q("delta_seq")} ASC LIMIT ?`,
    [params.ownerAccountId, params.turnId, cap]
  ).pipe(Effect.mapError(mapSqlToEventStoreError))
}

export const clearStreamDeltasForTurnSql = (
  db: DbApi,
  ownerAccountId: string,
  turnId: string
): Effect.Effect<number, EventStoreError> => {
  const q = db.quoteIdent
  return db
    .exec(
      `DELETE FROM ${q(streamDeltasTable.sqlName)} WHERE ${q("account_id")} = ? AND ${q("turn_id")} = ?`,
      [ownerAccountId, turnId],
      { role: "write" }
    )
    .pipe(
      Effect.map((r) => r.rowCount),
      Effect.mapError(mapSqlToEventStoreError)
    )
}

export interface SessionSnapshotWireResult {
  readonly conversation: ConversationSummary | null
  readonly events: ReadonlyArray<CloudChatEvent>
  readonly streamDeltas: ReadonlyArray<StreamDeltaSqlDoc>
  readonly latestTurn: DurableTurnRecord | null
}

/**
 * Loads the canonical reactive `snapshots:getSessionSnapshot` payload from SQL,
 * hydrating offloaded `>128 KiB` event blobs & `>64 KiB` turn checkpoints and
 * optional Pro Cloud KMS envelopes while keeping `OA3E` v3 `e2ee_pq` envelopes opaque.
 */
export const getSessionSnapshotWireSql = (params: {
  readonly db: DbApi
  readonly blobRegistry?: BlobRegistryApi | undefined
  readonly options?: SessionEventStoreOptions | undefined
  readonly accountId: string
  readonly conversationId: string
}): Effect.Effect<SessionSnapshotWireResult, EventStoreError> =>
  Effect.gen(function* () {
    const { db, blobRegistry, options, accountId, conversationId } = params
    const q = db.quoteIdent

    const convDoc = yield* findAccessibleConversationDocSql(
      db,
      accountId,
      conversationId,
      false,
      options
    ).pipe(Effect.mapError(mapSqlToEventStoreError))

    if (convDoc === null) {
      return {
        conversation: null,
        events: [],
        streamDeltas: [],
        latestTurn: null
      }
    }

    const ownerAccountId = convDoc.accountId
    const ctx = convDocTenantCtx(convDoc)
    const conversation = yield* hydrateConversationDoc(options, convDoc)

    const rawEvents = yield* queryCatalogDocs<TurnEventSqlDoc>(
      db,
      turnEventsTable,
      `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? ORDER BY ${q("sequence")} ASC LIMIT 4096`,
      [ownerAccountId, convDoc.externalId]
    ).pipe(Effect.mapError(mapSqlToEventStoreError))

    const events: Array<CloudChatEvent> = []
    for (const evDoc of rawEvents) {
      events.push(yield* hydrateTurnEventDoc(options, blobRegistry, evDoc, ctx))
    }

    const latestTurnDoc = yield* queryFirstCatalogDoc<TurnSqlDoc>(
      db,
      turnsTable,
      `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? ORDER BY ${q("ordinal")} DESC`,
      [ownerAccountId, convDoc.externalId]
    ).pipe(Effect.mapError(mapSqlToEventStoreError))

    const latestTurn =
      latestTurnDoc !== null
        ? yield* hydrateTurnDoc(options, blobRegistry, latestTurnDoc, ctx)
        : null

    const activeTurnId =
      convDoc.activeTurnId ??
      (latestTurnDoc !== null &&
      (latestTurnDoc.state === TURN_STATE_RUNNING ||
        latestTurnDoc.state === TURN_STATE_WAITING_APPROVAL)
        ? latestTurnDoc.turnId
        : undefined)

    const streamDeltas =
      activeTurnId !== undefined && activeTurnId.length > 0
        ? yield* listStreamDeltasSql({
            db,
            ownerAccountId,
            turnId: activeTurnId
          })
        : []

    return {
      conversation,
      events,
      streamDeltas,
      latestTurn
    }
  })

export const loadRawStoredSessionInspectionSql = (params: {
  readonly db: DbApi
  readonly accountId: string
  readonly conversationId: string
  readonly options?: SessionEventStoreOptions | undefined
}): Effect.Effect<RawStoredSessionInspection> =>
  Effect.gen(function* () {
    const q = params.db.quoteIdent
    const convDoc = yield* findAccessibleConversationDocSql(
      params.db,
      params.accountId,
      params.conversationId,
      false,
      params.options
    )
    if (convDoc === null) {
      return { conversation: null, turns: [], events: [] }
    }
    const rawTurns = yield* queryCatalogDocs<TurnSqlDoc>(
      params.db,
      turnsTable,
      `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? ORDER BY ${q("ordinal")} ASC`,
      [convDoc.accountId, convDoc.externalId]
    )
    const rawEvents = yield* queryCatalogDocs<TurnEventSqlDoc>(
      params.db,
      turnEventsTable,
      `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? ORDER BY ${q("sequence")} ASC`,
      [convDoc.accountId, convDoc.externalId]
    )
    return {
      conversation: conversationDocToSummaryRaw(convDoc),
      turns: rawTurns.map(turnDocToDurableRecordRaw),
      events: rawEvents.map(turnEventDocToCloudEventRaw)
    }
  }).pipe(Effect.orElseSucceed(() => ({ conversation: null, turns: [], events: [] })))
