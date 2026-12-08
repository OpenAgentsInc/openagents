/**
 * Client-side movement prediction, authoritative server reconciliation with
 * exponential visual error smoothing, jitter-buffered remote player interpolation,
 * and optimistic build/break rollback tracking for OpenAgents GameBuilder.
 *
 * Pure TypeScript — runs identically in browser WebGPU/Canvas2D clients and
 * headless Vitest simulated-network tests.
 */

import type { InputFrame } from "@openagentsinc/effect-3d/sim"
import {
  DEFAULT_CONTENT_PACK,
  pieceToAabb,
  sampleTerrainHeight,
  stepPlayerMovement,
  type ChestState,
  type PlacedPiece,
  type PlayerState,
  type WorldCommand,
  type WorldContentPack,
  type WorldSimState
} from "@openagentsinc/worlds"

const TWO_PI = Math.PI * 2

export const shortestAngleDelta = (from: number, to: number): number => {
  let diff = (to - from) % TWO_PI
  if (diff > Math.PI) diff -= TWO_PI
  if (diff < -Math.PI) diff += TWO_PI
  return diff
}

export const lerpAngle = (from: number, to: number, t: number): number =>
  from + shortestAngleDelta(from, to) * t

// ---- 1. Local Client Prediction & Authoritative Reconciliation ----

export interface PredictedInputEntry {
  readonly seq: number
  readonly dt: number
  readonly frame: InputFrame
  predictedState: PlayerState
}

export interface ClientPredictionConfig {
  readonly maxBufferedInputs?: number | undefined
  readonly errorDecayRate?: number | undefined
  readonly snapThreshold?: number | undefined
  readonly epsilon?: number | undefined
}

export interface ReconciliationResult {
  readonly state: PlayerState
  readonly visualState: PlayerState
  readonly correctionDistance: number
  readonly replayedInputs: number
  readonly snapped: boolean
  readonly ackedSeq: number
}

export interface PredictionErrorOffset {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly yaw: number
}

export class ClientPredictionEngine {
  readonly maxBufferedInputs: number
  readonly errorDecayRate: number
  readonly snapThreshold: number
  readonly epsilon: number

  private readonly pendingInputs: Array<PredictedInputEntry> = []
  private predictedPlayer: PlayerState | null = null
  private lastAcknowledgedSeq = 0

  errorOffsetX = 0
  errorOffsetY = 0
  errorOffsetZ = 0
  errorOffsetYaw = 0

  constructor(config: ClientPredictionConfig = {}) {
    this.maxBufferedInputs = Math.max(8, config.maxBufferedInputs ?? 128)
    this.errorDecayRate = Math.max(1, config.errorDecayRate ?? 14)
    this.snapThreshold = Math.max(0.5, config.snapThreshold ?? 4.0)
    this.epsilon = Math.max(1e-6, config.epsilon ?? 1e-4)
  }

  reset(initialPlayer: PlayerState | null = null): void {
    this.pendingInputs.length = 0
    this.predictedPlayer = initialPlayer ? { ...initialPlayer } : null
    this.lastAcknowledgedSeq = initialPlayer?.lastProcessedSeq ?? 0
    this.errorOffsetX = 0
    this.errorOffsetY = 0
    this.errorOffsetZ = 0
    this.errorOffsetYaw = 0
  }

  predictInput(
    world: Pick<WorldSimState, "manifest" | "pieces">,
    currentPlayer: PlayerState,
    frame: InputFrame,
    dt: number,
    contentPack: WorldContentPack = DEFAULT_CONTENT_PACK
  ): PlayerState {
    const basePlayer: PlayerState =
      this.predictedPlayer && this.predictedPlayer.actorId === currentPlayer.actorId
        ? {
            ...currentPlayer,
            x: this.predictedPlayer.x,
            y: this.predictedPlayer.y,
            z: this.predictedPlayer.z,
            vx: this.predictedPlayer.vx,
            vy: this.predictedPlayer.vy,
            vz: this.predictedPlayer.vz,
            yaw: this.predictedPlayer.yaw,
            grounded: this.predictedPlayer.grounded,
            lastProcessedSeq: this.predictedPlayer.lastProcessedSeq
          }
        : currentPlayer

    const nextState = stepPlayerMovement(world, basePlayer, frame, dt, contentPack)
    this.predictedPlayer = nextState

    this.pendingInputs.push({
      seq: frame.seq,
      dt,
      frame: { ...frame },
      predictedState: nextState
    })
    if (this.pendingInputs.length > this.maxBufferedInputs) {
      this.pendingInputs.splice(0, this.pendingInputs.length - this.maxBufferedInputs)
    }

    return nextState
  }

