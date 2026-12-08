import { computeCanonicalHash } from "@openagentsinc/effect-3d/sim"
import type {
  AuditEntry,
  BanRecord,
  ChestState,
  ClaimBox,
  PlacedPiece,
  PlayerState,
  WorldMember,
  WorldSnapshot
} from "./schema.ts"
import { migrateWorldSnapshot } from "./migrations.ts"
import type { WorldSimState } from "./rules.ts"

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
  const snap = migrateWorldSnapshot(raw).snapshot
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
