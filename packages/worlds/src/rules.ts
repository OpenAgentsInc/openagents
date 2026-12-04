/**
 * Authoritative pure-TS simulation rules for OpenAgents GameBuilder Worlds.
 * Runs identically in the Browser (offline + prediction), Vitest (headless E2E),
 * and Cloud Run World Hosts.
 */

import { Schema } from "effect"
import {
  aabbFromCenterHalf,
  computeCanonicalHash,
  pointInAabb,
  stepKinematicCapsule,
  type Aabb3,
  type InputFrame
} from "@openagentsinc/effect-3d/sim"
import {
  AccessStateSchema,
  DEFAULT_CONTENT_PACK,
  PieceKindSchema,
  RoleSchema,
  StreamTriggerSchema,
  WorldSnapshotSchema,
  getModPack,
  getStarterTemplate,
  type AuditAction,
  type AuditEntry,
  type BanRecord,
  type ChestItem,
  type ChestState,
  type ClaimBox,
  type PieceKind,
  type PlacedPiece,
  type PlayerState,
  type Role,
  type StreamChatMessage,
  type WorldContentPack,
  type WorldManifest,
  type WorldMember,
  type WorldSnapshot
} from "./schema.ts"
import { sampleTerrainHeight } from "./generator.ts"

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
  SetModPackCommandSchema,
  TriggerStreamEventCommandSchema,
  SetTriggersPausedCommandSchema
])
export type WorldCommand = typeof WorldCommandSchema.Type

export interface WorldSimState {
  readonly manifest: WorldManifest
  readonly tick: number
  readonly nextAuditSeq: number
  readonly pieces: Readonly<Record<string, PlacedPiece>>
  readonly chests: Readonly<Record<string, ChestState>>
  readonly members: Readonly<Record<string, WorldMember>>
  readonly bans: Readonly<Record<string, BanRecord>>
  readonly claims: Readonly<Record<string, ClaimBox>>
  readonly auditLog: ReadonlyArray<AuditEntry>
  readonly players: Readonly<Record<string, PlayerState>>
  readonly streamChat: ReadonlyArray<StreamChatMessage>
  readonly lastTriggerByKindMs: Readonly<Record<string, number>>
  readonly lastTriggerBySenderMs: Readonly<Record<string, number>>
}

export interface CommandOutcome {
  readonly state: WorldSimState
  readonly ok: boolean
  readonly reason?: string | undefined
  readonly auditEntry?: AuditEntry | undefined
  readonly audioCue?: string | undefined
  readonly kickedActors?: ReadonlyArray<string> | undefined
  readonly undoCount?: number | undefined
}

const DEFAULT_STARTER_INVENTORY: ReadonlyArray<ChestItem> = [
  { itemId: "battery_cell", name: "Battery Cell", qty: 4 },
  { itemId: "solar_shard", name: "Solar Shard", qty: 4 },
  { itemId: "power_core", name: "Power Core", qty: 2 }
]

export const pieceHalfExtents = (kind: PieceKind): readonly [number, number, number] => {
  switch (kind) {
    case "hab_wall":
      return [1.0, 1.1, 0.35]
    case "solar_panel":
      return [1.15, 0.55, 0.85]
    case "chest":
      return [0.55, 0.45, 0.45]
    case "beacon":
      return [0.4, 1.8, 0.4]
    case "bridge":
      return [1.4, 0.2, 1.4]
    case "rover_pad":
      return [2.2, 0.15, 2.2]
    case "supply_crate":
      return [0.65, 0.65, 0.65]
    case "battery_pedestal":
      return [0.45, 0.65, 0.45]
  }
}

export const pieceToAabb = (piece: PlacedPiece): Aabb3 => {
  const [hx, hy, hz] = pieceHalfExtents(piece.kind)
  return aabbFromCenterHalf(piece.x, piece.y + hy, piece.z, hx, hy, hz, piece.id)
}

export const isAdminRole = (role: Role | undefined): boolean =>
  role === "owner" || role === "co_owner"

export const isModRole = (role: Role | undefined): boolean =>
  role === "owner" || role === "co_owner" || role === "moderator"

export const getActorRole = (state: WorldSimState, actorId: string): Role => {
  if (actorId === state.manifest.ownerActorId) return "owner"
  return state.members[actorId]?.role ?? "builder"
}

export const isActorBanned = (state: WorldSimState, actorId: string, pubKey?: string): boolean => {
  if (state.bans[actorId]) return true
  if (pubKey) {
    for (const ban of Object.values(state.bans)) {
      if (ban.pubKey && ban.pubKey === pubKey) return true
    }
  }
  return false
}

export interface CreateWorldOptions {
  readonly worldId: string
  readonly name: string
  readonly seed: string
  readonly ownerActorId: string
  readonly ownerName: string
  readonly ownerPubKey?: string | undefined
  readonly inviteCode: string
  readonly starterTemplateId?: string | undefined
  readonly contentPack?: WorldContentPack | undefined
  readonly nowMs?: number | undefined
}

