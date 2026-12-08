import { Schema } from "effect"
import { WorldScheduleSchema } from "./schedule.ts"
import { ParentPermissionScopeSchema } from "./family-permissions.ts"
import { AccessGatePolicySchema } from "./access-gate.ts"
import { CustomAssetRefSchema, ModScriptManifestSchema } from "./mod-runtime.ts"

export const MIN_SUPPORTED_SCHEMA_VERSION = 1
export const CURRENT_SCHEMA_VERSION = 2

export const PIECE_KINDS = [
  "hab_wall",
  "solar_panel",
  "chest",
  "beacon",
  "bridge",
  "rover_pad",
  "supply_crate",
  "battery_pedestal"
] as const
export const PieceKindSchema = Schema.Literals(PIECE_KINDS)
export type PieceKind = typeof PieceKindSchema.Type

export const ROLES = ["owner", "co_owner", "moderator", "builder", "visitor"] as const
export const RoleSchema = Schema.Literals(ROLES)
export type Role = typeof RoleSchema.Type

export const ACCESS_STATES = ["open", "locked", "scheduled"] as const
export const AccessStateSchema = Schema.Literals(ACCESS_STATES)
export type AccessState = typeof AccessStateSchema.Type

export const STREAM_TRIGGERS = ["!drop", "!lowgrav", "!night", "!solar"] as const
export const StreamTriggerSchema = Schema.Literals(STREAM_TRIGGERS)
export type StreamTrigger = typeof StreamTriggerSchema.Type

export const ChestItemSchema = Schema.Struct({
  itemId: Schema.String,
  name: Schema.String,
  qty: Schema.Number
})
export type ChestItem = typeof ChestItemSchema.Type

export const PlacedPieceSchema = Schema.Struct({
  id: Schema.String,
  kind: PieceKindSchema,
  x: Schema.Number,
  y: Schema.Number,
  z: Schema.Number,
  rotY: Schema.Number,
  ownerActorId: Schema.String,
  ownerName: Schema.String,
  createdAtMs: Schema.Number,
  colorHex: Schema.optional(Schema.String)
})
export type PlacedPiece = typeof PlacedPieceSchema.Type

export const ChestStateSchema = Schema.Struct({
  pieceId: Schema.String,
  label: Schema.String,
  ownerActorId: Schema.String,
  ownerName: Schema.String,
  locked: Schema.Boolean,
  items: Schema.Array(ChestItemSchema)
})
export type ChestState = typeof ChestStateSchema.Type

export const WorldMemberSchema = Schema.Struct({
  actorId: Schema.String,
  displayName: Schema.String,
  pubKey: Schema.String,
  role: RoleSchema,
  joinedAtMs: Schema.Number
})
export type WorldMember = typeof WorldMemberSchema.Type

export const BanRecordSchema = Schema.Struct({
  actorId: Schema.String,
  pubKey: Schema.String,
  displayName: Schema.String,
  bannedBy: Schema.String,
  reason: Schema.String,
  bannedAtMs: Schema.Number
})
export type BanRecord = typeof BanRecordSchema.Type

export const ClaimBoxSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  ownerActorId: Schema.String,
  ownerName: Schema.String,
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
export type ClaimBox = typeof ClaimBoxSchema.Type

export const AuditActionSchema = Schema.Literals([
  "PlacePiece",
  "BreakPiece",
  "ChestPut",
  "ChestTake",
  "ChestToggleLock",
  "CreateClaim",
  "RemoveClaim",
  "SetRole",
  "BanActor",
  "UndoActorActions",
  "SetAccessState",
  "SetWorldSchedule",
  "SetAccessGate",
  "SetModPack",
  "TriggerStreamEvent",
  "RestoreBackup"
])
export type AuditAction = typeof AuditActionSchema.Type

