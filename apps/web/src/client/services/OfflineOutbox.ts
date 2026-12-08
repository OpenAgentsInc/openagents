import { Context, Effect, Layer, ManagedRuntime, PubSub, Schema, Semaphore, Stream } from "effect"
import { EnvironmentRepo } from "@openagentsinc/shared/environments.ts"
import {
  type ProjectThreadSummary,
  ThreadTriageState
} from "@openagentsinc/shared/teams-projects.ts"
import {
  ContextChipRecord,
  FileAttachmentRef,
  ImageAttachment
} from "@openagentsinc/shared/wire.ts"
import {
  LocalCache,
  type LocalCacheApi,
  type PersistedDraftRecord,
  type PersistedOutboxRecord
} from "./LocalCache.ts"
import { isMobileHost, subscribeMobileEvents } from "./MobileBridge.ts"
import { webLocalCrypto } from "./WebLocalCrypto.ts"

export const OutboxEntryStatus = Schema.Literals(["pending", "syncing", "failed"])
export type OutboxEntryStatus = typeof OutboxEntryStatus.Type

export const OutboxSendMessagePayload = Schema.Struct({
  sessionId: Schema.String,
  task: Schema.String,
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
  contextChips: Schema.optional(Schema.Array(ContextChipRecord)),
  model: Schema.String,
  effort: Schema.String,
  gated: Schema.Boolean,
  mode: Schema.optional(Schema.String),
  environmentId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  repos: Schema.optional(Schema.Array(EnvironmentRepo)),
  setupCommand: Schema.optional(Schema.String)
})
export type OutboxSendMessagePayload = typeof OutboxSendMessagePayload.Type

export const OutboxSteerMessagePayload = Schema.Struct({
  sessionId: Schema.String,
  steer: Schema.String,
  turn: Schema.Number
})
export type OutboxSteerMessagePayload = typeof OutboxSteerMessagePayload.Type

export const OutboxApprovalReplyPayload = Schema.Struct({
  sessionId: Schema.String,
  ticket: Schema.Number,
  answer: Schema.Boolean,
  why: Schema.optional(Schema.String),
  option: Schema.optional(Schema.String)
})
export type OutboxApprovalReplyPayload = typeof OutboxApprovalReplyPayload.Type

export const OutboxTriageAction = Schema.Literals([
  "settle",
  "snooze",
  "unsnooze",
  "update_state",
  "quick_answer"
])
export type OutboxTriageAction = typeof OutboxTriageAction.Type

export const OutboxTriageMutationPayload = Schema.Struct({
  projectId: Schema.String,
  threadId: Schema.String,
  action: OutboxTriageAction,
  triageState: Schema.optional(ThreadTriageState),
  triageSummary: Schema.optional(Schema.String),
  unread: Schema.optional(Schema.Boolean),
  snoozedUntilMs: Schema.optional(Schema.NullOr(Schema.Number)),
  settledAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  answer: Schema.optional(Schema.String),
  seenUpdatedAtMs: Schema.optional(Schema.Number)
})
export type OutboxTriageMutationPayload = typeof OutboxTriageMutationPayload.Type

export type OutboxEntry =
  | (Omit<PersistedOutboxRecord, "kind" | "payload"> & {
      readonly kind: "send_message"
      readonly payload: OutboxSendMessagePayload
    })
  | (Omit<PersistedOutboxRecord, "kind" | "payload"> & {
      readonly kind: "steer_message"
      readonly payload: OutboxSteerMessagePayload
    })
  | (Omit<PersistedOutboxRecord, "kind" | "payload"> & {
      readonly kind: "approval_reply"
      readonly payload: OutboxApprovalReplyPayload
    })
  | (Omit<PersistedOutboxRecord, "kind" | "payload"> & {
      readonly kind: "triage_mutation"
      readonly payload: OutboxTriageMutationPayload
    })

export const OutboxEntrySummary = Schema.Struct({
  id: Schema.String,
  idempotencyKey: Schema.String,
  scopeKey: Schema.String,
  kind: Schema.Literals([
    "send_message",
    "steer_message",
    "approval_reply",
    "triage_mutation"
  ]),
  sessionId: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
  label: Schema.String,
  status: OutboxEntryStatus,
  attempts: Schema.Number,
  lastError: Schema.NullOr(Schema.String),
  createdAtMs: Schema.Number
})
export type OutboxEntrySummary = typeof OutboxEntrySummary.Type

export interface OutboxSnapshot {
  readonly accountId: string
  readonly online: boolean
  readonly offlineForced?: boolean | undefined
  readonly syncing: boolean
  readonly entries: ReadonlyArray<OutboxEntry>
  readonly summaries: ReadonlyArray<OutboxEntrySummary>
  readonly pendingCount: number
  readonly failedCount: number
}

export interface OutboxFlushResult {
  readonly flushed: number
  readonly remaining: number
  readonly failed: number
  readonly skippedOffline: boolean
}

export interface OfflineOutboxOptions {
  readonly cache: LocalCacheApi
  readonly defaultAccountId?: string | undefined
  readonly fetchImpl?: typeof globalThis.fetch | undefined
  readonly isOnline?: (() => boolean) | undefined
  readonly now?: (() => number) | undefined
  readonly randomId?: (() => string) | undefined
}

const DEFAULT_OUTBOX_ACCOUNT_ID = "local"
const RETRY_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const

