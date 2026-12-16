/**
 * Layer 0 — Branded identity schemas preventing cross-domain ID mix-ups at compile time.
 */
import * as Schema from "effect/Schema"

export const SessionId = Schema.NonEmptyString.pipe(Schema.brand("SessionId"))
export type SessionId = typeof SessionId.Type

export const TurnId = Schema.NonEmptyString.pipe(Schema.brand("TurnId"))
export type TurnId = typeof TurnId.Type

export const AgentId = Schema.NonEmptyString.pipe(Schema.brand("AgentId"))
export type AgentId = typeof AgentId.Type

export const ToolCallId = Schema.NonEmptyString.pipe(Schema.brand("ToolCallId"))
export type ToolCallId = typeof ToolCallId.Type

export const TaskId = Schema.NonEmptyString.pipe(Schema.brand("TaskId"))
export type TaskId = typeof TaskId.Type

export const isSessionId = Schema.is(SessionId)
export const isTurnId = Schema.is(TurnId)
export const isAgentId = Schema.is(AgentId)
export const isToolCallId = Schema.is(ToolCallId)
export const isTaskId = Schema.is(TaskId)

export function makeSessionId(value: string): SessionId {
  return Schema.decodeUnknownSync(SessionId)(value)
}

export function makeTurnId(value: string): TurnId {
  return Schema.decodeUnknownSync(TurnId)(value)
}

export function makeAgentId(value: string): AgentId {
  return Schema.decodeUnknownSync(AgentId)(value)
}

export function makeToolCallId(value: string): ToolCallId {
  return Schema.decodeUnknownSync(ToolCallId)(value)
}

export function makeTaskId(value: string): TaskId {
  return Schema.decodeUnknownSync(TaskId)(value)
}

export function formatTurnId(sessionId: SessionId | string, turnNumber: number): TurnId {
  const safeSession = sessionId.trim().length > 0 ? sessionId.trim() : "psionic-session"
  const safeTurn = Math.max(1, Math.floor(turnNumber))
  return makeTurnId(`${safeSession}:turn_${safeTurn}`)
}
