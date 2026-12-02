import { createHash } from "node:crypto"
import { Context, Effect, Layer, PubSub, Stream } from "effect"
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  type ConvexAdminError,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"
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
  type CloudSyncEventInput,
  type CloudSyncReply,
  type CloudSyncRequest,
  type ConversationSummary,
  type CreateConversationRequest,
  type UpdateConversationMetaRequest
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  AUTO_SETTLE_DEFAULT_INACTIVE_DAYS,
  buildSearchSnippet,
  evaluateAutoSettleEligibility,
  matchesParsedSearchQuery,
  parseSearchQuery,
  shouldAutoUnsettleThread,
  shouldAutoWakeThread
} from "@openagentsinc/shared/thread-hygiene.ts"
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
  type DurableTurnRequest,
  type TurnCheckpointSnapshot,
  type TurnGitCheckpoint,
  type WorkspaceCheckpoint
} from "@openagentsinc/shared/turn-recovery.ts"

export class EventStoreError {
  readonly _tag = "EventStoreError"
  readonly status: number
  readonly message: string
  constructor(message: string, status = 500) {
    this.message = message
    this.status = status
  }
}

export interface AppendEventInput {
  readonly conversation: string
  readonly turn: string
  readonly event: CloudSyncEventInput
  readonly compute?: string | undefined
  readonly model?: string | undefined
  readonly costMsat?: number | undefined
  readonly sourceDevice?: string | undefined
  readonly workspace?: string | undefined
}

const sha256Hex = (value: string): string =>
  createHash("sha256").update(value).digest("hex")

const computeSyncDigest = (req: CloudSyncRequest): string =>
  sha256Hex(
    JSON.stringify({
      conversation: req.conversation,
      turn: req.turn ?? "",
      title: req.title ?? "",
      pinned: req.pinned ?? null,
      archived: req.archived ?? null,
      compute: req.compute ?? "cloud",
      model: req.model ?? "",
      costMsat: req.costMsat ?? 0,
      sourceDevice: req.sourceDevice ?? "",
      workspace: req.workspace ?? "",
      userText: req.userText ?? "",
      output: req.output ?? "",
      stopReason: req.stopReason ?? "",
      error: req.error ?? "",
      events: req.events ?? []
    })
  )

const buildCloudEvent = (
  eventId: number,
  sequence: number,
  input: AppendEventInput
): CloudChatEvent => ({
  schema: CC_EVENT_SCHEMA,
  eventId,
  conversation: input.conversation,
  turn: input.turn,
  sequence,
  kind: input.event.kind,
  text: input.event.text ?? "",
  toolId: input.event.toolId ?? "",
  toolName: input.event.toolName ?? "",
  toolArgs: input.event.toolArgs ?? "",
  diff: input.event.diff ?? "",
  failed: input.event.failed ?? false,
  approvalStatus: input.event.approvalStatus ?? "",
  ticket: input.event.ticket,
  question: input.event.question,
  options: input.event.options,
  compute: input.compute ?? "cloud",
  model: input.model ?? "",
  costMsat: input.costMsat ?? 0,
  sourceDevice: input.sourceDevice ?? "web",
  workspace: input.workspace ?? "",
  usage: input.event.usage ?? null,
  stopReason: input.event.stopReason ?? "",
  createdAtMs: input.event.createdAtMs ?? Date.now()
})

export interface RecordTurnStartInput {
  readonly id: string
  readonly conversation: string
  readonly request: DurableTurnRequest
  readonly compute?: "cloud" | "local" | "sandbox" | undefined
  readonly model?: string | undefined
  readonly sourceDevice?: string | undefined
  readonly workspace?: string | undefined
  readonly createdAtMs?: number | undefined
}

export interface ClaimTurnResumeResult {
  readonly claimed: boolean
  readonly reason:
    | "claimed"
    | "not_found"
    | "not_running"
    | "stop_requested"
    | "local_compute"
    | "exhausted"
    | "cooldown"
  readonly attempt: number
  readonly turn: DurableTurnRecord | null
}

const syncTurnStateFromEvent = (
  ev: Pick<CloudSyncEventInput, "kind" | "approvalStatus" | "text" | "stopReason">
): {
  readonly state?: number | undefined
  readonly output?: string | undefined
  readonly stopReason?: string | undefined
  readonly error?: string | undefined
} | null => {
  switch (ev.kind) {
    case "approval":
      if (ev.approvalStatus === "requested") {
        return { state: TURN_STATE_WAITING_APPROVAL }
      }
      if (ev.approvalStatus === "approved" || ev.approvalStatus === "denied") {
        return { state: TURN_STATE_RUNNING }
      }
      return null
    case "completed": {
      const normalizedStop = (ev.stopReason ?? "").trim().toLowerCase()
      if (
        normalizedStop === "error" ||
        normalizedStop === "failed" ||
        normalizedStop === "auth_required" ||
        normalizedStop === "bad_replies" ||
        normalizedStop === "no_capacity" ||
        normalizedStop === "dispatch_failed" ||
        normalizedStop === "usage_limit" ||
        normalizedStop === "timeout"
      ) {
        return {
          state: TURN_STATE_FAILED,
          stopReason: ev.stopReason || "error",
          error: ev.text || ev.stopReason || "error"
        }
      }
      if (
        normalizedStop === "cancelled" ||
        normalizedStop === "stopped" ||
        normalizedStop === "interrupted"
      ) {
        return {
          state: TURN_STATE_CANCELLED,
          stopReason: ev.stopReason || "cancelled"
        }
      }
      return {
        state: TURN_STATE_COMPLETED,
        output: ev.text ?? "",
        stopReason: ev.stopReason || "finished"
      }
    }
    case "failed":
      return {
        state: TURN_STATE_FAILED,
        stopReason: ev.stopReason || "failed",
        error: ev.text || ev.stopReason || "failed"
      }
    case "cancelled":
      return {
        state: TURN_STATE_CANCELLED,
        stopReason: ev.stopReason || "cancelled"
      }
    default:
      return null
  }
}

