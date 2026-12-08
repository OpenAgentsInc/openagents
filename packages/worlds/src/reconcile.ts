/**
 * Pure, deterministic offline-outage edit reconciliation and conflict-preserving
 * world fork helper for OpenAgents GameBuilder Worlds.
 */

import { Schema } from "effect"
import {
  DEFAULT_CONTENT_PACK,
  WorldSnapshotSchema,
  type AuditEntry,
  type ChestItem,
  type ChestState,
  type PlacedPiece,
  type PlayerState,
  type WorldContentPack,
  type WorldMember,
  type WorldSnapshot
} from "./schema.ts"
import { WorldCommandSchema, type WorldCommand } from "./commands.ts"
import {
  applyWorldCommand,
  fromWorldSnapshot,
  getActorRole,
  isAdminRole,
  toWorldSnapshot,
  type WorldSimState
} from "./rules.ts"
import { sampleTerrainHeight } from "./generator.ts"

export const OfflineDeltaQueueEntrySchema = Schema.Struct({
  seq: Schema.Number,
  worldId: Schema.String,
  baseRev: Schema.Number,
  queuedAtMs: Schema.Number,
  command: WorldCommandSchema
})
export type OfflineDeltaQueueEntry = typeof OfflineDeltaQueueEntrySchema.Type

export const RECONCILIATION_CONFLICT_KINDS = [
  "piece_broken",
  "piece_mutated",
  "piece_exists",
  "chest_missing",
  "chest_mutated",
  "chest_locked",
  "claim_blocked",
  "permission_denied",
  "command_rejected"
] as const
export const ReconciliationConflictKindSchema = Schema.Literals(RECONCILIATION_CONFLICT_KINDS)
export type ReconciliationConflictKind = typeof ReconciliationConflictKindSchema.Type

export const ReconciliationConflictSchema = Schema.Struct({
  commandId: Schema.String,
  commandKind: Schema.String,
  targetId: Schema.String,
  kind: ReconciliationConflictKindSchema,
  reason: Schema.String,
  otherActorId: Schema.optional(Schema.String),
  otherActorName: Schema.optional(Schema.String),
  serverAuditSeq: Schema.optional(Schema.Number)
})
export type ReconciliationConflict = typeof ReconciliationConflictSchema.Type

export const ReconciliationResultSchema = Schema.Struct({
  status: Schema.Literals(["merged", "conflicts"]),
  baseRev: Schema.Number,
  serverRev: Schema.Number,
  mergedState: WorldSnapshotSchema,
  appliedCommandIds: Schema.Array(Schema.String),
  conflicts: Schema.Array(ReconciliationConflictSchema),
  forkedCopySnapshot: Schema.optional(WorldSnapshotSchema)
})
export type ReconciliationResult = typeof ReconciliationResultSchema.Type

export interface ReconcileOfflineQueueOptions {
  readonly baseRev: number
  readonly serverState: WorldSimState | WorldSnapshot
  readonly offlineCommands: ReadonlyArray<WorldCommand | OfflineDeltaQueueEntry>
  readonly contentPack?: WorldContentPack | undefined
  readonly nowMs?: number | undefined
  readonly baseState?: WorldSimState | WorldSnapshot | undefined
  readonly actorId?: string | undefined
  readonly actorName?: string | undefined
  readonly forkedWorldId?: string | undefined
  readonly forkedWorldName?: string | undefined
}

export interface CreateForkedWorldCopyOptions {
  readonly sourceState: WorldSimState | WorldSnapshot
  readonly offlineCommands?: ReadonlyArray<WorldCommand | OfflineDeltaQueueEntry> | undefined
  readonly baseState?: WorldSimState | WorldSnapshot | undefined
  readonly baseRev?: number | undefined
  readonly actorId?: string | undefined
  readonly actorName?: string | undefined
  readonly forkedWorldId?: string | undefined
  readonly forkedWorldName?: string | undefined
  readonly contentPack?: WorldContentPack | undefined
  readonly nowMs?: number | undefined
}

const REV_BUMP_AUDIT_ACTIONS = new Set<string>([
  "PlacePiece",
  "BreakPiece",
  "ChestPut",
  "ChestTake",
  "BanActor",
  "UndoActorActions",
  "SetAccessState",
  "SetWorldSchedule",
  "SetModPack",
  "TriggerStreamEvent"
])