  reconcile(
    world: Pick<WorldSimState, "manifest" | "pieces">,
    authoritativePlayer: PlayerState,
    ackedSeq?: number,
    contentPack: WorldContentPack = DEFAULT_CONTENT_PACK
  ): ReconciliationResult {
    const resolvedAck = Math.max(
      this.lastAcknowledgedSeq,
      ackedSeq ?? authoritativePlayer.lastProcessedSeq ?? 0
    )
    this.lastAcknowledgedSeq = resolvedAck

    const prevVisual = this.getVisualState(authoritativePlayer) ?? authoritativePlayer

    // Discard inputs already acknowledged by the authoritative server
    let dropCount = 0
    while (
      dropCount < this.pendingInputs.length &&
      this.pendingInputs[dropCount]!.seq <= resolvedAck
    ) {
      dropCount += 1
    }
    if (dropCount > 0) {
      this.pendingInputs.splice(0, dropCount)
    }

    // Re-simulate remaining unacknowledged inputs deterministically on top of authoritative state
    const colliders = Object.values(world.pieces).map(pieceToAabb)
    let replayed: PlayerState = { ...authoritativePlayer }
    for (let i = 0; i < this.pendingInputs.length; i++) {
      const entry = this.pendingInputs[i]!
      replayed = stepPlayerMovement(world, replayed, entry.frame, entry.dt, contentPack, colliders)
      entry.predictedState = replayed
    }

    const dx = prevVisual.x - replayed.x
    const dy = prevVisual.y - replayed.y
    const dz = prevVisual.z - replayed.z
    const dyaw = shortestAngleDelta(replayed.yaw, prevVisual.yaw)
    const correctionDistance = Math.hypot(dx, dy, dz)

    const snapped = correctionDistance >= this.snapThreshold
    if (snapped) {
      this.errorOffsetX = 0
      this.errorOffsetY = 0
      this.errorOffsetZ = 0
      this.errorOffsetYaw = 0
    } else if (correctionDistance > this.epsilon || Math.abs(dyaw) > this.epsilon) {
      this.errorOffsetX = dx
      this.errorOffsetY = dy
      this.errorOffsetZ = dz
      this.errorOffsetYaw = dyaw
    } else {
      this.errorOffsetX = 0
      this.errorOffsetY = 0
      this.errorOffsetZ = 0
      this.errorOffsetYaw = 0
    }

    this.predictedPlayer = replayed
    const visualState = this.applyVisualOffset(replayed)

    return {
      state: replayed,
      visualState,
      correctionDistance,
      replayedInputs: this.pendingInputs.length,
      snapped,
      ackedSeq: resolvedAck
    }
  }

  decayError(dtSec: number): void {
    if (dtSec <= 0) return
    if (
      this.errorOffsetX === 0 &&
      this.errorOffsetY === 0 &&
      this.errorOffsetZ === 0 &&
      this.errorOffsetYaw === 0
    ) {
      return
    }
    const factor = Math.exp(-this.errorDecayRate * dtSec)
    this.errorOffsetX *= factor
    this.errorOffsetY *= factor
    this.errorOffsetZ *= factor
    this.errorOffsetYaw *= factor

    if (Math.hypot(this.errorOffsetX, this.errorOffsetY, this.errorOffsetZ) < this.epsilon) {
      this.errorOffsetX = 0
      this.errorOffsetY = 0
      this.errorOffsetZ = 0
    }
    if (Math.abs(this.errorOffsetYaw) < this.epsilon) {
      this.errorOffsetYaw = 0
    }
  }

  private applyVisualOffset(player: PlayerState): PlayerState {
    if (
      this.errorOffsetX === 0 &&
      this.errorOffsetY === 0 &&
      this.errorOffsetZ === 0 &&
      this.errorOffsetYaw === 0
    ) {
      return player
    }
    return {
      ...player,
      x: player.x + this.errorOffsetX,
      y: player.y + this.errorOffsetY,
      z: player.z + this.errorOffsetZ,
      yaw: player.yaw + this.errorOffsetYaw
    }
  }

