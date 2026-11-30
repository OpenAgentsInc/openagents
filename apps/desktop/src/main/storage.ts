// Firm reason: 6 (SQLite-backed Electron desktop persistence using Node 24 node:sqlite — avoids Windows JSON EPERM races).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { WindowState } from "./windows/window-state.ts"

export type DesktopPanelTab = "files" | "review" | "terminal" | "context"

export interface DesktopPrefs {
  readonly selectedModel: string
  readonly panelOpen: boolean
  readonly activePanelTab: DesktopPanelTab
  readonly panelWidth: number
  readonly notificationsEnabled: boolean
  readonly preferredEditor: string
  readonly fontSize: number
}

export const DEFAULT_DESKTOP_PREFS: DesktopPrefs = {
  selectedModel: "google/gemini-4-neon",
  panelOpen: false,
  activePanelTab: "review",
  panelWidth: 440,
  notificationsEnabled: true,
  preferredEditor: "cursor",
  fontSize: 13
}

export interface DesktopStore {
  readonly dbPath: string
  readonly getWindowState: () => WindowState | null
  readonly saveWindowState: (state: WindowState) => void
  readonly getWorkspaceState: () => { readonly cwd: string; readonly recentCwds: ReadonlyArray<string> }
  readonly saveWorkspaceState: (cwd: string, recentCwds: ReadonlyArray<string>) => ReadonlyArray<string>
  readonly getPrefs: () => DesktopPrefs
  readonly savePrefs: (patch: Partial<DesktopPrefs>) => DesktopPrefs
  readonly close: () => void
}

const VALID_TABS = new Set<DesktopPanelTab>(["files", "review", "terminal", "context"])

function defaultConfigDir(): string {
  const xdg = process.env["XDG_CONFIG_HOME"]?.trim() ?? ""
  if (xdg.length > 0) return path.join(xdg, "openagents")
  return path.join(os.homedir(), ".config", "openagents")
}

export function defaultDesktopDbPath(): string {
  return path.join(defaultConfigDir(), "desktop.db")
}

function canonicalDir(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const expanded =
    trimmed === "~"
      ? os.homedir()
      : trimmed.startsWith("~/")
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed
  const resolved = path.resolve(expanded)
  try {
    if (!fs.statSync(resolved).isDirectory()) return null
    return fs.realpathSync(resolved)
  } catch {
    return null
  }
}