const NON_REV_MUTATION_ACTIONS = new Set<string>(["ChestToggleLock", "CreateClaim", "SetRole"])

const isWorldSimState = (input: WorldSimState | WorldSnapshot): input is WorldSimState =>
  !Array.isArray(input.pieces)

const toSimState = (input: WorldSimState | WorldSnapshot): WorldSimState =>
  isWorldSimState(input) ? input : fromWorldSnapshot(input)

const isQueueEntry = (
  item: WorldCommand | OfflineDeltaQueueEntry
): item is OfflineDeltaQueueEntry => "command" in item && "seq" in item

const extractCommands = (
  items: ReadonlyArray<WorldCommand | OfflineDeltaQueueEntry>
): ReadonlyArray<WorldCommand> => {
  if (items.length === 0) return []
  const normalized = items.map((item, idx) =>
    isQueueEntry(item)
      ? { seq: item.seq, idx, cmd: Schema.decodeUnknownSync(WorldCommandSchema)(item.command) }
      : { seq: idx, idx, cmd: Schema.decodeUnknownSync(WorldCommandSchema)(item) }
  )
  normalized.sort((a, b) => a.seq - b.seq || a.idx - b.idx)
  return normalized.map((n) => n.cmd)
}

const commandTargetId = (cmd: WorldCommand, fallbackWorldId: string): string => {
  switch (cmd.kind) {
    case "PlacePiece":
    case "BreakPiece":
    case "ChestPut":
    case "ChestTake":
    case "ChestToggleLock":
      return cmd.pieceId
    case "CreateClaim":
      return cmd.claimId
    case "SetRole":
    case "BanActor":
    case "UndoActorActions":
      return cmd.targetActorId
    case "SetModPack":
      return cmd.modPackId
    default:
      return fallbackWorldId
  }
}

const collectConcurrentServerAudits = (
  auditLog: ReadonlyArray<AuditEntry>,
  baseRev: number,
  serverRev: number,
  earliestOfflineWallTimeMs: number
): ReadonlyArray<AuditEntry> => {
  const revDelta = Math.max(0, serverRev - baseRev)
  const collected: Array<AuditEntry> = []
  let revBumpsSeen = 0

  for (let i = auditLog.length - 1; i >= 0; i--) {
    const entry = auditLog[i]!
    const withinRevDelta = revDelta > 0 && revBumpsSeen < revDelta
    const isRecentNonRev =
      NON_REV_MUTATION_ACTIONS.has(entry.action) &&
      (withinRevDelta || entry.wallTimeMs >= earliestOfflineWallTimeMs - 60_000)

    if (withinRevDelta || isRecentNonRev) {
      collected.push(entry)
      if (REV_BUMP_AUDIT_ACTIONS.has(entry.action)) {
        revBumpsSeen += 1
      }
      continue
    }

    if (revBumpsSeen >= revDelta && entry.wallTimeMs < earliestOfflineWallTimeMs - 60_000) {
      break
    }
  }

  return collected.reverse()
}

const findLatestAuditForTarget = (
  entries: ReadonlyArray<AuditEntry>,
  targetId: string,
  excludeActorId: string,
  actions?: ReadonlySet<string>
): AuditEntry | undefined => {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!
    if (e.targetId !== targetId) continue
    if (e.actorId === excludeActorId) continue
    if (actions && !actions.has(e.action)) continue
    return e
  }
  return undefined
}

const findBlockingClaimForPoint = (
  state: WorldSimState,
  actorId: string,
  x: number,
  y: number,
  z: number,
  check: "noBreak" | "noPlace" | "noChestLoot"
) => {
  const role = getActorRole(state, actorId)
  if (isAdminRole(role)) return undefined
  for (const claim of Object.values(state.claims)) {
    if (!claim[check]) continue
    if (claim.ownerActorId === actorId) continue
    if (claim.allowedActors.includes(actorId)) continue
    const minX = Math.min(claim.x0, claim.x1)
    const maxX = Math.max(claim.x0, claim.x1)
    const minY = Math.min(claim.y0, claim.y1)
    const maxY = Math.max(claim.y0, claim.y1)
    const minZ = Math.min(claim.z0, claim.z1)
    const maxZ = Math.max(claim.z0, claim.z1)
    if (x >= minX && x <= maxX && y >= minY && y <= maxY && z >= minZ && z <= maxZ) {
      return claim
    }
  }
  return undefined
}

