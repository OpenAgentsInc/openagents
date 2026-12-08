// Firm reason: 6 (Effect Schema command contracts for the Effect-3D GameBuilder worlds workspace package)
import { Schema } from "effect"
import {
  AccessStateSchema,
  PieceKindSchema,
  RoleSchema,
  StreamTriggerSchema
} from "./schema.ts"
import { WorldScheduleSchema } from "./schedule.ts"
import { AccessGatePolicySchema } from "./access-gate.ts"

export const PlacePieceCommandSchema = Schema.Struct({
  kind: Schema.Literal("PlacePiece"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  pieceId: Schema.String,
  pieceKind: PieceKindSchema,
  x: Schema.Number,
  y: Schema.optional(Schema.Number),
  z: Schema.Number,
  rotY: Schema.optional(Schema.Number),
  lockedChest: Schema.optional(Schema.Boolean),
  chestLabel: Schema.optional(Schema.String)
})

export const BreakPieceCommandSchema = Schema.Struct({
  kind: Schema.Literal("BreakPiece"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  pieceId: Schema.String
})

export const ChestPutCommandSchema = Schema.Struct({
  kind: Schema.Literal("ChestPut"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  pieceId: Schema.String,
  itemId: Schema.String,
  itemName: Schema.String,
  qty: Schema.Number
})

export const ChestTakeCommandSchema = Schema.Struct({
  kind: Schema.Literal("ChestTake"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  pieceId: Schema.String,
  itemId: Schema.String,
  qty: Schema.Number
})

export const ChestToggleLockCommandSchema = Schema.Struct({
  kind: Schema.Literal("ChestToggleLock"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  pieceId: Schema.String,
  locked: Schema.Boolean
})

export const CreateClaimCommandSchema = Schema.Struct({
  kind: Schema.Literal("CreateClaim"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  claimId: Schema.String,
  label: Schema.String,
  x0: Schema.Number,
  y0: Schema.Number,
  z0: Schema.Number,
  x1: Schema.Number,
  y1: Schema.Number,
  z1: Schema.Number,
  noBreak: Schema.Boolean,
  noPlace: Schema.Boolean,
  noChestLoot: Schema.Boolean,
  allowedActors: Schema.Array(Schema.String)
})

export const SetRoleCommandSchema = Schema.Struct({
  kind: Schema.Literal("SetRole"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  targetActorId: Schema.String,
  role: RoleSchema
})

export const BanActorCommandSchema = Schema.Struct({
  kind: Schema.Literal("BanActor"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  targetActorId: Schema.String,
  reason: Schema.String,
  undoWindowMs: Schema.optional(Schema.Number)
})

export const UndoActorActionsCommandSchema = Schema.Struct({
  kind: Schema.Literal("UndoActorActions"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  targetActorId: Schema.String,
  windowMs: Schema.Number
})

export const SetAccessStateCommandSchema = Schema.Struct({
  kind: Schema.Literal("SetAccessState"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  accessState: AccessStateSchema,
  kickNonOwners: Schema.optional(Schema.Boolean)
})

export const SetWorldScheduleCommandSchema = Schema.Struct({
  kind: Schema.Literal("SetWorldSchedule"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  schedule: WorldScheduleSchema,
  activateScheduledAccess: Schema.optional(Schema.Boolean)
})

export const SetAccessGateCommandSchema = Schema.Struct({
  kind: Schema.Literal("SetAccessGate"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  accessGate: AccessGatePolicySchema,
  kickIneligible: Schema.optional(Schema.Boolean)
})

export const SetModPackCommandSchema = Schema.Struct({
  kind: Schema.Literal("SetModPack"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  modPackId: Schema.String
})

export const TriggerStreamEventCommandSchema = Schema.Struct({
  kind: Schema.Literal("TriggerStreamEvent"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  source: Schema.Literals(["twitch", "demo", "system"]),
  channel: Schema.String,
  sender: Schema.String,
  badge: Schema.optional(Schema.String),
  text: Schema.String,
  trigger: StreamTriggerSchema
})

export const SetTriggersPausedCommandSchema = Schema.Struct({
  kind: Schema.Literal("SetTriggersPaused"),
  commandId: Schema.String,
  actorId: Schema.String,
  actorName: Schema.String,
  wallTimeMs: Schema.Number,
  paused: Schema.Boolean
})

export const WorldCommandSchema = Schema.Union([
  PlacePieceCommandSchema,
  BreakPieceCommandSchema,
  ChestPutCommandSchema,
  ChestTakeCommandSchema,
  ChestToggleLockCommandSchema,
  CreateClaimCommandSchema,
  SetRoleCommandSchema,
  BanActorCommandSchema,
  UndoActorActionsCommandSchema,
  SetAccessStateCommandSchema,
  SetWorldScheduleCommandSchema,
  SetAccessGateCommandSchema,
  SetModPackCommandSchema,
  TriggerStreamEventCommandSchema,
  SetTriggersPausedCommandSchema
])
export type WorldCommand = typeof WorldCommandSchema.Type
