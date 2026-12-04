// Firm reason: 6 (SQLite-backed Electron desktop persistence using Node 24 node:sqlite — avoids Windows JSON EPERM races).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import {
  DEFAULT_QWEN4_VIEWER_PREFS,
  QWEN4_FOCUS_IDS,
  type Qwen4FocusId,
  type Qwen4ViewerAccent
} from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import type { WindowState } from "./windows/window-state.ts"

export type DesktopPanelTab = "files" | "review" | "terminal" | "context"
export type LocalModelReasoningEffort = "low" | "medium" | "high"
export type DesktopColorThemePref =
  | "institute-noir"
  | "dark"
  | "dark-midnight"
  | "dark-high-contrast"
  | "dark-colorblind"
  | "light"
  | "light-high-contrast"
  | "light-colorblind"

export interface DesktopSecretCipher {
  readonly isEncryptionAvailable: () => boolean
  readonly encryptString: (plainText: string) => Buffer
  readonly decryptString: (encrypted: Buffer) => string
}

export interface DesktopPrefs {
  readonly selectedModel: string
  readonly colorTheme: DesktopColorThemePref
  readonly panelOpen: boolean
  readonly activePanelTab: DesktopPanelTab
  readonly panelWidth: number
  readonly notificationsEnabled: boolean
  readonly preferredEditor: string
  readonly fontSize: number
  readonly localModelVariantId: string
  readonly localModelContextTokens: number
  readonly localModelQwen4VariantId: string
  readonly localModelQwen4ContextTokens: number
  readonly localModelReasoningEffort: LocalModelReasoningEffort
  readonly localModelPrewarm: boolean
  readonly localModelDsparkEnabled: boolean
  readonly localModelQwen4MtpEnabled: boolean
  readonly localModelQwen4VisionEnabled: boolean
  readonly localOnlyMode: boolean
  readonly ergoEndpointUrl: string
  readonly claudeDelegateEnabled: boolean
  readonly claudeDelegateBinaryPath: string
  readonly claudeDelegateAuthMode: "local_cli" | "api_key"
  readonly claudeDelegateModel: string
  readonly claudeDelegatePermissionMode: "default" | "acceptEdits" | "plan"
  readonly claudeDelegateMaxBudgetUsd: number
  readonly claudeDelegateWorktreeByDefault: boolean
  readonly antigravityDelegateEnabled: boolean
  readonly antigravityDelegateBinaryPath: string
  readonly antigravityDelegateAuthMode: "oauth_personal" | "oauth_business" | "vertex_adc" | "api_key"
  readonly antigravityDelegateProfileMode: "shared" | "isolated"
  readonly antigravityDelegateModel: string
  readonly antigravityDelegateEffort: "low" | "medium" | "high" | "xhigh" | "max" | ""
  readonly antigravityDelegateExecutionMode: "default" | "accept-edits" | "auto" | "plan"
  readonly antigravityDelegateEnableSandbox: boolean
  readonly antigravityDelegateGcpProject: string
  readonly antigravityDelegateGcpLocation: string
  readonly antigravityDelegateShareMcpServers: boolean
  readonly antigravityDelegateWorktreeByDefault: boolean
  readonly antigravityDelegateAutoResumeAfterUsageLimit: boolean
  readonly antigravityDelegateDisableTelemetry: boolean
  readonly qwen4ViewerAccent?: Qwen4ViewerAccent | undefined
  readonly qwen4ViewerDefaultFocus?: Qwen4FocusId | undefined
  readonly qwen4ViewerWidthPx?: number | undefined
}

