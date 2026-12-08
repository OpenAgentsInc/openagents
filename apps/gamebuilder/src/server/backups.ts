/**
 * Automatic rolling versioned backups, retention pruning, point-in-time restore,
 * and clone-from-backup for OpenAgents GameBuilder Worlds.
 */

import crypto from "node:crypto"
import {
  fromWorldSnapshot,
  getActorRole,
  migrateWorldSnapshot,
  toWorldSnapshot,
  type AuditEntry,
  type WorldMember,
  type WorldSimState,
  type WorldSnapshot
} from "@openagentsinc/worlds"
import type { BackupReason, WorldBackupRecord, WorldsDb } from "./db.ts"
import type { WorldBlobStore } from "./gcs.ts"

export type { BackupReason, WorldBackupRecord } from "./db.ts"

export interface BackupSummary {
  readonly backupId: string
  readonly worldRev: number
  readonly reason: BackupReason
  readonly createdAtMs: number
  readonly pieceCount: number
  readonly chestCount: number
  readonly sizeBytes: number
  readonly checksum: string
}

export interface BackupRetentionPolicy {
  readonly maxAuto: number
  readonly maxHourly: number
  readonly maxDaily: number
  readonly maxManual: number
  readonly maxPreMigration: number
  readonly maxPreRestore: number
  readonly maxOfflineSync: number
  readonly autoMinIntervalMs: number
  readonly hourlyBucketMs: number
  readonly dailyBucketMs: number
}

export const DEFAULT_BACKUP_RETENTION_POLICY: BackupRetentionPolicy = {
  maxAuto: 12,
  maxHourly: 24,
  maxDaily: 14,
  maxManual: 20,
  maxPreMigration: 10,
  maxPreRestore: 20,
  maxOfflineSync: 10,
  autoMinIntervalMs: 5 * 60_000,
  hourlyBucketMs: 60 * 60_000,
  dailyBucketMs: 24 * 60 * 60_000
}

export const toBackupSummary = (record: WorldBackupRecord): BackupSummary => ({
  backupId: record.backupId,
  worldRev: record.worldRev,
  reason: record.reason,
  createdAtMs: record.createdAtMs,
  pieceCount: record.pieceCount,
  chestCount: record.chestCount,
  sizeBytes: record.sizeBytes,
  checksum: record.checksum
})

const sortNewestFirst = (a: WorldBackupRecord, b: WorldBackupRecord): number =>
  b.createdAtMs - a.createdAtMs || b.backupId.localeCompare(a.backupId)

/**
 * Pure retention selector returning backups to prune while preserving:
 * - last `maxAuto` auto snapshots
 * - last `maxHourly` distinct hourly buckets (newest per bucket)
 * - last `maxDaily` distinct daily buckets (newest per bucket)
 * - safety snapshots (`pre_migration`, `pre_restore`), manual, and offline_sync up to their caps
 */
export const selectBackupsToPrune = (
  records: ReadonlyArray<WorldBackupRecord>,
  policyOverride?: Partial<BackupRetentionPolicy>
): ReadonlyArray<WorldBackupRecord> => {
  const policy: BackupRetentionPolicy = {
    ...DEFAULT_BACKUP_RETENTION_POLICY,
    ...policyOverride
  }
  const sorted = [...records].sort(sortNewestFirst)
  const keepIds = new Set<string>()

  const keepSimpleCap = (reason: BackupReason, cap: number) => {
    let kept = 0
    for (const rec of sorted) {
      if (rec.reason !== reason) continue
      if (kept < cap) {
        keepIds.add(rec.backupId)
        kept += 1
      }
    }
  }

  const keepBucketedCap = (reason: BackupReason, bucketMs: number, cap: number) => {
    const seenBuckets = new Set<number>()
    for (const rec of sorted) {
      if (rec.reason !== reason) continue
      const bucket = Math.floor(rec.createdAtMs / Math.max(1, bucketMs))
      if (seenBuckets.has(bucket)) continue
      if (seenBuckets.size < cap) {
        seenBuckets.add(bucket)
        keepIds.add(rec.backupId)
      }
    }
  }

  keepSimpleCap("auto", policy.maxAuto)
  keepBucketedCap("hourly", policy.hourlyBucketMs, policy.maxHourly)
  keepBucketedCap("daily", policy.dailyBucketMs, policy.maxDaily)
  keepSimpleCap("manual", policy.maxManual)
  keepSimpleCap("pre_migration", policy.maxPreMigration)
  keepSimpleCap("pre_restore", policy.maxPreRestore)
  keepSimpleCap("offline_sync", policy.maxOfflineSync)

  return sorted.filter((rec) => !keepIds.has(rec.backupId))
}

