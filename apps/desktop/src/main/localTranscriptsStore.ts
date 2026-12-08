// Firm reason: 6 (Local SQLite transcript library implementing openagents.audio.transcript.v1 at $0.00 offline #14460 Wave T2).
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  OA_SCHEMA_AUDIO_TRANSCRIPT,
  type AudioModelTier,
  type AudioTranscriptRecord,
  type AudioTranscriptSegment
} from "@openagentsinc/shared/mode.ts"
import {
  isLocalEncryptedField,
  openLocalField,
  sealLocalField
} from "./localEncryptionKeyManager.ts"

export interface SaveLocalTranscriptInput {
  readonly transcriptId?: string | undefined
  readonly source: "dictation" | "file" | "meeting" | "voice_live"
  readonly modelTier: AudioModelTier
  readonly language?: string | undefined
  readonly text: string
  readonly segments?: ReadonlyArray<AudioTranscriptSegment> | undefined
  readonly durationMs?: number | undefined
  readonly syncState?: "local_only" | "pending_sync" | "synced" | undefined
  readonly createdMs?: number | undefined
}

export interface LocalTranscriptsStore {
  readonly dbPath: string
  readonly saveTranscript: (input: SaveLocalTranscriptInput) => AudioTranscriptRecord
  readonly getTranscript: (transcriptId: string) => AudioTranscriptRecord | null
  readonly listTranscripts: (opts?: {
    readonly limit?: number | undefined
    readonly syncState?: "local_only" | "pending_sync" | "synced" | undefined
  }) => ReadonlyArray<AudioTranscriptRecord>
  readonly searchTranscripts: (query: string, limit?: number) => ReadonlyArray<AudioTranscriptRecord>
  readonly markSyncState: (
    transcriptId: string,
    syncState: "local_only" | "pending_sync" | "synced"
  ) => AudioTranscriptRecord | null
  readonly deleteTranscript: (transcriptId: string) => boolean
  readonly close: () => void
}

export function defaultLocalTranscriptsDbPath(): string {
  return path.join(os.homedir(), ".openagents", "transcripts", "transcripts.sqlite")
}

interface RawRow {
  transcript_id: string
  mode: string
  source: string
  model_tier: string
  language: string
  text: string
  segments_json: string
  duration_ms: number
  cost_usd_micros: number
  sync_state: string
  created_ms: number
}

function parseSegmentsJson(raw: string): Array<AudioTranscriptSegment> {
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (s): s is AudioTranscriptSegment =>
          typeof s === "object" &&
          s !== null &&
          typeof (s as Record<string, unknown>)["startMs"] === "number" &&
          typeof (s as Record<string, unknown>)["endMs"] === "number" &&
          typeof (s as Record<string, unknown>)["text"] === "string"
      )
    }
  } catch {
    return []
  }
  return []
}

function hardenSqlitePermissions(dbPath: string): void {
  if (dbPath === ":memory:") return
  try {
    fs.chmodSync(path.dirname(dbPath), 0o700)
  } catch (err) { recordNonFatalError("desktop/local-transcripts", err, "chmod-db-dir") }
  for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      if (fs.existsSync(candidate)) {
        fs.chmodSync(candidate, 0o600)
      }
    } catch (err) { recordNonFatalError("desktop/local-transcripts", err, "chmod-db-file") }
  }
}

export interface LocalTranscriptsStoreOptions {
  readonly localKey?: Uint8Array | undefined
}

