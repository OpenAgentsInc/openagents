/**
 * Authoritative PostgreSQL persistence layer for OpenAgents GameBuilder Worlds
 * (`sw_worlds`, `sw_world_members`, `sw_world_bans`, `sw_world_claims`,
 * `sw_world_audit_log`, `sw_parent_approvals`), plus an in-memory adapter for
 * zero-dependency local dev and Vitest.
 */

import { Pool } from "pg"
import type {
  AuditEntry,
  ParentApprovalRequest,
  ParentPermissionScope,
  WorldManifest,
  WorldSnapshot
} from "@openagentsinc/worlds"

export type BackupReason =
  | "auto"
  | "hourly"
  | "daily"
  | "pre_migration"
  | "pre_restore"
  | "manual"
  | "offline_sync"

export interface WorldBackupRecord {
  readonly worldId: string
  readonly backupId: string
  readonly worldRev: number
  readonly reason: BackupReason
  readonly createdAtMs: number
  readonly pieceCount: number
  readonly chestCount: number
  readonly sizeBytes: number
  readonly checksum: string
  readonly blobKey: string
}

export interface WorldRecordSummary {
  readonly worldId: string
  readonly inviteCode: string
  readonly name: string
  readonly seed: string
  readonly ownerActorId: string
  readonly ownerName: string
  readonly accessState: string
  readonly modPackId: string
  readonly worldRev: number
  readonly updatedAtMs: number
}

export interface WorldsDb {
  readonly kind: "postgres" | "memory"
  readonly pool?: Pool | undefined
  readonly init: () => Promise<void>
  readonly close: () => Promise<void>
  readonly upsertWorld: (snapshot: WorldSnapshot, latestGcsKey?: string) => Promise<void>
  readonly getWorldById: (worldId: string) => Promise<{
    readonly manifest: WorldManifest
    readonly latestGcsKey: string | null
    readonly fallbackSnapshot: WorldSnapshot | null
  } | null>
  readonly getWorldByInviteCode: (code: string) => Promise<WorldRecordSummary | null>
  readonly listRecentWorlds: (limit?: number) => Promise<ReadonlyArray<WorldRecordSummary>>
  readonly appendAuditEntry: (worldId: string, entry: AuditEntry) => Promise<void>
  readonly syncAuditUndoneFlags: (worldId: string, entries: ReadonlyArray<AuditEntry>) => Promise<void>
  readonly queryAuditLog: (
    worldId: string,
    opts?: { readonly targetId?: string | undefined; readonly actorId?: string | undefined; readonly limit?: number | undefined }
  ) => Promise<ReadonlyArray<AuditEntry>>
  readonly createParentApproval: (req: ParentApprovalRequest) => Promise<void>
  readonly getParentApproval: (requestId: string) => Promise<ParentApprovalRequest | null>
  readonly findApprovedForChild: (worldId: string, childActorId: string) => Promise<boolean>
  readonly resolveParentApproval: (
    requestId: string,
    status: "approved" | "denied",
    resolvedAtMs: number,
    meta?: { readonly scope?: ParentPermissionScope | undefined; readonly grantId?: string | undefined }
  ) => Promise<ParentApprovalRequest | null>
  readonly upsertWorldBackup: (record: WorldBackupRecord) => Promise<void>
  readonly listWorldBackups: (
    worldId: string,
    limit?: number
  ) => Promise<ReadonlyArray<WorldBackupRecord>>
  readonly getWorldBackup: (
    worldId: string,
    backupId: string
  ) => Promise<WorldBackupRecord | null>
  readonly deleteWorldBackups: (
    worldId: string,
    backupIds: ReadonlyArray<string>
  ) => Promise<void>
}

const MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS sw_worlds (
  world_id TEXT PRIMARY KEY,
  invite_code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  seed TEXT NOT NULL,
  generator_version INT NOT NULL DEFAULT 1,
  schema_version INT NOT NULL DEFAULT 1,
  world_rev INT NOT NULL DEFAULT 1,
  mod_pack_id TEXT NOT NULL DEFAULT 'vanilla-mars',
  access_state TEXT NOT NULL DEFAULT 'open',
  owner_actor_id TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  latest_gcs_key TEXT,
  manifest_json JSONB NOT NULL,
  snapshot_json JSONB NOT NULL,
  updated_at_ms BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS sw_world_members (
  world_id TEXT NOT NULL REFERENCES sw_worlds(world_id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  pub_key TEXT NOT NULL,
  role TEXT NOT NULL,
  joined_at_ms BIGINT NOT NULL,
  PRIMARY KEY (world_id, actor_id)
);

CREATE TABLE IF NOT EXISTS sw_world_bans (
  world_id TEXT NOT NULL REFERENCES sw_worlds(world_id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  pub_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  banned_by TEXT NOT NULL,
  reason TEXT NOT NULL,
  banned_at_ms BIGINT NOT NULL,
  PRIMARY KEY (world_id, actor_id)
);

CREATE TABLE IF NOT EXISTS sw_world_claims (
  world_id TEXT NOT NULL REFERENCES sw_worlds(world_id) ON DELETE CASCADE,
  claim_id TEXT NOT NULL,
  claim_json JSONB NOT NULL,
  PRIMARY KEY (world_id, claim_id)
);

CREATE TABLE IF NOT EXISTS sw_world_audit_log (
  world_id TEXT NOT NULL REFERENCES sw_worlds(world_id) ON DELETE CASCADE,
  seq INT NOT NULL,
  wall_time_ms BIGINT NOT NULL,
  tick INT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT NOT NULL,
  x DOUBLE PRECISION NOT NULL,
  y DOUBLE PRECISION NOT NULL,
  z DOUBLE PRECISION NOT NULL,
  summary TEXT NOT NULL,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  undone BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (world_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_sw_audit_world_target ON sw_world_audit_log (world_id, target_id, seq DESC);
CREATE INDEX IF NOT EXISTS idx_sw_audit_world_actor ON sw_world_audit_log (world_id, actor_id, seq DESC);

CREATE TABLE IF NOT EXISTS sw_parent_approvals (
  request_id TEXT PRIMARY KEY,
  world_id TEXT NOT NULL,
  world_name TEXT NOT NULL,
  invite_code TEXT NOT NULL,
  child_actor_id TEXT NOT NULL,
  child_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at_ms BIGINT NOT NULL,
  resolved_at_ms BIGINT,
  host_actor_id TEXT,
  host_name TEXT,
  parent_contact TEXT,
  expires_at_ms BIGINT,
  scope TEXT,
  grant_id TEXT
);
ALTER TABLE sw_parent_approvals ADD COLUMN IF NOT EXISTS host_actor_id TEXT;
ALTER TABLE sw_parent_approvals ADD COLUMN IF NOT EXISTS host_name TEXT;
ALTER TABLE sw_parent_approvals ADD COLUMN IF NOT EXISTS parent_contact TEXT;
ALTER TABLE sw_parent_approvals ADD COLUMN IF NOT EXISTS expires_at_ms BIGINT;
ALTER TABLE sw_parent_approvals ADD COLUMN IF NOT EXISTS scope TEXT;
ALTER TABLE sw_parent_approvals ADD COLUMN IF NOT EXISTS grant_id TEXT;
CREATE INDEX IF NOT EXISTS idx_sw_parent_child ON sw_parent_approvals (world_id, child_actor_id, status);

CREATE TABLE IF NOT EXISTS sw_world_backups (
  world_id TEXT NOT NULL REFERENCES sw_worlds(world_id) ON DELETE CASCADE,
  backup_id TEXT NOT NULL,
  world_rev INT NOT NULL,
  reason TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL,
  piece_count INT NOT NULL,
  chest_count INT NOT NULL,
  size_bytes INT NOT NULL,
  checksum TEXT NOT NULL,
  blob_key TEXT NOT NULL,
  PRIMARY KEY (world_id, backup_id)
);
CREATE INDEX IF NOT EXISTS idx_sw_backups_world_created ON sw_world_backups (world_id, created_at_ms DESC);
`

export const createPostgresDb = (connectionString: string): WorldsDb => {
  const pool = new Pool({
    connectionString,
    max: 6,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  })

  return {
    kind: "postgres",
    pool,
    init: async () => {
      await pool.query(MIGRATION_SQL)
    },
    close: async () => {
      await pool.end()
    },
    upsertWorld: async (snapshot, latestGcsKey) => {
      const m = snapshot.manifest
      const client = await pool.connect()
      try {
        await client.query("BEGIN")
        await client.query(
          `INSERT INTO sw_worlds (
            world_id, invite_code, name, seed, generator_version, schema_version,
            world_rev, mod_pack_id, access_state, owner_actor_id, owner_name,
            latest_gcs_key, manifest_json, snapshot_json, updated_at_ms
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15)
          ON CONFLICT (world_id) DO UPDATE SET
            invite_code = EXCLUDED.invite_code,
            name = EXCLUDED.name,
            schema_version = EXCLUDED.schema_version,
            world_rev = EXCLUDED.world_rev,
            mod_pack_id = EXCLUDED.mod_pack_id,
            access_state = EXCLUDED.access_state,
            latest_gcs_key = COALESCE(EXCLUDED.latest_gcs_key, sw_worlds.latest_gcs_key),
            manifest_json = EXCLUDED.manifest_json,
            snapshot_json = EXCLUDED.snapshot_json,
            updated_at_ms = EXCLUDED.updated_at_ms`,
          [
            m.worldId,
            m.inviteCode,
            m.name,
            m.seed,
            m.generatorVersion,
            m.schemaVersion,
            m.worldRev,
            m.modPackId,
            m.accessState,
            m.ownerActorId,
            m.ownerName,
            latestGcsKey ?? null,
            JSON.stringify(m),
            JSON.stringify(snapshot),
            m.updatedAtMs
          ]
        )

        for (const mem of snapshot.members) {
          await client.query(
            `INSERT INTO sw_world_members (world_id, actor_id, display_name, pub_key, role, joined_at_ms)
             VALUES ($1,$2,$3,$4,$5,$6)
             ON CONFLICT (world_id, actor_id) DO UPDATE SET
               display_name = EXCLUDED.display_name,
               pub_key = EXCLUDED.pub_key,
               role = EXCLUDED.role`,
            [m.worldId, mem.actorId, mem.displayName, mem.pubKey, mem.role, mem.joinedAtMs]
          )
        }

        for (const ban of snapshot.bans) {
          await client.query(
            `INSERT INTO sw_world_bans (world_id, actor_id, pub_key, display_name, banned_by, reason, banned_at_ms)
             VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (world_id, actor_id) DO NOTHING`,
            [m.worldId, ban.actorId, ban.pubKey, ban.displayName, ban.bannedBy, ban.reason, ban.bannedAtMs]
          )
        }

        for (const claim of snapshot.claims) {
          await client.query(
            `INSERT INTO sw_world_claims (world_id, claim_id, claim_json)
             VALUES ($1,$2,$3::jsonb)
             ON CONFLICT (world_id, claim_id) DO UPDATE SET claim_json = EXCLUDED.claim_json`,
            [m.worldId, claim.id, JSON.stringify(claim)]
          )
        }

        for (const entry of snapshot.auditLog.slice(-200)) {
          await client.query(
            `INSERT INTO sw_world_audit_log (
               world_id, seq, wall_time_ms, tick, actor_id, actor_name,
               action, target_id, x, y, z, summary, before_json, after_json, undone
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
             ON CONFLICT (world_id, seq) DO UPDATE SET undone = EXCLUDED.undone`,
            [
              m.worldId,
              entry.seq,
              entry.wallTimeMs,
              entry.tick,
              entry.actorId,
              entry.actorName,
              entry.action,
              entry.targetId,
              entry.x,
              entry.y,
              entry.z,
              entry.summary,
              entry.beforeJson,
              entry.afterJson,
              entry.undone
            ]
          )
        }

        await client.query("COMMIT")
      } catch (err) {
        await client.query("ROLLBACK")
        throw err
      } finally {
        client.release()
      }
    },
    getWorldById: async (worldId) => {
      const res = await pool.query<{
        manifest_json: WorldManifest
        latest_gcs_key: string | null
        snapshot_json: WorldSnapshot
      }>(
        "SELECT manifest_json, latest_gcs_key, snapshot_json FROM sw_worlds WHERE world_id = $1",
        [worldId]
      )
      const row = res.rows[0]
      if (!row) return null
      return {
        manifest: row.manifest_json,
        latestGcsKey: row.latest_gcs_key,
        fallbackSnapshot: row.snapshot_json
      }
    },
    getWorldByInviteCode: async (code) => {
      const res = await pool.query<{
        world_id: string
        invite_code: string
        name: string
        seed: string
        owner_actor_id: string
        owner_name: string
        access_state: string
        mod_pack_id: string
        world_rev: number
        updated_at_ms: string
      }>(
        `SELECT world_id, invite_code, name, seed, owner_actor_id, owner_name,
                access_state, mod_pack_id, world_rev, updated_at_ms
         FROM sw_worlds WHERE UPPER(invite_code) = UPPER($1)`,
        [code]
      )
      const r = res.rows[0]
      if (!r) return null
      return {
        worldId: r.world_id,
        inviteCode: r.invite_code,
        name: r.name,
        seed: r.seed,
        ownerActorId: r.owner_actor_id,
        ownerName: r.owner_name,
        accessState: r.access_state,
        modPackId: r.mod_pack_id,
        worldRev: r.world_rev,
        updatedAtMs: Number(r.updated_at_ms)
      }
    },
    listRecentWorlds: async (limit = 20) => {
      const res = await pool.query<{
        world_id: string
        invite_code: string
        name: string
        seed: string
        owner_actor_id: string
        owner_name: string
        access_state: string
        mod_pack_id: string
        world_rev: number
        updated_at_ms: string
      }>(
        `SELECT world_id, invite_code, name, seed, owner_actor_id, owner_name,
                access_state, mod_pack_id, world_rev, updated_at_ms
         FROM sw_worlds ORDER BY updated_at_ms DESC LIMIT $1`,
        [limit]
      )
      return res.rows.map((r) => ({
        worldId: r.world_id,
        inviteCode: r.invite_code,
        name: r.name,
        seed: r.seed,
        ownerActorId: r.owner_actor_id,
        ownerName: r.owner_name,
        accessState: r.access_state,
        modPackId: r.mod_pack_id,
        worldRev: r.world_rev,
        updatedAtMs: Number(r.updated_at_ms)
      }))
    },
    appendAuditEntry: async (worldId, entry) => {
      await pool.query(
        `INSERT INTO sw_world_audit_log (
           world_id, seq, wall_time_ms, tick, actor_id, actor_name,
           action, target_id, x, y, z, summary, before_json, after_json, undone
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         ON CONFLICT (world_id, seq) DO UPDATE SET undone = EXCLUDED.undone`,
        [
          worldId,
          entry.seq,
          entry.wallTimeMs,
          entry.tick,
          entry.actorId,
          entry.actorName,
          entry.action,
          entry.targetId,
          entry.x,
          entry.y,
          entry.z,
          entry.summary,
          entry.beforeJson,
          entry.afterJson,
          entry.undone
        ]
      )
    },
    syncAuditUndoneFlags: async (worldId, entries) => {
      for (const e of entries) {
        if (e.undone) {
          await pool.query(
            "UPDATE sw_world_audit_log SET undone = TRUE WHERE world_id = $1 AND seq = $2",
            [worldId, e.seq]
          )
        }
      }
    },
    queryAuditLog: async (worldId, opts) => {
      const params: Array<unknown> = [worldId]
      const where = ["world_id = $1"]
      if (opts?.targetId) {
        params.push(opts.targetId)
        where.push(`target_id = $${params.length}`)
      }
      if (opts?.actorId) {
        params.push(opts.actorId)
        where.push(`actor_id = $${params.length}`)
      }
      const limit = Math.max(1, Math.min(200, opts?.limit ?? 50))
      params.push(limit)
      const res = await pool.query<{
        seq: number
        wall_time_ms: string
        tick: number
        actor_id: string
        actor_name: string
        action: AuditEntry["action"]
        target_id: string
        x: number
        y: number
        z: number
        summary: string
        before_json: string
        after_json: string
        undone: boolean
      }>(
        `SELECT seq, wall_time_ms, tick, actor_id, actor_name, action, target_id,
                x, y, z, summary, before_json, after_json, undone
         FROM sw_world_audit_log
         WHERE ${where.join(" AND ")}
         ORDER BY seq DESC
         LIMIT $${params.length}`,
        params
      )
      return res.rows.map((r) => ({
        seq: r.seq,
        wallTimeMs: Number(r.wall_time_ms),
        tick: r.tick,
        actorId: r.actor_id,
        actorName: r.actor_name,
        action: r.action,
        targetId: r.target_id,
        x: r.x,
        y: r.y,
        z: r.z,
        summary: r.summary,
        beforeJson: r.before_json,
        afterJson: r.after_json,
        undone: r.undone
      }))
    },
    createParentApproval: async (req) => {
      await pool.query(
        `INSERT INTO sw_parent_approvals (
           request_id, world_id, world_name, invite_code,
           child_actor_id, child_name, status, created_at_ms,
           host_actor_id, host_name, parent_contact, expires_at_ms, scope, grant_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (request_id) DO NOTHING`,
        [
          req.requestId,
          req.worldId,
          req.worldName,
          req.inviteCode,
          req.childActorId,
          req.childName,
          req.status,
          req.createdAtMs,
          req.hostActorId ?? null,
          req.hostName ?? null,
          req.parentContact ?? null,
          req.expiresAtMs ?? null,
          req.scope ?? null,
          req.grantId ?? null
        ]
      )
    },
    getParentApproval: async (requestId) => {
      const res = await pool.query<{
        request_id: string
        world_id: string
        world_name: string
        invite_code: string
        child_actor_id: string
        child_name: string
        status: "pending" | "approved" | "denied"
        created_at_ms: string
        resolved_at_ms: string | null
        host_actor_id: string | null
        host_name: string | null
        parent_contact: string | null
        expires_at_ms: string | null
        scope: ParentPermissionScope | null
        grant_id: string | null
      }>("SELECT * FROM sw_parent_approvals WHERE request_id = $1", [requestId])
      const r = res.rows[0]
      if (!r) return null
      return {
        requestId: r.request_id,
        worldId: r.world_id,
        worldName: r.world_name,
        inviteCode: r.invite_code,
        childActorId: r.child_actor_id,
        childName: r.child_name,
        status: r.status,
        createdAtMs: Number(r.created_at_ms),
        ...(r.resolved_at_ms ? { resolvedAtMs: Number(r.resolved_at_ms) } : {}),
        ...(r.host_actor_id ? { hostActorId: r.host_actor_id } : {}),
        ...(r.host_name ? { hostName: r.host_name } : {}),
        ...(r.parent_contact ? { parentContact: r.parent_contact } : {}),
        ...(r.expires_at_ms ? { expiresAtMs: Number(r.expires_at_ms) } : {}),
        ...(r.scope ? { scope: r.scope } : {}),
        ...(r.grant_id ? { grantId: r.grant_id } : {})
      }
    },
    findApprovedForChild: async (worldId, childActorId) => {
      const res = await pool.query(
        "SELECT 1 FROM sw_parent_approvals WHERE world_id = $1 AND child_actor_id = $2 AND status = 'approved' LIMIT 1",
        [worldId, childActorId]
      )
      return res.rowCount !== null && res.rowCount > 0
    },
    resolveParentApproval: async (requestId, status, resolvedAtMs, meta) => {
      const res = await pool.query<{
        request_id: string
        world_id: string
        world_name: string
        invite_code: string
        child_actor_id: string
        child_name: string
        status: "pending" | "approved" | "denied"
        created_at_ms: string
        resolved_at_ms: string | null
        host_actor_id: string | null
        host_name: string | null
        parent_contact: string | null
        expires_at_ms: string | null
        scope: ParentPermissionScope | null
        grant_id: string | null
      }>(
        `UPDATE sw_parent_approvals
         SET status = $2,
             resolved_at_ms = $3,
             scope = COALESCE($4, scope),
             grant_id = COALESCE($5, grant_id)
         WHERE request_id = $1
         RETURNING *`,
        [requestId, status, resolvedAtMs, meta?.scope ?? null, meta?.grantId ?? null]
      )
      const r = res.rows[0]
      if (!r) return null
      return {
        requestId: r.request_id,
        worldId: r.world_id,
        worldName: r.world_name,
        inviteCode: r.invite_code,
        childActorId: r.child_actor_id,
        childName: r.child_name,
        status: r.status,
        createdAtMs: Number(r.created_at_ms),
        ...(r.resolved_at_ms ? { resolvedAtMs: Number(r.resolved_at_ms) } : {}),
        ...(r.host_actor_id ? { hostActorId: r.host_actor_id } : {}),
        ...(r.host_name ? { hostName: r.host_name } : {}),
        ...(r.parent_contact ? { parentContact: r.parent_contact } : {}),
        ...(r.expires_at_ms ? { expiresAtMs: Number(r.expires_at_ms) } : {}),
        ...(r.scope ? { scope: r.scope } : {}),
        ...(r.grant_id ? { grantId: r.grant_id } : {})
      }
    },
    upsertWorldBackup: async (record) => {
      await pool.query(
        `INSERT INTO sw_world_backups (
           world_id, backup_id, world_rev, reason, created_at_ms,
           piece_count, chest_count, size_bytes, checksum, blob_key
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (world_id, backup_id) DO UPDATE SET
           world_rev = EXCLUDED.world_rev,
           reason = EXCLUDED.reason,
           created_at_ms = EXCLUDED.created_at_ms,
           piece_count = EXCLUDED.piece_count,
           chest_count = EXCLUDED.chest_count,
           size_bytes = EXCLUDED.size_bytes,
           checksum = EXCLUDED.checksum,
           blob_key = EXCLUDED.blob_key`,
        [
          record.worldId,
          record.backupId,
          record.worldRev,
          record.reason,
          record.createdAtMs,
          record.pieceCount,
          record.chestCount,
          record.sizeBytes,
          record.checksum,
          record.blobKey
        ]
      )
    },
    listWorldBackups: async (worldId, limit = 100) => {
      const safeLimit = Math.max(1, Math.min(1000, limit))
      const res = await pool.query<{
        world_id: string
        backup_id: string
        world_rev: number
        reason: BackupReason
        created_at_ms: string
        piece_count: number
        chest_count: number
        size_bytes: number
        checksum: string
        blob_key: string
      }>(
        `SELECT world_id, backup_id, world_rev, reason, created_at_ms,
                piece_count, chest_count, size_bytes, checksum, blob_key
         FROM sw_world_backups
         WHERE world_id = $1
         ORDER BY created_at_ms DESC, backup_id DESC
         LIMIT $2`,
        [worldId, safeLimit]
      )
      return res.rows.map((r) => ({
        worldId: r.world_id,
        backupId: r.backup_id,
        worldRev: r.world_rev,
        reason: r.reason,
        createdAtMs: Number(r.created_at_ms),
        pieceCount: r.piece_count,
        chestCount: r.chest_count,
        sizeBytes: r.size_bytes,
        checksum: r.checksum,
        blobKey: r.blob_key
      }))
    },
    getWorldBackup: async (worldId, backupId) => {
      const res = await pool.query<{
        world_id: string
        backup_id: string
        world_rev: number
        reason: BackupReason
        created_at_ms: string
        piece_count: number
        chest_count: number
        size_bytes: number
        checksum: string
        blob_key: string
      }>(
        `SELECT world_id, backup_id, world_rev, reason, created_at_ms,
                piece_count, chest_count, size_bytes, checksum, blob_key
         FROM sw_world_backups
         WHERE world_id = $1 AND backup_id = $2`,
        [worldId, backupId]
      )
      const r = res.rows[0]
      if (!r) return null
      return {
        worldId: r.world_id,
        backupId: r.backup_id,
        worldRev: r.world_rev,
        reason: r.reason,
        createdAtMs: Number(r.created_at_ms),
        pieceCount: r.piece_count,
        chestCount: r.chest_count,
        sizeBytes: r.size_bytes,
        checksum: r.checksum,
        blobKey: r.blob_key
      }
    },
    deleteWorldBackups: async (worldId, backupIds) => {
      if (backupIds.length === 0) return
      await pool.query(
        "DELETE FROM sw_world_backups WHERE world_id = $1 AND backup_id = ANY($2::text[])",
        [worldId, [...backupIds]]
      )
    }
  }
}

export const createMemoryDb = (): WorldsDb => {
  const worlds = new Map<
    string,
    { manifest: WorldManifest; latestGcsKey: string | null; snapshot: WorldSnapshot }
  >()
  const audits = new Map<string, Array<AuditEntry>>()
  const approvals = new Map<string, ParentApprovalRequest>()
  const backups = new Map<string, Map<string, WorldBackupRecord>>()

  return {
    kind: "memory",
    init: async () => undefined,
    close: async () => undefined,
    upsertWorld: async (snapshot, latestGcsKey) => {
      const id = snapshot.manifest.worldId
      const prev = worlds.get(id)
      worlds.set(id, {
        manifest: structuredClone(snapshot.manifest),
        latestGcsKey: latestGcsKey ?? prev?.latestGcsKey ?? null,
        snapshot: structuredClone(snapshot)
      })
      audits.set(id, snapshot.auditLog.map((e) => ({ ...e })))
    },
    getWorldById: async (worldId) => {
      const rec = worlds.get(worldId)
      if (!rec) return null
      return {
        manifest: structuredClone(rec.manifest),
        latestGcsKey: rec.latestGcsKey,
        fallbackSnapshot: structuredClone(rec.snapshot)
      }
    },
    getWorldByInviteCode: async (code) => {
      const upper = code.toUpperCase()
      for (const rec of worlds.values()) {
        if (rec.manifest.inviteCode.toUpperCase() === upper) {
          return {
            worldId: rec.manifest.worldId,
            inviteCode: rec.manifest.inviteCode,
            name: rec.manifest.name,
            seed: rec.manifest.seed,
            ownerActorId: rec.manifest.ownerActorId,
            ownerName: rec.manifest.ownerName,
            accessState: rec.manifest.accessState,
            modPackId: rec.manifest.modPackId,
            worldRev: rec.manifest.worldRev,
            updatedAtMs: rec.manifest.updatedAtMs
          }
        }
      }
      return null
    },
    listRecentWorlds: async (limit = 20) =>
      Array.from(worlds.values())
        .sort((a, b) => b.manifest.updatedAtMs - a.manifest.updatedAtMs)
        .slice(0, limit)
        .map((rec) => ({
          worldId: rec.manifest.worldId,
          inviteCode: rec.manifest.inviteCode,
          name: rec.manifest.name,
          seed: rec.manifest.seed,
          ownerActorId: rec.manifest.ownerActorId,
          ownerName: rec.manifest.ownerName,
          accessState: rec.manifest.accessState,
          modPackId: rec.manifest.modPackId,
          worldRev: rec.manifest.worldRev,
          updatedAtMs: rec.manifest.updatedAtMs
        })),
    appendAuditEntry: async (worldId, entry) => {
      const list = audits.get(worldId) ?? []
      const idx = list.findIndex((e) => e.seq === entry.seq)
      if (idx >= 0) list[idx] = { ...entry }
      else list.push({ ...entry })
      audits.set(worldId, list)
    },
    syncAuditUndoneFlags: async (worldId, entries) => {
      const list = audits.get(worldId) ?? []
      const undoneSeqs = new Set(entries.filter((e) => e.undone).map((e) => e.seq))
      for (let i = 0; i < list.length; i++) {
        if (undoneSeqs.has(list[i]!.seq)) {
          list[i] = { ...list[i]!, undone: true }
        }
      }
    },
    queryAuditLog: async (worldId, opts) => {
      const list = audits.get(worldId) ?? []
      return list
        .filter((e) => {
          if (opts?.targetId && e.targetId !== opts.targetId) return false
          if (opts?.actorId && e.actorId !== opts.actorId) return false
          return true
        })
        .slice(-(opts?.limit ?? 50))
        .reverse()
    },
    createParentApproval: async (req) => {
      approvals.set(req.requestId, { ...req })
    },
    getParentApproval: async (requestId) => {
      const rec = approvals.get(requestId)
      return rec ? { ...rec } : null
    },
    findApprovedForChild: async (worldId, childActorId) => {
      for (const req of approvals.values()) {
        if (req.worldId === worldId && req.childActorId === childActorId && req.status === "approved") {
          return true
        }
      }
      return false
    },
    resolveParentApproval: async (requestId, status, resolvedAtMs, meta) => {
      const rec = approvals.get(requestId)
      if (!rec) return null
      const updated: ParentApprovalRequest = {
        ...rec,
        status,
        resolvedAtMs,
        ...(meta?.scope !== undefined ? { scope: meta.scope } : {}),
        ...(meta?.grantId !== undefined ? { grantId: meta.grantId } : {})
      }
      approvals.set(requestId, updated)
      return updated
    },
    upsertWorldBackup: async (record) => {
      let worldMap = backups.get(record.worldId)
      if (!worldMap) {
        worldMap = new Map()
        backups.set(record.worldId, worldMap)
      }
      worldMap.set(record.backupId, { ...record })
    },
    listWorldBackups: async (worldId, limit = 100) => {
      const worldMap = backups.get(worldId)
      if (!worldMap) return []
      return Array.from(worldMap.values())
        .sort((a, b) => b.createdAtMs - a.createdAtMs || b.backupId.localeCompare(a.backupId))
        .slice(0, Math.max(1, Math.min(1000, limit)))
        .map((r) => ({ ...r }))
    },
    getWorldBackup: async (worldId, backupId) => {
      const rec = backups.get(worldId)?.get(backupId)
      return rec ? { ...rec } : null
    },
    deleteWorldBackups: async (worldId, backupIds) => {
      const worldMap = backups.get(worldId)
      if (!worldMap) return
      for (const id of backupIds) {
        worldMap.delete(id)
      }
    }
  }
}
