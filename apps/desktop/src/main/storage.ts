// Firm reason: 6 (SQLite-backed Electron desktop persistence using Node 24 node:sqlite — avoids Windows JSON EPERM races).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import type {
  InferenceViewerAccent,
  InferenceViewerMode,
  InferenceViewerPrefs,
  InferenceViewerTier
} from "../shared/ipc.ts"
import type { WindowState } from "./windows/window-state.ts"

export type DesktopPanelTab = "files" | "review" | "terminal" | "context"
export type LocalModelReasoningEffort = "low" | "medium" | "high"
export type {
  InferenceViewerAccent,
  InferenceViewerMode,
  InferenceViewerPrefs,
  InferenceViewerTier
}

export interface DesktopSecretCipher {
  readonly isEncryptionAvailable: () => boolean
  readonly encryptString: (plainText: string) => Buffer
  readonly decryptString: (encrypted: Buffer) => string
}

export interface DesktopPrefs {
  readonly selectedModel: string
  readonly panelOpen: boolean
  readonly activePanelTab: DesktopPanelTab
  readonly panelWidth: number
  readonly notificationsEnabled: boolean
  readonly preferredEditor: string
  readonly fontSize: number
  readonly localModelVariantId: string
  readonly localModelContextTokens: number
  readonly localModelReasoningEffort: LocalModelReasoningEffort
  readonly localModelPrewarm: boolean
  readonly localModelDsparkEnabled: boolean
  readonly localOnlyMode: boolean
  readonly ergoEndpointUrl: string
  readonly inferenceViewerMode: InferenceViewerMode
  readonly inferenceViewerWidthPx: number
  readonly inferenceViewerAccent: InferenceViewerAccent
  readonly inferenceViewerDefaultTier: InferenceViewerTier
}

export const DEFAULT_DESKTOP_PREFS: DesktopPrefs = {
  selectedModel: "google/gemini-4-neon",
  panelOpen: false,
  activePanelTab: "review",
  panelWidth: 440,
  notificationsEnabled: true,
  preferredEditor: "cursor",
  fontSize: 13,
  localModelVariantId: "",
  localModelContextTokens: 0,
  localModelReasoningEffort: "medium",
  localModelPrewarm: true,
  localModelDsparkEnabled: true,
  localOnlyMode: false,
  ergoEndpointUrl: "",
  inferenceViewerMode: "manual",
  inferenceViewerWidthPx: 460,
  inferenceViewerAccent: "cyan",
  inferenceViewerDefaultTier: 1
}

export function extractInferenceViewerPrefs(prefs: DesktopPrefs): InferenceViewerPrefs {
  return {
    mode: prefs.inferenceViewerMode,
    widthPx: prefs.inferenceViewerWidthPx,
    accentMode: prefs.inferenceViewerAccent,
    defaultTier: prefs.inferenceViewerDefaultTier
  }
}

export interface DesktopStore {
  readonly dbPath: string
  readonly getWindowState: () => WindowState | null
  readonly saveWindowState: (state: WindowState) => void
  readonly getWorkspaceState: () => { readonly cwd: string; readonly recentCwds: ReadonlyArray<string> }
  readonly saveWorkspaceState: (cwd: string, recentCwds: ReadonlyArray<string>) => ReadonlyArray<string>
  readonly getPrefs: () => DesktopPrefs
  readonly savePrefs: (patch: Partial<DesktopPrefs>) => DesktopPrefs
  readonly getSecret: (key: string, cipher?: DesktopSecretCipher) => string | null
  readonly setSecret: (key: string, value: string, cipher?: DesktopSecretCipher) => void
  readonly deleteSecret: (key: string) => void
  readonly hasSecret: (key: string) => boolean
  readonly close: () => void
}

const VALID_TABS = new Set<DesktopPanelTab>(["files", "review", "terminal", "context"])
const VALID_REASONING_EFFORTS = new Set<LocalModelReasoningEffort>(["low", "medium", "high"])
const VALID_INFERENCE_VIEWER_MODES = new Set<InferenceViewerMode>([
  "manual",
  "auto_on_stream",
  "off"
])
const VALID_INFERENCE_VIEWER_ACCENTS = new Set<InferenceViewerAccent>(["mono", "cyan"])

function normalizeInferenceViewerWidthPx(raw: unknown, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback
  return Math.max(340, Math.min(900, Math.round(raw)))
}

