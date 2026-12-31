/**
 * Domain D3 Lifecycle, Rewind, Auto-Resume Claim, Fork, Auto-Settle, Search, and
 * Snapshot / Raw-Stored Inspection SQL Helpers (`#15132`).
 */
import {
  foldCloudEventsToSnapshot,
  makeConversationId,
  makeTurnId,
  type ConversationSummary
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  AUTO_SETTLE_DEFAULT_INACTIVE_DAYS,
  evaluateAutoSettleEligibility
} from "@openagentsinc/shared/thread-hygiene.ts"
import {
  AUTO_RESUME_COOLDOWN_MS,
  AUTO_RESUME_MAX_AGE_MS,
  MAX_AUTO_RESUME_ATTEMPTS,
  TURN_STATE_ROLLED_BACK,
  TURN_STATE_RUNNING,
  type DurableTurnRecord
} from "@openagentsinc/shared/turn-recovery.ts"
import type { DbApi } from "@openagentsinc/server-core/server"
import { Effect } from "effect"
import {
  type BlobRegistryApi,
  conversationsTable,
  turnEventsTable,
  turnsTable
} from "../../db/index.ts"
import {
  EventStoreError,
  loadConversationSnapshot,
  scoreConversationSearchCandidates,
  type SessionEventStoreApi
} from "../../sessionEventCompaction.ts"
import type { SessionTenantContext } from "../../sessionEventCrypto.ts"
import {
  canListConversationDocSql,
  type ConversationSqlDoc,
  findAccessibleConversationDocSql,
  findAccessibleTurnDocSql,
  mapSqlToEventStoreError,
  type TurnEventSqlDoc,
  type TurnSqlDoc
} from "./conversationAccessSql.ts"
import {
  convDocTenantCtx,
  conversationDocToSummaryRaw,
  hydrateConversationDoc,
  hydrateTurnDoc,
  loadRawStoredSessionInspectionSql
} from "./d3HydrationAndMappers.ts"
import type { EffuseSessionEventStoreConfig } from "./d3SessionEventStoreSql.ts"
import {
  queryCatalogDocs,
  queryFirstCatalogDoc,
  upsertCatalogDoc
} from "./runtimeEnv.ts"

export interface D3LifecycleAndSearchDeps {
  readonly config: EffuseSessionEventStoreConfig
  readonly db: DbApi
  readonly blobRegistry?: BlobRegistryApi | undefined
  readonly ensureConversation: SessionEventStoreApi["ensureConversation"]
  readonly getConversation: SessionEventStoreApi["getConversation"]
  readonly listEvents: SessionEventStoreApi["listEvents"]
  readonly appendEventsBatch: NonNullable<SessionEventStoreApi["appendEventsBatch"]>
  readonly listTurns: SessionEventStoreApi["listTurns"]
  readonly recordTurnStart: SessionEventStoreApi["recordTurnStart"]
  readonly updateTurnState: SessionEventStoreApi["updateTurnState"]
  readonly invalidateConvTopics: (
    ownerAccountId: string,
    conversationId: string,
    opts?: { readonly includeSidebar?: boolean | undefined; readonly teamId?: string | undefined }
  ) => Effect.Effect<void>
}

export function buildD3LifecycleAndSearchMethods(
  deps: D3LifecycleAndSearchDeps
): Pick<
  SessionEventStoreApi,
  | "rewindConversation"
  | "listRecoverableTurns"
  | "claimTurnForResume"
  | "forkConversation"
  | "autoSettleInactiveConversations"
  | "autoSettleByPrMerge"
  | "searchConversations"
  | "getConversationSnapshot"
  | "getRawStoredForInspection"
