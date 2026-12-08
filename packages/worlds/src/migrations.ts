/**
 * Ordered, pure world snapshot & manifest upcaster chain (`schemaVersion` N -> N+1).
 * Guarantees legacy snapshots and `.e3dworld.zip` archives always open cleanly
 * without losing pieces, chests, claims, members, bans, or audit entries, while
 * pinning `generatorVersion` so existing terrain never shifts.
 */

import { Schema } from "effect"
import {
  CURRENT_SCHEMA_VERSION,
  MIN_SUPPORTED_SCHEMA_VERSION,
  WorldManifestSchema,
  WorldSnapshotSchema,
  type WorldManifest,
  type WorldSnapshot
} from "./schema.ts"
import { DEFAULT_GENERATOR_VERSION, computeTerrainDigest } from "./generator.ts"

export interface SnapshotMigrationStep {
  readonly fromVersion: number
  readonly toVersion: number
  readonly description: string
  readonly upcast: (raw: Record<string, unknown>) => Record<string, unknown>
}

export interface MigrationReport {
  readonly sourceSchemaVersion: number
  readonly targetSchemaVersion: number
  readonly appliedVersions: ReadonlyArray<number>
  readonly migrated: boolean
  readonly futureVersionClamped: boolean
}

export interface MigratedWorldSnapshot {
  readonly snapshot: WorldSnapshot
  readonly report: MigrationReport
}

export interface MigratedWorldManifest {
  readonly manifest: WorldManifest
  readonly report: MigrationReport
}

export interface RunMigrationsOptions {
  readonly steps?: ReadonlyArray<SnapshotMigrationStep> | undefined
  readonly targetVersion?: number | undefined
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const cloneRecord = (value: Record<string, unknown>): Record<string, unknown> =>
  structuredClone(value)

const resolvePinnedGeneratorVersion = (manifest: Record<string, unknown>): number => {
  const raw = manifest.generatorVersion
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1) {
    return raw
  }
  return DEFAULT_GENERATOR_VERSION
}

const deriveNextAuditSeq = (auditLog: unknown): number => {
  if (!Array.isArray(auditLog) || auditLog.length === 0) return 1
  let maxSeq = 0
  for (const item of auditLog) {
    if (isRecord(item) && typeof item.seq === "number" && Number.isFinite(item.seq)) {
      maxSeq = Math.max(maxSeq, item.seq)
    }
  }
  return maxSeq + 1
}

const upcastManifestV1ToV2 = (rawManifest: Record<string, unknown>): Record<string, unknown> => {
  const manifest = cloneRecord(rawManifest)
  const pinnedGeneratorVersion = resolvePinnedGeneratorVersion(manifest)
  manifest.generatorVersion = pinnedGeneratorVersion
  manifest.schemaVersion = 2

  if (manifest.migratedFromSchemaVersion === undefined) {
    manifest.migratedFromSchemaVersion = 1
  }

  if (typeof manifest.seed === "string" && manifest.terrainDigest === undefined) {
    manifest.terrainDigest = computeTerrainDigest(manifest.seed, pinnedGeneratorVersion)
  }

  if (manifest.worldRev === undefined) manifest.worldRev = 1
  if (manifest.modPackId === undefined) manifest.modPackId = "vanilla-mars"
  if (manifest.accessState === undefined) manifest.accessState = "open"
  if (manifest.nightMode === undefined) manifest.nightMode = false
  if (manifest.autoOwnership === undefined) manifest.autoOwnership = true
  if (manifest.triggersPaused === undefined) manifest.triggersPaused = false
  if (manifest.updatedAtMs === undefined) {
    manifest.updatedAtMs = typeof manifest.createdAtMs === "number" ? manifest.createdAtMs : 0
  }

  return manifest
}

/**
 * Pure v1 -> v2 snapshot upcaster:
 * - Pins `generatorVersion` (never upgrades terrain generation on existing worlds)
 * - Records `terrainDigest` and `migratedFromSchemaVersion`
 * - Fills safe defaults for optional/omitted legacy fields
 * - Preserves all pieces, chests, claims, members, bans, auditLog, players, and streamChat
 */
const upcastSnapshotV1ToV2 = (raw: Record<string, unknown>): Record<string, unknown> => {
  const next = cloneRecord(raw)
  const rawManifest = isRecord(next.manifest) ? next.manifest : {}
  next.manifest = upcastManifestV1ToV2(rawManifest)

  if (next.tick === undefined) next.tick = 0
  if (!Array.isArray(next.pieces)) next.pieces = []
  if (!Array.isArray(next.chests)) next.chests = []
  if (!Array.isArray(next.members)) next.members = []
  if (!Array.isArray(next.bans)) next.bans = []
  if (!Array.isArray(next.claims)) next.claims = []
  if (!Array.isArray(next.auditLog)) next.auditLog = []
  if (!Array.isArray(next.players)) next.players = []
  if (!Array.isArray(next.streamChat)) next.streamChat = []
  if (next.nextAuditSeq === undefined) {
    next.nextAuditSeq = deriveNextAuditSeq(next.auditLog)
  }

  return next
}

export const SNAPSHOT_MIGRATIONS: ReadonlyArray<SnapshotMigrationStep> = [
  {
    fromVersion: 1,
    toVersion: 2,
    description: "Pin generatorVersion, compute terrainDigest, and normalize legacy defaults",
    upcast: upcastSnapshotV1ToV2
  }
]

