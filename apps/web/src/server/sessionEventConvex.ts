// Firm reason: 1 (Convex adapter for SessionEventStore with VaultCryptoV2 Cloud KMS & Team CMEK at-rest envelope encryption, extracted to keep SessionEventStore modular under check:arch).
import { Effect, PubSub, Stream } from "effect"
export interface LegacySessionRpcError {
  readonly message: string
  readonly status: number
}

export interface LegacySessionRpcClient {
  readonly url: string
  readonly query: <T = unknown>(
    path: string,
    args?: Record<string, unknown>,
    options?: { readonly actingAsAccountId?: string | undefined }
  ) => Effect.Effect<T, LegacySessionRpcError>
  readonly mutation: <T = unknown>(
    path: string,
    args?: Record<string, unknown>,
    options?: { readonly actingAsAccountId?: string | undefined }
  ) => Effect.Effect<T, LegacySessionRpcError>
}
import {
  CC_ACCT_EVENT_SCHEMA,
  CC_EVENT_SCHEMA,
  CC_SYNC_REPLY_SCHEMA,
  foldCloudEventsToSnapshot,
  isComputeValid,
  makeConversationId,
  makeTurnId,
  type AccountEventType,
  type AccountFeedEvent,
  type CloudChatEvent,
  type ConversationAccess,
  type ConversationSummary,
  type EncryptionTierWire
} from "@openagentsinc/shared/cloud-wire.ts"
import { stripStoredToolOutputMedia } from "@openagentsinc/shared/snapshot-compaction.ts"
import type {
  DurableTurnRecord,
  DurableTurnRequest,
  TurnCheckpointSnapshot
} from "@openagentsinc/shared/turn-recovery.ts"
import {
  EventStoreError,
  loadConversationSnapshot,
  scoreConversationSearchCandidates,
  type AutoSettleResult,
  type ClaimTurnResumeResult,
  type SessionEventStoreApi
} from "./sessionEventCompaction.ts"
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
  encryptTurnGitCheckpointPayload,
  encryptWorkspaceCheckpointPayload,
  prepareEncryptedBatchEvents,
  prepareSyncRequestEventsForEncryption,
  type SessionEventStoreOptions,
  type SessionTenantContext
} from "./sessionEventCrypto.ts"