export const AuditEntrySchema = Schema.Struct({
  seq: Schema.Number,
  wallTimeMs: Schema.Number,
  tick: Schema.Number,
  actorId: Schema.String,
  actorName: Schema.String,
  action: AuditActionSchema,
  targetId: Schema.String,
  x: Schema.Number,
  y: Schema.Number,
  z: Schema.Number,
  summary: Schema.String,
  beforeJson: Schema.String,
  afterJson: Schema.String,
  undone: Schema.Boolean
})
export type AuditEntry = typeof AuditEntrySchema.Type

export const ModPackSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  gravity: Schema.Number,
  jumpVelocity: Schema.Number,
  moveSpeed: Schema.Number,
  roverTint: Schema.Tuple([Schema.Number, Schema.Number, Schema.Number, Schema.Number]),
  skyTint: Schema.Tuple([Schema.Number, Schema.Number, Schema.Number, Schema.Number]),
  ambientProvenance: Schema.Literals(["openagents-owned", "procedural-synth", "mod-unverified"]),
  customItems: Schema.Array(ChestItemSchema)
})
export type ModPack = typeof ModPackSchema.Type

export const PlayerStateSchema = Schema.Struct({
  actorId: Schema.String,
  displayName: Schema.String,
  role: RoleSchema,
  x: Schema.Number,
  y: Schema.Number,
  z: Schema.Number,
  vx: Schema.Number,
  vy: Schema.Number,
  vz: Schema.Number,
  yaw: Schema.Number,
  grounded: Schema.Boolean,
  connected: Schema.Boolean,
  inReconnectHold: Schema.Boolean,
  inventory: Schema.Array(ChestItemSchema),
  lastProcessedSeq: Schema.optional(Schema.Number)
})
export type PlayerState = typeof PlayerStateSchema.Type

export const StreamChatMessageSchema = Schema.Struct({
  id: Schema.String,
  source: Schema.Literals(["twitch", "demo", "system"]),
  channel: Schema.String,
  sender: Schema.String,
  badge: Schema.optional(Schema.String),
  text: Schema.String,
  triggeredEvent: Schema.optional(StreamTriggerSchema),
  wallTimeMs: Schema.Number
})
export type StreamChatMessage = typeof StreamChatMessageSchema.Type

export const WorldManifestSchema = Schema.Struct({
  worldId: Schema.String,
  name: Schema.String,
  seed: Schema.String,
  generatorVersion: Schema.Number,
  schemaVersion: Schema.Number,
  terrainDigest: Schema.optional(Schema.String),
  migratedFromSchemaVersion: Schema.optional(Schema.Number),
  worldRev: Schema.Number,
  modPackId: Schema.String,
  accessState: AccessStateSchema,
  schedule: Schema.optional(WorldScheduleSchema),
  accessGate: Schema.optional(AccessGatePolicySchema),
  nightMode: Schema.Boolean,
  autoOwnership: Schema.Boolean,
  triggersPaused: Schema.Boolean,
  remixedFrom: Schema.optional(Schema.String),
  ownerActorId: Schema.String,
  ownerName: Schema.String,
  inviteCode: Schema.String,
  customAssets: Schema.optional(Schema.Array(CustomAssetRefSchema)),
  customModPacks: Schema.optional(Schema.Array(ModPackSchema)),
  modScripts: Schema.optional(Schema.Array(ModScriptManifestSchema)),
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})
export type WorldManifest = typeof WorldManifestSchema.Type

export const WorldSnapshotSchema = Schema.Struct({
  manifest: WorldManifestSchema,
  tick: Schema.Number,
  nextAuditSeq: Schema.Number,
  pieces: Schema.Array(PlacedPieceSchema),
  chests: Schema.Array(ChestStateSchema),
  members: Schema.Array(WorldMemberSchema),
  bans: Schema.Array(BanRecordSchema),
  claims: Schema.Array(ClaimBoxSchema),
  auditLog: Schema.Array(AuditEntrySchema),
  players: Schema.Array(PlayerStateSchema),
  streamChat: Schema.Array(StreamChatMessageSchema)
})
export type WorldSnapshot = typeof WorldSnapshotSchema.Type

