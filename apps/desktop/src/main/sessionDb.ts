import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type AgentPersonaRecord,
  AgentPersonaRecordSchema,
  type MemoryRecord,
  MemoryRecordSchema,
  type RoutineRecord,
  RoutineRecordSchema,
  type RoutineRunRecord,
  RoutineRunRecordSchema,
} from "@openagentsinc/app-contracts";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

export class SessionDbError extends Data.TaggedError("SessionDbError")<{
  readonly operation: string;
  readonly reason: string;
  readonly cause?: unknown;
}> {
  override get message(): string {
    return `[SessionDb:${this.operation}] ${this.reason}`;
  }
}

const decodeRoutineOption = Schema.decodeUnknownOption(RoutineRecordSchema);
const decodeRoutineRunOption = Schema.decodeUnknownOption(RoutineRunRecordSchema);
const decodeMemoryOption = Schema.decodeUnknownOption(MemoryRecordSchema);
const decodePersonaOption = Schema.decodeUnknownOption(AgentPersonaRecordSchema);

function decodeJsonRow<A>(
  rawJson: string,
  decoder: (u: unknown) => Option.Option<A>,
): A | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    const decoded = decoder(parsed);
    return Option.isSome(decoded) ? decoded.value : null;
  } catch {
    return null;
  }
}

export interface SqliteBridgeSessionRow {
  readonly id: string;
  readonly json: string;
  readonly updatedAtMs: number;
}

export interface SessionDbRecoveryInfo {
  readonly recoveredFromCorruptDb: boolean;
  readonly quarantinedPath: string | null;
  readonly reason: string;
  readonly recoveredAt: number;
}

export interface LegacySessionDbFiles {
  readonly threadsJsonPath?: string;
  readonly projectsJsonPath?: string;
  readonly bridgeSessionsJsonPath?: string;
}

const SESSION_DB_SCHEMA_SQL = `
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS workspace_kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS bridge_sessions (
    id TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS routines (
    id TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS routine_runs (
    id TEXT PRIMARY KEY,
    routine_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    payload_json TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_routine_runs_routine_started
    ON routine_runs (routine_id, started_at DESC);

  CREATE TABLE IF NOT EXISTS memory_items (
    id TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_memory_items_updated
    ON memory_items (updated_at DESC);

  CREATE TABLE IF NOT EXISTS personas (
    id TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_personas_updated
    ON personas (updated_at DESC);
`;

const SQLITE_HEADER_MAGIC = Buffer.from("SQLite format 3\0", "ascii");

function isInMemoryDbPath(dbPath: string): boolean {
  return dbPath === ":memory:" || dbPath.startsWith("file::memory:");
}

function assertValidSqliteHeaderIfNonEmpty(dbPath: string): void {
  if (!fs.existsSync(dbPath)) return;
  const stat = fs.lstatSync(dbPath);
  if (!stat.isFile() || stat.size === 0) return;
  const fd = fs.openSync(dbPath, "r");
  try {
    const header = Buffer.alloc(SQLITE_HEADER_MAGIC.length);
    const bytesRead = fs.readSync(fd, header, 0, header.length, 0);
    if (bytesRead < SQLITE_HEADER_MAGIC.length || !header.equals(SQLITE_HEADER_MAGIC)) {
      const err = new Error("SQLITE_NOTADB: file is not a database") as Error & {
        errcode?: number;
      };
      err.errcode = 26;
      throw err;
    }
  } finally {
    fs.closeSync(fd);
  }
}

function isCorruptionError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const record = err as {
    code?: unknown;
    errcode?: unknown;
    errstr?: unknown;
    message?: unknown;
  };
  if (typeof record.errcode === "number") {
    const primary = record.errcode & 0xff;
    if (primary === 11 || primary === 26) return true;
  }
  const text = [record.code, record.errstr, record.message]
    .filter((v): v is string => typeof v === "string")
    .join(" ")
    .toLowerCase();
  return (
    text.includes("sqlite_corrupt") ||
    text.includes("sqlite_notadb") ||
    text.includes("not a database") ||
    text.includes("malformed") ||
    text.includes("quick_check failed") ||
    text.includes("corrupt") ||
    text.includes("disk image")
  );
}