const extractSchemaVersion = (manifest: Record<string, unknown>): number => {
  const raw = manifest.schemaVersion
  if (raw === undefined) return MIN_SUPPORTED_SCHEMA_VERSION
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < MIN_SUPPORTED_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported world schemaVersion ${String(raw)} (minimum supported: v${MIN_SUPPORTED_SCHEMA_VERSION})`
    )
  }
  return raw
}

/**
 * Runs the ordered N -> N+1 migration chain over an unknown snapshot payload
 * and validates the final result against `WorldSnapshotSchema`.
 */
export const runSnapshotMigrations = (
  raw: unknown,
  options: RunMigrationsOptions = {}
): MigratedWorldSnapshot => {
  if (!isRecord(raw) || !isRecord(raw.manifest)) {
    throw new Error("Invalid world snapshot: expected an object with a manifest")
  }

  const steps = options.steps ?? SNAPSHOT_MIGRATIONS
  const targetVersion = options.targetVersion ?? CURRENT_SCHEMA_VERSION
  const sourceVersion = extractSchemaVersion(raw.manifest)

  let current = cloneRecord(raw)
  const appliedVersions: Array<number> = []
  let futureVersionClamped = false

  if (sourceVersion < targetVersion) {
    let version = sourceVersion
    while (version < targetVersion) {
      const step = steps.find((s) => s.fromVersion === version && s.toVersion === version + 1)
      if (!step) {
        throw new Error(`Missing world schema migration step from v${version} to v${version + 1}`)
      }
      current = step.upcast(current)
      version = step.toVersion
      appliedVersions.push(version)
    }
  } else if (sourceVersion > targetVersion) {
    futureVersionClamped = true
  }

  // Ensure pinned generatorVersion and terrainDigest are always populated cleanly.
  if (isRecord(current.manifest)) {
    const pinnedGen = resolvePinnedGeneratorVersion(current.manifest)
    current.manifest.generatorVersion = pinnedGen
    if (typeof current.manifest.seed === "string" && current.manifest.terrainDigest === undefined) {
      current.manifest.terrainDigest = computeTerrainDigest(current.manifest.seed, pinnedGen)
    }
  }

  const snapshot = Schema.decodeUnknownSync(WorldSnapshotSchema)(current)
  return {
    snapshot,
    report: {
      sourceSchemaVersion: sourceVersion,
      targetSchemaVersion: snapshot.manifest.schemaVersion,
      appliedVersions,
      migrated: appliedVersions.length > 0,
      futureVersionClamped
    }
  }
}

export const migrateWorldSnapshot = (raw: unknown): MigratedWorldSnapshot =>
  runSnapshotMigrations(raw)

export const migrateWorldManifest = (raw: unknown): MigratedWorldManifest => {
  if (!isRecord(raw)) {
    throw new Error("Invalid world manifest: expected an object")
  }
  const sourceVersion = extractSchemaVersion(raw)
  let current = cloneRecord(raw)
  const appliedVersions: Array<number> = []
  let futureVersionClamped = false

  if (sourceVersion < CURRENT_SCHEMA_VERSION) {
    if (sourceVersion === 1) {
      current = upcastManifestV1ToV2(current)
      appliedVersions.push(2)
    } else {
      throw new Error(
        `Missing world manifest migration step from v${sourceVersion} to v${CURRENT_SCHEMA_VERSION}`
      )
    }
  } else if (sourceVersion > CURRENT_SCHEMA_VERSION) {
    futureVersionClamped = true
  }

  const pinnedGen = resolvePinnedGeneratorVersion(current)
  current.generatorVersion = pinnedGen
  if (typeof current.seed === "string" && current.terrainDigest === undefined) {
    current.terrainDigest = computeTerrainDigest(current.seed, pinnedGen)
  }

  const manifest = Schema.decodeUnknownSync(WorldManifestSchema)(current)
  return {
    manifest,
    report: {
      sourceSchemaVersion: sourceVersion,
      targetSchemaVersion: manifest.schemaVersion,
      appliedVersions,
      migrated: appliedVersions.length > 0,
      futureVersionClamped
    }
  }
}

/**
 * Fallback reassembly for legacy `.e3dworld.zip` archives that store split JSON
 * files (`manifest.json`, `chunks.json`, `chests.json`, `claims.json`,
 * `members.json`, `audit.json`) without a combined `snapshot.json`.
 */
export const reassembleLegacyZipSnapshot = (
  files: ReadonlyMap<string, Uint8Array>
): Record<string, unknown> => {
  const dec = new TextDecoder()
  const readJson = (name: string): unknown => {
    const entry = files.get(name)
    if (!entry) return undefined
    return JSON.parse(dec.decode(entry)) as unknown
  }

  const manifest = readJson("manifest.json")
  if (!isRecord(manifest)) {
    throw new Error("Missing snapshot.json and manifest.json inside .e3dworld.zip")
  }

  const chunks = readJson("chunks.json")
  const chests = readJson("chests.json")
  const claims = readJson("claims.json")
  const membersBlob = readJson("members.json")
  const audit = readJson("audit.json")

  const pieces = isRecord(chunks) && Array.isArray(chunks.pieces) ? chunks.pieces : []
  const members = isRecord(membersBlob) && Array.isArray(membersBlob.members) ? membersBlob.members : []
  const bans = isRecord(membersBlob) && Array.isArray(membersBlob.bans) ? membersBlob.bans : []
  const auditLog = Array.isArray(audit) ? audit : []

  return {
    manifest,
    tick: 0,
    nextAuditSeq: deriveNextAuditSeq(auditLog),
    pieces,
    chests: Array.isArray(chests) ? chests : [],
    members,
    bans,
    claims: Array.isArray(claims) ? claims : [],
    auditLog,
    players: [],
    streamChat: []
  }
}