  getPredictedState(): PlayerState | null {
    return this.predictedPlayer
  }

  getVisualState(fallback?: PlayerState): PlayerState | null {
    const base = this.predictedPlayer ?? fallback ?? null
    if (!base) return null
    return this.applyVisualOffset(base)
  }

  getPendingInputs(): ReadonlyArray<PredictedInputEntry> {
    return this.pendingInputs
  }

  getPendingCount(): number {
    return this.pendingInputs.length
  }

  getLastAcknowledgedSeq(): number {
    return this.lastAcknowledgedSeq
  }

  getErrorOffset(): PredictionErrorOffset {
    return {
      x: this.errorOffsetX,
      y: this.errorOffsetY,
      z: this.errorOffsetZ,
      yaw: this.errorOffsetYaw
    }
  }
}

// ---- 2. Jitter-Buffered Remote Player Snapshot Interpolation ----

export interface RemotePlayerSnapshot {
  readonly timestampMs: number
  readonly tick: number
  readonly player: PlayerState
}

export interface RemoteInterpolationConfig {
  readonly renderDelayMs?: number | undefined
  readonly maxExtrapolationMs?: number | undefined
  readonly maxSnapshotsPerActor?: number | undefined
  readonly snapDistance?: number | undefined
  readonly maxDeadReckonSpeed?: number | undefined
}

export class RemoteInterpolationBuffer {
  readonly renderDelayMs: number
  readonly maxExtrapolationMs: number
  readonly maxSnapshotsPerActor: number
  readonly snapDistance: number
  readonly maxDeadReckonSpeed: number

  private readonly buffers = new Map<string, Array<RemotePlayerSnapshot>>()

  constructor(config: RemoteInterpolationConfig = {}) {
    this.renderDelayMs = Math.max(0, config.renderDelayMs ?? 100)
    this.maxExtrapolationMs = Math.max(0, config.maxExtrapolationMs ?? 200)
    this.maxSnapshotsPerActor = Math.max(4, config.maxSnapshotsPerActor ?? 32)
    this.snapDistance = Math.max(1, config.snapDistance ?? 12)
    this.maxDeadReckonSpeed = Math.max(1, config.maxDeadReckonSpeed ?? 16)
  }

  pushSnapshot(player: PlayerState, timestampMs: number, tick: number): void {
    let list = this.buffers.get(player.actorId)
    if (!list) {
      list = []
      this.buffers.set(player.actorId, list)
    }

    const snap: RemotePlayerSnapshot = {
      timestampMs,
      tick,
      player: { ...player }
    }

    const last = list[list.length - 1]
    if (last) {
      if (timestampMs < last.timestampMs) {
        // Out-of-order stale snapshot: insert only if newer than oldest and not duplicate
        if (timestampMs <= list[0]!.timestampMs) return
        const idx = list.findIndex((s) => s.timestampMs > timestampMs)
        if (idx > 0 && list[idx - 1]!.timestampMs === timestampMs) {
          list[idx - 1] = snap
        } else if (idx >= 0) {
          list.splice(idx, 0, snap)
        }
      } else if (timestampMs === last.timestampMs) {
        list[list.length - 1] = snap
      } else {
        list.push(snap)
      }
    } else {
      list.push(snap)
    }

    if (list.length > this.maxSnapshotsPerActor) {
      list.splice(0, list.length - this.maxSnapshotsPerActor)
    }
  }

  pushBatch(
    players: ReadonlyArray<PlayerState>,
    timestampMs: number,
    tick: number,
    excludeActorId?: string
  ): void {
    for (let i = 0; i < players.length; i++) {
      const player = players[i]!
      if (excludeActorId && player.actorId === excludeActorId) continue
      this.pushSnapshot(player, timestampMs, tick)
    }
  }