const defaultUuid = (): string => {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID === "function"
  ) {
    return globalThis.crypto.randomUUID()
  }
  return `ob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

const defaultIsOnline = (): boolean => {
  if (typeof navigator !== "undefined" && typeof navigator.onLine === "boolean") {
    return navigator.onLine
  }
  return true
}

export const isLikelyOfflineTransportError = (err: unknown): boolean => {
  if (!defaultIsOnline()) return true
  if (err instanceof TypeError) return true
  const msg = err instanceof Error ? err.message : String(err)
  return /failed to fetch|networkerror|network request failed|load failed|offline|mobilebridge unavailable|mobilebridge timeout|econnrefused|enotfound|enetunreach|err_internet_disconnected/i.test(
    msg
  )
}

export const isTransientOutboxHttpStatus = (status: number): boolean =>
  status === 408 || status === 429 || status === 502 || status === 503 || status === 504

const summarizeEntry = (entry: OutboxEntry): OutboxEntrySummary => {
  switch (entry.kind) {
    case "send_message": {
      const attCount = entry.payload.attachments?.length ?? 0
      const base = entry.payload.task.trim()
      const label =
        base.length > 0
          ? base.slice(0, 80)
          : attCount > 0
            ? `${attCount} draft attachment${attCount === 1 ? "" : "s"}`
            : "Queued message"
      return {
        id: entry.id,
        idempotencyKey: entry.idempotencyKey,
        scopeKey: entry.scopeKey,
        kind: entry.kind,
        sessionId: entry.payload.sessionId,
        projectId: entry.payload.projectId ?? null,
        threadId: entry.payload.projectId ? entry.payload.sessionId : null,
        label,
        status: entry.status,
        attempts: entry.attempts,
        lastError: entry.lastError,
        createdAtMs: entry.createdAtMs
      }
    }
    case "steer_message":
      return {
        id: entry.id,
        idempotencyKey: entry.idempotencyKey,
        scopeKey: entry.scopeKey,
        kind: entry.kind,
        sessionId: entry.payload.sessionId,
        projectId: null,
        threadId: null,
        label: `Steer: ${entry.payload.steer.trim().slice(0, 72)}`,
        status: entry.status,
        attempts: entry.attempts,
        lastError: entry.lastError,
        createdAtMs: entry.createdAtMs
      }
    case "approval_reply":
      return {
        id: entry.id,
        idempotencyKey: entry.idempotencyKey,
        scopeKey: entry.scopeKey,
        kind: entry.kind,
        sessionId: entry.payload.sessionId,
        projectId: null,
        threadId: null,
        label: entry.payload.option
          ? `Approval #${entry.payload.ticket}: ${entry.payload.option}`
          : entry.payload.answer
            ? `Approve #${entry.payload.ticket}`
            : `Deny #${entry.payload.ticket}`,
        status: entry.status,
        attempts: entry.attempts,
        lastError: entry.lastError,
        createdAtMs: entry.createdAtMs
      }
    case "triage_mutation": {
      const label =
        entry.payload.action === "settle"
          ? "Settle thread"
          : entry.payload.action === "snooze"
            ? "Snooze thread"
            : entry.payload.action === "unsnooze"
              ? "Unsnooze thread"
              : entry.payload.action === "quick_answer"
                ? `Reply: ${(entry.payload.answer ?? "").slice(0, 64)}`
                : `Update thread (${entry.payload.triageState ?? "triage"})`
      return {
        id: entry.id,
        idempotencyKey: entry.idempotencyKey,
        scopeKey: entry.scopeKey,
        kind: entry.kind,
        sessionId: entry.payload.threadId,
        projectId: entry.payload.projectId,
        threadId: entry.payload.threadId,
        label,
        status: entry.status,
        attempts: entry.attempts,
        lastError: entry.lastError,
        createdAtMs: entry.createdAtMs
      }
    }
  }
}

const isPersistedEntryValid = (rec: PersistedOutboxRecord): rec is OutboxEntry =>
  typeof rec.id === "string" &&
  rec.id.length > 0 &&
  typeof rec.idempotencyKey === "string" &&
  rec.idempotencyKey.length > 0 &&
  (rec.kind === "send_message" ||
    rec.kind === "steer_message" ||
    rec.kind === "approval_reply" ||
    rec.kind === "triage_mutation") &&
  rec.payload !== null &&
  typeof rec.payload === "object"

/**
 * Applies queued offline triage mutations (settle, snooze, unsnooze, state updates)
 * optimistically on top of server thread summaries so mobile/web UI reflects the user's
 * offline triage decisions immediately until reconnect flush completes.
 */
