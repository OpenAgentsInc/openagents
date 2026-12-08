import { randomBytes } from "node:crypto"
import { Context, Effect, Layer, Option } from "effect"
import {
  type ActionScopeKind,
  effectSatisfies
} from "@openagentsinc/shared/action-catalog.ts"
import {
  type CutoffDecisionKind,
  isHardCutoffDecision
} from "@openagentsinc/shared/autonomous-substrate.ts"
import { makeTurnId } from "@openagentsinc/shared/cloud-wire.ts"
import {
  admitSessionFork,
  admitSessionHistoryLimit,
  admitSessionWaitingCas,
  admitSessionWaitingEnqueue,
  admitSessionWaitingMove,
  paginateSessionHistoryEvents,
  SESSION_HISTORY_PAGE_MAX_BYTES,
  type SessionPolicyDecision,
  type SessionWaitingItem,
  type SessionWaitingLane,
  type WorkspaceAgentSessionSummary
} from "@openagentsinc/shared/workspace-sessions.ts"
import {
  ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import {
  AutonomousSubstrateService,
  type AutonomousSubstrateServiceApi
} from "./AutonomousSubstrateService.ts"
import {
  CreditLedgerService,
  type CreditLedgerServiceApi
} from "./CreditLedgerService.ts"
import {
  type EventStoreError,
  loadAllConversationEvents,
  SessionEventStore,
  type SessionEventStoreApi
} from "./SessionEventStore.ts"
import { SessionHub, type SessionHubError } from "./SessionHub.ts"
import { PersistedMap, type SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"

interface StoredWorkspaceSessionDoc {
  readonly sessionId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  title: string
  visibility: "workspace" | "protected"
  readonly ownerAccountId: string
  status: string
  runtimeId: string | null
  model: string | null
  waitingRevision: number
  upNow: Array<SessionWaitingItem>
  upNext: Array<SessionWaitingItem>
  readonly forkedFromSessionId: string | null
  readonly forkedAtReplySeq: number | null
  readonly forkDepth: number
  usdSpendMicros: number
  readonly createdAtMs: number
  updatedAtMs: number
}

export interface WorkspaceSessionServiceApi {
  readonly getSessionDocSync: (
    scope: ActionScopeKind,
    scopeId: string,
    sessionId: string
  ) => StoredWorkspaceSessionDoc | undefined
}

const objSchema = (required: ReadonlyArray<string> = []): Record<string, unknown> => ({
  type: "object",
  additionalProperties: true,
  ...(required.length > 0 ? { required } : {})
})

const utf8ByteLen = (text: string): number => Buffer.byteLength(text, "utf8")

const toInvokeErr = (decision: Exclude<SessionPolicyDecision, { readonly ok: true }>, currentRevision?: number): ActionInvokeError =>
  new ActionInvokeError({
    status: decision.status,
    code: decision.code,
    message: decision.message,
    ...(currentRevision !== undefined ? { currentRevision } : {})
  })

const mapEventStoreErr = (err: EventStoreError): ActionInvokeError =>
  new ActionInvokeError({
    status: err.status,
    code: err.status === 404 ? "resource_not_found" : "session_store_error",
    message: err.message
  })

const mapSessionHubErr = (err: SessionHubError): ActionInvokeError =>
  new ActionInvokeError({
    status: err.status,
    code: err.status === 402 ? "insufficient_credit" : err.status === 404 ? "resource_not_found" : "session_hub_error",
    message: err.message
  })

export const makeWorkspaceSessionServiceImpl = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly sessionEventStore: SessionEventStoreApi
  readonly sessionHub?: Context.Service.Shape<typeof SessionHub> | undefined
  readonly autonomousSubstrate?: AutonomousSubstrateServiceApi | undefined
  readonly creditLedger?: CreditLedgerServiceApi | undefined
  readonly persistence?: SubstratePersistenceAdapter | undefined
}): WorkspaceSessionServiceApi => {
  const {
    actionInvoke,
    sessionEventStore,
    sessionHub,
    autonomousSubstrate,
    creditLedger,
    persistence
  } = deps
  const store = persistence ?? actionInvoke.persistence

  const sessions = new PersistedMap<StoredWorkspaceSessionDoc>(
    store,
    "workspace_sessions.records"
  )
  const idempotentSendReceipts = new PersistedMap<{
    readonly turn_id: string
    readonly mode: "turn_started" | "steered"
    readonly status: string
    readonly created_at_ms: number
  }>(store, "workspace_sessions.send_receipts")

  const docKey = (scope: ActionScopeKind, scopeId: string, sessionId: string): string =>
    `${scope}:${scopeId}:${sessionId}`

  const persistSession = (doc: StoredWorkspaceSessionDoc): void => {
    sessions.set(docKey(doc.scope, doc.scopeId, doc.sessionId), doc)
    actionInvoke.registerWorkspaceResourceForListing({
      id: doc.sessionId,
      resourceType: "agent_session",
      scope: doc.scope,
      scopeId: doc.scopeId,
      displayName: doc.title,
      visibility: doc.visibility,
      ownerAccountId: doc.ownerAccountId,
      configuration: {
        status: doc.status,
        runtime_id: doc.runtimeId,
        model: doc.model,
        waiting_revision: doc.waitingRevision,
        fork_depth: doc.forkDepth
      },
      createdAtMs: doc.createdAtMs
    })
  }

  for (const existing of sessions.values()) {
    actionInvoke.registerWorkspaceResourceForListing({
      id: existing.sessionId,
      resourceType: "agent_session",
      scope: existing.scope,
      scopeId: existing.scopeId,
      displayName: existing.title,
      visibility: existing.visibility,
      ownerAccountId: existing.ownerAccountId,
      configuration: {
        status: existing.status,
        runtime_id: existing.runtimeId,
        model: existing.model,
        waiting_revision: existing.waitingRevision,
        fork_depth: existing.forkDepth
      },
      createdAtMs: existing.createdAtMs
    })
  }

  const isVisibleToCaller = (
    doc: StoredWorkspaceSessionDoc,
    callerAccountId: string
  ): boolean => {
    if (doc.visibility !== "protected") return true
    if (doc.ownerAccountId === callerAccountId) return true
    if (store) {
      const grantKey = `${doc.scope}:${doc.scopeId}:agent_session:${doc.sessionId}:${callerAccountId}`
      const grants = store.entriesRaw("workload_gov.protected_grants")
      if (grants.some(([k]) => k === grantKey)) return true
    }
    return false
  }

  const requireVisibleSession = (
    scope: ActionScopeKind,
    scopeId: string,
    rawSessionId: unknown,
    callerAccountId: string
  ): Effect.Effect<StoredWorkspaceSessionDoc, ActionInvokeError> =>
    Effect.gen(function*() {
      const sessionId = typeof rawSessionId === "string" ? rawSessionId.trim() : ""
      if (!sessionId) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "invalid_input",
            message: "Field 'session_id' is required."
          })
        )
      }
      let doc = sessions.get(docKey(scope, scopeId, sessionId))
      if (!doc) {
        const existingConv = yield* Effect.option(
          sessionEventStore.getConversation(callerAccountId, sessionId)
        )
        if (Option.isSome(existingConv) && existingConv.value !== null) {
          const conv = existingConv.value
          const nowMs = Date.now()
          doc = {
            sessionId,
            scope,
            scopeId,
            title: conv.title || "Chat session",
            visibility: "workspace",
            ownerAccountId: callerAccountId,
            status: "idle",
            runtimeId: null,
            model: null,
            waitingRevision: 0,
            upNow: [],
            upNext: [],
            forkedFromSessionId: null,
            forkedAtReplySeq: null,
            forkDepth: 0,
            usdSpendMicros: 0,
            createdAtMs: conv.createdAtMs ?? nowMs,
            updatedAtMs: conv.updatedAtMs ?? nowMs
          }
          persistSession(doc)
        }
      }
      if (!doc || !isVisibleToCaller(doc, callerAccountId)) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 404,
            code: "resource_not_found",
            message: `Agent session '${sessionId}' not found.`
          })
        )
      }
      return doc
    })

  const toPublicSummary = (
    doc: StoredWorkspaceSessionDoc,
    redactedForViewOnly = false
  ): WorkspaceAgentSessionSummary | Record<string, unknown> => {
    if (redactedForViewOnly) {
      return {
        session_id: doc.sessionId,
        scope: doc.scope,
        scope_id: doc.scopeId,
        title: doc.title,
        visibility: doc.visibility,
        status: doc.status,
        redacted: true,
        created_at_ms: doc.createdAtMs,
        updated_at_ms: doc.updatedAtMs
      }
    }
    return {
      session_id: doc.sessionId,
      scope: doc.scope,
      scope_id: doc.scopeId,
      title: doc.title,
      visibility: doc.visibility,
      owner_account_id: doc.ownerAccountId,
      status: doc.status,
      runtime_id: doc.runtimeId,
      model: doc.model,
      waiting_revision: doc.waitingRevision,
      waiting_counts: {
        up_now: doc.upNow.length,
        up_next: doc.upNext.length
      },
      forked_from_session_id: doc.forkedFromSessionId,
      forked_at_reply_seq: doc.forkedAtReplySeq,
      fork_depth: doc.forkDepth,
      usd_spend_micros: doc.usdSpendMicros,
      created_at_ms: doc.createdAtMs,
      updated_at_ms: doc.updatedAtMs
    }
  }

  const createSessionAction = Effect.fn("WorkspaceSessionService.create")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const requestedId =
      typeof input["session_id"] === "string" ? input["session_id"].trim() : ""
    const sessionId = requestedId || `agses_${randomBytes(8).toString("hex")}`
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}$/.test(sessionId)) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "Invalid session_id format."
        })
      )
    }
    if (sessions.has(docKey(scope, scopeId, sessionId))) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 409,
          code: "already_exists",
          message: `Agent session '${sessionId}' already exists in ${scope}:${scopeId}.`
        })
      )
    }

    const title =
      typeof input["title"] === "string" && input["title"].trim().length > 0
        ? input["title"].trim().slice(0, 200)
        : "Workspace Agent Session"
    const visibility = input["visibility"] === "protected" ? "protected" : "workspace"
    const runtimeId =
      typeof input["runtime_id"] === "string" && input["runtime_id"].trim().length > 0
        ? input["runtime_id"].trim()
        : null
    const model =
      typeof input["model"] === "string" && input["model"].trim().length > 0
        ? input["model"].trim()
        : null

    yield* sessionEventStore
      .createConversation(caller.accountId, {
        id: sessionId,
        title,
        workspace: scopeId,
        sourceDevice: "cloud",
        ...(scope === "team" ? { teamId: scopeId } : {}),
        ...(scope === "project" ? { projectId: scopeId } : {})
      })
      .pipe(Effect.mapError(mapEventStoreErr))

    const nowMs = Date.now()
    const doc: StoredWorkspaceSessionDoc = {
      sessionId,
      scope,
      scopeId,
      title,
      visibility,
      ownerAccountId: caller.accountId,
      status: "idle",
      runtimeId,
      model,
      waitingRevision: 0,
      upNow: [],
      upNext: [],
      forkedFromSessionId: null,
      forkedAtReplySeq: null,
      forkDepth: 0,
      usdSpendMicros: 0,
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    }
    persistSession(doc)

    if (Array.isArray(input["system_tags"])) {
      const tags = input["system_tags"].filter(
        (t): t is string => typeof t === "string" && t.trim().length > 0
      )
      for (const tag of tags) {
        yield* actionInvoke.invoke({
          caller,
          request: {
            action: "openagents.tag.assign",
            scope,
            scope_id: scopeId,
            input: {
              tag: tag.trim(),
              targets: [{ resource_type: "agent_session", resource_id: sessionId }]
            },
            options: { version: 1 }
          }
        })
      }
    }

    return { session: toPublicSummary(doc) }
  })

  const listSessionsAction = Effect.fn("WorkspaceSessionService.list")(function*({
    caller,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const viewOnly =
      caller.maxEffect !== undefined && !effectSatisfies(caller.maxEffect, "read")
    const items = Array.from(sessions.values())
      .filter(
        (doc) =>
          doc.scope === scope &&
          doc.scopeId === scopeId &&
          isVisibleToCaller(doc, caller.accountId)
      )
      .sort((a, b) => a.createdAtMs - b.createdAtMs)
      .map((doc) => toPublicSummary(doc, viewOnly))
    return {
      sessions: items,
      count: items.length
    }
  })

  const getSessionAction = Effect.fn("WorkspaceSessionService.get")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const doc = yield* requireVisibleSession(
      scope,
      scopeId,
      input["session_id"] ?? input["resource_id"],
      caller.accountId
    )
    const events = yield* loadAllConversationEvents(
      sessionEventStore,
      doc.ownerAccountId,
      doc.sessionId,
      0,
      5_000
    ).pipe(Effect.mapError(mapEventStoreErr))
    return {
      session: toPublicSummary(doc),
      event_count: events.length,
      tags: actionInvoke.getResourceTags(scope, scopeId, "agent_session", doc.sessionId)
    }
  })

  const historySessionAction = Effect.fn("WorkspaceSessionService.history")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const doc = yield* requireVisibleSession(
      scope,
      scopeId,
      input["session_id"] ?? input["resource_id"],
      caller.accountId
    )
    const afterCursor =
      typeof input["cursor"] === "number" && Number.isFinite(input["cursor"])
        ? Math.max(0, Math.trunc(input["cursor"]))
        : typeof input["cursor"] === "string" && /^\d+$/.test(input["cursor"].trim())
          ? Number.parseInt(input["cursor"].trim(), 10)
          : 0
    const limit =
      typeof input["limit"] === "number" && Number.isFinite(input["limit"])
        ? Math.trunc(input["limit"])
        : 100
    const limitDecision = admitSessionHistoryLimit(limit)
    if (!limitDecision.ok) {
      return yield* Effect.fail(toInvokeErr(limitDecision))
    }

    const maxPageBytes =
      typeof input["max_page_bytes"] === "number" &&
      Number.isInteger(input["max_page_bytes"]) &&
      input["max_page_bytes"] >= 1024 &&
      input["max_page_bytes"] <= SESSION_HISTORY_PAGE_MAX_BYTES
        ? input["max_page_bytes"]
        : SESSION_HISTORY_PAGE_MAX_BYTES

    const allAfter = yield* loadAllConversationEvents(
      sessionEventStore,
      doc.ownerAccountId,
      doc.sessionId,
      afterCursor,
      10_000
    ).pipe(Effect.mapError(mapEventStoreErr))

    const page = paginateSessionHistoryEvents({
      allEventsAfterCursor: allAfter,
      limit,
      maxPageBytes,
      truncateOversizedSingleItem: (ev, cap) => {
        const overhead = 512
        const keepChars = Math.max(64, Math.floor((cap - overhead) / 2))
        return {
          ...ev,
          text: `${(ev.text ?? "").slice(0, keepChars)}...[truncated to fit 768 KiB page]`
        }
      }
    })

    return {
      session_id: doc.sessionId,
      events: page.items,
      next_cursor: page.next_cursor,
      has_more: page.has_more,
      byte_length: page.byte_length,
      max_page_bytes: maxPageBytes,
      omitted_updates: page.omitted_updates,
      oversized_item_truncated: page.oversized_item_truncated
    }
  })

  const sendSessionAction = Effect.fn("WorkspaceSessionService.send")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const doc = yield* requireVisibleSession(
      scope,
      scopeId,
      input["session_id"] ?? input["resource_id"],
      caller.accountId
    )
    const prompt =
      typeof input["prompt"] === "string"
        ? input["prompt"].trim()
        : typeof input["text"] === "string"
          ? input["text"].trim()
          : ""
    const msgBytes = utf8ByteLen(prompt)
    if (msgBytes < 1 || msgBytes > 65_536) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_message_size",
          message: "Session prompt must be between 1 and 65,536 UTF-8 bytes."
        })
      )
    }

    const dedupeKeyRaw =
      typeof input["message_idempotency_key"] === "string"
        ? input["message_idempotency_key"].trim()
        : ""
    if (dedupeKeyRaw) {
      const existingReceipt = idempotentSendReceipts.get(
        `${scope}:${scopeId}:${doc.sessionId}:${dedupeKeyRaw}`
      )
      if (existingReceipt) {
        return {
          session_id: doc.sessionId,
          ...existingReceipt,
          deduplicated: true
        }
      }
    }

    if (autonomousSubstrate) {
      const tier = autonomousSubstrate.getScopeCutoffTier(scope, scopeId)
      if (isHardCutoffDecision(tier)) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 402,
            code: "spend_cutoff_exceeded",
            message: `Scope ${scope}:${scopeId} is under active USD spend cutoff (${tier}).`,
            reason: tier
          })
        )
      }
    }

    const sessionTags = actionInvoke.getResourceTags(
      scope,
      scopeId,
      "agent_session",
      doc.sessionId
    )
    for (const tag of sessionTags) {
      const evalEnv = yield* actionInvoke
        .invoke({
          caller,
          request: {
            action: "openagents.guard.evaluate_cutoff",
            scope,
            scope_id: scopeId,
            input: { tag },
            options: { version: 1 }
          }
        })
        .pipe(
          Effect.catchTag("ActionInvokeError", (err) =>
            err.code === "resource_not_found" ? Effect.succeed(null) : Effect.fail(err)
          )
        )
      if (!evalEnv) continue
      const res = (evalEnv.result ?? {}) as Record<string, unknown>
      const decision = typeof res["decision"] === "string" ? res["decision"] : "allow"
      if (res["hard_cutoff"] === true || isHardCutoffDecision(decision as CutoffDecisionKind)) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 402,
            code: "spend_cutoff_exceeded",
            message: `Session tag '${tag}' is blocked by USD spend cutoff (${decision}).`,
            reason: decision
          })
        )
      }
    }

    if (creditLedger && creditLedger.enforceBalance) {
      const summary = yield* creditLedger.getAccountSummary(doc.ownerAccountId)
      if (summary.balanceUsdMicros <= 0) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 402,
            code: "insufficient_credit",
            message: "Available USD credit balance is $0.00; top up credits before starting a session turn."
          })
        )
      }
    }

    const modeRequested = input["mode"] === "steer" ? "steer" : "turn"
    const turnId = makeTurnId()
    const estimatedTurnMicros =
      typeof input["estimated_usd_micros"] === "number" &&
      Number.isFinite(input["estimated_usd_micros"]) &&
      input["estimated_usd_micros"] >= 0
        ? Math.trunc(input["estimated_usd_micros"])
        : 0

    if (modeRequested === "steer" && sessionHub && doc.status === "running") {
      const snap = yield* sessionHub
        .steer(
          doc.sessionId,
          { steer: prompt },
          { accountId: doc.ownerAccountId, label: caller.label }
        )
        .pipe(Effect.mapError(mapSessionHubErr))
      doc.status = snap.status
    } else {
      yield* sessionEventStore
        .appendEvent(doc.ownerAccountId, {
          conversation: doc.sessionId,
          turn: turnId,
          compute: "cloud",
          model: doc.model ?? "default",
          sourceDevice: "cloud",
          workspace: scopeId,
          event: {
            kind: "user_message",
            text: prompt
          }
        })
        .pipe(Effect.mapError(mapEventStoreErr))

      const syntheticReply =
        typeof input["synthetic_assistant_reply"] === "string"
          ? input["synthetic_assistant_reply"]
          : ""
      if (syntheticReply.length > 0) {
        yield* sessionEventStore
          .appendEvent(doc.ownerAccountId, {
            conversation: doc.sessionId,
            turn: turnId,
            compute: "cloud",
            model: doc.model ?? "default",
            sourceDevice: "cloud",
            workspace: scopeId,
            event: {
              kind: "completed",
              text: syntheticReply,
              stopReason: "finished"
            }
          })
          .pipe(Effect.mapError(mapEventStoreErr))
        doc.status = "idle"
      } else {
        doc.status = "running"
      }
    }

    const nowMs = Date.now()
    doc.usdSpendMicros += estimatedTurnMicros
    doc.updatedAtMs = nowMs
    persistSession(doc)

    if (estimatedTurnMicros > 0 && sessionTags.length > 0) {
      for (const tag of sessionTags) {
        yield* actionInvoke
          .invoke({
            caller,
            request: {
              action: "openagents.billing.record_tag_usage",
              scope,
              scope_id: scopeId,
              input: {
                tag,
                amount_usd_micros: estimatedTurnMicros,
                reason: `agent_session.send:${doc.sessionId}`
              },
              options: { version: 1 }
            }
          })
          .pipe(Effect.ignore)
      }
    }

    const mode: "turn_started" | "steered" =
      modeRequested === "steer" ? "steered" : "turn_started"
    const receipt = {
      turn_id: turnId,
      mode,
      status: doc.status,
      created_at_ms: nowMs
    }
    if (dedupeKeyRaw) {
      idempotentSendReceipts.set(
        `${scope}:${scopeId}:${doc.sessionId}:${dedupeKeyRaw}`,
        receipt
      )
    }

    return {
      session_id: doc.sessionId,
      ...receipt,
      deduplicated: false
    }
  })

  const forkSessionAction = Effect.fn("WorkspaceSessionService.fork")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const parent = yield* requireVisibleSession(
      scope,
      scopeId,
      input["session_id"] ?? input["resource_id"],
      caller.accountId
    )
    const allEvents = yield* loadAllConversationEvents(
      sessionEventStore,
      parent.ownerAccountId,
      parent.sessionId,
      0,
      10_000
    ).pipe(Effect.mapError(mapEventStoreErr))

    const replySeq =
      typeof input["reply_seq"] === "number" && Number.isFinite(input["reply_seq"])
        ? Math.trunc(input["reply_seq"])
        : allEvents.length
    const turnId = typeof input["turn_id"] === "string" ? input["turn_id"].trim() : ""
    const messageId =
      typeof input["message_id"] === "string" ? input["message_id"].trim() : ""

    const forkDecision = admitSessionFork({
      replySeq,
      currentEventCount: allEvents.length,
      parentForkDepth: parent.forkDepth
    })
    if (!forkDecision.ok) {
      return yield* Effect.fail(toInvokeErr(forkDecision))
    }

    const childSessionId =
      typeof input["new_session_id"] === "string" && input["new_session_id"].trim().length > 0
        ? input["new_session_id"].trim()
        : `agses_${randomBytes(8).toString("hex")}`
    if (sessions.has(docKey(scope, scopeId, childSessionId))) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 409,
          code: "already_exists",
          message: `Session '${childSessionId}' already exists.`
        })
      )
    }

    const childTitle =
      typeof input["title"] === "string" && input["title"].trim().length > 0
        ? input["title"].trim().slice(0, 200)
        : `${parent.title} (fork@${replySeq})`

    const forked = yield* sessionEventStore
      .forkConversation(parent.ownerAccountId, parent.sessionId, {
        newConversationId: childSessionId,
        title: childTitle,
        ...(input["reply_seq"] !== undefined
          ? { replySeq }
          : turnId
            ? { turnId }
            : messageId
              ? { messageId }
              : { replySeq })
      })
      .pipe(Effect.mapError(mapEventStoreErr))

    const nowMs = Date.now()
    const childVisibility =
      input["visibility"] === "protected" || parent.visibility === "protected"
        ? "protected"
        : "workspace"
    const childDoc: StoredWorkspaceSessionDoc = {
      sessionId: forked.conversation.id,
      scope,
      scopeId,
      title: childTitle,
      visibility: childVisibility,
      ownerAccountId: caller.accountId,
      status: "idle",
      runtimeId: parent.runtimeId,
      model: parent.model,
      waitingRevision: 0,
      upNow: [],
      upNext: [],
      forkedFromSessionId: parent.sessionId,
      forkedAtReplySeq: forked.copiedEvents,
      forkDepth: parent.forkDepth + 1,
      usdSpendMicros: 0,
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    }
    persistSession(childDoc)

    return {
      session: toPublicSummary(childDoc),
      copied_events: forked.copiedEvents,
      copied_turns: forked.copiedTurns,
      parent_session_id: parent.sessionId,
      reply_seq: forked.copiedEvents,
      fork_depth: childDoc.forkDepth
    }
  })

  const waitingListAction = Effect.fn("WorkspaceSessionService.waiting_list")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const doc = yield* requireVisibleSession(
      scope,
      scopeId,
      input["session_id"] ?? input["resource_id"],
      caller.accountId
    )
    return {
      session_id: doc.sessionId,
      waiting_revision: doc.waitingRevision,
      up_now: [...doc.upNow],
      up_next: [...doc.upNext]
    }
  })

  const waitingEnqueueAction = Effect.fn("WorkspaceSessionService.waiting_enqueue")(
    function*({
      caller,
      input,
      scope,
      scopeId
    }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
      const doc = yield* requireVisibleSession(
        scope,
        scopeId,
        input["session_id"] ?? input["resource_id"],
        caller.accountId
      )
      const laneRaw =
        typeof input["lane"] === "string" ? input["lane"].trim() : "up_next"
      const text = typeof input["text"] === "string" ? input["text"].trim() : ""
      const expectedRev =
        input["expected_waiting_revision"] !== undefined
          ? typeof input["expected_waiting_revision"] === "number"
            ? input["expected_waiting_revision"]
            : -1
          : undefined

      const decision = admitSessionWaitingEnqueue({
        expectedRevision: expectedRev,
        currentRevision: doc.waitingRevision,
        lane: laneRaw,
        totalQueued: doc.upNow.length + doc.upNext.length,
        messageBytes: utf8ByteLen(text)
      })
      if (!decision.ok) {
        return yield* Effect.fail(toInvokeErr(decision, doc.waitingRevision))
      }

      const lane: SessionWaitingLane = laneRaw === "up_now" ? "up_now" : "up_next"
      const nowMs = Date.now()
      const item: SessionWaitingItem = {
        item_id: `wait_${randomBytes(6).toString("hex")}`,
        lane,
        text,
        ...(typeof input["model"] === "string" && input["model"].trim()
          ? { model: input["model"].trim() }
          : {}),
        ...(typeof input["runtime_id"] === "string" && input["runtime_id"].trim()
          ? { runtime_id: input["runtime_id"].trim() }
          : {}),
        author_account_id: caller.accountId,
        created_at_ms: nowMs,
        updated_at_ms: nowMs
      }

      if (lane === "up_now") {
        doc.upNow = [...doc.upNow, item]
      } else {
        doc.upNext = [...doc.upNext, item]
      }
      doc.waitingRevision += 1
      doc.updatedAtMs = nowMs
      persistSession(doc)

      return {
        session_id: doc.sessionId,
        item,
        waiting_revision: doc.waitingRevision,
        up_now: [...doc.upNow],
        up_next: [...doc.upNext]
      }
    }
  )

  const waitingMoveAction = Effect.fn("WorkspaceSessionService.waiting_move")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const doc = yield* requireVisibleSession(
      scope,
      scopeId,
      input["session_id"] ?? input["resource_id"],
      caller.accountId
    )
    const itemId = typeof input["item_id"] === "string" ? input["item_id"].trim() : ""
    if (!itemId) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "Field 'item_id' is required."
        })
      )
    }
    const expectedRev =
      typeof input["expected_waiting_revision"] === "number"
        ? input["expected_waiting_revision"]
        : -1
    const targetLaneRaw =
      typeof input["target_lane"] === "string" ? input["target_lane"].trim() : ""

    const upNowIdx = doc.upNow.findIndex((i) => i.item_id === itemId)
    const upNextIdx = doc.upNext.findIndex((i) => i.item_id === itemId)
    if (upNowIdx < 0 && upNextIdx < 0) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 404,
          code: "item_not_found",
          message: `Waiting queue item '${itemId}' not found.`
        })
      )
    }

    const existingItem = upNowIdx >= 0 ? doc.upNow[upNowIdx]! : doc.upNext[upNextIdx]!
    const nextUpNow =
      upNowIdx >= 0 ? doc.upNow.filter((_, idx) => idx !== upNowIdx) : [...doc.upNow]
    const nextUpNext =
      upNextIdx >= 0 ? doc.upNext.filter((_, idx) => idx !== upNextIdx) : [...doc.upNext]

    const targetLaneLenAfterRemove =
      targetLaneRaw === "up_now"
        ? nextUpNow.length
        : targetLaneRaw === "up_next"
          ? nextUpNext.length
          : 0
    const targetIndex =
      typeof input["target_index"] === "number"
        ? input["target_index"]
        : targetLaneLenAfterRemove

    const decision = admitSessionWaitingMove({
      expectedRevision: expectedRev,
      currentRevision: doc.waitingRevision,
      targetLane: targetLaneRaw,
      targetIndex,
      targetLaneLenAfterRemove
    })
    if (!decision.ok) {
      return yield* Effect.fail(toInvokeErr(decision, doc.waitingRevision))
    }

    const targetLane: SessionWaitingLane =
      targetLaneRaw === "up_now" ? "up_now" : "up_next"
    const nowMs = Date.now()
    const movedItem: SessionWaitingItem = {
      ...existingItem,
      lane: targetLane,
      updated_at_ms: nowMs
    }

    if (targetLane === "up_now") {
      nextUpNow.splice(targetIndex, 0, movedItem)
    } else {
      nextUpNext.splice(targetIndex, 0, movedItem)
    }
    doc.upNow = nextUpNow
    doc.upNext = nextUpNext
    doc.waitingRevision += 1
    doc.updatedAtMs = nowMs
    persistSession(doc)

    return {
      session_id: doc.sessionId,
      item: movedItem,
      waiting_revision: doc.waitingRevision,
      up_now: [...doc.upNow],
      up_next: [...doc.upNext]
    }
  })

  const waitingRemoveAction = Effect.fn("WorkspaceSessionService.waiting_remove")(
    function*({
      caller,
      input,
      scope,
      scopeId
    }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
      const doc = yield* requireVisibleSession(
        scope,
        scopeId,
        input["session_id"] ?? input["resource_id"],
        caller.accountId
      )
      const itemId = typeof input["item_id"] === "string" ? input["item_id"].trim() : ""
      if (!itemId) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "invalid_input",
            message: "Field 'item_id' is required."
          })
        )
      }
      const expectedRev =
        typeof input["expected_waiting_revision"] === "number"
          ? input["expected_waiting_revision"]
          : -1
      const cas = admitSessionWaitingCas({
        expectedRevision: expectedRev,
        currentRevision: doc.waitingRevision
      })
      if (!cas.ok) {
        return yield* Effect.fail(toInvokeErr(cas, doc.waitingRevision))
      }

      const upNowIdx = doc.upNow.findIndex((i) => i.item_id === itemId)
      const upNextIdx = doc.upNext.findIndex((i) => i.item_id === itemId)
      if (upNowIdx < 0 && upNextIdx < 0) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 404,
            code: "item_not_found",
            message: `Waiting queue item '${itemId}' not found.`
          })
        )
      }

      const removed = upNowIdx >= 0 ? doc.upNow[upNowIdx]! : doc.upNext[upNextIdx]!
      if (upNowIdx >= 0) {
        doc.upNow = doc.upNow.filter((_, idx) => idx !== upNowIdx)
      } else {
        doc.upNext = doc.upNext.filter((_, idx) => idx !== upNextIdx)
      }
      doc.waitingRevision += 1
      doc.updatedAtMs = Date.now()
      persistSession(doc)

      return {
        session_id: doc.sessionId,
        removed,
        waiting_revision: doc.waitingRevision,
        up_now: [...doc.upNow],
        up_next: [...doc.upNext]
      }
    }
  )

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    {
      name: "openagents.agent_session.create",
      version: 1,
      description:
        "Create a workspace-scoped cloud agent session with optional protected holdout visibility and system tags.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(),
      invoke: createSessionAction
    },
    {
      name: "openagents.agent_session.list",
      version: 1,
      description:
        "List workspace agent sessions with view/read row redaction and protected holdout filtering.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: listSessionsAction
    },
    {
      name: "openagents.agent_session.get",
      version: 1,
      description:
        "Inspect hydrated metadata, waiting queue revision, fork lineage, and USD spend for an agent session.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["session_id"]),
      invoke: getSessionAction
    },
    {
      name: "openagents.agent_session.history",
      version: 1,
      description:
        "Paginate agent session history bounded to <= 768 KiB per page with exact omitted_updates accounting.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["session_id"]),
      invoke: historySessionAction
    },
    {
      name: "openagents.agent_session.send",
      version: 1,
      description:
        "Dispatch an idempotent turn or live steer instruction to an agent session with USD credit and spend-cutoff preflight.",
      effect: "use",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["session_id", "prompt"]),
      invoke: sendSessionAction
    },
    {
      name: "openagents.agent_session.fork",
      version: 1,
      description:
        "Branch an agent session cleanly at an exact reply_seq (or turn_id/message_id) up to depth 64 without mutating parent turns.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["session_id"]),
      invoke: forkSessionAction
    },
    {
      name: "openagents.agent_session.waiting_list",
      version: 1,
      description:
        "Read the two-lane waiting queue (up_now and up_next) and current CAS waiting_revision for an agent session.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["session_id"]),
      invoke: waitingListAction
    },
    {
      name: "openagents.agent_session.waiting_enqueue",
      version: 1,
      description:
        "Enqueue a message into up_now or up_next with optional expected_waiting_revision CAS fencing.",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["session_id", "text"]),
      invoke: waitingEnqueueAction
    },
    {
      name: "openagents.agent_session.waiting_move",
      version: 1,
      description:
        "Move or reorder a waiting queue item across up_now/up_next fenced by expected_waiting_revision (409 revision_conflict on mismatch).",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema([
        "session_id",
        "item_id",
        "target_lane",
        "expected_waiting_revision"
      ]),
      invoke: waitingMoveAction
    },
    {
      name: "openagents.agent_session.waiting_remove",
      version: 1,
      description:
        "Remove a waiting queue item fenced by expected_waiting_revision (409 revision_conflict on stale revision).",
      effect: "write",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["session_id", "item_id", "expected_waiting_revision"]),
      invoke: waitingRemoveAction
    }
  ]

  actionInvoke.registerActions(specs)

  return {
    getSessionDocSync: (scope, scopeId, sessionId) =>
      sessions.get(docKey(scope, scopeId, sessionId))
  }
}

export class WorkspaceSessionService extends Context.Service<
  WorkspaceSessionService,
  WorkspaceSessionServiceApi
>()("openagents/server/WorkspaceSessionService") {
  static readonly makeMemory = makeWorkspaceSessionServiceImpl

  static readonly layerFromEnv = Layer.effect(
    WorkspaceSessionService,
    Effect.gen(function*() {
      const actionInvoke = yield* ActionInvokeService
      const sessionEventStore = yield* SessionEventStore
      const sessionHub = yield* Effect.serviceOption(SessionHub)
      const autonomousSubstrate = yield* Effect.serviceOption(AutonomousSubstrateService)
      const creditLedger = yield* Effect.serviceOption(CreditLedgerService)
      return makeWorkspaceSessionServiceImpl({
        actionInvoke,
        sessionEventStore,
        ...(sessionHub._tag === "Some" ? { sessionHub: sessionHub.value } : {}),
        ...(autonomousSubstrate._tag === "Some"
          ? { autonomousSubstrate: autonomousSubstrate.value }
          : {}),
        ...(creditLedger._tag === "Some" ? { creditLedger: creditLedger.value } : {})
      })
    })
  )
}