export function createLocalTranscriptsStore(
  dbPath: string = defaultLocalTranscriptsDbPath(),
  opts?: LocalTranscriptsStoreOptions | undefined
): LocalTranscriptsStore {
  const localKey = opts?.localKey
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 })
  }
  const db = new DatabaseSync(dbPath)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA secure_delete = ON;

    CREATE TABLE IF NOT EXISTS local_transcripts (
      transcript_id TEXT PRIMARY KEY,
      mode TEXT NOT NULL DEFAULT 'local',
      source TEXT NOT NULL,
      model_tier TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'auto',
      text TEXT NOT NULL,
      segments_json TEXT NOT NULL DEFAULT '[]',
      duration_ms INTEGER NOT NULL DEFAULT 0,
      cost_usd_micros INTEGER NOT NULL DEFAULT 0,
      sync_state TEXT NOT NULL DEFAULT 'local_only',
      created_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_local_transcripts_created
      ON local_transcripts (created_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_local_transcripts_sync
      ON local_transcripts (sync_state, created_ms DESC);
  `)
  hardenSqlitePermissions(dbPath)

  const aadFor = (id: string): string => `transcripts.sqlite\0local_transcripts\0${id}`

  const sealCol = (id: string, plain: string): string =>
    localKey ? sealLocalField(localKey, aadFor(id), plain) : plain

  const openCol = (id: string, stored: string): string => {
    if (!isLocalEncryptedField(stored)) return stored
    if (!localKey) {
      throw new Error("Encrypted transcripts.sqlite row requires localKey")
    }
    return openLocalField(localKey, aadFor(id), stored)
  }

  const migrateRowStmt = db.prepare(
    "UPDATE local_transcripts SET text = ?, segments_json = ? WHERE transcript_id = ?"
  )

  const rowToRecord = (row: RawRow): AudioTranscriptRecord => {
    const id = row.transcript_id
    const text = openCol(id, row.text)
    const segmentsJson = openCol(id, row.segments_json)
    if (localKey && (!isLocalEncryptedField(row.text) || !isLocalEncryptedField(row.segments_json))) {
      migrateRowStmt.run(sealCol(id, text), sealCol(id, segmentsJson), id)
    }
    return {
      schema: OA_SCHEMA_AUDIO_TRANSCRIPT,
      transcriptId: id,
      mode: row.mode === "pro" ? "pro" : "local",
      source:
        row.source === "file" || row.source === "meeting" || row.source === "voice_live"
          ? row.source
          : "dictation",
      modelTier: (row.model_tier as AudioModelTier) || "cohere-transcribe-2-nano",
      language: row.language || "auto",
      text,
      segments: parseSegmentsJson(segmentsJson),
      durationMs: Math.max(0, Math.trunc(row.duration_ms)),
      costUsdMicros: Math.max(0, Math.trunc(row.cost_usd_micros)),
      syncState:
        row.sync_state === "synced" || row.sync_state === "pending_sync"
          ? row.sync_state
          : "local_only",
      createdMs: Math.max(0, Math.trunc(row.created_ms))
    }
  }

  const insertStmt = db.prepare(`
    INSERT OR REPLACE INTO local_transcripts (
      transcript_id, mode, source, model_tier, language, text,
      segments_json, duration_ms, cost_usd_micros, sync_state, created_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const getStmt = db.prepare("SELECT * FROM local_transcripts WHERE transcript_id = ?")
  const listAllStmt = db.prepare(
    "SELECT * FROM local_transcripts ORDER BY created_ms DESC LIMIT ?"
  )
  const listBySyncStmt = db.prepare(
    "SELECT * FROM local_transcripts WHERE sync_state = ? ORDER BY created_ms DESC LIMIT ?"
  )
  const listAllUnboundedStmt = db.prepare(
    "SELECT * FROM local_transcripts ORDER BY created_ms DESC"
  )
  const searchStmt = db.prepare(
    "SELECT * FROM local_transcripts WHERE LOWER(text) LIKE ? ORDER BY created_ms DESC LIMIT ?"
  )
  const updateSyncStmt = db.prepare(
    "UPDATE local_transcripts SET sync_state = ? WHERE transcript_id = ?"
  )
  const deleteStmt = db.prepare("DELETE FROM local_transcripts WHERE transcript_id = ?")

  return {
    dbPath,

    saveTranscript: (input) => {
      const id =
        input.transcriptId?.trim() || `trsc_${crypto.randomBytes(10).toString("hex")}`
      const createdMs =
        typeof input.createdMs === "number" && Number.isFinite(input.createdMs)
          ? Math.max(0, Math.trunc(input.createdMs))
          : Date.now()
      const durationMs =
        typeof input.durationMs === "number" && Number.isFinite(input.durationMs)
          ? Math.max(0, Math.trunc(input.durationMs))
          : 0
      const segments = input.segments ? [...input.segments] : []
      const syncState = input.syncState ?? "local_only"
      const language = (input.language ?? "auto").trim() || "auto"
      // Local transcripts strictly cost $0.00 (Local Zero-Spend Law)
      const segmentsJson = JSON.stringify(segments)
      insertStmt.run(
        id,
        "local",
        input.source,
        input.modelTier,
        language,
        sealCol(id, input.text),
        sealCol(id, segmentsJson),
        durationMs,
        0,
        syncState,
        createdMs
      )
      return {
        schema: OA_SCHEMA_AUDIO_TRANSCRIPT,
        transcriptId: id,
        mode: "local",
        source: input.source,
        modelTier: input.modelTier,
        language,
        text: input.text,
        segments,
        durationMs,
        costUsdMicros: 0,
        syncState,
        createdMs
      }
    },

    getTranscript: (transcriptId) => {
      const row = getStmt.get(transcriptId.trim()) as RawRow | undefined
      return row ? rowToRecord(row) : null
    },

    listTranscripts: (opts) => {
      const limit = Math.max(1, Math.min(500, Math.trunc(opts?.limit ?? 100)))
      const rows = opts?.syncState
        ? (listBySyncStmt.all(opts.syncState, limit) as unknown as Array<RawRow>)
        : (listAllStmt.all(limit) as unknown as Array<RawRow>)
      return rows.map(rowToRecord)
    },

    searchTranscripts: (query, limit = 50) => {
      const clean = query.trim().toLowerCase()
      if (!clean) return []
      const capped = Math.max(1, Math.min(200, Math.trunc(limit)))
      if (localKey) {
        const rows = listAllUnboundedStmt.all() as unknown as Array<RawRow>
        const matches: Array<AudioTranscriptRecord> = []
        for (const row of rows) {
          const rec = rowToRecord(row)
          if (
            rec.text.toLowerCase().includes(clean) ||
            rec.segments.some((s) => s.text.toLowerCase().includes(clean))
          ) {
            matches.push(rec)
            if (matches.length >= capped) break
          }
        }
        return matches
      }
      const rows = searchStmt.all(`%${clean}%`, capped) as unknown as Array<RawRow>
      return rows.map(rowToRecord)
    },

    markSyncState: (transcriptId, syncState) => {
      const cleanId = transcriptId.trim()
      const res = updateSyncStmt.run(syncState, cleanId)
      if (res.changes === 0) return null
      const row = getStmt.get(cleanId) as RawRow | undefined
      return row ? rowToRecord(row) : null
    },

    deleteTranscript: (transcriptId) => {
      const res = deleteStmt.run(transcriptId.trim())
      return res.changes > 0
    },

    close: () => {
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE);")
      } catch (err) { recordNonFatalError("desktop/local-transcripts", err, "wal-checkpoint") }
      db.close()
    }
  }
}