export const applyOutboxTriageOverlay = (
  threads: ReadonlyArray<ProjectThreadSummary>,
  entries: ReadonlyArray<OutboxEntry>
): ReadonlyArray<ProjectThreadSummary> => {
  const triageByThread = new Map<string, OutboxTriageMutationPayload>()
  for (const entry of entries) {
    if (entry.kind === "triage_mutation" && entry.status !== "failed") {
      triageByThread.set(
        `${entry.payload.projectId}:${entry.payload.threadId}`,
        entry.payload
      )
    }
  }
  if (triageByThread.size === 0) return threads

  return threads.map((thread) => {
    const queued = triageByThread.get(`${thread.projectId}:${thread.conversationId}`)
    if (!queued) return thread
    if (queued.action === "settle") {
      return {
        ...thread,
        triageState: "resolved",
        unread: false,
        settledAtMs: queued.settledAtMs ?? Date.now()
      }
    }
    if (queued.action === "snooze") {
      return {
        ...thread,
        ...(queued.triageState !== undefined ? { triageState: queued.triageState } : {}),
        snoozedUntilMs: queued.snoozedUntilMs ?? null
      }
    }
    if (queued.action === "unsnooze") {
      return {
        ...thread,
        snoozedUntilMs: null
      }
    }
    if (queued.action === "quick_answer") {
      return {
        ...thread,
        triageState: "working",
        blockedQuestion: null,
        unread: false
      }
    }
    return {
      ...thread,
      ...(queued.triageState !== undefined ? { triageState: queued.triageState } : {}),
      ...(queued.triageSummary !== undefined ? { triageSummary: queued.triageSummary } : {}),
      ...(queued.unread !== undefined ? { unread: queued.unread } : {}),
      ...(queued.snoozedUntilMs !== undefined ? { snoozedUntilMs: queued.snoozedUntilMs } : {}),
      ...(queued.settledAtMs !== undefined ? { settledAtMs: queued.settledAtMs } : {})
    }
  })
}

export interface OfflineOutboxEffectApi {
  readonly load: (accountId?: string) => Effect.Effect<OutboxSnapshot>
  readonly setAccountId: (accountId: string) => Effect.Effect<OutboxSnapshot>
  readonly flush: (opts?: { readonly forceRetry?: boolean | undefined }) => Effect.Effect<OutboxFlushResult>
  readonly enqueueMessage: (
    payload: OutboxSendMessagePayload,
    opts?: { readonly idempotencyKey?: string | undefined }
  ) => Effect.Effect<OutboxEntry>
  readonly enqueueSteer: (
    payload: OutboxSteerMessagePayload,
    opts?: { readonly idempotencyKey?: string | undefined }
  ) => Effect.Effect<OutboxEntry>
  readonly enqueueApprovalReply: (
    payload: OutboxApprovalReplyPayload,
    opts?: { readonly idempotencyKey?: string | undefined }
  ) => Effect.Effect<OutboxEntry>
  readonly enqueueTriageMutation: (
    payload: OutboxTriageMutationPayload,
    opts?: { readonly idempotencyKey?: string | undefined }
  ) => Effect.Effect<OutboxEntry | null>
  readonly retryEntry: (id: string) => Effect.Effect<OutboxFlushResult>
  readonly discardEntry: (id: string) => Effect.Effect<boolean>
  readonly saveDraft: (
    sessionId: string,
    draft: { readonly text: string; readonly attachments?: ReadonlyArray<ImageAttachment> | undefined }
  ) => Effect.Effect<void>
  readonly loadDraft: (sessionId: string) => Effect.Effect<PersistedDraftRecord | null>
  readonly clearDraft: (sessionId: string) => Effect.Effect<void>
  readonly clearAccountOutbox: (accountId?: string) => Effect.Effect<void>
  readonly snapshots: Stream.Stream<OutboxSnapshot>
}

export interface OfflineOutboxApi {
  readonly getAccountId: () => string
  readonly setAccountId: (accountId: string) => Promise<OutboxSnapshot>
  readonly getSnapshot: () => OutboxSnapshot
  readonly subscribe: (listener: (snapshot: OutboxSnapshot) => void) => () => void
  readonly load: (accountId?: string) => Promise<OutboxSnapshot>
  readonly setOnline: (online: boolean) => Promise<void>
  readonly setOfflineForced: (forced: boolean) => Promise<void>
  readonly isOfflineForced: () => boolean
  readonly enqueueMessage: (
    payload: OutboxSendMessagePayload,
    opts?: { readonly idempotencyKey?: string | undefined }
  ) => Promise<OutboxEntry>
  readonly enqueueSteer: (
    payload: OutboxSteerMessagePayload,
    opts?: { readonly idempotencyKey?: string | undefined }
  ) => Promise<OutboxEntry>
  readonly enqueueApprovalReply: (
    payload: OutboxApprovalReplyPayload,
    opts?: { readonly idempotencyKey?: string | undefined }
  ) => Promise<OutboxEntry>
  readonly enqueueTriageMutation: (
    payload: OutboxTriageMutationPayload,
    opts?: { readonly idempotencyKey?: string | undefined }
  ) => Promise<OutboxEntry | null>
  readonly retryEntry: (id: string) => Promise<OutboxFlushResult>
  readonly discardEntry: (id: string) => Promise<boolean>
  readonly flush: (opts?: { readonly forceRetry?: boolean | undefined }) => Promise<OutboxFlushResult>
  readonly saveDraft: (
    sessionId: string,
    draft: { readonly text: string; readonly attachments?: ReadonlyArray<ImageAttachment> | undefined }
  ) => Promise<void>
  readonly loadDraft: (sessionId: string) => Promise<PersistedDraftRecord | null>
  readonly clearDraft: (sessionId: string) => Promise<void>
  readonly clearAccountOutbox: (accountId?: string) => Promise<void>
  readonly installLifecycleListeners: () => () => void
  readonly effect: OfflineOutboxEffectApi
  readonly dispose: () => Promise<void>
}

