import { Context, Effect, FileSystem, Layer, Option, Path, PlatformError, Ref, Schema } from "effect"
import {
  ensureParentDirEffect,
  readJsonFileEffect,
  writeJsonAtomicEffect
} from "@openagentsinc/shared/node/effect-filesystem.ts"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { canonicalJsonStringify } from "@openagentsinc/shared/action-catalog.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  admitSchedulerLeaderLease,
  nextSchedulerFencingEpoch,
  type SchedulerLeaderLeaseDecision
} from "@openagentsinc/shared/substrate-scheduler.ts"

export interface StoredLeaderLease {
  readonly leaseKey: string
  readonly holderId: string
  readonly fencingEpoch: number
  readonly acquiredAtMs: number
  readonly expiresAtMs: number
  readonly updatedAtMs: number
}

export interface LeaderLeaseAcquireResult {
  readonly acquired: boolean
  readonly decision: SchedulerLeaderLeaseDecision
  readonly lease: StoredLeaderLease | undefined
}

export interface PersistedMapCodec<V, S = unknown> {
  readonly serialize: (val: V) => S
  readonly deserialize: (raw: S) => V
}

export interface SubstratePersistenceAdapter {
  readonly dbPath: string
  readonly putRaw: (namespace: string, key: string, jsonText: string, nowMs?: number) => void
  readonly del: (namespace: string, key: string) => void
  readonly clearNamespace: (namespace: string) => void
  readonly entriesRaw: (namespace: string) => ReadonlyArray<readonly [string, string]>
  readonly registerFlushable: (fn: () => void) => void
  readonly flushAll: () => void
  readonly tryAcquireOrRenewLeaderLease: (params: {
    readonly leaseKey: string
    readonly holderId: string
    readonly nowMs: number
    readonly ttlMs: number
  }) => LeaderLeaseAcquireResult
  readonly releaseLeaderLease: (leaseKey: string, holderId: string) => boolean
  readonly getLeaderLease: (leaseKey: string) => StoredLeaderLease | undefined
  readonly close: () => void
}