export const ParentApprovalRequestSchema = Schema.Struct({
  requestId: Schema.String,
  worldId: Schema.String,
  worldName: Schema.String,
  inviteCode: Schema.String,
  childActorId: Schema.String,
  childName: Schema.String,
  status: Schema.Literals(["pending", "approved", "denied"]),
  createdAtMs: Schema.Number,
  resolvedAtMs: Schema.optional(Schema.Number),
  hostActorId: Schema.optional(Schema.String),
  hostName: Schema.optional(Schema.String),
  parentContact: Schema.optional(Schema.String),
  expiresAtMs: Schema.optional(Schema.Number),
  scope: Schema.optional(ParentPermissionScopeSchema),
  grantId: Schema.optional(Schema.String)
})
export type ParentApprovalRequest = typeof ParentApprovalRequestSchema.Type

export const StarterPieceSchema = Schema.Struct({
  id: Schema.String,
  kind: PieceKindSchema,
  x: Schema.Number,
  y: Schema.Number,
  z: Schema.Number,
  rotY: Schema.Number,
  colorHex: Schema.optional(Schema.String)
})

export const StarterChestSchema = Schema.Struct({
  pieceId: Schema.String,
  label: Schema.String,
  locked: Schema.Boolean,
  items: Schema.Array(ChestItemSchema)
})

export const StarterTemplateSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  seed: Schema.String,
  modPackId: Schema.String,
  glbAssets: Schema.Array(Schema.String),
  pieces: Schema.Array(StarterPieceSchema),
  chests: Schema.Array(StarterChestSchema)
})
export type StarterTemplate = typeof StarterTemplateSchema.Type

/**
 * Pluggable game content pack loaded at runtime so proprietary games (e.g. private
 * studios/IP) can supply branding, GLB assets, starter worlds, and data-pack mods
 * without forking the Apache-2.0 OpenAgents GameBuilder engine.
 */
export const WorldContentPackSchema = Schema.Struct({
  id: Schema.String,
  brandTitle: Schema.String,
  defaultWorldName: Schema.String,
  defaultSeed: Schema.String,
  botAssetLabel: Schema.String,
  botGlbPath: Schema.String,
  defaultModPackId: Schema.String,
  alternateModPackId: Schema.String,
  modPacks: Schema.Array(ModPackSchema),
  starterTemplates: Schema.Array(StarterTemplateSchema)
})
export type WorldContentPack = typeof WorldContentPackSchema.Type

export const MOD_PACKS: Readonly<Record<string, ModPack>> = {
  "vanilla-mars": {
    id: "vanilla-mars",
    name: "Vanilla Mars",
    description: "Standard Martian gravity (-18 m/s²), classic outpost engineering.",
    gravity: -18.0,
    jumpVelocity: 7.8,
    moveSpeed: 7.5,
    roverTint: [0.22, 0.78, 0.94, 1.0],
    skyTint: [0.16, 0.08, 0.06, 1.0],
    ambientProvenance: "procedural-synth",
    customItems: []
  },
  "low-grav-mars": {
    id: "low-grav-mars",
    name: "Low-Grav Mars",
    description: "Data-Pack Mod: 0.36× gravity, super jumps, nebula sky, Quantum Thruster items.",
    gravity: -6.5,
    jumpVelocity: 11.4,
    moveSpeed: 10.2,
    roverTint: [0.95, 0.42, 0.88, 1.0],
    skyTint: [0.06, 0.09, 0.2, 1.0],
    ambientProvenance: "procedural-synth",
    customItems: [
      { itemId: "quantum_thruster", name: "Quantum Thruster", qty: 1 },
      { itemId: "plasma_cell", name: "Plasma Cell", qty: 2 }
    ]
  }
}