export const createOfflineOutbox = (options: OfflineOutboxOptions): OfflineOutboxApi => {
  const fetchFn = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const readOnline = options.isOnline ?? defaultIsOnline
  const nowFn = options.now ?? (() => Date.now())
  const uuidFn = options.randomId ?? defaultUuid
  const runtime = ManagedRuntime.make(Layer.empty)
  const mutationSemaphore = runtime.runSync(Semaphore.make(1))
  const snapshotPubSub = runtime.runSync(PubSub.sliding<OutboxSnapshot>(64))

  let activeAccountId = options.defaultAccountId?.trim() || DEFAULT_OUTBOX_ACCOUNT_ID
  let online = readOnline()
  let offlineForced = false
  let syncing = false
  let nextSeq = 0
  let entries: Array<OutboxEntry> = []
  let loadedAccount: string | null = null
  let activeFlushPromise: Promise<OutboxFlushResult> | null = null
  const listeners = new Set<(snapshot: OutboxSnapshot) => void>()

  const serializeEffect = <A>(task: Effect.Effect<A>): Effect.Effect<A> =>
    mutationSemaphore.withPermits(1)(task)

  const buildSnapshot = (): OutboxSnapshot => {
    const ordered = [...entries].sort((a, b) =>
      a.sequence !== b.sequence ? a.sequence - b.sequence : a.createdAtMs - b.createdAtMs
    )
    let pendingCount = 0
    let failedCount = 0
    for (const item of ordered) {
      if (item.status === "failed") failedCount += 1
      else pendingCount += 1
    }
    return {
      accountId: activeAccountId,
      online: online && !offlineForced,
      offlineForced,
      syncing,
      entries: ordered,
      summaries: ordered.map(summarizeEntry),
      pendingCount,
      failedCount
    }
  }

  const emit = (): void => {
    const snap = buildSnapshot()
    PubSub.publishUnsafe(snapshotPubSub, snap)
    for (const listener of listeners) {
      try {
        listener(snap)
      } catch {
        // isolate UI subscriber failures
      }
    }
  }

  const loadUnlockedEffect = (accountId: string): Effect.Effect<void> =>
    Effect.gen(function*() {
      yield* Effect.promise(() =>
        webLocalCrypto.ensureInitializedFromNativeBridge().catch(() => false)
      )
      const persisted = yield* options.cache.listOutboxItems(accountId)
      const valid = persisted.filter(isPersistedEntryValid).map((item) =>
        // Any entry previously stuck in "syncing" prior to an app crash/reload reverts to "pending"
        item.status === "syncing" ? ({ ...item, status: "pending" } as OutboxEntry) : item
      )
      let maxSeq = nextSeq
      for (const item of valid) {
        if (item.sequence > maxSeq) maxSeq = item.sequence
      }
      nextSeq = maxSeq
      entries = valid
      loadedAccount = accountId
    })

  const ensureLoadedUnlockedEffect = (): Effect.Effect<void> =>
    Effect.gen(function*() {
      if (loadedAccount !== activeAccountId) {
        yield* loadUnlockedEffect(activeAccountId)
      }
    })

  const persistEntryUnlockedEffect = (entry: OutboxEntry): Effect.Effect<void> =>
    options.cache.putOutboxItem(activeAccountId, entry as unknown as PersistedOutboxRecord)

  const deleteEntryUnlockedEffect = (entryId: string): Effect.Effect<void> =>
    options.cache.deleteOutboxItem(activeAccountId, entryId)

  const deliverEntry = async (
    entry: OutboxEntry
  ): Promise<
    | { readonly outcome: "ok" }
    | { readonly outcome: "transient"; readonly message: string }
    | { readonly outcome: "permanent"; readonly message: string }
  > => {
    let url = ""
    let method: "POST" | "PATCH" = "POST"
    let body: Record<string, unknown> = {}

    if (entry.kind === "send_message") {
      const p = entry.payload
      url = `/api/sessions/${encodeURIComponent(p.sessionId)}/turn`
      method = "POST"
      body = {
        task: p.task,
        ...(p.attachments && p.attachments.length > 0 ? { attachments: p.attachments } : {}),
        ...(p.fileAttachments && p.fileAttachments.length > 0
          ? { fileAttachments: p.fileAttachments }
          : {}),
        ...(p.contextChips && p.contextChips.length > 0
          ? { contextChips: p.contextChips }
          : {}),
        model: p.model,
        effort: p.effort,
        gated: p.gated,
        ...(p.mode ? { mode: p.mode } : {}),
        ...(p.environmentId ? { environmentId: p.environmentId } : {}),
        ...(p.teamId ? { teamId: p.teamId } : {}),
        ...(p.projectId ? { projectId: p.projectId } : {}),
        ...(p.repos ? { repos: p.repos } : {}),
        ...(p.setupCommand ? { setupCommand: p.setupCommand } : {})
      }
    } else if (entry.kind === "steer_message") {
      const p = entry.payload
      url = `/api/sessions/${encodeURIComponent(p.sessionId)}/steer`
      method = "POST"
      body = { steer: p.steer, turn: p.turn }
    } else if (entry.kind === "approval_reply") {
      const p = entry.payload
      url = `/api/sessions/${encodeURIComponent(p.sessionId)}/approve`
      method = "POST"
      body = {
        ticket: p.ticket,
        answer: p.answer,
        ...(p.why !== undefined ? { why: p.why } : {}),
        ...(p.option !== undefined ? { option: p.option } : {})
      }
    } else {
      const p = entry.payload
      if (p.action === "quick_answer") {
        url = `/api/projects/${encodeURIComponent(p.projectId)}/threads/${encodeURIComponent(p.threadId)}/answer`
        method = "POST"
        body = { answer: p.answer ?? "" }
      } else {
        url = `/api/projects/${encodeURIComponent(p.projectId)}/threads/${encodeURIComponent(p.threadId)}`
        method = "PATCH"
        body =
          p.action === "settle"
            ? {
                triageState: "resolved",
                unread: false,
                settledAtMs: p.settledAtMs ?? entry.createdAtMs
              }
            : p.action === "snooze"
              ? {
                  ...(p.triageState !== undefined ? { triageState: p.triageState } : {}),
                  snoozedUntilMs: p.snoozedUntilMs ?? null
                }
              : p.action === "unsnooze"
                ? { snoozedUntilMs: null }
                : {
                    ...(p.triageState !== undefined ? { triageState: p.triageState } : {}),
                    ...(p.triageSummary !== undefined ? { triageSummary: p.triageSummary } : {}),
                    ...(p.unread !== undefined ? { unread: p.unread } : {}),
                    ...(p.snoozedUntilMs !== undefined ? { snoozedUntilMs: p.snoozedUntilMs } : {}),
                    ...(p.settledAtMs !== undefined ? { settledAtMs: p.settledAtMs } : {})
                  }
      }
    }

    try {
      const res = await fetchFn(url, {
        method,
        headers: {
          "content-type": "application/json",
          "idempotency-key": entry.idempotencyKey
        },
        body: JSON.stringify(body)
      })
      if (res.ok || res.status === 409) {
        return { outcome: "ok" }
      }
      const errText = await res.text().catch(() => "")
      const msg = errText.trim().slice(0, 200) || `HTTP ${res.status}`
      if (isTransientOutboxHttpStatus(res.status)) {
        return { outcome: "transient", message: msg }
      }
      return { outcome: "permanent", message: msg }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { outcome: "transient", message: msg }
    }
  }

  const flushInternalEffect = (forceRetry: boolean): Effect.Effect<OutboxFlushResult> =>
    Effect.gen(function*() {
      if (offlineForced) {
        return {
          flushed: 0,
          remaining: entries.length,
          failed: entries.filter((e) => e.status === "failed").length,
          skippedOffline: true
        }
      }
      if (!online || !readOnline()) {
        online = false
        emit()
        return {
          flushed: 0,
          remaining: entries.length,
          failed: entries.filter((e) => e.status === "failed").length,
          skippedOffline: true
        }
      }

      yield* serializeEffect(
        Effect.gen(function*() {
          yield* ensureLoadedUnlockedEffect()
          syncing = true
          emit()
        })
      )

      let flushed = 0
      const blockedScopes = new Set<string>()

      yield* Effect.ensuring(
        Effect.gen(function*() {
          while (true) {
            const nowMs = nowFn()
            const nextCandidate = yield* serializeEffect(
              Effect.gen(function*() {
                yield* ensureLoadedUnlockedEffect()
                const ordered = [...entries].sort((a, b) =>
                  a.sequence !== b.sequence ? a.sequence - b.sequence : a.createdAtMs - b.createdAtMs
                )
                for (const item of ordered) {
                  if (blockedScopes.has(item.scopeKey)) continue
                  if (item.status === "failed" && !forceRetry) continue
                  if (
                    !forceRetry &&
                    item.nextRetryAtMs !== null &&
                    item.nextRetryAtMs > nowMs
                  ) {
                    blockedScopes.add(item.scopeKey)
                    continue
                  }
                  // Mark syncing durably so UI shows active progress
                  const syncingItem: OutboxEntry = {
                    ...item,
                    status: "syncing",
                    updatedAtMs: nowMs
                  } as OutboxEntry
                  entries = entries.map((e) => (e.id === item.id ? syncingItem : e))
                  yield* persistEntryUnlockedEffect(syncingItem)
                  emit()
                  return syncingItem as OutboxEntry | null
                }
                return null as OutboxEntry | null
              })
            )

            if (nextCandidate === null) break

            const delivery = yield* Effect.promise(() => deliverEntry(nextCandidate))
            const settledAt = nowFn()

            if (delivery.outcome === "ok") {
              flushed += 1
              yield* serializeEffect(
                Effect.gen(function*() {
                  entries = entries.filter((e) => e.id !== nextCandidate.id)
                  yield* deleteEntryUnlockedEffect(nextCandidate.id)
                  emit()
                })
              )
            } else if (delivery.outcome === "transient") {
              blockedScopes.add(nextCandidate.scopeKey)
              const attempts = nextCandidate.attempts + 1
              const backoff =
                RETRY_BACKOFF_MS[Math.min(attempts - 1, RETRY_BACKOFF_MS.length - 1)]!
              yield* serializeEffect(
                Effect.gen(function*() {
                  const current = entries.find((e) => e.id === nextCandidate.id)
                  if (!current) return
                  const updated: OutboxEntry = {
                    ...current,
                    status: "pending",
                    attempts,
                    lastError: delivery.message,
                    updatedAtMs: settledAt,
                    nextRetryAtMs: settledAt + backoff
                  } as OutboxEntry
                  entries = entries.map((e) => (e.id === current.id ? updated : e))
                  yield* persistEntryUnlockedEffect(updated)
                  emit()
                })
              )
            } else {
              yield* serializeEffect(
                Effect.gen(function*() {
                  const current = entries.find((e) => e.id === nextCandidate.id)
                  if (!current) return
                  const updated: OutboxEntry = {
                    ...current,
                    status: "failed",
                    attempts: current.attempts + 1,
                    lastError: delivery.message,
                    updatedAtMs: settledAt,
                    nextRetryAtMs: null
                  } as OutboxEntry
                  entries = entries.map((e) => (e.id === current.id ? updated : e))
                  yield* persistEntryUnlockedEffect(updated)
                  emit()
                })
              )
            }
          }
        }),
        serializeEffect(
          Effect.sync(() => {
            syncing = false
            emit()
          })
        )
      )

      return {
        flushed,
        remaining: entries.length,
        failed: entries.filter((e) => e.status === "failed").length,
        skippedOffline: false
      }
    })

  const flush = (opts?: { readonly forceRetry?: boolean | undefined }): Promise<OutboxFlushResult> => {
    if (activeFlushPromise !== null) {
      return activeFlushPromise
    }
    activeFlushPromise = runtime
      .runPromise(flushInternalEffect(Boolean(opts?.forceRetry)))
      .finally(() => {
        activeFlushPromise = null
      })
    return activeFlushPromise
  }

  const enqueueGenericEffect = <K extends OutboxEntry["kind"]>(
    kind: K,
    scopeKey: string,
    payload: Extract<OutboxEntry, { readonly kind: K }>["payload"],
    idempotencyKey?: string | undefined
  ): Effect.Effect<OutboxEntry> =>
    serializeEffect(
      Effect.gen(function*() {
        yield* ensureLoadedUnlockedEffect()
        const cleanIdem = idempotencyKey?.trim() || `idem_${uuidFn()}`
        const existingDup = entries.find((e) => e.idempotencyKey === cleanIdem)
        if (existingDup) return existingDup

        const nowMs = nowFn()
        nextSeq += 1
        const entry = {
          id: `ob_${uuidFn()}`,
          idempotencyKey: cleanIdem,
          accountId: activeAccountId,
          scopeKey,
          kind,
          sequence: nextSeq,
          status: "pending",
          attempts: 0,
          lastError: null,
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
          nextRetryAtMs: null,
          payload
        } as OutboxEntry

        entries = [...entries, entry]
        yield* persistEntryUnlockedEffect(entry)
        emit()
        return entry
      })
    )

  const setAccountIdEffect = (accountId: string): Effect.Effect<OutboxSnapshot> =>
    serializeEffect(
      Effect.gen(function*() {
        const clean = accountId.trim() || DEFAULT_OUTBOX_ACCOUNT_ID
        activeAccountId = clean
        yield* loadUnlockedEffect(clean)
        emit()
        return buildSnapshot()
      })
    )

  const loadEffect = (accountId?: string): Effect.Effect<OutboxSnapshot> =>
    serializeEffect(
      Effect.gen(function*() {
        if (accountId !== undefined && accountId.trim().length > 0) {
          activeAccountId = accountId.trim()
        }
        yield* loadUnlockedEffect(activeAccountId)
        emit()
        return buildSnapshot()
      })
    )

  const enqueueApprovalReplyEffect = (
    payload: OutboxApprovalReplyPayload,
    opts?: { readonly idempotencyKey?: string | undefined }
  ): Effect.Effect<OutboxEntry> =>
    serializeEffect(
      Effect.gen(function*() {
        yield* ensureLoadedUnlockedEffect()
        // Dedupe per (sessionId, ticket) so tapping Allow twice offline queues only one reply
        const idemKey =
          opts?.idempotencyKey?.trim() ||
          `approve:${payload.sessionId}:${payload.ticket}:${payload.answer ? "allow" : "deny"}`
        const existing = entries.find(
          (e) =>
            e.kind === "approval_reply" &&
            e.payload.sessionId === payload.sessionId &&
            e.payload.ticket === payload.ticket
        )
        if (existing) {
          return existing
        }
        const nowMs = nowFn()
        nextSeq += 1
        const entry: OutboxEntry = {
          id: `ob_${uuidFn()}`,
          idempotencyKey: idemKey,
          accountId: activeAccountId,
          scopeKey: `session:${payload.sessionId}`,
          kind: "approval_reply",
          sequence: nextSeq,
          status: "pending",
          attempts: 0,
          lastError: null,
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
          nextRetryAtMs: null,
          payload
        }
        entries = [...entries, entry]
        yield* persistEntryUnlockedEffect(entry)
        emit()
        return entry
      })
    )

  const enqueueTriageMutationEffect = (
    payload: OutboxTriageMutationPayload,
    opts?: { readonly idempotencyKey?: string | undefined }
  ): Effect.Effect<OutboxEntry | null> =>
    serializeEffect(
      Effect.gen(function*() {
        yield* ensureLoadedUnlockedEffect()
        const scopeKey = `project:${payload.projectId}:thread:${payload.threadId}`
        const existingSameThread = entries.filter(
          (e): e is Extract<OutboxEntry, { readonly kind: "triage_mutation" }> =>
            e.kind === "triage_mutation" &&
            e.scopeKey === scopeKey &&
            e.payload.action !== "quick_answer"
        )

        // Coalescing rules for durable per-thread triage mutations:
        // 1. A snooze cannot replace a queued settle (online settle also supersedes snooze).
        if (
          payload.action === "snooze" &&
          existingSameThread.some((e) => e.payload.action === "settle")
        ) {
          return existingSameThread.find((e) => e.payload.action === "settle") ?? null
        }

        // 2. Unsnoozing a queued snooze while offline cancels it locally with zero server round-trip.
        if (
          payload.action === "unsnooze" &&
          existingSameThread.some((e) => e.payload.action === "snooze") &&
          !online
        ) {
          const toRemove = existingSameThread.filter((e) => e.payload.action === "snooze")
          for (const rem of toRemove) {
            entries = entries.filter((e) => e.id !== rem.id)
            yield* deleteEntryUnlockedEffect(rem.id)
          }
          emit()
          return null
        }

        // 3. Coalesce non-quick-answer triage updates per thread so at most one pending mutation exists.
        if (payload.action !== "quick_answer" && existingSameThread.length > 0) {
          for (const rem of existingSameThread) {
            entries = entries.filter((e) => e.id !== rem.id)
            yield* deleteEntryUnlockedEffect(rem.id)
          }
        }

        const nowMs = nowFn()
        nextSeq += 1
        const cleanIdem = opts?.idempotencyKey?.trim() || `triage_${uuidFn()}`
        const entry: OutboxEntry = {
          id: `ob_${uuidFn()}`,
          idempotencyKey: cleanIdem,
          accountId: activeAccountId,
          scopeKey,
          kind: "triage_mutation",
          sequence: nextSeq,
          status: "pending",
          attempts: 0,
          lastError: null,
          createdAtMs: nowMs,
          updatedAtMs: nowMs,
          nextRetryAtMs: null,
          payload
        }
        entries = [...entries, entry]
        yield* persistEntryUnlockedEffect(entry)
        emit()
        return entry
      })
    )

  const retryEntryEffect = (id: string): Effect.Effect<OutboxFlushResult> =>
    Effect.gen(function*() {
      yield* serializeEffect(
        Effect.gen(function*() {
          yield* ensureLoadedUnlockedEffect()
          const target = entries.find((e) => e.id === id)
          if (!target) return
          const reset: OutboxEntry = {
            ...target,
            status: "pending",
            nextRetryAtMs: null,
            lastError: null,
            updatedAtMs: nowFn()
          } as OutboxEntry
          entries = entries.map((e) => (e.id === id ? reset : e))
          yield* persistEntryUnlockedEffect(reset)
          emit()
        })
      )
      return yield* Effect.promise(() => flush({ forceRetry: true }))
    })

  const discardEntryEffect = (id: string): Effect.Effect<boolean> =>
    serializeEffect(
      Effect.gen(function*() {
        yield* ensureLoadedUnlockedEffect()
        const exists = entries.some((e) => e.id === id)
        if (!exists) return false
        entries = entries.filter((e) => e.id !== id)
        yield* deleteEntryUnlockedEffect(id)
        emit()
        return true
      })
    )

  const saveDraftEffect = (
    sessionId: string,
    draft: { readonly text: string; readonly attachments?: ReadonlyArray<ImageAttachment> | undefined }
  ): Effect.Effect<void> =>
    serializeEffect(
      Effect.gen(function*() {
        const cleanSession = sessionId.trim()
        if (cleanSession.length === 0) return
        const text = draft.text
        const attachments = draft.attachments ? [...draft.attachments] : []
        if (text.trim().length === 0 && attachments.length === 0) {
          yield* options.cache.deleteDraft(activeAccountId, cleanSession)
          return
        }
        yield* options.cache.setDraft(activeAccountId, cleanSession, {
          sessionId: cleanSession,
          text,
          attachments,
          updatedAtMs: nowFn()
        })
      })
    )

  const loadDraftEffect = (sessionId: string): Effect.Effect<PersistedDraftRecord | null> =>
    serializeEffect(
      Effect.gen(function*() {
        const cleanSession = sessionId.trim()
        if (cleanSession.length === 0) return null
        return yield* options.cache.getDraft(activeAccountId, cleanSession)
      })
    )

  const clearDraftEffect = (sessionId: string): Effect.Effect<void> =>
    serializeEffect(
      Effect.gen(function*() {
        const cleanSession = sessionId.trim()
        if (cleanSession.length === 0) return
        yield* options.cache.deleteDraft(activeAccountId, cleanSession)
      })
    )

  const clearAccountOutboxEffect = (accountId?: string): Effect.Effect<void> =>
    serializeEffect(
      Effect.gen(function*() {
        const target = accountId?.trim() || activeAccountId
        yield* options.cache.clearOutbox(target)
        if (target === activeAccountId) {
          entries = []
          emit()
        }
      })
    )

  const effectApi: OfflineOutboxEffectApi = {
    load: loadEffect,
    setAccountId: setAccountIdEffect,
    flush: (opts) => Effect.promise(() => flush(opts)),
    enqueueMessage: (payload, opts) =>
      enqueueGenericEffect(
        "send_message",
        `session:${payload.sessionId}`,
        payload,
        opts?.idempotencyKey
      ),
    enqueueSteer: (payload, opts) =>
      enqueueGenericEffect(
        "steer_message",
        `session:${payload.sessionId}`,
        payload,
        opts?.idempotencyKey
      ),
    enqueueApprovalReply: enqueueApprovalReplyEffect,
    enqueueTriageMutation: enqueueTriageMutationEffect,
    retryEntry: retryEntryEffect,
    discardEntry: discardEntryEffect,
    saveDraft: saveDraftEffect,
    loadDraft: loadDraftEffect,
    clearDraft: clearDraftEffect,
    clearAccountOutbox: clearAccountOutboxEffect,
    snapshots: Stream.fromPubSub(snapshotPubSub)
  }

  return {
    getAccountId: () => activeAccountId,
    setAccountId: (accountId) => runtime.runPromise(setAccountIdEffect(accountId)),
    getSnapshot: () => buildSnapshot(),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    load: (accountId) => runtime.runPromise(loadEffect(accountId)),
    setOnline: async (nextOnline) => {
      const changed = online !== nextOnline
      online = nextOnline
      if (changed) emit()
      if (nextOnline && !offlineForced) {
        await flush({ forceRetry: false })
      }
    },
    setOfflineForced: async (forced) => {
      const next = Boolean(forced)
      const changed = offlineForced !== next
      offlineForced = next
      if (changed) emit()
      if (!next && online && readOnline()) {
        await flush({ forceRetry: false })
      }
    },
    isOfflineForced: () => offlineForced,
    enqueueMessage: (payload, opts) =>
      runtime.runPromise(effectApi.enqueueMessage(payload, opts)),
    enqueueSteer: (payload, opts) =>
      runtime.runPromise(effectApi.enqueueSteer(payload, opts)),
    enqueueApprovalReply: (payload, opts) =>
      runtime.runPromise(enqueueApprovalReplyEffect(payload, opts)),
    enqueueTriageMutation: (payload, opts) =>
      runtime.runPromise(enqueueTriageMutationEffect(payload, opts)),
    retryEntry: (id) => runtime.runPromise(retryEntryEffect(id)),
    discardEntry: (id) => runtime.runPromise(discardEntryEffect(id)),
    flush,
    saveDraft: (sessionId, draft) => runtime.runPromise(saveDraftEffect(sessionId, draft)),
    loadDraft: (sessionId) => runtime.runPromise(loadDraftEffect(sessionId)),
    clearDraft: (sessionId) => runtime.runPromise(clearDraftEffect(sessionId)),
    clearAccountOutbox: (accountId) => runtime.runPromise(clearAccountOutboxEffect(accountId)),
    effect: effectApi,
    dispose: () => runtime.dispose(),
    installLifecycleListeners: () => {
      const cleanups: Array<() => void> = []

      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        const onOnline = () => {
          online = true
          emit()
          void flush({ forceRetry: false })
        }
        const onOffline = () => {
          online = false
          emit()
        }
        window.addEventListener("online", onOnline)
        window.addEventListener("offline", onOffline)
        cleanups.push(() => {
          window.removeEventListener("online", onOnline)
          window.removeEventListener("offline", onOffline)
        })
      }

      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        const onVis = () => {
          if (document.visibilityState === "visible" && readOnline()) {
            online = true
            void flush({ forceRetry: false })
          }
        }
        document.addEventListener("visibilitychange", onVis)
        cleanups.push(() => document.removeEventListener("visibilitychange", onVis))
      }

      if (isMobileHost()) {
        const unsub = subscribeMobileEvents((ev) => {
          if (ev.topic === "mobile.networkStatus" && ev.payload && typeof ev.payload === "object") {
            const rec = ev.payload as Record<string, unknown>
            if (typeof rec["online"] === "boolean") {
              online = rec["online"]
              emit()
              if (rec["online"]) {
                void flush({ forceRetry: false })
              }
            }
          } else if (ev.topic === "mobile.appForeground") {
            if (readOnline()) {
              online = true
              void flush({ forceRetry: false })
            }
          }
        })
        cleanups.push(unsub)
      }

      void runtime.runPromise(loadUnlockedEffect(activeAccountId)).then(() => {
        emit()
        if (online && entries.some((e) => e.status === "pending")) {
          void flush({ forceRetry: false })
        }
      })

      return () => {
        for (const fn of cleanups) {
          try {
            fn()
          } catch {
            // noop
          }
        }
      }
    }
  }
}