export const makeSqliteSubstratePersistence = (opts?: {
  readonly dbPath?: string | undefined
}): SubstratePersistenceAdapter => {
  const dbPath = (opts?.dbPath ?? ":memory:").trim() || ":memory:"
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true, mode: 0o700 })
  }
  const db = new DatabaseSync(dbPath)
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;")
    db.exec("PRAGMA synchronous = NORMAL;")
  }
  db.exec("PRAGMA foreign_keys = ON;")
  db.exec("PRAGMA busy_timeout = 3000;")
  db.exec(`
    CREATE TABLE IF NOT EXISTS _oa_substrate_meta (
      meta_key TEXT PRIMARY KEY,
      meta_value TEXT NOT NULL
    );
    INSERT INTO _oa_substrate_meta (meta_key, meta_value)
      VALUES ('schema_version', '1')
      ON CONFLICT(meta_key) DO NOTHING;
    CREATE TABLE IF NOT EXISTS substrate_kv_records (
      namespace TEXT NOT NULL,
      record_key TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (namespace, record_key)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_substrate_kv_ns
      ON substrate_kv_records(namespace);
    CREATE TABLE IF NOT EXISTS substrate_leader_leases (
      lease_key TEXT PRIMARY KEY,
      holder_id TEXT NOT NULL,
      fencing_epoch INTEGER NOT NULL,
      acquired_at_ms INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    ) WITHOUT ROWID;
  `)

  const getLeaseStmt = db.prepare(`
    SELECT lease_key, holder_id, fencing_epoch, acquired_at_ms, expires_at_ms, updated_at_ms
    FROM substrate_leader_leases
    WHERE lease_key = ?
  `)
  const upsertLeaseStmt = db.prepare(`
    INSERT INTO substrate_leader_leases
      (lease_key, holder_id, fencing_epoch, acquired_at_ms, expires_at_ms, updated_at_ms)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(lease_key) DO UPDATE SET
      holder_id = excluded.holder_id,
      fencing_epoch = excluded.fencing_epoch,
      acquired_at_ms = excluded.acquired_at_ms,
      expires_at_ms = excluded.expires_at_ms,
      updated_at_ms = excluded.updated_at_ms
  `)
  const deleteLeaseStmt = db.prepare(`
    DELETE FROM substrate_leader_leases WHERE lease_key = ? AND holder_id = ?
  `)

  const mapLeaseRow = (
    row:
      | {
          readonly lease_key: string
          readonly holder_id: string
          readonly fencing_epoch: number
          readonly acquired_at_ms: number
          readonly expires_at_ms: number
          readonly updated_at_ms: number
        }
      | undefined
  ): StoredLeaderLease | undefined =>
    row
      ? {
          leaseKey: String(row.lease_key),
          holderId: String(row.holder_id),
          fencingEpoch: Number(row.fencing_epoch),
          acquiredAtMs: Number(row.acquired_at_ms),
          expiresAtMs: Number(row.expires_at_ms),
          updatedAtMs: Number(row.updated_at_ms)
        }
      : undefined

  const upsertStmt = db.prepare(`
    INSERT INTO substrate_kv_records (namespace, record_key, payload_json, updated_at_ms)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(namespace, record_key) DO UPDATE SET
      payload_json = excluded.payload_json,
      updated_at_ms = excluded.updated_at_ms
  `)
  const deleteStmt = db.prepare(`
    DELETE FROM substrate_kv_records WHERE namespace = ? AND record_key = ?
  `)
  const clearNsStmt = db.prepare(`
    DELETE FROM substrate_kv_records WHERE namespace = ?
  `)
  const listNsStmt = db.prepare(`
    SELECT record_key, payload_json FROM substrate_kv_records WHERE namespace = ? ORDER BY record_key ASC
  `)

  const flushables: Array<() => void> = []
  let closed = false

  return {
    dbPath,
    putRaw: (namespace, key, jsonText, nowMs = Date.now()) => {
      if (closed) return
      upsertStmt.run(namespace, key, jsonText, nowMs)
    },
    del: (namespace, key) => {
      if (closed) return
      deleteStmt.run(namespace, key)
    },
    clearNamespace: (namespace) => {
      if (closed) return
      clearNsStmt.run(namespace)
    },
    entriesRaw: (namespace) => {
      if (closed) return []
      const rows = listNsStmt.all(namespace) as Array<{
        readonly record_key: string
        readonly payload_json: string
      }>
      return rows.map((r) => [r.record_key, r.payload_json] as const)
    },
    registerFlushable: (fn) => {
      flushables.push(fn)
    },
    flushAll: () => {
      if (closed || flushables.length === 0) return
      db.exec("BEGIN IMMEDIATE;")
      try {
        for (const fn of flushables) fn()
        db.exec("COMMIT;")
      } catch (err) {
        try {
          db.exec("ROLLBACK;")
        } catch {
          // ignore
        }
        throw err
      }
    },
    tryAcquireOrRenewLeaderLease: ({ leaseKey, holderId, nowMs, ttlMs }) => {
      if (closed) {
        return { acquired: false, decision: "deny_invalid", lease: undefined }
      }
      const key = leaseKey.trim()
      const holder = holderId.trim()
      if (key.length === 0 || holder.length === 0) {
        return { acquired: false, decision: "deny_invalid", lease: undefined }
      }
      db.exec("BEGIN IMMEDIATE;")
      try {
        const existing = mapLeaseRow(getLeaseStmt.get(key) as any)
        const decision = admitSchedulerLeaderLease({
          hasExisting: existing !== undefined,
          sameHolder: existing?.holderId === holder,
          existingExpiresAtMs: existing?.expiresAtMs ?? 0,
          nowMs,
          ttlMs,
          currentEpoch: existing?.fencingEpoch ?? 0
        })
        if (decision === "deny_invalid" || decision === "held_by_other") {
          db.exec("COMMIT;")
          return { acquired: false, decision, lease: existing }
        }
        const nextEpoch = nextSchedulerFencingEpoch(decision, existing?.fencingEpoch ?? 0)
        if (nextEpoch <= 0) {
          db.exec("COMMIT;")
          return { acquired: false, decision: "deny_invalid", lease: existing }
        }
        const acquiredAtMs =
          decision === "renew_same_holder" && existing ? existing.acquiredAtMs : nowMs
        const expiresAtMs = nowMs + ttlMs
        upsertLeaseStmt.run(key, holder, nextEpoch, acquiredAtMs, expiresAtMs, nowMs)
        db.exec("COMMIT;")
        return {
          acquired: true,
          decision,
          lease: {
            leaseKey: key,
            holderId: holder,
            fencingEpoch: nextEpoch,
            acquiredAtMs,
            expiresAtMs,
            updatedAtMs: nowMs
          }
        }
      } catch (err) {
        try {
          db.exec("ROLLBACK;")
        } catch (rollbackErr) {
          recordNonFatalError("substrateSqliteStore.rollbackLeaderLease", rollbackErr)
        }
        throw err
      }
    },
    releaseLeaderLease: (leaseKey, holderId) => {
      if (closed) return false
      const res = deleteLeaseStmt.run(leaseKey.trim(), holderId.trim())
      return Number(res.changes ?? 0) > 0
    },
    getLeaderLease: (leaseKey) => {
      if (closed) return undefined
      return mapLeaseRow(getLeaseStmt.get(leaseKey.trim()) as any)
    },
    close: () => {
      if (closed) return
      closed = true
      db.close()
    }
  }
}

