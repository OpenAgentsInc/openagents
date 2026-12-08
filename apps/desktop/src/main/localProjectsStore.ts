// Firm reason: 6 (Offline SQLite Local Projects, Library, Work Checklist & Local Routines store for Two-Track Local parity #14461 Wave T3).
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  isLocalEncryptedField,
  openLocalField,
  sealLocalField
} from "./localEncryptionKeyManager.ts"

export type LocalSyncState = "local_only" | "pending_sync" | "synced"

export interface LocalProjectRecord {
  readonly projectId: string
  readonly name: string
  readonly folders: ReadonlyArray<string>
  readonly instructions: string
  readonly threadIds: ReadonlyArray<string>
  readonly syncState: LocalSyncState
  readonly remoteProjectId: string | null
  readonly createdMs: number
  readonly updatedMs: number
}

export interface LocalLibraryItemRecord {
  readonly itemId: string
  readonly projectId: string
  readonly title: string
  readonly kind: "note" | "spec" | "artifact"
  readonly mimeType: string
  readonly content: string
  readonly revision: number
  readonly syncState: LocalSyncState
  readonly updatedMs: number
}

export interface LocalWorkItemRecord {
  readonly workItemId: string
  readonly projectId: string
  readonly title: string
  readonly kind: "initiative" | "milestone" | "work" | "decision"
  readonly state: "open" | "in_progress" | "done" | "cut"
  readonly disposition: "keep_full" | "keep_reduced" | "defer" | "cut"
  readonly syncState: LocalSyncState
  readonly updatedMs: number
}

export interface LocalRoutineRecord {
  readonly routineId: string
  readonly projectId: string | null
  readonly name: string
  readonly scheduleCron: string
  readonly prompt: string
  readonly cwd: string
  readonly enabled: boolean
  readonly lastRunMs: number | null
  readonly syncState: LocalSyncState
  readonly updatedMs: number
}

export interface LocalProjectsStore {
  readonly dbPath: string
  readonly createProject: (input: {
    readonly projectId?: string | undefined
    readonly name: string
    readonly folders?: ReadonlyArray<string> | undefined
    readonly instructions?: string | undefined
    readonly syncState?: LocalSyncState | undefined
  }) => LocalProjectRecord
  readonly getProject: (projectId: string) => LocalProjectRecord | null
  readonly listProjects: () => ReadonlyArray<LocalProjectRecord>
  readonly updateProject: (
    projectId: string,
    patch: Partial<{
      readonly name: string
      readonly folders: ReadonlyArray<string>
      readonly instructions: string
      readonly threadIds: ReadonlyArray<string>
      readonly syncState: LocalSyncState
      readonly remoteProjectId: string | null
    }>
  ) => LocalProjectRecord | null
  readonly deleteProject: (projectId: string) => boolean
  readonly upsertLibraryItem: (input: {
    readonly itemId?: string | undefined
    readonly projectId: string
    readonly title: string
    readonly kind?: "note" | "spec" | "artifact" | undefined
    readonly mimeType?: string | undefined
    readonly content: string
    readonly syncState?: LocalSyncState | undefined
  }) => LocalLibraryItemRecord
  readonly listLibraryItems: (projectId: string) => ReadonlyArray<LocalLibraryItemRecord>
  readonly upsertWorkItem: (input: {
    readonly workItemId?: string | undefined
    readonly projectId: string
    readonly title: string
    readonly kind?: "initiative" | "milestone" | "work" | "decision" | undefined
    readonly state?: "open" | "in_progress" | "done" | "cut" | undefined
    readonly disposition?: "keep_full" | "keep_reduced" | "defer" | "cut" | undefined
    readonly syncState?: LocalSyncState | undefined
  }) => LocalWorkItemRecord
  readonly listWorkItems: (projectId: string) => ReadonlyArray<LocalWorkItemRecord>
  readonly upsertRoutine: (input: {
    readonly routineId?: string | undefined
    readonly projectId?: string | null | undefined
    readonly name: string
    readonly scheduleCron: string
    readonly prompt: string
    readonly cwd: string
    readonly enabled?: boolean | undefined
    readonly lastRunMs?: number | null | undefined
    readonly syncState?: LocalSyncState | undefined
  }) => LocalRoutineRecord
  readonly listRoutines: (projectId?: string | null) => ReadonlyArray<LocalRoutineRecord>
  readonly close: () => void
}

