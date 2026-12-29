/**
 * Dual-tier typed SSE event schemas & `EventGroup` (`GET /api/event`) for `PsionicApi`.
 *
 * - Tier 1 (`GET /api/event`): Global volatile event stream starting with immediate
 *   `server.connected` + `Queue.dropping(4096)` + `15s` `: heartbeat` comments.
 * - Tier 2 (`SessionLogEntry`): Monotonically sequenced (`seq: 1, 2, ...`) per-session
 *   event log supporting durable `after=<seq>&follow=true` replay + live follow.
 *
 * Adapted from `anomalyco/opencode` (`packages/protocol/src/groups/event.ts`, MIT).
 */
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { EngineTurnEvent } from "../psionic-engine/contracts.ts"
import { SubscriberOverflowError } from "./errors.ts"

export const ApprovalDecisionSchema = Schema.Literals(["allow", "allow-session", "deny"])
export type ApprovalDecision = typeof ApprovalDecisionSchema.Type

export interface ApprovalRequestSnapshot {
  readonly approvalID: string
  readonly sessionID: string
  readonly toolName: string
  readonly summary: string
  readonly rawArgs: string
  readonly reason?: string | undefined
  readonly kind?: "permission" | "question" | "plan" | undefined
  readonly createdAt: string
}

export const ApprovalRequestSnapshot = Schema.Struct({
  approvalID: Schema.String,
  sessionID: Schema.String,
  toolName: Schema.String,
  summary: Schema.String,
  rawArgs: Schema.String,
  reason: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.Literals(["permission", "question", "plan"])),
  createdAt: Schema.String
})

export const SessionLogEventType = Schema.Literals([
  "session_created",
  "session_stopped",
  "session_respawned",
  "session_rewound",
  "turn_start",
  "turn_event",
  "turn_complete",
  "turn_aborted",
  "turn_error",
  "approval_required",
  "approval_resolved"
])
export type SessionLogEventType = typeof SessionLogEventType.Type

export const SessionLogTurnEventSchema = Schema.Union([
  EngineTurnEvent,
  Schema.Record(Schema.String, Schema.Unknown)
])
export type SessionLogTurnEvent = typeof SessionLogTurnEventSchema.Type

export interface SessionLogEntry {
  readonly seq: number
  readonly sessionID: string
  readonly timestamp: string
  readonly type: SessionLogEventType
  readonly turnNumber?: number | undefined
  readonly prompt?: string | undefined
  readonly event?: SessionLogTurnEvent | undefined
  readonly approval?: ApprovalRequestSnapshot | undefined
  readonly approvalID?: string | undefined
  readonly decision?: ApprovalDecision | undefined
  readonly decisionSource?: string | undefined
  readonly error?: string | undefined
  readonly respawnCount?: number | undefined
  readonly rewoundTurns?: number | undefined
}

export const SessionLogEntry = Schema.Struct({
  seq: Schema.Int,
  sessionID: Schema.String,
  timestamp: Schema.String,
  type: SessionLogEventType,
  turnNumber: Schema.optional(Schema.Int),
  prompt: Schema.optional(Schema.String),
  event: Schema.optional(SessionLogTurnEventSchema),
  approval: Schema.optional(ApprovalRequestSnapshot),
  approvalID: Schema.optional(Schema.String),
  decision: Schema.optional(ApprovalDecisionSchema),
  decisionSource: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  respawnCount: Schema.optional(Schema.Int),
  rewoundTurns: Schema.optional(Schema.Int)
})

const decodeEngineTurnEvent = Schema.decodeUnknownOption(EngineTurnEvent)

/**
 * Decodes `entry.event` as a strictly validated `EngineTurnEvent` when `entry.type === "turn_event"`,
 * returning `Option.none()` for non-turn log entries or legacy unstructured envelopes.
 */
export function decodeSessionLogTurnEventOption(
  entry: SessionLogEntry
): Option.Option<EngineTurnEvent> {
  if (entry.event === undefined) return Option.none()
  return decodeEngineTurnEvent(entry.event)
}

export const PsionicServerEventType = Schema.Literals([
  "server.connected",
  "server.shutting_down",
  "session.created",
  "session.updated",
  "session.stopped",
  "session.respawned",
  "session.removed",
  "session.log",
  "catalog.updated",
  "client_mcp.request",
  "client_mcp.settled",
  "setup.updated",
  "daytoday.updated",
  "plugins.updated",
  "auth.attempt",
  "local_models.job",
  "analysis.updated"
])
export type PsionicServerEventType = typeof PsionicServerEventType.Type

export interface PsionicServerEvent {
  readonly id: string
  readonly type: PsionicServerEventType
  readonly createdAt: number
  readonly directory?: string | undefined
  readonly sessionID?: string | undefined
  readonly data: Readonly<Record<string, unknown>>
}

export const PsionicServerEvent = Schema.Struct({
  id: Schema.String,
  type: PsionicServerEventType,
  createdAt: Schema.Number,
  directory: Schema.optional(Schema.String),
  sessionID: Schema.optional(Schema.String),
  data: Schema.Record(Schema.String, Schema.Unknown)
})

export const EventSubscribeQuery = Schema.Struct({
  types: Schema.optional(Schema.String)
})
export type EventSubscribeQuery = typeof EventSubscribeQuery.Type

export const EventGroup = HttpApiGroup.make("event").add(
  HttpApiEndpoint.get("subscribe", "/api/event", {
    query: EventSubscribeQuery,
    success: HttpApiSchema.StreamSse({
      data: PsionicServerEvent,
      error: SubscriberOverflowError,
      keepAlive: "15 seconds"
    }),
    error: SubscriberOverflowError
  })
)