export const resolveSubstratePersistenceFromEnv = (
  env: Readonly<Record<string, string | undefined>> = process.env
): SubstratePersistenceAdapter | undefined => {
  const explicitPath = (env["OPENAGENTS_SUBSTRATE_DB_PATH"] ?? "").trim()
  if (explicitPath.length > 0) {
    return makeSqliteSubstratePersistence({ dbPath: explicitPath })
  }
  if ((env["OPENAGENTS_SUBSTRATE_PERSIST"] ?? "").trim() === "1") {
    const defaultPath = path.join(os.homedir(), ".openagents", "web", "workspace-substrate.sqlite")
    return makeSqliteSubstratePersistence({ dbPath: defaultPath })
  }
  return undefined
}

const identityCodec: PersistedMapCodec<any, any> = {
  serialize: (v) => v,
  deserialize: (v) => v
}

export class PersistedMap<V> extends Map<string, V> {
  readonly #persistence: SubstratePersistenceAdapter | undefined
  readonly #namespace: string
  readonly #codec: PersistedMapCodec<V, any>
  readonly #lastWrittenJson = new Map<string, string>()

  constructor(
    persistence: SubstratePersistenceAdapter | undefined,
    namespace: string,
    codec: PersistedMapCodec<V, any> = identityCodec
  ) {
    super()
    this.#persistence = persistence
    this.#namespace = namespace
    this.#codec = codec

    if (persistence) {
      for (const [k, rawJson] of persistence.entriesRaw(namespace)) {
        try {
          const parsed = JSON.parse(rawJson)
          const hydrated = codec.deserialize(parsed)
          super.set(k, hydrated)
          this.#lastWrittenJson.set(k, rawJson)
        } catch {
          // Ignore malformed legacy row rather than crashing startup
        }
      }
      persistence.registerFlushable(() => this.flushDirty())
    }
  }

