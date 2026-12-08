// Firm reason: 1 (Focused SessionEventStore types, media stripping, and cold-open snapshot compaction helpers extracted to stay under 2,690-line ceiling #14418).
import { Data, Effect, type Stream } from "effect"
import {
  CC_EVENT_SCHEMA,
  foldCloudEventsToSnapshot,
  type AccountFeedEvent,
  type CloudChatEvent,
  type CloudSyncEventInput,
  type CloudSyncReply,
  type CloudSyncRequest,
  type ConversationAccess,
  type ConversationSummary,
  type CreateConversationRequest,
  type EncryptionTierWire,
  type UpdateConversationMetaRequest
} from "@openagentsinc/shared/cloud-wire.ts"
import {
  canListConversationInScope,
  conversationPermission,
  normalizeConversationMembers,
  type ConversationTeamRole
} from "@openagentsinc/shared/conversation-access.ts"
import {
  buildSearchSnippet,
  matchesParsedSearchQuery,
  parseSearchQuery
} from "@openagentsinc/shared/thread-hygiene.ts"
import {
  compactThreadSnapshotBodies,
  hydrateSnapshotItemOnDemand,
  stripStoredToolOutputMedia,
  type CompactedThreadSnapshot,
  type CompactThreadSnapshotOptions,
  type HydrateSnapshotTarget
} from "@openagentsinc/shared/snapshot-compaction.ts"
import {
  TURN_STATE_CANCELLED,
  TURN_STATE_COMPLETED,
  TURN_STATE_FAILED,
  TURN_STATE_RUNNING,
  TURN_STATE_WAITING_APPROVAL,
  type DurableTurnRecord,
  type DurableTurnRequest,
  type TurnGitCheckpoint,
  type WorkspaceCheckpoint
} from "@openagentsinc/shared/turn-recovery.ts"
import type { SessionSnapshot } from "@openagentsinc/shared/wire.ts"