export function createDesktopStore(dbPath: string = defaultDesktopDbPath()): DesktopStore {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }

  const db = new DatabaseSync(dbPath)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS schema_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recent_workspaces (
      path TEXT PRIMARY KEY,
      last_opened_ms INTEGER NOT NULL
    );
  `)

  const insertMeta = db.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)")
  insertMeta.run("version", "1")

  const getKvStmt = db.prepare("SELECT value FROM kv WHERE key = ?")
  const setKvStmt = db.prepare("INSERT OR REPLACE INTO kv (key, value, updated_ms) VALUES (?, ?, ?)")
  const listRecentStmt = db.prepare(
    "SELECT path FROM recent_workspaces ORDER BY last_opened_ms DESC LIMIT 12"
  )
  const upsertRecentStmt = db.prepare(
    "INSERT OR REPLACE INTO recent_workspaces (path, last_opened_ms) VALUES (?, ?)"
  )
  const pruneRecentStmt = db.prepare(
    "DELETE FROM recent_workspaces WHERE path NOT IN (SELECT path FROM recent_workspaces ORDER BY last_opened_ms DESC LIMIT 12)"
  )

  const getJson = <T>(key: string): T | null => {
    try {
      const row = getKvStmt.get(key) as { readonly value?: unknown } | undefined
      if (!row || typeof row.value !== "string") return null
      return JSON.parse(row.value) as T
    } catch {
      return null
    }
  }

  const setJson = (key: string, val: unknown): void => {
    try {
      setKvStmt.run(key, JSON.stringify(val), Date.now())
    } catch {
      // ignore transient write errors
    }
  }

  // One-time migration from legacy flat desktop-state.json when SQLite store is fresh.
  if (dbPath !== ":memory:" && getJson("workspace.cwd") === null) {
    const legacyStateFile = path.join(path.dirname(dbPath), "desktop-state.json")
    try {
      if (fs.existsSync(legacyStateFile)) {
        const parsed = JSON.parse(fs.readFileSync(legacyStateFile, "utf8")) as {
          cwd?: unknown
          recentCwds?: unknown
        }
        const now = Date.now()
        if (typeof parsed.cwd === "string") {
          const valid = canonicalDir(parsed.cwd)
          if (valid) {
            setJson("workspace.cwd", valid)
            upsertRecentStmt.run(valid, now)
          }
        }
        if (Array.isArray(parsed.recentCwds)) {
          let offset = 1
          for (const item of parsed.recentCwds) {
            if (typeof item !== "string") continue
            const valid = canonicalDir(item)
            if (valid) {
              upsertRecentStmt.run(valid, now - offset * 1000)
              offset += 1
            }
          }
        }
      }
    } catch {
      // ignore malformed legacy state
    }
  }

  const getWindowState = (): WindowState | null => {
    const parsed = getJson<Record<string, unknown>>("window.state")
    if (!parsed) return null
    const width = Number(parsed["width"])
    const height = Number(parsed["height"])
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return null
    }
    const x = typeof parsed["x"] === "number" && Number.isFinite(parsed["x"]) ? parsed["x"] : undefined
    const y = typeof parsed["y"] === "number" && Number.isFinite(parsed["y"]) ? parsed["y"] : undefined
    return {
      ...(x !== undefined ? { x } : {}),
      ...(y !== undefined ? { y } : {}),
      width,
      height,
      isMaximized: Boolean(parsed["isMaximized"])
    }
  }

  const saveWindowState = (state: WindowState): void => {
    setJson("window.state", state)
  }

  const getWorkspaceState = (): { readonly cwd: string; readonly recentCwds: ReadonlyArray<string> } => {
    const storedCwd = getJson<string>("workspace.cwd")
    const cwd = (storedCwd ? canonicalDir(storedCwd) : null) ?? canonicalDir(os.homedir()) ?? process.cwd()
    const rows = listRecentStmt.all() as Array<{ readonly path?: unknown }>
    const deduped: Array<string> = [cwd]
    for (const row of rows) {
      if (typeof row.path !== "string") continue
      const valid = canonicalDir(row.path)
      if (valid && !deduped.includes(valid)) {
        deduped.push(valid)
        if (deduped.length >= 8) break
      }
    }
    return { cwd, recentCwds: deduped }
  }

  const saveWorkspaceState = (
    cwd: string,
    recentCwds: ReadonlyArray<string>
  ): ReadonlyArray<string> => {
    const validCwd = canonicalDir(cwd) ?? canonicalDir(os.homedir()) ?? process.cwd()
    setJson("workspace.cwd", validCwd)
    const now = Date.now()
    const ordered: Array<string> = [validCwd]
    for (const item of recentCwds) {
      const valid = canonicalDir(item)
      if (valid && !ordered.includes(valid)) {
        ordered.push(valid)
        if (ordered.length >= 8) break
      }
    }
    for (let i = 0; i < ordered.length; i++) {
      upsertRecentStmt.run(ordered[i]!, now - i * 1000)
    }
    pruneRecentStmt.run()
    return ordered
  }

  const getPrefs = (): DesktopPrefs => {
    const raw = getJson<Record<string, unknown>>("desktop.prefs")
    if (!raw) return DEFAULT_DESKTOP_PREFS
    const model =
      typeof raw["selectedModel"] === "string" && raw["selectedModel"].trim().length > 0
        ? raw["selectedModel"].trim()
        : DEFAULT_DESKTOP_PREFS.selectedModel
    const tab =
      typeof raw["activePanelTab"] === "string" && VALID_TABS.has(raw["activePanelTab"] as DesktopPanelTab)
        ? (raw["activePanelTab"] as DesktopPanelTab)
        : DEFAULT_DESKTOP_PREFS.activePanelTab
    const rawWidth = Number(raw["panelWidth"])
    const panelWidth = Number.isFinite(rawWidth) ? Math.max(300, Math.min(760, Math.round(rawWidth))) : DEFAULT_DESKTOP_PREFS.panelWidth
    const rawFontSize = Number(raw["fontSize"])
    const fontSize = Number.isFinite(rawFontSize) ? Math.max(11, Math.min(18, Math.round(rawFontSize))) : DEFAULT_DESKTOP_PREFS.fontSize
    const preferredEditor =
      typeof raw["preferredEditor"] === "string" && raw["preferredEditor"].trim().length > 0
        ? raw["preferredEditor"].trim()
        : DEFAULT_DESKTOP_PREFS.preferredEditor
    return {
      selectedModel: model,
      panelOpen: typeof raw["panelOpen"] === "boolean" ? raw["panelOpen"] : DEFAULT_DESKTOP_PREFS.panelOpen,
      activePanelTab: tab,
      panelWidth,
      notificationsEnabled:
        typeof raw["notificationsEnabled"] === "boolean"
          ? raw["notificationsEnabled"]
          : DEFAULT_DESKTOP_PREFS.notificationsEnabled,
      preferredEditor,
      fontSize
    }
  }

  const savePrefs = (patch: Partial<DesktopPrefs>): DesktopPrefs => {
    const prev = getPrefs()
    const next: DesktopPrefs = {
      selectedModel:
        typeof patch.selectedModel === "string" && patch.selectedModel.trim().length > 0
          ? patch.selectedModel.trim()
          : prev.selectedModel,
      panelOpen: typeof patch.panelOpen === "boolean" ? patch.panelOpen : prev.panelOpen,
      activePanelTab:
        patch.activePanelTab && VALID_TABS.has(patch.activePanelTab)
          ? patch.activePanelTab
          : prev.activePanelTab,
      panelWidth:
        typeof patch.panelWidth === "number" && Number.isFinite(patch.panelWidth)
          ? Math.max(300, Math.min(760, Math.round(patch.panelWidth)))
          : prev.panelWidth,
      notificationsEnabled:
        typeof patch.notificationsEnabled === "boolean"
          ? patch.notificationsEnabled
          : prev.notificationsEnabled,
      preferredEditor:
        typeof patch.preferredEditor === "string" && patch.preferredEditor.trim().length > 0
          ? patch.preferredEditor.trim()
          : prev.preferredEditor,
      fontSize:
        typeof patch.fontSize === "number" && Number.isFinite(patch.fontSize)
          ? Math.max(11, Math.min(18, Math.round(patch.fontSize)))
          : prev.fontSize
    }
    setJson("desktop.prefs", next)
    return next
  }

  return {
    dbPath,
    getWindowState,
    saveWindowState,
    getWorkspaceState,
    saveWorkspaceState,
    getPrefs,
    savePrefs,
    close: () => {
      try {
        db.close()
      } catch {
        // ignore double-close
      }
    }
  }
}

let sharedStore: DesktopStore | null = null

export function getSharedDesktopStore(): DesktopStore {
  if (!sharedStore) {
    sharedStore = createDesktopStore()
  }
  return sharedStore
}
