import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  EncryptedOfflineOutboxCore,
  type EncryptedOutboxEntry,
  type EncryptedOutboxMetadata,
  type EncryptedOutboxStorage
} from "@openagentsinc/shared/offline-outbox-core.ts"
import {
  DesktopLocalKeyManager,
  openLocalField,
  sealLocalField
} from "./localEncryptionKeyManager.ts"

export const DESKTOP_OFFLINE_OUTBOX_STORE_NAME = "offline-outbox.sqlite" as const

export function defaultDesktopOfflineOutboxDbPath(homeDir = os.homedir()): string {
  return path.join(homeDir, ".openagents", "desktop", DESKTOP_OFFLINE_OUTBOX_STORE_NAME)
}

function hardenSqlitePermissions(dbPath: string): void {
  if (dbPath === ":memory:") return
  try {
    fs.chmodSync(path.dirname(dbPath), 0o700)
  } catch (err) { recordNonFatalError("desktop/offline-outbox", err, "chmod-db-dir") }
  for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      if (fs.existsSync(candidate)) {
        fs.chmodSync(candidate, 0o600)
      }
    } catch (err) { recordNonFatalError("desktop/offline-outbox", err, "chmod-db-file") }
  }
}

function sha256Key(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex")
}

interface RawMetaRow {
  readonly meta_enc: string
}

interface RawEntryRow {
  readonly op_id_hash: string
  readonly entry_enc: string
}

export interface SqliteEncryptedOutboxStorageOptions {
  readonly dbPath?: string | undefined
  readonly homeDir?: string | undefined
  readonly keyManager?: DesktopLocalKeyManager | undefined
  /** Explicit 32-byte store key (alternative to `keyManager`). */
  readonly localKey?: Uint8Array | undefined
}

/**
 * Durable Layer 1 AES-256-GCM encrypted SQLite storage backend for
 * `EncryptedOfflineOutboxCore` on OpenAgents Desktop.
 *
 * - Default path: `~/.openagents/desktop/offline-outbox.sqlite` (`0o700` dir, `0o600` files)
 * - `PRAGMA secure_delete = ON` + WAL mode
 * - Keyed via `DesktopLocalKeyManager.deriveStoreKey("offline-outbox.sqlite")`
 * - Stores hashed `op_id_hash` keys and Layer-1-sealed entry/metadata payloads so
 *   zero plaintext conversation IDs, AADs, errors, or message bytes ever hit disk.
 */
export class SqliteEncryptedOutboxStorage implements EncryptedOutboxStorage {
  readonly dbPath: string
  private readonly localKey: Uint8Array
  private readonly db: DatabaseSync
  private closed = false