export interface ForkConversationOptions {
  readonly turnId?: string | undefined
  readonly messageId?: string | undefined
  readonly title?: string | undefined
  readonly newConversationId?: string | undefined
}

export interface ForkConversationResult {
  readonly conversation: ConversationSummary
  readonly copiedTurns: number
  readonly copiedEvents: number
  readonly forkedAtTurnId: string | null
}

export interface AutoSettleResult {
  readonly settledCount: number
  readonly settledConversationIds: ReadonlyArray<string>
  readonly skippedOptOutCount: number
}

export interface ConversationSearchHit {
  readonly conversation: ConversationSummary
  readonly matchSource: "title" | "message" | "both"
  readonly snippet: string
  readonly matchTerm: string
  readonly matchedTurnId?: string | undefined
  readonly score: number
}

export interface SessionEventStoreApi {
  readonly mode: "convex" | "memory"
  readonly ensureConversation: (
    account: string,
    conversationId: string,
    defaults?: {
      readonly title?: string | undefined
      readonly workspace?: string | undefined
      readonly sourceDevice?: string | undefined
      readonly teamId?: string | undefined
      readonly projectId?: string | undefined
      readonly isShared?: boolean | undefined
      readonly executionTarget?: "cloud" | "desktop" | undefined
      readonly desktopHostId?: string | undefined
      readonly branchName?: string | undefined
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
    }
  ) => Effect.Effect<ConversationSummary, EventStoreError>
  readonly createConversation: (
    account: string,
    req: CreateConversationRequest
  ) => Effect.Effect<ConversationSummary, EventStoreError>
  readonly listConversations: (
    account: string,
    opts?: {
      readonly includeArchived?: boolean | undefined
      readonly limit?: number | undefined
      readonly teamId?: string | undefined
      readonly projectId?: string | undefined
    }
  ) => Effect.Effect<ReadonlyArray<ConversationSummary>, EventStoreError>
  readonly getConversation: (
    account: string,
    conversationId: string
  ) => Effect.Effect<ConversationSummary | null, EventStoreError>
  readonly updateConversationMeta: (
    account: string,
    conversationId: string,
    patch: UpdateConversationMetaRequest
  ) => Effect.Effect<ConversationSummary, EventStoreError>
  readonly appendEvent: (
    account: string,
    input: AppendEventInput
  ) => Effect.Effect<CloudChatEvent, EventStoreError>
  readonly listEvents: (
    account: string,
    conversationId: string,
    afterEventId?: number | undefined,
    limit?: number | undefined
  ) => Effect.Effect<ReadonlyArray<CloudChatEvent>, EventStoreError>
  readonly subscribeConversation: (
    account: string,
    conversationId: string,
    afterEventId?: number | undefined
  ) => Effect.Effect<Stream.Stream<CloudChatEvent>, EventStoreError>
  readonly subscribeAccount: (
    account: string,
    afterId?: number | undefined
  ) => Effect.Effect<Stream.Stream<AccountFeedEvent>, EventStoreError>
  readonly applySync: (
    account: string,
    req: CloudSyncRequest
  ) => Effect.Effect<CloudSyncReply, EventStoreError>
  readonly recordTurnStart: (
    account: string,
    input: RecordTurnStartInput
  ) => Effect.Effect<DurableTurnRecord, EventStoreError>
  readonly markTurnStopRequested: (
    account: string,
    conversationId: string,
    turnId?: string | undefined
  ) => Effect.Effect<boolean, EventStoreError>
  readonly saveTurnCheckpoint: (
    account: string,
    turnId: string,
    checkpoint: WorkspaceCheckpoint
  ) => Effect.Effect<boolean, EventStoreError>
  readonly updateTurnState: (
    account: string,
    turnId: string,
    patch: {
      readonly state?: number | undefined
      readonly stopReason?: string | undefined
      readonly error?: string | undefined
      readonly output?: string | undefined
      readonly updatedAtMs?: number | undefined
    }
  ) => Effect.Effect<boolean, EventStoreError>
  readonly getLatestTurn: (
    account: string,
    conversationId: string
  ) => Effect.Effect<DurableTurnRecord | null, EventStoreError>
  readonly listTurns: (
    account: string,
    conversationId: string,
    opts?: { readonly includeRolledBack?: boolean | undefined } | undefined
  ) => Effect.Effect<ReadonlyArray<DurableTurnRecord>, EventStoreError>
  readonly saveTurnGitCheckpoint: (
    account: string,
    turnId: string,
    checkpointRef: string,
    gitCheckpoint: TurnGitCheckpoint
  ) => Effect.Effect<boolean, EventStoreError>
  readonly rewindConversation: (
    account: string,
    conversationId: string,
    targetOrdinal: number
  ) => Effect.Effect<
    {
      readonly targetOrdinal: number
      readonly rolledBackTurnIds: ReadonlyArray<string>
      readonly prunedRefs: ReadonlyArray<string>
      readonly deletedEvents: number
      readonly lastEventSeq: number
    },
    EventStoreError
  >
  readonly listRecoverableTurns: (opts?: {
    readonly nowMs?: number | undefined
    readonly maxAgeMs?: number | undefined
    readonly maxAttempts?: number | undefined
    readonly limit?: number | undefined
  }) => Effect.Effect<ReadonlyArray<DurableTurnRecord>, EventStoreError>
  readonly claimTurnForResume: (
    account: string,
    turnId: string,
    opts: {
      readonly reason: string
      readonly nowMs?: number | undefined
      readonly maxAttempts?: number | undefined
      readonly cooldownMs?: number | undefined
    }
  ) => Effect.Effect<ClaimTurnResumeResult, EventStoreError>
  readonly forkConversation: (
    account: string,
    sourceConversationId: string,
    opts?: ForkConversationOptions | undefined
  ) => Effect.Effect<ForkConversationResult, EventStoreError>
  readonly autoSettleInactiveConversations: (
    account: string,
    opts?: {
      readonly nowMs?: number | undefined
      readonly inactiveDays?: number | undefined
      readonly limit?: number | undefined
    } | undefined
  ) => Effect.Effect<AutoSettleResult, EventStoreError>
  readonly autoSettleByPrMerge: (
    account: string,
    opts: {
      readonly conversationId?: string | undefined
      readonly branchName?: string | undefined
      readonly projectId?: string | undefined
      readonly nowMs?: number | undefined
    }
  ) => Effect.Effect<AutoSettleResult, EventStoreError>
  readonly searchConversations: (
    account: string,
    query: string,
    opts?: {
      readonly includeArchived?: boolean | undefined
      readonly limit?: number | undefined
    } | undefined
  ) => Effect.Effect<ReadonlyArray<ConversationSearchHit>, EventStoreError>
}

