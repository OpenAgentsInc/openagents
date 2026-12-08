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

export const MIN_SUPPORTED_PROTOCOL_VERSION = 1
export const CURRENT_PROTOCOL_VERSION = 2

export const PROTOCOL_CAPABILITIES = [
  "schema-v2",
  "compat-negotiation",
  "stream-chat",
  "audit-query",
  "resume-token"
] as const

export const V1_BASELINE_CAPABILITIES = [
  "stream-chat",
  "audit-query",
  "resume-token"
] as const

export const ProtocolCapabilitySchema = Schema.Literals(PROTOCOL_CAPABILITIES)
export type ProtocolCapability = typeof ProtocolCapabilitySchema.Type

export interface ProtocolNegotiationInput {
  readonly protocolVersion?: number | undefined
  readonly capabilities?: ReadonlyArray<string> | undefined
  readonly serverProtocolVersion?: number | undefined
  readonly minSupportedProtocolVersion?: number | undefined
  readonly serverCapabilities?: ReadonlyArray<string> | undefined
}

export interface ProtocolNegotiationResult {
  readonly ok: boolean
  readonly clientProtocolVersion: number
  readonly serverProtocolVersion: number
  readonly negotiatedProtocolVersion: number
  readonly capabilities: ReadonlyArray<string>
  readonly compatMode: "exact" | "client_older" | "client_newer" | "unsupported"
  readonly compatNotice?: string | undefined
  readonly rejectReason?: string | undefined
}

const V2_ONLY_CAPABILITIES: ReadonlySet<string> = new Set([
  "schema-v2",
  "compat-negotiation"
])

/**
 * Pure protocol version & capability negotiation supporting bidirectional N / N+1
 * compatibility without locking out older v1 or newer v(N+1) clients.
 */
export const negotiateProtocol = (
  input: ProtocolNegotiationInput = {}
): ProtocolNegotiationResult => {
  const serverVer = input.serverProtocolVersion ?? CURRENT_PROTOCOL_VERSION
  const minVer = input.minSupportedProtocolVersion ?? MIN_SUPPORTED_PROTOCOL_VERSION
  const serverCaps = input.serverCapabilities ?? PROTOCOL_CAPABILITIES

  const rawClientVer = input.protocolVersion
  const clientVer = rawClientVer === undefined ? MIN_SUPPORTED_PROTOCOL_VERSION : rawClientVer

  if (
    typeof clientVer !== "number" ||
    !Number.isInteger(clientVer) ||
    clientVer < minVer
  ) {
    return {
      ok: false,
      clientProtocolVersion: Number.isFinite(clientVer) ? clientVer : 0,
      serverProtocolVersion: serverVer,
      negotiatedProtocolVersion: 0,
      capabilities: [],
      compatMode: "unsupported",
      rejectReason: `Unsupported protocol version ${String(rawClientVer)} (minimum supported: v${minVer}).`
    }
  }

  const negotiated = Math.min(clientVer, serverVer)
  const eligibleServerCaps =
    negotiated <= 1
      ? serverCaps.filter((cap) => !V2_ONLY_CAPABILITIES.has(cap))
      : [...serverCaps]
  const eligibleSet = new Set(eligibleServerCaps)

  const negotiatedCaps =
    input.capabilities !== undefined
      ? Array.from(new Set(input.capabilities.filter((cap) => eligibleSet.has(cap))))
      : negotiated <= 1
        ? V1_BASELINE_CAPABILITIES.filter((cap) => eligibleSet.has(cap))
        : eligibleServerCaps

  if (clientVer < serverVer) {
    return {
      ok: true,
      clientProtocolVersion: clientVer,
      serverProtocolVersion: serverVer,
      negotiatedProtocolVersion: negotiated,
      capabilities: negotiatedCaps,
      compatMode: "client_older",
      compatNotice: `Connected in v${negotiated} compatibility mode (server supports v${serverVer}).`
    }
  }

  if (clientVer > serverVer) {
    return {
      ok: true,
      clientProtocolVersion: clientVer,
      serverProtocolVersion: serverVer,
      negotiatedProtocolVersion: negotiated,
      capabilities: negotiatedCaps,
      compatMode: "client_newer",
      compatNotice: `Negotiated protocol v${negotiated} with server (client supports v${clientVer}).`
    }
  }

  return {
    ok: true,
    clientProtocolVersion: clientVer,
    serverProtocolVersion: serverVer,
    negotiatedProtocolVersion: negotiated,
    capabilities: negotiatedCaps,
    compatMode: "exact"
  }
}

export const HelloMessageSchema = Schema.Struct({
  type: Schema.Literal("Hello"),
  worldId: Schema.String,
  actorId: Schema.String,
  displayName: Schema.String,
  pubKey: Schema.String,
  seatTicket: Schema.optional(Schema.String),
  protocolVersion: Schema.optional(Schema.Number),
  capabilities: Schema.optional(Schema.Array(Schema.String))
})

export const ResumeMessageSchema = Schema.Struct({
  type: Schema.Literal("Resume"),
  worldId: Schema.String,
  actorId: Schema.String,
  resumeToken: Schema.String,
  sessionGen: Schema.Number,
  protocolVersion: Schema.optional(Schema.Number),
  capabilities: Schema.optional(Schema.Array(Schema.String))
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
  snapshot: WorldSnapshotSchema,
  protocolVersion: Schema.optional(Schema.Number),
  serverProtocolVersion: Schema.optional(Schema.Number),
  capabilities: Schema.optional(Schema.Array(Schema.String)),
  compatNotice: Schema.optional(Schema.String)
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
