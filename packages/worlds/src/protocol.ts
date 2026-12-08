import { Schema } from "effect"
import { InputFrameSchema } from "@openagentsinc/effect-3d/sim"
import {
  AuditEntrySchema,
  PlayerStateSchema,
  RoleSchema,
  StreamChatMessageSchema,
  WorldSnapshotSchema
} from "./schema.ts"
import { WorldCommandSchema } from "./rules.ts"

export const HelloMessageSchema = Schema.Struct({
  type: Schema.Literal("Hello"),
  worldId: Schema.String,
  actorId: Schema.String,
  displayName: Schema.String,
  pubKey: Schema.String,
  seatTicket: Schema.optional(Schema.String)
})

export const ResumeMessageSchema = Schema.Struct({
  type: Schema.Literal("Resume"),
  worldId: Schema.String,
  actorId: Schema.String,
  resumeToken: Schema.String,
  sessionGen: Schema.Number
})

export const InputMessageSchema = Schema.Struct({
  type: Schema.Literal("Input"),
  frame: InputFrameSchema
})

export const CommandMessageSchema = Schema.Struct({
  type: Schema.Literal("Command"),
  command: WorldCommandSchema
})

export const AuditQueryMessageSchema = Schema.Struct({
  type: Schema.Literal("AuditQuery"),
  requestId: Schema.String,
  targetId: Schema.optional(Schema.String),
  actorId: Schema.optional(Schema.String)
})

export const PingMessageSchema = Schema.Struct({
  type: Schema.Literal("Ping"),
  sentAtMs: Schema.Number
})

export const ClientWireMessageSchema = Schema.Union([
  HelloMessageSchema,
  ResumeMessageSchema,
  InputMessageSchema,
  CommandMessageSchema,
  AuditQueryMessageSchema,
  PingMessageSchema
])
export type ClientWireMessage = typeof ClientWireMessageSchema.Type

export const WelcomeMessageSchema = Schema.Struct({
  type: Schema.Literal("Welcome"),
  actorId: Schema.String,
  role: RoleSchema,
  resumeToken: Schema.String,
  sessionGen: Schema.Number,
  resumed: Schema.Boolean,
  snapshot: WorldSnapshotSchema
})

export const SnapshotSyncMessageSchema = Schema.Struct({
  type: Schema.Literal("SnapshotSync"),
  snapshot: WorldSnapshotSchema,
  audioCue: Schema.optional(Schema.String),
  notice: Schema.optional(Schema.String)
})

export const PlayerStatesMessageSchema = Schema.Struct({
  type: Schema.Literal("PlayerStates"),
  tick: Schema.Number,
  players: Schema.Array(PlayerStateSchema),
  ackedSeqByActor: Schema.optional(Schema.Record(Schema.String, Schema.Number))
})

export const CommandResultMessageSchema = Schema.Struct({
  type: Schema.Literal("CommandResult"),
  commandId: Schema.String,
  ok: Schema.Boolean,
  reason: Schema.optional(Schema.String),
  audioCue: Schema.optional(Schema.String),
  undoCount: Schema.optional(Schema.Number)
})

export const AuditResultMessageSchema = Schema.Struct({
  type: Schema.Literal("AuditResult"),
  requestId: Schema.String,
  entries: Schema.Array(AuditEntrySchema)
})

export const LockCountdownMessageSchema = Schema.Struct({
  type: Schema.Literal("LockCountdown"),
  secondsRemaining: Schema.Number,
  message: Schema.String
})

export const KickedMessageSchema = Schema.Struct({
  type: Schema.Literal("Kicked"),
  reason: Schema.String
})

export const StreamChatBroadcastSchema = Schema.Struct({
  type: Schema.Literal("StreamChat"),
  message: StreamChatMessageSchema
})

export const PongMessageSchema = Schema.Struct({
  type: Schema.Literal("Pong"),
  sentAtMs: Schema.Number,
  serverTimeMs: Schema.Number
})

export const ServerWireMessageSchema = Schema.Union([
  WelcomeMessageSchema,
  SnapshotSyncMessageSchema,
  PlayerStatesMessageSchema,
  CommandResultMessageSchema,
  AuditResultMessageSchema,
  LockCountdownMessageSchema,
  KickedMessageSchema,
  StreamChatBroadcastSchema,
  PongMessageSchema
])
export type ServerWireMessage = typeof ServerWireMessageSchema.Type
