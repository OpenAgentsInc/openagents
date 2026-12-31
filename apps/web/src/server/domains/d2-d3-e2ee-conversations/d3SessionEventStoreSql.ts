/**
 * Domain D3 Canonical Effuse SQL Implementation of `SessionEventStoreApi` (`#15132`).
 *
 * Replaces both the Convex RPC bridge and the duplicate ~1,650-line `Map` state machine
 * with 100% SQL-backed persistence across `conversations`, `turns`, `turn_events`,
 * `stream_deltas`, `sync_operations`, and `storage_blobs` (identical on `:memory:` SQLite
 * and PostgreSQL 17 `PgWireClient`).
 */
import {
  CC_ACCT_EVENT_SCHEMA,
  isComputeValid,
  makeConversationId,
  type AccountEventType,
  type AccountFeedEvent,
  type CloudChatEvent,
  type ConversationSummary
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  shouldAutoUnsettleThread,
  shouldAutoWakeThread
} from "@openagentsinc/shared/thread-hygiene.ts"
import {
  TURN_STATE_CANCELLED,
  TURN_STATE_COMPLETED,
  TURN_STATE_FAILED,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL
} from "@openagentsinc/shared/turn-recovery.ts"
import type { BroadcastHub, DbApi, LiveQueryInvalidatorApi } from "@openagentsinc/server-core/server"
import { Effect, PubSub, Stream } from "effect"
import {
  type BlobRegistryApi,
  conversationsTable,
  turnEventsTable,
  turnsTable
} from "../../db/index.ts"
import {
  buildCloudEvent,
  EventStoreError,
  syncTurnStateFromEvent,
  type AppendEventInput,
  type SessionEventStoreApi
} from "../../sessionEventCompaction.ts"
import {
  encryptConversationStrings,
  encryptSessionFieldString,
  encryptTurnEventStrings,
  prepareEncryptedBatchEvents,
  type SessionEventStoreOptions,
  type SessionTenantContext
} from "../../sessionEventCrypto.ts"
import {
  canListConversationDocSql,
  type ConversationSqlDoc,
  findAccessibleConversationDocSql,
  findAccessibleTurnDocSql,
  mapSqlToEventStoreError,
  maybeOffloadTurnEventPayload,
  resolveProjectAndTeamBeforeWriteSql,
  resolveTeamRoleSql,
  sanitizeConversationAclSql,
  type TurnEventSqlDoc,
  type TurnSqlDoc
} from "./conversationAccessSql.ts"
import {
  clearStreamDeltasForTurnSql,
  convDocTenantCtx,
  deleteConversationCascadeSql,
  type DeleteConversationCascadeResult,
  hydrateConversationDoc,
  hydrateTurnEventDoc,
  loadRawStoredSessionInspectionSql
} from "./d3HydrationAndMappers.ts"
import { buildD3LifecycleAndSearchMethods } from "./d3LifecycleAndSearchSql.ts"
import { buildD3SyncAndTurnsMethods } from "./d3SyncAndTurnsSql.ts"
import {
  createLazyIsolatedEffuseDeps,
  queryCatalogDocs,
  queryFirstCatalogDoc,
  upsertCatalogDoc,
  upsertCatalogDocsBatch
} from "./runtimeEnv.ts"

export interface EffuseSessionEventStoreConfig extends SessionEventStoreOptions {
  readonly db: DbApi
  readonly blobRegistry?: BlobRegistryApi | undefined
  readonly liveQueryInvalidator?: LiveQueryInvalidatorApi | undefined
  readonly broadcastHub?: BroadcastHub | undefined
  readonly mode?: "convex" | "memory" | undefined
}

export interface EffuseSessionEventStoreApi extends SessionEventStoreApi {
  readonly deleteConversation: (
    account: string,
    conversationId: string
  ) => Effect.Effect<DeleteConversationCascadeResult, EventStoreError>
}