export const createWorldState = (options: CreateWorldOptions): WorldSimState => {
  const now = options.nowMs ?? 1700000000000
  const pack = options.contentPack ?? DEFAULT_CONTENT_PACK
  const template = options.starterTemplateId ? getStarterTemplate(options.starterTemplateId, pack) : undefined
  const seed = template ? template.seed : options.seed.trim() || pack.defaultSeed

  const manifest: WorldManifest = {
    worldId: options.worldId,
    name: options.name.trim() || (template ? template.name : `Mars Outpost (${seed})`),
    seed,
    generatorVersion: 1,
    schemaVersion: 1,
    worldRev: 1,
    modPackId: template?.modPackId ?? pack.defaultModPackId,
    accessState: "open",
    nightMode: false,
    autoOwnership: true,
    triggersPaused: false,
    ...(template ? { remixedFrom: template.id } : {}),
    ownerActorId: options.ownerActorId,
    ownerName: options.ownerName,
    inviteCode: options.inviteCode,
    createdAtMs: now,
    updatedAtMs: now
  }

  const pieces: Record<string, PlacedPiece> = {}
  const chests: Record<string, ChestState> = {}

  if (template) {
    for (const p of template.pieces) {
      const groundY = sampleTerrainHeight(seed, p.x, p.z, manifest.generatorVersion)
      pieces[p.id] = {
        ...p,
        y: p.y === 0 ? groundY : p.y,
        ownerActorId: options.ownerActorId,
        ownerName: options.ownerName,
        createdAtMs: now
      }
    }
    for (const c of template.chests) {
      chests[c.pieceId] = {
        pieceId: c.pieceId,
        label: c.label,
        ownerActorId: options.ownerActorId,
        ownerName: options.ownerName,
        locked: c.locked,
        items: c.items.map((it) => ({ ...it }))
      }
    }
  }

  const members: Record<string, WorldMember> = {
    [options.ownerActorId]: {
      actorId: options.ownerActorId,
      displayName: options.ownerName,
      pubKey: options.ownerPubKey ?? `pub:${options.ownerActorId}`,
      role: "owner",
      joinedAtMs: now
    }
  }

  const spawnY = sampleTerrainHeight(seed, 0, 3.2, manifest.generatorVersion)
  const players: Record<string, PlayerState> = {
    [options.ownerActorId]: {
      actorId: options.ownerActorId,
      displayName: options.ownerName,
      role: "owner",
      x: 0,
      y: spawnY,
      z: 3.2,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: 0,
      grounded: true,
      connected: true,
      inReconnectHold: false,
      inventory: DEFAULT_STARTER_INVENTORY.map((i) => ({ ...i }))
    }
  }

  return {
    manifest,
    tick: 0,
    nextAuditSeq: 1,
    pieces,
    chests,
    members,
    bans: {},
    claims: {},
    auditLog: [],
    players,
    streamChat: [],
    lastTriggerByKindMs: {},
    lastTriggerBySenderMs: {}
  }
}

export const joinOrResumePlayer = (
  state: WorldSimState,
  actorId: string,
  displayName: string,
  pubKey: string,
  nowMs: number
): { readonly state: WorldSimState; readonly ok: boolean; readonly reason?: string | undefined } => {
  if (isActorBanned(state, actorId, pubKey)) {
    return { state, ok: false, reason: "You are banned from this world." }
  }
  const role = getActorRole(state, actorId)
  if (state.manifest.accessState === "locked" && !isAdminRole(role)) {
    return { state, ok: false, reason: "World is currently locked by the owner." }
  }

  const members: Record<string, WorldMember> = { ...state.members }
  if (!members[actorId]) {
    members[actorId] = {
      actorId,
      displayName,
      pubKey,
      role,
      joinedAtMs: nowMs
    }
  } else {
    members[actorId] = { ...members[actorId]!, displayName, pubKey }
  }

  const players: Record<string, PlayerState> = { ...state.players }
  const existing = players[actorId]
  if (existing) {
    players[actorId] = {
      ...existing,
      displayName,
      role: members[actorId]!.role,
      connected: true,
      inReconnectHold: false
    }
  } else {
    const idx = Object.keys(players).length
    const spawnX = ((idx % 5) - 2) * 1.4
    const spawnZ = 3.2 + Math.floor(idx / 5) * 1.5
    const spawnY = sampleTerrainHeight(state.manifest.seed, spawnX, spawnZ, state.manifest.generatorVersion)
    players[actorId] = {
      actorId,
      displayName,
      role: members[actorId]!.role,
      x: spawnX,
      y: spawnY,
      z: spawnZ,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: 0,
      grounded: true,
      connected: true,
      inReconnectHold: false,
      inventory: DEFAULT_STARTER_INVENTORY.map((i) => ({ ...i }))
    }
  }

  return {
    ok: true,
    state: {
      ...state,
      members,
      players
    }
  }
}

export const markPlayerConnectionState = (
  state: WorldSimState,
  actorId: string,
  connected: boolean,
  inReconnectHold: boolean
): WorldSimState => {
  const existing = state.players[actorId]
  if (!existing) return state
  return {
    ...state,
    players: {
      ...state.players,
      [actorId]: {
        ...existing,
        connected,
        inReconnectHold
      }
    }
  }
}

export const stepWorldTick = (
  state: WorldSimState,
  tick: number,
  dt: number,
  inputs: ReadonlyArray<InputFrame>,
  contentPack: WorldContentPack = DEFAULT_CONTENT_PACK
): WorldSimState => {
  const mod = getModPack(state.manifest.modPackId, contentPack)
  const colliders = Object.values(state.pieces).map(pieceToAabb)
  const sampleH = (x: number, z: number) =>
    sampleTerrainHeight(state.manifest.seed, x, z, state.manifest.generatorVersion)

  const inputByActor = new Map<string, InputFrame>()
  for (const frame of inputs) {
    inputByActor.set(frame.actorId, frame)
  }

  const nextPlayers: Record<string, PlayerState> = {}
  for (const [actorId, p] of Object.entries(state.players)) {
    const frame = inputByActor.get(actorId)
    if (!p.connected && !frame) {
      nextPlayers[actorId] = p
      continue
    }
    const stepped = stepKinematicCapsule(
      {
        x: p.x,
        y: p.y,
        z: p.z,
        vx: p.vx,
        vy: p.vy,
        vz: p.vz,
        yaw: p.yaw,
        grounded: p.grounded
      },
      frame
        ? { moveX: frame.moveX, moveZ: frame.moveZ, jump: frame.jump, yaw: frame.yaw }
        : { moveX: 0, moveZ: 0, jump: false, yaw: p.yaw },
      dt,
      sampleH,
      colliders,
      {
        gravity: mod.gravity,
        jumpVelocity: mod.jumpVelocity,
        moveSpeed: mod.moveSpeed
      }
    )
    nextPlayers[actorId] = {
      ...p,
      ...stepped
    }
  }

  return {
    ...state,
    tick,
    players: nextPlayers
  }
}