const sha256Json = (value: unknown): string =>
  crypto.createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex")

export interface WorldBackupServiceOptions {
  readonly db: WorldsDb
  readonly blobs: WorldBlobStore
  readonly policy?: Partial<BackupRetentionPolicy> | undefined
  readonly now?: (() => number) | undefined
}

export class WorldBackupService {
  readonly db: WorldsDb
  readonly blobs: WorldBlobStore
  readonly policy: BackupRetentionPolicy
  readonly now: () => number

  constructor(options: WorldBackupServiceOptions) {
    this.db = options.db
    this.blobs = options.blobs
    this.policy = { ...DEFAULT_BACKUP_RETENTION_POLICY, ...options.policy }
    this.now = options.now ?? (() => Date.now())
  }

  async createBackup(
    snapshot: WorldSnapshot,
    reason: BackupReason,
    nowMs = this.now(),
    rawPayload?: unknown
  ): Promise<WorldBackupRecord> {
    const worldId = snapshot.manifest.worldId
    const backupId = `bk_${nowMs}_${reason}_${crypto.randomBytes(4).toString("hex")}`
    const blobKey = `worlds/${worldId}/backups/${backupId}.json`
    const saved = await this.blobs.saveObjectJson(blobKey, rawPayload ?? snapshot)

    const record: WorldBackupRecord = {
      worldId,
      backupId,
      worldRev: snapshot.manifest.worldRev,
      reason,
      createdAtMs: nowMs,
      pieceCount: snapshot.pieces.length,
      chestCount: snapshot.chests.length,
      sizeBytes: saved.sizeBytes,
      checksum: saved.sha256,
      blobKey
    }

    await this.db.upsertWorldBackup(record)
    await this.pruneBackups(worldId)
    return record
  }

  async maybeCreateRollingBackups(
    snapshot: WorldSnapshot,
    nowMs = this.now()
  ): Promise<ReadonlyArray<WorldBackupRecord>> {
    const worldId = snapshot.manifest.worldId
    const existing = await this.db.listWorldBackups(worldId, 500)
    const created: Array<WorldBackupRecord> = []

    const dayBucket = Math.floor(nowMs / Math.max(1, this.policy.dailyBucketMs))
    const hasDaily = existing.some(
      (b) => b.reason === "daily" && Math.floor(b.createdAtMs / Math.max(1, this.policy.dailyBucketMs)) === dayBucket
    )
    if (!hasDaily) {
      created.push(await this.createBackup(snapshot, "daily", nowMs))
    }

    const hourBucket = Math.floor(nowMs / Math.max(1, this.policy.hourlyBucketMs))
    const hasHourly = existing.some(
      (b) => b.reason === "hourly" && Math.floor(b.createdAtMs / Math.max(1, this.policy.hourlyBucketMs)) === hourBucket
    )
    if (!hasHourly) {
      created.push(await this.createBackup(snapshot, "hourly", nowMs))
    }

    if (created.length === 0) {
      const latestAuto = existing.find((b) => b.reason === "auto")
      const elapsed = latestAuto ? nowMs - latestAuto.createdAtMs : Number.POSITIVE_INFINITY
      if (elapsed >= this.policy.autoMinIntervalMs) {
        const snapChecksum = sha256Json(snapshot)
        const latestChecksum = latestAuto?.checksum ?? existing[0]?.checksum
        if (snapChecksum !== latestChecksum) {
          created.push(await this.createBackup(snapshot, "auto", nowMs))
        }
      }
    }

    return created
  }

  async listBackupRecords(worldId: string, limit = 100): Promise<ReadonlyArray<WorldBackupRecord>> {
    return this.db.listWorldBackups(worldId, limit)
  }

  async listBackups(worldId: string, limit = 100): Promise<ReadonlyArray<BackupSummary>> {
    const rows = await this.db.listWorldBackups(worldId, limit)
    return rows.map(toBackupSummary)
  }