function formatErrorReason(err: unknown): string {
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  if (typeof err === "string" && err.trim()) {
    return err.trim();
  }
  return "Corrupt or unreadable SQLite database";
}

function quarantineDatabaseFiles(dbPath: string, timestamp: number): string | null {
  let quarantinedMainPath: string | null = null;
  const targets = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`];
  for (const target of targets) {
    try {
      if (!fs.existsSync(target) || !fs.lstatSync(target).isFile()) {
        continue;
      }
      let dest = `${target}.corrupt-${timestamp}`;
      if (fs.existsSync(dest)) {
        dest = `${target}.corrupt-${timestamp}-${crypto.randomBytes(4).toString("hex")}`;
      }
      fs.renameSync(target, dest);
      if (target === dbPath) {
        quarantinedMainPath = dest;
      }
    } catch {
      // Best-effort quarantine; never block startup if rename fails.
    }
  }
  return quarantinedMainPath;
}

/**
 * Unified `node:sqlite` (WAL mode) persistence layer for OpenAgents Desktop with
 * `effect/Schema` boundary decoding via `@openagentsinc/app-contracts` and optional
 * Effect `Scope`-managed lifecycle (`makeDesktopSessionDbScoped`).
 */
export class DesktopSessionDb {
  readonly #db: DatabaseSync;
  readonly #recoveryInfo: SessionDbRecoveryInfo | null;

  constructor(dbPath: string, legacy?: LegacySessionDbFiles) {
    const inMemory = isInMemoryDbPath(dbPath);
    if (!inMemory) {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    }

    let db: DatabaseSync;
    let recoveryInfo: SessionDbRecoveryInfo | null = null;
    try {
      db = this.#openAndInitialize(dbPath);
    } catch (err) {
      if (inMemory || !isCorruptionError(err)) {
        throw err;
      }
      const recoveredAt = Date.now();
      const quarantinedPath = quarantineDatabaseFiles(dbPath, recoveredAt);
      const reason = formatErrorReason(err);
      db = this.#openAndInitialize(dbPath);
      recoveryInfo = {
        recoveredFromCorruptDb: true,
        quarantinedPath,
        reason,
        recoveredAt,
      };
    }

    this.#db = db;
    this.#recoveryInfo = recoveryInfo;

    if (!inMemory) {
      try {
        fs.chmodSync(dbPath, 0o600);
      } catch {
        // Ignore non-POSIX chmod errors.
      }
    }

    if (legacy) {
      this.#migrateLegacyFiles(legacy);
    }
  }

  #openAndInitialize(dbPath: string): DatabaseSync {
    if (!isInMemoryDbPath(dbPath)) {
      assertValidSqliteHeaderIfNonEmpty(dbPath);
    }
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("PRAGMA busy_timeout = 5000;");
      const checkRow = db.prepare("PRAGMA quick_check(1)").get() as
        | { quick_check?: string }
        | undefined;
      const checkResult =
        typeof checkRow?.quick_check === "string"
          ? checkRow.quick_check.toLowerCase()
          : null;
      if (checkResult !== "ok") {
        throw new Error(`SQLite quick_check failed: ${checkResult ?? "unknown"}`);
      }

      db.exec(SESSION_DB_SCHEMA_SQL);
      return db;
    } catch (err) {
      try {
        db.close();
      } catch {
        // Ignore close errors on a partial/corrupt handle.
      }
      throw err;
    }
  }

  getRecoveryInfo(): SessionDbRecoveryInfo | null {
    return this.#recoveryInfo;
  }

  #migrateLegacyFiles(legacy: LegacySessionDbFiles): void {
    const now = Date.now();
    if (
      legacy.threadsJsonPath &&
      !this.getKv("threads_json") &&
      fs.existsSync(legacy.threadsJsonPath)
    ) {
      try {
        const raw = fs.readFileSync(legacy.threadsJsonPath, "utf8");
        if (raw.trim()) this.setKv("threads_json", raw, now);
      } catch {
        // Ignore unreadable legacy file.
      }
    }
    if (
      legacy.projectsJsonPath &&
      !this.getKv("projects_json") &&
      fs.existsSync(legacy.projectsJsonPath)
    ) {
      try {
        const raw = fs.readFileSync(legacy.projectsJsonPath, "utf8");
        if (raw.trim()) this.setKv("projects_json", raw, now);
      } catch {
        // Ignore unreadable legacy file.
      }
    }
    if (
      legacy.bridgeSessionsJsonPath &&
      this.listBridgeSessions().length === 0 &&
      fs.existsSync(legacy.bridgeSessionsJsonPath)
    ) {
      try {
        const parsed = JSON.parse(
          fs.readFileSync(legacy.bridgeSessionsJsonPath, "utf8"),
        ) as unknown;
        if (Array.isArray(parsed)) {
          for (const rec of parsed) {
            if (
              rec &&
              typeof rec === "object" &&
              typeof (rec as { id?: unknown }).id === "string"
            ) {
              const id = (rec as { id: string }).id;
              this.upsertBridgeSession(id, JSON.stringify(rec), now);
            }
          }
        }
      } catch {
        // Ignore corrupt legacy file.
      }
    }
  }

  getKv(key: string): string | null {
    const row = this.#db
      .prepare("SELECT value FROM workspace_kv WHERE key = ?")
      .get(key) as { value?: string } | undefined;
    return typeof row?.value === "string" ? row.value : null;
  }

  setKv(key: string, value: string, updatedAt = Date.now()): void {
    this.#db
      .prepare(
        `INSERT INTO workspace_kv (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, updatedAt);
  }

  loadWorkspaceState(): {
    readonly threadsJson: string | null;
    readonly projectsJson: string | null;
  } {
    return {
      threadsJson: this.getKv("threads_json"),
      projectsJson: this.getKv("projects_json"),
    };
  }

  saveWorkspaceState(threadsJson: string, projectsJson: string): void {
    const now = Date.now();
    this.#db.exec("BEGIN");
    try {
      this.setKv("threads_json", threadsJson, now);
      this.setKv("projects_json", projectsJson, now);
      this.#db.exec("COMMIT");
    } catch (err) {
      this.#db.exec("ROLLBACK");
      throw err;
    }
  }

  listBridgeSessions(): readonly SqliteBridgeSessionRow[] {
    const rows = this.#db
      .prepare("SELECT id, payload_json, updated_at FROM bridge_sessions ORDER BY updated_at DESC")
      .all() as Array<{ id: string; payload_json: string; updated_at: number }>;
    return rows.map((r) => ({
      id: r.id,
      json: r.payload_json,
      updatedAtMs: Number(r.updated_at) || 0,
    }));
  }

  upsertBridgeSession(id: string, payloadJson: string, updatedAtMs = Date.now()): void {
    this.#db
      .prepare(
        `INSERT INTO bridge_sessions (id, payload_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`,
      )
      .run(id, payloadJson, updatedAtMs);
  }

  deleteBridgeSession(id: string): void {
    this.#db.prepare("DELETE FROM bridge_sessions WHERE id = ?").run(id);
  }

  listRoutines(options?: { readonly includeDeleted?: boolean }): readonly RoutineRecord[] {
    const sql = options?.includeDeleted
      ? "SELECT payload_json FROM routines ORDER BY updated_at DESC"
      : "SELECT payload_json FROM routines WHERE deleted_at IS NULL ORDER BY updated_at DESC";
    const rows = this.#db.prepare(sql).all() as Array<{ payload_json: string }>;
    const out: RoutineRecord[] = [];
    for (const row of rows) {
      const decoded = decodeJsonRow(row.payload_json, decodeRoutineOption);
      if (decoded) out.push(decoded);
    }
    return out;
  }

  getRoutine(id: string): RoutineRecord | null {
    const row = this.#db
      .prepare("SELECT payload_json FROM routines WHERE id = ?")
      .get(id) as { payload_json?: string } | undefined;
    if (typeof row?.payload_json !== "string") return null;
    return decodeJsonRow(row.payload_json, decodeRoutineOption);
  }

  upsertRoutine(routine: RoutineRecord): void {
    this.#db
      .prepare(
        `INSERT INTO routines (id, payload_json, updated_at, deleted_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           payload_json = excluded.payload_json,
           updated_at = excluded.updated_at,
           deleted_at = excluded.deleted_at`,
      )
      .run(routine.id, JSON.stringify(routine), routine.updatedAt, routine.deletedAt ?? null);
  }

  deleteRoutine(id: string, deletedAt = Date.now()): void {
    const existing = this.getRoutine(id);
    if (!existing) return;
    const tombstoned: RoutineRecord = {
      ...existing,
      enabled: false,
      updatedAt: deletedAt,
      deletedAt,
    };
    this.upsertRoutine(tombstoned);
  }

  recordRoutineRun(run: RoutineRunRecord): void {
    this.#db
      .prepare(
        `INSERT INTO routine_runs (id, routine_id, started_at, payload_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           started_at = excluded.started_at,
           payload_json = excluded.payload_json`,
      )
      .run(run.id, run.routineId, run.startedAt, JSON.stringify(run));
  }

  listRoutineRuns(routineId: string, limit = 50): readonly RoutineRunRecord[] {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = this.#db
      .prepare(
        `SELECT payload_json FROM routine_runs
         WHERE routine_id = ?
         ORDER BY started_at DESC
         LIMIT ?`,
      )
      .all(routineId, safeLimit) as Array<{ payload_json: string }>;
    const out: RoutineRunRecord[] = [];
    for (const row of rows) {
      const decoded = decodeJsonRow(row.payload_json, decodeRoutineRunOption);
      if (decoded) out.push(decoded);
    }
    return out;
  }

  #readInFlightRoutineRuns(): Record<string, { readonly routineId: string; readonly startedAt: number }> {
    try {
      const raw = this.getKv("routine_inflight_json");
      if (!raw) return {};
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, { readonly routineId: string; readonly startedAt: number }>)
        : {};
    } catch {
      return {};
    }
  }

  recordInFlightRoutineRun(runId: string, routineId: string, startedAt: number): void {
    const current = this.#readInFlightRoutineRuns();
    current[runId] = { routineId, startedAt };
    this.setKv("routine_inflight_json", JSON.stringify(current), startedAt);
  }

  clearInFlightRoutineRun(runId: string): void {
    const current = this.#readInFlightRoutineRuns();
    if (!(runId in current)) return;
    delete current[runId];
    this.setKv("routine_inflight_json", JSON.stringify(current), Date.now());
  }

  recoverInterruptedRoutineRuns(nowMs = Date.now()): readonly RoutineRunRecord[] {
    const current = this.#readInFlightRoutineRuns();
    const entries = Object.entries(current);
    if (entries.length === 0) return [];
    const recovered: RoutineRunRecord[] = [];
    for (const [runId, meta] of entries) {
      const run: RoutineRunRecord = {
        id: runId,
        routineId: meta.routineId,
        startedAt: meta.startedAt,
        finishedAt: nowMs,
        status: "failed",
        summary: "Interrupted by Desktop restart before completion.",
      };
      this.recordRoutineRun(run);
      const routine = this.getRoutine(meta.routineId);
      if (routine && !routine.deletedAt) {
        this.upsertRoutine({
          ...routine,
          lastRunAt: nowMs,
          lastRunStatus: "failed",
          updatedAt: nowMs,
        });
      }
      recovered.push(run);
    }
    this.setKv("routine_inflight_json", "{}", nowMs);
    return recovered;
  }

  /**
   * Persists a completed headless/routine turn into canonical `workspace_kv.threads_json`
   * (bounded to the last 200 messages per thread) so overnight/background Autopilot turns
   * appear seamlessly when Desktop opens later.
   */
  appendCompletedTurnToThread(options: {
    readonly threadId: string;
    readonly title?: string;
    readonly projectCwd: string;
    readonly agentId: string;
    readonly model: string;
    readonly prompt: string;
    readonly assistantText: string;
    readonly errorMessage?: string;
    readonly nowMs?: number;
    readonly maxMessages?: number;
  }): void {
    const now = options.nowMs ?? Date.now();
    const maxMessages = Math.max(10, options.maxMessages ?? 200);
    const raw = this.getKv("threads_json");
    let threads: Array<Record<string, unknown>> = [];
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          threads = parsed.filter(
            (item): item is Record<string, unknown> => Boolean(item && typeof item === "object"),
          );
        }
      } catch {
        // Leave empty if corrupt.
      }
    }

    const userMsg = {
      id: `m-user-${now}-${crypto.randomBytes(3).toString("hex")}`,
      role: "user",
      text: options.prompt,
      createdAt: now,
    };
    const assistantMsg = {
      id: `m-asst-${now}-${crypto.randomBytes(3).toString("hex")}`,
      role: "assistant",
      text: options.assistantText,
      streaming: false,
      ...(options.errorMessage
        ? { error: true, errorMessage: options.errorMessage }
        : {}),
      createdAt: now + 1,
    };

    const idx = threads.findIndex((t) => t.id === options.threadId);
    if (idx >= 0) {
      const existing = threads[idx]!;
      const prevMessages = Array.isArray(existing.messages) ? existing.messages : [];
      const mergedMessages = [...prevMessages, userMsg, assistantMsg].slice(-maxMessages);
      threads[idx] = {
        ...existing,
        title:
          options.threadId === "autopilot-main"
            ? "Autopilot"
            : (typeof existing.title === "string" && existing.title.trim()) ||
              options.title ||
              "Chat",
        agentId: options.agentId,
        ...(options.model ? { model: options.model } : {}),
        updatedAt: now,
        messages: mergedMessages,
      };
    } else {
      threads.unshift({
        id: options.threadId,
        title:
          options.threadId === "autopilot-main" ? "Autopilot" : options.title || "Chat",
        projectCwd: options.projectCwd,
        agentId: options.agentId,
        model: options.model,
        effort: "medium",
        updatedAt: now,
        messages: [userMsg, assistantMsg],
      });
    }

    this.setKv("threads_json", JSON.stringify(threads), now);
  }

  listMemoryItems(options?: {
    readonly includeDeleted?: boolean;
    readonly since?: number;
  }): readonly MemoryRecord[] {
    const includeDeleted = Boolean(options?.includeDeleted);
    const since =
      typeof options?.since === "number" && Number.isFinite(options.since)
        ? Math.floor(options.since)
        : null;
    let rows: Array<{ payload_json: string }>;
    if (since !== null) {
      const sql = includeDeleted
        ? "SELECT payload_json FROM memory_items WHERE updated_at > ? ORDER BY updated_at DESC"
        : "SELECT payload_json FROM memory_items WHERE deleted_at IS NULL AND updated_at > ? ORDER BY updated_at DESC";
      rows = this.#db.prepare(sql).all(since) as Array<{ payload_json: string }>;
    } else {
      const sql = includeDeleted
        ? "SELECT payload_json FROM memory_items ORDER BY updated_at DESC"
        : "SELECT payload_json FROM memory_items WHERE deleted_at IS NULL ORDER BY updated_at DESC";
      rows = this.#db.prepare(sql).all() as Array<{ payload_json: string }>;
    }
    const out: MemoryRecord[] = [];
    for (const row of rows) {
      const decoded = decodeJsonRow(row.payload_json, decodeMemoryOption);
      if (decoded) out.push(decoded);
    }
    return out;
  }

  getMemoryItem(id: string): MemoryRecord | null {
    const row = this.#db
      .prepare("SELECT payload_json FROM memory_items WHERE id = ?")
      .get(id) as { payload_json?: string } | undefined;
    if (typeof row?.payload_json !== "string") return null;
    return decodeJsonRow(row.payload_json, decodeMemoryOption);
  }

  upsertMemoryItem(item: MemoryRecord): MemoryRecord {
    const existing = this.getMemoryItem(item.id);
    if (existing && existing.updatedAt > item.updatedAt) {
      return existing;
    }
    this.#db
      .prepare(
        `INSERT INTO memory_items (id, payload_json, updated_at, deleted_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           payload_json = excluded.payload_json,
           updated_at = excluded.updated_at,
           deleted_at = excluded.deleted_at`,
      )
      .run(item.id, JSON.stringify(item), item.updatedAt, item.deletedAt ?? null);
    return item;
  }

  upsertMemoryItems(items: readonly MemoryRecord[]): readonly MemoryRecord[] {
    if (items.length === 0) return [];
    const results: MemoryRecord[] = [];
    this.#db.exec("BEGIN");
    try {
      for (const item of items) {
        results.push(this.upsertMemoryItem(item));
      }
      this.#db.exec("COMMIT");
    } catch (err) {
      this.#db.exec("ROLLBACK");
      throw err;
    }
    return results;
  }

  deleteMemoryItem(id: string, deletedAt = Date.now()): boolean {
    const existing = this.getMemoryItem(id);
    if (!existing || existing.deletedAt !== undefined) return false;
    const timestamp = Math.max(deletedAt, existing.updatedAt + 1);
    this.upsertMemoryItem({
      ...existing,
      updatedAt: timestamp,
      deletedAt: timestamp,
    });
    return true;
  }

  listPersonas(options?: {
    readonly includeDeleted?: boolean;
    readonly since?: number;
  }): readonly AgentPersonaRecord[] {
    const includeDeleted = Boolean(options?.includeDeleted);
    const since =
      typeof options?.since === "number" && Number.isFinite(options.since)
        ? Math.floor(options.since)
        : null;
    let rows: Array<{ payload_json: string }>;
    if (since !== null) {
      const sql = includeDeleted
        ? "SELECT payload_json FROM personas WHERE updated_at > ? ORDER BY updated_at DESC"
        : "SELECT payload_json FROM personas WHERE deleted_at IS NULL AND updated_at > ? ORDER BY updated_at DESC";
      rows = this.#db.prepare(sql).all(since) as Array<{ payload_json: string }>;
    } else {
      const sql = includeDeleted
        ? "SELECT payload_json FROM personas ORDER BY updated_at DESC"
        : "SELECT payload_json FROM personas WHERE deleted_at IS NULL ORDER BY updated_at DESC";
      rows = this.#db.prepare(sql).all() as Array<{ payload_json: string }>;
    }
    const out: AgentPersonaRecord[] = [];
    for (const row of rows) {
      const decoded = decodeJsonRow(row.payload_json, decodePersonaOption);
      if (decoded) out.push(decoded);
    }
    return out;
  }

  getPersona(id: string): AgentPersonaRecord | null {
    const row = this.#db
      .prepare("SELECT payload_json FROM personas WHERE id = ?")
      .get(id) as { payload_json?: string } | undefined;
    if (typeof row?.payload_json !== "string") return null;
    return decodeJsonRow(row.payload_json, decodePersonaOption);
  }

  upsertPersona(persona: AgentPersonaRecord): AgentPersonaRecord {
    const existing = this.getPersona(persona.id);
    if (existing && existing.updatedAt > persona.updatedAt) {
      return existing;
    }
    this.#db
      .prepare(
        `INSERT INTO personas (id, payload_json, updated_at, deleted_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           payload_json = excluded.payload_json,
           updated_at = excluded.updated_at,
           deleted_at = excluded.deleted_at`,
      )
      .run(persona.id, JSON.stringify(persona), persona.updatedAt, persona.deletedAt ?? null);
    return persona;
  }

  upsertPersonas(personas: readonly AgentPersonaRecord[]): readonly AgentPersonaRecord[] {
    if (personas.length === 0) return [];
    const results: AgentPersonaRecord[] = [];
    this.#db.exec("BEGIN");
    try {
      for (const persona of personas) {
        results.push(this.upsertPersona(persona));
      }
      this.#db.exec("COMMIT");
    } catch (err) {
      this.#db.exec("ROLLBACK");
      throw err;
    }
    return results;
  }

  deletePersona(id: string, deletedAt = Date.now()): boolean {
    const existing = this.getPersona(id);
    if (!existing || existing.deletedAt !== undefined) return false;
    const timestamp = Math.max(deletedAt, existing.updatedAt + 1);
    this.upsertPersona({
      ...existing,
      pinned: false,
      updatedAt: timestamp,
      deletedAt: timestamp,
    });
    return true;
  }

  close(): void {
    try {
      this.#db.close();
    } catch {
      // Ignore already-closed DB.
    }
  }
}

/**
 * Acquires a `DesktopSessionDb` bound to an Effect `Scope` so SQLite WAL handles
 * close deterministically on scope exit or interruption.
 */
export function makeDesktopSessionDbScoped(
  dbPath: string,
  legacy?: LegacySessionDbFiles,
): Effect.Effect<DesktopSessionDb, SessionDbError, Scope.Scope> {
  return Effect.acquireRelease(
    Effect.try({
      try: () => new DesktopSessionDb(dbPath, legacy),
      catch: (cause) =>
        new SessionDbError({
          operation: "open",
          reason: formatErrorReason(cause),
          cause,
        }),
    }),
    (db) =>
      Effect.sync(() => {
        db.close();
      }),
  );
}