function normalizeInferenceViewerTier(
  raw: unknown,
  fallback: InferenceViewerTier
): InferenceViewerTier {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback
  const clamped = Math.max(1, Math.min(5, Math.round(raw)))
  return clamped as InferenceViewerTier
}

function normalizeLocalModelContextTokens(raw: unknown, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback
  const rounded = Math.round(raw)
  if (rounded <= 0) return 0
  return Math.max(4096, Math.min(65536, rounded))
}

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
  const deleteKvStmt = db.prepare("DELETE FROM kv WHERE key = ?")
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
    const localModelVariantId =
      typeof raw["localModelVariantId"] === "string"
        ? raw["localModelVariantId"].trim()
        : DEFAULT_DESKTOP_PREFS.localModelVariantId
    const localModelContextTokens = normalizeLocalModelContextTokens(
      raw["localModelContextTokens"],
      DEFAULT_DESKTOP_PREFS.localModelContextTokens
    )
    const localModelReasoningEffort =
      typeof raw["localModelReasoningEffort"] === "string" &&
      VALID_REASONING_EFFORTS.has(raw["localModelReasoningEffort"] as LocalModelReasoningEffort)
        ? (raw["localModelReasoningEffort"] as LocalModelReasoningEffort)
        : DEFAULT_DESKTOP_PREFS.localModelReasoningEffort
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
      fontSize,
      localModelVariantId,
      localModelContextTokens,
      localModelReasoningEffort,
      localModelPrewarm:
        typeof raw["localModelPrewarm"] === "boolean"
          ? raw["localModelPrewarm"]
          : DEFAULT_DESKTOP_PREFS.localModelPrewarm,
      localModelDsparkEnabled:
        typeof raw["localModelDsparkEnabled"] === "boolean"
          ? raw["localModelDsparkEnabled"]
          : DEFAULT_DESKTOP_PREFS.localModelDsparkEnabled,
      localOnlyMode:
        typeof raw["localOnlyMode"] === "boolean"
          ? raw["localOnlyMode"]
          : DEFAULT_DESKTOP_PREFS.localOnlyMode,
      ergoEndpointUrl:
        typeof raw["ergoEndpointUrl"] === "string"
          ? raw["ergoEndpointUrl"].trim()
          : DEFAULT_DESKTOP_PREFS.ergoEndpointUrl,
      inferenceViewerMode:
        typeof raw["inferenceViewerMode"] === "string" &&
        VALID_INFERENCE_VIEWER_MODES.has(raw["inferenceViewerMode"] as InferenceViewerMode)
          ? (raw["inferenceViewerMode"] as InferenceViewerMode)
          : DEFAULT_DESKTOP_PREFS.inferenceViewerMode,
      inferenceViewerWidthPx: normalizeInferenceViewerWidthPx(
        raw["inferenceViewerWidthPx"],
        DEFAULT_DESKTOP_PREFS.inferenceViewerWidthPx
      ),
      inferenceViewerAccent:
        typeof raw["inferenceViewerAccent"] === "string" &&
        VALID_INFERENCE_VIEWER_ACCENTS.has(raw["inferenceViewerAccent"] as InferenceViewerAccent)
          ? (raw["inferenceViewerAccent"] as InferenceViewerAccent)
          : DEFAULT_DESKTOP_PREFS.inferenceViewerAccent,
      inferenceViewerDefaultTier: normalizeInferenceViewerTier(
        raw["inferenceViewerDefaultTier"],
        DEFAULT_DESKTOP_PREFS.inferenceViewerDefaultTier
      )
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
          : prev.fontSize,
      localModelVariantId:
        typeof patch.localModelVariantId === "string"
          ? patch.localModelVariantId.trim()
          : prev.localModelVariantId,
      localModelContextTokens:
        patch.localModelContextTokens !== undefined
          ? normalizeLocalModelContextTokens(
              patch.localModelContextTokens,
              prev.localModelContextTokens
            )
          : prev.localModelContextTokens,
      localModelReasoningEffort:
        patch.localModelReasoningEffort && VALID_REASONING_EFFORTS.has(patch.localModelReasoningEffort)
          ? patch.localModelReasoningEffort
          : prev.localModelReasoningEffort,
      localModelPrewarm:
        typeof patch.localModelPrewarm === "boolean"
          ? patch.localModelPrewarm
          : prev.localModelPrewarm,
      localModelDsparkEnabled:
        typeof patch.localModelDsparkEnabled === "boolean"
          ? patch.localModelDsparkEnabled
          : prev.localModelDsparkEnabled,
      localOnlyMode:
        typeof patch.localOnlyMode === "boolean"
          ? patch.localOnlyMode
          : prev.localOnlyMode,
      ergoEndpointUrl:
        typeof patch.ergoEndpointUrl === "string"
          ? patch.ergoEndpointUrl.trim()
          : prev.ergoEndpointUrl,
      inferenceViewerMode:
        patch.inferenceViewerMode && VALID_INFERENCE_VIEWER_MODES.has(patch.inferenceViewerMode)
          ? patch.inferenceViewerMode
          : prev.inferenceViewerMode,
      inferenceViewerWidthPx:
        patch.inferenceViewerWidthPx !== undefined
          ? normalizeInferenceViewerWidthPx(
              patch.inferenceViewerWidthPx,
              prev.inferenceViewerWidthPx
            )
          : prev.inferenceViewerWidthPx,
      inferenceViewerAccent:
        patch.inferenceViewerAccent &&
        VALID_INFERENCE_VIEWER_ACCENTS.has(patch.inferenceViewerAccent)
          ? patch.inferenceViewerAccent
          : prev.inferenceViewerAccent,
      inferenceViewerDefaultTier:
        patch.inferenceViewerDefaultTier !== undefined
          ? normalizeInferenceViewerTier(
              patch.inferenceViewerDefaultTier,
              prev.inferenceViewerDefaultTier
            )
          : prev.inferenceViewerDefaultTier
    }
    setJson("desktop.prefs", next)
    return next
  }

  const secretKey = (key: string): string => `secret.${key.trim()}`

  const setSecret = (key: string, value: string, cipher?: DesktopSecretCipher): void => {
    const cleanKey = key.trim()
    if (!cleanKey) return
    const useEncrypted = Boolean(cipher && cipher.isEncryptionAvailable())
    const payload = useEncrypted
      ? cipher!.encryptString(value).toString("base64")
      : Buffer.from(value, "utf8").toString("base64")
    setJson(secretKey(cleanKey), {
      v: 1,
      mode: useEncrypted ? "encrypted" : "plain",
      payload
    })
  }

  const getSecret = (key: string, cipher?: DesktopSecretCipher): string | null => {
    const cleanKey = key.trim()
    if (!cleanKey) return null
    const envelope = getJson<{ readonly mode?: unknown; readonly payload?: unknown }>(
      secretKey(cleanKey)
    )
    if (!envelope || typeof envelope.payload !== "string" || envelope.payload.length === 0) {
      return null
    }
    try {
      const raw = Buffer.from(envelope.payload, "base64")
      if (envelope.mode === "encrypted") {
        if (!cipher || !cipher.isEncryptionAvailable()) return null
        return cipher.decryptString(raw)
      }
      if (envelope.mode === "plain") {
        return raw.toString("utf8")
      }
      return null
    } catch {
      return null
    }
  }

  const deleteSecret = (key: string): void => {
    const cleanKey = key.trim()
    if (!cleanKey) return
    try {
      deleteKvStmt.run(secretKey(cleanKey))
    } catch {
      // ignore transient delete errors
    }
  }

  const hasSecret = (key: string): boolean => {
    const cleanKey = key.trim()
    if (!cleanKey) return false
    const envelope = getJson<{ readonly payload?: unknown }>(secretKey(cleanKey))
    return Boolean(envelope && typeof envelope.payload === "string" && envelope.payload.length > 0)
  }

  return {
    dbPath,
    getWindowState,
    saveWindowState,
    getWorkspaceState,
    saveWorkspaceState,
    getPrefs,
    savePrefs,
    getSecret,
    setSecret,
    deleteSecret,
    hasSecret,
    close: () => {
      try {
        db.close()
      } catch {
        // ignore double-close
      }
    }
  }
}

export function createDesktopSecretStorage(
  store: DesktopStore,
  key: string,
  cipher?: DesktopSecretCipher
): {
  readonly save: (token: string) => Promise<void>
  readonly load: () => Promise<string | null>
  readonly clear: () => Promise<void>
} {
  return {
    save: async (token: string) => {
      store.setSecret(key, token, cipher)
    },
    load: async () => store.getSecret(key, cipher),
    clear: async () => {
      store.deleteSecret(key)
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