  sample(actorId: string, nowMs: number): PlayerState | null {
    const list = this.buffers.get(actorId)
    if (!list || list.length === 0) return null

    const renderTime = nowMs - this.renderDelayMs
    const first = list[0]!
    const last = list[list.length - 1]!

    if (list.length === 1) {
      if (renderTime <= first.timestampMs) return first.player
      return this.extrapolate(first, null, renderTime)
    }

    if (renderTime <= first.timestampMs) {
      return first.player
    }

    if (renderTime >= last.timestampMs) {
      const prev = list[list.length - 2]!
      return this.extrapolate(last, prev, renderTime)
    }

    // Find bracketing snapshots [a, b] where a.timestampMs <= renderTime <= b.timestampMs
    let idx = list.length - 2
    while (idx > 0 && list[idx]!.timestampMs > renderTime) {
      idx -= 1
    }
    const a = list[idx]!
    const b = list[idx + 1]!
    const span = b.timestampMs - a.timestampMs
    const alpha = span > 0 ? Math.max(0, Math.min(1, (renderTime - a.timestampMs) / span)) : 1

    const jumpDist = Math.hypot(
      b.player.x - a.player.x,
      b.player.y - a.player.y,
      b.player.z - a.player.z
    )
    if (jumpDist > this.snapDistance) {
      return b.player
    }

    return {
      ...b.player,
      x: a.player.x + (b.player.x - a.player.x) * alpha,
      y: a.player.y + (b.player.y - a.player.y) * alpha,
      z: a.player.z + (b.player.z - a.player.z) * alpha,
      vx: a.player.vx + (b.player.vx - a.player.vx) * alpha,
      vy: a.player.vy + (b.player.vy - a.player.vy) * alpha,
      vz: a.player.vz + (b.player.vz - a.player.vz) * alpha,
      yaw: lerpAngle(a.player.yaw, b.player.yaw, alpha)
    }
  }

  private extrapolate(
    latest: RemotePlayerSnapshot,
    previous: RemotePlayerSnapshot | null,
    renderTimeMs: number
  ): PlayerState {
    const extrapMs = Math.min(this.maxExtrapolationMs, Math.max(0, renderTimeMs - latest.timestampMs))
    if (extrapMs <= 0) return latest.player

    let vx = latest.player.vx
    let vy = latest.player.grounded ? 0 : latest.player.vy
    let vz = latest.player.vz

    if (vx === 0 && vy === 0 && vz === 0 && previous) {
      const spanSec = (latest.timestampMs - previous.timestampMs) / 1000
      if (spanSec > 1e-3 && spanSec < 0.5) {
        vx = (latest.player.x - previous.player.x) / spanSec
        vy = latest.player.grounded ? 0 : (latest.player.y - previous.player.y) / spanSec
        vz = (latest.player.z - previous.player.z) / spanSec
      }
    }

    const speed = Math.hypot(vx, vy, vz)
    if (speed > this.maxDeadReckonSpeed) {
      const scale = this.maxDeadReckonSpeed / speed
      vx *= scale
      vy *= scale
      vz *= scale
    }

    const dt = extrapMs / 1000
    return {
      ...latest.player,
      x: latest.player.x + vx * dt,
      y: latest.player.y + vy * dt,
      z: latest.player.z + vz * dt
    }
  }

  sampleAll(nowMs: number): Readonly<Record<string, PlayerState>> {
    const out: Record<string, PlayerState> = {}
    for (const actorId of this.buffers.keys()) {
      const sampled = this.sample(actorId, nowMs)
      if (sampled) out[actorId] = sampled
    }
    return out
  }

  getSnapshotCount(actorId: string): number {
    return this.buffers.get(actorId)?.length ?? 0
  }

  removeActor(actorId: string): void {
    this.buffers.delete(actorId)
  }

  pruneMissing(activeActorIds: ReadonlySet<string>): void {
    for (const actorId of this.buffers.keys()) {
      if (!activeActorIds.has(actorId)) {
        this.buffers.delete(actorId)
      }
    }
  }

  clear(): void {
    this.buffers.clear()
  }
}

// ---- 3. Optimistic Piece Placement / Break Tracker & Rollback ----

export interface OptimisticPlaceEntry {
  readonly kind: "PlacePiece"
  readonly commandId: string
  readonly piece: PlacedPiece
  readonly chest?: ChestState | undefined
  readonly createdAtMs: number
}

export interface OptimisticBreakEntry {
  readonly kind: "BreakPiece"
  readonly commandId: string
  readonly pieceId: string
  readonly previousPiece: PlacedPiece
  readonly previousChest?: ChestState | undefined
  readonly createdAtMs: number
}

export type OptimisticPieceEntry = OptimisticPlaceEntry | OptimisticBreakEntry

export interface OptimisticResolution {
  readonly resolved: boolean
  readonly rolledBack: boolean
  readonly entry?: OptimisticPieceEntry | undefined
}