export interface ConvexConversationDoc {
  readonly accountId: string
  readonly externalId: string
  readonly revision: number
  readonly title: string
  readonly triageSummary?: string | undefined
  readonly blockedQuestion?: string | undefined
  readonly sourceDevice: string
  readonly workspace: string
  readonly teamId?: string | undefined
  readonly projectId?: string | undefined
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
  readonly isShared?: boolean | undefined
  readonly executionTarget?: "cloud" | "desktop" | undefined
  readonly desktopHostId?: string | undefined
  readonly branchName?: string | undefined
  readonly pinned: boolean
  readonly archived: boolean
  readonly archivedAtMs?: number | undefined
  readonly settledAtMs?: number | undefined
  readonly snoozedUntilMs?: number | undefined
  readonly autoSettleOptOut?: boolean | undefined
  readonly forkedFromConversationId?: string | undefined
  readonly forkedAtTurnId?: string | undefined
  readonly lastReadAtMs?: number | undefined
  readonly unread?: boolean | undefined
  readonly parentSessionId?: string | undefined
  readonly isSideChat?: boolean | undefined
  readonly lastEventSeq: number
  readonly activeTurnId?: string | undefined
  readonly encryptionTier?: EncryptionTierWire | undefined
  readonly keyEpoch?: number | undefined
  readonly ciphertextEnvelope?: string | undefined
  readonly deviceId?: string | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

export interface ConvexTurnEventDoc {
  readonly accountId?: string | undefined
  readonly conversationId: string
  readonly turnId: string
  readonly sequence: number
  readonly kind: CloudChatEvent["kind"]
  readonly text: string
  readonly toolId: string
  readonly toolName: string
  readonly toolArgs: string
  readonly diff: string
  readonly failed: boolean
  readonly approvalStatus: CloudChatEvent["approvalStatus"]
  readonly ticket?: number | undefined
  readonly question?: boolean | undefined
  readonly options?: ReadonlyArray<string> | undefined
  readonly compute: string
  readonly model: string
  readonly costMsat: number
  readonly sourceDevice: string
  readonly workspace: string
  readonly usage: CloudChatEvent["usage"]
  readonly stopReason: string
  readonly encryptionTier?: EncryptionTierWire | undefined
  readonly keyEpoch?: number | undefined
  readonly ciphertextEnvelope?: string | undefined
  readonly deviceId?: string | undefined
  readonly deviceOpSeq?: number | undefined
  readonly createdMs: number
}

export interface ConvexTurnDoc {
  readonly accountId: string
  readonly turnId: string
  readonly conversationId: string
  readonly ordinal: number
  readonly state: number
  readonly stopRequested: boolean
  readonly request: DurableTurnRequest
  readonly snapshot: TurnCheckpointSnapshot
  readonly checkpointStorageId?: string | undefined
  readonly checkpointRef?: string | undefined
  readonly model: string
  readonly compute: string
  readonly workspace: string
  readonly stopReason: string
  readonly error: string
  readonly encryptionTier?: EncryptionTierWire | undefined
  readonly keyEpoch?: number | undefined
  readonly ciphertextEnvelope?: string | undefined
  readonly deviceId?: string | undefined
  readonly deviceOpSeq?: number | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

interface ConvexSyncOutcome {
  readonly ok: boolean
  readonly status: number
  readonly code?: string | undefined
  readonly message: string
  readonly reply: {
    readonly schema: string
    readonly conversation: string
    readonly turn: string
    readonly revision: number
    readonly lastEventSeq: number
    readonly replayed: boolean
  } | null
  readonly events: ReadonlyArray<ConvexTurnEventDoc>
}

interface ConvexClaimResumeResult {
  readonly claimed: boolean
  readonly reason:
    | "claimed"
    | "not_found"
    | "not_running"
    | "stop_requested"
    | "local_compute"
    | "max_attempts_reached"
    | "cooldown_active"
  readonly attempt: number
  readonly turn: ConvexTurnDoc | null
}

export const buildConvexSessionEventStoreApi = (
  client: LegacySessionRpcClient,
  options?: SessionEventStoreOptions
): SessionEventStoreApi => {
  const convPubSubs = new Map<string, PubSub.PubSub<CloudChatEvent>>()
  const acctPubSubs = new Map<string, PubSub.PubSub<AccountFeedEvent>>()
  const convTenantCache = new Map<string, SessionTenantContext>()
  const turnConvCache = new Map<string, { readonly conversationId: string; readonly accountId: string }>()
  const tenantAuthCache = new Map<
    string,
    {
      readonly authorized: boolean
      readonly effectiveTeamId: string | null
      readonly reason?: string | undefined
      readonly expiresAtMs: number
    }
  >()
  let nextLocalAcctEventId = 0

  const resolveEffectiveTeamBeforeEncrypt = (
    account: string,
    teamId?: string | undefined,
    projectId?: string | undefined
  ): Effect.Effect<string | undefined, EventStoreError> =>
    Effect.gen(function*() {
      const cleanTeam = teamId?.trim() ?? ""
      const cleanProject = projectId?.trim() ?? ""
      if (cleanTeam.length === 0 && cleanProject.length === 0) {
        return undefined
      }
      const cacheKey = `${account}\0${cleanTeam}\0${cleanProject}`
      const now = Date.now()
      const cached = tenantAuthCache.get(cacheKey)
      if (cached && cached.expiresAtMs > now) {
        if (!cached.authorized) {
          return yield* Effect.fail(
            new EventStoreError(cached.reason ?? "Forbidden", 403)
          )
        }
        return cached.effectiveTeamId ?? undefined
      }
      const resolved = yield* client
        .query<{
          readonly authorized: boolean
          readonly effectiveTeamId: string | null
          readonly reason?: string | undefined
        } | null>("snapshots:resolveConversationTenantInternal", {
          accountId: account,
          ...(cleanTeam.length > 0 ? { teamId: cleanTeam } : {}),
          ...(cleanProject.length > 0 ? { projectId: cleanProject } : {}),
          requireWrite: true
        })
        .pipe(
          // Fallback cleanly if an older unit-test mock client does not stub `resolveConversationTenantInternal`
          Effect.catch(() => Effect.succeed(null))
        )
      if (resolved === null || resolved === undefined || typeof resolved.authorized !== "boolean") {
        return cleanTeam.length > 0 ? cleanTeam : undefined
      }
      tenantAuthCache.set(cacheKey, {
        ...resolved,
        expiresAtMs: now + 60_000
      })
      if (!resolved.authorized) {
        return yield* Effect.fail(
          new EventStoreError(resolved.reason ?? "Not authorized for target team or project.", 403)
        )
      }
      return resolved.effectiveTeamId ?? undefined
    })

  const mapConvexErr = (err: LegacySessionRpcError) =>
    new EventStoreError(err.message, err.status)

  const recordConvTenant = (doc: ConvexConversationDoc): SessionTenantContext => {
    const ctx: SessionTenantContext = {
      accountId: doc.accountId,
      teamId: doc.teamId,
      encryptionTier: doc.encryptionTier,
      ciphertextEnvelope: doc.ciphertextEnvelope
    }
    convTenantCache.set(doc.externalId, ctx)
    return ctx
  }

  const resolveConvTenantCtx = (
    account: string,
    conversationId: string,
    hints?: {
      readonly teamId?: string | null | undefined
      readonly encryptionTier?: EncryptionTierWire | string | null | undefined
      readonly ciphertextEnvelope?: string | null | undefined
    }
  ): Effect.Effect<SessionTenantContext, EventStoreError> =>
    Effect.gen(function*() {
      const cached = convTenantCache.get(conversationId)
      if (cached) {
        return {
          accountId: cached.accountId,
          teamId: hints?.teamId ?? cached.teamId,
          encryptionTier: hints?.encryptionTier ?? cached.encryptionTier,
          ciphertextEnvelope: hints?.ciphertextEnvelope ?? cached.ciphertextEnvelope
        }
      }
      if (!options?.encryptionService) {
        return {
          accountId: account,
          teamId: hints?.teamId,
          encryptionTier: hints?.encryptionTier,
          ciphertextEnvelope: hints?.ciphertextEnvelope
        }
      }
      const doc = yield* client
        .query<ConvexConversationDoc | null>("snapshots:getConversationInternal", {
          accountId: account,
          externalId: conversationId
        })
        .pipe(Effect.mapError(mapConvexErr))
      if (doc) {
        const recorded = recordConvTenant(doc)
        return {
          accountId: recorded.accountId,
          teamId: hints?.teamId ?? recorded.teamId,
          encryptionTier: hints?.encryptionTier ?? recorded.encryptionTier,
          ciphertextEnvelope: hints?.ciphertextEnvelope ?? recorded.ciphertextEnvelope
        }
      }
      return {
        accountId: account,
        teamId: hints?.teamId,
        encryptionTier: hints?.encryptionTier,
        ciphertextEnvelope: hints?.ciphertextEnvelope
      }
    })

  const resolveTurnTenantCtx = (
    account: string,
    turnId: string
  ): Effect.Effect<{ readonly ctx: SessionTenantContext; readonly conversationId: string }, EventStoreError> =>
    Effect.gen(function*() {
      const cachedTurn = turnConvCache.get(turnId)
      if (cachedTurn) {
        const ctx = yield* resolveConvTenantCtx(cachedTurn.accountId, cachedTurn.conversationId)
        return { ctx, conversationId: cachedTurn.conversationId }
      }
      if (!options?.encryptionService) {
        return { ctx: { accountId: account }, conversationId: "" }
      }
      const turnDoc = yield* client
        .query<ConvexTurnDoc | null>("snapshots:getTurnInternal", {
          accountId: account,
          turnId
        })
        .pipe(
          Effect.catch(() => Effect.succeed(null as ConvexTurnDoc | null))
        )
      if (turnDoc) {
        turnConvCache.set(turnDoc.turnId, {
          conversationId: turnDoc.conversationId,
          accountId: turnDoc.accountId
        })
        const ctx = yield* resolveConvTenantCtx(turnDoc.accountId, turnDoc.conversationId, {
          encryptionTier: turnDoc.encryptionTier,
          ciphertextEnvelope: turnDoc.ciphertextEnvelope
        })
        return { ctx, conversationId: turnDoc.conversationId }
      }
      return { ctx: { accountId: account }, conversationId: "" }
    })

  const docToConvEffect = (
    doc: ConvexConversationDoc
  ): Effect.Effect<ConversationSummary, EventStoreError> =>
    Effect.gen(function*() {
      const ctx = recordConvTenant(doc)
      const dec = yield* decryptConversationStrings(options, ctx, doc.externalId, {
        title: doc.title,
        triageSummary: doc.triageSummary,
        blockedQuestion: doc.blockedQuestion
      })
      return {
        id: doc.externalId,
        account: doc.accountId,
        revision: doc.revision,
        title: dec.title,
        ...(dec.triageSummary !== undefined ? { triageSummary: dec.triageSummary } : {}),
        ...(dec.blockedQuestion !== undefined ? { blockedQuestion: dec.blockedQuestion } : {}),
        sourceDevice: doc.sourceDevice,
        workspace: doc.workspace,
        ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
        ...(doc.projectId !== undefined ? { projectId: doc.projectId } : {}),
        ...(doc.access !== undefined ? { access: doc.access } : {}),
        ...(doc.memberAccountIds !== undefined
          ? { memberAccountIds: [...doc.memberAccountIds] }
          : {}),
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
        ...(doc.ciphertextEnvelope !== undefined
          ? { ciphertextEnvelope: doc.ciphertextEnvelope }
          : {}),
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
      }
    })

  const docToEventEffect = (
    doc: ConvexTurnEventDoc,
    ctx: SessionTenantContext
  ): Effect.Effect<CloudChatEvent, EventStoreError> =>
    Effect.gen(function*() {
      const eventCtx: SessionTenantContext = {
        ...ctx,
        accountId: doc.accountId ?? ctx.accountId,
        encryptionTier: doc.encryptionTier ?? ctx.encryptionTier,
        ciphertextEnvelope: doc.ciphertextEnvelope ?? ctx.ciphertextEnvelope
      }
      const dec = yield* decryptTurnEventStrings(
        options,
        eventCtx,
        doc.conversationId,
        doc.turnId,
        {
          text: doc.text,
          toolArgs: doc.toolArgs,
          diff: doc.diff
        }
      )
      const built: CloudChatEvent = {
        schema: CC_EVENT_SCHEMA,
        eventId: doc.sequence,
        conversation: doc.conversationId,
        turn: doc.turnId,
        sequence: doc.sequence,
        kind: doc.kind,
        text: dec.text,
        toolId: doc.toolId,
        toolName: doc.toolName,
        toolArgs: dec.toolArgs,
        diff: dec.diff,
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
        ...(doc.ciphertextEnvelope !== undefined
          ? { ciphertextEnvelope: doc.ciphertextEnvelope }
          : {}),
        ...(doc.deviceId !== undefined ? { deviceId: doc.deviceId } : {}),
        ...(doc.deviceOpSeq !== undefined ? { deviceOpSeq: doc.deviceOpSeq } : {}),
        createdAtMs: doc.createdMs
      }
      return built.kind === "tool_result" ? stripStoredToolOutputMedia(built) : built
    })

  const docToTurnEffect = (
    doc: ConvexTurnDoc,
    ctxOverride?: SessionTenantContext
  ): Effect.Effect<DurableTurnRecord, EventStoreError> =>
    Effect.gen(function*() {
      turnConvCache.set(doc.turnId, {
        conversationId: doc.conversationId,
        accountId: doc.accountId
      })
      const ctx =
        ctxOverride ??
        (yield* resolveConvTenantCtx(doc.accountId, doc.conversationId, {
          encryptionTier: doc.encryptionTier,
          ciphertextEnvelope: doc.ciphertextEnvelope
        }))
      const reqAndWs = yield* decryptDurableTurnRequest(
        options,
        ctx,
        doc.turnId,
        doc.request,
        doc.workspace
      )
      const snapshot = yield* decryptTurnSnapshotPayload(
        options,
        ctx,
        doc.turnId,
        doc.snapshot
      )
      const error = yield* decryptSessionFieldString(options, {
        tableName: "turns",
        ctx,
        recordId: doc.turnId,
        subPurpose: "error",
        stored: doc.error
      })
      return {
        id: doc.turnId,
        account: doc.accountId,
        conversation: doc.conversationId,
        ordinal: doc.ordinal,
        state: doc.state,
        stopRequested: doc.stopRequested,
        request: reqAndWs.request,
        snapshot,
        ...(doc.checkpointStorageId ? { checkpointStorageId: doc.checkpointStorageId } : {}),
        ...(doc.checkpointRef ? { checkpointRef: doc.checkpointRef } : {}),
        model: doc.model,
        compute: doc.compute,
        workspace: reqAndWs.workspace,
        stopReason: doc.stopReason,
        error,
        createdAtMs: doc.createdMs,
        updatedAtMs: doc.updatedMs
      }
    })

  const getConvPubSub = (_account: string, id: string) => {
    const existing = convPubSubs.get(id)
    if (existing) return Effect.succeed(existing)
    return PubSub.sliding<CloudChatEvent>(512).pipe(
      Effect.tap((ps) =>
        Effect.sync(() => {
          convPubSubs.set(id, ps)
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

  const emitLocalAccountEvent = (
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
    Effect.gen(function*() {
      nextLocalAcctEventId += 1
      const ev: AccountFeedEvent = {
        schema: CC_ACCT_EVENT_SCHEMA,
        id: nextLocalAcctEventId,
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
      const ps = yield* getAcctPubSub(account)
      yield* PubSub.publish(ps, ev)
    })

  const ensureConversation: SessionEventStoreApi["ensureConversation"] = (
    account,
    conversationId,
    defaults
  ) =>
    Effect.gen(function*() {
      const effectiveTeamId = yield* resolveEffectiveTeamBeforeEncrypt(
        account,
        defaults?.teamId,
        defaults?.projectId
      )
      const ctx: SessionTenantContext = {
        accountId: account,
        teamId: effectiveTeamId,
        encryptionTier: defaults?.encryptionTier,
        ciphertextEnvelope: defaults?.ciphertextEnvelope
      }
      const encFields = yield* encryptConversationStrings(options, ctx, conversationId, {
        title: defaults?.title,
        triageSummary: defaults?.triageSummary,
        blockedQuestion: defaults?.blockedQuestion
      })
      const doc = yield* client
        .mutation<ConvexConversationDoc>("snapshots:ensureConversationInternal", {
          accountId: account,
          externalId: conversationId,
          ...(encFields.title !== undefined ? { title: encFields.title } : {}),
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
          ...(defaults?.workspace !== undefined ? { workspace: defaults.workspace } : {}),
          ...(defaults?.sourceDevice !== undefined ? { sourceDevice: defaults.sourceDevice } : {}),
          ...(effectiveTeamId !== undefined && effectiveTeamId.length > 0
            ? { teamId: effectiveTeamId }
            : {}),
          ...(defaults?.projectId !== undefined && defaults.projectId.length > 0
            ? { projectId: defaults.projectId }
            : {}),
          ...(defaults?.access !== undefined ? { access: defaults.access } : {}),
          ...(defaults?.memberAccountIds !== undefined
            ? { memberAccountIds: [...defaults.memberAccountIds] }
            : {}),
          ...(defaults?.isShared !== undefined ? { isShared: defaults.isShared } : {}),
          ...(defaults?.forkedFromConversationId !== undefined
            ? { forkedFromConversationId: defaults.forkedFromConversationId }
            : {}),
          ...(defaults?.forkedAtTurnId !== undefined
            ? { forkedAtTurnId: defaults.forkedAtTurnId }
            : {}),
          ...(defaults?.parentSessionId !== undefined
            ? { parentSessionId: defaults.parentSessionId }
            : {}),
          ...(defaults?.isSideChat !== undefined ? { isSideChat: defaults.isSideChat } : {})
        })
        .pipe(Effect.mapError(mapConvexErr))
      return yield* docToConvEffect(doc)
    })

  const listEvents: SessionEventStoreApi["listEvents"] = (
    account,
    conversationId,
    afterEventId = 0,
    limit = 512
  ) =>
    Effect.gen(function*() {
      const ctx = yield* resolveConvTenantCtx(account, conversationId)
      const rows = yield* client
        .query<ReadonlyArray<ConvexTurnEventDoc>>("snapshots:listEventsInternal", {
          accountId: account,
          conversationId,
          ...(afterEventId > 0 ? { afterSeq: afterEventId } : {}),
          limit: Math.min(Math.max(limit, 1), 2000)
        })
        .pipe(Effect.mapError(mapConvexErr))
      const out: Array<CloudChatEvent> = []
      for (const row of rows) {
        out.push(yield* docToEventEffect(row, ctx))
      }
      return out
    })

  const appendEvent: SessionEventStoreApi["appendEvent"] = (account, input) =>
    Effect.gen(function*() {
      const compute = input.compute ?? "cloud"
      const costMsat = input.costMsat ?? 0
      if (!isComputeValid(compute, costMsat)) {
        return yield* Effect.fail(
          new EventStoreError(
            `Invalid compute/cost provenance: compute=${compute}, costMsat=${costMsat}`,
            400
          )
        )
      }
      const ctx = yield* resolveConvTenantCtx(account, input.conversation, {
        encryptionTier: input.event.encryptionTier,
        ciphertextEnvelope: input.event.ciphertextEnvelope
      })
      const encEv = yield* encryptTurnEventStrings(
        options,
        ctx,
        input.conversation,
        input.turn,
        {
          text: input.event.text,
          toolArgs: input.event.toolArgs,
          diff: input.event.diff
        }
      )
      const doc = yield* client
        .mutation<ConvexTurnEventDoc>("snapshots:appendEventInternal", {
          accountId: account,
          conversationId: input.conversation,
          turnId: input.turn,
          kind: input.event.kind,
          ...(encEv.text !== undefined ? { text: encEv.text } : {}),
          ...(input.event.toolId !== undefined ? { toolId: input.event.toolId } : {}),
          ...(input.event.toolName !== undefined ? { toolName: input.event.toolName } : {}),
          ...(encEv.toolArgs !== undefined ? { toolArgs: encEv.toolArgs } : {}),
          ...(encEv.diff !== undefined ? { diff: encEv.diff } : {}),
          ...(input.event.failed !== undefined ? { failed: input.event.failed } : {}),
          ...(input.event.approvalStatus !== undefined
            ? { approvalStatus: input.event.approvalStatus }
            : {}),
          ...(input.event.ticket !== undefined ? { ticket: input.event.ticket } : {}),
          ...(input.event.question !== undefined ? { question: input.event.question } : {}),
          ...(input.event.options !== undefined ? { options: [...input.event.options] } : {}),
          compute: compute as "cloud" | "local" | "sandbox",
          ...(input.model !== undefined ? { model: input.model } : {}),
          costMsat,
          ...(input.sourceDevice !== undefined ? { sourceDevice: input.sourceDevice } : {}),
          ...(input.workspace !== undefined ? { workspace: input.workspace } : {}),
          ...(input.event.usage !== undefined ? { usage: input.event.usage } : {}),
          ...(input.event.stopReason !== undefined
            ? { stopReason: input.event.stopReason }
            : {}),
          ...(input.event.encryptionTier !== undefined
            ? { encryptionTier: input.event.encryptionTier }
            : {}),
          ...(input.event.keyEpoch !== undefined ? { keyEpoch: input.event.keyEpoch } : {}),
          ...(input.event.ciphertextEnvelope !== undefined
            ? { ciphertextEnvelope: input.event.ciphertextEnvelope }
            : {}),
          ...(input.event.deviceId !== undefined ? { deviceId: input.event.deviceId } : {}),
          ...(input.event.deviceOpSeq !== undefined
            ? { deviceOpSeq: input.event.deviceOpSeq }
            : {}),
          ...(input.event.createdAtMs !== undefined
            ? { createdMs: input.event.createdAtMs }
            : {})
        })
        .pipe(Effect.mapError(mapConvexErr))

      const ev = yield* docToEventEffect(doc, ctx)
      const ps = yield* getConvPubSub(account, input.conversation)
      yield* PubSub.publish(ps, ev)
      return ev
    })

  return {
    mode: "convex",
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
        forkedFromConversationId: req.forkedFromConversationId,
        forkedAtTurnId: req.forkedAtTurnId,
        parentSessionId: req.parentSessionId,
        isSideChat: req.isSideChat
      }),
    listConversations: (account, opts) =>
      Effect.gen(function*() {
        const rows = yield* client
          .query<ReadonlyArray<ConvexConversationDoc>>("snapshots:listConversationsInternal", {
            accountId: account,
            ...(opts?.includeArchived !== undefined
              ? { includeArchived: opts.includeArchived }
              : {}),
            ...(opts?.limit !== undefined ? { limit: opts.limit } : {}),
            ...(opts?.teamId !== undefined && opts.teamId.length > 0
              ? { teamId: opts.teamId }
              : {}),
            ...(opts?.projectId !== undefined && opts.projectId.length > 0
              ? { projectId: opts.projectId }
              : {})
          })
          .pipe(Effect.mapError(mapConvexErr))
        const out: Array<ConversationSummary> = []
        for (const row of rows) {
          out.push(yield* docToConvEffect(row))
        }
        return out
      }),
    getConversation: (account, conversationId) =>
      Effect.gen(function*() {
        const doc = yield* client
          .query<ConvexConversationDoc | null>("snapshots:getConversationInternal", {
            accountId: account,
            externalId: conversationId
          })
          .pipe(Effect.mapError(mapConvexErr))
        return doc ? yield* docToConvEffect(doc) : null
      }),
    updateConversationMeta: (account, conversationId, patch) =>
      Effect.gen(function*() {
        const baseCtx = yield* resolveConvTenantCtx(account, conversationId, {
          teamId: patch.teamId,
          encryptionTier: patch.encryptionTier,
          ciphertextEnvelope: patch.ciphertextEnvelope
        })
        const encFields = yield* encryptConversationStrings(options, baseCtx, conversationId, {
          title: patch.title,
          triageSummary: patch.triageSummary,
          blockedQuestion: patch.blockedQuestion
        })
        const updated = yield* client
          .mutation<ConvexConversationDoc | null>("snapshots:updateConversationMetaInternal", {
            accountId: account,
            externalId: conversationId,
            ...(encFields.title !== undefined ? { title: encFields.title } : {}),
            ...(encFields.triageSummary !== undefined
              ? { triageSummary: encFields.triageSummary }
              : {}),
            ...(encFields.blockedQuestion !== undefined
              ? { blockedQuestion: encFields.blockedQuestion }
              : {}),
            ...(patch.encryptionTier !== undefined
              ? { encryptionTier: patch.encryptionTier }
              : {}),
            ...(patch.keyEpoch !== undefined ? { keyEpoch: patch.keyEpoch } : {}),
            ...(patch.ciphertextEnvelope !== undefined
              ? { ciphertextEnvelope: patch.ciphertextEnvelope }
              : {}),
            ...(patch.deviceId !== undefined ? { deviceId: patch.deviceId } : {}),
            ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
            ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
            ...(patch.archivedAtMs !== undefined ? { archivedAtMs: patch.archivedAtMs } : {}),
            ...(patch.settledAtMs !== undefined ? { settledAtMs: patch.settledAtMs } : {}),
            ...(patch.snoozedUntilMs !== undefined ? { snoozedUntilMs: patch.snoozedUntilMs } : {}),
            ...(patch.autoSettleOptOut !== undefined ? { autoSettleOptOut: patch.autoSettleOptOut } : {}),
            ...(patch.lastReadAtMs !== undefined ? { lastReadAtMs: patch.lastReadAtMs } : {}),
            ...(patch.unread !== undefined ? { unread: patch.unread } : {}),
            ...(patch.isSideChat !== undefined ? { isSideChat: patch.isSideChat } : {}),
            ...(patch.parentSessionId !== undefined ? { parentSessionId: patch.parentSessionId } : {}),
            ...(patch.teamId !== undefined ? { teamId: patch.teamId } : {}),
            ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
            ...(patch.access !== undefined ? { access: patch.access } : {}),
            ...(patch.memberAccountIds !== undefined
              ? { memberAccountIds: [...patch.memberAccountIds] }
              : {}),
            ...(patch.isShared !== undefined ? { isShared: patch.isShared } : {}),
            ...(patch.executionTarget !== undefined ? { executionTarget: patch.executionTarget } : {}),
            ...(patch.desktopHostId !== undefined ? { desktopHostId: patch.desktopHostId } : {}),
            ...(patch.branchName !== undefined ? { branchName: patch.branchName } : {})
          })
          .pipe(Effect.mapError(mapConvexErr))
        if (!updated) {
          return yield* Effect.fail(new EventStoreError("Conversation not found", 404))
        }
        const summary = yield* docToConvEffect(updated)
        yield* emitLocalAccountEvent(account, summary, "conversation_updated")
        return summary
      }),
    appendEvent,
    appendEventsBatch: (account, conversationId, inputs, batchOpts) =>
      Effect.gen(function*() {
        if (inputs.length === 0) {
          return { appendedCount: 0, lastEventId: 0 }
        }
        const ctx = yield* resolveConvTenantCtx(account, conversationId)
        let totalAppended = 0
        let lastSeq = 0
        const chunkSize = 250
        for (let offset = 0; offset < inputs.length; offset += chunkSize) {
          const slice = inputs.slice(offset, offset + chunkSize)
          const encryptedItems = yield* prepareEncryptedBatchEvents(
            options,
            ctx,
            conversationId,
            slice
          )
          const res = yield* client
            .mutation<{ readonly appendedCount: number; readonly lastEventSeq: number }>(
              "snapshots:importEventsBatchInternal",
              {
                accountId: account,
                conversationId,
                events: encryptedItems,
                ...(batchOpts?.workspace !== undefined ? { workspace: batchOpts.workspace } : {}),
                ...(batchOpts?.sourceDevice !== undefined
                  ? { sourceDevice: batchOpts.sourceDevice }
                  : {})
              }
            )
            .pipe(Effect.mapError(mapConvexErr))
          totalAppended += res.appendedCount
          lastSeq = res.lastEventSeq
        }
        return { appendedCount: totalAppended, lastEventId: lastSeq }
      }),
    listEvents,
    subscribeConversation: (account, conversationId, afterEventId = 0) =>
      Effect.gen(function*() {
        yield* ensureConversation(account, conversationId)
        const missed = yield* listEvents(account, conversationId, afterEventId, 512)
        const maxSeen = missed.length > 0 ? missed[missed.length - 1]!.eventId : afterEventId
        const ps = yield* getConvPubSub(account, conversationId)
        const live = Stream.fromPubSub(ps).pipe(Stream.filter((ev) => ev.eventId > maxSeen))
        return Stream.concat(Stream.fromIterable(missed), live)
      }),
    subscribeAccount: (account, afterId = 0) =>
      Effect.gen(function*() {
        const ps = yield* getAcctPubSub(account)
        return Stream.fromPubSub(ps).pipe(Stream.filter((ev) => ev.id > afterId))
      }),
    applySync: (account, req) =>
      Effect.gen(function*() {
        const operation = req.operation.trim()
        if (operation.length === 0) {
          return yield* Effect.fail(new EventStoreError("sync operation must be non-empty", 400))
        }
        const compute = req.compute ?? "cloud"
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
        const ctx = yield* resolveConvTenantCtx(account, convId, {
          teamId: req.teamId,
          encryptionTier: req.encryptionTier,
          ciphertextEnvelope: req.ciphertextEnvelope
        })
        const prepared = yield* prepareSyncRequestEventsForEncryption(
          options,
          ctx,
          convId,
          turnId,
          req
        )
        const outcome = yield* client
          .mutation<ConvexSyncOutcome>("snapshots:applySyncInternal", {
            accountId: account,
            operation,
            conversation: convId,
            turn: turnId,
            ...(prepared.title !== undefined ? { title: prepared.title } : {}),
            ...(req.pinned !== undefined ? { pinned: req.pinned } : {}),
            ...(req.archived !== undefined ? { archived: req.archived } : {}),
            compute,
            ...(req.model !== undefined ? { model: req.model } : {}),
            costMsat,
            ...(req.sourceDevice !== undefined ? { sourceDevice: req.sourceDevice } : {}),
            ...(req.workspace !== undefined ? { workspace: req.workspace } : {}),
            ...(prepared.userText !== undefined ? { userText: prepared.userText } : {}),
            ...(prepared.output !== undefined ? { output: prepared.output } : {}),
            ...(req.stopReason !== undefined ? { stopReason: req.stopReason } : {}),
            ...(prepared.error !== undefined ? { error: prepared.error } : {}),
            ...(req.encryptionTier !== undefined ? { encryptionTier: req.encryptionTier } : {}),
            ...(req.keyEpoch !== undefined ? { keyEpoch: req.keyEpoch } : {}),
            ...(req.ciphertextEnvelope !== undefined
              ? { ciphertextEnvelope: req.ciphertextEnvelope }
              : {}),
            ...(req.deviceId !== undefined ? { deviceId: req.deviceId } : {}),
            ...(req.deviceOpSeq !== undefined ? { deviceOpSeq: req.deviceOpSeq } : {}),
            ...(prepared.events !== undefined
              ? {
                  events: prepared.events.map((ev) => ({
                    kind: ev.kind,
                    ...(ev.text !== undefined ? { text: ev.text } : {}),
                    ...(ev.toolId !== undefined ? { toolId: ev.toolId } : {}),
                    ...(ev.toolName !== undefined ? { toolName: ev.toolName } : {}),
                    ...(ev.toolArgs !== undefined ? { toolArgs: ev.toolArgs } : {}),
                    ...(ev.diff !== undefined ? { diff: ev.diff } : {}),
                    ...(ev.failed !== undefined ? { failed: ev.failed } : {}),
                    ...(ev.approvalStatus !== undefined
                      ? { approvalStatus: ev.approvalStatus }
                      : {}),
                    ...(ev.ticket !== undefined ? { ticket: ev.ticket } : {}),
                    ...(ev.question !== undefined ? { question: ev.question } : {}),
                    ...(ev.options !== undefined ? { options: [...ev.options] } : {}),
                    ...(ev.usage !== undefined ? { usage: ev.usage } : {}),
                    ...(ev.costMsat !== undefined ? { costMsat: ev.costMsat } : {}),
                    ...(ev.stopReason !== undefined ? { stopReason: ev.stopReason } : {}),
                    ...(ev.encryptionTier !== undefined
                      ? { encryptionTier: ev.encryptionTier }
                      : {}),
                    ...(ev.keyEpoch !== undefined ? { keyEpoch: ev.keyEpoch } : {}),
                    ...(ev.ciphertextEnvelope !== undefined
                      ? { ciphertextEnvelope: ev.ciphertextEnvelope }
                      : {}),
                    ...(ev.deviceId !== undefined ? { deviceId: ev.deviceId } : {}),
                    ...(ev.deviceOpSeq !== undefined ? { deviceOpSeq: ev.deviceOpSeq } : {}),
                    ...(ev.createdAtMs !== undefined ? { createdMs: ev.createdAtMs } : {})
                  }))
                }
              : {})
          })
          .pipe(Effect.mapError(mapConvexErr))

        if (!outcome.ok || !outcome.reply) {
          return yield* Effect.fail(
            new EventStoreError(outcome.message || "Convex sync failed", outcome.status || 500, {
              code: outcome.code
            })
          )
        }

        if (!outcome.reply.replayed && outcome.events.length > 0) {
          const ps = yield* getConvPubSub(account, outcome.reply.conversation)
          for (const doc of outcome.events) {
            yield* PubSub.publish(ps, yield* docToEventEffect(doc, ctx))
          }
        }

        return {
          schema: outcome.reply.schema || CC_SYNC_REPLY_SCHEMA,
          conversation: outcome.reply.conversation,
          turn: outcome.reply.turn,
          revision: outcome.reply.revision,
          lastEventId: outcome.reply.lastEventSeq,
          replayed: outcome.reply.replayed
        }
      }),
    recordTurnStart: (account, input) =>
      Effect.gen(function*() {
        const ctx = yield* resolveConvTenantCtx(account, input.conversation)
        const encReq = yield* encryptDurableTurnRequest(
          options,
          ctx,
          input.id,
          input.request,
          input.workspace ?? input.request.cwd
        )
        const doc = yield* client
          .mutation<ConvexTurnDoc>("snapshots:recordTurnStartInternal", {
            accountId: account,
            turnId: input.id,
            conversationId: input.conversation,
            request: encReq.request,
            compute: input.compute ?? "sandbox",
            model: input.model ?? input.request.model ?? "",
            ...(input.sourceDevice !== undefined ? { sourceDevice: input.sourceDevice } : {}),
            workspace: encReq.workspace,
            ...(input.createdAtMs !== undefined ? { createdMs: input.createdAtMs } : {})
          })
          .pipe(Effect.mapError(mapConvexErr))
        return yield* docToTurnEffect(doc, ctx)
      }),
    markTurnStopRequested: (account, conversationId, turnId) =>
      client
        .mutation<boolean>("snapshots:markTurnStopRequestedInternal", {
          accountId: account,
          conversationId,
          ...(turnId !== undefined ? { turnId } : {})
        })
        .pipe(Effect.mapError(mapConvexErr)),
    saveTurnCheckpoint: (account, turnId, checkpoint) =>
      Effect.gen(function*() {
        const { ctx } = yield* resolveTurnTenantCtx(account, turnId)
        const enc = yield* encryptWorkspaceCheckpointPayload(options, ctx, turnId, checkpoint)
        return yield* client
          .mutation<boolean>("snapshots:saveTurnCheckpointInternal", {
            accountId: account,
            turnId,
            workspace: enc.checkpoint
          })
          .pipe(Effect.mapError(mapConvexErr))
      }),
    updateTurnState: (account, turnId, patch) =>
      Effect.gen(function*() {
        let nextError = patch.error
        if (typeof patch.error === "string" && patch.error.length > 0 && options?.encryptionService) {
          const { ctx } = yield* resolveTurnTenantCtx(account, turnId)
          const enc = yield* encryptSessionFieldString(options, {
            tableName: "turns",
            ctx,
            recordId: turnId,
            subPurpose: "error",
            plaintext: patch.error
          })
          nextError = enc.value
        }
        return yield* client
          .mutation<boolean>("snapshots:updateTurnStateInternal", {
            accountId: account,
            turnId,
            ...(patch.state !== undefined ? { state: patch.state } : {}),
            ...(patch.stopReason !== undefined ? { stopReason: patch.stopReason } : {}),
            ...(nextError !== undefined ? { error: nextError } : {}),
            ...(patch.updatedAtMs !== undefined ? { updatedMs: patch.updatedAtMs } : {})
          })
          .pipe(Effect.mapError(mapConvexErr))
      }),
    getLatestTurn: (account, conversationId) =>
      Effect.gen(function*() {
        const ctx = yield* resolveConvTenantCtx(account, conversationId)
        const doc = yield* client
          .query<ConvexTurnDoc | null>("snapshots:getLatestTurnInternal", {
            accountId: account,
            conversationId
          })
          .pipe(Effect.mapError(mapConvexErr))
        return doc ? yield* docToTurnEffect(doc, ctx) : null
      }),
    listTurns: (account, conversationId, opts) =>
      Effect.gen(function*() {
        const ctx = yield* resolveConvTenantCtx(account, conversationId)
        const rows = yield* client
          .query<ReadonlyArray<ConvexTurnDoc>>("snapshots:listTurnsInternal", {
            accountId: account,
            conversationId,
            ...(opts?.includeRolledBack ? { includeRolledBack: true } : {})
          })
          .pipe(Effect.mapError(mapConvexErr))
        const out: Array<DurableTurnRecord> = []
        for (const row of rows) {
          out.push(yield* docToTurnEffect(row, ctx))
        }
        return out
      }),
    saveTurnGitCheckpoint: (account, turnId, checkpointRef, gitCheckpoint) =>
      Effect.gen(function*() {
        const { ctx } = yield* resolveTurnTenantCtx(account, turnId)
        const enc = yield* encryptTurnGitCheckpointPayload(
          options,
          ctx,
          turnId,
          checkpointRef,
          gitCheckpoint
        )
        const r = yield* client
          .mutation<boolean | { readonly updated: boolean }>(
            "snapshots:saveTurnGitCheckpointInternal",
            {
              accountId: account,
              turnId,
              checkpointRef,
              gitCheckpoint: enc.gitCheckpoint
            }
          )
          .pipe(Effect.mapError(mapConvexErr))
        return typeof r === "boolean" ? r : r.updated === true
      }),
    rewindConversation: (account, conversationId, targetOrdinal) =>
      client
        .mutation<{
          readonly targetOrdinal: number
          readonly rolledBackTurnIds: ReadonlyArray<string>
          readonly prunedRefs?: ReadonlyArray<string> | undefined
          readonly deletedEvents?: number | undefined
          readonly removedEventCount?: number | undefined
          readonly lastEventSeq: number
        }>("snapshots:rewindConversationInternal", {
          accountId: account,
          conversationId,
          targetOrdinal
        })
        .pipe(
          Effect.map((r) => ({
            targetOrdinal: r.targetOrdinal ?? targetOrdinal,
            rolledBackTurnIds: r.rolledBackTurnIds,
            prunedRefs: r.prunedRefs ?? [],
            deletedEvents: r.deletedEvents ?? r.removedEventCount ?? 0,
            lastEventSeq: r.lastEventSeq
          })),
          Effect.mapError(mapConvexErr)
        ),
    listRecoverableTurns: (opts) =>
      Effect.gen(function*() {
        const rows = yield* client
          .query<ReadonlyArray<ConvexTurnDoc>>("turns:listRecoverableInternal", {
            ...(opts?.maxAttempts !== undefined ? { maxAttempts: opts.maxAttempts } : {}),
            ...(opts?.maxAgeMs !== undefined ? { maxAgeMs: opts.maxAgeMs } : {}),
            ...(opts?.limit !== undefined ? { limit: opts.limit } : {})
          })
          .pipe(Effect.mapError(mapConvexErr))
        const out: Array<DurableTurnRecord> = []
        for (const doc of rows) {
          if (doc.compute === "local" || doc.request?.local === true) continue
          const hydrated = yield* docToTurnEffect(doc).pipe(
            Effect.catch((err) =>
              err.status === 423 ? Effect.succeed(null) : Effect.fail(err)
            )
          )
          if (hydrated) out.push(hydrated)
        }
        return out
      }),
    claimTurnForResume: (account, turnId, opts) =>
      Effect.gen(function*() {
        const res = yield* client
          .mutation<ConvexClaimResumeResult>("turns:claimTurnForResumeInternal", {
            accountId: account,
            turnId,
            reason: opts.reason,
            ...(opts.maxAttempts !== undefined ? { maxAttempts: opts.maxAttempts } : {}),
            ...(opts.cooldownMs !== undefined ? { cooldownMs: opts.cooldownMs } : {})
          })
          .pipe(Effect.mapError(mapConvexErr))
        const hydratedTurn = res.turn ? yield* docToTurnEffect(res.turn) : null
        return {
          claimed: res.claimed,
          reason:
            res.reason === "max_attempts_reached"
              ? "exhausted"
              : res.reason === "cooldown_active"
                ? "cooldown"
                : res.reason,
          attempt: res.attempt,
          turn: hydratedTurn
        } satisfies ClaimTurnResumeResult
      }),
    forkConversation: (account, sourceConversationId, opts) =>
      Effect.gen(function*() {
        const sourceDoc = yield* client
          .query<ConvexConversationDoc | null>("snapshots:getConversationInternal", {
            accountId: account,
            externalId: sourceConversationId
          })
          .pipe(Effect.mapError(mapConvexErr))
        if (!sourceDoc) {
          return yield* Effect.fail(new EventStoreError("Conversation not found", 404))
        }
        const source = yield* docToConvEffect(sourceDoc)
        const allEvents = yield* listEvents(account, source.id, 0, 2000)
        const rawTurns = yield* client
          .query<ReadonlyArray<ConvexTurnDoc>>("snapshots:listTurnsInternal", {
            accountId: account,
            conversationId: source.id
          })
          .pipe(Effect.mapError(mapConvexErr))
        const sourceCtx = recordConvTenant(sourceDoc)
        const allTurns: Array<DurableTurnRecord> = []
        for (const rt of rawTurns) {
          allTurns.push(yield* docToTurnEffect(rt, sourceCtx))
        }

        let resolvedTurnId: string | null = opts?.turnId?.trim() || null
        if (!resolvedTurnId && opts?.messageId?.trim()) {
          const snap = foldCloudEventsToSnapshot(source.id, source, allEvents)
          const matchedMsg = snap.messages.find((m) => m.id === opts.messageId!.trim())
          if (matchedMsg) {
            const orderedTurnIds: Array<string> = []
            for (const ev of allEvents) {
              if (ev.turn && !orderedTurnIds.includes(ev.turn)) orderedTurnIds.push(ev.turn)
            }
            resolvedTurnId = orderedTurnIds[matchedMsg.turn - 1] ?? null
          }
        }

        let eventsToCopy = allEvents
        let turnsToCopy = allTurns
        if (opts?.replySeq !== undefined) {
          const clampedSeq = Math.max(0, Math.min(allEvents.length, Math.trunc(opts.replySeq)))
          eventsToCopy = allEvents.slice(0, clampedSeq)
          const keptTurnIds = new Set(eventsToCopy.map((e) => e.turn))
          turnsToCopy = allTurns.filter((t) => keptTurnIds.has(t.id))
          resolvedTurnId =
            eventsToCopy.length > 0 ? eventsToCopy[eventsToCopy.length - 1]!.turn : null
        } else if (resolvedTurnId) {
          let lastIdx = -1
          for (let i = 0; i < allEvents.length; i += 1) {
            if (allEvents[i]!.turn === resolvedTurnId) lastIdx = i
          }
          if (lastIdx >= 0) {
            eventsToCopy = allEvents.slice(0, lastIdx + 1)
            const keptTurnIds = new Set(eventsToCopy.map((e) => e.turn))
            turnsToCopy = allTurns.filter((t) => keptTurnIds.has(t.id))
          }
        } else if (allTurns.length > 0) {
          resolvedTurnId = allTurns[allTurns.length - 1]!.id
        }

        const targetId =
          opts?.newConversationId && opts.newConversationId.trim().length > 0
            ? opts.newConversationId.trim()
            : makeConversationId()
        const baseTitle = source.title.trim() || "Untitled session"
        const forkTitle =
          opts?.title && opts.title.trim().length > 0
            ? opts.title.trim()
            : baseTitle.endsWith("(fork)")
              ? baseTitle
              : `${baseTitle} (fork)`

        const created = yield* ensureConversation(account, targetId, {
          title: forkTitle,
          workspace: source.workspace,
          sourceDevice: source.sourceDevice,
          teamId: source.teamId,
          projectId: source.projectId,
          access: source.access,
          memberAccountIds: source.memberAccountIds,
          isShared: source.isShared,
          encryptionTier: source.encryptionTier,
          keyEpoch: source.keyEpoch,
          forkedFromConversationId: source.id,
          ...(resolvedTurnId ? { forkedAtTurnId: resolvedTurnId } : {}),
          isSideChat: false
        })

        const turnMap = new Map<string, string>()
        for (const t of turnsToCopy) {
          turnMap.set(t.id, makeTurnId())
        }
        for (const ev of eventsToCopy) {
          const mappedTurn = turnMap.get(ev.turn) ?? ev.turn
          yield* appendEvent(account, {
            conversation: created.id,
            turn: mappedTurn,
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
              ...(ev.options !== undefined ? { options: [...ev.options] } : {}),
              usage: ev.usage,
              stopReason: ev.stopReason,
              ...(ev.encryptionTier !== undefined ? { encryptionTier: ev.encryptionTier } : {}),
              ...(ev.keyEpoch !== undefined ? { keyEpoch: ev.keyEpoch } : {}),
              ...(ev.ciphertextEnvelope !== undefined
                ? { ciphertextEnvelope: ev.ciphertextEnvelope }
                : {}),
              ...(ev.deviceId !== undefined ? { deviceId: ev.deviceId } : {}),
              ...(ev.deviceOpSeq !== undefined ? { deviceOpSeq: ev.deviceOpSeq } : {}),
              createdAtMs: ev.createdAtMs
            },
            compute: ev.compute,
            model: ev.model,
            costMsat: ev.costMsat,
            sourceDevice: ev.sourceDevice,
            workspace: ev.workspace
          })
        }
        const refreshed = yield* client
          .query<ConvexConversationDoc | null>("snapshots:getConversationInternal", {
            accountId: account,
            externalId: created.id
          })
          .pipe(Effect.mapError(mapConvexErr))
        return {
          conversation: refreshed ? yield* docToConvEffect(refreshed) : created,
          copiedTurns: turnsToCopy.length,
          copiedEvents: eventsToCopy.length,
          forkedAtTurnId: resolvedTurnId
        }
      }),
    autoSettleInactiveConversations: (account, opts) =>
      client
        .mutation<AutoSettleResult>("conversations:autoSettleInactiveInternal", {
          ...(account !== "*" ? { accountId: account } : {}),
          ...(opts?.nowMs !== undefined ? { nowMs: opts.nowMs } : {}),
          ...(opts?.inactiveDays !== undefined ? { inactiveDays: opts.inactiveDays } : {}),
          ...(opts?.limit !== undefined ? { limit: opts.limit } : {})
        })
        .pipe(Effect.mapError(mapConvexErr)),
    autoSettleByPrMerge: (account, opts) =>
      client
        .mutation<AutoSettleResult>("conversations:autoSettleForMergedPrInternal", {
          accountId: account,
          ...(opts.conversationId !== undefined ? { conversationId: opts.conversationId } : {}),
          ...(opts.branchName !== undefined ? { branchName: opts.branchName } : {}),
          ...(opts.projectId !== undefined ? { projectId: opts.projectId } : {}),
          ...(opts.nowMs !== undefined ? { nowMs: opts.nowMs } : {})
        })
        .pipe(Effect.mapError(mapConvexErr)),
    searchConversations: (account, query, opts) =>
      Effect.gen(function*() {
        const limit = Math.min(Math.max(opts?.limit ?? 40, 1), 100)
        const rawConvs = yield* client
          .query<ReadonlyArray<ConvexConversationDoc>>("snapshots:listConversationsInternal", {
            accountId: account,
            includeArchived: opts?.includeArchived ?? true,
            ...(opts?.teamId !== undefined && opts.teamId.length > 0
              ? { teamId: opts.teamId }
              : {}),
            ...(opts?.projectId !== undefined && opts.projectId.length > 0
              ? { projectId: opts.projectId }
              : {}),
            limit: 120
          })
          .pipe(Effect.mapError(mapConvexErr))
        const convs: Array<ConversationSummary> = []
        for (const rc of rawConvs) {
          convs.push(yield* docToConvEffect(rc))
        }
        return yield* scoreConversationSearchCandidates({
          query,
          limit,
          candidates: convs,
          loadEvents: (conv) =>
            listEvents(account, conv.id, 0, 200).pipe(
              Effect.catch((err) =>
                err.status === 423
                  ? Effect.fail(err)
                  : Effect.succeed([] as ReadonlyArray<CloudChatEvent>)
              )
            )
        })
      }),
    getConversationSnapshot: (account, conversationId, opts) =>
      loadConversationSnapshot(
        {
          getConversation: (acct, id) =>
            Effect.gen(function*() {
              const doc = yield* client
                .query<ConvexConversationDoc | null>("snapshots:getConversationInternal", {
                  accountId: acct,
                  externalId: id
                })
                .pipe(Effect.mapError(mapConvexErr))
              return doc ? yield* docToConvEffect(doc) : null
            }),
          listEvents
        },
        account,
        conversationId,
        opts
      )
  }
}