  override set(key: string, value: V): this {
    super.set(key, value)
    if (this.#persistence) {
      const jsonText = canonicalJsonStringify(this.#codec.serialize(value))
      if (this.#lastWrittenJson.get(key) !== jsonText) {
        this.#persistence.putRaw(this.#namespace, key, jsonText)
        this.#lastWrittenJson.set(key, jsonText)
      }
    }
    return this
  }

  override delete(key: string): boolean {
    const existed = super.delete(key)
    if (existed && this.#persistence) {
      this.#persistence.del(this.#namespace, key)
      this.#lastWrittenJson.delete(key)
    }
    return existed
  }

  override clear(): void {
    super.clear()
    if (this.#persistence) {
      this.#persistence.clearNamespace(this.#namespace)
      this.#lastWrittenJson.clear()
    }
  }

  flushDirty(): void {
    if (!this.#persistence) return
    for (const [key, value] of super.entries()) {
      const jsonText = canonicalJsonStringify(this.#codec.serialize(value))
      if (this.#lastWrittenJson.get(key) !== jsonText) {
        this.#persistence.putRaw(this.#namespace, key, jsonText)
        this.#lastWrittenJson.set(key, jsonText)
      }
    }
  }
}

export class PersistedSet extends Set<string> {
  readonly #persistence: SubstratePersistenceAdapter | undefined
  readonly #namespace: string

  constructor(persistence: SubstratePersistenceAdapter | undefined, namespace: string) {
    super()
    this.#persistence = persistence
    this.#namespace = namespace
    if (persistence) {
      for (const [k] of persistence.entriesRaw(namespace)) {
        super.add(k)
      }
    }
  }

  override add(value: string): this {
    const had = super.has(value)
    super.add(value)
    if (!had && this.#persistence) {
      this.#persistence.putRaw(this.#namespace, value, "true")
    }
    return this
  }

  override delete(value: string): boolean {
    const existed = super.delete(value)
    if (existed && this.#persistence) {
      this.#persistence.del(this.#namespace, value)
    }
    return existed
  }

  override clear(): void {
    super.clear()
    if (this.#persistence) {
      this.#persistence.clearNamespace(this.#namespace)
    }
  }
}

export const SubstrateSnapshotSchema = Schema.Struct({
  namespace: Schema.String,
  entries: Schema.Array(Schema.Tuple([Schema.String, Schema.String]))
})

/** Ensures substrate DB parent directory exists via Effect `FileSystem` + `Path` (#14524). */
export const ensureSubstrateStorageDirEffect = (
  dbPath: string
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  dbPath.trim() === ":memory:" ? Effect.void : ensureParentDirEffect(dbPath)

/** Exports a substrate namespace snapshot atomically via Effect `FileSystem` + `Path` (#14524). */
export const exportSubstrateSnapshotEffect = (
  filePath: string,
  persistence: SubstratePersistenceAdapter,
  namespace: string
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  writeJsonAtomicEffect(filePath, {
    namespace,
    entries: persistence.entriesRaw(namespace)
  })

/** Reads a substrate namespace snapshot via Effect `FileSystem` (#14524). */
export const readSubstrateSnapshotEffect = (
  filePath: string
): Effect.Effect<
  Option.Option<typeof SubstrateSnapshotSchema.Type>,
  PlatformError.PlatformError,
  FileSystem.FileSystem
> => readJsonFileEffect(filePath, SubstrateSnapshotSchema)

export class SubstratePersistenceService extends Context.Service<
  SubstratePersistenceService,
  SubstratePersistenceAdapter
>()("@openagentsinc/web/SubstratePersistenceService") {}

/** Scoped `Layer.effect` acquiring SQLite substrate persistence and closing cleanly on scope close (#14525). */
export const makeSubstratePersistenceLayer = (opts?: {
  readonly dbPath?: string | undefined
}): Layer.Layer<SubstratePersistenceService> =>
  Layer.effect(
    SubstratePersistenceService,
    Effect.acquireRelease(
      Effect.sync(() => makeSqliteSubstratePersistence(opts)),
      (persistence) =>
        Effect.sync(() => {
          persistence.flushAll()
          persistence.close()
        })
    )
  )

export interface PersistedMapEffectApi<V> {
  readonly get: (key: string) => Effect.Effect<Option.Option<V>>
  readonly set: (key: string, value: V) => Effect.Effect<void>
  readonly delete: (key: string) => Effect.Effect<boolean>
  readonly clear: Effect.Effect<void>
  readonly entries: Effect.Effect<ReadonlyArray<readonly [string, V]>>
}

/** Effect `Ref`-backed `PersistedMap` view synchronized with `SubstratePersistenceAdapter` (#14525). */
export const makePersistedMapEffect = <V>(
  persistence: SubstratePersistenceAdapter | undefined,
  namespace: string,
  codec?: PersistedMapCodec<V, unknown>
): Effect.Effect<PersistedMapEffectApi<V>> =>
  Effect.gen(function*() {
    const mapRef = yield* Ref.make(new PersistedMap<V>(persistence, namespace, codec))
    return {
      get: (key) => Effect.map(Ref.get(mapRef), (m) => Option.fromNullishOr(m.get(key))),
      set: (key, value) =>
        Effect.flatMap(Ref.get(mapRef), (m) =>
          Effect.sync(() => {
            m.set(key, value)
          })
        ),
      delete: (key) => Effect.flatMap(Ref.get(mapRef), (m) => Effect.sync(() => m.delete(key))),
      clear: Effect.flatMap(Ref.get(mapRef), (m) => Effect.sync(() => m.clear())),
      entries: Effect.map(Ref.get(mapRef), (m) => [...m.entries()])
    }
  })