  constructor(options: SqliteEncryptedOutboxStorageOptions) {
    const resolvedKey =
      options.localKey ?? options.keyManager?.deriveStoreKey(DESKTOP_OFFLINE_OUTBOX_STORE_NAME)
    if (!resolvedKey || resolvedKey.byteLength !== 32) {
      throw new Error(
        "SqliteEncryptedOutboxStorage requires a 32-byte store key via keyManager or localKey"
      )
    }
    this.localKey = new Uint8Array(resolvedKey)
    this.dbPath =
      options.dbPath?.trim() || defaultDesktopOfflineOutboxDbPath(options.homeDir)

    if (this.dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true, mode: 0o700 })
    }

    this.db = new DatabaseSync(this.dbPath)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;
      PRAGMA secure_delete = ON;

      CREATE TABLE IF NOT EXISTS offline_outbox_meta (
        device_id_hash TEXT PRIMARY KEY,
        meta_enc TEXT NOT NULL,
        updated_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS offline_outbox_entries (
        device_id_hash TEXT NOT NULL,
        op_id_hash TEXT NOT NULL,
        device_op_seq INTEGER NOT NULL,
        entry_enc TEXT NOT NULL,
        updated_ms INTEGER NOT NULL,
        PRIMARY KEY (device_id_hash, op_id_hash)
      );

      CREATE INDEX IF NOT EXISTS idx_offline_outbox_device_seq
        ON offline_outbox_entries (device_id_hash, device_op_seq ASC);
    `)
    hardenSqlitePermissions(this.dbPath)
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error("SqliteEncryptedOutboxStorage is closed")
    }
  }

  private metaAad(deviceIdHash: string): string {
    return `${DESKTOP_OFFLINE_OUTBOX_STORE_NAME}\0meta\0${deviceIdHash}`
  }

  private entryAad(deviceIdHash: string, opIdHash: string): string {
    return `${DESKTOP_OFFLINE_OUTBOX_STORE_NAME}\0entry\0${deviceIdHash}\0${opIdHash}`
  }

  async loadMetadata(deviceId: string): Promise<EncryptedOutboxMetadata | null> {
    this.assertOpen()
    const devHash = sha256Key(deviceId)
    const row = this.db
      .prepare("SELECT meta_enc FROM offline_outbox_meta WHERE device_id_hash = ?")
      .get(devHash) as RawMetaRow | undefined
    if (!row) return null
    const raw = openLocalField(this.localKey, this.metaAad(devHash), row.meta_enc)
    return JSON.parse(raw) as EncryptedOutboxMetadata
  }

  async saveMetadata(meta: EncryptedOutboxMetadata): Promise<void> {
    this.assertOpen()
    const devHash = sha256Key(meta.deviceId)
    const enc = sealLocalField(this.localKey, this.metaAad(devHash), JSON.stringify(meta))
    this.db
      .prepare(
        `INSERT OR REPLACE INTO offline_outbox_meta (device_id_hash, meta_enc, updated_ms)
         VALUES (?, ?, ?)`
      )
      .run(devHash, enc, Date.now())
    hardenSqlitePermissions(this.dbPath)
  }

  async listEntries(deviceId: string): Promise<ReadonlyArray<EncryptedOutboxEntry>> {
    this.assertOpen()
    const devHash = sha256Key(deviceId)
    const rows = this.db
      .prepare(
        `SELECT op_id_hash, entry_enc
         FROM offline_outbox_entries
         WHERE device_id_hash = ?
         ORDER BY device_op_seq ASC`
      )
      .all(devHash) as unknown as ReadonlyArray<RawEntryRow>

    const out: Array<EncryptedOutboxEntry> = []
    for (const row of rows) {
      const raw = openLocalField(
        this.localKey,
        this.entryAad(devHash, row.op_id_hash),
        row.entry_enc
      )
      out.push(JSON.parse(raw) as EncryptedOutboxEntry)
    }
    return out
  }

  async putEntry(entry: EncryptedOutboxEntry): Promise<void> {
    this.assertOpen()
    const devHash = sha256Key(entry.deviceId)
    const opHash = sha256Key(entry.opId)
    const enc = sealLocalField(
      this.localKey,
      this.entryAad(devHash, opHash),
      JSON.stringify(entry)
    )
    this.db
      .prepare(
        `INSERT OR REPLACE INTO offline_outbox_entries
         (device_id_hash, op_id_hash, device_op_seq, entry_enc, updated_ms)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(devHash, opHash, entry.deviceOpSeq, enc, entry.updatedAtMs)
    hardenSqlitePermissions(this.dbPath)
  }

  async replaceAllEntries(
    deviceId: string,
    entries: ReadonlyArray<EncryptedOutboxEntry>
  ): Promise<void> {
    this.assertOpen()
    const devHash = sha256Key(deviceId)
    const deleteStmt = this.db.prepare(
      "DELETE FROM offline_outbox_entries WHERE device_id_hash = ?"
    )
    const insertStmt = this.db.prepare(
      `INSERT INTO offline_outbox_entries
       (device_id_hash, op_id_hash, device_op_seq, entry_enc, updated_ms)
       VALUES (?, ?, ?, ?, ?)`
    )

    this.db.exec("BEGIN IMMEDIATE")
    try {
      deleteStmt.run(devHash)
      for (const entry of entries) {
        const opHash = sha256Key(entry.opId)
        const enc = sealLocalField(
          this.localKey,
          this.entryAad(devHash, opHash),
          JSON.stringify(entry)
        )
        insertStmt.run(devHash, opHash, entry.deviceOpSeq, enc, entry.updatedAtMs)
      }
      this.db.exec("COMMIT")
    } catch (err) {
      try {
        this.db.exec("ROLLBACK")
      } catch (rollbackErr) { recordNonFatalError("desktop/offline-outbox", rollbackErr, "rollback-tx") }
      throw err
    }
    hardenSqlitePermissions(this.dbPath)
  }

  async deleteEntry(deviceId: string, opId: string): Promise<void> {
    this.assertOpen()
    const devHash = sha256Key(deviceId)
    const opHash = sha256Key(opId)
    this.db
      .prepare(
        "DELETE FROM offline_outbox_entries WHERE device_id_hash = ? AND op_id_hash = ?"
      )
      .run(devHash, opHash)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);")
    } catch (err) { recordNonFatalError("desktop/offline-outbox", err, "wal-checkpoint") }
    this.db.close()
    this.localKey.fill(0)
  }
}

export interface DesktopOfflineOutboxHandle {
  readonly dbPath: string
  readonly storage: SqliteEncryptedOutboxStorage
  readonly outbox: EncryptedOfflineOutboxCore
  readonly close: () => void
}

export function createDesktopOfflineOutbox(options: {
  readonly deviceId: string
  readonly keyManager?: DesktopLocalKeyManager | undefined
  readonly localKey?: Uint8Array | undefined
  readonly dbPath?: string | undefined
  readonly homeDir?: string | undefined
  readonly now?: (() => number) | undefined
}): DesktopOfflineOutboxHandle {
  const storage = new SqliteEncryptedOutboxStorage({
    dbPath: options.dbPath,
    homeDir: options.homeDir,
    keyManager: options.keyManager,
    localKey: options.localKey
  })
  const outbox = new EncryptedOfflineOutboxCore({
    deviceId: options.deviceId,
    storage,
    now: options.now
  })
  return {
    dbPath: storage.dbPath,
    storage,
    outbox,
    close: () => storage.close()
  }
}