export function buildEffuseSessionEventStoreApi(
  config: EffuseSessionEventStoreConfig
): EffuseSessionEventStoreApi {
  const { db, blobRegistry, liveQueryInvalidator } = config
  const q = db.quoteIdent
  const mode: "convex" | "memory" = config.mode ?? "memory"

  const convPubSubs = new Map<string, PubSub.PubSub<CloudChatEvent>>()
  const acctPubSubs = new Map<string, PubSub.PubSub<AccountFeedEvent>>()
  const accountFeed = new Map<string, Array<AccountFeedEvent>>()
  let nextAccountEventId = 0

  const convKey = (account: string, id: string) => `${account}\0${id}`

  const getConvPubSub = (account: string, id: string) => {
    const key = convKey(account, id)
    const existing = convPubSubs.get(key)
    if (existing) return Effect.succeed(existing)
    return PubSub.sliding<CloudChatEvent>(512).pipe(
      Effect.tap((ps) =>
        Effect.sync(() => {
          convPubSubs.set(key, ps)
        })
      )
    )
  }

  const getAcctPubSub = (account: string) => {
    const existing = acctPubSubs.get(account)
    if (existing) return Effect.succeed(existing)
    return PubSub.sliding<AccountFeedEvent>(256).pipe(
      Effect.tap((ps) =>
        Effect.sync(() => {
          acctPubSubs.set(account, ps)
        })
      )
    )
  }

  const emitAccountEvent = (
    account: string,
    conv: ConversationSummary,
    eventType: AccountEventType,
    extra?: {
      readonly turn?: string | undefined
      readonly compute?: string | undefined
      readonly model?: string | undefined
      readonly costMsat?: number | undefined
    }
  ) =>
    Effect.gen(function* () {
      nextAccountEventId += 1
      const ev: AccountFeedEvent = {
        schema: CC_ACCT_EVENT_SCHEMA,
        id: nextAccountEventId,
        account,
        conversation: conv.id,
        turn: extra?.turn ?? "",
        eventType,
        title: conv.title,
        compute: extra?.compute ?? "cloud",
        model: extra?.model ?? "",
        costMsat: extra?.costMsat ?? 0,
        pinned: conv.pinned,
        archived: conv.archived,
        sourceDevice: conv.sourceDevice,
        revision: conv.revision,
        updatedAtMs: conv.updatedAtMs
      }
      const list = accountFeed.get(account) ?? []
      list.push(ev)
      if (list.length > 500) list.splice(0, list.length - 500)
      accountFeed.set(account, list)
      const ps = yield* getAcctPubSub(account)
      yield* PubSub.publish(ps, ev)
    })

  const invalidateConvTopics = (
    ownerAccountId: string,
    conversationId: string,
    opts?: { readonly includeSidebar?: boolean | undefined; readonly teamId?: string | undefined }
  ): Effect.Effect<void> => {
    if (!liveQueryInvalidator) return Effect.void
    const topics: Array<string> = [`conversation:snapshot:${conversationId}`]
    if (opts?.includeSidebar !== false) {
      topics.push(`conversations:account:${ownerAccountId}`)
      if (opts?.teamId && opts.teamId.length > 0) {
        topics.push(`conversations:team:${opts.teamId}`)
      }
    }
    return Effect.asVoid(liveQueryInvalidator.invalidateTopics(topics))
  }

  const ensureConversation: SessionEventStoreApi["ensureConversation"] = (
    account,
    conversationId,
    defaults
  ) =>
    Effect.gen(function* () {
      const existing = yield* findAccessibleConversationDocSql(
        db,
        account,
        conversationId,
        false,
        config
      ).pipe(Effect.mapError(mapSqlToEventStoreError))

      if (existing !== null) {
        return yield* hydrateConversationDoc(config, existing)
      }

      const resolvedTeamId = yield* resolveProjectAndTeamBeforeWriteSql(
        db,
        account,
        defaults?.teamId,
        defaults?.projectId,
        config
      )
      const cleanProjectId = defaults?.projectId?.trim() || undefined
      const cleanDesktopHostId = defaults?.desktopHostId?.trim() || undefined
      const cleanBranchName = defaults?.branchName?.trim() || undefined
      const cleanForkFrom = defaults?.forkedFromConversationId?.trim() || undefined
      const cleanForkTurn = defaults?.forkedAtTurnId?.trim() || undefined
      const cleanParentSession = defaults?.parentSessionId?.trim() || undefined

      const ctx: SessionTenantContext = {
        accountId: account,
        teamId: resolvedTeamId,
        encryptionTier: defaults?.encryptionTier,
        ciphertextEnvelope: defaults?.ciphertextEnvelope
      }
      const encFields = yield* encryptConversationStrings(config, ctx, conversationId, {
        title: defaults?.title ?? "",
        triageSummary: defaults?.triageSummary,
        blockedQuestion: defaults?.blockedQuestion
      })

      const savedDoc = yield* db
        .transaction(
          Effect.gen(function* () {
            const raceExisting = yield* findAccessibleConversationDocSql(
              db,
              account,
              conversationId,
              false,
              config
            )
            if (raceExisting !== null) {
              return { doc: raceExisting, created: false as const }
            }
            const acl = yield* sanitizeConversationAclSql(db, {
              teamId: resolvedTeamId,
              access: defaults?.access,
              memberAccountIds: defaults?.memberAccountIds,
              ownerAccountId: account,
              resolvers: config
            })
            const now = Date.now()
            const inserted = yield* upsertCatalogDoc<ConversationSqlDoc>(
              db,
              conversationsTable,
              {
                accountId: account,
                externalId: conversationId,
                revision: 1,
                title: encFields.title ?? "",
                ...(typeof encFields.triageSummary === "string"
                  ? { triageSummary: encFields.triageSummary }
                  : {}),
                ...(typeof encFields.blockedQuestion === "string"
                  ? { blockedQuestion: encFields.blockedQuestion }
                  : {}),
                ...(defaults?.encryptionTier !== undefined
                  ? { encryptionTier: defaults.encryptionTier }
                  : {}),
                ...(defaults?.keyEpoch !== undefined ? { keyEpoch: defaults.keyEpoch } : {}),
                ...(defaults?.ciphertextEnvelope !== undefined
                  ? { ciphertextEnvelope: defaults.ciphertextEnvelope }
                  : {}),
                ...(defaults?.deviceId !== undefined ? { deviceId: defaults.deviceId } : {}),
                sourceDevice: defaults?.sourceDevice ?? "web",
                workspace: defaults?.workspace ?? "",
                ...(resolvedTeamId !== undefined ? { teamId: resolvedTeamId } : {}),
                ...(cleanProjectId !== undefined ? { projectId: cleanProjectId } : {}),
                ...(acl.access !== undefined ? { access: acl.access } : {}),
                ...(acl.memberAccountIds !== undefined
                  ? { memberAccountIds: [...acl.memberAccountIds] }
                  : {}),
                ...(defaults?.isShared !== undefined ? { isShared: defaults.isShared } : {}),
                ...(defaults?.executionTarget !== undefined
                  ? { executionTarget: defaults.executionTarget }
                  : {}),
                ...(cleanDesktopHostId !== undefined ? { desktopHostId: cleanDesktopHostId } : {}),
                ...(cleanBranchName !== undefined ? { branchName: cleanBranchName } : {}),
                pinned: false,
                archived: false,
                ...(defaults?.archivedAtMs !== undefined
                  ? { archivedAtMs: defaults.archivedAtMs }
                  : {}),
                ...(defaults?.settledAtMs !== undefined ? { settledAtMs: defaults.settledAtMs } : {}),
                ...(defaults?.snoozedUntilMs !== undefined
                  ? { snoozedUntilMs: defaults.snoozedUntilMs }
                  : {}),
                ...(defaults?.autoSettleOptOut !== undefined
                  ? { autoSettleOptOut: defaults.autoSettleOptOut }
                  : {}),
                ...(cleanForkFrom !== undefined ? { forkedFromConversationId: cleanForkFrom } : {}),
                ...(cleanForkTurn !== undefined ? { forkedAtTurnId: cleanForkTurn } : {}),
                ...(defaults?.lastReadAtMs !== undefined
                  ? { lastReadAtMs: defaults.lastReadAtMs }
                  : {}),
                ...(defaults?.unread !== undefined ? { unread: defaults.unread } : {}),
                ...(cleanParentSession !== undefined ? { parentSessionId: cleanParentSession } : {}),
                ...(defaults?.isSideChat !== undefined ? { isSideChat: defaults.isSideChat } : {}),
                lastEventSeq: 0,
                createdMs: now,
                updatedMs: now
              },
              now
            )
            yield* invalidateConvTopics(account, conversationId, {
              includeSidebar: true,
              teamId: resolvedTeamId
            })
            return { doc: inserted, created: true as const }
          })
        )
        .pipe(Effect.mapError(mapSqlToEventStoreError))

      const hydrated = yield* hydrateConversationDoc(config, savedDoc.doc)
      if (savedDoc.created) {
        yield* emitAccountEvent(account, hydrated, "conversation_created")
      }
      return hydrated
    })

  const appendEvent: SessionEventStoreApi["appendEvent"] = (account, input) =>
    Effect.gen(function* () {
      const compute = (input.compute ?? "cloud") as "cloud" | "local" | "sandbox"
      const costMsat = input.costMsat ?? 0
      if (!isComputeValid(compute, costMsat)) {
        return yield* Effect.fail(
          new EventStoreError(
            `Invalid compute/cost provenance: compute=${compute}, costMsat=${costMsat}`,
            400
          )
        )
      }

      const existingConv = yield* findAccessibleConversationDocSql(
        db,
        account,
        input.conversation,
        false,
        config
      ).pipe(Effect.mapError(mapSqlToEventStoreError))

      let targetConversationId = input.conversation
      if (existingConv === null && input.turn.trim().length > 0) {
        const existingTurn = yield* findAccessibleTurnDocSql(
          db,
          account,
          input.turn.trim(),
          false,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))
        if (existingTurn && existingTurn.conversationId !== input.conversation) {
          targetConversationId = existingTurn.conversationId
        }
      }

      yield* ensureConversation(account, targetConversationId, {
        workspace: input.workspace,
        sourceDevice: input.sourceDevice
      })

      const baseDoc = yield* findAccessibleConversationDocSql(
        db,
        account,
        targetConversationId,
        false,
        config
      ).pipe(Effect.mapError(mapSqlToEventStoreError))
      if (!baseDoc) {
        return yield* Effect.fail(new EventStoreError("Conversation not found", 404))
      }

      const ownerAccountId = baseDoc.accountId
      const resolvedConversationId = baseDoc.externalId
      const evNow = input.event.createdAtMs ?? Date.now()
      const plainBuilt = buildCloudEvent(baseDoc.lastEventSeq + 1, baseDoc.lastEventSeq + 1, {
        ...input,
        conversation: resolvedConversationId,
        compute,
        costMsat,
        event: {
          ...input.event,
          createdAtMs: evNow
        }
      })

      const evCtx: SessionTenantContext = {
        ...convDocTenantCtx(baseDoc),
        encryptionTier: plainBuilt.encryptionTier ?? baseDoc.encryptionTier,
        ciphertextEnvelope: plainBuilt.ciphertextEnvelope ?? baseDoc.ciphertextEnvelope
      }
      const encEv = yield* encryptTurnEventStrings(
        config,
        evCtx,
        resolvedConversationId,
        plainBuilt.turn,
        {
          text: plainBuilt.text,
          toolArgs: plainBuilt.toolArgs,
          diff: plainBuilt.diff
        }
      )

      const offloaded = yield* maybeOffloadTurnEventPayload(
        blobRegistry,
        ownerAccountId,
        plainBuilt.ciphertextEnvelope !== undefined ? "" : (encEv.text ?? plainBuilt.text),
        plainBuilt.ciphertextEnvelope !== undefined ? "" : (encEv.diff ?? plainBuilt.diff)
      )

      const committed = yield* db
        .transaction(
          Effect.gen(function* () {
            const liveConv = yield* findAccessibleConversationDocSql(
              db,
              ownerAccountId,
              resolvedConversationId,
              false,
              config
            )
            const curConv = liveConv ?? baseDoc
            const nextSeq = curConv.lastEventSeq + 1

            yield* upsertCatalogDoc<TurnEventSqlDoc>(
              db,
              turnEventsTable,
              {
                accountId: ownerAccountId,
                conversationId: resolvedConversationId,
                turnId: plainBuilt.turn,
                sequence: nextSeq,
                kind: plainBuilt.kind,
                text: offloaded.text,
                ...(offloaded.blobStorageId !== undefined
                  ? { blobStorageId: offloaded.blobStorageId }
                  : {}),
                ...(offloaded.blobByteLength !== undefined
                  ? { blobByteLength: offloaded.blobByteLength }
                  : {}),
                toolId: plainBuilt.toolId,
                toolName: plainBuilt.ciphertextEnvelope !== undefined ? "" : plainBuilt.toolName,
                toolArgs:
                  plainBuilt.ciphertextEnvelope !== undefined
                    ? ""
                    : (encEv.toolArgs ?? plainBuilt.toolArgs),
                diff: offloaded.diff,
                failed: plainBuilt.failed,
                approvalStatus: plainBuilt.approvalStatus,
                ...(plainBuilt.ticket !== undefined ? { ticket: plainBuilt.ticket } : {}),
                ...(plainBuilt.question !== undefined ? { question: plainBuilt.question } : {}),
                ...(plainBuilt.options !== undefined ? { options: [...plainBuilt.options] } : {}),
                compute,
                model: plainBuilt.model,
                costMsat,
                sourceDevice: plainBuilt.sourceDevice || curConv.sourceDevice || "web",
                workspace: plainBuilt.workspace || curConv.workspace,
                usage: plainBuilt.usage,
                stopReason: plainBuilt.stopReason,
                ...(plainBuilt.encryptionTier !== undefined
                  ? { encryptionTier: plainBuilt.encryptionTier }
                  : {}),
                ...(plainBuilt.keyEpoch !== undefined ? { keyEpoch: plainBuilt.keyEpoch } : {}),
                ...(plainBuilt.ciphertextEnvelope !== undefined
                  ? { ciphertextEnvelope: plainBuilt.ciphertextEnvelope }
                  : {}),
                ...(plainBuilt.deviceId !== undefined ? { deviceId: plainBuilt.deviceId } : {}),
                ...(plainBuilt.deviceOpSeq !== undefined
                  ? { deviceOpSeq: plainBuilt.deviceOpSeq }
                  : {}),
                createdMs: evNow
              },
              evNow
            )

            const isTerminal =
              plainBuilt.kind === "completed" ||
              plainBuilt.kind === "failed" ||
              plainBuilt.kind === "cancelled"
            const isTurnStart =
              plainBuilt.kind === "started" && !plainBuilt.stopReason.startsWith("phase:")
            const nextActiveTurnId = isTerminal
              ? undefined
              : isTurnStart
                ? plainBuilt.turn
                : curConv.activeTurnId
            const shouldWake = shouldAutoWakeThread({
              kind: plainBuilt.kind,
              approvalStatus: plainBuilt.approvalStatus,
              failed: plainBuilt.failed
            })
            const shouldUnsettle = shouldAutoUnsettleThread({ kind: plainBuilt.kind })
            const nextSnoozedUntilMs = shouldWake ? undefined : curConv.snoozedUntilMs
            const nextSettledAtMs = shouldUnsettle ? undefined : curConv.settledAtMs
            const nextUnread =
              plainBuilt.kind === "user_message"
                ? false
                : plainBuilt.kind === "completed" ||
                    plainBuilt.kind === "failed" ||
                    (plainBuilt.kind === "approval" && plainBuilt.approvalStatus === "requested")
                  ? true
                  : curConv.unread
            const nextLastReadAtMs =
              plainBuilt.kind === "user_message" ? evNow : curConv.lastReadAtMs

            const {
              activeTurnId: _prevActive,
              snoozedUntilMs: _prevSnooze,
              settledAtMs: _prevSettle,
              unread: _prevUnread,
              lastReadAtMs: _prevRead,
              ...convRest
            } = curConv

            const updatedConvDoc = yield* upsertCatalogDoc<ConversationSqlDoc>(
              db,
              conversationsTable,
              {
                ...convRest,
                lastEventSeq: nextSeq,
                updatedMs: Math.max(curConv.updatedMs, evNow),
                sourceDevice: plainBuilt.sourceDevice || curConv.sourceDevice,
                workspace: plainBuilt.workspace || curConv.workspace,
                ...(nextActiveTurnId !== undefined ? { activeTurnId: nextActiveTurnId } : {}),
                ...(nextSnoozedUntilMs !== undefined ? { snoozedUntilMs: nextSnoozedUntilMs } : {}),
                ...(nextSettledAtMs !== undefined ? { settledAtMs: nextSettledAtMs } : {}),
                ...(nextUnread !== undefined ? { unread: nextUnread } : {}),
                ...(nextLastReadAtMs !== undefined ? { lastReadAtMs: nextLastReadAtMs } : {})
              },
              evNow
            )

            // Sync durable turn state if turn row exists
            if (plainBuilt.turn.length > 0) {
              const turnDoc = yield* queryFirstCatalogDoc<TurnSqlDoc>(
                db,
                turnsTable,
                `WHERE ${q("account_id")} = ? AND ${q("turn_id")} = ?`,
                [ownerAccountId, plainBuilt.turn]
              )
              if (turnDoc !== null) {
                const patch = syncTurnStateFromEvent(input.event)
                const alreadyTerminal =
                  turnDoc.state === TURN_STATE_COMPLETED ||
                  turnDoc.state === TURN_STATE_FAILED ||
                  turnDoc.state === TURN_STATE_CANCELLED
                if (!patch) {
                  if (
                    turnDoc.state === TURN_STATE_RUNNING ||
                    turnDoc.state === TURN_STATE_WAITING_APPROVAL
                  ) {
                    yield* upsertCatalogDoc<TurnSqlDoc>(
                      db,
                      turnsTable,
                      { ...turnDoc, updatedMs: Math.max(turnDoc.updatedMs, evNow) },
                      evNow
                    )
                  }
                } else if (
                  !(
                    alreadyTerminal &&
                    (patch.state === TURN_STATE_RUNNING ||
                      patch.state === TURN_STATE_WAITING_APPROVAL)
                  )
                ) {
                  let storedError = turnDoc.error
                  if (patch.error !== undefined && patch.error.length > 0) {
                    const encErr = yield* encryptSessionFieldString(config, {
                      tableName: "turns",
                      ctx: evCtx,
                      recordId: turnDoc.turnId,
                      subPurpose: "error",
                      plaintext: patch.error
                    })
                    storedError = encErr.value
                  }
                  yield* upsertCatalogDoc<TurnSqlDoc>(
                    db,
                    turnsTable,
                    {
                      ...turnDoc,
                      state: patch.state ?? turnDoc.state,
                      stopReason: patch.stopReason ?? turnDoc.stopReason,
                      error: storedError,
                      costMsat: costMsat > 0 ? costMsat : turnDoc.costMsat,
                      updatedMs: Math.max(turnDoc.updatedMs, evNow)
                    },
                    evNow
                  )
                }
              }

              if (isTerminal) {
                yield* clearStreamDeltasForTurnSql(db, ownerAccountId, plainBuilt.turn)
              }
            }

            const isCoarseLifecycle =
              plainBuilt.kind === "user_message" ||
              plainBuilt.kind === "started" ||
              isTerminal ||
              plainBuilt.kind === "approval"
            if (isCoarseLifecycle) {
              yield* invalidateConvTopics(ownerAccountId, resolvedConversationId, {
                includeSidebar: true,
                teamId: updatedConvDoc.teamId
              })
            }

            return { nextSeq, updatedConvDoc }
          })
        )
        .pipe(Effect.mapError(mapSqlToEventStoreError))

      const emittedEvent: CloudChatEvent = {
        ...plainBuilt,
        eventId: committed.nextSeq,
        sequence: committed.nextSeq
      }

      const ps = yield* getConvPubSub(ownerAccountId, resolvedConversationId)
      yield* PubSub.publish(ps, emittedEvent)

      const hydratedConv = yield* hydrateConversationDoc(config, committed.updatedConvDoc)
      if (emittedEvent.kind === "started" && !emittedEvent.stopReason.startsWith("phase:")) {
        yield* emitAccountEvent(account, hydratedConv, "turn_started", {
          turn: emittedEvent.turn,
          compute: emittedEvent.compute,
          model: emittedEvent.model,
          costMsat: emittedEvent.costMsat
        })
      } else if (emittedEvent.kind === "completed") {
        yield* emitAccountEvent(account, hydratedConv, "turn_completed", {
          turn: emittedEvent.turn,
          compute: emittedEvent.compute,
          model: emittedEvent.model,
          costMsat: emittedEvent.costMsat
        })
      } else if (emittedEvent.kind === "failed") {
        yield* emitAccountEvent(account, hydratedConv, "turn_failed", {
          turn: emittedEvent.turn,
          compute: emittedEvent.compute,
          model: emittedEvent.model,
          costMsat: emittedEvent.costMsat
        })
      } else if (emittedEvent.kind === "cancelled") {
        yield* emitAccountEvent(account, hydratedConv, "turn_cancelled", {
          turn: emittedEvent.turn,
          compute: emittedEvent.compute,
          model: emittedEvent.model,
          costMsat: emittedEvent.costMsat
        })
      }

      return emittedEvent
    })

  let storeApiRef!: EffuseSessionEventStoreApi

  const syncAndTurns = buildD3SyncAndTurnsMethods({
    config,
    db,
    blobRegistry,
    ensureConversation,
    appendEvent,
    updateConversationMeta: (acct, cid, patch) =>
      storeApiRef.updateConversationMeta(acct, cid, patch),
    invalidateConvTopics
  })

  const lifecycleAndSearch = buildD3LifecycleAndSearchMethods({
    config,
    db,
    blobRegistry,
    ensureConversation,
    getConversation: (acct, cid) => storeApiRef.getConversation(acct, cid),
    listEvents: (acct, cid, after, lim) => storeApiRef.listEvents(acct, cid, after, lim),
    appendEventsBatch: (acct, cid, items, opts) =>
      storeApiRef.appendEventsBatch!(acct, cid, items, opts),
    listTurns: (acct, cid, opts) => syncAndTurns.listTurns(acct, cid, opts),
    recordTurnStart: (acct, input) => syncAndTurns.recordTurnStart(acct, input),
    updateTurnState: (acct, tid, patch) => syncAndTurns.updateTurnState(acct, tid, patch),
    invalidateConvTopics
  })

  const storeApi: EffuseSessionEventStoreApi = {
    mode,
    ensureConversation,

    createConversation: (account, req) =>
      ensureConversation(account, req.id && req.id.length > 0 ? req.id : makeConversationId(), {
        title: req.title,
        triageSummary: req.triageSummary,
        blockedQuestion: req.blockedQuestion,
        encryptionTier: req.encryptionTier,
        keyEpoch: req.keyEpoch,
        ciphertextEnvelope: req.ciphertextEnvelope,
        deviceId: req.deviceId,
        workspace: req.workspace,
        sourceDevice: req.sourceDevice,
        teamId: req.teamId,
        projectId: req.projectId,
        access: req.access,
        memberAccountIds: req.memberAccountIds,
        isShared: req.isShared,
        executionTarget: req.executionTarget,
        desktopHostId: req.desktopHostId,
        branchName: req.branchName,
        forkedFromConversationId: req.forkedFromConversationId,
        forkedAtTurnId: req.forkedAtTurnId,
        parentSessionId: req.parentSessionId,
        isSideChat: req.isSideChat
      }),

    listConversations: (account, opts) =>
      Effect.gen(function* () {
        const includeArchived = opts?.includeArchived ?? false
        const limit = Math.min(Math.max(opts?.limit ?? 100, 1), 250)
        const targetTeamId = opts?.teamId?.trim() || ""
        const targetProjectId = opts?.projectId?.trim() || ""
        const fetchLimit = targetProjectId.length > 0 ? Math.min(limit * 4, 500) : limit * 2

        let rawDocs: ReadonlyArray<ConversationSqlDoc>
        if (targetTeamId.length > 0) {
          const role = yield* resolveTeamRoleSql(db, account, targetTeamId, config).pipe(
            Effect.mapError(mapSqlToEventStoreError)
          )
          if (role === null) return []
          rawDocs = includeArchived
            ? yield* queryCatalogDocs<ConversationSqlDoc>(
                db,
                conversationsTable,
                `WHERE ${q("team_id")} = ? ORDER BY ${q("pinned")} DESC, ${q("updated_ms")} DESC LIMIT ?`,
                [targetTeamId, fetchLimit]
              ).pipe(Effect.mapError(mapSqlToEventStoreError))
            : yield* queryCatalogDocs<ConversationSqlDoc>(
                db,
                conversationsTable,
                `WHERE ${q("team_id")} = ? AND ${q("archived")} = ? ORDER BY ${q("pinned")} DESC, ${q("updated_ms")} DESC LIMIT ?`,
                [targetTeamId, db.dialect === "sqlite" ? 0 : false, fetchLimit]
              ).pipe(Effect.mapError(mapSqlToEventStoreError))
        } else if (targetProjectId.length > 0) {
          rawDocs = includeArchived
            ? yield* queryCatalogDocs<ConversationSqlDoc>(
                db,
                conversationsTable,
                `WHERE ${q("project_id")} = ? ORDER BY ${q("pinned")} DESC, ${q("updated_ms")} DESC LIMIT ?`,
                [targetProjectId, fetchLimit]
              ).pipe(Effect.mapError(mapSqlToEventStoreError))
            : yield* queryCatalogDocs<ConversationSqlDoc>(
                db,
                conversationsTable,
                `WHERE ${q("project_id")} = ? AND ${q("archived")} = ? ORDER BY ${q("pinned")} DESC, ${q("updated_ms")} DESC LIMIT ?`,
                [targetProjectId, db.dialect === "sqlite" ? 0 : false, fetchLimit]
              ).pipe(Effect.mapError(mapSqlToEventStoreError))
        } else {
          rawDocs = includeArchived
            ? yield* queryCatalogDocs<ConversationSqlDoc>(
                db,
                conversationsTable,
                `WHERE ${q("account_id")} = ? ORDER BY ${q("pinned")} DESC, ${q("updated_ms")} DESC LIMIT ?`,
                [account, fetchLimit]
              ).pipe(Effect.mapError(mapSqlToEventStoreError))
            : yield* queryCatalogDocs<ConversationSqlDoc>(
                db,
                conversationsTable,
                `WHERE ${q("account_id")} = ? AND ${q("archived")} = ? ORDER BY ${q("pinned")} DESC, ${q("updated_ms")} DESC LIMIT ?`,
                [account, db.dialect === "sqlite" ? 0 : false, fetchLimit]
              ).pipe(Effect.mapError(mapSqlToEventStoreError))
        }

        const filtered: Array<ConversationSqlDoc> = []
        for (const doc of rawDocs) {
          if (doc.deleting === true) continue
          if (!includeArchived && doc.archived) continue
          if (targetProjectId.length > 0 && doc.projectId !== targetProjectId) continue
          if (targetTeamId.length > 0) {
            if (doc.teamId !== targetTeamId) continue
            const ok = yield* canListConversationDocSql(db, account, doc, config).pipe(
              Effect.mapError(mapSqlToEventStoreError)
            )
            if (!ok) continue
          } else if (targetProjectId.length > 0 && doc.teamId && doc.teamId.length > 0) {
            const ok = yield* canListConversationDocSql(db, account, doc, config).pipe(
              Effect.mapError(mapSqlToEventStoreError)
            )
            if (!ok) continue
          } else {
            if (doc.accountId !== account) continue
            if (doc.teamId && doc.teamId.length > 0) continue
          }
          filtered.push(doc)
        }

        filtered.sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
          if (a.updatedMs !== b.updatedMs) return b.updatedMs - a.updatedMs
          return a.externalId.localeCompare(b.externalId)
        })

        const out: Array<ConversationSummary> = []
        for (const doc of filtered.slice(0, limit)) {
          out.push(yield* hydrateConversationDoc(config, doc))
        }
        return out
      }),

    getConversation: (account, conversationId) =>
      Effect.gen(function* () {
        const doc = yield* findAccessibleConversationDocSql(
          db,
          account,
          conversationId,
          false,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))
        return doc ? yield* hydrateConversationDoc(config, doc) : null
      }),

    updateConversationMeta: (account, conversationId, patch) =>
      Effect.gen(function* () {
        const existing = yield* findAccessibleConversationDocSql(
          db,
          account,
          conversationId,
          true,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))
        if (!existing) {
          return yield* Effect.fail(new EventStoreError("Conversation not found", 404))
        }

        const now = Date.now()
        const nextTeamId =
          patch.teamId !== undefined
            ? patch.teamId && patch.teamId.trim().length > 0
              ? patch.teamId.trim()
              : undefined
            : existing.teamId
        const nextProjectId =
          patch.projectId !== undefined
            ? patch.projectId && patch.projectId.trim().length > 0
              ? patch.projectId.trim()
              : undefined
            : existing.projectId
        const nextExecutionTarget =
          patch.executionTarget !== undefined ? patch.executionTarget : existing.executionTarget
        const nextDesktopHostId =
          patch.desktopHostId !== undefined
            ? patch.desktopHostId && patch.desktopHostId.trim().length > 0
              ? patch.desktopHostId.trim()
              : undefined
            : existing.desktopHostId
        const nextBranchName =
          patch.branchName !== undefined
            ? patch.branchName && patch.branchName.trim().length > 0
              ? patch.branchName.trim()
              : undefined
            : existing.branchName
        const nextArchived = patch.archived !== undefined ? patch.archived : existing.archived
        const nextArchivedAtMs =
          patch.archivedAtMs !== undefined
            ? patch.archivedAtMs === null
              ? undefined
              : patch.archivedAtMs
            : patch.archived === true
              ? (existing.archivedAtMs ?? now)
              : patch.archived === false
                ? undefined
                : existing.archivedAtMs
        const nextSettledAtMs =
          patch.settledAtMs !== undefined
            ? patch.settledAtMs === null
              ? undefined
              : patch.settledAtMs
            : existing.settledAtMs
        const nextSnoozedUntilMs =
          patch.snoozedUntilMs !== undefined
            ? patch.snoozedUntilMs === null
              ? undefined
              : patch.snoozedUntilMs
            : existing.snoozedUntilMs
        const nextParentSessionId =
          patch.parentSessionId !== undefined
            ? patch.parentSessionId && patch.parentSessionId.trim().length > 0
              ? patch.parentSessionId.trim()
              : undefined
            : existing.parentSessionId

        const nextEncryptionTier =
          patch.encryptionTier !== undefined ? patch.encryptionTier : existing.encryptionTier
        const nextCiphertextEnvelope =
          patch.ciphertextEnvelope !== undefined
            ? patch.ciphertextEnvelope
            : existing.ciphertextEnvelope

        const metaCtx: SessionTenantContext = {
          accountId: existing.accountId,
          teamId: nextTeamId,
          encryptionTier: nextEncryptionTier,
          ciphertextEnvelope: nextCiphertextEnvelope
        }
        const encFields = yield* encryptConversationStrings(config, metaCtx, conversationId, {
          title: patch.title,
          triageSummary: patch.triageSummary,
          blockedQuestion: patch.blockedQuestion
        })

        const nextTriageSummary =
          patch.triageSummary !== undefined
            ? patch.triageSummary === null
              ? undefined
              : (encFields.triageSummary ?? undefined)
            : existing.triageSummary
        const nextBlockedQuestion =
          patch.blockedQuestion !== undefined
            ? patch.blockedQuestion === null
              ? undefined
              : (encFields.blockedQuestion ?? undefined)
            : existing.blockedQuestion

        const {
          archivedAtMs: _pArchAt,
          settledAtMs: _pSettleAt,
          snoozedUntilMs: _pSnoozeAt,
          parentSessionId: _pParent,
          teamId: _pTeam,
          projectId: _pProj,
          access: _pAccess,
          memberAccountIds: _pMembers,
          executionTarget: _pTarget,
          desktopHostId: _pHost,
          branchName: _pBranch,
          triageSummary: _pTriage,
          blockedQuestion: _pBlocked,
          ...existingRest
        } = existing

        const updatedDoc = yield* db
          .transaction(
            Effect.gen(function* () {
              const acl = yield* sanitizeConversationAclSql(db, {
                teamId: nextTeamId,
                access: patch.access ?? existing.access,
                memberAccountIds: patch.memberAccountIds ?? existing.memberAccountIds,
                ownerAccountId: existing.accountId,
                resolvers: config
              })
              const saved = yield* upsertCatalogDoc<ConversationSqlDoc>(
                db,
                conversationsTable,
                {
                  ...existingRest,
                  revision: existing.revision + 1,
                  title: encFields.title !== undefined ? encFields.title : existing.title,
                  ...(nextTriageSummary !== undefined ? { triageSummary: nextTriageSummary } : {}),
                  ...(nextBlockedQuestion !== undefined
                    ? { blockedQuestion: nextBlockedQuestion }
                    : {}),
                  ...(nextEncryptionTier !== undefined
                    ? { encryptionTier: nextEncryptionTier }
                    : {}),
                  ...(patch.keyEpoch !== undefined ? { keyEpoch: patch.keyEpoch } : {}),
                  ...(nextCiphertextEnvelope !== undefined
                    ? { ciphertextEnvelope: nextCiphertextEnvelope }
                    : {}),
                  ...(patch.deviceId !== undefined ? { deviceId: patch.deviceId } : {}),
                  pinned: patch.pinned !== undefined ? patch.pinned : existing.pinned,
                  archived: nextArchived,
                  ...(nextArchivedAtMs !== undefined ? { archivedAtMs: nextArchivedAtMs } : {}),
                  ...(nextSettledAtMs !== undefined ? { settledAtMs: nextSettledAtMs } : {}),
                  ...(nextSnoozedUntilMs !== undefined
                    ? { snoozedUntilMs: nextSnoozedUntilMs }
                    : {}),
                  ...(patch.autoSettleOptOut !== undefined
                    ? { autoSettleOptOut: patch.autoSettleOptOut }
                    : existing.autoSettleOptOut !== undefined
                      ? { autoSettleOptOut: existing.autoSettleOptOut }
                      : {}),
                  ...(patch.lastReadAtMs !== undefined
                    ? { lastReadAtMs: patch.lastReadAtMs }
                    : existing.lastReadAtMs !== undefined
                      ? { lastReadAtMs: existing.lastReadAtMs }
                      : {}),
                  ...(patch.unread !== undefined
                    ? { unread: patch.unread }
                    : existing.unread !== undefined
                      ? { unread: existing.unread }
                      : {}),
                  ...(patch.isSideChat !== undefined
                    ? { isSideChat: patch.isSideChat }
                    : existing.isSideChat !== undefined
                      ? { isSideChat: existing.isSideChat }
                      : {}),
                  ...(nextParentSessionId !== undefined
                    ? { parentSessionId: nextParentSessionId }
                    : {}),
                  ...(nextTeamId !== undefined ? { teamId: nextTeamId } : {}),
                  ...(nextProjectId !== undefined ? { projectId: nextProjectId } : {}),
                  ...(acl.access !== undefined ? { access: acl.access } : {}),
                  ...(acl.memberAccountIds !== undefined
                    ? { memberAccountIds: [...acl.memberAccountIds] }
                    : {}),
                  ...(patch.isShared !== undefined
                    ? { isShared: patch.isShared }
                    : existing.isShared !== undefined
                      ? { isShared: existing.isShared }
                      : {}),
                  ...(nextExecutionTarget !== undefined
                    ? { executionTarget: nextExecutionTarget }
                    : {}),
                  ...(nextDesktopHostId !== undefined
                    ? { desktopHostId: nextDesktopHostId }
                    : {}),
                  ...(nextBranchName !== undefined ? { branchName: nextBranchName } : {}),
                  updatedMs: existing.updatedMs
                },
                now
              )
              yield* invalidateConvTopics(existing.accountId, conversationId, {
                includeSidebar: true,
                teamId: nextTeamId ?? existing.teamId
              })
              return saved
            })
          )
          .pipe(Effect.mapError(mapSqlToEventStoreError))

        const hydrated = yield* hydrateConversationDoc(config, updatedDoc)
        yield* emitAccountEvent(account, hydrated, "conversation_updated")
        return hydrated
      }),

    deleteConversation: (account, conversationId) =>
      deleteConversationCascadeSql({
        db,
        blobRegistry,
        liveQueryInvalidator,
        accountId: account,
        conversationId,
        options: config
      }),

    appendEvent,

    appendEventsBatch: (account, conversationId, inputs, opts) =>
      Effect.gen(function* () {
        if (inputs.length === 0) {
          const existing = yield* findAccessibleConversationDocSql(
            db,
            account,
            conversationId,
            false,
            config
          ).pipe(Effect.mapError(mapSqlToEventStoreError))
          return { appendedCount: 0, lastEventId: existing?.lastEventSeq ?? 0 }
        }

        yield* ensureConversation(account, conversationId, {
          workspace: opts?.workspace ?? inputs[0]?.workspace,
          sourceDevice: opts?.sourceDevice ?? inputs[0]?.sourceDevice ?? "import"
        })

        const convDoc = yield* findAccessibleConversationDocSql(
          db,
          account,
          conversationId,
          true,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))
        if (!convDoc) {
          return yield* Effect.fail(new EventStoreError("Conversation not found", 404))
        }

        const ownerAccountId = convDoc.accountId
        const resolvedConvId = convDoc.externalId
        const ctx = convDocTenantCtx(convDoc)

        const prepared = yield* prepareEncryptedBatchEvents(config, ctx, resolvedConvId, inputs)
        const offloadedItems: Array<{
          readonly item: (typeof prepared)[number]
          readonly plainInput: Omit<AppendEventInput, "conversation">
          readonly offloaded: {
            readonly text: string
            readonly diff: string
            readonly blobStorageId?: string | undefined
            readonly blobByteLength?: number | undefined
          }
        }> = []

        for (let i = 0; i < prepared.length; i += 1) {
          const item = prepared[i]!
          const plainInput = inputs[i]!
          const rawText = item.ciphertextEnvelope !== undefined ? "" : (item.text ?? "")
          const rawDiff = item.ciphertextEnvelope !== undefined ? "" : (item.diff ?? "")
          const extEvent = plainInput.event as {
            readonly blobStorageId?: string | undefined
            readonly blobByteLength?: number | undefined
          }
          const off = yield* maybeOffloadTurnEventPayload(
            blobRegistry,
            ownerAccountId,
            rawText,
            rawDiff,
            extEvent.blobStorageId,
            extEvent.blobByteLength
          )
          offloadedItems.push({ item, plainInput, offloaded: off })
        }

        const batchCommitted = yield* db
          .transaction(
            Effect.gen(function* () {
              const liveConv =
                (yield* findAccessibleConversationDocSql(
                  db,
                  ownerAccountId,
                  resolvedConvId,
                  false,
                  config
                )) ?? convDoc

              let seq = liveConv.lastEventSeq
              let maxUpdatedMs = liveConv.updatedMs
              const rowsToInsert: Array<Record<string, unknown>> = []

              for (const entry of offloadedItems) {
                seq += 1
                const evNow = entry.item.createdMs ?? Date.now()
                if (evNow > maxUpdatedMs) maxUpdatedMs = evNow
                rowsToInsert.push({
                  accountId: ownerAccountId,
                  conversationId: resolvedConvId,
                  turnId: entry.item.turnId,
                  sequence: seq,
                  kind: entry.item.kind,
                  text: entry.offloaded.text,
                  ...(entry.offloaded.blobStorageId !== undefined
                    ? { blobStorageId: entry.offloaded.blobStorageId }
                    : {}),
                  ...(entry.offloaded.blobByteLength !== undefined
                    ? { blobByteLength: entry.offloaded.blobByteLength }
                    : {}),
                  toolId: entry.item.toolId ?? "",
                  toolName:
                    entry.item.ciphertextEnvelope !== undefined ? "" : (entry.item.toolName ?? ""),
                  toolArgs:
                    entry.item.ciphertextEnvelope !== undefined ? "" : (entry.item.toolArgs ?? ""),
                  diff: entry.offloaded.diff,
                  failed: entry.item.failed ?? false,
                  approvalStatus: entry.item.approvalStatus ?? "",
                  ...(entry.item.ticket !== undefined ? { ticket: entry.item.ticket } : {}),
                  ...(entry.item.question !== undefined ? { question: entry.item.question } : {}),
                  ...(entry.item.options !== undefined
                    ? { options: [...entry.item.options] }
                    : {}),
                  compute: entry.item.compute,
                  model: entry.item.model ?? "",
                  costMsat: entry.item.costMsat,
                  sourceDevice:
                    entry.item.sourceDevice ??
                    opts?.sourceDevice ??
                    (liveConv.sourceDevice || "web"),
                  workspace: entry.item.workspace ?? opts?.workspace ?? liveConv.workspace,
                  usage: entry.item.usage ?? null,
                  stopReason: entry.item.stopReason ?? "",
                  ...(entry.item.encryptionTier !== undefined
                    ? { encryptionTier: entry.item.encryptionTier }
                    : {}),
                  ...(entry.item.keyEpoch !== undefined ? { keyEpoch: entry.item.keyEpoch } : {}),
                  ...(entry.item.ciphertextEnvelope !== undefined
                    ? { ciphertextEnvelope: entry.item.ciphertextEnvelope }
                    : {}),
                  ...(entry.item.deviceId !== undefined ? { deviceId: entry.item.deviceId } : {}),
                  ...(entry.item.deviceOpSeq !== undefined
                    ? { deviceOpSeq: entry.item.deviceOpSeq }
                    : {}),
                  createdMs: evNow
                })
              }

              yield* upsertCatalogDocsBatch<TurnEventSqlDoc>(
                db,
                turnEventsTable,
                rowsToInsert,
                maxUpdatedMs
              )

              const { activeTurnId: _clearActive, ...convBase } = liveConv
              yield* upsertCatalogDoc<ConversationSqlDoc>(
                db,
                conversationsTable,
                {
                  ...convBase,
                  lastEventSeq: seq,
                  updatedMs: Math.max(maxUpdatedMs, Date.now()),
                  ...(opts?.sourceDevice && opts.sourceDevice.length > 0
                    ? { sourceDevice: opts.sourceDevice }
                    : {}),
                  ...(opts?.workspace && opts.workspace.length > 0
                    ? { workspace: opts.workspace }
                    : {})
                },
                maxUpdatedMs
              )

              yield* invalidateConvTopics(ownerAccountId, resolvedConvId, {
                includeSidebar: true,
                teamId: liveConv.teamId
              })

              return { appendedCount: rowsToInsert.length, lastEventId: seq, startSeq: liveConv.lastEventSeq }
            })
          )
          .pipe(Effect.mapError(mapSqlToEventStoreError))

        const ps = yield* getConvPubSub(ownerAccountId, resolvedConvId)
        for (let i = 0; i < inputs.length; i += 1) {
          const itemSeq = batchCommitted.startSeq + i + 1
          const plainEv = buildCloudEvent(itemSeq, itemSeq, {
            ...inputs[i]!,
            conversation: resolvedConvId
          })
          yield* PubSub.publish(ps, plainEv)
        }

        return {
          appendedCount: batchCommitted.appendedCount,
          lastEventId: batchCommitted.lastEventId
        }
      }),

    listEvents: (account, conversationId, afterEventId = 0, limit = 512) =>
      Effect.gen(function* () {
        const conv = yield* findAccessibleConversationDocSql(
          db,
          account,
          conversationId,
          false,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))
        if (!conv) return []
        const bounded = Math.min(Math.max(limit, 1), 2000)
        const ctx = convDocTenantCtx(conv)
        const rawDocs = yield* queryCatalogDocs<TurnEventSqlDoc>(
          db,
          turnEventsTable,
          `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? AND ${q("sequence")} > ? ORDER BY ${q("sequence")} ASC LIMIT ?`,
          [conv.accountId, conv.externalId, afterEventId, bounded]
        ).pipe(Effect.mapError(mapSqlToEventStoreError))

        const out: Array<CloudChatEvent> = []
        for (const doc of rawDocs) {
          out.push(yield* hydrateTurnEventDoc(config, blobRegistry, doc, ctx))
        }
        return out
      }),

    subscribeConversation: (account, conversationId, afterEventId = 0) =>
      Effect.gen(function* () {
        const conv = yield* ensureConversation(account, conversationId)
        const ownerAccount = conv.account
        const ps = yield* getConvPubSub(ownerAccount, conversationId)
        const missed = yield* storeApi.listEvents(account, conversationId, afterEventId, 2000)
        const maxSeen = missed.length > 0 ? missed[missed.length - 1]!.eventId : afterEventId
        const live = Stream.fromPubSub(ps).pipe(Stream.filter((ev) => ev.eventId > maxSeen))
        return Stream.concat(Stream.fromIterable(missed), live)
      }),

    subscribeAccount: (account, afterId = 0) =>
      Effect.gen(function* () {
        const ps = yield* getAcctPubSub(account)
        const missed = (accountFeed.get(account) ?? []).filter((ev) => ev.id > afterId)
        const maxSeen = missed.length > 0 ? missed[missed.length - 1]!.id : afterId
        const live = Stream.fromPubSub(ps).pipe(Stream.filter((ev) => ev.id > maxSeen))
        return Stream.concat(Stream.fromIterable(missed), live)
      }),

    ...syncAndTurns,
    ...lifecycleAndSearch
  }

  storeApiRef = storeApi
  return storeApi
}