  async loadBackupSnapshot(
    worldId: string,
    backupId: string
  ): Promise<{ readonly record: WorldBackupRecord; readonly snapshot: WorldSnapshot } | null> {
    const record = await this.db.getWorldBackup(worldId, backupId)
    if (!record) return null
    const raw = await this.blobs.loadObjectJson<unknown>(record.blobKey)
    if (!raw) return null
    const migrated = migrateWorldSnapshot(raw).snapshot
    return { record, snapshot: migrated }
  }

  async pruneBackups(worldId: string): Promise<ReadonlyArray<string>> {
    const all = await this.db.listWorldBackups(worldId, 1000)
    const toPrune = selectBackupsToPrune(all, this.policy)
    if (toPrune.length === 0) return []
    const ids = toPrune.map((b) => b.backupId)
    await this.db.deleteWorldBackups(worldId, ids)
    await Promise.allSettled(toPrune.map((b) => this.blobs.deleteObject(b.blobKey)))
    return ids
  }
}

export const buildRestoredWorldState = (params: {
  readonly currentState: WorldSimState
  readonly targetSnapshot: WorldSnapshot
  readonly backupRecord: WorldBackupRecord
  readonly safetyBackupId: string
  readonly actorId: string
  readonly actorName: string
  readonly nowMs: number
  readonly activeSessionActorIds?: ReadonlySet<string> | undefined
}): {
  readonly state: WorldSimState
  readonly snapshot: WorldSnapshot
  readonly auditEntry: AuditEntry
} => {
  const migratedTarget = migrateWorldSnapshot(params.targetSnapshot).snapshot
  const restoredBase = fromWorldSnapshot(migratedTarget)
  const nextWorldRev = Math.max(params.currentState.manifest.worldRev, migratedTarget.manifest.worldRev) + 1
  const auditSeq = Math.max(params.currentState.nextAuditSeq, migratedTarget.nextAuditSeq)

  const auditEntry: AuditEntry = {
    seq: auditSeq,
    wallTimeMs: params.nowMs,
    tick: Math.max(params.currentState.tick, restoredBase.tick),
    actorId: params.actorId,
    actorName: params.actorName,
    action: "RestoreBackup",
    targetId: params.backupRecord.backupId,
    x: 0,
    y: 0,
    z: 0,
    summary: `${params.actorName} restored backup rev ${params.backupRecord.worldRev}`,
    beforeJson: JSON.stringify({
      worldRev: params.currentState.manifest.worldRev,
      pieceCount: Object.keys(params.currentState.pieces).length,
      chestCount: Object.keys(params.currentState.chests).length,
      safetyBackupId: params.safetyBackupId
    }),
    afterJson: JSON.stringify({
      restoredBackupId: params.backupRecord.backupId,
      restoredFromRev: params.backupRecord.worldRev,
      worldRev: nextWorldRev,
      pieceCount: migratedTarget.pieces.length,
      chestCount: migratedTarget.chests.length
    }),
    undone: false
  }

  const players: Record<string, WorldSimState["players"][string]> = { ...restoredBase.players }
  for (const [id, player] of Object.entries(players)) {
    const isConnected = params.activeSessionActorIds?.has(id) ?? false
    players[id] = {
      ...player,
      connected: isConnected,
      inReconnectHold: false
    }
  }
  if (params.activeSessionActorIds) {
    for (const activeId of params.activeSessionActorIds) {
      const livePlayer = params.currentState.players[activeId]
      if (!players[activeId] && livePlayer) {
        players[activeId] = {
          ...livePlayer,
          role: getActorRole(restoredBase, activeId),
          connected: true,
          inReconnectHold: false
        }
      }
    }
  }

  const state: WorldSimState = {
    ...restoredBase,
    manifest: {
      ...restoredBase.manifest,
      worldId: params.currentState.manifest.worldId,
      inviteCode: params.currentState.manifest.inviteCode,
      worldRev: nextWorldRev,
      updatedAtMs: params.nowMs
    },
    tick: Math.max(params.currentState.tick, restoredBase.tick),
    nextAuditSeq: auditSeq + 1,
    auditLog: [...params.currentState.auditLog, auditEntry],
    players
  }

  return {
    state,
    snapshot: toWorldSnapshot(state),
    auditEntry
  }
}

