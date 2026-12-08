import { Context, Effect, Layer, PubSub, Stream } from "effect"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
import {
  CC_ACCT_EVENT_SCHEMA,
  CC_SYNC_REPLY_SCHEMA,
  foldCloudEventsToSnapshot,
  isComputeValid,
  makeConversationId,
  makeTurnId,
  type AccountEventType,
  type AccountFeedEvent,
  type CloudChatEvent,
  type CloudSyncEventInput,
  type CloudSyncReply,
  type ConversationSummary
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  AUTO_SETTLE_DEFAULT_INACTIVE_DAYS,
  evaluateAutoSettleEligibility,
  shouldAutoUnsettleThread,
  shouldAutoWakeThread
} from "@openagentsinc/shared/thread-hygiene.ts"
import { canonicalSyncDigest } from "@openagentsinc/shared/sync-digest.ts"
import {
  AUTO_RESUME_COOLDOWN_MS,
  AUTO_RESUME_MAX_AGE_MS,
  MAX_AUTO_RESUME_ATTEMPTS,
  TURN_STATE_CANCELLED,
  TURN_STATE_COMPLETED,
  TURN_STATE_FAILED,
  TURN_STATE_ROLLED_BACK,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL,
  type DurableTurnRecord,
  type TurnCheckpointSnapshot
} from "@openagentsinc/shared/turn-recovery.ts"
import {
  buildCloudEvent,
  canListMemoryConv,
  checkMemoryConvAccess,
  EventStoreError,
  loadAllConversationEvents,
  loadConversationSnapshot,
  normalizeMemoryConvAcl,
  parseSnapshotCompactionQuery,
  scoreConversationSearchCandidates,
  syncTurnStateFromEvent,
  type AppendEventInput,
  type AutoSettleResult,
  type ClaimTurnResumeResult,
  type ConversationSearchHit,
  type ForkConversationOptions,
  type ForkConversationResult,
  type LoadConversationSnapshotOptions,
  type LoadedConversationSnapshotResult,
  type RawStoredSessionInspection,
  type RecordTurnStartInput,
  type SessionEventStoreApi
} from "./sessionEventCompaction.ts"
import {
  ConvexTenantDekStore,
  EncryptionKeyService,
  makeEncryptionKeyService
} from "./crypto/EncryptionKeyService.ts"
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
  type SessionEventStoreOptions,
  type SessionTenantContext
} from "./sessionEventCrypto.ts"
import { buildConvexSessionEventStoreApi } from "./sessionEventConvex.ts"

export {
  EventStoreError,
  loadAllConversationEvents,
  loadConversationSnapshot,
  parseSnapshotCompactionQuery,
  type AppendEventInput,
  type AutoSettleResult,
  type ClaimTurnResumeResult,
  type ConversationSearchHit,
  type ForkConversationOptions,
  type ForkConversationResult,
  type LoadConversationSnapshotOptions,
  type LoadedConversationSnapshotResult,
  type RawStoredSessionInspection,
  type RecordTurnStartInput,
  type SessionEventStoreApi,
  type SessionEventStoreOptions
}

export class SessionEventStore extends Context.Service<
  SessionEventStore,
  SessionEventStoreApi