export class OptimisticPieceTracker {
  private readonly pendingByCommandId = new Map<string, OptimisticPieceEntry>()
  private readonly confirmedAwaitingSync = new Map<string, OptimisticPieceEntry>()

  trackPlace(
    world: Pick<WorldSimState, "manifest">,
    cmd: Extract<WorldCommand, { kind: "PlacePiece" }>
  ): PlacedPiece {
    const groundY = sampleTerrainHeight(
      world.manifest.seed,
      cmd.x,
      cmd.z,
      world.manifest.generatorVersion
    )
    const y = cmd.y ?? groundY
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

    const chest: ChestState | undefined =
      cmd.pieceKind === "chest"
        ? {
            pieceId: piece.id,
            label: cmd.chestLabel ?? `${cmd.actorName}'s Chest`,
            ownerActorId: cmd.actorId,
            ownerName: cmd.actorName,
            locked: cmd.lockedChest ?? world.manifest.autoOwnership,
            items: []
          }
        : undefined

    this.pendingByCommandId.set(cmd.commandId, {
      kind: "PlacePiece",
      commandId: cmd.commandId,
      piece,
      chest,
      createdAtMs: cmd.wallTimeMs
    })

    return piece
  }

  trackBreak(
    world: Pick<WorldSimState, "pieces" | "chests">,
    cmd: Extract<WorldCommand, { kind: "BreakPiece" }>
  ): boolean {
    const existing = world.pieces[cmd.pieceId]
    if (!existing) return false

    this.pendingByCommandId.set(cmd.commandId, {
      kind: "BreakPiece",
      commandId: cmd.commandId,
      pieceId: cmd.pieceId,
      previousPiece: existing,
      previousChest: world.chests[cmd.pieceId],
      createdAtMs: cmd.wallTimeMs
    })
    return true
  }

  resolveCommand(commandId: string, ok: boolean): OptimisticResolution {
    const entry = this.pendingByCommandId.get(commandId)
    if (!entry) {
      return { resolved: false, rolledBack: false }
    }
    this.pendingByCommandId.delete(commandId)

    if (ok) {
      // Hold briefly until authoritative SnapshotSync arrives to prevent a 1-frame flicker
      this.confirmedAwaitingSync.set(commandId, entry)
      return { resolved: true, rolledBack: false, entry }
    }

    return { resolved: true, rolledBack: true, entry }
  }

  reconcileWithAuthoritative(authoritativePieces: Readonly<Record<string, PlacedPiece>>): void {
    this.confirmedAwaitingSync.clear()
    for (const [cmdId, entry] of this.pendingByCommandId.entries()) {
      if (entry.kind === "PlacePiece" && authoritativePieces[entry.piece.id]) {
        this.pendingByCommandId.delete(cmdId)
      }
    }
  }

  applyToWorld(authoritativeWorld: WorldSimState): WorldSimState {
    if (this.pendingByCommandId.size === 0 && this.confirmedAwaitingSync.size === 0) {
      return authoritativeWorld
    }

    const pieces: Record<string, PlacedPiece> = { ...authoritativeWorld.pieces }
    const chests: Record<string, ChestState> = { ...authoritativeWorld.chests }

    const applyEntry = (entry: OptimisticPieceEntry) => {
      if (entry.kind === "PlacePiece") {
        pieces[entry.piece.id] = entry.piece
        if (entry.chest) {
          chests[entry.chest.pieceId] = entry.chest
        }
      } else {
        delete pieces[entry.pieceId]
        delete chests[entry.pieceId]
      }
    }

    for (const entry of this.confirmedAwaitingSync.values()) {
      applyEntry(entry)
    }
    for (const entry of this.pendingByCommandId.values()) {
      applyEntry(entry)
    }

    return {
      ...authoritativeWorld,
      pieces,
      chests
    }
  }

  getPendingPieceIds(): ReadonlySet<string> {
    const ids = new Set<string>()
    for (const entry of this.pendingByCommandId.values()) {
      if (entry.kind === "PlacePiece") {
        ids.add(entry.piece.id)
      }
    }
    return ids
  }

  getPendingCount(): number {
    return this.pendingByCommandId.size
  }

  hasPending(commandId: string): boolean {
    return this.pendingByCommandId.has(commandId)
  }

  clear(): void {
    this.pendingByCommandId.clear()
    this.confirmedAwaitingSync.clear()
  }
}