export const buildClonedWorldFromBackup = (params: {
  readonly sourceState: WorldSimState
  readonly targetSnapshot: WorldSnapshot
  readonly backupRecord: WorldBackupRecord
  readonly safetyBackupId: string
  readonly actorId: string
  readonly actorName: string
  readonly newWorldId: string
  readonly newInviteCode: string
  readonly cloneName?: string | undefined
  readonly nowMs: number
}): {
  readonly clonedSnapshot: WorldSnapshot
  readonly sourceStateUpdated: WorldSimState
  readonly sourceAuditEntry: AuditEntry
  readonly cloneAuditEntry: AuditEntry
} => {
  const migratedTarget = migrateWorldSnapshot(params.targetSnapshot).snapshot
  const clonedBase = fromWorldSnapshot(migratedTarget)
  const finalName = params.cloneName?.trim() || `${migratedTarget.manifest.name} (Copy)`

  const sourceAuditEntry: AuditEntry = {
    seq: params.sourceState.nextAuditSeq,
    wallTimeMs: params.nowMs,
    tick: params.sourceState.tick,
    actorId: params.actorId,
    actorName: params.actorName,
    action: "RestoreBackup",
    targetId: params.backupRecord.backupId,
    x: 0,
    y: 0,
    z: 0,
    summary: `${params.actorName} cloned backup rev ${params.backupRecord.worldRev} as ${finalName}`,
    beforeJson: JSON.stringify({
      sourceWorldId: params.sourceState.manifest.worldId,
      safetyBackupId: params.safetyBackupId
    }),
    afterJson: JSON.stringify({
      clonedWorldId: params.newWorldId,
      restoredBackupId: params.backupRecord.backupId,
      restoredFromRev: params.backupRecord.worldRev
    }),
    undone: false
  }

  const cloneAuditEntry: AuditEntry = {
    seq: 1,
    wallTimeMs: params.nowMs,
    tick: 0,
    actorId: params.actorId,
    actorName: params.actorName,
    action: "RestoreBackup",
    targetId: params.backupRecord.backupId,
    x: 0,
    y: 0,
    z: 0,
    summary: `Cloned from ${params.sourceState.manifest.name} backup rev ${params.backupRecord.worldRev}`,
    beforeJson: JSON.stringify({
      sourceWorldId: params.sourceState.manifest.worldId,
      sourceBackupId: params.backupRecord.backupId
    }),
    afterJson: JSON.stringify({
      clonedWorldId: params.newWorldId,
      pieceCount: migratedTarget.pieces.length,
      chestCount: migratedTarget.chests.length
    }),
    undone: false
  }

  const existingMember =
    clonedBase.members[params.actorId] ?? params.sourceState.members[params.actorId]
  const ownerMember: WorldMember = {
    actorId: params.actorId,
    displayName: params.actorName,
    pubKey: existingMember?.pubKey ?? `ed25519:${params.actorId}`,
    role: "owner",
    joinedAtMs: params.nowMs
  }
  const clonedMembers: Record<string, WorldMember> = {
    ...clonedBase.members,
    [params.actorId]: ownerMember
  }

  const clonedPlayers: Record<string, WorldSimState["players"][string]> = {}
  for (const [id, player] of Object.entries(clonedBase.players)) {
    clonedPlayers[id] = {
      ...player,
      role: clonedMembers[id]?.role ?? player.role,
      connected: false,
      inReconnectHold: false
    }
  }

  const clonedState: WorldSimState = {
    ...clonedBase,
    manifest: {
      ...clonedBase.manifest,
      worldId: params.newWorldId,
      inviteCode: params.newInviteCode,
      name: finalName,
      ownerActorId: params.actorId,
      ownerName: params.actorName,
      remixedFrom: params.sourceState.manifest.worldId,
      worldRev: 1,
      createdAtMs: params.nowMs,
      updatedAtMs: params.nowMs
    },
    tick: 0,
    nextAuditSeq: 2,
    members: clonedMembers,
    players: clonedPlayers,
    auditLog: [cloneAuditEntry]
  }

  const sourceStateUpdated: WorldSimState = {
    ...params.sourceState,
    nextAuditSeq: params.sourceState.nextAuditSeq + 1,
    auditLog: [...params.sourceState.auditLog, sourceAuditEntry]
  }

  return {
    clonedSnapshot: toWorldSnapshot(clonedState),
    sourceStateUpdated,
    sourceAuditEntry,
    cloneAuditEntry
  }
}