export const DEFAULT_DESKTOP_PREFS: DesktopPrefs = {
  selectedModel: "google/gemini-4-neon",
  colorTheme: "institute-noir",
  panelOpen: false,
  activePanelTab: "review",
  panelWidth: 440,
  notificationsEnabled: true,
  preferredEditor: "cursor",
  fontSize: 13,
  localModelVariantId: "",
  localModelContextTokens: 0,
  localModelQwen4VariantId: "",
  localModelQwen4ContextTokens: 0,
  localModelReasoningEffort: "medium",
  localModelPrewarm: true,
  localModelDsparkEnabled: true,
  localModelQwen4MtpEnabled: true,
  localModelQwen4VisionEnabled: true,
  localOnlyMode: false,
  ergoEndpointUrl: "",
  claudeDelegateEnabled: false,
  claudeDelegateBinaryPath: "",
  claudeDelegateAuthMode: "local_cli",
  claudeDelegateModel: "",
  claudeDelegatePermissionMode: "default",
  claudeDelegateMaxBudgetUsd: 5,
  claudeDelegateWorktreeByDefault: false,
  antigravityDelegateEnabled: false,
  antigravityDelegateBinaryPath: "",
  antigravityDelegateAuthMode: "oauth_personal",
  antigravityDelegateProfileMode: "shared",
  antigravityDelegateModel: "",
  antigravityDelegateEffort: "",
  antigravityDelegateExecutionMode: "auto",
  antigravityDelegateEnableSandbox: true,
  antigravityDelegateGcpProject: "",
  antigravityDelegateGcpLocation: "global",
  antigravityDelegateShareMcpServers: true,
  antigravityDelegateWorktreeByDefault: false,
  antigravityDelegateAutoResumeAfterUsageLimit: false,
  antigravityDelegateDisableTelemetry: true,
  qwen4ViewerAccent: DEFAULT_QWEN4_VIEWER_PREFS.accentMode,
  qwen4ViewerDefaultFocus: DEFAULT_QWEN4_VIEWER_PREFS.defaultFocus,
  qwen4ViewerWidthPx: DEFAULT_QWEN4_VIEWER_PREFS.widthPx
}

export interface PersistedThemeSnapshot {
  readonly id: string
  readonly isDark: boolean
  readonly backgroundColor: string
  readonly symbolColor: string
}

export interface DesktopStore {
  readonly dbPath: string
  readonly getWindowState: () => WindowState | null
  readonly saveWindowState: (state: WindowState) => void
  readonly getWorkspaceState: () => { readonly cwd: string; readonly recentCwds: ReadonlyArray<string> }
  readonly saveWorkspaceState: (cwd: string, recentCwds: ReadonlyArray<string>) => ReadonlyArray<string>
  readonly getPrefs: () => DesktopPrefs
  readonly savePrefs: (patch: Partial<DesktopPrefs>) => DesktopPrefs
  readonly getThemeSnapshot?: () => PersistedThemeSnapshot | null
  readonly saveThemeSnapshot?: (snapshot: PersistedThemeSnapshot) => void
  readonly getSecret: (key: string, cipher?: DesktopSecretCipher) => string | null
  readonly setSecret: (key: string, value: string, cipher?: DesktopSecretCipher) => void
  readonly deleteSecret: (key: string) => void
  readonly hasSecret: (key: string) => boolean
  readonly close: () => void
}

const VALID_TABS = new Set<DesktopPanelTab>(["files", "review", "terminal", "context"])
const VALID_REASONING_EFFORTS = new Set<LocalModelReasoningEffort>(["low", "medium", "high"])
const VALID_COLOR_THEMES = new Set<DesktopColorThemePref>([
  "institute-noir",
  "dark",
  "dark-midnight",
  "dark-high-contrast",
  "dark-colorblind",
  "light",
  "light-high-contrast",
  "light-colorblind"
])

function normalizeLocalModelContextTokens(raw: unknown, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback
  const rounded = Math.round(raw)
  if (rounded <= 0) return 0
  return Math.max(4096, Math.min(65536, rounded))
}

