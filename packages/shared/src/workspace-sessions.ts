/**
 * Shared types, Effect Schemas, and `#authority` policy mirror (`runtime/cloud/workspace-session-policy.coax`)
 * for the Cloud Agent Session Action Bus (`openagents.agent_session.*`, `#14527`).
 */
import { Schema } from "effect"
import type { ActionScopeKind } from "./action-catalog.ts"

export const SESSION_LANE_UP_NOW = 1
export const SESSION_LANE_UP_NEXT = 2

export const SESSION_QUEUE_MAX_ITEMS = 32
export const SESSION_MSG_MAX_BYTES = 65_536
export const SESSION_FORK_MAX_DEPTH = 64
export const SESSION_HISTORY_PAGE_MAX_BYTES = 786_432 // 768 KiB
export const SESSION_HISTORY_MAX_LIMIT = 500

export type SessionWaitingLane = "up_now" | "up_next"

export const SessionWaitingLaneSchema = Schema.Literals(["up_now", "up_next"])

export interface SessionWaitingItem {
  readonly item_id: string
  readonly lane: SessionWaitingLane
  readonly text: string
  readonly model?: string | undefined
  readonly runtime_id?: string | undefined
  readonly author_account_id: string
  readonly created_at_ms: number
  readonly updated_at_ms: number
}

export const SessionWaitingItemSchema = Schema.Struct({
  item_id: Schema.String,
  lane: SessionWaitingLaneSchema,
  text: Schema.String,
  model: Schema.optional(Schema.String),
  runtime_id: Schema.optional(Schema.String),
  author_account_id: Schema.String,
  created_at_ms: Schema.Number,
  updated_at_ms: Schema.Number
})

export interface WorkspaceAgentSessionSummary {
  readonly session_id: string
  readonly scope: ActionScopeKind
  readonly scope_id: string
  readonly title: string
  readonly visibility: "workspace" | "protected"
  readonly owner_account_id: string
  readonly status: string
  readonly runtime_id: string | null
  readonly model: string | null
  readonly waiting_revision: number
  readonly waiting_counts: {
    readonly up_now: number
    readonly up_next: number
  }
  readonly forked_from_session_id: string | null
  readonly forked_at_reply_seq: number | null
  readonly fork_depth: number
  readonly usd_spend_micros: number
  readonly created_at_ms: number
  readonly updated_at_ms: number
}

export type SessionPolicyDecision =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly code:
        | "revision_conflict"
        | "invalid_lane"
        | "queue_full"
        | "invalid_message_size"
        | "invalid_index"
        | "invalid_fork_seq"
        | "fork_depth_exceeded"
        | "invalid_limit"
      readonly status: number
      readonly message: string
    }

export const sessionLaneToCode = (lane: string): number => {
  if (lane === "up_now") return SESSION_LANE_UP_NOW
  if (lane === "up_next") return SESSION_LANE_UP_NEXT
  return 0
}

export const isValidSessionLane = (laneCode: number): boolean =>
  laneCode === SESSION_LANE_UP_NOW || laneCode === SESSION_LANE_UP_NEXT

export const admitSessionWaitingCas = (params: {
  readonly expectedRevision?: number | undefined
  readonly currentRevision: number
}): SessionPolicyDecision => {
  if (params.expectedRevision === undefined) {
    return { ok: true }
  }
  if (
    !Number.isInteger(params.expectedRevision) ||
    params.expectedRevision < 0 ||
    params.expectedRevision !== params.currentRevision
  ) {
    return {
      ok: false,
      code: "revision_conflict",
      status: 409,
      message: `Waiting queue revision mismatch: expected ${String(params.expectedRevision)}, current is ${params.currentRevision}.`
    }
  }
  return { ok: true }
}

export const admitSessionWaitingEnqueue = (params: {
  readonly expectedRevision?: number | undefined
  readonly currentRevision: number
  readonly lane: string
  readonly totalQueued: number
  readonly messageBytes: number
}): SessionPolicyDecision => {
  const laneCode = sessionLaneToCode(params.lane)
  if (!isValidSessionLane(laneCode)) {
    return {
      ok: false,
      code: "invalid_lane",
      status: 400,
      message: 'Waiting queue lane must be "up_now" or "up_next".'
    }
  }
  if (params.messageBytes < 1 || params.messageBytes > SESSION_MSG_MAX_BYTES) {
    return {
      ok: false,
      code: "invalid_message_size",
      status: 400,
      message: `Queued message must be between 1 and ${SESSION_MSG_MAX_BYTES} UTF-8 bytes.`
    }
  }
  const cas = admitSessionWaitingCas({
    expectedRevision: params.expectedRevision,
    currentRevision: params.currentRevision
  })
  if (!cas.ok) return cas
  if (params.totalQueued >= SESSION_QUEUE_MAX_ITEMS) {
    return {
      ok: false,
      code: "queue_full",
      status: 409,
      message: `Waiting queue capacity reached (max ${SESSION_QUEUE_MAX_ITEMS} items).`
    }
  }
  return { ok: true }
}