let defaultBrowserOutbox: OfflineOutboxApi | null = null

export const getDefaultOfflineOutbox = (): OfflineOutboxApi => {
  if (defaultBrowserOutbox === null) {
    const cache =
      typeof globalThis.indexedDB !== "undefined"
        ? LocalCache.makeIndexedDb()
        : LocalCache.makeMemory()
    defaultBrowserOutbox = createOfflineOutbox({ cache })
  }
  return defaultBrowserOutbox
}

export const setDefaultOfflineOutboxForTest = (
  instance: OfflineOutboxApi | null
): void => {
  defaultBrowserOutbox = instance
}

export class OfflineOutbox extends Context.Service<
  OfflineOutbox,
  OfflineOutboxApi
>()("openagents/OfflineOutbox") {
  static readonly make = createOfflineOutbox
  static readonly layerBrowser: Layer.Layer<OfflineOutbox, never, LocalCache> = Layer.effect(
    OfflineOutbox,
    Effect.gen(function*() {
      const cache = yield* LocalCache
      const outbox = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const instance = createOfflineOutbox({ cache })
          defaultBrowserOutbox = instance
          return instance
        }),
        (instance) => Effect.promise(() => instance.dispose()).pipe(Effect.ignore)
      )
      return OfflineOutbox.of(outbox)
    })
  )
  static readonly layerMemory: Layer.Layer<OfflineOutbox> = Layer.effect(
    OfflineOutbox,
    Effect.acquireRelease(
      Effect.sync(() =>
        OfflineOutbox.of(createOfflineOutbox({ cache: LocalCache.makeMemory() }))
      ),
      (instance) => Effect.promise(() => instance.dispose()).pipe(Effect.ignore)
    )
  )
}