const addInventoryItem = (
  items: ReadonlyArray<ChestItem>,
  itemId: string,
  name: string,
  qty: number
): ReadonlyArray<ChestItem> => {
  const out = items.map((i) => ({ ...i }))
  const found = out.find((i) => i.itemId === itemId)
  if (found) {
    found.qty += qty
  } else {
    out.push({ itemId, name, qty })
  }
  return out.filter((i) => i.qty > 0)
}

const removeInventoryItem = (
  items: ReadonlyArray<ChestItem>,
  itemId: string,
  qty: number
): { readonly ok: boolean; readonly removedName: string; readonly items: ReadonlyArray<ChestItem> } => {
  const out = items.map((i) => ({ ...i }))
  const found = out.find((i) => i.itemId === itemId)
  if (!found || found.qty < qty) {
    return { ok: false, removedName: itemId, items }
  }
  const removedName = found.name
  found.qty -= qty
  return { ok: true, removedName, items: out.filter((i) => i.qty > 0) }
}

const findBlockingClaim = (
  state: WorldSimState,
  actorId: string,
  x: number,
  y: number,
  z: number,
  check: "noBreak" | "noPlace" | "noChestLoot"
): ClaimBox | undefined => {
  const role = getActorRole(state, actorId)
  if (isAdminRole(role)) return undefined
  for (const claim of Object.values(state.claims)) {
    if (!claim[check]) continue
    if (claim.ownerActorId === actorId) continue
    if (claim.allowedActors.includes(actorId)) continue
    const box: Aabb3 = {
      minX: Math.min(claim.x0, claim.x1),
      minY: Math.min(claim.y0, claim.y1),
      minZ: Math.min(claim.z0, claim.z1),
      maxX: Math.max(claim.x0, claim.x1),
      maxY: Math.max(claim.y0, claim.y1),
      maxZ: Math.max(claim.z0, claim.z1)
    }
    if (pointInAabb(x, y, z, box)) return claim
  }
  return undefined
}

const appendAudit = (
  state: WorldSimState,
  action: AuditAction,
  actorId: string,
  actorName: string,
  wallTimeMs: number,
  targetId: string,
  x: number,
  y: number,
  z: number,
  summary: string,
  beforeObj: unknown,
  afterObj: unknown
): { readonly entry: AuditEntry; readonly auditLog: ReadonlyArray<AuditEntry>; readonly nextAuditSeq: number } => {
  const entry: AuditEntry = {
    seq: state.nextAuditSeq,
    wallTimeMs,
    tick: state.tick,
    actorId,
    actorName,
    action,
    targetId,
    x: Math.round(x * 100) / 100,
    y: Math.round(y * 100) / 100,
    z: Math.round(z * 100) / 100,
    summary,
    beforeJson: JSON.stringify(beforeObj ?? null),
    afterJson: JSON.stringify(afterObj ?? null),
    undone: false
  }
  return {
    entry,
    auditLog: [...state.auditLog, entry],
    nextAuditSeq: state.nextAuditSeq + 1
  }
}

const applyUndoForActor = (
  state: WorldSimState,
  targetActorId: string,
  nowMs: number,
  windowMs: number
): {
  readonly pieces: Record<string, PlacedPiece>
  readonly chests: Record<string, ChestState>
  readonly players: Record<string, PlayerState>
  readonly auditLog: ReadonlyArray<AuditEntry>
  readonly undoneCount: number
} => {
  const cutoff = nowMs - Math.max(0, windowMs)
  const pieces: Record<string, PlacedPiece> = { ...state.pieces }
  const chests: Record<string, ChestState> = {}
  for (const [k, v] of Object.entries(state.chests)) {
    chests[k] = { ...v, items: v.items.map((i) => ({ ...i })) }
  }
  const players: Record<string, PlayerState> = {}
  for (const [k, v] of Object.entries(state.players)) {
    players[k] = { ...v, inventory: v.inventory.map((i) => ({ ...i })) }
  }

  const updatedLog = state.auditLog.map((e) => ({ ...e }))
  let undoneCount = 0

  for (let i = updatedLog.length - 1; i >= 0; i--) {
    const entry = updatedLog[i]!
    if (entry.undone) continue
    if (entry.actorId !== targetActorId) continue
    if (entry.wallTimeMs < cutoff) continue

    if (entry.action === "PlacePiece") {
      delete pieces[entry.targetId]
      delete chests[entry.targetId]
      entry.undone = true
      undoneCount += 1
    } else if (entry.action === "BreakPiece") {
      const before = JSON.parse(entry.beforeJson) as { piece?: PlacedPiece; chest?: ChestState } | null
      if (before?.piece) {
        pieces[before.piece.id] = before.piece
      }
      if (before?.chest) {
        chests[before.chest.pieceId] = before.chest
      }
      entry.undone = true
      undoneCount += 1
    } else if (entry.action === "ChestTake") {
      const after = JSON.parse(entry.afterJson) as { itemId: string; itemName: string; qty: number } | null
      const chest = chests[entry.targetId]
      if (chest && after) {
        chests[entry.targetId] = {
          ...chest,
          items: addInventoryItem(chest.items, after.itemId, after.itemName, after.qty)
        }
        const thief = players[targetActorId]
        if (thief) {
          players[targetActorId] = {
            ...thief,
            inventory: removeInventoryItem(thief.inventory, after.itemId, after.qty).items
          }
        }
      }
      entry.undone = true
      undoneCount += 1
    } else if (entry.action === "ChestPut") {
      const after = JSON.parse(entry.afterJson) as { itemId: string; itemName: string; qty: number } | null
      const chest = chests[entry.targetId]
      if (chest && after) {
        chests[entry.targetId] = {
          ...chest,
          items: removeInventoryItem(chest.items, after.itemId, after.qty).items
        }
      }
      entry.undone = true
      undoneCount += 1
    }
  }

  return { pieces, chests, players, auditLog: updatedLog, undoneCount }
}