export const admitSessionWaitingMove = (params: {
  readonly expectedRevision: number
  readonly currentRevision: number
  readonly targetLane: string
  readonly targetIndex: number
  readonly targetLaneLenAfterRemove: number
}): SessionPolicyDecision => {
  const laneCode = sessionLaneToCode(params.targetLane)
  if (!isValidSessionLane(laneCode)) {
    return {
      ok: false,
      code: "invalid_lane",
      status: 400,
      message: 'Target waiting lane must be "up_now" or "up_next".'
    }
  }
  if (
    !Number.isInteger(params.expectedRevision) ||
    params.expectedRevision < 0 ||
    params.expectedRevision !== params.currentRevision
  ) {
    return {
      ok: false,
      code: "revision_conflict",
      status: 409,
      message: `Waiting queue revision mismatch: expected ${String(params.expectedRevision)}, current is ${params.currentRevision}.`
    }
  }
  if (
    !Number.isInteger(params.targetIndex) ||
    params.targetIndex < 0 ||
    params.targetIndex > params.targetLaneLenAfterRemove
  ) {
    return {
      ok: false,
      code: "invalid_index",
      status: 400,
      message: `Target index ${String(params.targetIndex)} out of bounds (0..${params.targetLaneLenAfterRemove}).`
    }
  }
  return { ok: true }
}

export const admitSessionFork = (params: {
  readonly replySeq: number
  readonly currentEventCount: number
  readonly parentForkDepth: number
}): SessionPolicyDecision => {
  if (
    !Number.isInteger(params.replySeq) ||
    params.replySeq < 0 ||
    params.replySeq > params.currentEventCount
  ) {
    return {
      ok: false,
      code: "invalid_fork_seq",
      status: 400,
      message: `reply_seq ${String(params.replySeq)} out of range (0..${params.currentEventCount}).`
    }
  }
  if (params.parentForkDepth < 0 || params.parentForkDepth >= SESSION_FORK_MAX_DEPTH) {
    return {
      ok: false,
      code: "fork_depth_exceeded",
      status: 409,
      message: `Maximum session fork depth (${SESSION_FORK_MAX_DEPTH}) exceeded.`
    }
  }
  return { ok: true }
}

export const admitSessionHistoryLimit = (limit: number): SessionPolicyDecision => {
  if (!Number.isInteger(limit) || limit < 1 || limit > SESSION_HISTORY_MAX_LIMIT) {
    return {
      ok: false,
      code: "invalid_limit",
      status: 400,
      message: `History limit must be an integer between 1 and ${SESSION_HISTORY_MAX_LIMIT}.`
    }
  }
  return { ok: true }
}

export const doesSessionHistoryItemFit = (
  usedBytes: number,
  itemBytes: number,
  admittedCount: number,
  maxBytes = SESSION_HISTORY_PAGE_MAX_BYTES
): boolean => {
  if (admittedCount === 0) return true
  if (itemBytes < 0) return false
  return usedBytes + itemBytes <= maxBytes
}

const utf8ByteLength = (text: string): number => new TextEncoder().encode(text).byteLength

export interface PaginatedSessionHistoryPage<T> {
  readonly items: ReadonlyArray<T>
  readonly next_cursor: number | null
  readonly has_more: boolean
  readonly byte_length: number
  readonly omitted_updates: number
  readonly oversized_item_truncated: boolean
}

/**
 *Deterministic `768 KiB` (`786,432` bytes) history paginator mirroring `session_history_item_fits`.
 */
export const paginateSessionHistoryEvents = <
  T extends { readonly eventId: number; readonly text?: string | undefined }
>(params: {
  readonly allEventsAfterCursor: ReadonlyArray<T>
  readonly limit: number
  readonly maxPageBytes?: number | undefined
  readonly truncateOversizedSingleItem?: ((item: T, maxBytes: number) => T) | undefined
}): PaginatedSessionHistoryPage<T> => {
  const maxBytes = params.maxPageBytes ?? SESSION_HISTORY_PAGE_MAX_BYTES
  const candidates = params.allEventsAfterCursor.slice(0, params.limit)
  const admitted: Array<T> = []
  let usedBytes = 0
  let oversizedTruncated = false

  for (const candidate of candidates) {
    const serialized = JSON.stringify(candidate)
    const itemBytes = utf8ByteLength(serialized)
    if (!doesSessionHistoryItemFit(usedBytes, itemBytes, admitted.length, maxBytes)) {
      break
    }
    if (admitted.length === 0 && itemBytes > maxBytes && params.truncateOversizedSingleItem) {
      const truncated = params.truncateOversizedSingleItem(candidate, maxBytes)
      const truncBytes = utf8ByteLength(JSON.stringify(truncated))
      admitted.push(truncated)
      usedBytes += truncBytes
      oversizedTruncated = true
      break
    }
    admitted.push(candidate)
    usedBytes += itemBytes
  }

  const remaining = params.allEventsAfterCursor.length - admitted.length
  const lastAdmitted = admitted.length > 0 ? admitted[admitted.length - 1] : undefined
  return {
    items: admitted,
    next_cursor: remaining > 0 && lastAdmitted !== undefined ? lastAdmitted.eventId : null,
    has_more: remaining > 0,
    byte_length: usedBytes,
    omitted_updates: remaining,
    oversized_item_truncated: oversizedTruncated
  }
}