export class EventStoreError extends Data.TaggedError("EventStoreError")<{
  readonly status: number
  readonly message: string
  readonly code?: string | undefined
  readonly cause?: unknown
}> {
  constructor(message: string, status = 500, opts?: { readonly code?: string | undefined; readonly cause?: unknown }) {
    super({
      message,
      status,
      ...(opts?.code !== undefined ? { code: opts.code } : {}),
      ...(opts?.cause !== undefined ? { cause: opts.cause } : {})
    })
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

export const buildCloudEvent = (
  eventId: number,
  sequence: number,
  input: AppendEventInput
): CloudChatEvent => {
  const built: CloudChatEvent = {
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
    ...(input.event.encryptionTier !== undefined
      ? { encryptionTier: input.event.encryptionTier }
      : {}),
    ...(input.event.keyEpoch !== undefined ? { keyEpoch: input.event.keyEpoch } : {}),
    ...(input.event.ciphertextEnvelope !== undefined
      ? { ciphertextEnvelope: input.event.ciphertextEnvelope }
      : {}),
    ...(input.event.deviceId !== undefined ? { deviceId: input.event.deviceId } : {}),
    ...(input.event.deviceOpSeq !== undefined ? { deviceOpSeq: input.event.deviceOpSeq } : {}),
    createdAtMs: input.event.createdAtMs ?? Date.now()
  }
  return built.kind === "tool_result" ? stripStoredToolOutputMedia(built) : built
}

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

export const syncTurnStateFromEvent = (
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
  readonly replySeq?: number | undefined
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

export interface LoadConversationSnapshotOptions extends CompactThreadSnapshotOptions {
  /** Compact settled turns older than `keepRecentTurns` (`?compact=1`). */
  readonly compact?: boolean | undefined
  /** Optional raw URL/query string or `URLSearchParams` (supports `?compact=1`, `keepRecentTurns`, `hydrateItemId`, `hydrateTurn`). */
  readonly query?: string | URL | URLSearchParams | undefined
  /** Auto-compact cold opens exceeding this many settled turns when `compact` is not explicitly `false` (default `Infinity` unless opted in). */
  readonly autoCompactAboveTurns?: number | undefined
  /** Optional single-item or single-turn hydration target (`#48506`). */
  readonly hydrate?: HydrateSnapshotTarget | undefined
  readonly nowMs?: number | undefined
  readonly defaultCwd?: string | undefined
  readonly defaultModel?: string | undefined
}

export interface LoadedConversationSnapshotResult {
  readonly conversation: ConversationSummary
  readonly snapshot: SessionSnapshot | CompactedThreadSnapshot
  readonly compacted: boolean
}

export interface SnapshotReadableStore {
  readonly getConversation: (
    account: string,
    conversationId: string
  ) => Effect.Effect<ConversationSummary | null, EventStoreError>
  readonly listEvents: (
    account: string,
    conversationId: string,
    afterEventId?: number | undefined,
    limit?: number | undefined
  ) => Effect.Effect<ReadonlyArray<CloudChatEvent>, EventStoreError>
}

export const parseSnapshotCompactionQuery = (
  query: string | URL | URLSearchParams | null | undefined
): {
  readonly compact?: boolean | undefined
  readonly keepRecentTurns?: number | undefined
  readonly hydrate?: HydrateSnapshotTarget | undefined
} => {
  if (!query) return {}
  let params: URLSearchParams
  if (query instanceof URLSearchParams) {
    params = query
  } else if (query instanceof URL) {
    params = query.searchParams
  } else {
    const raw = query.trim()
    const idx = raw.indexOf("?")
    params = new URLSearchParams(idx >= 0 ? raw.slice(idx + 1) : raw)
  }

  const rawCompact = params.get("compact")?.trim().toLowerCase()
  const compact =
    rawCompact === "1" || rawCompact === "true"
      ? true
      : rawCompact === "0" || rawCompact === "false"
        ? false
        : undefined
  const rawKeep = params.get("keepRecentTurns")
  const parsedKeep = rawKeep !== null ? Number.parseInt(rawKeep, 10) : Number.NaN
  const keepRecentTurns = Number.isInteger(parsedKeep) && parsedKeep >= 0 ? parsedKeep : undefined

  const hydrateItemId = params.get("hydrateItemId")?.trim() || undefined
  const hydrateMessageId = params.get("hydrateMessageId")?.trim() || undefined
  const rawHydrateTurn = params.get("hydrateTurn")
  const parsedTurn = rawHydrateTurn !== null ? Number.parseInt(rawHydrateTurn, 10) : Number.NaN
  const hydrateTurn = Number.isInteger(parsedTurn) && parsedTurn > 0 ? parsedTurn : undefined

  const hasHydrate =
    hydrateItemId !== undefined || hydrateMessageId !== undefined || hydrateTurn !== undefined

  return {
    ...(compact !== undefined ? { compact } : {}),
    ...(keepRecentTurns !== undefined ? { keepRecentTurns } : {}),
    ...(hasHydrate
      ? {
          hydrate: {
            ...(hydrateItemId !== undefined ? { itemId: hydrateItemId } : {}),
            ...(hydrateMessageId !== undefined ? { messageId: hydrateMessageId } : {}),
            ...(hydrateTurn !== undefined ? { turn: hydrateTurn } : {})
          }
        }
      : {})
  }
}

/**
 * Loads all persisted events for a conversation strictly after `afterEventId`
 * by paginating in 2000-row chunks so long multi-turn coding sessions never
 * silently truncate at a single-page SQL LIMIT.
 */
export const loadAllConversationEvents = (
  store: Pick<SnapshotReadableStore, "listEvents">,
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

/**
 * Loads a conversation snapshot from `SessionEventStore`, always stripping stored base64 tool
 * media (`#49136`), and optionally preview-compacting older settled turns (`?compact=1`, `#48506`)
 * with on-demand item hydration.
 */
export const loadConversationSnapshot = (
  store: SnapshotReadableStore,
  account: string,
  conversationId: string,
  opts?: LoadConversationSnapshotOptions
): Effect.Effect<LoadedConversationSnapshotResult | null, EventStoreError> =>
  Effect.gen(function*() {
    const conversation = yield* store.getConversation(account, conversationId)
    if (!conversation) return null

    const rawEvents = yield* loadAllConversationEvents(store, account, conversationId)
    const cleanEvents = rawEvents.map((ev) =>
      ev.kind === "tool_result" ? stripStoredToolOutputMedia(ev) : ev
    )
    const fullSnapshot = foldCloudEventsToSnapshot(conversationId, conversation, cleanEvents, {
      nowMs: opts?.nowMs ?? Date.now(),
      defaultCwd: opts?.defaultCwd,
      defaultModel: opts?.defaultModel
    })

    const parsedQuery = parseSnapshotCompactionQuery(opts?.query)
    const explicitCompact = opts?.compact ?? parsedQuery.compact
    const keepRecentTurns = opts?.keepRecentTurns ?? parsedQuery.keepRecentTurns ?? 3
    const hydrateTarget = opts?.hydrate ?? parsedQuery.hydrate

    const turnSet = new Set(fullSnapshot.messages.map((m) => m.turn))
    const shouldCompact =
      explicitCompact === true ||
      (explicitCompact === undefined &&
        opts?.autoCompactAboveTurns !== undefined &&
        turnSet.size > opts.autoCompactAboveTurns)

    if (!shouldCompact) {
      const mediaStripped = compactThreadSnapshotBodies(fullSnapshot, {
        keepRecentTurns: Math.max(turnSet.size + 1, 1),
        stripSettledAttachmentData: false
      })
      return {
        conversation,
        snapshot: {
          ...fullSnapshot,
          messages: mediaStripped.messages.map(({ workedFor: _wf, ...m }) => m)
        },
        compacted: false
      }
    }

    let compacted = compactThreadSnapshotBodies(fullSnapshot, {
      keepRecentTurns,
      maxReasoningPreviewChars: opts?.maxReasoningPreviewChars,
      stripSettledAttachmentData: opts?.stripSettledAttachmentData
    })
    if (hydrateTarget) {
      compacted = hydrateSnapshotItemOnDemand(compacted, fullSnapshot, hydrateTarget)
    }
    return {
      conversation,
      snapshot: compacted,
      compacted: true
    }
  })

export interface RawStoredSessionInspection {
  readonly conversation: ConversationSummary | null
  readonly turns: ReadonlyArray<DurableTurnRecord>
  readonly events: ReadonlyArray<CloudChatEvent>
}

export interface SessionEventStoreApi {
  readonly mode: "convex" | "memory"
  readonly ensureConversation: (
    account: string,
    conversationId: string,
    defaults?: {
      readonly title?: string | undefined
      readonly triageSummary?: string | undefined
      readonly blockedQuestion?: string | undefined
      readonly encryptionTier?: EncryptionTierWire | undefined
      readonly keyEpoch?: number | undefined
      readonly ciphertextEnvelope?: string | undefined
      readonly deviceId?: string | undefined
      readonly workspace?: string | undefined
      readonly sourceDevice?: string | undefined
      readonly teamId?: string | undefined
      readonly projectId?: string | undefined
      readonly access?: ConversationAccess | undefined
      readonly memberAccountIds?: ReadonlyArray<string> | undefined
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
  readonly appendEventsBatch?: (
    account: string,
    conversationId: string,
    inputs: ReadonlyArray<Omit<AppendEventInput, "conversation">>,
    opts?: {
      readonly workspace?: string | undefined
      readonly sourceDevice?: string | undefined
    } | undefined
  ) => Effect.Effect<
    { readonly appendedCount: number; readonly lastEventId: number },
    EventStoreError
  >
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
      readonly teamId?: string | undefined
      readonly projectId?: string | undefined
    } | undefined
  ) => Effect.Effect<ReadonlyArray<ConversationSearchHit>, EventStoreError>
  readonly getConversationSnapshot?: (
    account: string,
    conversationId: string,
    opts?: LoadConversationSnapshotOptions | undefined
  ) => Effect.Effect<LoadedConversationSnapshotResult | null, EventStoreError>
  readonly getRawStoredForInspection?: (
    account: string,
    conversationId: string
  ) => Effect.Effect<RawStoredSessionInspection>
}

export interface MemoryAccessResolvers {
  readonly resolveTeamRole?:
    | ((accountId: string, teamId: string) => ConversationTeamRole | null)
    | undefined
  readonly resolveProjectScope?:
    | ((
        accountId: string,
        projectId: string
      ) => { readonly authorized: boolean; readonly teamId?: string | undefined })
    | undefined
}

export const checkMemoryConvAccess = (
  conv: ConversationSummary,
  callerAccountId: string,
  requireWrite: boolean,
  resolvers?: MemoryAccessResolvers | undefined
): boolean => {
  const cleanTeam = (conv.teamId ?? "").trim()
  const role: ConversationTeamRole | null =
    cleanTeam.length === 0
      ? null
      : resolvers?.resolveTeamRole
        ? resolvers.resolveTeamRole(callerAccountId, cleanTeam)
        : "member"
  const perm = conversationPermission(
    {
      accountId: conv.account,
      teamId: cleanTeam,
      access: conv.access,
      memberAccountIds: conv.memberAccountIds,
      isShared: conv.isShared
    },
    callerAccountId,
    role
  )
  return requireWrite ? perm.canWrite : perm.canRead
}

export const canListMemoryConv = (
  conv: ConversationSummary,
  callerAccountId: string,
  resolvers?: MemoryAccessResolvers | undefined
): boolean => {
  const cleanTeam = (conv.teamId ?? "").trim()
  const role: ConversationTeamRole | null =
    cleanTeam.length === 0
      ? null
      : resolvers?.resolveTeamRole
        ? resolvers.resolveTeamRole(callerAccountId, cleanTeam)
        : "member"
  return canListConversationInScope(
    {
      accountId: conv.account,
      teamId: cleanTeam,
      access: conv.access,
      memberAccountIds: conv.memberAccountIds,
      isShared: conv.isShared
    },
    callerAccountId,
    role
  )
}

export const normalizeMemoryConvAcl = (params: {
  readonly teamId?: string | undefined
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
  readonly ownerAccountId: string
}): {
  readonly access?: ConversationAccess | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | undefined
} => {
  const cleanTeam = (params.teamId ?? "").trim()
  if (cleanTeam.length === 0) {
    return params.access !== undefined ? { access: "private" } : {}
  }
  const access: ConversationAccess = params.access ?? "team"
  return {
    access,
    memberAccountIds: normalizeConversationMembers(
      access,
      params.memberAccountIds,
      params.ownerAccountId
    )
  }
}

export const scoreConversationSearchCandidates = (params: {
  readonly query: string
  readonly limit: number
  readonly penalizeArchived?: boolean | undefined
  readonly candidates: ReadonlyArray<ConversationSummary>
  readonly loadEvents: (
    conv: ConversationSummary
  ) => Effect.Effect<ReadonlyArray<CloudChatEvent>, EventStoreError>
}): Effect.Effect<ReadonlyArray<ConversationSearchHit>, EventStoreError> =>
  Effect.gen(function*() {
    const parsed = parseSearchQuery(params.query)
    const hits: Array<ConversationSearchHit> = []
    for (const conv of params.candidates) {
      const titleHay = `${conv.title} ${conv.workspace} ${conv.branchName ?? ""}`.trim()
      const titleMatches = !parsed.isEmpty && matchesParsedSearchQuery(titleHay, parsed)
      let matchedMessageText = ""
      let matchedTurnId: string | undefined = undefined
      if (!parsed.isEmpty) {
        const evs = yield* params.loadEvents(conv)
        const byTurn = new Map<string, Array<string>>()
        for (const ev of evs) {
          if (
            ev.kind === "user_message" ||
            ev.kind === "text_delta" ||
            ev.kind === "completed" ||
            ev.kind === "failed"
          ) {
            if (!ev.text) continue
            const arr = byTurn.get(ev.turn) ?? []
            arr.push(ev.text)
            byTurn.set(ev.turn, arr)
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
        if (!matchedMessageText) {
          const fullBody = Array.from(byTurn.values())
            .map((a) => a.join(""))
            .join("\n")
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
        (params.penalizeArchived && conv.archived ? 20 : 0)
      hits.push({
        conversation: conv,
        matchSource,
        snippet: snippetInfo.snippet,
        matchTerm: snippetInfo.matchTerm,
        ...(matchedTurnId !== undefined ? { matchedTurnId } : {}),
        score
      })
    }
    hits.sort((a, b) =>
      b.score !== a.score ? b.score - a.score : b.conversation.updatedAtMs - a.conversation.updatedAtMs
    )
    return hits.slice(0, params.limit)
  })
