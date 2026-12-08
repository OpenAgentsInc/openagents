import { createHash } from "node:crypto"
import { Effect } from "effect"
import type { DurableTurnRequest, TurnCheckpointSnapshot } from "@openagentsinc/shared/turn-recovery.ts"
import type { ConvexAdminClientApi } from "./ConvexAdminClient.ts"
import type { EncryptionKeyServiceApi } from "./crypto/EncryptionKeyService.ts"
import { isVaultCryptoV2Envelope } from "./crypto/VaultCryptoV2.ts"
import { EventStoreError, loadAllConversationEvents } from "./sessionEventCompaction.ts"
import {
  buildConvexSessionEventStoreApi,
  type ConvexConversationDoc,
  type ConvexTurnDoc,
  type ConvexTurnEventDoc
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

export interface BackfillConvexConversationRow extends ConvexConversationDoc {
  readonly _id: string
}

export interface BackfillConvexTurnRow extends ConvexTurnDoc {
  readonly _id: string
}

export interface BackfillConvexTurnEventRow extends ConvexTurnEventDoc {
  readonly _id: string
  readonly accountId: string
}

export interface BackfillAccountSummary {
  readonly accountId: string
  readonly email?: string | undefined
  readonly displayName?: string | undefined
  readonly githubLogin?: string | undefined
  readonly conversationSampleCount: number
}

interface PaginatedResult<T> {
  readonly page: ReadonlyArray<T>
  readonly isDone: boolean
  readonly continueCursor: string
}

export interface SessionEventsKmsBackfillOptions {
  readonly client: ConvexAdminClientApi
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
const DEFAULT_PATCH_BATCH_SIZE = 25
const DEFAULT_MAX_PATCH_BATCH_BYTES = 1_500_000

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

const sha256Hex = (input: string): string =>
  createHash("sha256").update(input, "utf8").digest("hex")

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

export const listAccountsForKmsBackfill = (
  client: ConvexAdminClientApi,
  opts?: {
    readonly query?: string | undefined
    readonly accountId?: string | undefined
    readonly limit?: number | undefined
  }
): Effect.Effect<ReadonlyArray<BackfillAccountSummary>, EventStoreError> =>
  client
    .query<ReadonlyArray<BackfillAccountSummary>>(
      "encryptionKeys:listAccountsForBackfillInternal",
      {
        ...(opts?.query ? { query: opts.query } : {}),
        ...(opts?.accountId ? { accountId: opts.accountId } : {}),
        ...(opts?.limit !== undefined ? { limit: opts.limit } : {})
      }
    )
    .pipe(Effect.mapError((err) => new EventStoreError(err.message, err.status)))

export const computeAccountSessionHydrationDigest = (params: {
  readonly client: ConvexAdminClientApi
  readonly encryptionService: EncryptionKeyServiceApi
  readonly accountId: string
  readonly conversationId?: string | undefined
}): Effect.Effect<AccountHydrationDigestReport, EventStoreError> =>
  Effect.gen(function*() {
    const store = buildConvexSessionEventStoreApi(params.client, {
      encryptionService: params.encryptionService,
      encryptAtRest: true
    })

    const convIds: Array<string> = []
    let cursor: string | null = null
    for (;;) {
      const page: PaginatedResult<BackfillConvexConversationRow> = yield* params.client
        .query<PaginatedResult<BackfillConvexConversationRow>>(
          "encryptionKeys:listConversationsPageForBackfillInternal",
          {
            accountId: params.accountId,
            ...(params.conversationId ? { externalId: params.conversationId } : {}),
            cursor,
            limit: 100
          }
        )
        .pipe(Effect.mapError((err) => new EventStoreError(err.message, err.status)))

      for (const doc of page.page) {
        convIds.push(doc.externalId)
      }
      if (page.isDone || page.page.length === 0) break
      cursor = page.continueCursor
    }

    convIds.sort()
    const perConversationSha256: Record<string, string> = {}
    let totalTurns = 0
    let totalEvents = 0

    for (const convId of convIds) {
      const conv = yield* store.getConversation(params.accountId, convId)
      const turns = yield* store.listTurns(params.accountId, convId, { includeRolledBack: true })
      const events = yield* loadAllConversationEvents(store, params.accountId, convId)
      totalTurns += turns.length
      totalEvents += events.length

      // Normalize workspace fallback on turns where legacy workspace was empty and cwd was non-empty
      const normalizedTurns = turns.map((t) => ({
        ...t,
        workspace: t.workspace || t.request.cwd
      }))

      const digest = sha256Hex(
        stableJson({
          conversation: conv,
          turns: normalizedTurns,
          events
        })
      )
      perConversationSha256[convId] = digest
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
  Effect.gen(function*() {
    const dryRun = options.dryRun === true
    const pageSize = Math.min(Math.max(options.pageSize ?? DEFAULT_PAGE_SIZE, 1), 200)
    const patchBatchSize = Math.min(
      Math.max(options.patchBatchSize ?? DEFAULT_PATCH_BATCH_SIZE, 1),
      100
    )
    const maxPatchBatchBytes = Math.max(
      options.maxPatchBatchBytes ?? DEFAULT_MAX_PATCH_BATCH_BYTES,
      64_000
    )
    const storeOpts: SessionEventStoreOptions = {
      encryptionService: options.encryptionService,
      encryptAtRest: true
    }

    const mapConvexErr = (err: { readonly message: string; readonly status: number }) =>
      new EventStoreError(err.message, err.status)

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

    const processConversation = (convDoc: BackfillConvexConversationRow) =>
      Effect.gen(function*() {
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
          const encConv = yield* encryptConversationStrings(storeOpts, convCtx, convDoc.externalId, {
            ...(needsTitle ? { title: convDoc.title } : {}),
            ...(needsTriage ? { triageSummary: convDoc.triageSummary } : {}),
            ...(needsBlocked ? { blockedQuestion: convDoc.blockedQuestion } : {})
          })
          if (needsTitle && !isVaultCryptoV2Envelope(encConv.title)) {
            return yield* Effect.fail(
              new EventStoreError(
                `Refusing backfill: encryptionService did not produce oa_v2 envelope for conversation ${convDoc.externalId}`,
                500
              )
            )
          }
          // Mandatory pre-patch round-trip verification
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
            const patchRes = yield* options.client
              .mutation<{ readonly patched: boolean; readonly skippedReason?: string }>(
                "encryptionKeys:patchConversationBackfillInternal",
                {
                  docId: convDoc._id,
                  accountId: convDoc.accountId,
                  externalId: convDoc.externalId,
                  ...(needsTitle && encConv.title !== undefined
                    ? { expectedTitle: convDoc.title, title: encConv.title }
                    : {}),
                  ...(needsTriage && typeof encConv.triageSummary === "string"
                    ? {
                        expectedTriageSummary: convDoc.triageSummary,
                        triageSummary: encConv.triageSummary
                      }
                    : {}),
                  ...(needsBlocked && typeof encConv.blockedQuestion === "string"
                    ? {
                        expectedBlockedQuestion: convDoc.blockedQuestion,
                        blockedQuestion: encConv.blockedQuestion
                      }
                    : {})
                }
              )
              .pipe(Effect.mapError(mapConvexErr))

            if (patchRes.patched) {
              conversationsPatched += 1
            } else {
              conversationsCasSkipped += 1
            }
          }
        }

        // ---- 2. Turns for this conversation ----
        interface PendingTurnPatch {
          readonly docId: string
          readonly accountId: string
          readonly turnId: string
          readonly expectedUpdatedMs: number
          readonly request?: DurableTurnRequest | undefined
          readonly workspace?: string | undefined
          readonly snapshot?: TurnCheckpointSnapshot | undefined
          readonly error?: string | undefined
        }

        const flushTurnPatches = (batch: Array<PendingTurnPatch>) =>
          Effect.gen(function*() {
            if (batch.length === 0 || dryRun) return
            const res = yield* options.client
              .mutation<{
                readonly patchedCount: number
                readonly skippedTurnIds: ReadonlyArray<string>
              }>("encryptionKeys:patchTurnsBackfillBatchInternal", {
                patches: batch
              })
              .pipe(Effect.mapError(mapConvexErr))
            turnsPatched += res.patchedCount
            turnsCasSkipped += res.skippedTurnIds.length
          })

        let turnCursor: string | null = null
        let turnBatch: Array<PendingTurnPatch> = []
        let turnBatchBytes = 0

        for (;;) {
          const turnPage: PaginatedResult<BackfillConvexTurnRow> = yield* options.client
            .query<PaginatedResult<BackfillConvexTurnRow>>(
              "encryptionKeys:listTurnsPageForBackfillInternal",
              {
                accountId: convDoc.accountId,
                conversationId: convDoc.externalId,
                cursor: turnCursor,
                limit: pageSize
              }
            )
            .pipe(Effect.mapError(mapConvexErr))

          for (const turnDoc of turnPage.page) {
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
            const needsErr =
              turnDoc.error.length > 0 && !isAlreadySealedPayload(turnDoc.error)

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
              if (snapEnc.encrypted) {
                nextSnapshot = snapEnc.snapshot
              }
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

            // Mandatory pre-patch decrypt round-trip verification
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

            const patchItem: PendingTurnPatch = {
              docId: turnDoc._id,
              accountId: turnDoc.accountId,
              turnId: turnDoc.turnId,
              expectedUpdatedMs: turnDoc.updatedMs,
              ...(nextRequest !== undefined ? { request: nextRequest } : {}),
              ...(nextWorkspace !== undefined ? { workspace: nextWorkspace } : {}),
              ...(nextSnapshot !== undefined ? { snapshot: nextSnapshot } : {}),
              ...(nextError !== undefined ? { error: nextError } : {})
            }
            const itemBytes = Buffer.byteLength(JSON.stringify(patchItem), "utf8")
            if (
              turnBatch.length >= patchBatchSize ||
              (turnBatch.length > 0 && turnBatchBytes + itemBytes > maxPatchBatchBytes)
            ) {
              yield* flushTurnPatches(turnBatch)
              turnBatch = []
              turnBatchBytes = 0
            }
            turnBatch.push(patchItem)
            turnBatchBytes += itemBytes
          }

          if (turnPage.isDone || turnPage.page.length === 0) break
          turnCursor = turnPage.continueCursor
        }
        yield* flushTurnPatches(turnBatch)

        // ---- 3. TurnEvents for this conversation ----
        interface PendingEventPatch {
          readonly docId: string
          readonly accountId: string
          readonly conversationId: string
          readonly sequence: number
          readonly expectedText?: string | undefined
          readonly text?: string | undefined
          readonly expectedToolArgs?: string | undefined
          readonly toolArgs?: string | undefined
          readonly expectedDiff?: string | undefined
          readonly diff?: string | undefined
        }

        const flushEventPatches = (batch: Array<PendingEventPatch>) =>
          Effect.gen(function*() {
            if (batch.length === 0 || dryRun) return
            const res = yield* options.client
              .mutation<{
                readonly patchedCount: number
                readonly skippedSequences: ReadonlyArray<number>
              }>("encryptionKeys:patchTurnEventsBackfillBatchInternal", {
                patches: batch
              })
              .pipe(Effect.mapError(mapConvexErr))
            eventsPatched += res.patchedCount
            eventsCasSkipped += res.skippedSequences.length
          })

        let evCursor: string | null = null
        let evBatch: Array<PendingEventPatch> = []
        let evBatchBytes = 0

        for (;;) {
          const evPage: PaginatedResult<BackfillConvexTurnEventRow> = yield* options.client
            .query<PaginatedResult<BackfillConvexTurnEventRow>>(
              "encryptionKeys:listTurnEventsPageForBackfillInternal",
              {
                accountId: convDoc.accountId,
                conversationId: convDoc.externalId,
                cursor: evCursor,
                limit: Math.min(pageSize * 2, 200)
              }
            )
            .pipe(Effect.mapError(mapConvexErr))

          for (const evDoc of evPage.page) {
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

            // Mandatory pre-patch decrypt round-trip verification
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

            const patchItem: PendingEventPatch = {
              docId: evDoc._id,
              accountId: evDoc.accountId || convDoc.accountId,
              conversationId: evDoc.conversationId,
              sequence: evDoc.sequence,
              ...(needsText && encEv.text !== undefined
                ? { expectedText: evDoc.text, text: encEv.text }
                : {}),
              ...(needsToolArgs && encEv.toolArgs !== undefined
                ? { expectedToolArgs: evDoc.toolArgs, toolArgs: encEv.toolArgs }
                : {}),
              ...(needsDiff && encEv.diff !== undefined
                ? { expectedDiff: evDoc.diff, diff: encEv.diff }
                : {})
            }
            const itemBytes = Buffer.byteLength(JSON.stringify(patchItem), "utf8")
            if (
              evBatch.length >= patchBatchSize ||
              (evBatch.length > 0 && evBatchBytes + itemBytes > maxPatchBatchBytes)
            ) {
              yield* flushEventPatches(evBatch)
              evBatch = []
              evBatchBytes = 0
            }
            evBatch.push(patchItem)
            evBatchBytes += itemBytes
          }

          if (evPage.isDone || evPage.page.length === 0) break
          evCursor = evPage.continueCursor
        }
        yield* flushEventPatches(evBatch)
      }).pipe(
        Effect.catch((err) => {
          if (err.status === 423 && options.strict !== true) {
            conversationsSkippedCmekLocked += 1
            return Effect.void
          }
          return Effect.fail(err)
        })
      )

    let convCursor: string | null = null
    for (;;) {
      const convPage: PaginatedResult<BackfillConvexConversationRow> = yield* options.client
        .query<PaginatedResult<BackfillConvexConversationRow>>(
          "encryptionKeys:listConversationsPageForBackfillInternal",
          {
            ...(options.accountId ? { accountId: options.accountId } : {}),
            ...(options.conversationId ? { externalId: options.conversationId } : {}),
            cursor: convCursor,
            limit: pageSize
          }
        )
        .pipe(Effect.mapError(mapConvexErr))

      for (const convDoc of convPage.page) {
        yield* processConversation(convDoc)
        options.onProgress?.(snapshotStats())
      }

      if (convPage.isDone || convPage.page.length === 0) break
      convCursor = convPage.continueCursor
    }

    return snapshotStats()
  })