> {
  const {
    config,
    db,
    blobRegistry,
    ensureConversation,
    getConversation,
    listEvents,
    appendEventsBatch,
    listTurns,
    recordTurnStart,
    updateTurnState,
    invalidateConvTopics
  } = deps
  const q = db.quoteIdent

  return {
    rewindConversation: (account, conversationId, targetOrdinal) =>
      Effect.gen(function* () {
        const rewound = yield* db
          .transaction(
            Effect.gen(function* () {
              const conv = yield* findAccessibleConversationDocSql(
                db,
                account,
                conversationId,
                true,
                config
              )
              const ownerAccount = conv?.accountId ?? account
              const turns = yield* queryCatalogDocs<TurnSqlDoc>(
                db,
                turnsTable,
                `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? ORDER BY ${q("ordinal")} ASC`,
                [ownerAccount, conversationId]
              )
              const now = Date.now()
              const rolledBackTurnIds: Array<string> = []
              const prunedRefs: Array<string> = []
              const deletedEventBlobIds: Array<string> = []
              let deletedEvents = 0

              for (const turn of turns) {
                if (turn.ordinal <= targetOrdinal) continue
                rolledBackTurnIds.push(turn.turnId)
                const ref = turn.checkpointRef ?? turn.snapshot.gitCheckpoint?.ref
                if (ref) prunedRefs.push(ref)

                const staleGit =
                  turn.snapshot.gitCheckpoint !== undefined
                    ? { ...turn.snapshot.gitCheckpoint, status: "stale" as const }
                    : undefined

                yield* upsertCatalogDoc<TurnSqlDoc>(
                  db,
                  turnsTable,
                  {
                    ...turn,
                    state: TURN_STATE_ROLLED_BACK,
                    stopReason: "rewound",
                    snapshot: {
                      ...turn.snapshot,
                      ...(staleGit !== undefined ? { gitCheckpoint: staleGit } : {})
                    },
                    updatedMs: now
                  },
                  now
                )

                const blobRows = yield* db.query<{ readonly blob_storage_id: string }>(
                  `SELECT ${q("blob_storage_id")} FROM ${q(turnEventsTable.sqlName)} WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? AND ${q("turn_id")} = ? AND ${q("blob_storage_id")} IS NOT NULL`,
                  [ownerAccount, conversationId, turn.turnId]
                )
                for (const b of blobRows) {
                  if (b.blob_storage_id) deletedEventBlobIds.push(b.blob_storage_id)
                }

                const delRes = yield* db.exec(
                  `DELETE FROM ${q(turnEventsTable.sqlName)} WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? AND ${q("turn_id")} = ?`,
                  [ownerAccount, conversationId, turn.turnId],
                  { role: "write" }
                )
                deletedEvents += delRes.rowCount
              }

              const lastSurviving = yield* queryFirstCatalogDoc<TurnEventSqlDoc>(
                db,
                turnEventsTable,
                `WHERE ${q("account_id")} = ? AND ${q("conversation_id")} = ? ORDER BY ${q("sequence")} DESC`,
                [ownerAccount, conversationId]
              )
              const lastEventSeq = lastSurviving !== null ? lastSurviving.sequence : 0

              if (conv !== null) {
                const { activeTurnId: _clearActive, ...convRest } = conv
                yield* upsertCatalogDoc<ConversationSqlDoc>(
                  db,
                  conversationsTable,
                  {
                    ...convRest,
                    revision: conv.revision + 1,
                    lastEventSeq,
                    updatedMs: now
                  },
                  now
                )
                yield* invalidateConvTopics(ownerAccount, conversationId, {
                  includeSidebar: true,
                  teamId: conv.teamId
                })
              }

              return {
                targetOrdinal,
                rolledBackTurnIds,
                prunedRefs,
                deletedEvents,
                lastEventSeq,
                deletedEventBlobIds
              }
            })
          )
          .pipe(Effect.mapError(mapSqlToEventStoreError))

        if (blobRegistry && rewound.deletedEventBlobIds.length > 0) {
          for (const blobId of rewound.deletedEventBlobIds) {
            yield* blobRegistry.deleteBlob(blobId).pipe(Effect.ignore)
          }
        }

        return {
          targetOrdinal: rewound.targetOrdinal,
          rolledBackTurnIds: rewound.rolledBackTurnIds,
          prunedRefs: rewound.prunedRefs,
          deletedEvents: rewound.deletedEvents,
          lastEventSeq: rewound.lastEventSeq
        }
      }),

    listRecoverableTurns: (opts) =>
      Effect.gen(function* () {
        const nowMs = opts?.nowMs ?? Date.now()
        const maxAgeMs = opts?.maxAgeMs ?? AUTO_RESUME_MAX_AGE_MS
        const maxAttempts = opts?.maxAttempts ?? MAX_AUTO_RESUME_ATTEMPTS
        const limit = Math.min(Math.max(opts?.limit ?? 32, 1), 100)
        const minUpdated = nowMs - maxAgeMs

        const candidates = yield* queryCatalogDocs<TurnSqlDoc>(
          db,
          turnsTable,
          `WHERE ${q("state")} = ? AND ${q("stop_requested")} = ? AND ${q("updated_ms")} >= ? ORDER BY ${q("updated_ms")} DESC LIMIT ?`,
          [TURN_STATE_RUNNING, db.dialect === "sqlite" ? 0 : false, minUpdated, Math.min(limit * 4, 500)]
        ).pipe(Effect.mapError(mapSqlToEventStoreError))

        const out: Array<DurableTurnRecord> = []
        for (const doc of candidates) {
          if (out.length >= limit) break
          if (doc.compute === "local" || doc.request.local === true) continue
          if (doc.snapshot.resumeAttempts >= maxAttempts) continue
          const convDoc = yield* findAccessibleConversationDocSql(
            db,
            doc.accountId,
            doc.conversationId,
            false,
            config
          ).pipe(Effect.mapError(mapSqlToEventStoreError))
          const ctx: SessionTenantContext = convDoc
            ? convDocTenantCtx(convDoc)
            : { accountId: doc.accountId }
          out.push(yield* hydrateTurnDoc(config, blobRegistry, doc, ctx))
        }
        return out
      }),

    claimTurnForResume: (account, turnId, opts) =>
      Effect.gen(function* () {
        const nowMs = opts.nowMs ?? Date.now()
        const maxAttempts = opts.maxAttempts ?? MAX_AUTO_RESUME_ATTEMPTS
        const cooldownMs = opts.cooldownMs ?? AUTO_RESUME_COOLDOWN_MS

        const outcome = yield* db
          .transaction(
            Effect.gen(function* () {
              const turn = yield* findAccessibleTurnDocSql(db, account, turnId, true, config)
              if (!turn) {
                return {
                  claimed: false as const,
                  reason: "not_found" as const,
                  attempt: 0,
                  doc: null as TurnSqlDoc | null
                }
              }
              if (turn.stopRequested) {
                return {
                  claimed: false as const,
                  reason: "stop_requested" as const,
                  attempt: turn.snapshot.resumeAttempts,
                  doc: turn
                }
              }
              if (turn.state !== TURN_STATE_RUNNING) {
                return {
                  claimed: false as const,
                  reason: "not_running" as const,
                  attempt: turn.snapshot.resumeAttempts,
                  doc: turn
                }
              }
              if (turn.compute === "local" || turn.request.local === true) {
                return {
                  claimed: false as const,
                  reason: "local_compute" as const,
                  attempt: turn.snapshot.resumeAttempts,
                  doc: turn
                }
              }
              if (turn.compute === "cloud" && nowMs >= turn.updatedMs && nowMs - turn.updatedMs < 90_000) {
                return {
                  claimed: false as const,
                  reason: "cooldown" as const,
                  attempt: turn.snapshot.resumeAttempts,
                  doc: turn
                }
              }
              if (turn.snapshot.resumeAttempts >= maxAttempts) {
                return {
                  claimed: false as const,
                  reason: "exhausted" as const,
                  attempt: turn.snapshot.resumeAttempts,
                  doc: turn
                }
              }
              if (
                turn.snapshot.lastResumeAtMs !== undefined &&
                nowMs - turn.snapshot.lastResumeAtMs < cooldownMs
              ) {
                return {
                  claimed: false as const,
                  reason: "cooldown" as const,
                  attempt: turn.snapshot.resumeAttempts,
                  doc: turn
                }
              }

              const nextAttempt = turn.snapshot.resumeAttempts + 1
              const updatedDoc = yield* upsertCatalogDoc<TurnSqlDoc>(
                db,
                turnsTable,
                {
                  ...turn,
                  snapshot: {
                    ...turn.snapshot,
                    resumeAttempts: nextAttempt,
                    lastResumeAtMs: nowMs,
                    lastResumeReason: opts.reason
                  },
                  updatedMs: nowMs
                },
                nowMs
              )
              return {
                claimed: true as const,
                reason: "claimed" as const,
                attempt: nextAttempt,
                doc: updatedDoc
              }
            })
          )
          .pipe(Effect.mapError(mapSqlToEventStoreError))

        if (!outcome.doc) {
          return { claimed: false, reason: "not_found", attempt: 0, turn: null }
        }
        const convDoc = yield* findAccessibleConversationDocSql(
          db,
          outcome.doc.accountId,
          outcome.doc.conversationId,
          false,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))
        const ctx: SessionTenantContext = convDoc
          ? convDocTenantCtx(convDoc)
          : { accountId: outcome.doc.accountId }
        const hydrated = yield* hydrateTurnDoc(config, blobRegistry, outcome.doc, ctx)
        return {
          claimed: outcome.claimed,
          reason: outcome.reason,
          attempt: outcome.attempt,
          turn: hydrated
        }
      }),

    forkConversation: (account, sourceConversationId, opts) =>
      Effect.gen(function* () {
        const sourceDoc = yield* findAccessibleConversationDocSql(
          db,
          account,
          sourceConversationId,
          false,
          config
        ).pipe(Effect.mapError(mapSqlToEventStoreError))
        if (!sourceDoc) {
          return yield* Effect.fail(new EventStoreError("Conversation not found", 404))
        }
        const sourceSummary = yield* hydrateConversationDoc(config, sourceDoc)
        const allTurns = yield* listTurns(account, sourceConversationId)
        const allEvents = yield* listEvents(account, sourceConversationId, 0, 2000)

        let resolvedTurnId: string | null = opts?.turnId?.trim() || null
        if (!resolvedTurnId && opts?.messageId?.trim()) {
          const targetMsgId = opts.messageId.trim()
          const snap = foldCloudEventsToSnapshot(sourceSummary.id, sourceSummary, allEvents)
          const matchedMsg = snap.messages.find((m) => m.id === targetMsgId)
          if (matchedMsg) {
            const orderedTurnIds: Array<string> = []
            for (const ev of allEvents) {
              if (ev.turn && !orderedTurnIds.includes(ev.turn)) {
                orderedTurnIds.push(ev.turn)
              }
            }
            const byNum = orderedTurnIds[matchedMsg.turn - 1]
            if (byNum) resolvedTurnId = byNum
          }
        }

        let turnsToCopy = allTurns
        let eventsToCopy = allEvents
        if (opts?.replySeq !== undefined) {
          const clampedSeq = Math.max(0, Math.min(allEvents.length, Math.trunc(opts.replySeq)))
          eventsToCopy = allEvents.slice(0, clampedSeq)
          const keptTurns = new Set(eventsToCopy.map((ev) => ev.turn))
          turnsToCopy = allTurns.filter((t) => keptTurns.has(t.id))
          resolvedTurnId =
            eventsToCopy.length > 0 ? eventsToCopy[eventsToCopy.length - 1]!.turn : null
        } else if (resolvedTurnId) {
          const matchedTurn = allTurns.find((t) => t.id === resolvedTurnId)
          if (matchedTurn) {
            turnsToCopy = allTurns.filter((t) => t.ordinal <= matchedTurn.ordinal)
            const allowedTurnIds = new Set(turnsToCopy.map((t) => t.id))
            let lastIdx = -1
            for (let i = 0; i < allEvents.length; i += 1) {
              if (allEvents[i]!.turn === resolvedTurnId) lastIdx = i
            }
            eventsToCopy =
              lastIdx >= 0
                ? allEvents.slice(0, lastIdx + 1)
                : allEvents.filter((ev) => allowedTurnIds.has(ev.turn))
          } else {
            let lastIdx = -1
            for (let i = 0; i < allEvents.length; i += 1) {
              if (allEvents[i]!.turn === resolvedTurnId) lastIdx = i
            }
            if (lastIdx >= 0) {
              eventsToCopy = allEvents.slice(0, lastIdx + 1)
              const keptTurns = new Set(eventsToCopy.map((ev) => ev.turn))
              turnsToCopy = allTurns.filter((t) => keptTurns.has(t.id))
            }
          }
        } else if (allTurns.length > 0) {
          resolvedTurnId = allTurns[allTurns.length - 1]!.id
        } else if (allEvents.length > 0) {
          resolvedTurnId = allEvents[allEvents.length - 1]!.turn
        }

        const now = Date.now()
        const targetId =
          opts?.newConversationId && opts.newConversationId.trim().length > 0
            ? opts.newConversationId.trim()
            : makeConversationId()
        const baseTitle = sourceSummary.title.trim() || "Untitled session"
        const forkTitle =
          opts?.title && opts.title.trim().length > 0
            ? opts.title.trim()
            : baseTitle.endsWith("(fork)")
              ? baseTitle
              : `${baseTitle} (fork)`

        const created = yield* ensureConversation(account, targetId, {
          title: forkTitle,
          workspace: sourceSummary.workspace,
          sourceDevice: sourceSummary.sourceDevice,
          teamId: sourceSummary.teamId,
          projectId: sourceSummary.projectId,
          isShared: sourceSummary.isShared,
          executionTarget: sourceSummary.executionTarget,
          desktopHostId: sourceSummary.desktopHostId,
          branchName: sourceSummary.branchName,
          forkedFromConversationId: sourceSummary.id,
          ...(resolvedTurnId ? { forkedAtTurnId: resolvedTurnId } : {}),
          lastReadAtMs: now,
          unread: false,
          isSideChat: false
        })

        const turnIdMap = new Map<string, string>()
        for (const srcTurn of turnsToCopy) {
          const forkedTurnId = makeTurnId()
          turnIdMap.set(srcTurn.id, forkedTurnId)
          yield* recordTurnStart(account, {
            id: forkedTurnId,
            conversation: created.id,
            request: srcTurn.request,
            compute: srcTurn.compute as "cloud" | "local" | "sandbox",
            model: srcTurn.model,
            workspace: srcTurn.workspace,
            createdAtMs: srcTurn.createdAtMs
          })
          if (srcTurn.state !== TURN_STATE_RUNNING) {
            yield* updateTurnState(account, forkedTurnId, {
              state: srcTurn.state,
              stopReason: srcTurn.stopReason,
              error: srcTurn.error,
              updatedAtMs: now
            })
          }
        }

        if (eventsToCopy.length > 0) {
          yield* appendEventsBatch(
            account,
            created.id,
            eventsToCopy.map((ev) => ({
              turn: turnIdMap.get(ev.turn) ?? ev.turn,
              compute: ev.compute,
              model: ev.model,
              costMsat: ev.costMsat,
              sourceDevice: ev.sourceDevice,
              workspace: ev.workspace,
              event: {
                kind: ev.kind,
                text: ev.text,
                toolId: ev.toolId,
                toolName: ev.toolName,
                toolArgs: ev.toolArgs,
                diff: ev.diff,
                failed: ev.failed,
                approvalStatus: ev.approvalStatus,
                ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
                ...(ev.question !== undefined ? { question: ev.question } : {}),
                ...(ev.options !== undefined ? { options: ev.options } : {}),
                usage: ev.usage,
                stopReason: ev.stopReason,
                createdAtMs: ev.createdAtMs
              }
            }))
          )
        }

        const finalConv = (yield* getConversation(account, created.id)) ?? created
        return {
          conversation: finalConv,
          copiedTurns: turnsToCopy.length,
          copiedEvents: eventsToCopy.length,
          forkedAtTurnId: resolvedTurnId
        }
      }),

    autoSettleInactiveConversations: (account, opts) =>
      db
        .transaction(
          Effect.gen(function* () {
            const now = opts?.nowMs ?? Date.now()
            const inactiveDays = opts?.inactiveDays ?? AUTO_SETTLE_DEFAULT_INACTIVE_DAYS
            const maxLimit = opts?.limit ?? 250
            const rows =
              account === "*"
                ? yield* queryCatalogDocs<ConversationSqlDoc>(
                    db,
                    conversationsTable,
                    `WHERE ${q("archived")} = ? LIMIT 1000`,
                    [db.dialect === "sqlite" ? 0 : false]
                  )
                : yield* queryCatalogDocs<ConversationSqlDoc>(
                    db,
                    conversationsTable,
                    `WHERE ${q("account_id")} = ? AND ${q("archived")} = ? LIMIT 1000`,
                    [account, db.dialect === "sqlite" ? 0 : false]
                  )

            const settledConversationIds: Array<string> = []
            let skippedOptOutCount = 0

            for (const doc of rows) {
              if (settledConversationIds.length >= maxLimit) break
              if (doc.deleting === true || doc.archived) continue
              if (doc.settledAtMs && doc.settledAtMs > 0) continue
              if (doc.autoSettleOptOut === true) {
                skippedOptOutCount += 1
                continue
              }
              const summary = conversationDocToSummaryRaw(doc)
              const elig = evaluateAutoSettleEligibility(summary, { nowMs: now, inactiveDays })
              if (!elig.eligible) continue
              const { snoozedUntilMs: _clearSnooze, ...rest } = doc
              yield* upsertCatalogDoc<ConversationSqlDoc>(
                db,
                conversationsTable,
                {
                  ...rest,
                  settledAtMs: now,
                  revision: doc.revision + 1
                },
                now
              )
              yield* invalidateConvTopics(doc.accountId, doc.externalId, {
                includeSidebar: true,
                teamId: doc.teamId
              })
              settledConversationIds.push(doc.externalId)
            }
            return {
              settledCount: settledConversationIds.length,
              settledConversationIds,
              skippedOptOutCount
            }
          })
        )
        .pipe(Effect.mapError(mapSqlToEventStoreError)),

    autoSettleByPrMerge: (account, opts) =>
      db
        .transaction(
          Effect.gen(function* () {
            const now = opts.nowMs ?? Date.now()
            const targetConvId = opts.conversationId?.trim() ?? ""
            const targetBranch = opts.branchName?.trim() ?? ""
            const targetProject = opts.projectId?.trim() ?? ""

            const rows =
              targetConvId.length > 0
                ? yield* queryCatalogDocs<ConversationSqlDoc>(
                    db,
                    conversationsTable,
                    `WHERE ${q("external_id")} = ? LIMIT 64`,
                    [targetConvId]
                  )
                : yield* queryCatalogDocs<ConversationSqlDoc>(
                    db,
                    conversationsTable,
                    `WHERE ${q("archived")} = ? LIMIT 1000`,
                    [db.dialect === "sqlite" ? 0 : false]
                  )

            const settledConversationIds: Array<string> = []
            let skippedOptOutCount = 0

            for (const doc of rows) {
              if (
                account !== "*" &&
                doc.accountId !== account &&
                !(doc.teamId && doc.teamId.length > 0)
              ) {
                continue
              }
              const matchesTarget =
                (targetConvId.length > 0 && doc.externalId === targetConvId) ||
                (targetConvId.length === 0 &&
                  targetBranch.length > 0 &&
                  doc.branchName === targetBranch &&
                  (targetProject.length === 0 || doc.projectId === targetProject))
              if (!matchesTarget) continue
              if (doc.deleting === true || doc.archived) continue
              if (doc.settledAtMs && doc.settledAtMs > 0) continue
              if (doc.autoSettleOptOut === true) {
                skippedOptOutCount += 1
                continue
              }
              const summary = conversationDocToSummaryRaw(doc)
              const elig = evaluateAutoSettleEligibility(summary, { nowMs: now, prMerged: true })
              if (!elig.eligible) continue
              const { snoozedUntilMs: _clearSnooze, ...rest } = doc
              yield* upsertCatalogDoc<ConversationSqlDoc>(
                db,
                conversationsTable,
                {
                  ...rest,
                  settledAtMs: now,
                  revision: doc.revision + 1
                },
                now
              )
              yield* invalidateConvTopics(doc.accountId, doc.externalId, {
                includeSidebar: true,
                teamId: doc.teamId
              })
              settledConversationIds.push(doc.externalId)
            }

            return {
              settledCount: settledConversationIds.length,
              settledConversationIds,
              skippedOptOutCount
            }
          })
        )
        .pipe(Effect.mapError(mapSqlToEventStoreError)),

    searchConversations: (account, query, opts) =>
      Effect.gen(function* () {
        const includeArchived = opts?.includeArchived ?? true
        const limit = Math.min(Math.max(opts?.limit ?? 40, 1), 100)
        const targetTeam = opts?.teamId?.trim() || ""
        const targetProject = opts?.projectId?.trim() || ""

        const rawDocs = yield* queryCatalogDocs<ConversationSqlDoc>(
          db,
          conversationsTable,
          `ORDER BY ${q("updated_ms")} DESC LIMIT 500`,
          []
        ).pipe(Effect.mapError(mapSqlToEventStoreError))

        const candidates: Array<ConversationSummary> = []
        for (const rawDoc of rawDocs) {
          if (rawDoc.deleting === true) continue
          if (!includeArchived && rawDoc.archived) continue
          if (targetTeam.length > 0 && rawDoc.teamId !== targetTeam) continue
          if (targetProject.length > 0 && rawDoc.projectId !== targetProject) continue
          const visible = yield* canListConversationDocSql(db, account, rawDoc, config).pipe(
            Effect.mapError(mapSqlToEventStoreError)
          )
          if (!visible) continue
          candidates.push(yield* hydrateConversationDoc(config, rawDoc))
        }

        return yield* scoreConversationSearchCandidates({
          query,
          limit,
          penalizeArchived: true,
          candidates,
          loadEvents: (conv) => listEvents(account, conv.id, 0, 2000)
        })
      }),

    getConversationSnapshot: (account, conversationId, opts) =>
      loadConversationSnapshot(
        {
          getConversation: (acct, id) => getConversation(acct, id),
          listEvents: (acct, id, afterEventId = 0, limit = 512) =>
            listEvents(acct, id, afterEventId, limit)
        },
        account,
        conversationId,
        opts
      ),

    getRawStoredForInspection: (account, conversationId) =>
      loadRawStoredSessionInspectionSql({
        db,
        accountId: account,
        conversationId,
        options: config
      })
  }
}