export const applyWorldCommand = (
  state: WorldSimState,
  rawCmd: WorldCommand,
  contentPack: WorldContentPack = DEFAULT_CONTENT_PACK
): CommandOutcome => {
  const cmd = Schema.decodeUnknownSync(WorldCommandSchema)(rawCmd)
  const role = getActorRole(state, cmd.actorId)

  if (cmd.kind !== "TriggerStreamEvent" && isActorBanned(state, cmd.actorId)) {
    return { state, ok: false, reason: "You are banned from this world.", audioCue: "protected_buzz" }
  }

  if (
    state.manifest.accessState === "locked" &&
    !isAdminRole(role) &&
    cmd.kind !== "TriggerStreamEvent"
  ) {
    return { state, ok: false, reason: "World is locked by the owner.", audioCue: "protected_buzz" }
  }

  switch (cmd.kind) {
    case "PlacePiece": {
      if (role === "visitor") {
        return { state, ok: false, reason: "Visitors cannot build in this world.", audioCue: "protected_buzz" }
      }
      const groundY = sampleTerrainHeight(state.manifest.seed, cmd.x, cmd.z, state.manifest.generatorVersion)
      const y = cmd.y ?? groundY
      const blocking = findBlockingClaim(state, cmd.actorId, cmd.x, y + 0.5, cmd.z, "noPlace")
      if (blocking) {
        return {
          state,
          ok: false,
          reason: `Protected zone "${blocking.label}" by ${blocking.ownerName}`,
          audioCue: "protected_buzz"
        }
      }

      const piece: PlacedPiece = {
        id: cmd.pieceId,
        kind: cmd.pieceKind,
        x: Math.round(cmd.x * 100) / 100,
        y: Math.round(y * 100) / 100,
        z: Math.round(cmd.z * 100) / 100,
        rotY: cmd.rotY ?? 0,
        ownerActorId: cmd.actorId,
        ownerName: cmd.actorName,
        createdAtMs: cmd.wallTimeMs
      }

      const nextPieces = { ...state.pieces, [piece.id]: piece }
      const nextChests = { ...state.chests }
      if (cmd.pieceKind === "chest") {
        nextChests[piece.id] = {
          pieceId: piece.id,
          label: cmd.chestLabel ?? `${cmd.actorName}'s Chest`,
          ownerActorId: cmd.actorId,
          ownerName: cmd.actorName,
          locked: cmd.lockedChest ?? state.manifest.autoOwnership,
          items: []
        }
      }

      const audit = appendAudit(
        state,
        "PlacePiece",
        cmd.actorId,
        cmd.actorName,
        cmd.wallTimeMs,
        piece.id,
        piece.x,
        piece.y,
        piece.z,
        `${cmd.actorName} placed ${piece.kind}`,
        null,
        piece
      )

      return {
        ok: true,
        audioCue: "place",
        auditEntry: audit.entry,
        state: {
          ...state,
          manifest: { ...state.manifest, worldRev: state.manifest.worldRev + 1, updatedAtMs: cmd.wallTimeMs },
          pieces: nextPieces,
          chests: nextChests,
          auditLog: audit.auditLog,
          nextAuditSeq: audit.nextAuditSeq
        }
      }
    }

    case "BreakPiece": {
      const existing = state.pieces[cmd.pieceId]
      if (!existing) {
        return { state, ok: false, reason: "Piece not found." }
      }
      if (
        state.manifest.autoOwnership &&
        existing.ownerActorId !== cmd.actorId &&
        !isAdminRole(role)
      ) {
        return {
          state,
          ok: false,
          reason: `Protected by ${existing.ownerName}`,
          audioCue: "protected_buzz"
        }
      }
      const blocking = findBlockingClaim(state, cmd.actorId, existing.x, existing.y + 0.5, existing.z, "noBreak")
      if (blocking) {
        return {
          state,
          ok: false,
          reason: `Protected zone "${blocking.label}" by ${blocking.ownerName}`,
          audioCue: "protected_buzz"
        }
      }

      const nextPieces = { ...state.pieces }
      delete nextPieces[cmd.pieceId]
      const prevChest = state.chests[cmd.pieceId]
      const nextChests = { ...state.chests }
      delete nextChests[cmd.pieceId]

      const audit = appendAudit(
        state,
        "BreakPiece",
        cmd.actorId,
        cmd.actorName,
        cmd.wallTimeMs,
        existing.id,
        existing.x,
        existing.y,
        existing.z,
        `${cmd.actorName} broke ${existing.kind}`,
        { piece: existing, chest: prevChest },
        null
      )

      return {
        ok: true,
        audioCue: "break",
        auditEntry: audit.entry,
        state: {
          ...state,
          manifest: { ...state.manifest, worldRev: state.manifest.worldRev + 1, updatedAtMs: cmd.wallTimeMs },
          pieces: nextPieces,
          chests: nextChests,
          auditLog: audit.auditLog,
          nextAuditSeq: audit.nextAuditSeq
        }
      }
    }

    case "ChestPut": {
      const chest = state.chests[cmd.pieceId]
      const piece = state.pieces[cmd.pieceId]
      if (!chest || !piece) return { state, ok: false, reason: "Chest not found." }
      if (cmd.qty <= 0) return { state, ok: false, reason: "Quantity must be positive." }

      const updatedChest: ChestState = {
        ...chest,
        items: addInventoryItem(chest.items, cmd.itemId, cmd.itemName, cmd.qty)
      }
      const nextPlayers = { ...state.players }
      const actorPlayer = nextPlayers[cmd.actorId]
      if (actorPlayer) {
        const rem = removeInventoryItem(actorPlayer.inventory, cmd.itemId, cmd.qty)
        if (rem.ok) {
          nextPlayers[cmd.actorId] = { ...actorPlayer, inventory: rem.items }
        }
      }

      const audit = appendAudit(
        state,
        "ChestPut",
        cmd.actorId,
        cmd.actorName,
        cmd.wallTimeMs,
        chest.pieceId,
        piece.x,
        piece.y,
        piece.z,
        `${cmd.actorName} stored ${cmd.qty}× ${cmd.itemName} in ${chest.label}`,
        chest.items,
        { itemId: cmd.itemId, itemName: cmd.itemName, qty: cmd.qty }
      )

      return {
        ok: true,
        audioCue: "chest_open",
        auditEntry: audit.entry,
        state: {
          ...state,
          manifest: { ...state.manifest, worldRev: state.manifest.worldRev + 1, updatedAtMs: cmd.wallTimeMs },
          chests: { ...state.chests, [chest.pieceId]: updatedChest },
          players: nextPlayers,
          auditLog: audit.auditLog,
          nextAuditSeq: audit.nextAuditSeq
        }
      }
    }

    case "ChestTake": {
      const chest = state.chests[cmd.pieceId]
      const piece = state.pieces[cmd.pieceId]
      if (!chest || !piece) return { state, ok: false, reason: "Chest not found." }
      if (cmd.qty <= 0) return { state, ok: false, reason: "Quantity must be positive." }

      if (chest.locked && chest.ownerActorId !== cmd.actorId && !isAdminRole(role)) {
        return {
          state,
          ok: false,
          reason: `Protected by ${chest.ownerName}`,
          audioCue: "protected_buzz"
        }
      }
      const blocking = findBlockingClaim(state, cmd.actorId, piece.x, piece.y + 0.5, piece.z, "noChestLoot")
      if (blocking) {
        return {
          state,
          ok: false,
          reason: `Protected chest zone "${blocking.label}" by ${blocking.ownerName}`,
          audioCue: "protected_buzz"
        }
      }

      const removed = removeInventoryItem(chest.items, cmd.itemId, cmd.qty)
      if (!removed.ok) {
        return { state, ok: false, reason: "Not enough items in chest." }
      }

      const updatedChest: ChestState = { ...chest, items: removed.items }
      const nextPlayers = { ...state.players }
      const actorPlayer = nextPlayers[cmd.actorId]
      if (actorPlayer) {
        nextPlayers[cmd.actorId] = {
          ...actorPlayer,
          inventory: addInventoryItem(actorPlayer.inventory, cmd.itemId, removed.removedName, cmd.qty)
        }
      }

      const audit = appendAudit(
        state,
        "ChestTake",
        cmd.actorId,
        cmd.actorName,
        cmd.wallTimeMs,
        chest.pieceId,
        piece.x,
        piece.y,
        piece.z,
        `${cmd.actorName} took ${cmd.qty}× ${removed.removedName} from ${chest.label}`,
        chest.items,
        { itemId: cmd.itemId, itemName: removed.removedName, qty: cmd.qty }
      )

      return {
        ok: true,
        audioCue: "chest_take",
        auditEntry: audit.entry,
        state: {
          ...state,
          manifest: { ...state.manifest, worldRev: state.manifest.worldRev + 1, updatedAtMs: cmd.wallTimeMs },
          chests: { ...state.chests, [chest.pieceId]: updatedChest },
          players: nextPlayers,
          auditLog: audit.auditLog,
          nextAuditSeq: audit.nextAuditSeq
        }
      }
    }

    case "ChestToggleLock": {
      const chest = state.chests[cmd.pieceId]
      const piece = state.pieces[cmd.pieceId]
      if (!chest || !piece) return { state, ok: false, reason: "Chest not found." }
      if (chest.ownerActorId !== cmd.actorId && !isAdminRole(role)) {
        return { state, ok: false, reason: `Protected by ${chest.ownerName}`, audioCue: "protected_buzz" }
      }
      const updated: ChestState = { ...chest, locked: cmd.locked }
      const audit = appendAudit(
        state,
        "ChestToggleLock",
        cmd.actorId,
        cmd.actorName,
        cmd.wallTimeMs,
        chest.pieceId,
        piece.x,
        piece.y,
        piece.z,
        `${cmd.actorName} ${cmd.locked ? "locked" : "unlocked"} ${chest.label}`,
        { locked: chest.locked },
        { locked: cmd.locked }
      )
      return {
        ok: true,
        audioCue: "place",
        auditEntry: audit.entry,
        state: {
          ...state,
          chests: { ...state.chests, [chest.pieceId]: updated },
          auditLog: audit.auditLog,
          nextAuditSeq: audit.nextAuditSeq
        }
      }
    }

    case "CreateClaim": {
      if (!isAdminRole(role)) {
        return { state, ok: false, reason: "Only Owner or Co-Owner can create protected claims.", audioCue: "protected_buzz" }
      }
      const claim: ClaimBox = {
        id: cmd.claimId,
        label: cmd.label,
        ownerActorId: cmd.actorId,
        ownerName: cmd.actorName,
        x0: cmd.x0,
        y0: cmd.y0,
        z0: cmd.z0,
        x1: cmd.x1,
        y1: cmd.y1,
        z1: cmd.z1,
        noBreak: cmd.noBreak,
        noPlace: cmd.noPlace,
        noChestLoot: cmd.noChestLoot,
        allowedActors: cmd.allowedActors
      }
      const audit = appendAudit(
        state,
        "CreateClaim",
        cmd.actorId,
        cmd.actorName,
        cmd.wallTimeMs,
        claim.id,
        (claim.x0 + claim.x1) / 2,
        claim.y0,
        (claim.z0 + claim.z1) / 2,
        `${cmd.actorName} created protected claim "${claim.label}"`,
        null,
        claim
      )
      return {
        ok: true,
        audioCue: "place",
        auditEntry: audit.entry,
        state: {
          ...state,
          claims: { ...state.claims, [claim.id]: claim },
          auditLog: audit.auditLog,
          nextAuditSeq: audit.nextAuditSeq
        }
      }
    }

    case "SetRole": {
      if (!isAdminRole(role)) {
        return { state, ok: false, reason: "Only Owner or Co-Owner can manage roles.", audioCue: "protected_buzz" }
      }
      if (cmd.targetActorId === state.manifest.ownerActorId) {
        return { state, ok: false, reason: "Cannot change the World Owner's role.", audioCue: "protected_buzz" }
      }
      if (cmd.role === "owner") {
        return { state, ok: false, reason: "Cannot promote another member to Owner." }
      }
      const target = state.members[cmd.targetActorId]
      if (!target) return { state, ok: false, reason: "Member not found." }

      const updatedMember: WorldMember = { ...target, role: cmd.role }
      const nextPlayers = { ...state.players }
      if (nextPlayers[cmd.targetActorId]) {
        nextPlayers[cmd.targetActorId] = { ...nextPlayers[cmd.targetActorId]!, role: cmd.role }
      }

      const audit = appendAudit(
        state,
        "SetRole",
        cmd.actorId,
        cmd.actorName,
        cmd.wallTimeMs,
        cmd.targetActorId,
        0,
        0,
        0,
        `${cmd.actorName} set ${target.displayName} role to ${cmd.role}`,
        { role: target.role },
        { role: cmd.role }
      )
      return {
        ok: true,
        audioCue: "unlock_chime",
        auditEntry: audit.entry,
        state: {
          ...state,
          members: { ...state.members, [cmd.targetActorId]: updatedMember },
          players: nextPlayers,
          auditLog: audit.auditLog,
          nextAuditSeq: audit.nextAuditSeq
        }
      }
    }

    case "BanActor": {
      if (!isAdminRole(role) && !isModRole(role)) {
        return { state, ok: false, reason: "Only Owner, Co-Owner, or Moderator can ban players.", audioCue: "protected_buzz" }
      }
      if (cmd.targetActorId === state.manifest.ownerActorId) {
        return { state, ok: false, reason: "Cannot ban the World Owner." }
      }
      const targetMember = state.members[cmd.targetActorId]
      const targetName = targetMember?.displayName ?? state.players[cmd.targetActorId]?.displayName ?? cmd.targetActorId
      const ban: BanRecord = {
        actorId: cmd.targetActorId,
        pubKey: targetMember?.pubKey ?? `pub:${cmd.targetActorId}`,
        displayName: targetName,
        bannedBy: cmd.actorName,
        reason: cmd.reason,
        bannedAtMs: cmd.wallTimeMs
      }

      let workingState: WorldSimState = {
        ...state,
        bans: { ...state.bans, [cmd.targetActorId]: ban }
      }
      let undoneCount = 0
      if (cmd.undoWindowMs !== undefined && cmd.undoWindowMs > 0) {
        const rolled = applyUndoForActor(workingState, cmd.targetActorId, cmd.wallTimeMs, cmd.undoWindowMs)
        undoneCount = rolled.undoneCount
        workingState = {
          ...workingState,
          pieces: rolled.pieces,
          chests: rolled.chests,
          players: rolled.players,
          auditLog: rolled.auditLog
        }
      }

      const nextPlayers = { ...workingState.players }
      if (nextPlayers[cmd.targetActorId]) {
        nextPlayers[cmd.targetActorId] = {
          ...nextPlayers[cmd.targetActorId]!,
          connected: false,
          inReconnectHold: false
        }
      }

      const audit = appendAudit(
        workingState,
        "BanActor",
        cmd.actorId,
        cmd.actorName,
        cmd.wallTimeMs,
        cmd.targetActorId,
        0,
        0,
        0,
        `${cmd.actorName} banned ${targetName}${undoneCount > 0 ? ` and undid ${undoneCount} actions` : ""}`,
        null,
        { ban, undoneCount }
      )

      return {
        ok: true,
        audioCue: "lock_alarm",
        auditEntry: audit.entry,
        kickedActors: [cmd.targetActorId],
        undoCount: undoneCount,
        state: {
          ...workingState,
          manifest: { ...workingState.manifest, worldRev: workingState.manifest.worldRev + 1, updatedAtMs: cmd.wallTimeMs },
          players: nextPlayers,
          auditLog: audit.auditLog,
          nextAuditSeq: audit.nextAuditSeq
        }
      }
    }

    case "UndoActorActions": {
      if (!isAdminRole(role)) {
        return { state, ok: false, reason: "Only Owner or Co-Owner can run per-player rollback.", audioCue: "protected_buzz" }
      }
      const rolled = applyUndoForActor(state, cmd.targetActorId, cmd.wallTimeMs, cmd.windowMs)
      const workingState: WorldSimState = {
        ...state,
        pieces: rolled.pieces,
        chests: rolled.chests,
        players: rolled.players,
        auditLog: rolled.auditLog
      }
      const audit = appendAudit(
        workingState,
        "UndoActorActions",
        cmd.actorId,
        cmd.actorName,
        cmd.wallTimeMs,
        cmd.targetActorId,
        0,
        0,
        0,
        `${cmd.actorName} rolled back ${rolled.undoneCount} actions by ${cmd.targetActorId}`,
        null,
        { undoneCount: rolled.undoneCount, windowMs: cmd.windowMs }
      )
      return {
        ok: true,
        audioCue: "unlock_chime",
        auditEntry: audit.entry,
        undoCount: rolled.undoneCount,
        state: {
          ...workingState,
          manifest: { ...workingState.manifest, worldRev: workingState.manifest.worldRev + 1, updatedAtMs: cmd.wallTimeMs },
          auditLog: audit.auditLog,
          nextAuditSeq: audit.nextAuditSeq
        }
      }
    }

    case "SetAccessState": {
      if (!isAdminRole(role)) {
        return { state, ok: false, reason: "Only Owner or Co-Owner can lock or open the world.", audioCue: "protected_buzz" }
      }
      const kicked: Array<string> = []
      const nextPlayers: Record<string, PlayerState> = { ...state.players }
      if (cmd.accessState === "locked" && (cmd.kickNonOwners ?? true)) {
        for (const [pid, p] of Object.entries(nextPlayers)) {
          if (!isAdminRole(getActorRole(state, pid)) && p.connected) {
            kicked.push(pid)
            nextPlayers[pid] = { ...p, connected: false, inReconnectHold: false }
          }
        }
      }
      const audit = appendAudit(
        state,
        "SetAccessState",
        cmd.actorId,
        cmd.actorName,
        cmd.wallTimeMs,
        state.manifest.worldId,
        0,
        0,
        0,
        `${cmd.actorName} set world access to ${cmd.accessState}`,
        { accessState: state.manifest.accessState },
        { accessState: cmd.accessState, kicked }
      )
      return {
        ok: true,
        audioCue: cmd.accessState === "locked" ? "lock_alarm" : "unlock_chime",
        auditEntry: audit.entry,
        kickedActors: kicked,
        state: {
          ...state,
          manifest: {
            ...state.manifest,
            accessState: cmd.accessState,
            worldRev: state.manifest.worldRev + 1,
            updatedAtMs: cmd.wallTimeMs
          },
          players: nextPlayers,
          auditLog: audit.auditLog,
          nextAuditSeq: audit.nextAuditSeq
        }
      }
    }

    case "SetModPack": {
      if (!isAdminRole(role)) {
        return { state, ok: false, reason: "Only Owner or Co-Owner can toggle data-pack mods.", audioCue: "protected_buzz" }
      }
      const mod = getModPack(cmd.modPackId, contentPack)
      const nextPlayers: Record<string, PlayerState> = {}
      for (const [pid, p] of Object.entries(state.players)) {
        let inv = p.inventory
        for (const item of mod.customItems) {
          if (!inv.some((i) => i.itemId === item.itemId)) {
            inv = addInventoryItem(inv, item.itemId, item.name, item.qty)
          }
        }
        nextPlayers[pid] = { ...p, inventory: inv }
      }
      const audit = appendAudit(
        state,
        "SetModPack",
        cmd.actorId,
        cmd.actorName,
        cmd.wallTimeMs,
        mod.id,
        0,
        0,
        0,
        `${cmd.actorName} activated mod pack "${mod.name}"`,
        { modPackId: state.manifest.modPackId },
        { modPackId: mod.id }
      )
      return {
        ok: true,
        audioCue: "mod_toggle",
        auditEntry: audit.entry,
        state: {
          ...state,
          manifest: {
            ...state.manifest,
            modPackId: mod.id,
            worldRev: state.manifest.worldRev + 1,
            updatedAtMs: cmd.wallTimeMs
          },
          players: nextPlayers,
          auditLog: audit.auditLog,
          nextAuditSeq: audit.nextAuditSeq
        }
      }
    }

    case "SetTriggersPaused": {
      if (!isAdminRole(role)) {
        return { state, ok: false, reason: "Only Owner or Co-Owner can pause stream triggers." }
      }
      return {
        ok: true,
        state: {
          ...state,
          manifest: { ...state.manifest, triggersPaused: cmd.paused, updatedAtMs: cmd.wallTimeMs }
        }
      }
    }

    case "TriggerStreamEvent": {
      if (state.manifest.triggersPaused) {
        return { state, ok: false, reason: "Stream triggers are currently paused (Panic Pause)." }
      }
      const globalCooldownMs = 4000
      const userCooldownMs = 8000
      const prevGlobal = state.lastTriggerByKindMs[cmd.trigger] ?? 0
      const prevUser = state.lastTriggerBySenderMs[cmd.sender.toLowerCase()] ?? 0
      if (cmd.wallTimeMs - prevGlobal < globalCooldownMs) {
        return { state, ok: false, reason: `Cooldown active for ${cmd.trigger}` }
      }
      if (cmd.wallTimeMs - prevUser < userCooldownMs) {
        return { state, ok: false, reason: `User cooldown active for ${cmd.sender}` }
      }

      const chatMsg: StreamChatMessage = {
        id: cmd.commandId,
        source: cmd.source,
        channel: cmd.channel,
        sender: cmd.sender,
        ...(cmd.badge !== undefined ? { badge: cmd.badge } : {}),
        text: cmd.text,
        triggeredEvent: cmd.trigger,
        wallTimeMs: cmd.wallTimeMs
      }

      const nextPieces = { ...state.pieces }
      const nextChests = { ...state.chests }
      let nextManifest = { ...state.manifest, worldRev: state.manifest.worldRev + 1, updatedAtMs: cmd.wallTimeMs }
      let dropX = 0
      let dropY = 0
      let dropZ = 0
      let targetId = cmd.commandId
      let summary = `Stream chat (${cmd.sender}) triggered ${cmd.trigger}`

      if (cmd.trigger === "!drop") {
        const dropIndex = Object.keys(nextPieces).length
        const angle = (dropIndex * 2.39996) % (Math.PI * 2)
        const radius = 3.5 + (dropIndex % 4) * 1.3
        dropX = Math.round(Math.cos(angle) * radius * 100) / 100
        dropZ = Math.round(Math.sin(angle) * radius * 100) / 100
        dropY = sampleTerrainHeight(state.manifest.seed, dropX, dropZ, state.manifest.generatorVersion)
        targetId = `drop-${cmd.commandId}`
        nextPieces[targetId] = {
          id: targetId,
          kind: "supply_crate",
          x: dropX,
          y: dropY,
          z: dropZ,
          rotY: 0,
          ownerActorId: state.manifest.ownerActorId,
          ownerName: `Stream Drop (${cmd.sender})`,
          createdAtMs: cmd.wallTimeMs,
          colorHex: "#38e8ff"
        }
        nextChests[targetId] = {
          pieceId: targetId,
          label: `Supply Drop from ${cmd.sender}`,
          ownerActorId: state.manifest.ownerActorId,
          ownerName: cmd.sender,
          locked: false,
          items: [
            { itemId: "battery_cell", name: "Battery Cell", qty: 3 },
            { itemId: "power_core", name: "Power Core", qty: 2 }
          ]
        }
        summary = `${cmd.sender} dropped a Supply Crate at (${dropX}, ${dropZ})`
      } else if (cmd.trigger === "!lowgrav") {
        const toggled =
          state.manifest.modPackId === contentPack.alternateModPackId
            ? contentPack.defaultModPackId
            : contentPack.alternateModPackId
        nextManifest = { ...nextManifest, modPackId: toggled }
        summary = `${cmd.sender} toggled gravity mode -> ${toggled}`
      } else if (cmd.trigger === "!night") {
        nextManifest = { ...nextManifest, nightMode: !state.manifest.nightMode }
        summary = `${cmd.sender} toggled Mars ${nextManifest.nightMode ? "Night" : "Day"}`
      } else if (cmd.trigger === "!solar") {
        const n = Object.keys(nextPieces).length
        dropX = -7 + (n % 5) * 3
        dropZ = -7
        dropY = sampleTerrainHeight(state.manifest.seed, dropX, dropZ, state.manifest.generatorVersion)
        targetId = `stream-solar-${cmd.commandId}`
        nextPieces[targetId] = {
          id: targetId,
          kind: "solar_panel",
          x: dropX,
          y: dropY,
          z: dropZ,
          rotY: 0,
          ownerActorId: state.manifest.ownerActorId,
          ownerName: `Stream (${cmd.sender})`,
          createdAtMs: cmd.wallTimeMs
        }
        summary = `${cmd.sender} deployed a bonus Solar Panel`
      }

      const audit = appendAudit(
        state,
        "TriggerStreamEvent",
        `stream:${cmd.sender}`,
        cmd.sender,
        cmd.wallTimeMs,
        targetId,
        dropX,
        dropY,
        dropZ,
        summary,
        null,
        { trigger: cmd.trigger, channel: cmd.channel }
      )

      return {
        ok: true,
        audioCue: "supply_drop",
        auditEntry: audit.entry,
        state: {
          ...state,
          manifest: nextManifest,
          pieces: nextPieces,
          chests: nextChests,
          auditLog: audit.auditLog,
          nextAuditSeq: audit.nextAuditSeq,
          streamChat: [...state.streamChat.slice(-49), chatMsg],
          lastTriggerByKindMs: { ...state.lastTriggerByKindMs, [cmd.trigger]: cmd.wallTimeMs },
          lastTriggerBySenderMs: { ...state.lastTriggerBySenderMs, [cmd.sender.toLowerCase()]: cmd.wallTimeMs }
        }
      }
    }
  }
}