/**
 * Loads all persisted events for a conversation strictly after `afterEventId`
 * by paginating in 2000-row chunks so long multi-turn coding sessions never
 * silently truncate at a single-page SQL LIMIT.
 */
export const loadAllConversationEvents = (
  store: Pick<SessionEventStoreApi, "listEvents">,
  account: string,
  conversationId: string,
  afterEventId = 0,
  maxTotal = 50_000
): Effect.Effect<ReadonlyArray<CloudChatEvent>, EventStoreError> =>
  Effect.gen(function*() {
    const out: Array<CloudChatEvent> = []
    let cursor = afterEventId
    const pageSize = 2000
    while (out.length < maxTotal) {
      const remaining = Math.min(pageSize, maxTotal - out.length)
      const chunk = yield* store.listEvents(account, conversationId, cursor, remaining)
      if (chunk.length === 0) break
      for (const ev of chunk) out.push(ev)
      const lastId = chunk[chunk.length - 1]!.eventId
      if (chunk.length < remaining || lastId <= cursor) break
      cursor = lastId
    }
    return out
  })

export class SessionEventStore extends Context.Service<
  SessionEventStore,
  SessionEventStoreApi
>()("openagents/SessionEventStore") {
  /**
   * Complete in-memory canonical event store with exact idempotency, cursor replay,
   * and live pubsub semantics — zero external DB required for dev, tests, or preview deploys.
   */
  static readonly layerMemory = Layer.effect(
    SessionEventStore,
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
        conversationId: string
      ): { readonly key: string; readonly conv: ConversationSummary } | null => {
        const candidates: Array<{ readonly key: string; readonly conv: ConversationSummary }> = []
        for (const [k, c] of conversations.entries()) {
          if (c.id !== conversationId) continue
          if (c.account === account || (c.teamId && c.teamId.length > 0) || c.isShared === true) {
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

      const ensureConversation: SessionEventStoreApi["ensureConversation"] = (
        account,
        conversationId,
        defaults
      ) =>
        Effect.gen(function*() {
          const found = findMemoryConversation(account, conversationId)
          if (found) return found.conv
          const key = convKey(account, conversationId)
          const now = Date.now()
          const cleanTeamId = defaults?.teamId?.trim() || undefined
          const cleanProjectId = defaults?.projectId?.trim() || undefined
          const cleanDesktopHostId = defaults?.desktopHostId?.trim() || undefined
          const cleanBranchName = defaults?.branchName?.trim() || undefined
          const cleanForkFrom = defaults?.forkedFromConversationId?.trim() || undefined
          const cleanForkTurn = defaults?.forkedAtTurnId?.trim() || undefined
          const cleanParentSession = defaults?.parentSessionId?.trim() || undefined
          const created: ConversationSummary = {
            id: conversationId,
            account,
            revision: 1,
            title: defaults?.title ?? "",
            sourceDevice: defaults?.sourceDevice ?? "web",
            workspace: defaults?.workspace ?? "",
            ...(cleanTeamId !== undefined ? { teamId: cleanTeamId } : {}),
            ...(cleanProjectId !== undefined ? { projectId: cleanProjectId } : {}),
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
          conversations.set(key, created)
          eventsByConv.set(key, [])
          yield* emitAccountEvent(account, created, "conversation_created")
          return created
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
          const list = eventsByConv.get(key) ?? []
          list.push(ev)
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
          } = conv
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
          const updatedConv: ConversationSummary = {
            ...convBase,
            lastEventId: ev.eventId,
            updatedAtMs: ev.createdAtMs,
            sourceDevice: ev.sourceDevice || conv.sourceDevice,
            workspace: ev.workspace || conv.workspace,
            ...(nextActiveTurnId !== undefined ? { activeTurnId: nextActiveTurnId } : {}),
            ...(nextSnoozedUntilMs !== undefined ? { snoozedUntilMs: nextSnoozedUntilMs } : {}),
            ...(nextSettledAtMs !== undefined ? { settledAtMs: nextSettledAtMs } : {}),
            ...(nextUnread !== undefined ? { unread: nextUnread } : {}),
            ...(nextLastReadAtMs !== undefined ? { lastReadAtMs: nextLastReadAtMs } : {})
          }
          conversations.set(key, updatedConv)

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
            workspace: req.workspace,
            sourceDevice: req.sourceDevice,
            teamId: req.teamId,
            projectId: req.projectId,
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
          Effect.sync(() => {
            const includeArchived = opts?.includeArchived ?? false
            const limit = Math.min(Math.max(opts?.limit ?? 100, 1), 250)
            const targetTeamId = opts?.teamId?.trim() || ""
            const targetProjectId = opts?.projectId?.trim() || ""
            const out: Array<ConversationSummary> = []
            for (const conv of conversations.values()) {
              if (!includeArchived && conv.archived) continue
              if (targetTeamId.length > 0) {
                if (conv.teamId !== targetTeamId) continue
              } else {
                if (conv.account !== account) continue
                if (conv.teamId && conv.teamId.length > 0) continue
              }
              if (targetProjectId.length > 0 && conv.projectId !== targetProjectId) continue
              out.push(conv)
            }
            out.sort((a, b) => {
              if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
              if (a.updatedAtMs !== b.updatedAtMs) return b.updatedAtMs - a.updatedAtMs
              return a.id.localeCompare(b.id)
            })
            return out.slice(0, limit)
          }),

        getConversation: (account, conversationId) =>
          Effect.sync(() => findMemoryConversation(account, conversationId)?.conv ?? null),

        updateConversationMeta: (account, conversationId, patch) =>
          Effect.gen(function*() {
            const found = findMemoryConversation(account, conversationId)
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
              executionTarget: _prevExecutionTarget,
              desktopHostId: _prevDesktopHostId,
              branchName: _prevBranchName,
              ...existingRest
            } = existing
            const updated: ConversationSummary = {
              ...existingRest,
              revision: existing.revision + 1,
              title: patch.title !== undefined ? patch.title : existing.title,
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
              updatedAtMs:
                patch.unread !== undefined &&
                patch.title === undefined &&
                patch.pinned === undefined &&
                patch.archived === undefined &&
                patch.settledAtMs === undefined &&
                patch.snoozedUntilMs === undefined &&
                patch.executionTarget === undefined &&
                patch.desktopHostId === undefined &&
                patch.branchName === undefined
                  ? existing.updatedAtMs
                  : now
            }
            conversations.set(key, updated)
            yield* emitAccountEvent(account, updated, "conversation_updated")
            return updated
          }),

        appendEvent,

        listEvents: (account, conversationId, afterEventId = 0, limit = 512) =>
          Effect.sync(() => {
            const found = findMemoryConversation(account, conversationId)
            const key = found ? found.key : convKey(account, conversationId)
            const list = eventsByConv.get(key) ?? []
            const bounded = Math.min(Math.max(limit, 1), 2000)
            return list.filter((ev) => ev.eventId > afterEventId).slice(0, bounded)
          }),

        subscribeConversation: (account, conversationId, afterEventId = 0) =>
          Effect.gen(function*() {
            const conv = yield* ensureConversation(account, conversationId)
            const ownerAccount = conv.account
            const ps = yield* getConvPubSub(ownerAccount, conversationId)
            const missed = (eventsByConv.get(convKey(ownerAccount, conversationId)) ?? []).filter(
              (ev) => ev.eventId > afterEventId
            )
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
            const digest = computeSyncDigest(req)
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
              workspace: req.workspace,
              sourceDevice: req.sourceDevice
            })

            if (req.title !== undefined || req.pinned !== undefined || req.archived !== undefined) {
              const key = convKey(conv.account, convId)
              conv = {
                ...conv,
                revision: conv.revision + 1,
                title: req.title !== undefined ? req.title : conv.title,
                pinned: req.pinned !== undefined ? req.pinned : conv.pinned,
                archived: req.archived !== undefined ? req.archived : conv.archived,
                updatedAtMs: Date.now()
              }
              conversations.set(key, conv)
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
            const key = turnKey(ownerAccount, input.id)
            const existing = turnsByKey.get(key)
            if (existing) return existing
            const cKey = convKey(ownerAccount, input.conversation)
            const ordinal = (turnOrdinalByConv.get(cKey) ?? 0) + 1
            turnOrdinalByConv.set(cKey, ordinal)
            const now = input.createdAtMs ?? Date.now()
            const rec: DurableTurnRecord = {
              id: input.id,
              account: ownerAccount,
              conversation: input.conversation,
              ordinal,
              state: TURN_STATE_RUNNING,
              stopRequested: false,
              request: input.request,
              snapshot: { resumeAttempts: 0 },
              model: input.model ?? input.request.model ?? "",
              compute: input.compute ?? "sandbox",
              workspace: input.workspace ?? input.request.cwd,
              stopReason: "",
              error: "",
              createdAtMs: now,
              updatedAtMs: now
            }
            turnsByKey.set(key, rec)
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
            return rec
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
          Effect.sync(() => {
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
            const nextSnap: TurnCheckpointSnapshot = {
              ...existing.snapshot,
              workspace: checkpoint
            }
            turnsByKey.set(key, {
              ...existing,
              snapshot: nextSnap,
              updatedAtMs: Math.max(existing.updatedAtMs, checkpoint.capturedAtMs)
            })
            return true
          }),

        updateTurnState: (account, turnId, patch) =>
          Effect.sync(() => {
            const found = findMemoryTurn(account, turnId)
            if (!found) return false
            const { key, turn: existing } = found
            const nextUpdatedAtMs = patch.updatedAtMs ?? Date.now()
            turnsByKey.set(key, {
              ...existing,
              state: patch.state ?? existing.state,
              stopReason: patch.stopReason ?? existing.stopReason,
              error: patch.error ?? existing.error,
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
          Effect.sync(() => {
            const foundConv = findMemoryConversation(account, conversationId)
            const ownerAccount = foundConv?.conv.account ?? account
            let latest: DurableTurnRecord | null = null
            for (const rec of turnsByKey.values()) {
              if (rec.account !== ownerAccount || rec.conversation !== conversationId) continue
              if (rec.state === TURN_STATE_ROLLED_BACK) continue
              if (latest === null || rec.ordinal > latest.ordinal) latest = rec
            }
            return latest
          }),

        listTurns: (account, conversationId, opts) =>
          Effect.sync(() => {
            const foundConv = findMemoryConversation(account, conversationId)
            const ownerAccount = foundConv?.conv.account ?? account
            const out: Array<DurableTurnRecord> = []
            for (const rec of turnsByKey.values()) {
              if (rec.account !== ownerAccount || rec.conversation !== conversationId) continue
              if (!opts?.includeRolledBack && rec.state === TURN_STATE_ROLLED_BACK) continue
              out.push(rec)
            }
            out.sort((a, b) => a.ordinal - b.ordinal)
            return out
          }),

        saveTurnGitCheckpoint: (account, turnId, checkpointRef, gitCheckpoint) =>
          Effect.sync(() => {
            const found = findMemoryTurn(account, turnId)
            if (!found) return false
            const { key, turn: existing } = found
            turnsByKey.set(key, {
              ...existing,
              checkpointRef,
              snapshot: {
                ...existing.snapshot,
                gitCheckpoint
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
            if (resolvedTurnId) {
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
          Effect.sync(() => {
            const parsed = parseSearchQuery(query)
            const includeArchived = opts?.includeArchived ?? true
            const limit = Math.min(Math.max(opts?.limit ?? 40, 1), 100)
            const hits: Array<ConversationSearchHit> = []

            for (const [k, conv] of conversations.entries()) {
              if (!includeArchived && conv.archived) continue
              if (conv.account !== account && !(conv.teamId && conv.teamId.length > 0) && conv.isShared !== true) {
                continue
              }
              const titleHay = `${conv.title} ${conv.workspace} ${conv.branchName ?? ""}`.trim()
              const titleMatches = !parsed.isEmpty && matchesParsedSearchQuery(titleHay, parsed)

              const evs = eventsByConv.get(k) ?? []
              let matchedMessageText = ""
              let matchedTurnId: string | undefined = undefined
              if (!parsed.isEmpty) {
                const byTurnText = new Map<string, Array<string>>()
                for (const ev of evs) {
                  if (
                    ev.kind === "user_message" ||
                    ev.kind === "text_delta" ||
                    ev.kind === "completed" ||
                    ev.kind === "failed"
                  ) {
                    const txt = ev.text || ""
                    if (txt.length === 0) continue
                    const arr = byTurnText.get(ev.turn) ?? []
                    arr.push(txt)
                    byTurnText.set(ev.turn, arr)
                  }
                }
                for (const [turnId, chunks] of byTurnText.entries()) {
                  const joined = chunks.join("")
                  if (matchesParsedSearchQuery(joined, parsed)) {
                    matchedMessageText = joined
                    matchedTurnId = turnId
                    break
                  }
                }
                if (!matchedMessageText) {
                  const fullBody = Array.from(byTurnText.values()).map((a) => a.join("")).join("\n")
                  if (matchesParsedSearchQuery(`${titleHay}\n${fullBody}`, parsed)) {
                    matchedMessageText = fullBody
                  }
                }
              }

              if (parsed.isEmpty) {
                hits.push({
                  conversation: conv,
                  matchSource: "title",
                  snippet: conv.workspace || conv.branchName || "",
                  matchTerm: "",
                  score: 10
                })
                continue
              }

              if (!titleMatches && matchedMessageText.length === 0) continue
              const snippetInfo =
                matchedMessageText.length > 0
                  ? buildSearchSnippet(matchedMessageText, parsed, 140)
                  : buildSearchSnippet(titleHay, parsed, 140)
              const matchSource: "title" | "message" | "both" =
                titleMatches && matchedMessageText.length > 0
                  ? "both"
                  : titleMatches
                    ? "title"
                    : "message"
              const score =
                (matchSource === "both" ? 120 : matchSource === "title" ? 90 : 60) +
                (conv.pinned ? 15 : 0) -
                (conv.archived ? 20 : 0)
              hits.push({
                conversation: conv,
                matchSource,
                snippet: snippetInfo.snippet,
                matchTerm: snippetInfo.matchTerm,
                ...(matchedTurnId !== undefined ? { matchedTurnId } : {}),
                score
              })
            }

            hits.sort((a, b) => {
              if (a.score !== b.score) return b.score - a.score
              return b.conversation.updatedAtMs - a.conversation.updatedAtMs
            })
            return hits.slice(0, limit)
          })
      })
    })
  )

  /**
   * Self-hosted Convex backend adapter via `ConvexAdminClient` targeting canonical Confect
   * tables (`conversations`, `turnEvents`, `turns`, `syncOperations`).
   */
  static readonly makeConvex = (client: ConvexAdminClientApi): SessionEventStoreApi => {
    interface ConvexConversationDoc {
      readonly accountId: string
      readonly externalId: string
      readonly revision: number
      readonly title: string
      readonly sourceDevice: string
      readonly workspace: string
      readonly teamId?: string | undefined
      readonly projectId?: string | undefined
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
      readonly createdMs: number
      readonly updatedMs: number
    }

    interface ConvexTurnEventDoc {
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
      readonly createdMs: number
    }

    interface ConvexTurnDoc {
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
      readonly createdMs: number
      readonly updatedMs: number
    }

    interface ConvexSyncOutcome {
      readonly ok: boolean
      readonly status: number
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

    const convPubSubs = new Map<string, PubSub.PubSub<CloudChatEvent>>()
    const acctPubSubs = new Map<string, PubSub.PubSub<AccountFeedEvent>>()
    let nextLocalAcctEventId = 0

    const mapConvexErr = (err: ConvexAdminError) =>
      new EventStoreError(err.message, err.status)

    const docToConv = (doc: ConvexConversationDoc): ConversationSummary => ({
      id: doc.externalId,
      account: doc.accountId,
      revision: doc.revision,
      title: doc.title,
      sourceDevice: doc.sourceDevice,
      workspace: doc.workspace,
      ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
      ...(doc.projectId !== undefined ? { projectId: doc.projectId } : {}),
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

    const docToEvent = (doc: ConvexTurnEventDoc): CloudChatEvent => ({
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
      createdAtMs: doc.createdMs
    })

    const docToTurn = (doc: ConvexTurnDoc): DurableTurnRecord => ({
      id: doc.turnId,
      account: doc.accountId,
      conversation: doc.conversationId,
      ordinal: doc.ordinal,
      state: doc.state,
      stopRequested: doc.stopRequested,
      request: doc.request,
      snapshot: doc.snapshot,
      ...(doc.checkpointStorageId ? { checkpointStorageId: doc.checkpointStorageId } : {}),
      ...(doc.checkpointRef ? { checkpointRef: doc.checkpointRef } : {}),
      model: doc.model,
      compute: doc.compute,
      workspace: doc.workspace,
      stopReason: doc.stopReason,
      error: doc.error,
      createdAtMs: doc.createdMs,
      updatedAtMs: doc.updatedMs
    })

    const getConvPubSub = (_account: string, id: string) => {
      const key = id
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
      client
        .mutation<ConvexConversationDoc>("snapshots:ensureConversationInternal", {
          accountId: account,
          externalId: conversationId,
          ...(defaults?.title !== undefined ? { title: defaults.title } : {}),
          ...(defaults?.workspace !== undefined ? { workspace: defaults.workspace } : {}),
          ...(defaults?.sourceDevice !== undefined ? { sourceDevice: defaults.sourceDevice } : {}),
          ...(defaults?.teamId !== undefined && defaults.teamId.length > 0
            ? { teamId: defaults.teamId }
            : {}),
          ...(defaults?.projectId !== undefined && defaults.projectId.length > 0
            ? { projectId: defaults.projectId }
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
        .pipe(Effect.map(docToConv), Effect.mapError(mapConvexErr))

    const listEvents: SessionEventStoreApi["listEvents"] = (
      account,
      conversationId,
      afterEventId = 0,
      limit = 512
    ) =>
      client
        .query<ReadonlyArray<ConvexTurnEventDoc>>("snapshots:listEventsInternal", {
          accountId: account,
          conversationId,
          ...(afterEventId > 0 ? { afterSeq: afterEventId } : {}),
          limit: Math.min(Math.max(limit, 1), 2000)
        })
        .pipe(
          Effect.map((rows) => rows.map(docToEvent)),
          Effect.mapError(mapConvexErr)
        )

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
        const doc = yield* client
          .mutation<ConvexTurnEventDoc>("snapshots:appendEventInternal", {
            accountId: account,
            conversationId: input.conversation,
            turnId: input.turn,
            kind: input.event.kind,
            ...(input.event.text !== undefined ? { text: input.event.text } : {}),
            ...(input.event.toolId !== undefined ? { toolId: input.event.toolId } : {}),
            ...(input.event.toolName !== undefined ? { toolName: input.event.toolName } : {}),
            ...(input.event.toolArgs !== undefined ? { toolArgs: input.event.toolArgs } : {}),
            ...(input.event.diff !== undefined ? { diff: input.event.diff } : {}),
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
            ...(input.event.createdAtMs !== undefined
              ? { createdMs: input.event.createdAtMs }
              : {})
          })
          .pipe(Effect.mapError(mapConvexErr))

        const ev = docToEvent(doc)
        const ps = yield* getConvPubSub(account, input.conversation)
        yield* PubSub.publish(ps, ev)
        return ev
      })

    return SessionEventStore.of({
      mode: "convex",
      ensureConversation,
      createConversation: (account, req) =>
        ensureConversation(account, req.id && req.id.length > 0 ? req.id : makeConversationId(), {
          title: req.title,
          workspace: req.workspace,
          sourceDevice: req.sourceDevice,
          teamId: req.teamId,
          projectId: req.projectId,
          isShared: req.isShared,
          forkedFromConversationId: req.forkedFromConversationId,
          forkedAtTurnId: req.forkedAtTurnId,
          parentSessionId: req.parentSessionId,
          isSideChat: req.isSideChat
        }),
      listConversations: (account, opts) =>
        client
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
          .pipe(
            Effect.map((rows) => rows.map(docToConv)),
            Effect.mapError(mapConvexErr)
          ),
      getConversation: (account, conversationId) =>
        client
          .query<ConvexConversationDoc | null>("snapshots:getConversationInternal", {
            accountId: account,
            externalId: conversationId
          })
          .pipe(
            Effect.map((doc) => (doc ? docToConv(doc) : null)),
            Effect.mapError(mapConvexErr)
          ),
      updateConversationMeta: (account, conversationId, patch) =>
        Effect.gen(function*() {
          const updated = yield* client
            .mutation<ConvexConversationDoc | null>("snapshots:updateConversationMetaInternal", {
              accountId: account,
              externalId: conversationId,
              ...(patch.title !== undefined ? { title: patch.title } : {}),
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
              ...(patch.isShared !== undefined ? { isShared: patch.isShared } : {}),
              ...(patch.executionTarget !== undefined ? { executionTarget: patch.executionTarget } : {}),
              ...(patch.desktopHostId !== undefined ? { desktopHostId: patch.desktopHostId } : {}),
              ...(patch.branchName !== undefined ? { branchName: patch.branchName } : {})
            })
            .pipe(Effect.mapError(mapConvexErr))
          if (!updated) {
            return yield* Effect.fail(new EventStoreError("Conversation not found", 404))
          }
          const summary = docToConv(updated)
          yield* emitLocalAccountEvent(account, summary, "conversation_updated")
          return summary
        }),
      appendEvent,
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
          const outcome = yield* client
            .mutation<ConvexSyncOutcome>("snapshots:applySyncInternal", {
              accountId: account,
              operation,
              conversation: convId,
              turn: turnId,
              ...(req.title !== undefined ? { title: req.title } : {}),
              ...(req.pinned !== undefined ? { pinned: req.pinned } : {}),
              ...(req.archived !== undefined ? { archived: req.archived } : {}),
              compute,
              ...(req.model !== undefined ? { model: req.model } : {}),
              costMsat,
              ...(req.sourceDevice !== undefined ? { sourceDevice: req.sourceDevice } : {}),
              ...(req.workspace !== undefined ? { workspace: req.workspace } : {}),
              ...(req.userText !== undefined ? { userText: req.userText } : {}),
              ...(req.output !== undefined ? { output: req.output } : {}),
              ...(req.stopReason !== undefined ? { stopReason: req.stopReason } : {}),
              ...(req.error !== undefined ? { error: req.error } : {}),
              ...(req.events !== undefined
                ? {
                  events: req.events.map((ev) => ({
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
                    ...(ev.createdAtMs !== undefined ? { createdMs: ev.createdAtMs } : {})
                  }))
                }
                : {})
            })
            .pipe(Effect.mapError(mapConvexErr))

          if (!outcome.ok || !outcome.reply) {
            return yield* Effect.fail(
              new EventStoreError(outcome.message || "Convex sync failed", outcome.status || 500)
            )
          }

          if (!outcome.reply.replayed && outcome.events.length > 0) {
            const ps = yield* getConvPubSub(account, outcome.reply.conversation)
            for (const doc of outcome.events) {
              yield* PubSub.publish(ps, docToEvent(doc))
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
        client
          .mutation<ConvexTurnDoc>("snapshots:recordTurnStartInternal", {
            accountId: account,
            turnId: input.id,
            conversationId: input.conversation,
            request: input.request,
            compute: input.compute ?? "sandbox",
            model: input.model ?? input.request.model ?? "",
            ...(input.sourceDevice !== undefined ? { sourceDevice: input.sourceDevice } : {}),
            workspace: input.workspace ?? input.request.cwd,
            ...(input.createdAtMs !== undefined ? { createdMs: input.createdAtMs } : {})
          })
          .pipe(Effect.map(docToTurn), Effect.mapError(mapConvexErr)),
      markTurnStopRequested: (account, conversationId, turnId) =>
        client
          .mutation<boolean>("snapshots:markTurnStopRequestedInternal", {
            accountId: account,
            conversationId,
            ...(turnId !== undefined ? { turnId } : {})
          })
          .pipe(Effect.mapError(mapConvexErr)),
      saveTurnCheckpoint: (account, turnId, checkpoint) =>
        client
          .mutation<boolean>("snapshots:saveTurnCheckpointInternal", {
            accountId: account,
            turnId,
            workspace: checkpoint
          })
          .pipe(Effect.mapError(mapConvexErr)),
      updateTurnState: (account, turnId, patch) =>
        client
          .mutation<boolean>("snapshots:updateTurnStateInternal", {
            accountId: account,
            turnId,
            ...(patch.state !== undefined ? { state: patch.state } : {}),
            ...(patch.stopReason !== undefined ? { stopReason: patch.stopReason } : {}),
            ...(patch.error !== undefined ? { error: patch.error } : {}),
            ...(patch.updatedAtMs !== undefined ? { updatedMs: patch.updatedAtMs } : {})
          })
          .pipe(Effect.mapError(mapConvexErr)),
      getLatestTurn: (account, conversationId) =>
        client
          .query<ConvexTurnDoc | null>("snapshots:getLatestTurnInternal", {
            accountId: account,
            conversationId
          })
          .pipe(
            Effect.map((doc) => (doc ? docToTurn(doc) : null)),
            Effect.mapError(mapConvexErr)
          ),
      listTurns: (account, conversationId, opts) =>
        client
          .query<ReadonlyArray<ConvexTurnDoc>>("snapshots:listTurnsInternal", {
            accountId: account,
            conversationId,
            ...(opts?.includeRolledBack ? { includeRolledBack: true } : {})
          })
          .pipe(
            Effect.map((rows) => rows.map(docToTurn)),
            Effect.mapError(mapConvexErr)
          ),
      saveTurnGitCheckpoint: (account, turnId, checkpointRef, gitCheckpoint) =>
        client
          .mutation<{ readonly updated: boolean }>("snapshots:saveTurnGitCheckpointInternal", {
            accountId: account,
            turnId,
            checkpointRef,
            gitCheckpoint
          })
          .pipe(
            Effect.map((r) => r.updated === true),
            Effect.mapError(mapConvexErr)
          ),
      rewindConversation: (account, conversationId, targetOrdinal) =>
        client
          .mutation<{
            readonly targetOrdinal: number
            readonly rolledBackTurnIds: ReadonlyArray<string>
            readonly prunedRefs: ReadonlyArray<string>
            readonly deletedEvents: number
            readonly lastEventSeq: number
          }>("snapshots:rewindConversationInternal", {
            accountId: account,
            conversationId,
            targetOrdinal
          })
          .pipe(Effect.mapError(mapConvexErr)),
      listRecoverableTurns: (opts) =>
        client
          .query<ReadonlyArray<ConvexTurnDoc>>("turns:listRecoverableInternal", {
            ...(opts?.maxAttempts !== undefined ? { maxAttempts: opts.maxAttempts } : {}),
            ...(opts?.maxAgeMs !== undefined ? { maxAgeMs: opts.maxAgeMs } : {}),
            ...(opts?.limit !== undefined ? { limit: opts.limit } : {})
          })
          .pipe(
            Effect.map((rows) =>
              rows
                .filter((doc) => doc.compute !== "local" && doc.request?.local !== true)
                .map(docToTurn)
            ),
            Effect.mapError(mapConvexErr)
          ),
      claimTurnForResume: (account, turnId, opts) =>
        client
          .mutation<ConvexClaimResumeResult>("turns:claimTurnForResumeInternal", {
            accountId: account,
            turnId,
            reason: opts.reason,
            ...(opts.maxAttempts !== undefined ? { maxAttempts: opts.maxAttempts } : {}),
            ...(opts.cooldownMs !== undefined ? { cooldownMs: opts.cooldownMs } : {})
          })
          .pipe(
            Effect.map((res): ClaimTurnResumeResult => ({
              claimed: res.claimed,
              reason:
                res.reason === "max_attempts_reached"
                  ? "exhausted"
                  : res.reason === "cooldown_active"
                    ? "cooldown"
                    : res.reason,
              attempt: res.attempt,
              turn: res.turn ? docToTurn(res.turn) : null
            })),
            Effect.mapError(mapConvexErr)
          ),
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
          const source = docToConv(sourceDoc)
          const allEvents = yield* listEvents(account, source.id, 0, 2000)
          const allTurns = yield* client
            .query<ReadonlyArray<ConvexTurnDoc>>("snapshots:listTurnsInternal", {
              accountId: account,
              conversationId: source.id
            })
            .pipe(Effect.map((rows) => rows.map(docToTurn)), Effect.mapError(mapConvexErr))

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
          if (resolvedTurnId) {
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
            isShared: source.isShared,
            forkedFromConversationId: source.id,
            ...(resolvedTurnId ? { forkedAtTurnId: resolvedTurnId } : {}),
            isSideChat: false
          })

          const turnMap = new Map<string, string>()
          for (const t of turnsToCopy) {
            const nextTurnId = makeTurnId()
            turnMap.set(t.id, nextTurnId)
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
            conversation: refreshed ? docToConv(refreshed) : created,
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
          const parsed = parseSearchQuery(query)
          const limit = Math.min(Math.max(opts?.limit ?? 40, 1), 100)
          const convs = yield* client
            .query<ReadonlyArray<ConvexConversationDoc>>("snapshots:listConversationsInternal", {
              accountId: account,
              includeArchived: opts?.includeArchived ?? true,
              limit: 120
            })
            .pipe(Effect.map((rows) => rows.map(docToConv)), Effect.mapError(mapConvexErr))
          const hits: Array<ConversationSearchHit> = []
          for (const conv of convs) {
            const titleHay = `${conv.title} ${conv.workspace} ${conv.branchName ?? ""}`.trim()
            const titleMatches = !parsed.isEmpty && matchesParsedSearchQuery(titleHay, parsed)
            let matchedMessageText = ""
            let matchedTurnId: string | undefined = undefined
            if (!parsed.isEmpty && (titleMatches || hits.length < limit)) {
              const evs = yield* listEvents(account, conv.id, 0, 200).pipe(
                Effect.catch(() => Effect.succeed([] as ReadonlyArray<CloudChatEvent>))
              )
              const byTurn = new Map<string, Array<string>>()
              for (const ev of evs) {
                if (
                  ev.kind === "user_message" ||
                  ev.kind === "text_delta" ||
                  ev.kind === "completed" ||
                  ev.kind === "failed"
                ) {
                  if (!ev.text) continue
                  const list = byTurn.get(ev.turn) ?? []
                  list.push(ev.text)
                  byTurn.set(ev.turn, list)
                }
              }
              for (const [turnId, chunks] of byTurn.entries()) {
                const joined = chunks.join("")
                if (matchesParsedSearchQuery(joined, parsed)) {
                  matchedMessageText = joined
                  matchedTurnId = turnId
                  break
                }
              }
            }
            if (parsed.isEmpty) {
              hits.push({
                conversation: conv,
                matchSource: "title",
                snippet: conv.workspace || conv.branchName || "",
                matchTerm: "",
                score: 10
              })
              continue
            }
            if (!titleMatches && matchedMessageText.length === 0) continue
            const snippetInfo =
              matchedMessageText.length > 0
                ? buildSearchSnippet(matchedMessageText, parsed, 140)
                : buildSearchSnippet(titleHay, parsed, 140)
            const matchSource: "title" | "message" | "both" =
              titleMatches && matchedMessageText.length > 0
                ? "both"
                : titleMatches
                  ? "title"
                  : "message"
            hits.push({
              conversation: conv,
              matchSource,
              snippet: snippetInfo.snippet,
              matchTerm: snippetInfo.matchTerm,
              ...(matchedTurnId !== undefined ? { matchedTurnId } : {}),
              score: (matchSource === "both" ? 120 : matchSource === "title" ? 90 : 60) + (conv.pinned ? 15 : 0)
            })
          }
          hits.sort((a, b) => (b.score !== a.score ? b.score - a.score : b.conversation.updatedAtMs - a.conversation.updatedAtMs))
          return hits.slice(0, limit)
        })
    })
  }

  static readonly layerConvex = (
    config: ConvexAdminClientConfig
  ): Layer.Layer<SessionEventStore> =>
    Layer.sync(SessionEventStore, () =>
      SessionEventStore.makeConvex(ConvexAdminClient.make(config))
    )

  /**
   * Automatically selects storage backend in priority order:
   *   1. Self-hosted Convex (`CONVEX_URL` + `CONVEX_DEPLOY_KEY`)
   *   2. In-memory canonical store (zero crash on local dev or unprovisioned preview deploys)
   */
  static readonly layerFromEnv: Layer.Layer<SessionEventStore> = Layer.unwrap(
    Effect.sync(() => {
      const convex = resolveConvexAdminEnv()
      if (convex !== null) {
        return SessionEventStore.layerConvex(convex)
      }
      return SessionEventStore.layerMemory
    })
  )
}