/**
 * Synchronous `makeMemory(options?)` adapter that delegates 100% of calls to
 * `buildEffuseSessionEventStoreApi` over a lazily booted isolated `sqlite://:memory:` `Db`.
 */
export function makeLazyMemorySessionEventStore(
  options?: SessionEventStoreOptions | undefined
): EffuseSessionEventStoreApi {
  const lazy = createLazyIsolatedEffuseDeps()
  let cachedStore: EffuseSessionEventStoreApi | null = null

  const getStore = (): Effect.Effect<EffuseSessionEventStoreApi, EventStoreError> => {
    if (cachedStore !== null) {
      return Effect.succeed(cachedStore)
    }
    return lazy.getDeps().pipe(
      Effect.map((deps) => {
        if (cachedStore === null) {
          cachedStore = buildEffuseSessionEventStoreApi({
            ...options,
            db: deps.db,
            blobRegistry: deps.blobRegistry,
            mode: "memory"
          })
        }
        return cachedStore
      }),
      Effect.mapError(mapSqlToEventStoreError)
    )
  }

  return {
    mode: "memory",
    ensureConversation: (a, c, d) => Effect.flatMap(getStore(), (s) => s.ensureConversation(a, c, d)),
    createConversation: (a, r) => Effect.flatMap(getStore(), (s) => s.createConversation(a, r)),
    listConversations: (a, o) => Effect.flatMap(getStore(), (s) => s.listConversations(a, o)),
    getConversation: (a, c) => Effect.flatMap(getStore(), (s) => s.getConversation(a, c)),
    updateConversationMeta: (a, c, p) =>
      Effect.flatMap(getStore(), (s) => s.updateConversationMeta(a, c, p)),
    deleteConversation: (a, c) => Effect.flatMap(getStore(), (s) => s.deleteConversation(a, c)),
    appendEvent: (a, i) => Effect.flatMap(getStore(), (s) => s.appendEvent(a, i)),
    appendEventsBatch: (a, c, i, o) =>
      Effect.flatMap(getStore(), (s) => s.appendEventsBatch!(a, c, i, o)),
    listEvents: (a, c, after, lim) =>
      Effect.flatMap(getStore(), (s) => s.listEvents(a, c, after, lim)),
    subscribeConversation: (a, c, after) =>
      Effect.flatMap(getStore(), (s) => s.subscribeConversation(a, c, after)),
    subscribeAccount: (a, after) =>
      Effect.flatMap(getStore(), (s) => s.subscribeAccount(a, after)),
    applySync: (a, r) => Effect.flatMap(getStore(), (s) => s.applySync(a, r)),
    recordTurnStart: (a, i) => Effect.flatMap(getStore(), (s) => s.recordTurnStart(a, i)),
    markTurnStopRequested: (a, c, t) =>
      Effect.flatMap(getStore(), (s) => s.markTurnStopRequested(a, c, t)),
    saveTurnCheckpoint: (a, t, ck) =>
      Effect.flatMap(getStore(), (s) => s.saveTurnCheckpoint(a, t, ck)),
    updateTurnState: (a, t, p) => Effect.flatMap(getStore(), (s) => s.updateTurnState(a, t, p)),
    getLatestTurn: (a, c) => Effect.flatMap(getStore(), (s) => s.getLatestTurn(a, c)),
    listTurns: (a, c, o) => Effect.flatMap(getStore(), (s) => s.listTurns(a, c, o)),
    saveTurnGitCheckpoint: (a, t, ref, git) =>
      Effect.flatMap(getStore(), (s) => s.saveTurnGitCheckpoint(a, t, ref, git)),
    rewindConversation: (a, c, ord) =>
      Effect.flatMap(getStore(), (s) => s.rewindConversation(a, c, ord)),
    listRecoverableTurns: (o) => Effect.flatMap(getStore(), (s) => s.listRecoverableTurns(o)),
    claimTurnForResume: (a, t, o) =>
      Effect.flatMap(getStore(), (s) => s.claimTurnForResume(a, t, o)),
    forkConversation: (a, src, o) =>
      Effect.flatMap(getStore(), (s) => s.forkConversation(a, src, o)),
    autoSettleInactiveConversations: (a, o) =>
      Effect.flatMap(getStore(), (s) => s.autoSettleInactiveConversations(a, o)),
    autoSettleByPrMerge: (a, o) => Effect.flatMap(getStore(), (s) => s.autoSettleByPrMerge(a, o)),
    searchConversations: (a, qStr, o) =>
      Effect.flatMap(getStore(), (s) => s.searchConversations(a, qStr, o)),
    getConversationSnapshot: (a, c, o) =>
      Effect.flatMap(getStore(), (s) => s.getConversationSnapshot!(a, c, o)),
    getRawStoredForInspection: (a, c) =>
      Effect.flatMap(
        lazy.getDeps().pipe(Effect.orDie),
        (deps) =>
          loadRawStoredSessionInspectionSql({
            db: deps.db,
            accountId: a,
            conversationId: c,
            options
          })
      )
  }
}