function normalizeQwen4ModelContextTokens(raw: unknown, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback
  const rounded = Math.round(raw)
  if (rounded <= 0) return 0
  return Math.max(4096, Math.min(1_048_576, rounded))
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
    const localModelQwen4VariantId =
      typeof raw["localModelQwen4VariantId"] === "string"
        ? raw["localModelQwen4VariantId"].trim()
        : DEFAULT_DESKTOP_PREFS.localModelQwen4VariantId
    const localModelQwen4ContextTokens = normalizeQwen4ModelContextTokens(
      raw["localModelQwen4ContextTokens"],
      DEFAULT_DESKTOP_PREFS.localModelQwen4ContextTokens
    )
    const localModelReasoningEffort =
      typeof raw["localModelReasoningEffort"] === "string" &&
      VALID_REASONING_EFFORTS.has(raw["localModelReasoningEffort"] as LocalModelReasoningEffort)
        ? (raw["localModelReasoningEffort"] as LocalModelReasoningEffort)
        : DEFAULT_DESKTOP_PREFS.localModelReasoningEffort
    const colorTheme =
      typeof raw["colorTheme"] === "string" &&
      VALID_COLOR_THEMES.has(raw["colorTheme"] as DesktopColorThemePref)
        ? (raw["colorTheme"] as DesktopColorThemePref)
        : DEFAULT_DESKTOP_PREFS.colorTheme
    return {
      selectedModel: model,
      colorTheme,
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
      localModelQwen4VariantId,
      localModelQwen4ContextTokens,
      localModelReasoningEffort,
      localModelPrewarm:
        typeof raw["localModelPrewarm"] === "boolean"
          ? raw["localModelPrewarm"]
          : DEFAULT_DESKTOP_PREFS.localModelPrewarm,
      localModelDsparkEnabled:
        typeof raw["localModelDsparkEnabled"] === "boolean"
          ? raw["localModelDsparkEnabled"]
          : DEFAULT_DESKTOP_PREFS.localModelDsparkEnabled,
      localModelQwen4MtpEnabled:
        typeof raw["localModelQwen4MtpEnabled"] === "boolean"
          ? raw["localModelQwen4MtpEnabled"]
          : DEFAULT_DESKTOP_PREFS.localModelQwen4MtpEnabled,
      localModelQwen4VisionEnabled:
        typeof raw["localModelQwen4VisionEnabled"] === "boolean"
          ? raw["localModelQwen4VisionEnabled"]
          : DEFAULT_DESKTOP_PREFS.localModelQwen4VisionEnabled,
      localOnlyMode:
        typeof raw["localOnlyMode"] === "boolean"
          ? raw["localOnlyMode"]
          : DEFAULT_DESKTOP_PREFS.localOnlyMode,
      ergoEndpointUrl:
        typeof raw["ergoEndpointUrl"] === "string"
          ? raw["ergoEndpointUrl"].trim()
          : DEFAULT_DESKTOP_PREFS.ergoEndpointUrl,
      claudeDelegateEnabled:
        typeof raw["claudeDelegateEnabled"] === "boolean"
          ? raw["claudeDelegateEnabled"]
          : DEFAULT_DESKTOP_PREFS.claudeDelegateEnabled,
      claudeDelegateBinaryPath:
        typeof raw["claudeDelegateBinaryPath"] === "string"
          ? raw["claudeDelegateBinaryPath"].trim()
          : DEFAULT_DESKTOP_PREFS.claudeDelegateBinaryPath,
      claudeDelegateAuthMode:
        raw["claudeDelegateAuthMode"] === "api_key" ? "api_key" : "local_cli",
      claudeDelegateModel:
        typeof raw["claudeDelegateModel"] === "string"
          ? raw["claudeDelegateModel"].trim()
          : DEFAULT_DESKTOP_PREFS.claudeDelegateModel,
      claudeDelegatePermissionMode:
        raw["claudeDelegatePermissionMode"] === "acceptEdits" ||
        raw["claudeDelegatePermissionMode"] === "plan"
          ? raw["claudeDelegatePermissionMode"]
          : "default",
      claudeDelegateMaxBudgetUsd: (() => {
        const n = Number(raw["claudeDelegateMaxBudgetUsd"])
        return Number.isFinite(n) && n > 0
          ? Math.max(0.1, Math.min(500, Math.round(n * 100) / 100))
          : DEFAULT_DESKTOP_PREFS.claudeDelegateMaxBudgetUsd
      })(),
      claudeDelegateWorktreeByDefault:
        typeof raw["claudeDelegateWorktreeByDefault"] === "boolean"
          ? raw["claudeDelegateWorktreeByDefault"]
          : DEFAULT_DESKTOP_PREFS.claudeDelegateWorktreeByDefault,
      antigravityDelegateEnabled:
        typeof raw["antigravityDelegateEnabled"] === "boolean"
          ? raw["antigravityDelegateEnabled"]
          : DEFAULT_DESKTOP_PREFS.antigravityDelegateEnabled,
      antigravityDelegateBinaryPath:
        typeof raw["antigravityDelegateBinaryPath"] === "string"
          ? raw["antigravityDelegateBinaryPath"].trim()
          : DEFAULT_DESKTOP_PREFS.antigravityDelegateBinaryPath,
      antigravityDelegateAuthMode:
        raw["antigravityDelegateAuthMode"] === "oauth_business" ||
        raw["antigravityDelegateAuthMode"] === "vertex_adc" ||
        raw["antigravityDelegateAuthMode"] === "api_key"
          ? raw["antigravityDelegateAuthMode"]
          : "oauth_personal",
      antigravityDelegateProfileMode:
        raw["antigravityDelegateProfileMode"] === "isolated" ? "isolated" : "shared",
      antigravityDelegateModel:
        typeof raw["antigravityDelegateModel"] === "string"
          ? raw["antigravityDelegateModel"].trim()
          : DEFAULT_DESKTOP_PREFS.antigravityDelegateModel,
      antigravityDelegateEffort:
        raw["antigravityDelegateEffort"] === "low" ||
        raw["antigravityDelegateEffort"] === "medium" ||
        raw["antigravityDelegateEffort"] === "high" ||
        raw["antigravityDelegateEffort"] === "xhigh" ||
        raw["antigravityDelegateEffort"] === "max" ||
        raw["antigravityDelegateEffort"] === ""
          ? raw["antigravityDelegateEffort"]
          : DEFAULT_DESKTOP_PREFS.antigravityDelegateEffort,
      antigravityDelegateExecutionMode:
        raw["antigravityDelegateExecutionMode"] === "default" ||
        raw["antigravityDelegateExecutionMode"] === "accept-edits" ||
        raw["antigravityDelegateExecutionMode"] === "auto" ||
        raw["antigravityDelegateExecutionMode"] === "plan"
          ? raw["antigravityDelegateExecutionMode"]
          : DEFAULT_DESKTOP_PREFS.antigravityDelegateExecutionMode,
      antigravityDelegateEnableSandbox:
        typeof raw["antigravityDelegateEnableSandbox"] === "boolean"
          ? raw["antigravityDelegateEnableSandbox"]
          : DEFAULT_DESKTOP_PREFS.antigravityDelegateEnableSandbox,
      antigravityDelegateGcpProject:
        typeof raw["antigravityDelegateGcpProject"] === "string"
          ? raw["antigravityDelegateGcpProject"].trim()
          : DEFAULT_DESKTOP_PREFS.antigravityDelegateGcpProject,
      antigravityDelegateGcpLocation:
        typeof raw["antigravityDelegateGcpLocation"] === "string" &&
        raw["antigravityDelegateGcpLocation"].trim().length > 0
          ? raw["antigravityDelegateGcpLocation"].trim()
          : DEFAULT_DESKTOP_PREFS.antigravityDelegateGcpLocation,
      antigravityDelegateShareMcpServers:
        typeof raw["antigravityDelegateShareMcpServers"] === "boolean"
          ? raw["antigravityDelegateShareMcpServers"]
          : DEFAULT_DESKTOP_PREFS.antigravityDelegateShareMcpServers,
      antigravityDelegateWorktreeByDefault:
        typeof raw["antigravityDelegateWorktreeByDefault"] === "boolean"
          ? raw["antigravityDelegateWorktreeByDefault"]
          : DEFAULT_DESKTOP_PREFS.antigravityDelegateWorktreeByDefault,
      antigravityDelegateAutoResumeAfterUsageLimit:
        typeof raw["antigravityDelegateAutoResumeAfterUsageLimit"] === "boolean"
          ? raw["antigravityDelegateAutoResumeAfterUsageLimit"]
          : DEFAULT_DESKTOP_PREFS.antigravityDelegateAutoResumeAfterUsageLimit,
      antigravityDelegateDisableTelemetry:
        typeof raw["antigravityDelegateDisableTelemetry"] === "boolean"
          ? raw["antigravityDelegateDisableTelemetry"]
          : DEFAULT_DESKTOP_PREFS.antigravityDelegateDisableTelemetry,
      qwen4ViewerAccent:
        raw["qwen4ViewerAccent"] === "monochrome" ? "monochrome" : "cyan",
      qwen4ViewerDefaultFocus:
        typeof raw["qwen4ViewerDefaultFocus"] === "string" &&
        (QWEN4_FOCUS_IDS as ReadonlyArray<string>).includes(raw["qwen4ViewerDefaultFocus"])
          ? (raw["qwen4ViewerDefaultFocus"] as Qwen4FocusId)
          : DEFAULT_QWEN4_VIEWER_PREFS.defaultFocus,
      qwen4ViewerWidthPx: (() => {
        const w = Number(raw["qwen4ViewerWidthPx"])
        return Number.isFinite(w)
          ? Math.max(380, Math.min(920, Math.round(w)))
          : DEFAULT_QWEN4_VIEWER_PREFS.widthPx
      })()
    }
  }

  const savePrefs = (patch: Partial<DesktopPrefs>): DesktopPrefs => {
    const prev = getPrefs()
    const next: DesktopPrefs = {
      selectedModel:
        typeof patch.selectedModel === "string" && patch.selectedModel.trim().length > 0
          ? patch.selectedModel.trim()
          : prev.selectedModel,
      colorTheme:
        typeof patch.colorTheme === "string" &&
        VALID_COLOR_THEMES.has(patch.colorTheme as DesktopColorThemePref)
          ? (patch.colorTheme as DesktopColorThemePref)
          : prev.colorTheme,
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
      localModelQwen4VariantId:
        typeof patch.localModelQwen4VariantId === "string"
          ? patch.localModelQwen4VariantId.trim()
          : prev.localModelQwen4VariantId,
      localModelQwen4ContextTokens:
        patch.localModelQwen4ContextTokens !== undefined
          ? normalizeQwen4ModelContextTokens(
              patch.localModelQwen4ContextTokens,
              prev.localModelQwen4ContextTokens
            )
          : prev.localModelQwen4ContextTokens,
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
      localModelQwen4MtpEnabled:
        typeof patch.localModelQwen4MtpEnabled === "boolean"
          ? patch.localModelQwen4MtpEnabled
          : prev.localModelQwen4MtpEnabled,
      localModelQwen4VisionEnabled:
        typeof patch.localModelQwen4VisionEnabled === "boolean"
          ? patch.localModelQwen4VisionEnabled
          : prev.localModelQwen4VisionEnabled,
      localOnlyMode:
        typeof patch.localOnlyMode === "boolean"
          ? patch.localOnlyMode
          : prev.localOnlyMode,
      ergoEndpointUrl:
        typeof patch.ergoEndpointUrl === "string"
          ? patch.ergoEndpointUrl.trim()
          : prev.ergoEndpointUrl,
      claudeDelegateEnabled:
        typeof patch.claudeDelegateEnabled === "boolean"
          ? patch.claudeDelegateEnabled
          : prev.claudeDelegateEnabled,
      claudeDelegateBinaryPath:
        typeof patch.claudeDelegateBinaryPath === "string"
          ? patch.claudeDelegateBinaryPath.trim()
          : prev.claudeDelegateBinaryPath,
      claudeDelegateAuthMode:
        patch.claudeDelegateAuthMode === "api_key" || patch.claudeDelegateAuthMode === "local_cli"
          ? patch.claudeDelegateAuthMode
          : prev.claudeDelegateAuthMode,
      claudeDelegateModel:
        typeof patch.claudeDelegateModel === "string"
          ? patch.claudeDelegateModel.trim()
          : prev.claudeDelegateModel,
      claudeDelegatePermissionMode:
        patch.claudeDelegatePermissionMode === "default" ||
        patch.claudeDelegatePermissionMode === "acceptEdits" ||
        patch.claudeDelegatePermissionMode === "plan"
          ? patch.claudeDelegatePermissionMode
          : prev.claudeDelegatePermissionMode,
      claudeDelegateMaxBudgetUsd:
        typeof patch.claudeDelegateMaxBudgetUsd === "number" &&
        Number.isFinite(patch.claudeDelegateMaxBudgetUsd) &&
        patch.claudeDelegateMaxBudgetUsd > 0
          ? Math.max(0.1, Math.min(500, Math.round(patch.claudeDelegateMaxBudgetUsd * 100) / 100))
          : prev.claudeDelegateMaxBudgetUsd,
      claudeDelegateWorktreeByDefault:
        typeof patch.claudeDelegateWorktreeByDefault === "boolean"
          ? patch.claudeDelegateWorktreeByDefault
          : prev.claudeDelegateWorktreeByDefault,
      antigravityDelegateEnabled:
        typeof patch.antigravityDelegateEnabled === "boolean"
          ? patch.antigravityDelegateEnabled
          : prev.antigravityDelegateEnabled,
      antigravityDelegateBinaryPath:
        typeof patch.antigravityDelegateBinaryPath === "string"
          ? patch.antigravityDelegateBinaryPath.trim()
          : prev.antigravityDelegateBinaryPath,
      antigravityDelegateAuthMode:
        patch.antigravityDelegateAuthMode === "oauth_personal" ||
        patch.antigravityDelegateAuthMode === "oauth_business" ||
        patch.antigravityDelegateAuthMode === "vertex_adc" ||
        patch.antigravityDelegateAuthMode === "api_key"
          ? patch.antigravityDelegateAuthMode
          : prev.antigravityDelegateAuthMode,
      antigravityDelegateProfileMode:
        patch.antigravityDelegateProfileMode === "shared" ||
        patch.antigravityDelegateProfileMode === "isolated"
          ? patch.antigravityDelegateProfileMode
          : prev.antigravityDelegateProfileMode,
      antigravityDelegateModel:
        typeof patch.antigravityDelegateModel === "string"
          ? patch.antigravityDelegateModel.trim()
          : prev.antigravityDelegateModel,
      antigravityDelegateEffort:
        patch.antigravityDelegateEffort === "low" ||
        patch.antigravityDelegateEffort === "medium" ||
        patch.antigravityDelegateEffort === "high" ||
        patch.antigravityDelegateEffort === "xhigh" ||
        patch.antigravityDelegateEffort === "max" ||
        patch.antigravityDelegateEffort === ""
          ? patch.antigravityDelegateEffort
          : prev.antigravityDelegateEffort,
      antigravityDelegateExecutionMode:
        patch.antigravityDelegateExecutionMode === "default" ||
        patch.antigravityDelegateExecutionMode === "accept-edits" ||
        patch.antigravityDelegateExecutionMode === "auto" ||
        patch.antigravityDelegateExecutionMode === "plan"
          ? patch.antigravityDelegateExecutionMode
          : prev.antigravityDelegateExecutionMode,
      antigravityDelegateEnableSandbox:
        typeof patch.antigravityDelegateEnableSandbox === "boolean"
          ? patch.antigravityDelegateEnableSandbox
          : prev.antigravityDelegateEnableSandbox,
      antigravityDelegateGcpProject:
        typeof patch.antigravityDelegateGcpProject === "string"
          ? patch.antigravityDelegateGcpProject.trim()
          : prev.antigravityDelegateGcpProject,
      antigravityDelegateGcpLocation:
        typeof patch.antigravityDelegateGcpLocation === "string" &&
        patch.antigravityDelegateGcpLocation.trim().length > 0
          ? patch.antigravityDelegateGcpLocation.trim()
          : prev.antigravityDelegateGcpLocation,
      antigravityDelegateShareMcpServers:
        typeof patch.antigravityDelegateShareMcpServers === "boolean"
          ? patch.antigravityDelegateShareMcpServers
          : prev.antigravityDelegateShareMcpServers,
      antigravityDelegateWorktreeByDefault:
        typeof patch.antigravityDelegateWorktreeByDefault === "boolean"
          ? patch.antigravityDelegateWorktreeByDefault
          : prev.antigravityDelegateWorktreeByDefault,
      antigravityDelegateAutoResumeAfterUsageLimit:
        typeof patch.antigravityDelegateAutoResumeAfterUsageLimit === "boolean"
          ? patch.antigravityDelegateAutoResumeAfterUsageLimit
          : prev.antigravityDelegateAutoResumeAfterUsageLimit,
      antigravityDelegateDisableTelemetry:
        typeof patch.antigravityDelegateDisableTelemetry === "boolean"
          ? patch.antigravityDelegateDisableTelemetry
          : prev.antigravityDelegateDisableTelemetry,
      qwen4ViewerAccent:
        patch.qwen4ViewerAccent === "cyan" || patch.qwen4ViewerAccent === "monochrome"
          ? patch.qwen4ViewerAccent
          : (prev.qwen4ViewerAccent ?? DEFAULT_QWEN4_VIEWER_PREFS.accentMode),
      qwen4ViewerDefaultFocus:
        typeof patch.qwen4ViewerDefaultFocus === "string" &&
        (QWEN4_FOCUS_IDS as ReadonlyArray<string>).includes(patch.qwen4ViewerDefaultFocus)
          ? patch.qwen4ViewerDefaultFocus
          : (prev.qwen4ViewerDefaultFocus ?? DEFAULT_QWEN4_VIEWER_PREFS.defaultFocus),
      qwen4ViewerWidthPx:
        typeof patch.qwen4ViewerWidthPx === "number" && Number.isFinite(patch.qwen4ViewerWidthPx)
          ? Math.max(380, Math.min(920, Math.round(patch.qwen4ViewerWidthPx)))
          : (prev.qwen4ViewerWidthPx ?? DEFAULT_QWEN4_VIEWER_PREFS.widthPx)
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

  const getThemeSnapshot = (): PersistedThemeSnapshot | null => {
    const raw = getJson<Record<string, unknown>>("theme.snapshot")
    if (!raw) return null
    if (
      typeof raw["id"] !== "string" ||
      typeof raw["isDark"] !== "boolean" ||
      typeof raw["backgroundColor"] !== "string" ||
      typeof raw["symbolColor"] !== "string"
    ) {
      return null
    }
    return {
      id: raw["id"],
      isDark: raw["isDark"],
      backgroundColor: raw["backgroundColor"],
      symbolColor: raw["symbolColor"]
    }
  }

  const saveThemeSnapshot = (snapshot: PersistedThemeSnapshot): void => {
    setJson("theme.snapshot", snapshot)
  }

  return {
    dbPath,
    getWindowState,
    saveWindowState,
    getWorkspaceState,
    saveWorkspaceState,
    getPrefs,
    savePrefs,
    getThemeSnapshot,
    saveThemeSnapshot,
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
