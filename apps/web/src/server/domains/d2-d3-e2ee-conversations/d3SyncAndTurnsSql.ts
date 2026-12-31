/**
 * Domain D3 Sync Idempotency (`sync_operations` + `OA3E` device/epoch gates) and
 * Durable Turn State Machine (`turns` + `>64 KiB` `checkpointStorageId` offload) (`#15132`).
 */
import { createHash } from "node:crypto"
import {
  CC_SYNC_REPLY_SCHEMA,
  isComputeValid,
  makeConversationId,
  makeTurnId,
  type CloudSyncEventInput,
  type CloudSyncReply
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  TURN_STATE_CANCELLED,
  TURN_STATE_COMPLETED,
  TURN_STATE_FAILED,
  TURN_STATE_ROLLED_BACK,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL,
  type DurableTurnRecord,
  type TurnCheckpointSnapshot
} from "@openagentsinc/shared/turn-recovery.ts"
import type { DbApi } from "@openagentsinc/server-core/server"
import { Effect, Option, Schema } from "effect"
import {
  type BlobRegistryApi,
  conversationsTable,
  syncOperationsTable,
  turnsTable
} from "../../db/index.ts"
import { EventStoreError, type SessionEventStoreApi } from "../../sessionEventCompaction.ts"
import {
  encryptDurableTurnRequest,
  encryptSessionFieldString,
  encryptTurnGitCheckpointPayload,
  encryptWorkspaceCheckpointPayload,
  prepareSyncRequestEventsForEncryption,
  type SessionTenantContext
} from "../../sessionEventCrypto.ts"
import {
  type ConversationSqlDoc,
  findAccessibleConversationDocSql,
  findAccessibleTurnDocSql,
  mapSqlToEventStoreError,
  maybeOffloadTurnCheckpointSnapshot,
  rehydrateTurnCheckpointBlob,
  type SyncOperationSqlDoc,
  type TurnSqlDoc
} from "./conversationAccessSql.ts"
import {
  clearStreamDeltasForTurnSql,
  convDocTenantCtx,
  hydrateTurnDoc
} from "./d3HydrationAndMappers.ts"
import type { EffuseSessionEventStoreConfig } from "./d3SessionEventStoreSql.ts"
import {
  checkE2eeSyncPreconditionsSql,
  computeSyncOperationDigest,
  recordCommittedDeviceOpSeqSql
} from "./e2eeDevicesRepo.ts"
import {
  queryCatalogDocs,
  queryFirstCatalogDoc,
  upsertCatalogDoc
} from "./runtimeEnv.ts"

const sha256Hex = (raw: string): string => createHash("sha256").update(raw, "utf8").digest("hex")

const SyncReplyJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    schema: Schema.String,
    conversation: Schema.String,
    turn: Schema.String,
    revision: Schema.Number,
    lastEventId: Schema.optional(Schema.Number),
    lastEventSeq: Schema.optional(Schema.Number),
    replayed: Schema.Boolean
  })
)

export interface D3SyncAndTurnsDeps {
  readonly config: EffuseSessionEventStoreConfig
  readonly db: DbApi
  readonly blobRegistry?: BlobRegistryApi | undefined
  readonly ensureConversation: SessionEventStoreApi["ensureConversation"]
  readonly appendEvent: SessionEventStoreApi["appendEvent"]
  readonly updateConversationMeta: SessionEventStoreApi["updateConversationMeta"]
  readonly invalidateConvTopics: (
    ownerAccountId: string,
    conversationId: string,
    opts?: { readonly includeSidebar?: boolean | undefined; readonly teamId?: string | undefined }
  ) => Effect.Effect<void>
}

export function buildD3SyncAndTurnsMethods(
  deps: D3SyncAndTurnsDeps
): Pick<
  SessionEventStoreApi,
  | "applySync"
  | "recordTurnStart"
  | "markTurnStopRequested"
  | "saveTurnCheckpoint"
  | "updateTurnState"
  | "getLatestTurn"
  | "listTurns"
  | "saveTurnGitCheckpoint"