export interface AuditQueryFilter {
  readonly targetId?: string | undefined
  readonly actorId?: string | undefined
  readonly limit?: number | undefined
}

export const queryAuditLog = (
  state: WorldSimState,
  filter: AuditQueryFilter = {}
): ReadonlyArray<AuditEntry> => {
  const limit = filter.limit ?? 50
  const filtered = state.auditLog.filter((e) => {
    if (filter.targetId && e.targetId !== filter.targetId) return false
    if (filter.actorId && e.actorId !== filter.actorId) return false
    return true
  })
  return filtered.slice(-limit).reverse()
}

export const toWorldSnapshot = (state: WorldSimState): WorldSnapshot => ({
  manifest: state.manifest,
  tick: state.tick,
  nextAuditSeq: state.nextAuditSeq,
  pieces: Object.values(state.pieces).sort((a, b) => a.id.localeCompare(b.id)),
  chests: Object.values(state.chests).sort((a, b) => a.pieceId.localeCompare(b.pieceId)),
  members: Object.values(state.members).sort((a, b) => a.actorId.localeCompare(b.actorId)),
  bans: Object.values(state.bans).sort((a, b) => a.actorId.localeCompare(b.actorId)),
  claims: Object.values(state.claims).sort((a, b) => a.id.localeCompare(b.id)),
  auditLog: state.auditLog,
  players: Object.values(state.players).sort((a, b) => a.actorId.localeCompare(b.actorId)),
  streamChat: state.streamChat
})