const parseJsonSafe = <T>(raw: string): T | null => {
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

const addItemQty = (
  items: ReadonlyArray<ChestItem>,
  itemId: string,
  itemName: string,
  minQty: number
): ReadonlyArray<ChestItem> => {
  const next = items.map((it) => ({ ...it }))
  const found = next.find((it) => it.itemId === itemId)
  if (found) {
    if (found.qty < minQty) found.qty = minQty
  } else {
    next.push({ itemId, name: itemName, qty: minQty })
  }
  return next
}

const restoreForkTargetsFromAudit = (
  baseSim: WorldSimState,
  commands: ReadonlyArray<WorldCommand>,
  concurrentAudits: ReadonlyArray<AuditEntry>
): WorldSimState => {
  const pieces: Record<string, PlacedPiece> = { ...baseSim.pieces }
  const chests: Record<string, ChestState> = {}
  for (const [k, v] of Object.entries(baseSim.chests)) {
    chests[k] = { ...v, items: v.items.map((i) => ({ ...i })) }
  }

  const touchedTargets = new Set<string>()
  for (const cmd of commands) {
    if (
      cmd.kind === "PlacePiece" ||
      cmd.kind === "BreakPiece" ||
      cmd.kind === "ChestPut" ||
      cmd.kind === "ChestTake" ||
      cmd.kind === "ChestToggleLock"
    ) {
      touchedTargets.add(cmd.pieceId)
    }
  }

  // Rewind concurrent mutations by other actors on targets the offline actor touched.
  const offlineActors = new Set(commands.map((c) => c.actorId))
  for (let i = concurrentAudits.length - 1; i >= 0; i--) {
    const entry = concurrentAudits[i]!
    if (offlineActors.has(entry.actorId)) continue
    if (!touchedTargets.has(entry.targetId)) continue

    if (entry.action === "BreakPiece") {
      const before = parseJsonSafe<{ piece?: PlacedPiece; chest?: ChestState }>(entry.beforeJson)
      if (before?.piece) {
        pieces[before.piece.id] = { ...before.piece }
      }
      if (before?.chest) {
        chests[before.chest.pieceId] = {
          ...before.chest,
          items: before.chest.items.map((it) => ({ ...it }))
        }
      }
    } else if (entry.action === "PlacePiece") {
      delete pieces[entry.targetId]
      delete chests[entry.targetId]
    } else if (entry.action === "ChestPut" || entry.action === "ChestTake") {
      const beforeItems = parseJsonSafe<Array<ChestItem>>(entry.beforeJson)
      const chest = chests[entry.targetId]
      if (chest && Array.isArray(beforeItems)) {
        chests[entry.targetId] = {
          ...chest,
          items: beforeItems.map((it) => ({ ...it }))
        }
      }
    } else if (entry.action === "ChestToggleLock") {
      const beforeLock = parseJsonSafe<{ locked?: boolean }>(entry.beforeJson)
      const chest = chests[entry.targetId]
      if (chest && typeof beforeLock?.locked === "boolean") {
        chests[entry.targetId] = { ...chest, locked: beforeLock.locked }
      }
    }
  }

  return {
    ...baseSim,
    pieces,
    chests
  }
}

/**
 * Creates a clean forked world copy (`manifest.remixedFrom = sourceWorldId`)
 * owned by the offline player so 100% of their offline edits are preserved
 * even when authoritative server conflicts prevent direct merge.
 */
export const createForkedWorldCopy = (options: CreateForkedWorldCopyOptions): WorldSnapshot => {
  const pack = options.contentPack ?? DEFAULT_CONTENT_PACK
  const sourceSim = toSimState(options.sourceState)
  const commands = extractCommands(options.offlineCommands ?? [])
  const primaryCmd = commands[0]
  const ownerActorId = options.actorId ?? primaryCmd?.actorId ?? sourceSim.manifest.ownerActorId
  const ownerName = options.actorName ?? primaryCmd?.actorName ?? sourceSim.manifest.ownerName
  const nowMs =
    options.nowMs ??
    (commands.length > 0
      ? Math.max(sourceSim.manifest.updatedAtMs, commands[commands.length - 1]!.wallTimeMs)
      : sourceSim.manifest.updatedAtMs)
  const baseRev = options.baseRev ?? sourceSim.manifest.worldRev
  const forkedWorldId =
    options.forkedWorldId ?? `${sourceSim.manifest.worldId}_fork_${baseRev}_${nowMs}`
  const forkedWorldName = options.forkedWorldName ?? `${sourceSim.manifest.name} (Offline Copy)`

  const earliestOfflineWallTimeMs =
    commands.length > 0 ? Math.min(...commands.map((c) => c.wallTimeMs)) : nowMs
  const concurrentAudits = collectConcurrentServerAudits(
    sourceSim.auditLog,
    baseRev,
    sourceSim.manifest.worldRev,
    earliestOfflineWallTimeMs
  )

  const startingSim = options.baseState
    ? toSimState(options.baseState)
    : restoreForkTargetsFromAudit(sourceSim, commands, concurrentAudits)

  const members: Record<string, WorldMember> = { ...startingSim.members }
  const existingMember = members[ownerActorId]
  members[ownerActorId] = {
    actorId: ownerActorId,
    displayName: ownerName,
    pubKey: existingMember?.pubKey ?? `pub:${ownerActorId}`,
    role: "owner",
    joinedAtMs: existingMember?.joinedAtMs ?? nowMs
  }

  const bans = { ...startingSim.bans }
  delete bans[ownerActorId]

  const players: Record<string, PlayerState> = {}
  for (const [pid, player] of Object.entries(startingSim.players)) {
    players[pid] = {
      ...player,
      role: pid === ownerActorId ? "owner" : player.role,
      inventory: player.inventory.map((i) => ({ ...i }))
    }
  }
  if (!players[ownerActorId]) {
    const spawnY = sampleTerrainHeight(
      startingSim.manifest.seed,
      0,
      3.2,
      startingSim.manifest.generatorVersion
    )
    players[ownerActorId] = {
      actorId: ownerActorId,
      displayName: ownerName,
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
      inventory: []
    }
  }

  let forkState: WorldSimState = {
    ...startingSim,
    manifest: {
      ...startingSim.manifest,
      worldId: forkedWorldId,
      name: forkedWorldName,
      remixedFrom: sourceSim.manifest.worldId,
      ownerActorId,
      ownerName,
      accessState: "open",
      inviteCode: "",
      worldRev: 1,
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    },
    members,
    bans,
    players
  }

  for (const cmd of commands) {
    // Prepare fork state so every offline edit by the fork owner is preserved losslessly.
    if (cmd.kind === "PlacePiece" && forkState.pieces[cmd.pieceId]) {
      const nextPieces = { ...forkState.pieces }
      delete nextPieces[cmd.pieceId]
      const nextChests = { ...forkState.chests }
      delete nextChests[cmd.pieceId]
      forkState = { ...forkState, pieces: nextPieces, chests: nextChests }
    } else if (
      (cmd.kind === "ChestPut" || cmd.kind === "ChestTake" || cmd.kind === "ChestToggleLock") &&
      !forkState.chests[cmd.pieceId]
    ) {
      const groundY = sampleTerrainHeight(
        forkState.manifest.seed,
        0,
        0,
        forkState.manifest.generatorVersion
      )
      const fallbackPiece: PlacedPiece = forkState.pieces[cmd.pieceId] ?? {
        id: cmd.pieceId,
        kind: "chest",
        x: 0,
        y: groundY,
        z: 0,
        rotY: 0,
        ownerActorId,
        ownerName,
        createdAtMs: cmd.wallTimeMs
      }
      const fallbackChest: ChestState = {
        pieceId: cmd.pieceId,
        label: `${ownerName}'s Chest`,
        ownerActorId,
        ownerName,
        locked: false,
        items: cmd.kind === "ChestTake" ? [{ itemId: cmd.itemId, name: cmd.itemId, qty: cmd.qty }] : []
      }
      forkState = {
        ...forkState,
        pieces: { ...forkState.pieces, [cmd.pieceId]: fallbackPiece },
        chests: { ...forkState.chests, [cmd.pieceId]: fallbackChest }
      }
    } else if (cmd.kind === "ChestTake") {
      const chest = forkState.chests[cmd.pieceId]
      if (chest) {
        const existingQty = chest.items.find((i) => i.itemId === cmd.itemId)?.qty ?? 0
        if (existingQty < cmd.qty) {
          forkState = {
            ...forkState,
            chests: {
              ...forkState.chests,
              [cmd.pieceId]: {
                ...chest,
                items: addItemQty(chest.items, cmd.itemId, cmd.itemId, cmd.qty)
              }
            }
          }
        }
      }
    }

    const outcome = applyWorldCommand(forkState, cmd, pack)
    if (outcome.ok) {
      forkState = outcome.state
    }
  }

  return toWorldSnapshot(forkState)
}

/**
 * Deterministically replays queued offline `WorldCommand`s against the latest
 * authoritative `serverState`, detecting true piece/chest/claim/lock conflicts
 * and producing a lossless forked world copy (`remixedFrom: worldId`) whenever
 * conflicts occur.
 */
export const reconcileOfflineQueue = (
  options: ReconcileOfflineQueueOptions
): ReconciliationResult => {
  const pack = options.contentPack ?? DEFAULT_CONTENT_PACK
  const serverSim = toSimState(options.serverState)
  const serverRev = serverSim.manifest.worldRev
  const commands = extractCommands(options.offlineCommands)
  const nowMs =
    options.nowMs ??
    (commands.length > 0
      ? Math.max(serverSim.manifest.updatedAtMs, commands[commands.length - 1]!.wallTimeMs)
      : serverSim.manifest.updatedAtMs)

  if (commands.length === 0) {
    return {
      status: "merged",
      baseRev: options.baseRev,
      serverRev,
      mergedState: toWorldSnapshot(serverSim),
      appliedCommandIds: [],
      conflicts: []
    }
  }

  const earliestOfflineWallTimeMs = Math.min(...commands.map((c) => c.wallTimeMs))
  const concurrentAudits = collectConcurrentServerAudits(
    serverSim.auditLog,
    options.baseRev,
    serverRev,
    earliestOfflineWallTimeMs
  )

  let workingState = serverSim
  const appliedCommandIds: Array<string> = []
  const conflicts: Array<ReconciliationConflict> = []
  const createdInQueue = new Set<string>()

  const pushConflict = (
    cmd: WorldCommand,
    targetId: string,
    kind: ReconciliationConflictKind,
    reason: string,
    other?: {
      readonly actorId?: string | undefined
      readonly actorName?: string | undefined
      readonly auditSeq?: number | undefined
    }
  ) => {
    conflicts.push({
      commandId: cmd.commandId,
      commandKind: cmd.kind,
      targetId,
      kind,
      reason,
      ...(other?.actorId !== undefined ? { otherActorId: other.actorId } : {}),
      ...(other?.actorName !== undefined ? { otherActorName: other.actorName } : {}),
      ...(other?.auditSeq !== undefined ? { serverAuditSeq: other.auditSeq } : {})
    })
  }

  for (const cmd of commands) {
    const targetId = commandTargetId(cmd, serverSim.manifest.worldId)

    // Pre-replay structural & concurrent-edit conflict checks
    if (cmd.kind === "PlacePiece") {
      const existing = workingState.pieces[cmd.pieceId]
      if (existing && !createdInQueue.has(cmd.pieceId)) {
        const audit = findLatestAuditForTarget(concurrentAudits, cmd.pieceId, cmd.actorId)
        pushConflict(
          cmd,
          cmd.pieceId,
          "piece_exists",
          `Piece "${cmd.pieceId}" already exists on server (placed by ${existing.ownerName}).`,
          {
            actorId: audit?.actorId ?? existing.ownerActorId,
            actorName: audit?.actorName ?? existing.ownerName,
            auditSeq: audit?.seq
          }
        )
        continue
      }

      // Check concurrent exact-spot placement collision from another actor
      const groundY = sampleTerrainHeight(
        workingState.manifest.seed,
        cmd.x,
        cmd.z,
        workingState.manifest.generatorVersion
      )
      const targetY = cmd.y ?? groundY
      const concurrentPlacedIds = new Set(
        concurrentAudits
          .filter((a) => a.action === "PlacePiece" && a.actorId !== cmd.actorId)
          .map((a) => a.targetId)
      )
      let spatialBlocker: PlacedPiece | undefined
      for (const pid of concurrentPlacedIds) {
        const p = workingState.pieces[pid]
        if (!p) continue
        if (Math.hypot(p.x - cmd.x, p.z - cmd.z) < 0.25 && Math.abs(p.y - targetY) < 0.25) {
          spatialBlocker = p
          break
        }
      }
      if (spatialBlocker) {
        const audit = findLatestAuditForTarget(concurrentAudits, spatialBlocker.id, cmd.actorId)
        pushConflict(
          cmd,
          spatialBlocker.id,
          "piece_mutated",
          `Another piece was placed at (${cmd.x}, ${cmd.z}) by ${spatialBlocker.ownerName} while offline.`,
          {
            actorId: spatialBlocker.ownerActorId,
            actorName: spatialBlocker.ownerName,
            auditSeq: audit?.seq
          }
        )
        continue
      }
    } else if (cmd.kind === "BreakPiece") {
      const existing = workingState.pieces[cmd.pieceId]
      if (!existing) {
        const breaker =
          findLatestAuditForTarget(
            concurrentAudits,
            cmd.pieceId,
            cmd.actorId,
            new Set(["BreakPiece"])
          ) ??
          findLatestAuditForTarget(
            serverSim.auditLog,
            cmd.pieceId,
            cmd.actorId,
            new Set(["BreakPiece"])
          )
        pushConflict(
          cmd,
          cmd.pieceId,
          "piece_broken",
          breaker
            ? `Piece "${cmd.pieceId}" was already broken by ${breaker.actorName} while offline.`
            : `Piece "${cmd.pieceId}" no longer exists on the server.`,
          breaker
            ? { actorId: breaker.actorId, actorName: breaker.actorName, auditSeq: breaker.seq }
            : undefined
        )
        continue
      }
      const concurrentMutation = findLatestAuditForTarget(
        concurrentAudits,
        cmd.pieceId,
        cmd.actorId,
        new Set(["ChestPut", "ChestTake", "ChestToggleLock", "PlacePiece"])
      )
      if (concurrentMutation) {
        pushConflict(
          cmd,
          cmd.pieceId,
          "piece_mutated",
          `Piece "${cmd.pieceId}" was modified by ${concurrentMutation.actorName} while offline.`,
          {
            actorId: concurrentMutation.actorId,
            actorName: concurrentMutation.actorName,
            auditSeq: concurrentMutation.seq
          }
        )
        continue
      }
    } else if (
      cmd.kind === "ChestPut" ||
      cmd.kind === "ChestTake" ||
      cmd.kind === "ChestToggleLock"
    ) {
      const chest = workingState.chests[cmd.pieceId]
      if (!chest) {
        const breaker =
          findLatestAuditForTarget(
            concurrentAudits,
            cmd.pieceId,
            cmd.actorId,
            new Set(["BreakPiece"])
          ) ??
          findLatestAuditForTarget(
            serverSim.auditLog,
            cmd.pieceId,
            cmd.actorId,
            new Set(["BreakPiece"])
          )
        pushConflict(
          cmd,
          cmd.pieceId,
          "chest_missing",
          breaker
            ? `Chest "${cmd.pieceId}" was removed by ${breaker.actorName} while offline.`
            : `Chest "${cmd.pieceId}" no longer exists on the server.`,
          breaker
            ? { actorId: breaker.actorId, actorName: breaker.actorName, auditSeq: breaker.seq }
            : undefined
        )
        continue
      }
      if (cmd.kind === "ChestToggleLock") {
        const concurrentLock = findLatestAuditForTarget(
          concurrentAudits,
          cmd.pieceId,
          cmd.actorId,
          new Set(["ChestToggleLock"])
        )
        if (concurrentLock) {
          pushConflict(
            cmd,
            cmd.pieceId,
            "chest_mutated",
            `Chest "${cmd.pieceId}" lock was changed by ${concurrentLock.actorName} while offline.`,
            {
              actorId: concurrentLock.actorId,
              actorName: concurrentLock.actorName,
              auditSeq: concurrentLock.seq
            }
          )
          continue
        }
      }
    }

    // Authoritative replay against current workingState
    const outcome = applyWorldCommand(workingState, cmd, pack)
    if (outcome.ok) {
      workingState = outcome.state
      appliedCommandIds.push(cmd.commandId)
      if (cmd.kind === "PlacePiece") {
        createdInQueue.add(cmd.pieceId)
      }
      continue
    }

    const reason = outcome.reason ?? "Command rejected during reconciliation."
    let kind: ReconciliationConflictKind = "command_rejected"
    let otherActorId: string | undefined
    let otherActorName: string | undefined
    let serverAuditSeq: number | undefined

    if (reason.startsWith("Protected zone") || reason.startsWith("Protected chest zone")) {
      kind = "claim_blocked"
      if (cmd.kind === "PlacePiece") {
        const gy = sampleTerrainHeight(
          workingState.manifest.seed,
          cmd.x,
          cmd.z,
          workingState.manifest.generatorVersion
        )
        const claim = findBlockingClaimForPoint(
          workingState,
          cmd.actorId,
          cmd.x,
          (cmd.y ?? gy) + 0.5,
          cmd.z,
          "noPlace"
        )
        otherActorId = claim?.ownerActorId
        otherActorName = claim?.ownerName
      } else if (cmd.kind === "BreakPiece" || cmd.kind === "ChestTake") {
        const p = workingState.pieces[cmd.pieceId]
        if (p) {
          const claim = findBlockingClaimForPoint(
            workingState,
            cmd.actorId,
            p.x,
            p.y + 0.5,
            p.z,
            cmd.kind === "BreakPiece" ? "noBreak" : "noChestLoot"
          )
          otherActorId = claim?.ownerActorId
          otherActorName = claim?.ownerName
        }
      }
      const claimAudit = findLatestAuditForTarget(
        concurrentAudits,
        otherActorId ?? targetId,
        cmd.actorId,
        new Set(["CreateClaim"])
      )
      serverAuditSeq = claimAudit?.seq
    } else if (
      (cmd.kind === "ChestTake" || cmd.kind === "ChestToggleLock") &&
      reason.startsWith("Protected by ")
    ) {
      kind = "chest_locked"
      const chest = workingState.chests[cmd.pieceId]
      otherActorId = chest?.ownerActorId
      otherActorName = chest?.ownerName
      const lockAudit = findLatestAuditForTarget(
        concurrentAudits,
        cmd.pieceId,
        cmd.actorId,
        new Set(["ChestToggleLock"])
      )
      serverAuditSeq = lockAudit?.seq
    } else if (cmd.kind === "ChestTake" && reason.includes("Not enough items")) {
      kind = "chest_mutated"
      const lootAudit = findLatestAuditForTarget(
        concurrentAudits,
        cmd.pieceId,
        cmd.actorId,
        new Set(["ChestTake", "ChestPut"])
      )
      otherActorId = lootAudit?.actorId
      otherActorName = lootAudit?.actorName
      serverAuditSeq = lootAudit?.seq
    } else if (reason === "Piece not found.") {
      kind = "piece_broken"
    } else if (reason === "Chest not found.") {
      kind = "chest_missing"
    } else if (
      reason.startsWith("Protected by ") ||
      reason.includes("banned") ||
      reason.includes("locked") ||
      reason.includes("Only Owner") ||
      reason.includes("Visitors cannot")
    ) {
      kind = "permission_denied"
      if (cmd.kind === "BreakPiece") {
        const piece = workingState.pieces[cmd.pieceId]
        otherActorId = piece?.ownerActorId
        otherActorName = piece?.ownerName
      }
    }

    pushConflict(cmd, targetId, kind, reason, {
      actorId: otherActorId,
      actorName: otherActorName,
      auditSeq: serverAuditSeq
    })
  }

  if (conflicts.length === 0) {
    return {
      status: "merged",
      baseRev: options.baseRev,
      serverRev,
      mergedState: toWorldSnapshot(workingState),
      appliedCommandIds,
      conflicts: []
    }
  }

  const forkedCopySnapshot = createForkedWorldCopy({
    sourceState: serverSim,
    offlineCommands: commands,
    baseState: options.baseState,
    baseRev: options.baseRev,
    actorId: options.actorId,
    actorName: options.actorName,
    forkedWorldId: options.forkedWorldId,
    forkedWorldName: options.forkedWorldName,
    contentPack: pack,
    nowMs
  })

  return {
    status: "conflicts",
    baseRev: options.baseRev,
    serverRev,
    mergedState: toWorldSnapshot(workingState),
    appliedCommandIds,
    conflicts,
    forkedCopySnapshot
  }
}