>()("openagents/SessionEventStore") {
  /**
   * Complete in-memory canonical event store with exact idempotency, cursor replay,
   * live pubsub semantics, and optional VaultCryptoV2 / Cloud KMS / Team CMEK at-rest encryption.
   */
  static readonly makeMemoryEffect = (
    options?: SessionEventStoreOptions
  ): Effect.Effect<SessionEventStoreApi> =>
    Effect.gen(function*() {
      const conversations = new Map<string, ConversationSummary>()
      const eventsByConv = new Map<string, Array<CloudChatEvent>>()
      const seqByTurn = new Map<string, number>()
      const turnsByKey = new Map<string, DurableTurnRecord>()
      const turnOrdinalByConv = new Map<string, number>()
      const accountFeed = new Map<string, Array<AccountFeedEvent>>()
      const syncReceipts = new Map<string, { readonly digest: string; readonly reply: CloudSyncReply }>()

      const convPubSubs = new Map<string, PubSub.PubSub<CloudChatEvent>>()
      const acctPubSubs = new Map<string, PubSub.PubSub<AccountFeedEvent>>()

      let nextEventId = 0
      let nextAccountEventId = 0

      const convKey = (account: string, id: string) => `${account}\0${id}`
      const turnKey = (account: string, turnId: string) => `${account}\0${turnId}`
      const syncKey = (account: string, op: string) => `${account}\0${op}`

      const applyTurnEventStateMemory = (
        account: string,
        turnId: string,
        ev: Pick<CloudSyncEventInput, "kind" | "approvalStatus" | "text" | "stopReason">,
        nowMs: number
      ) => {
        const key = turnKey(account, turnId)
        const existing = turnsByKey.get(key)
        if (!existing) return
        const patch = syncTurnStateFromEvent(ev)
        if (!patch) {
          if (existing.state === TURN_STATE_RUNNING || existing.state === TURN_STATE_WAITING_APPROVAL) {
            turnsByKey.set(key, { ...existing, updatedAtMs: Math.max(existing.updatedAtMs, nowMs) })
          }
          return
        }
        const alreadyTerminal =
          existing.state === TURN_STATE_COMPLETED ||
          existing.state === TURN_STATE_FAILED ||
          existing.state === TURN_STATE_CANCELLED
        if (alreadyTerminal && (patch.state === TURN_STATE_RUNNING || patch.state === TURN_STATE_WAITING_APPROVAL)) {
          return
        }
        turnsByKey.set(key, {
          ...existing,
          state: patch.state ?? existing.state,
          stopReason: patch.stopReason ?? existing.stopReason,
          error: patch.error ?? existing.error,
          updatedAtMs: Math.max(existing.updatedAtMs, nowMs)
        })
      }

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
        extra?: { readonly turn?: string | undefined; readonly compute?: string | undefined; readonly model?: string | undefined; readonly costMsat?: number | undefined }
      ) =>
        Effect.gen(function*() {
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

      const findMemoryConversation = (
        account: string,
        conversationId: string,
        requireWrite = false
      ): { readonly key: string; readonly conv: ConversationSummary } | null => {
        const candidates: Array<{ readonly key: string; readonly conv: ConversationSummary }> = []
        for (const [k, c] of conversations.entries()) {
          if (c.id !== conversationId) continue
          if (checkMemoryConvAccess(c, account, requireWrite, options)) {
            candidates.push({ key: k, conv: c })
          }
        }
        if (candidates.length === 0) return null
        if (candidates.length === 1) return candidates[0]!
        candidates.sort((a, b) => {
          const aHas = a.conv.lastEventId > 0 ? 1 : 0
          const bHas = b.conv.lastEventId > 0 ? 1 : 0
          if (aHas !== bHas) return bHas - aHas
          const aScoped = a.conv.teamId || a.conv.projectId ? 1 : 0
          const bScoped = b.conv.teamId || b.conv.projectId ? 1 : 0
          if (aScoped !== bScoped) return bScoped - aScoped
          if (a.conv.lastEventId !== b.conv.lastEventId) return b.conv.lastEventId - a.conv.lastEventId
          const aOwn = a.conv.account === account ? 1 : 0
          const bOwn = b.conv.account === account ? 1 : 0
          if (aOwn !== bOwn) return bOwn - aOwn
          return b.conv.updatedAtMs - a.conv.updatedAtMs
        })
        return candidates[0]!
      }

      const findMemoryTurn = (
        account: string,
        turnId: string
      ): { readonly key: string; readonly turn: DurableTurnRecord } | null => {
        const directKey = turnKey(account, turnId)
        const direct = turnsByKey.get(directKey)
        if (direct) return { key: directKey, turn: direct }
        for (const [k, rec] of turnsByKey.entries()) {
          if (rec.id !== turnId) continue
          const conv = findMemoryConversation(account, rec.conversation)
          if (conv && conv.conv.account === rec.account) {
            return { key: k, turn: rec }
          }
        }
        return null
      }

      const convTenantCtx = (c: ConversationSummary): SessionTenantContext => ({
        accountId: c.account,
        teamId: c.teamId,
        encryptionTier: c.encryptionTier,
        ciphertextEnvelope: c.ciphertextEnvelope
      })

      const hydrateMemoryConv = (
        c: ConversationSummary
      ): Effect.Effect<ConversationSummary, EventStoreError> =>
        decryptConversationStrings(options, convTenantCtx(c), c.id, {
          title: c.title,
          triageSummary: c.triageSummary,
          blockedQuestion: c.blockedQuestion
        }).pipe(
          Effect.map((dec) => ({
            ...c,
            title: dec.title,
            ...(dec.triageSummary !== undefined ? { triageSummary: dec.triageSummary } : {}),
            ...(dec.blockedQuestion !== undefined ? { blockedQuestion: dec.blockedQuestion } : {})
          }))
        )

      const hydrateMemoryEvent = (
        ev: CloudChatEvent,
        ctx: SessionTenantContext
      ): Effect.Effect<CloudChatEvent, EventStoreError> =>
        decryptTurnEventStrings(
          options,
          {
            ...ctx,
            encryptionTier: ev.encryptionTier ?? ctx.encryptionTier,
            ciphertextEnvelope: ev.ciphertextEnvelope ?? ctx.ciphertextEnvelope
          },
          ev.conversation,
          ev.turn,
          {
            text: ev.text,
            toolArgs: ev.toolArgs,
            diff: ev.diff
          }
        ).pipe(
          Effect.map((dec) => ({
            ...ev,
            text: dec.text,
            toolArgs: dec.toolArgs,
            diff: dec.diff
          }))
        )

      const hydrateMemoryTurn = (
        rec: DurableTurnRecord,
        ctx: SessionTenantContext
      ): Effect.Effect<DurableTurnRecord, EventStoreError> =>
        Effect.gen(function*() {
          const reqWs = yield* decryptDurableTurnRequest(
            options,
            ctx,
            rec.id,
            rec.request,
            rec.workspace
          )
          const snap = yield* decryptTurnSnapshotPayload(options, ctx, rec.id, rec.snapshot)
          const errText = yield* decryptSessionFieldString(options, {
            tableName: "turns",
            ctx,
            recordId: rec.id,
            subPurpose: "error",
            stored: rec.error
          })
          return {
            ...rec,
            request: reqWs.request,
            workspace: reqWs.workspace,
            snapshot: snap,
            error: errText
          }
        })

      const ensureConversation: SessionEventStoreApi["ensureConversation"] = (
        account,
        conversationId,
        defaults
      ) =>
        Effect.gen(function*() {
          const found = findMemoryConversation(account, conversationId)
          if (found) return yield* hydrateMemoryConv(found.conv)
          const key = convKey(account, conversationId)
          const now = Date.now()
          let cleanTeamId = defaults?.teamId?.trim() || undefined
          const cleanProjectId = defaults?.projectId?.trim() || undefined
          if (cleanProjectId !== undefined && options?.resolveProjectScope) {
            const projScope = options.resolveProjectScope(account, cleanProjectId)
            if (!projScope.authorized) {
              return yield* Effect.fail(new EventStoreError("Project is not accessible.", 403))
            }
            if (projScope.teamId) {
              if (cleanTeamId && cleanTeamId !== projScope.teamId) {
                return yield* Effect.fail(
                  new EventStoreError("Project belongs to a different team.", 403)
                )
              }
              cleanTeamId = projScope.teamId
            }
          }
          if (cleanTeamId !== undefined && options?.resolveTeamRole) {
            const role = options.resolveTeamRole(account, cleanTeamId)
            if (role === null || role === "viewer") {
              return yield* Effect.fail(
                new EventStoreError("Not authorized to write to target team.", 403)
              )
            }
          }
          const acl = normalizeMemoryConvAcl({
            teamId: cleanTeamId,
            access: defaults?.access,
            memberAccountIds: defaults?.memberAccountIds,
            ownerAccountId: account
          })
          const cleanDesktopHostId = defaults?.desktopHostId?.trim() || undefined
          const cleanBranchName = defaults?.branchName?.trim() || undefined
          const cleanForkFrom = defaults?.forkedFromConversationId?.trim() || undefined
          const cleanForkTurn = defaults?.forkedAtTurnId?.trim() || undefined
          const cleanParentSession = defaults?.parentSessionId?.trim() || undefined
          const ctx: SessionTenantContext = {
            accountId: account,
            teamId: cleanTeamId,
            encryptionTier: defaults?.encryptionTier,
            ciphertextEnvelope: defaults?.ciphertextEnvelope
          }
          const encFields = yield* encryptConversationStrings(options, ctx, conversationId, {
            title: defaults?.title ?? "",
            triageSummary: defaults?.triageSummary,
            blockedQuestion: defaults?.blockedQuestion
          })
          const stored: ConversationSummary = {
            id: conversationId,
            account,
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
            ...(cleanTeamId !== undefined ? { teamId: cleanTeamId } : {}),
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
            ...(defaults?.archivedAtMs !== undefined ? { archivedAtMs: defaults.archivedAtMs } : {}),
            ...(defaults?.settledAtMs !== undefined ? { settledAtMs: defaults.settledAtMs } : {}),
            ...(defaults?.snoozedUntilMs !== undefined ? { snoozedUntilMs: defaults.snoozedUntilMs } : {}),
            ...(defaults?.autoSettleOptOut !== undefined ? { autoSettleOptOut: defaults.autoSettleOptOut } : {}),
            ...(cleanForkFrom !== undefined ? { forkedFromConversationId: cleanForkFrom } : {}),
            ...(cleanForkTurn !== undefined ? { forkedAtTurnId: cleanForkTurn } : {}),
            ...(defaults?.lastReadAtMs !== undefined ? { lastReadAtMs: defaults.lastReadAtMs } : {}),
            ...(defaults?.unread !== undefined ? { unread: defaults.unread } : {}),
            ...(cleanParentSession !== undefined ? { parentSessionId: cleanParentSession } : {}),
            ...(defaults?.isSideChat !== undefined ? { isSideChat: defaults.isSideChat } : {}),
            lastEventId: 0,
            createdAtMs: now,
            updatedAtMs: now
          }
          conversations.set(key, stored)
          eventsByConv.set(key, [])
          const hydrated = yield* hydrateMemoryConv(stored)
          yield* emitAccountEvent(account, hydrated, "conversation_created")
          return hydrated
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
          const existingById = findMemoryConversation(account, input.conversation)
          let targetConversationId = input.conversation
          if (existingById === null && input.turn.trim().length > 0) {
            const existingTurn = findMemoryTurn(account, input.turn.trim())
            if (existingTurn && existingTurn.turn.conversation !== input.conversation) {
              targetConversationId = existingTurn.turn.conversation
            }
          }
          const conv = yield* ensureConversation(account, targetConversationId, {
            workspace: input.workspace,
            sourceDevice: input.sourceDevice
          })
          const rawConv = conversations.get(convKey(conv.account, conv.id)) ?? conv
          const ownerAccount = conv.account
          const resolvedConversationId = conv.id
          const key = convKey(ownerAccount, resolvedConversationId)
          nextEventId += 1
          const turnSeqKey = `${key}\0${input.turn}`
          const nextSeq = (seqByTurn.get(turnSeqKey) ?? 0) + 1
          seqByTurn.set(turnSeqKey, nextSeq)

          const ev = buildCloudEvent(nextEventId, nextSeq, {
            ...input,
            conversation: resolvedConversationId,
            compute,
            costMsat
          })
          const evCtx: SessionTenantContext = {
            ...convTenantCtx(rawConv),
            encryptionTier: ev.encryptionTier ?? rawConv.encryptionTier,
            ciphertextEnvelope: ev.ciphertextEnvelope ?? rawConv.ciphertextEnvelope
          }
          const encEv = yield* encryptTurnEventStrings(
            options,
            evCtx,
            resolvedConversationId,
            ev.turn,
            {
              text: ev.text,
              toolArgs: ev.toolArgs,
              diff: ev.diff
            }
          )
          const storedEv: CloudChatEvent = {
            ...ev,
            ...(encEv.text !== undefined ? { text: encEv.text } : {}),
            ...(encEv.toolArgs !== undefined ? { toolArgs: encEv.toolArgs } : {}),
            ...(encEv.diff !== undefined ? { diff: encEv.diff } : {})
          }
          const list = eventsByConv.get(key) ?? []
          list.push(storedEv)
          eventsByConv.set(key, list)

          const isTerminal =
            ev.kind === "completed" || ev.kind === "failed" || ev.kind === "cancelled"
          const isTurnStart = ev.kind === "started" && !ev.stopReason.startsWith("phase:")
          const nextActiveTurnId = isTerminal
            ? undefined
            : isTurnStart
              ? ev.turn
              : conv.activeTurnId
          const {
            activeTurnId: _prevActiveTurnId,
            snoozedUntilMs: prevSnoozedUntilMs,
            settledAtMs: prevSettledAtMs,
            unread: prevUnread,
            lastReadAtMs: prevLastReadAtMs,
            ...convBase
          } = rawConv
          const shouldWake = shouldAutoWakeThread({
            kind: ev.kind,
            approvalStatus: ev.approvalStatus,
            failed: ev.failed
          })
          const shouldUnsettle = shouldAutoUnsettleThread({ kind: ev.kind })
          const nextSnoozedUntilMs = shouldWake ? undefined : prevSnoozedUntilMs
          const nextSettledAtMs = shouldUnsettle ? undefined : prevSettledAtMs
          const nextUnread =
            ev.kind === "user_message"
              ? false
              : ev.kind === "completed" ||
                  ev.kind === "failed" ||
                  (ev.kind === "approval" && ev.approvalStatus === "requested")
                ? true
                : prevUnread
          const nextLastReadAtMs = ev.kind === "user_message" ? ev.createdAtMs : prevLastReadAtMs
          const updatedStoredConv: ConversationSummary = {
            ...convBase,
            lastEventId: ev.eventId,
            updatedAtMs: ev.createdAtMs,
            sourceDevice: ev.sourceDevice || rawConv.sourceDevice,
            workspace: ev.workspace || rawConv.workspace,
            ...(nextActiveTurnId !== undefined ? { activeTurnId: nextActiveTurnId } : {}),
            ...(nextSnoozedUntilMs !== undefined ? { snoozedUntilMs: nextSnoozedUntilMs } : {}),
            ...(nextSettledAtMs !== undefined ? { settledAtMs: nextSettledAtMs } : {}),
            ...(nextUnread !== undefined ? { unread: nextUnread } : {}),
            ...(nextLastReadAtMs !== undefined ? { lastReadAtMs: nextLastReadAtMs } : {})
          }
          conversations.set(key, updatedStoredConv)
          const updatedConv = { ...updatedStoredConv, title: conv.title }

          const ps = yield* getConvPubSub(ownerAccount, resolvedConversationId)
          yield* PubSub.publish(ps, ev)
          applyTurnEventStateMemory(ownerAccount, input.turn, input.event, ev.createdAtMs)

          if (ev.kind === "started" && !ev.stopReason.startsWith("phase:")) {
            yield* emitAccountEvent(account, updatedConv, "turn_started", {
              turn: ev.turn,
              compute: ev.compute,
              model: ev.model,
              costMsat: ev.costMsat
            })
          } else if (ev.kind === "completed") {
            yield* emitAccountEvent(account, updatedConv, "turn_completed", {
              turn: ev.turn,
              compute: ev.compute,
              model: ev.model,
              costMsat: ev.costMsat
            })
          } else if (ev.kind === "failed") {
            yield* emitAccountEvent(account, updatedConv, "turn_failed", {
              turn: ev.turn,
              compute: ev.compute,
              model: ev.model,
              costMsat: ev.costMsat
            })
          } else if (ev.kind === "cancelled") {
            yield* emitAccountEvent(account, updatedConv, "turn_cancelled", {
              turn: ev.turn,
              compute: ev.compute,
              model: ev.model,
              costMsat: ev.costMsat
            })
          }
          return ev
        })

      return SessionEventStore.of({
        mode: "memory",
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
          Effect.gen(function*() {
            const includeArchived = opts?.includeArchived ?? false
            const limit = Math.min(Math.max(opts?.limit ?? 100, 1), 250)
            const targetTeamId = opts?.teamId?.trim() || ""
            const targetProjectId = opts?.projectId?.trim() || ""
            const rawList: Array<ConversationSummary> = []
            for (const conv of conversations.values()) {
              if (!includeArchived && conv.archived) continue
              if (targetTeamId.length > 0) {
                if (conv.teamId !== targetTeamId) continue
                if (!canListMemoryConv(conv, account, options)) continue
              } else if (targetProjectId.length > 0 && conv.teamId && conv.teamId.length > 0) {
                if (!canListMemoryConv(conv, account, options)) continue
              } else {
                if (conv.account !== account) continue
                if (conv.teamId && conv.teamId.length > 0) continue
              }
              if (targetProjectId.length > 0 && conv.projectId !== targetProjectId) continue
              rawList.push(conv)
            }
            rawList.sort((a, b) => {
              if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
              if (a.updatedAtMs !== b.updatedAtMs) return b.updatedAtMs - a.updatedAtMs
              return a.id.localeCompare(b.id)
            })
            const sliced = rawList.slice(0, limit)
            const out: Array<ConversationSummary> = []
            for (const c of sliced) {
              out.push(yield* hydrateMemoryConv(c))
            }
            return out
          }),

        getConversation: (account, conversationId) =>
          Effect.gen(function*() {
            const found = findMemoryConversation(account, conversationId)
            return found ? yield* hydrateMemoryConv(found.conv) : null
          }),

        updateConversationMeta: (account, conversationId, patch) =>
          Effect.gen(function*() {
            const found = findMemoryConversation(account, conversationId, true)
            if (!found) {
              return yield* Effect.fail(new EventStoreError("Conversation not found", 404))
            }
            const { key, conv: existing } = found
            const now = Date.now()
            const nextTeamId =
              patch.teamId !== undefined
                ? (patch.teamId && patch.teamId.trim().length > 0 ? patch.teamId.trim() : undefined)
                : existing.teamId
            const nextProjectId =
              patch.projectId !== undefined
                ? (patch.projectId && patch.projectId.trim().length > 0
                  ? patch.projectId.trim()
                  : undefined)
                : existing.projectId
            const nextExecutionTarget =
              patch.executionTarget !== undefined
                ? patch.executionTarget
                : existing.executionTarget
            const nextDesktopHostId =
              patch.desktopHostId !== undefined
                ? (patch.desktopHostId && patch.desktopHostId.trim().length > 0
                  ? patch.desktopHostId.trim()
                  : undefined)
                : existing.desktopHostId
            const nextBranchName =
              patch.branchName !== undefined
                ? (patch.branchName && patch.branchName.trim().length > 0
                  ? patch.branchName.trim()
                  : undefined)
                : existing.branchName
            const nextArchived = patch.archived !== undefined ? patch.archived : existing.archived
            const nextArchivedAtMs =
              patch.archivedAtMs !== undefined
                ? (patch.archivedAtMs === null ? undefined : patch.archivedAtMs)
                : patch.archived === true
                  ? (existing.archivedAtMs ?? now)
                  : patch.archived === false
                    ? undefined
                    : existing.archivedAtMs
            const nextSettledAtMs =
              patch.settledAtMs !== undefined
                ? (patch.settledAtMs === null ? undefined : patch.settledAtMs)
                : existing.settledAtMs
            const nextSnoozedUntilMs =
              patch.snoozedUntilMs !== undefined
                ? (patch.snoozedUntilMs === null ? undefined : patch.snoozedUntilMs)
                : existing.snoozedUntilMs
            const nextParentSessionId =
              patch.parentSessionId !== undefined
                ? (patch.parentSessionId && patch.parentSessionId.trim().length > 0
                  ? patch.parentSessionId.trim()
                  : undefined)
                : existing.parentSessionId
            const {
              archivedAtMs: _prevArchivedAtMs,
              settledAtMs: _prevSettledAtMs,
              snoozedUntilMs: _prevSnoozedUntilMs,
              parentSessionId: _prevParentSessionId,
              teamId: _prevTeamId,
              projectId: _prevProjectId,
              access: _prevAccess,
              memberAccountIds: _prevMembers,
              executionTarget: _prevExecutionTarget,
              desktopHostId: _prevDesktopHostId,
              branchName: _prevBranchName,
              triageSummary: _prevTriageSummary,
              blockedQuestion: _prevBlockedQuestion,
              ...existingRest
            } = existing
            const nextEncryptionTier =
              patch.encryptionTier !== undefined ? patch.encryptionTier : existing.encryptionTier
            const nextCiphertextEnvelope =
              patch.ciphertextEnvelope !== undefined
                ? patch.ciphertextEnvelope
                : existing.ciphertextEnvelope
            const metaCtx: SessionTenantContext = {
              accountId: existing.account,
              teamId: nextTeamId,
              encryptionTier: nextEncryptionTier,
              ciphertextEnvelope: nextCiphertextEnvelope
            }
            const encFields = yield* encryptConversationStrings(options, metaCtx, conversationId, {
              title: patch.title,
              triageSummary: patch.triageSummary,
              blockedQuestion: patch.blockedQuestion
            })
            const nextTriageSummary =
              patch.triageSummary !== undefined
                ? (patch.triageSummary === null ? undefined : (encFields.triageSummary ?? undefined))
                : existing.triageSummary
            const nextBlockedQuestion =
              patch.blockedQuestion !== undefined
                ? (patch.blockedQuestion === null
                  ? undefined
                  : (encFields.blockedQuestion ?? undefined))
                : existing.blockedQuestion
            const storedUpdated: ConversationSummary = {
              ...existingRest,
              revision: existing.revision + 1,
              title: encFields.title !== undefined ? encFields.title : existing.title,
              ...(nextTriageSummary !== undefined ? { triageSummary: nextTriageSummary } : {}),
              ...(nextBlockedQuestion !== undefined ? { blockedQuestion: nextBlockedQuestion } : {}),
              ...(nextEncryptionTier !== undefined ? { encryptionTier: nextEncryptionTier } : {}),
              ...(patch.keyEpoch !== undefined ? { keyEpoch: patch.keyEpoch } : {}),
              ...(nextCiphertextEnvelope !== undefined
                ? { ciphertextEnvelope: nextCiphertextEnvelope }
                : {}),
              ...(patch.deviceId !== undefined ? { deviceId: patch.deviceId } : {}),
              pinned: patch.pinned !== undefined ? patch.pinned : existing.pinned,
              archived: nextArchived,
              ...(nextArchivedAtMs !== undefined ? { archivedAtMs: nextArchivedAtMs } : {}),
              ...(nextSettledAtMs !== undefined ? { settledAtMs: nextSettledAtMs } : {}),
              ...(nextSnoozedUntilMs !== undefined ? { snoozedUntilMs: nextSnoozedUntilMs } : {}),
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
              ...(nextParentSessionId !== undefined ? { parentSessionId: nextParentSessionId } : {}),
              ...(nextTeamId !== undefined ? { teamId: nextTeamId } : {}),
              ...(nextProjectId !== undefined ? { projectId: nextProjectId } : {}),
              ...(() => {
                const nextAcl = normalizeMemoryConvAcl({
                  teamId: nextTeamId,
                  access: patch.access ?? existing.access,
                  memberAccountIds: patch.memberAccountIds ?? existing.memberAccountIds,
                  ownerAccountId: existing.account
                })
                return {
                  ...(nextAcl.access !== undefined ? { access: nextAcl.access } : {}),
                  ...(nextAcl.memberAccountIds !== undefined
                    ? { memberAccountIds: [...nextAcl.memberAccountIds] }
                    : {})
                }
              })(),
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
              ...(nextBranchName !== undefined
                ? { branchName: nextBranchName }
                : {}),
              updatedAtMs: existing.updatedAtMs
            }
            conversations.set(key, storedUpdated)
            const updated = yield* hydrateMemoryConv(storedUpdated)
            yield* emitAccountEvent(account, updated, "conversation_updated")
            return updated
          }),

        appendEvent,
        appendEventsBatch: (account, conversationId, inputs) =>
          Effect.gen(function*() {
            let lastEventId = 0
            for (const item of inputs) {
              const appended = yield* appendEvent(account, { ...item, conversation: conversationId })
              lastEventId = appended.eventId
            }
            return { appendedCount: inputs.length, lastEventId }
          }),

        listEvents: (account, conversationId, afterEventId = 0, limit = 512) =>
          Effect.gen(function*() {
            const found = findMemoryConversation(account, conversationId)
            const key = found ? found.key : convKey(account, conversationId)
            const ctx: SessionTenantContext = found
              ? convTenantCtx(found.conv)
              : { accountId: account }
            const list = eventsByConv.get(key) ?? []
            const bounded = Math.min(Math.max(limit, 1), 2000)
            const rawSlice = list.filter((ev) => ev.eventId > afterEventId).slice(0, bounded)
            const out: Array<CloudChatEvent> = []
            for (const ev of rawSlice) {
              out.push(yield* hydrateMemoryEvent(ev, ctx))
            }
            return out
          }),

        subscribeConversation: (account, conversationId, afterEventId = 0) =>
          Effect.gen(function*() {
            const conv = yield* ensureConversation(account, conversationId)
            const ownerAccount = conv.account
            const rawConv = conversations.get(convKey(ownerAccount, conversationId)) ?? conv
            const ctx = convTenantCtx(rawConv)
            const ps = yield* getConvPubSub(ownerAccount, conversationId)
            const rawMissed = (eventsByConv.get(convKey(ownerAccount, conversationId)) ?? []).filter(
              (ev) => ev.eventId > afterEventId
            )
            const missed: Array<CloudChatEvent> = []
            for (const ev of rawMissed) {
              missed.push(yield* hydrateMemoryEvent(ev, ctx))
            }
            const maxSeen = missed.length > 0 ? missed[missed.length - 1]!.eventId : afterEventId
            const live = Stream.fromPubSub(ps).pipe(Stream.filter((ev) => ev.eventId > maxSeen))
            return Stream.concat(Stream.fromIterable(missed), live)
          }),

        subscribeAccount: (account, afterId = 0) =>
          Effect.gen(function*() {
            const ps = yield* getAcctPubSub(account)
            const missed = (accountFeed.get(account) ?? []).filter((ev) => ev.id > afterId)
            const maxSeen = missed.length > 0 ? missed[missed.length - 1]!.id : afterId
            const live = Stream.fromPubSub(ps).pipe(Stream.filter((ev) => ev.id > maxSeen))
            return Stream.concat(Stream.fromIterable(missed), live)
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
            const digest = canonicalSyncDigest(req)
            const rKey = syncKey(account, operation)
            const prior = syncReceipts.get(rKey)
            if (prior) {
              if (prior.digest !== digest) {
                return yield* Effect.fail(
                  new EventStoreError(
                    `Idempotency conflict for operation ${operation}: payload digest mismatch`,
                    409
                  )
                )
              }
              return { ...prior.reply, replayed: true }
            }

            const convId = req.conversation.trim() || makeConversationId()
            const turnId = req.turn && req.turn.trim().length > 0 ? req.turn.trim() : makeTurnId()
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

            if (req.title !== undefined || req.pinned !== undefined || req.archived !== undefined) {
              const key = convKey(conv.account, convId)
              const rawExisting = conversations.get(key) ?? conv
              const syncCtx: SessionTenantContext = {
                ...convTenantCtx(rawExisting),
                encryptionTier: req.encryptionTier ?? rawExisting.encryptionTier,
                ciphertextEnvelope: req.ciphertextEnvelope ?? rawExisting.ciphertextEnvelope
              }
              const encTitle =
                req.title !== undefined
                  ? yield* encryptSessionFieldString(options, {
                      tableName: "conversations",
                      ctx: syncCtx,
                      recordId: convId,
                      subPurpose: "title",
                      plaintext: req.title
                    })
                  : null
              const storedConv: ConversationSummary = {
                ...rawExisting,
                revision: rawExisting.revision + 1,
                title: encTitle ? encTitle.value : rawExisting.title,
                ...(req.encryptionTier !== undefined ? { encryptionTier: req.encryptionTier } : {}),
                ...(req.keyEpoch !== undefined ? { keyEpoch: req.keyEpoch } : {}),
                ...(req.ciphertextEnvelope !== undefined
                  ? { ciphertextEnvelope: req.ciphertextEnvelope }
                  : {}),
                ...(req.deviceId !== undefined ? { deviceId: req.deviceId } : {}),
                pinned: req.pinned !== undefined ? req.pinned : rawExisting.pinned,
                archived: req.archived !== undefined ? req.archived : rawExisting.archived,
                updatedAtMs: Date.now()
              }
              conversations.set(key, storedConv)
              conv = yield* hydrateMemoryConv(storedConv)
              yield* emitAccountEvent(account, conv, "conversation_updated", {
                turn: turnId,
                compute,
                model: req.model,
                costMsat
              })
            }

            let lastEventId = conv.lastEventId
            if (req.userText && req.userText.length > 0) {
              const ev = yield* appendEvent(account, {
                conversation: convId,
                turn: turnId,
                event: { kind: "user_message", text: req.userText },
                compute,
                model: req.model,
                costMsat,
                sourceDevice: req.sourceDevice,
                workspace: req.workspace
              })
              lastEventId = ev.eventId
            }

            for (const item of req.events ?? []) {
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
                event: item,
                compute,
                model: req.model,
                costMsat: itemCostMsat,
                sourceDevice: req.sourceDevice,
                workspace: req.workspace
              })
              lastEventId = ev.eventId
            }

            if (req.output && req.output.length > 0 && !(req.events ?? []).some((e) => e.kind === "completed")) {
              const ev = yield* appendEvent(account, {
                conversation: convId,
                turn: turnId,
                event: { kind: "completed", text: req.output, stopReason: req.stopReason ?? "finished" },
                compute,
                model: req.model,
                costMsat,
                sourceDevice: req.sourceDevice,
                workspace: req.workspace
              })
              lastEventId = ev.eventId
            }

            const finalConv = conversations.get(convKey(conv.account, convId)) ?? conv
            const reply: CloudSyncReply = {
              schema: CC_SYNC_REPLY_SCHEMA,
              conversation: convId,
              turn: turnId,
              revision: finalConv.revision,
              lastEventId,
              replayed: false
            }
            syncReceipts.set(rKey, { digest, reply })
            return reply
          }),

        recordTurnStart: (account, input) =>
          Effect.gen(function*() {
            const existedBefore = findMemoryConversation(account, input.conversation) !== null
            const conv = yield* ensureConversation(account, input.conversation, {
              workspace: input.workspace,
              sourceDevice: input.sourceDevice
            })
            const ownerAccount = conv.account
            const cKey = convKey(ownerAccount, input.conversation)
            const rawConv = conversations.get(cKey) ?? conv
            const ctx = convTenantCtx(rawConv)
            const key = turnKey(ownerAccount, input.id)
            const existing = turnsByKey.get(key)
            if (existing) return yield* hydrateMemoryTurn(existing, ctx)
            const ordinal = (turnOrdinalByConv.get(cKey) ?? 0) + 1
            turnOrdinalByConv.set(cKey, ordinal)
            const now = input.createdAtMs ?? Date.now()
            const plainWorkspace = input.workspace ?? input.request.cwd
            const encReq = yield* encryptDurableTurnRequest(
              options,
              ctx,
              input.id,
              input.request,
              plainWorkspace
            )
            const storedRec: DurableTurnRecord = {
              id: input.id,
              account: ownerAccount,
              conversation: input.conversation,
              ordinal,
              state: TURN_STATE_RUNNING,
              stopRequested: false,
              request: encReq.request,
              snapshot: { resumeAttempts: 0 },
              model: input.model ?? input.request.model ?? "",
              compute: input.compute ?? "sandbox",
              workspace: encReq.workspace,
              stopReason: "",
              error: "",
              createdAtMs: now,
              updatedAtMs: now
            }
            turnsByKey.set(key, storedRec)
            const existingConv = conversations.get(cKey)
            if (existingConv) {
              conversations.set(cKey, {
                ...existingConv,
                activeTurnId: input.id,
                createdAtMs: !existedBefore && input.createdAtMs !== undefined ? now : existingConv.createdAtMs,
                updatedAtMs: !existedBefore && input.createdAtMs !== undefined
                  ? now
                  : Math.max(existingConv.updatedAtMs, now)
              })
            }
            return yield* hydrateMemoryTurn(storedRec, ctx)
          }),

        markTurnStopRequested: (account, conversationId, turnId) =>
          Effect.sync(() => {
            const now = Date.now()
            const foundConv = findMemoryConversation(account, conversationId)
            const ownerAccount = foundConv?.conv.account ?? account
            if (turnId && turnId.length > 0) {
              const key = turnKey(ownerAccount, turnId)
              const existing = turnsByKey.get(key)
              if (!existing || existing.conversation !== conversationId) return false
              turnsByKey.set(key, { ...existing, stopRequested: true, updatedAtMs: now })
              return true
            }
            let latest: DurableTurnRecord | null = null
            for (const rec of turnsByKey.values()) {
              if (rec.account !== ownerAccount || rec.conversation !== conversationId) continue
              if (rec.state !== TURN_STATE_RUNNING && rec.state !== TURN_STATE_WAITING_APPROVAL) continue
              if (latest === null || rec.ordinal > latest.ordinal) latest = rec
            }
            if (!latest) return false
            turnsByKey.set(turnKey(ownerAccount, latest.id), {
              ...latest,
              stopRequested: true,
              updatedAtMs: now
            })
            return true
          }),

        saveTurnCheckpoint: (account, turnId, checkpoint) =>
          Effect.gen(function*() {
            const found = findMemoryTurn(account, turnId)
            if (!found) return false
            const { key, turn: existing } = found
            const canAcceptCompleted = checkpoint.reason === "pre_exit"
            if (
              existing.state !== TURN_STATE_RUNNING &&
              existing.state !== TURN_STATE_WAITING_APPROVAL &&
              !(canAcceptCompleted && existing.state === TURN_STATE_COMPLETED)
            ) {
              return false
            }
            const rawConv = conversations.get(convKey(existing.account, existing.conversation))
            const ctx: SessionTenantContext = rawConv
              ? convTenantCtx(rawConv)
              : { accountId: existing.account }
            const enc = yield* encryptWorkspaceCheckpointPayload(options, ctx, turnId, checkpoint)
            const nextSnap: TurnCheckpointSnapshot = {
              ...existing.snapshot,
              workspace: enc.checkpoint
            }
            turnsByKey.set(key, {
              ...existing,
              snapshot: nextSnap,
              updatedAtMs: Math.max(existing.updatedAtMs, checkpoint.capturedAtMs)
            })
            return true
          }),

        updateTurnState: (account, turnId, patch) =>
          Effect.gen(function*() {
            const found = findMemoryTurn(account, turnId)
            if (!found) return false
            const { key, turn: existing } = found
            const nextUpdatedAtMs = patch.updatedAtMs ?? Date.now()
            let nextError = patch.error ?? existing.error
            if (typeof patch.error === "string" && patch.error.length > 0 && options?.encryptionService) {
              const rawConv = conversations.get(convKey(existing.account, existing.conversation))
              const ctx: SessionTenantContext = rawConv
                ? convTenantCtx(rawConv)
                : { accountId: existing.account }
              const enc = yield* encryptSessionFieldString(options, {
                tableName: "turns",
                ctx,
                recordId: turnId,
                subPurpose: "error",
                plaintext: patch.error
              })
              nextError = enc.value
            }
            turnsByKey.set(key, {
              ...existing,
              state: patch.state ?? existing.state,
              stopReason: patch.stopReason ?? existing.stopReason,
              error: nextError,
              updatedAtMs: nextUpdatedAtMs
            })
            if (
              patch.state === TURN_STATE_COMPLETED ||
              patch.state === TURN_STATE_FAILED ||
              patch.state === TURN_STATE_CANCELLED
            ) {
              const cKey = convKey(existing.account, existing.conversation)
              const existingConv = conversations.get(cKey)
              if (existingConv && existingConv.activeTurnId === existing.id) {
                const { activeTurnId: _cleared, ...convWithoutTurn } = existingConv
                conversations.set(cKey, {
                  ...convWithoutTurn,
                  updatedAtMs: Math.max(existingConv.updatedAtMs, nextUpdatedAtMs)
                })
              }
            }
            return true
          }),

        getLatestTurn: (account, conversationId) =>
          Effect.gen(function*() {
            const foundConv = findMemoryConversation(account, conversationId)
            const ownerAccount = foundConv?.conv.account ?? account
            const ctx: SessionTenantContext = foundConv
              ? convTenantCtx(foundConv.conv)
              : { accountId: ownerAccount }
            let latest: DurableTurnRecord | null = null
            for (const rec of turnsByKey.values()) {
              if (rec.account !== ownerAccount || rec.conversation !== conversationId) continue
              if (rec.state === TURN_STATE_ROLLED_BACK) continue
              if (latest === null || rec.ordinal > latest.ordinal) latest = rec
            }
            return latest ? yield* hydrateMemoryTurn(latest, ctx) : null
          }),

        listTurns: (account, conversationId, opts) =>
          Effect.gen(function*() {
            const foundConv = findMemoryConversation(account, conversationId)
            const ownerAccount = foundConv?.conv.account ?? account
            const ctx: SessionTenantContext = foundConv
              ? convTenantCtx(foundConv.conv)
              : { accountId: ownerAccount }
            const raw: Array<DurableTurnRecord> = []
            for (const rec of turnsByKey.values()) {
              if (rec.account !== ownerAccount || rec.conversation !== conversationId) continue
              if (!opts?.includeRolledBack && rec.state === TURN_STATE_ROLLED_BACK) continue
              raw.push(rec)
            }
            raw.sort((a, b) => a.ordinal - b.ordinal)
            const out: Array<DurableTurnRecord> = []
            for (const rec of raw) {
              out.push(yield* hydrateMemoryTurn(rec, ctx))
            }
            return out
          }),

        saveTurnGitCheckpoint: (account, turnId, checkpointRef, gitCheckpoint) =>
          Effect.gen(function*() {
            const found = findMemoryTurn(account, turnId)
            if (!found) return false
            const { key, turn: existing } = found
            const rawConv = conversations.get(convKey(existing.account, existing.conversation))
            const ctx: SessionTenantContext = rawConv
              ? convTenantCtx(rawConv)
              : { accountId: existing.account }
            const enc = yield* encryptTurnGitCheckpointPayload(
              options,
              ctx,
              turnId,
              checkpointRef,
              gitCheckpoint
            )
            turnsByKey.set(key, {
              ...existing,
              checkpointRef,
              snapshot: {
                ...existing.snapshot,
                gitCheckpoint: enc.gitCheckpoint
              },
              updatedAtMs: Math.max(existing.updatedAtMs, gitCheckpoint.capturedAtMs)
            })
            return true
          }),

        rewindConversation: (account, conversationId, targetOrdinal) =>
          Effect.sync(() => {
            const foundConv = findMemoryConversation(account, conversationId)
            const ownerAccount = foundConv?.conv.account ?? account
            const cKey = convKey(ownerAccount, conversationId)
            const now = Date.now()
            const rolledBackTurnIds: Array<string> = []
            const prunedRefs: Array<string> = []
            const rolledBackSet = new Set<string>()
            for (const [k, rec] of turnsByKey.entries()) {
              if (rec.account !== ownerAccount || rec.conversation !== conversationId) continue
              if (rec.ordinal > targetOrdinal) {
                rolledBackTurnIds.push(rec.id)
                rolledBackSet.add(rec.id)
                const ref = rec.checkpointRef ?? rec.snapshot.gitCheckpoint?.ref
                if (ref) prunedRefs.push(ref)
                turnsByKey.set(k, {
                  ...rec,
                  state: TURN_STATE_ROLLED_BACK,
                  stopReason: "rewound",
                  snapshot: {
                    ...rec.snapshot,
                    ...(rec.snapshot.gitCheckpoint
                      ? {
                          gitCheckpoint: {
                            ...rec.snapshot.gitCheckpoint,
                            status: "stale" as const
                          }
                        }
                      : {})
                  },
                  updatedAtMs: now
                })
              }
            }
            const evList = eventsByConv.get(cKey) ?? []
            const kept = evList.filter((ev) => !rolledBackSet.has(ev.turn))
            const deletedEvents = evList.length - kept.length
            eventsByConv.set(cKey, kept)
            const lastEventSeq = kept.length > 0 ? kept[kept.length - 1]!.eventId : 0
            const existingConv = conversations.get(cKey)
            if (existingConv) {
              const { activeTurnId: _clearActive, ...restConv } = existingConv
              conversations.set(cKey, {
                ...restConv,
                revision: existingConv.revision + 1,
                lastEventId: lastEventSeq,
                updatedAtMs: now
              })
            }
            return {
              targetOrdinal,
              rolledBackTurnIds,
              prunedRefs,
              deletedEvents,
              lastEventSeq
            }
          }),

        listRecoverableTurns: (opts) =>
          Effect.sync(() => {
            const nowMs = opts?.nowMs ?? Date.now()
            const maxAgeMs = opts?.maxAgeMs ?? AUTO_RESUME_MAX_AGE_MS
            const maxAttempts = opts?.maxAttempts ?? MAX_AUTO_RESUME_ATTEMPTS
            const limit = Math.min(Math.max(opts?.limit ?? 32, 1), 100)
            const minUpdated = nowMs - maxAgeMs
            const out: Array<DurableTurnRecord> = []
            for (const rec of turnsByKey.values()) {
              if (rec.state !== TURN_STATE_RUNNING) continue
              if (rec.stopRequested) continue
              if (rec.compute === "local" || rec.request.local === true) continue
              if (rec.updatedAtMs < minUpdated) continue
              if (rec.snapshot.resumeAttempts >= maxAttempts) continue
              out.push(rec)
            }
            out.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
            return out.slice(0, limit)
          }),

        claimTurnForResume: (account, turnId, opts) =>
          Effect.sync(() => {
            const nowMs = opts.nowMs ?? Date.now()
            const maxAttempts = opts.maxAttempts ?? MAX_AUTO_RESUME_ATTEMPTS
            const cooldownMs = opts.cooldownMs ?? AUTO_RESUME_COOLDOWN_MS
            const foundTurn = findMemoryTurn(account, turnId)
            if (!foundTurn) {
              return { claimed: false, reason: "not_found", attempt: 0, turn: null }
            }
            const { key, turn: existing } = foundTurn
            if (existing.stopRequested) {
              return {
                claimed: false,
                reason: "stop_requested",
                attempt: existing.snapshot.resumeAttempts,
                turn: existing
              }
            }
            if (existing.state !== TURN_STATE_RUNNING) {
              return {
                claimed: false,
                reason: "not_running",
                attempt: existing.snapshot.resumeAttempts,
                turn: existing
              }
            }
            if (existing.compute === "local" || existing.request.local === true) {
              return {
                claimed: false,
                reason: "local_compute",
                attempt: existing.snapshot.resumeAttempts,
                turn: existing
              }
            }
            if (
              existing.compute === "cloud" &&
              nowMs >= existing.updatedAtMs &&
              nowMs - existing.updatedAtMs < 90_000
            ) {
              return {
                claimed: false,
                reason: "cooldown",
                attempt: existing.snapshot.resumeAttempts,
                turn: existing
              }
            }
            if (existing.snapshot.resumeAttempts >= maxAttempts) {
              return {
                claimed: false,
                reason: "exhausted",
                attempt: existing.snapshot.resumeAttempts,
                turn: existing
              }
            }
            if (
              existing.snapshot.lastResumeAtMs !== undefined &&
              nowMs - existing.snapshot.lastResumeAtMs < cooldownMs
            ) {
              return {
                claimed: false,
                reason: "cooldown",
                attempt: existing.snapshot.resumeAttempts,
                turn: existing
              }
            }
            const nextAttempt = existing.snapshot.resumeAttempts + 1
            const updated: DurableTurnRecord = {
              ...existing,
              snapshot: {
                ...existing.snapshot,
                resumeAttempts: nextAttempt,
                lastResumeAtMs: nowMs,
                lastResumeReason: opts.reason
              },
              updatedAtMs: nowMs
            }
            turnsByKey.set(key, updated)
            return {
              claimed: true,
              reason: "claimed",
              attempt: nextAttempt,
              turn: updated
            }
          }),

        forkConversation: (account, sourceConversationId, opts) =>
          Effect.gen(function*() {
            const found = findMemoryConversation(account, sourceConversationId)
            if (!found) {
              return yield* Effect.fail(new EventStoreError("Conversation not found", 404))
            }
            const source = found.conv
            const sourceKey = found.key
            const allEvents = [...(eventsByConv.get(sourceKey) ?? [])]
            const allTurns: Array<DurableTurnRecord> = []
            for (const rec of turnsByKey.values()) {
              if (rec.account === source.account && rec.conversation === source.id) {
                if (rec.state !== TURN_STATE_ROLLED_BACK) allTurns.push(rec)
              }
            }
            allTurns.sort((a, b) => a.ordinal - b.ordinal)

            let resolvedTurnId: string | null = opts?.turnId?.trim() || null
            if (!resolvedTurnId && opts?.messageId?.trim()) {
              const targetMsgId = opts.messageId.trim()
              const snap = foldCloudEventsToSnapshot(source.id, source, allEvents)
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
              isShared: source.isShared,
              executionTarget: source.executionTarget,
              desktopHostId: source.desktopHostId,
              branchName: source.branchName,
              forkedFromConversationId: source.id,
              ...(resolvedTurnId ? { forkedAtTurnId: resolvedTurnId } : {}),
              lastReadAtMs: now,
              unread: false,
              isSideChat: false
            })

            const targetKey = convKey(created.account, created.id)
            const turnIdMap = new Map<string, string>()
            for (const srcTurn of turnsToCopy) {
              const forkedTurnId = makeTurnId()
              turnIdMap.set(srcTurn.id, forkedTurnId)
              const clonedTurn: DurableTurnRecord = {
                ...srcTurn,
                id: forkedTurnId,
                account: created.account,
                conversation: created.id,
                stopRequested: false,
                updatedAtMs: now
              }
              turnsByKey.set(turnKey(created.account, forkedTurnId), clonedTurn)
              turnOrdinalByConv.set(
                targetKey,
                Math.max(turnOrdinalByConv.get(targetKey) ?? 0, srcTurn.ordinal)
              )
            }

            const copiedEventsList: Array<CloudChatEvent> = []
            for (const ev of eventsToCopy) {
              nextEventId += 1
              const mappedTurn = turnIdMap.get(ev.turn) ?? ev.turn
              const turnSeqKey = `${targetKey}\0${mappedTurn}`
              const nextSeq = (seqByTurn.get(turnSeqKey) ?? 0) + 1
              seqByTurn.set(turnSeqKey, nextSeq)
              copiedEventsList.push({
                ...ev,
                eventId: nextEventId,
                conversation: created.id,
                turn: mappedTurn,
                sequence: nextSeq
              })
            }
            eventsByConv.set(targetKey, copiedEventsList)
            const finalConv: ConversationSummary = {
              ...created,
              lastEventId:
                copiedEventsList.length > 0
                  ? copiedEventsList[copiedEventsList.length - 1]!.eventId
                  : 0,
              updatedAtMs: now
            }
            conversations.set(targetKey, finalConv)
            return {
              conversation: finalConv,
              copiedTurns: turnsToCopy.length,
              copiedEvents: copiedEventsList.length,
              forkedAtTurnId: resolvedTurnId
            }
          }),

        autoSettleInactiveConversations: (account, opts) =>
          Effect.sync(() => {
            const now = opts?.nowMs ?? Date.now()
            const inactiveDays = opts?.inactiveDays ?? AUTO_SETTLE_DEFAULT_INACTIVE_DAYS
            const maxLimit = opts?.limit ?? 250
            const settledConversationIds: Array<string> = []
            let skippedOptOutCount = 0

            for (const [k, conv] of conversations.entries()) {
              if (settledConversationIds.length >= maxLimit) break
              if (account !== "*" && conv.account !== account) continue
              if (conv.archived) continue
              if (conv.settledAtMs && conv.settledAtMs > 0) continue
              if (conv.autoSettleOptOut === true) {
                skippedOptOutCount += 1
                continue
              }
              const elig = evaluateAutoSettleEligibility(conv, { nowMs: now, inactiveDays })
              if (!elig.eligible) continue
              const { snoozedUntilMs: _clearSnooze, ...rest } = conv
              conversations.set(k, {
                ...rest,
                settledAtMs: now,
                revision: conv.revision + 1
              })
              settledConversationIds.push(conv.id)
            }
            return {
              settledCount: settledConversationIds.length,
              settledConversationIds,
              skippedOptOutCount
            }
          }),

        autoSettleByPrMerge: (account, opts) =>
          Effect.sync(() => {
            const now = opts.nowMs ?? Date.now()
            const targetConvId = opts.conversationId?.trim() ?? ""
            const targetBranch = opts.branchName?.trim() ?? ""
            const targetProject = opts.projectId?.trim() ?? ""
            const settledConversationIds: Array<string> = []
            let skippedOptOutCount = 0

            for (const [k, conv] of conversations.entries()) {
              if (account !== "*" && conv.account !== account && !(conv.teamId && conv.teamId.length > 0)) {
                continue
              }
              const matchesTarget =
                (targetConvId.length > 0 && conv.id === targetConvId) ||
                (targetConvId.length === 0 &&
                  targetBranch.length > 0 &&
                  conv.branchName === targetBranch &&
                  (targetProject.length === 0 || conv.projectId === targetProject))
              if (!matchesTarget) continue
              if (conv.archived) continue
              if (conv.settledAtMs && conv.settledAtMs > 0) continue
              if (conv.autoSettleOptOut === true) {
                skippedOptOutCount += 1
                continue
              }
              const elig = evaluateAutoSettleEligibility(conv, { nowMs: now, prMerged: true })
              if (!elig.eligible) continue
              const { snoozedUntilMs: _clearSnooze, ...rest } = conv
              conversations.set(k, {
                ...rest,
                settledAtMs: now,
                revision: conv.revision + 1
              })
              settledConversationIds.push(conv.id)
            }
            return {
              settledCount: settledConversationIds.length,
              settledConversationIds,
              skippedOptOutCount
            }
          }),

        searchConversations: (account, query, opts) =>
          Effect.gen(function*() {
            const includeArchived = opts?.includeArchived ?? true
            const limit = Math.min(Math.max(opts?.limit ?? 40, 1), 100)
            const targetTeam = opts?.teamId?.trim() || ""
            const targetProject = opts?.projectId?.trim() || ""
            const keyByConvId = new Map<string, { readonly key: string; readonly rawConv: ConversationSummary }>()
            const candidates: Array<ConversationSummary> = []
            for (const [k, rawConv] of conversations.entries()) {
              if (!includeArchived && rawConv.archived) continue
              if (targetTeam.length > 0 && rawConv.teamId !== targetTeam) continue
              if (targetProject.length > 0 && rawConv.projectId !== targetProject) continue
              if (!canListMemoryConv(rawConv, account, options)) continue
              const hydrated = yield* hydrateMemoryConv(rawConv)
              keyByConvId.set(hydrated.id, { key: k, rawConv })
              candidates.push(hydrated)
            }
            return yield* scoreConversationSearchCandidates({
              query,
              limit,
              penalizeArchived: true,
              candidates,
              loadEvents: (conv) =>
                Effect.gen(function*() {
                  const meta = keyByConvId.get(conv.id)
                  if (!meta) return []
                  const ctx = convTenantCtx(meta.rawConv)
                  const rawEvs = eventsByConv.get(meta.key) ?? []
                  const out: Array<CloudChatEvent> = []
                  for (const rawEv of rawEvs) {
                    out.push(yield* hydrateMemoryEvent(rawEv, ctx))
                  }
                  return out
                })
            })
          }),

        getConversationSnapshot: (account, conversationId, opts) =>
          loadConversationSnapshot(
            {
              getConversation: (acct, id) =>
                Effect.gen(function*() {
                  const found = findMemoryConversation(acct, id)
                  return found ? yield* hydrateMemoryConv(found.conv) : null
                }),
              listEvents: (acct, id, afterEventId = 0, limit = 512) =>
                Effect.gen(function*() {
                  const found = findMemoryConversation(acct, id)
                  const key = found ? found.key : convKey(acct, id)
                  const ctx: SessionTenantContext = found
                    ? convTenantCtx(found.conv)
                    : { accountId: acct }
                  const list = eventsByConv.get(key) ?? []
                  const bounded = Math.min(Math.max(limit, 1), 2000)
                  const rawSlice = list.filter((ev) => ev.eventId > afterEventId).slice(0, bounded)
                  const out: Array<CloudChatEvent> = []
                  for (const ev of rawSlice) {
                    out.push(yield* hydrateMemoryEvent(ev, ctx))
                  }
                  return out
                })
            },
            account,
            conversationId,
            opts
          ),

        getRawStoredForInspection: (account, conversationId) =>
          Effect.sync(() => {
            const found = findMemoryConversation(account, conversationId)
            if (!found) {
              return { conversation: null, turns: [], events: [] }
            }
            const rawConv = found.conv
            const rawEvents = [...(eventsByConv.get(found.key) ?? [])]
            const rawTurns: Array<DurableTurnRecord> = []
            for (const rec of turnsByKey.values()) {
              if (rec.account === rawConv.account && rec.conversation === rawConv.id) {
                rawTurns.push(rec)
              }
            }
            rawTurns.sort((a, b) => a.ordinal - b.ordinal)
            return {
              conversation: rawConv,
              turns: rawTurns,
              events: rawEvents
            }
          })
      })
    })

  static readonly layerMemoryWith = (
    options?: SessionEventStoreOptions
  ): Layer.Layer<SessionEventStore> =>
    Layer.effect(SessionEventStore, SessionEventStore.makeMemoryEffect(options))

  static readonly layerMemory: Layer.Layer<SessionEventStore> =
    SessionEventStore.layerMemoryWith()

  /**
   * Self-hosted Convex backend adapter via `ConvexAdminClient` targeting canonical Confect
   * tables (`conversations`, `turnEvents`, `turns`, `syncOperations`) with optional
   * VaultCryptoV2 Cloud KMS & Team CMEK at-rest envelope encryption.
   */
  static readonly makeConvex = (
    client: ConvexAdminClientApi,
    options?: SessionEventStoreOptions
  ): SessionEventStoreApi =>
    SessionEventStore.of(buildConvexSessionEventStoreApi(client, options))

  static readonly layerConvex = (
    config: ConvexAdminClientConfig,
    options?: SessionEventStoreOptions
  ): Layer.Layer<SessionEventStore> =>
    Layer.sync(SessionEventStore, () =>
      SessionEventStore.makeConvex(ConvexAdminClient.make(config), options)
    )

  /**
   * Automatically selects storage backend in priority order:
   *   1. Self-hosted Convex (`CONVEX_URL` + `CONVEX_DEPLOY_KEY`) with shared or env-configured `EncryptionKeyService`
   *   2. In-memory canonical store (zero crash on local dev or unprovisioned preview deploys)
   */
  static readonly layerFromEnv: Layer.Layer<SessionEventStore> = Layer.effect(
    SessionEventStore,
    Effect.gen(function*() {
      const encryptionOpt = yield* Effect.serviceOption(EncryptionKeyService)
      const sharedEncryption = encryptionOpt._tag === "Some" ? encryptionOpt.value : undefined
      const convex = resolveConvexAdminEnv()
      if (convex !== null) {
        const client = ConvexAdminClient.make(convex)
        const encryptionService =
          sharedEncryption ??
          makeEncryptionKeyService({
            store: new ConvexTenantDekStore(client)
          })
        return SessionEventStore.makeConvex(client, { encryptionService })
      }
      return yield* SessionEventStore.makeMemoryEffect(
        sharedEncryption ? { encryptionService: sharedEncryption } : undefined
      )
    })
  )
}