export function defaultLocalProjectsDbPath(): string {
  return path.join(os.homedir(), ".openagents", "projects", "projects.sqlite")
}

function safeParseStringArray(raw: string): Array<string> {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []
  } catch {
    return []
  }
}

function normalizeSyncState(raw: unknown): LocalSyncState {
  if (raw === "synced" || raw === "pending_sync") return raw
  return "local_only"
}

function hardenSqlitePermissions(dbPath: string): void {
  if (dbPath === ":memory:") return
  try {
    fs.chmodSync(path.dirname(dbPath), 0o700)
  } catch (err) { recordNonFatalError("desktop/local-projects", err, "chmod-db-dir") }
  for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      if (fs.existsSync(candidate)) {
        fs.chmodSync(candidate, 0o600)
      }
    } catch (err) { recordNonFatalError("desktop/local-projects", err, "chmod-db-file") }
  }
}

export interface LocalProjectsStoreOptions {
  readonly localKey?: Uint8Array | undefined
}

export function createLocalProjectsStore(
  dbPath: string = defaultLocalProjectsDbPath(),
  opts?: LocalProjectsStoreOptions | undefined
): LocalProjectsStore {
  const localKey = opts?.localKey
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 })
  }
  const db = new DatabaseSync(dbPath)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    PRAGMA secure_delete = ON;

    CREATE TABLE IF NOT EXISTS local_projects (
      project_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      folders_json TEXT NOT NULL DEFAULT '[]',
      instructions TEXT NOT NULL DEFAULT '',
      thread_ids_json TEXT NOT NULL DEFAULT '[]',
      sync_state TEXT NOT NULL DEFAULT 'local_only',
      remote_project_id TEXT,
      created_ms INTEGER NOT NULL,
      updated_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_library_items (
      item_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES local_projects(project_id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'note',
      mime_type TEXT NOT NULL DEFAULT 'text/markdown',
      content TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 1,
      sync_state TEXT NOT NULL DEFAULT 'local_only',
      updated_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_work_items (
      work_item_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES local_projects(project_id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'work',
      state TEXT NOT NULL DEFAULT 'open',
      disposition TEXT NOT NULL DEFAULT 'keep_full',
      sync_state TEXT NOT NULL DEFAULT 'local_only',
      updated_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS local_routines (
      routine_id TEXT PRIMARY KEY,
      project_id TEXT,
      name TEXT NOT NULL,
      schedule_cron TEXT NOT NULL,
      prompt TEXT NOT NULL,
      cwd TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_run_ms INTEGER,
      sync_state TEXT NOT NULL DEFAULT 'local_only',
      updated_ms INTEGER NOT NULL
    );
  `)
  hardenSqlitePermissions(dbPath)

  const aadFor = (table: string, id: string): string => `projects.sqlite\0${table}\0${id}`

  const sealCol = (table: string, id: string, plain: string): string =>
    localKey ? sealLocalField(localKey, aadFor(table, id), plain) : plain

  const openCol = (table: string, id: string, stored: string): string => {
    if (!isLocalEncryptedField(stored)) return stored
    if (!localKey) {
      throw new Error(`Encrypted projects.sqlite column in ${table} requires localKey`)
    }
    return openLocalField(localKey, aadFor(table, id), stored)
  }

  const migrateProjectStmt = db.prepare(`
    UPDATE local_projects
       SET name = ?, folders_json = ?, instructions = ?, thread_ids_json = ?
     WHERE project_id = ?
  `)
  const migrateLibStmt = db.prepare(`
    UPDATE local_library_items
       SET title = ?, content = ?
     WHERE item_id = ?
  `)
  const migrateWorkStmt = db.prepare(`
    UPDATE local_work_items
       SET title = ?
     WHERE work_item_id = ?
  `)
  const migrateRoutineStmt = db.prepare(`
    UPDATE local_routines
       SET name = ?, prompt = ?, cwd = ?
     WHERE routine_id = ?
  `)

  const rowToProject = (row: Record<string, unknown>): LocalProjectRecord => {
    const projectId = String(row["project_id"])
    const rawName = String(row["name"])
    const rawFolders = String(row["folders_json"] ?? "[]")
    const rawInstructions = String(row["instructions"] ?? "")
    const rawThreads = String(row["thread_ids_json"] ?? "[]")
    const name = openCol("local_projects", projectId, rawName)
    const foldersJson = openCol("local_projects", projectId, rawFolders)
    const instructions = openCol("local_projects", projectId, rawInstructions)
    const threadIdsJson = openCol("local_projects", projectId, rawThreads)
    if (
      localKey &&
      (!isLocalEncryptedField(rawName) ||
        !isLocalEncryptedField(rawFolders) ||
        !isLocalEncryptedField(rawInstructions) ||
        !isLocalEncryptedField(rawThreads))
    ) {
      migrateProjectStmt.run(
        sealCol("local_projects", projectId, name),
        sealCol("local_projects", projectId, foldersJson),
        sealCol("local_projects", projectId, instructions),
        sealCol("local_projects", projectId, threadIdsJson),
        projectId
      )
    }
    return {
      projectId,
      name,
      folders: safeParseStringArray(foldersJson),
      instructions,
      threadIds: safeParseStringArray(threadIdsJson),
      syncState: normalizeSyncState(row["sync_state"]),
      remoteProjectId:
        typeof row["remote_project_id"] === "string" ? row["remote_project_id"] : null,
      createdMs: Number(row["created_ms"] ?? 0),
      updatedMs: Number(row["updated_ms"] ?? 0)
    }
  }

  const rowToLibrary = (row: Record<string, unknown>): LocalLibraryItemRecord => {
    const itemId = String(row["item_id"])
    const rawTitle = String(row["title"])
    const rawContent = String(row["content"] ?? "")
    const title = openCol("local_library_items", itemId, rawTitle)
    const content = openCol("local_library_items", itemId, rawContent)
    if (localKey && (!isLocalEncryptedField(rawTitle) || !isLocalEncryptedField(rawContent))) {
      migrateLibStmt.run(
        sealCol("local_library_items", itemId, title),
        sealCol("local_library_items", itemId, content),
        itemId
      )
    }
    return {
      itemId,
      projectId: String(row["project_id"]),
      title,
      kind:
        row["kind"] === "spec" || row["kind"] === "artifact" ? row["kind"] : "note",
      mimeType: String(row["mime_type"] ?? "text/markdown"),
      content,
      revision: Math.max(1, Number(row["revision"] ?? 1)),
      syncState: normalizeSyncState(row["sync_state"]),
      updatedMs: Number(row["updated_ms"] ?? 0)
    }
  }

  const rowToWork = (row: Record<string, unknown>): LocalWorkItemRecord => {
    const workItemId = String(row["work_item_id"])
    const rawTitle = String(row["title"])
    const title = openCol("local_work_items", workItemId, rawTitle)
    if (localKey && !isLocalEncryptedField(rawTitle)) {
      migrateWorkStmt.run(sealCol("local_work_items", workItemId, title), workItemId)
    }
    return {
      workItemId,
      projectId: String(row["project_id"]),
      title,
      kind:
        row["kind"] === "initiative" || row["kind"] === "milestone" || row["kind"] === "decision"
          ? row["kind"]
          : "work",
      state:
        row["state"] === "in_progress" || row["state"] === "done" || row["state"] === "cut"
          ? row["state"]
          : "open",
      disposition:
        row["disposition"] === "keep_reduced" ||
        row["disposition"] === "defer" ||
        row["disposition"] === "cut"
          ? row["disposition"]
          : "keep_full",
      syncState: normalizeSyncState(row["sync_state"]),
      updatedMs: Number(row["updated_ms"] ?? 0)
    }
  }

  const rowToRoutine = (row: Record<string, unknown>): LocalRoutineRecord => {
    const routineId = String(row["routine_id"])
    const rawName = String(row["name"])
    const rawPrompt = String(row["prompt"])
    const rawCwd = String(row["cwd"])
    const name = openCol("local_routines", routineId, rawName)
    const prompt = openCol("local_routines", routineId, rawPrompt)
    const cwd = openCol("local_routines", routineId, rawCwd)
    if (
      localKey &&
      (!isLocalEncryptedField(rawName) ||
        !isLocalEncryptedField(rawPrompt) ||
        !isLocalEncryptedField(rawCwd))
    ) {
      migrateRoutineStmt.run(
        sealCol("local_routines", routineId, name),
        sealCol("local_routines", routineId, prompt),
        sealCol("local_routines", routineId, cwd),
        routineId
      )
    }
    return {
      routineId,
      projectId: typeof row["project_id"] === "string" ? row["project_id"] : null,
      name,
      scheduleCron: String(row["schedule_cron"]),
      prompt,
      cwd,
      enabled: Number(row["enabled"] ?? 0) === 1,
      lastRunMs: typeof row["last_run_ms"] === "number" ? row["last_run_ms"] : null,
      syncState: normalizeSyncState(row["sync_state"]),
      updatedMs: Number(row["updated_ms"] ?? 0)
    }
  }

  const insertProjectStmt = db.prepare(`
    INSERT INTO local_projects (
      project_id, name, folders_json, instructions, thread_ids_json,
      sync_state, remote_project_id, created_ms, updated_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const getProjectStmt = db.prepare("SELECT * FROM local_projects WHERE project_id = ?")
  const listProjectsStmt = db.prepare("SELECT * FROM local_projects ORDER BY updated_ms DESC")
  const updateProjectStmt = db.prepare(`
    UPDATE local_projects
       SET name = ?, folders_json = ?, instructions = ?, thread_ids_json = ?,
           sync_state = ?, remote_project_id = ?, updated_ms = ?
     WHERE project_id = ?
  `)
  const deleteProjectStmt = db.prepare("DELETE FROM local_projects WHERE project_id = ?")

  const getLibStmt = db.prepare("SELECT * FROM local_library_items WHERE item_id = ?")
  const upsertLibStmt = db.prepare(`
    INSERT OR REPLACE INTO local_library_items (
      item_id, project_id, title, kind, mime_type, content, revision, sync_state, updated_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const listLibStmt = db.prepare(
    "SELECT * FROM local_library_items WHERE project_id = ? ORDER BY updated_ms DESC"
  )

  const upsertWorkStmt = db.prepare(`
    INSERT OR REPLACE INTO local_work_items (
      work_item_id, project_id, title, kind, state, disposition, sync_state, updated_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const listWorkStmt = db.prepare(
    "SELECT * FROM local_work_items WHERE project_id = ? ORDER BY updated_ms DESC"
  )

  const upsertRoutineStmt = db.prepare(`
    INSERT OR REPLACE INTO local_routines (
      routine_id, project_id, name, schedule_cron, prompt, cwd, enabled, last_run_ms, sync_state, updated_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const listAllRoutinesStmt = db.prepare("SELECT * FROM local_routines ORDER BY updated_ms DESC")
  const listProjRoutinesStmt = db.prepare(
    "SELECT * FROM local_routines WHERE project_id = ? ORDER BY updated_ms DESC"
  )

  return {
    dbPath,

    createProject: (input) => {
      const now = Date.now()
      const projectId =
        input.projectId?.trim() || `prj_local_${crypto.randomBytes(8).toString("hex")}`
      const name = input.name.trim() || "Untitled project"
      const folders = [...new Set((input.folders ?? []).map((f) => f.trim()).filter(Boolean))]
      const instructions = input.instructions ?? ""
      const syncState = input.syncState ?? "local_only"
      insertProjectStmt.run(
        projectId,
        sealCol("local_projects", projectId, name),
        sealCol("local_projects", projectId, JSON.stringify(folders)),
        sealCol("local_projects", projectId, instructions),
        sealCol("local_projects", projectId, "[]"),
        syncState,
        null,
        now,
        now
      )
      return {
        projectId,
        name,
        folders,
        instructions,
        threadIds: [],
        syncState,
        remoteProjectId: null,
        createdMs: now,
        updatedMs: now
      }
    },

    getProject: (projectId) => {
      const row = getProjectStmt.get(projectId.trim()) as Record<string, unknown> | undefined
      return row ? rowToProject(row) : null
    },

    listProjects: () => {
      const rows = listProjectsStmt.all() as unknown as Array<Record<string, unknown>>
      return rows.map(rowToProject)
    },

    updateProject: (projectId, patch) => {
      const existing = getProjectStmt.get(projectId.trim()) as Record<string, unknown> | undefined
      if (!existing) return null
      const prev = rowToProject(existing)
      const now = Date.now()
      const next: LocalProjectRecord = {
        ...prev,
        name: patch.name !== undefined ? patch.name.trim() || prev.name : prev.name,
        folders:
          patch.folders !== undefined
            ? [...new Set(patch.folders.map((f) => f.trim()).filter(Boolean))]
            : prev.folders,
        instructions: patch.instructions !== undefined ? patch.instructions : prev.instructions,
        threadIds: patch.threadIds !== undefined ? [...patch.threadIds] : prev.threadIds,
        syncState: patch.syncState ?? prev.syncState,
        remoteProjectId:
          patch.remoteProjectId !== undefined ? patch.remoteProjectId : prev.remoteProjectId,
        updatedMs: now
      }
      updateProjectStmt.run(
        sealCol("local_projects", prev.projectId, next.name),
        sealCol("local_projects", prev.projectId, JSON.stringify(next.folders)),
        sealCol("local_projects", prev.projectId, next.instructions),
        sealCol("local_projects", prev.projectId, JSON.stringify(next.threadIds)),
        next.syncState,
        next.remoteProjectId,
        now,
        prev.projectId
      )
      return next
    },

    deleteProject: (projectId) => deleteProjectStmt.run(projectId.trim()).changes > 0,

    upsertLibraryItem: (input) => {
      const now = Date.now()
      const itemId = input.itemId?.trim() || `lib_local_${crypto.randomBytes(8).toString("hex")}`
      const existing = getLibStmt.get(itemId) as Record<string, unknown> | undefined
      const revision = existing ? Number(existing["revision"] ?? 1) + 1 : 1
      const kind = input.kind ?? "note"
      const mimeType =
        input.mimeType ?? (kind === "artifact" ? "text/html;profile=mcp-app" : "text/markdown")
      const syncState = input.syncState ?? "local_only"
      const title = input.title.trim() || "Untitled"
      upsertLibStmt.run(
        itemId,
        input.projectId.trim(),
        sealCol("local_library_items", itemId, title),
        kind,
        mimeType,
        sealCol("local_library_items", itemId, input.content),
        revision,
        syncState,
        now
      )
      return {
        itemId,
        projectId: input.projectId.trim(),
        title,
        kind,
        mimeType,
        content: input.content,
        revision,
        syncState,
        updatedMs: now
      }
    },

    listLibraryItems: (projectId) => {
      const rows = listLibStmt.all(projectId.trim()) as unknown as Array<Record<string, unknown>>
      return rows.map(rowToLibrary)
    },

    upsertWorkItem: (input) => {
      const now = Date.now()
      const workItemId =
        input.workItemId?.trim() || `work_local_${crypto.randomBytes(8).toString("hex")}`
      const kind = input.kind ?? "work"
      const state = input.state ?? "open"
      const disposition = input.disposition ?? "keep_full"
      const syncState = input.syncState ?? "local_only"
      const title = input.title.trim() || "Untitled task"
      upsertWorkStmt.run(
        workItemId,
        input.projectId.trim(),
        sealCol("local_work_items", workItemId, title),
        kind,
        state,
        disposition,
        syncState,
        now
      )
      return {
        workItemId,
        projectId: input.projectId.trim(),
        title,
        kind,
        state,
        disposition,
        syncState,
        updatedMs: now
      }
    },

    listWorkItems: (projectId) => {
      const rows = listWorkStmt.all(projectId.trim()) as unknown as Array<Record<string, unknown>>
      return rows.map(rowToWork)
    },

    upsertRoutine: (input) => {
      const now = Date.now()
      const routineId =
        input.routineId?.trim() || `rtn_local_${crypto.randomBytes(8).toString("hex")}`
      const projectId = input.projectId ? input.projectId.trim() : null
      const enabled = input.enabled !== false
      const lastRunMs = input.lastRunMs ?? null
      const syncState = input.syncState ?? "local_only"
      const name = input.name.trim() || "Local routine"
      const cwd = input.cwd.trim()
      upsertRoutineStmt.run(
        routineId,
        projectId,
        sealCol("local_routines", routineId, name),
        input.scheduleCron.trim(),
        sealCol("local_routines", routineId, input.prompt),
        sealCol("local_routines", routineId, cwd),
        enabled ? 1 : 0,
        lastRunMs,
        syncState,
        now
      )
      return {
        routineId,
        projectId,
        name,
        scheduleCron: input.scheduleCron.trim(),
        prompt: input.prompt,
        cwd,
        enabled,
        lastRunMs,
        syncState,
        updatedMs: now
      }
    },

    listRoutines: (projectId) => {
      const rows = projectId
        ? (listProjRoutinesStmt.all(projectId.trim()) as unknown as Array<Record<string, unknown>>)
        : (listAllRoutinesStmt.all() as unknown as Array<Record<string, unknown>>)
      return rows.map(rowToRoutine)
    },

    close: () => {
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE);")
      } catch (err) { recordNonFatalError("desktop/local-projects", err, "wal-checkpoint") }
      db.close()
    }
  }
}