> {
  const {
    config,
    db,
    blobRegistry,
    ensureConversation,
    appendEvent,
    updateConversationMeta,
    invalidateConvTopics
  } = deps
  const q = db.quoteIdent

  return {
    applySync: (account, req) =>
      Effect.gen(function* () {
        const operation = req.operation.trim()
        if (operation.length === 0) {
          return yield* Effect.fail(new EventStoreError("sync operation must be non-empty", 400))
        }
        const compute = (req.compute ?? "cloud") as "cloud" | "local" | "sandbox"
        const costMsat = req.costMsat ?? 0
        if (!isComputeValid(compute, costMsat)) {
          return yield* Effect.fail(
            new EventStoreError(
              `Invalid compute/cost provenance: compute=${compute}, costMsat=${costMsat}`,
              400
            )
          )
        }

        const convId = req.conversation.trim() || makeConversationId()
        const turnId = req.turn && req.turn.trim().length > 0 ? req.turn.trim() : makeTurnId()
        const digest = computeSyncOperationDigest(req)
        const hasCiphertextEnvelope =
          (req.ciphertextEnvelope !== undefined && req.ciphertextEnvelope.length > 0) ||
          (req.events ?? []).some(
            (ev) => ev.ciphertextEnvelope !== undefined && ev.ciphertextEnvelope.length > 0
          )

        const precheck = yield* checkE2eeSyncPreconditionsSql(db, {
          accountId: account,
          deviceId: req.deviceId,
          deviceOpSeq: req.deviceOpSeq,
          keyEpoch: req.keyEpoch,
          encryptionTier: req.encryptionTier,
          hasCiphertextEnvelope
        }).pipe(Effect.mapError(mapSqlToEventStoreError))

        if (precheck.kind === "device_revoked") {
          return yield* Effect.fail(
            new EventStoreError(`Device ${precheck.deviceId} has been revoked`, 401, {
              code: "DEVICE_REVOKED"
            })
          )
        }
        if (precheck.kind === "epoch_stale") {
          return yield* Effect.fail(
            new EventStoreError(
              `Key epoch ${precheck.providedEpoch} is stale (minWriteEpoch=${precheck.minWriteEpoch}, currentEpoch=${precheck.currentEpoch})`,
              409,
              { code: "EPOCH_STALE" }
            )
          )
        }
        if (precheck.kind === "replayed_op_seq") {
          const replayConv = yield* findAccessibleConversationDocSql(
            db,
            account,
            convId,
            false,
            config
          ).pipe(Effect.mapError(mapSqlToEventStoreError))
          return {
            schema: CC_SYNC_REPLY_SCHEMA,
            conversation: convId,
            turn: turnId,
            revision: replayConv?.revision ?? 0,
            lastEventId: replayConv?.lastEventSeq ?? 0,
            replayed: true
          }
        }

        const existingOp = yield* queryFirstCatalogDoc<SyncOperationSqlDoc>(
          db,
          syncOperationsTable,
          `WHERE ${q("account_id")} = ? AND ${q("operation")} = ?`,
          [account, operation]
        ).pipe(Effect.mapError(mapSqlToEventStoreError))

        if (existingOp !== null) {
          if (existingOp.digest !== digest) {
            return yield* Effect.fail(
              new EventStoreError(
                `Idempotency conflict for operation ${operation}: payload digest mismatch`,
                409,
                { code: "SYNC_CONFLICT" }
              )
            )
          }
          const parsedOpt = Schema.decodeUnknownOption(SyncReplyJsonSchema)(
            existingOp.responseJson
          )
          if (Option.isSome(parsedOpt)) {
            const p = parsedOpt.value
            return {
              schema: CC_SYNC_REPLY_SCHEMA,
              conversation: p.conversation,
              turn: p.turn,
              revision: p.revision,
              lastEventId: p.lastEventId ?? p.lastEventSeq ?? 0,
              replayed: true
            }
          }
        }

        let conv = yield* ensureConversation(account, convId, {
          title: req.title,
          teamId: req.teamId,
          encryptionTier: req.encryptionTier,
          keyEpoch: req.keyEpoch,
          ciphertextEnvelope: req.ciphertextEnvelope,
          deviceId: req.deviceId,
          workspace: req.workspace,
          sourceDevice: req.sourceDevice
        })

        const rawConvDoc = yield* findAccessibleConversationDocSql(
          db,
          account,
          convId,
          true,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))
        if (!rawConvDoc) {
          return yield* Effect.fail(new EventStoreError("Conversation not found", 404))
        }

        const syncCtx: SessionTenantContext = {
          ...convDocTenantCtx(rawConvDoc),
          encryptionTier: req.encryptionTier ?? rawConvDoc.encryptionTier,
          ciphertextEnvelope: req.ciphertextEnvelope ?? rawConvDoc.ciphertextEnvelope
        }

        const preparedSync = yield* prepareSyncRequestEventsForEncryption(
          config,
          syncCtx,
          convId,
          turnId,
          req
        )

        if (req.title !== undefined || req.pinned !== undefined || req.archived !== undefined) {
          conv = yield* updateConversationMeta(account, convId, {
            ...(req.title !== undefined ? { title: req.title } : {}),
            ...(req.pinned !== undefined ? { pinned: req.pinned } : {}),
            ...(req.archived !== undefined ? { archived: req.archived } : {}),
            ...(req.encryptionTier !== undefined ? { encryptionTier: req.encryptionTier } : {}),
            ...(req.keyEpoch !== undefined ? { keyEpoch: req.keyEpoch } : {}),
            ...(req.ciphertextEnvelope !== undefined
              ? { ciphertextEnvelope: req.ciphertextEnvelope }
              : {}),
            ...(req.deviceId !== undefined ? { deviceId: req.deviceId } : {})
          })
        }

        const eventsToAppend: Array<CloudSyncEventInput> = []
        if (preparedSync.anyEncrypted && preparedSync.events) {
          eventsToAppend.push(...preparedSync.events)
        } else {
          if (req.userText && req.userText.length > 0) {
            eventsToAppend.push({ kind: "user_message", text: req.userText })
          }
          for (const item of req.events ?? []) {
            const prev = eventsToAppend[eventsToAppend.length - 1]
            if (
              prev &&
              (item.kind === "text_delta" || item.kind === "thinking_delta") &&
              prev.kind === item.kind &&
              prev.ciphertextEnvelope === undefined &&
              item.ciphertextEnvelope === undefined &&
              req.ciphertextEnvelope === undefined
            ) {
              eventsToAppend[eventsToAppend.length - 1] = {
                ...prev,
                text: `${prev.text ?? ""}${item.text ?? ""}`
              }
            } else {
              eventsToAppend.push(item)
            }
          }
          if (
            req.error &&
            req.error.length > 0 &&
            !(req.events ?? []).some((e) => e.kind === "failed")
          ) {
            eventsToAppend.push({
              kind: "failed",
              text: req.error,
              failed: true,
              stopReason: req.stopReason ?? "failed"
            })
          } else if (
            req.output &&
            req.output.length > 0 &&
            !(req.events ?? []).some((e) => e.kind === "completed")
          ) {
            eventsToAppend.push({
              kind: "completed",
              text: req.output,
              stopReason: req.stopReason ?? "finished"
            })
          }
        }

        let lastEventId = conv.lastEventId
        for (const item of eventsToAppend) {
          const itemCostMsat =
            compute === "local"
              ? 0
              : typeof item.costMsat === "number" &&
                  Number.isInteger(item.costMsat) &&
                  item.costMsat >= 0
                ? item.costMsat
                : costMsat
          const ev = yield* appendEvent(account, {
            conversation: convId,
            turn: turnId,
            event: {
              ...item,
              ...(item.encryptionTier === undefined && req.encryptionTier !== undefined
                ? { encryptionTier: req.encryptionTier }
                : {}),
              ...(item.keyEpoch === undefined && req.keyEpoch !== undefined
                ? { keyEpoch: req.keyEpoch }
                : {}),
              ...(item.deviceId === undefined && req.deviceId !== undefined
                ? { deviceId: req.deviceId }
                : {}),
              ...(item.deviceOpSeq === undefined && req.deviceOpSeq !== undefined
                ? { deviceOpSeq: req.deviceOpSeq }
                : {})
            },
            compute,
            model: req.model,
            costMsat: itemCostMsat,
            sourceDevice: req.sourceDevice,
            workspace: req.workspace
          })
          lastEventId = ev.eventId
        }

        const latestConvDoc = yield* findAccessibleConversationDocSql(
          db,
          account,
          convId,
          false,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))

        const reply: CloudSyncReply = {
          schema: CC_SYNC_REPLY_SCHEMA,
          conversation: convId,
          turn: turnId,
          revision: latestConvDoc?.revision ?? conv.revision,
          lastEventId: latestConvDoc?.lastEventSeq ?? lastEventId,
          replayed: false
        }

        const now = Date.now()
        yield* db
          .transaction(
            Effect.gen(function* () {
              yield* recordCommittedDeviceOpSeqSql(db, {
                accountId: account,
                deviceId: req.deviceId,
                deviceOpSeq: req.deviceOpSeq,
                nowMs: now
              })
              yield* upsertCatalogDoc<SyncOperationSqlDoc>(
                db,
                syncOperationsTable,
                {
                  accountId: account,
                  operation,
                  digest,
                  responseJson: JSON.stringify(reply),
                  createdMs: now
                },
                now
              )
              yield* invalidateConvTopics(
                latestConvDoc?.accountId ?? conv.account,
                convId,
                { includeSidebar: true, teamId: latestConvDoc?.teamId ?? conv.teamId }
              )
            })
          )
          .pipe(Effect.mapError(mapSqlToEventStoreError))

        return reply
      }),

    recordTurnStart: (account, input) =>
      Effect.gen(function* () {
        const existedBefore =
          (yield* findAccessibleConversationDocSql(
            db,
            account,
            input.conversation,
            false,
            config
          ).pipe(Effect.mapError(mapSqlToEventStoreError))) !== null

        yield* ensureConversation(account, input.conversation, {
          workspace: input.workspace,
          sourceDevice: input.sourceDevice
        })

        const convDoc = yield* findAccessibleConversationDocSql(
          db,
          account,
          input.conversation,
          false,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))
        if (!convDoc) {
          return yield* Effect.fail(new EventStoreError("Conversation not found", 404))
        }

        const ownerAccount = convDoc.accountId
        const ctx = convDocTenantCtx(convDoc)

        const existingTurn = yield* queryFirstCatalogDoc<TurnSqlDoc>(
          db,
          turnsTable,
          `WHERE ${q("account_id")} = ? AND ${q("turn_id")} = ?`,
          [ownerAccount, input.id]
        ).pipe(Effect.mapError(mapSqlToEventStoreError))

        if (existingTurn !== null) {
          return yield* hydrateTurnDoc(config, blobRegistry, existingTurn, ctx)
        }

        const now = input.createdAtMs ?? Date.now()
        const plainWorkspace = input.workspace ?? input.request.cwd
        const encReq = yield* encryptDurableTurnRequest(
          config,
          ctx,
          input.id,
          input.request,
          plainWorkspace
        )
        const compute = input.compute ?? "sandbox"
        const model = input.model ?? input.request.model ?? ""

        const savedTurn = yield* db
          .transaction(
            Effect.gen(function* () {
              const lastTurn = yield* queryFirstCatalogDoc<TurnSqlDoc>(
                db,
                turnsTable,
                `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? ORDER BY ${q("ordinal")} DESC`,
                [ownerAccount, convDoc.externalId]
              )
              const ordinal = lastTurn !== null ? lastTurn.ordinal + 1 : 1
              const inserted = yield* upsertCatalogDoc<TurnSqlDoc>(
                db,
                turnsTable,
                {
                  accountId: ownerAccount,
                  turnId: input.id,
                  conversationId: convDoc.externalId,
                  ordinal,
                  operation: `turn_${input.id}`,
                  digest: sha256Hex(JSON.stringify(input.request)),
                  state: TURN_STATE_RUNNING,
                  stopRequested: false,
                  request: encReq.request,
                  snapshot: { resumeAttempts: 0 },
                  model,
                  compute,
                  costMsat: 0,
                  workspace: encReq.workspace,
                  stopReason: "",
                  error: "",
                  createdMs: now,
                  updatedMs: now
                },
                now
              )

              const liveConv =
                (yield* findAccessibleConversationDocSql(
                  db,
                  ownerAccount,
                  convDoc.externalId,
                  false,
                  config
                )) ?? convDoc

              yield* upsertCatalogDoc<ConversationSqlDoc>(
                db,
                conversationsTable,
                {
                  ...liveConv,
                  activeTurnId: input.id,
                  createdMs:
                    !existedBefore && input.createdAtMs !== undefined ? now : liveConv.createdMs,
                  updatedMs:
                    !existedBefore && input.createdAtMs !== undefined
                      ? now
                      : Math.max(liveConv.updatedMs, now)
                },
                now
              )

              yield* invalidateConvTopics(ownerAccount, convDoc.externalId, {
                includeSidebar: true,
                teamId: liveConv.teamId
              })
              return inserted
            })
          )
          .pipe(Effect.mapError(mapSqlToEventStoreError))

        return yield* hydrateTurnDoc(config, blobRegistry, savedTurn, ctx)
      }),

    markTurnStopRequested: (account, conversationId, turnId) =>
      db
        .transaction(
          Effect.gen(function* () {
            const now = Date.now()
            const conv = yield* findAccessibleConversationDocSql(
              db,
              account,
              conversationId,
              true,
              config
            )
            const ownerAccount = conv?.accountId ?? account
            if (turnId && turnId.length > 0) {
              const existing = yield* queryFirstCatalogDoc<TurnSqlDoc>(
                db,
                turnsTable,
                `WHERE ${q("account_id")} = ? AND ${q("turn_id")} = ?`,
                [ownerAccount, turnId]
              )
              if (!existing || existing.conversationId !== conversationId) return false
              yield* upsertCatalogDoc<TurnSqlDoc>(
                db,
                turnsTable,
                { ...existing, stopRequested: true, updatedMs: now },
                now
              )
              yield* invalidateConvTopics(ownerAccount, conversationId, {
                includeSidebar: false,
                teamId: conv?.teamId
              })
              return true
            }

            const recentTurns = yield* queryCatalogDocs<TurnSqlDoc>(
              db,
              turnsTable,
              `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? ORDER BY ${q("ordinal")} DESC LIMIT 20`,
              [ownerAccount, conversationId]
            )
            const target = recentTurns.find(
              (t) => t.state === TURN_STATE_RUNNING || t.state === TURN_STATE_WAITING_APPROVAL
            )
            if (!target) return false
            yield* upsertCatalogDoc<TurnSqlDoc>(
              db,
              turnsTable,
              { ...target, stopRequested: true, updatedMs: now },
              now
            )
            yield* invalidateConvTopics(ownerAccount, conversationId, {
              includeSidebar: false,
              teamId: conv?.teamId
            })
            return true
          })
        )
        .pipe(Effect.mapError(mapSqlToEventStoreError)),

    saveTurnCheckpoint: (account, turnId, checkpoint) =>
      Effect.gen(function* () {
        const existing = yield* findAccessibleTurnDocSql(db, account, turnId, true, config).pipe(
          Effect.mapError(mapSqlToEventStoreError)
        )
        if (!existing) return false
        const canAcceptCompleted = checkpoint.reason === "pre_exit"
        if (
          existing.state !== TURN_STATE_RUNNING &&
          existing.state !== TURN_STATE_WAITING_APPROVAL &&
          !(canAcceptCompleted && existing.state === TURN_STATE_COMPLETED)
        ) {
          return false
        }

        const convDoc = yield* findAccessibleConversationDocSql(
          db,
          existing.accountId,
          existing.conversationId,
          false,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))
        const ctx: SessionTenantContext = convDoc
          ? convDocTenantCtx(convDoc)
          : { accountId: existing.accountId }

        const currentFullSnap = yield* rehydrateTurnCheckpointBlob(blobRegistry, existing)
        const enc = yield* encryptWorkspaceCheckpointPayload(config, ctx, turnId, checkpoint)
        const nextFullSnap: TurnCheckpointSnapshot = {
          ...currentFullSnap,
          workspace: enc.checkpoint
        }
        const offloaded = yield* maybeOffloadTurnCheckpointSnapshot(
          blobRegistry,
          existing.accountId,
          nextFullSnap,
          existing.checkpointStorageId
        )

        const now = Math.max(existing.updatedMs, checkpoint.capturedAtMs)
        const { checkpointStorageId: _prevCkptId, ...turnRest } = existing
        yield* db
          .transaction(
            Effect.gen(function* () {
              yield* upsertCatalogDoc<TurnSqlDoc>(
                db,
                turnsTable,
                {
                  ...turnRest,
                  snapshot: offloaded.inlineSnapshot,
                  ...(offloaded.checkpointStorageId !== undefined
                    ? { checkpointStorageId: offloaded.checkpointStorageId }
                    : {}),
                  updatedMs: now
                },
                now
              )
              yield* invalidateConvTopics(existing.accountId, existing.conversationId, {
                includeSidebar: false,
                teamId: convDoc?.teamId
              })
            })
          )
          .pipe(Effect.mapError(mapSqlToEventStoreError))

        if (offloaded.supersededBlobId && blobRegistry) {
          yield* blobRegistry.deleteBlob(offloaded.supersededBlobId).pipe(Effect.ignore)
        }
        return true
      }),

    updateTurnState: (account, turnId, patch) =>
      Effect.gen(function* () {
        const existing = yield* findAccessibleTurnDocSql(db, account, turnId, true, config).pipe(
          Effect.mapError(mapSqlToEventStoreError)
        )
        if (!existing) return false

        const convDoc = yield* findAccessibleConversationDocSql(
          db,
          existing.accountId,
          existing.conversationId,
          false,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))
        const ctx: SessionTenantContext = convDoc
          ? convDocTenantCtx(convDoc)
          : { accountId: existing.accountId }

        let nextError = patch.error ?? existing.error
        if (typeof patch.error === "string" && patch.error.length > 0 && config.encryptionService) {
          const enc = yield* encryptSessionFieldString(config, {
            tableName: "turns",
            ctx,
            recordId: turnId,
            subPurpose: "error",
            plaintext: patch.error
          })
          nextError = enc.value
        }

        const nextUpdatedAtMs = patch.updatedAtMs ?? Date.now()
        const isTerminal =
          patch.state === TURN_STATE_COMPLETED ||
          patch.state === TURN_STATE_FAILED ||
          patch.state === TURN_STATE_CANCELLED

        yield* db
          .transaction(
            Effect.gen(function* () {
              yield* upsertCatalogDoc<TurnSqlDoc>(
                db,
                turnsTable,
                {
                  ...existing,
                  state: patch.state ?? existing.state,
                  stopReason: patch.stopReason ?? existing.stopReason,
                  error: nextError,
                  updatedMs: nextUpdatedAtMs
                },
                nextUpdatedAtMs
              )

              if (isTerminal) {
                const liveConv = yield* findAccessibleConversationDocSql(
                  db,
                  existing.accountId,
                  existing.conversationId,
                  false,
                  config
                )
                if (liveConv && liveConv.activeTurnId === existing.turnId) {
                  const { activeTurnId: _cleared, ...convRest } = liveConv
                  yield* upsertCatalogDoc<ConversationSqlDoc>(
                    db,
                    conversationsTable,
                    {
                      ...convRest,
                      updatedMs: Math.max(liveConv.updatedMs, nextUpdatedAtMs)
                    },
                    nextUpdatedAtMs
                  )
                }
                yield* clearStreamDeltasForTurnSql(db, existing.accountId, existing.turnId)
              }

              yield* invalidateConvTopics(existing.accountId, existing.conversationId, {
                includeSidebar: isTerminal,
                teamId: convDoc?.teamId
              })
            })
          )
          .pipe(Effect.mapError(mapSqlToEventStoreError))

        return true
      }),

    getLatestTurn: (account, conversationId) =>
      Effect.gen(function* () {
        const convDoc = yield* findAccessibleConversationDocSql(
          db,
          account,
          conversationId,
          false,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))
        const ownerAccount = convDoc?.accountId ?? account
        const ctx: SessionTenantContext = convDoc
          ? convDocTenantCtx(convDoc)
          : { accountId: ownerAccount }

        const turns = yield* queryCatalogDocs<TurnSqlDoc>(
          db,
          turnsTable,
          `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? AND ${q("state")} <> ? ORDER BY ${q("ordinal")} DESC LIMIT 1`,
          [ownerAccount, conversationId, TURN_STATE_ROLLED_BACK]
        ).pipe(Effect.mapError(mapSqlToEventStoreError))

        const latest = turns[0] ?? null
        return latest ? yield* hydrateTurnDoc(config, blobRegistry, latest, ctx) : null
      }),

    listTurns: (account, conversationId, opts) =>
      Effect.gen(function* () {
        const convDoc = yield* findAccessibleConversationDocSql(
          db,
          account,
          conversationId,
          false,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))
        const ownerAccount = convDoc?.accountId ?? account
        const ctx: SessionTenantContext = convDoc
          ? convDocTenantCtx(convDoc)
          : { accountId: ownerAccount }

        const rawDocs = opts?.includeRolledBack
          ? yield* queryCatalogDocs<TurnSqlDoc>(
              db,
              turnsTable,
              `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? ORDER BY ${q("ordinal")} ASC`,
              [ownerAccount, conversationId]
            ).pipe(Effect.mapError(mapSqlToEventStoreError))
          : yield* queryCatalogDocs<TurnSqlDoc>(
              db,
              turnsTable,
              `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? AND ${q("state")} <> ? ORDER BY ${q("ordinal")} ASC`,
              [ownerAccount, conversationId, TURN_STATE_ROLLED_BACK]
            ).pipe(Effect.mapError(mapSqlToEventStoreError))

        const out: Array<DurableTurnRecord> = []
        for (const doc of rawDocs) {
          out.push(yield* hydrateTurnDoc(config, blobRegistry, doc, ctx))
        }
        return out
      }),

    saveTurnGitCheckpoint: (account, turnId, checkpointRef, gitCheckpoint) =>
      Effect.gen(function* () {
        const existing = yield* findAccessibleTurnDocSql(db, account, turnId, true, config).pipe(
          Effect.mapError(mapSqlToEventStoreError)
        )
        if (!existing || existing.state === TURN_STATE_ROLLED_BACK) return false

        const convDoc = yield* findAccessibleConversationDocSql(
          db,
          existing.accountId,
          existing.conversationId,
          false,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))
        const ctx: SessionTenantContext = convDoc
          ? convDocTenantCtx(convDoc)
          : { accountId: existing.accountId }

        const currentFullSnap = yield* rehydrateTurnCheckpointBlob(blobRegistry, existing)
        const enc = yield* encryptTurnGitCheckpointPayload(
          config,
          ctx,
          turnId,
          checkpointRef,
          gitCheckpoint
        )
        const nextFullSnap: TurnCheckpointSnapshot = {
          ...currentFullSnap,
          gitCheckpoint: enc.gitCheckpoint
        }
        const offloaded = yield* maybeOffloadTurnCheckpointSnapshot(
          blobRegistry,
          existing.accountId,
          nextFullSnap,
          existing.checkpointStorageId
        )

        const now = Math.max(existing.updatedMs, gitCheckpoint.capturedAtMs)
        const { checkpointStorageId: _prevCkptId, ...turnRest } = existing
        yield* db
          .transaction(
            Effect.gen(function* () {
              yield* upsertCatalogDoc<TurnSqlDoc>(
                db,
                turnsTable,
                {
                  ...turnRest,
                  checkpointRef,
                  snapshot: offloaded.inlineSnapshot,
                  ...(offloaded.checkpointStorageId !== undefined
                    ? { checkpointStorageId: offloaded.checkpointStorageId }
                    : {}),
                  updatedMs: now
                },
                now
              )
              yield* invalidateConvTopics(existing.accountId, existing.conversationId, {
                includeSidebar: false,
                teamId: convDoc?.teamId
              })
            })
          )
          .pipe(Effect.mapError(mapSqlToEventStoreError))

        if (offloaded.supersededBlobId && blobRegistry) {
          yield* blobRegistry.deleteBlob(offloaded.supersededBlobId).pipe(Effect.ignore)
        }
        return true
      })
  }
}