export const STARTER_TEMPLATES: ReadonlyArray<StarterTemplate> = [
  {
    id: "mars-solar-farm",
    name: "Mars Solar Farm Starter",
    description:
      "Ready-made frontier outpost with imported binary GLB utility bot, solar array, shelter walls, and starter supply chest.",
    seed: "MARS-SOLAR-1",
    modPackId: "vanilla-mars",
    glbAssets: ["/assets/bot.glb"],
    pieces: [
      { id: "starter-pad-1", kind: "rover_pad", x: 0, y: 0, z: 0, rotY: 0 },
      { id: "starter-solar-1", kind: "solar_panel", x: -6, y: 0, z: -5, rotY: 0 },
      { id: "starter-solar-2", kind: "solar_panel", x: -3, y: 0, z: -5, rotY: 0 },
      { id: "starter-solar-3", kind: "solar_panel", x: 3, y: 0, z: -5, rotY: 0 },
      { id: "starter-solar-4", kind: "solar_panel", x: 6, y: 0, z: -5, rotY: 0 },
      { id: "starter-hab-1", kind: "hab_wall", x: -4, y: 0, z: 4, rotY: 0 },
      { id: "starter-hab-2", kind: "hab_wall", x: -2, y: 0, z: 4, rotY: 0 },
      { id: "starter-beacon-1", kind: "beacon", x: 6, y: 0, z: 4, rotY: 0 },
      { id: "starter-chest-public", kind: "chest", x: 2, y: 0, z: 2, rotY: 0 }
    ],
    chests: [
      {
        pieceId: "starter-chest-public",
        label: "Community Solar Chest (Unlocked)",
        locked: false,
        items: [
          { itemId: "battery_cell", name: "Battery Cell", qty: 6 },
          { itemId: "solar_shard", name: "Solar Shard", qty: 4 },
          { itemId: "power_core", name: "Power Core", qty: 2 }
        ]
      }
    ]
  },
  {
    id: "mars-42-frontier",
    name: "Mars-42 Frontier",
    description: "Deterministic Mars-42 basin with starter community chest and open build plateau.",
    seed: "MARS-42",
    modPackId: "vanilla-mars",
    glbAssets: ["/assets/bot.glb"],
    pieces: [
      { id: "m42-chest-public", kind: "chest", x: 3, y: 0, z: 1, rotY: 0 },
      { id: "m42-beacon-1", kind: "beacon", x: -5, y: 0, z: -4, rotY: 0 }
    ],
    chests: [
      {
        pieceId: "m42-chest-public",
        label: "Outpost Chest (Unlocked)",
        locked: false,
        items: [
          { itemId: "battery_cell", name: "Battery Cell", qty: 5 },
          { itemId: "mars_ore", name: "Mars Ore", qty: 8 }
        ]
      }
    ]
  }
]

export const DEFAULT_CONTENT_PACK: WorldContentPack = {
  id: "openagents-frontier",
  brandTitle: "GAMEBUILDER WORLDS",
  defaultWorldName: "Mars-42 Outpost",
  defaultSeed: "MARS-42",
  botAssetLabel: "BOT GLB",
  botGlbPath: "/assets/bot.glb",
  defaultModPackId: "vanilla-mars",
  alternateModPackId: "low-grav-mars",
  modPacks: Object.values(MOD_PACKS),
  starterTemplates: STARTER_TEMPLATES
}

export const getModPack = (
  id: string,
  pack: WorldContentPack = DEFAULT_CONTENT_PACK,
  customModPacks?: ReadonlyArray<ModPack> | undefined
): ModPack =>
  customModPacks?.find((m) => m.id === id) ??
  pack.modPacks.find((m) => m.id === id) ??
  MOD_PACKS[id] ??
  MOD_PACKS["vanilla-mars"]!

export const getStarterTemplate = (
  id: string,
  pack: WorldContentPack = DEFAULT_CONTENT_PACK
): StarterTemplate | undefined =>
  pack.starterTemplates.find((t) => t.id === id) ?? STARTER_TEMPLATES.find((t) => t.id === id)