export const fromWorldSnapshot = (raw: unknown): WorldSimState => {
  const snap = Schema.decodeUnknownSync(WorldSnapshotSchema)(raw)
  const pieces: Record<string, PlacedPiece> = {}
  for (const p of snap.pieces) pieces[p.id] = p
  const chests: Record<string, ChestState> = {}
  for (const c of snap.chests) chests[c.pieceId] = c
  const members: Record<string, WorldMember> = {}
  for (const m of snap.members) members[m.actorId] = m
  const bans: Record<string, BanRecord> = {}
  for (const b of snap.bans) bans[b.actorId] = b
  const claims: Record<string, ClaimBox> = {}
  for (const c of snap.claims) claims[c.id] = c
  const players: Record<string, PlayerState> = {}
  for (const p of snap.players) players[p.actorId] = p

  return {
    manifest: snap.manifest,
    tick: snap.tick,
    nextAuditSeq: snap.nextAuditSeq,
    pieces,
    chests,
    members,
    bans,
    claims,
    auditLog: snap.auditLog,
    players,
    streamChat: snap.streamChat,
    lastTriggerByKindMs: {},
    lastTriggerBySenderMs: {}
  }
}

export const computeWorldStateHash = (state: WorldSimState): string => {
  const snap = toWorldSnapshot(state)
  return computeCanonicalHash({
    manifest: {
      worldId: snap.manifest.worldId,
      seed: snap.manifest.seed,
      modPackId: snap.manifest.modPackId,
      accessState: snap.manifest.accessState,
      nightMode: snap.manifest.nightMode
    },
    pieces: snap.pieces,
    chests: snap.chests,
    claims: snap.claims,
    bans: snap.bans.map((b) => b.actorId),
    players: snap.players.map((p) => ({
      actorId: p.actorId,
      x: p.x,
      y: p.y,
      z: p.z,
      role: p.role,
      inventory: p.inventory
    }))
  })
}
