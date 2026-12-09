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
import {
  CANONICAL_AGENT_Q_MODEL_ID,
  type QSecretEgressPolicy,
  type QSplitFailoverPolicy
} from "@openagentsinc/shared/agent-q-routing.ts"
import {
  openAgentsModeToRuntimeTrack,
  runtimeTrackToOpenAgentsMode,
  type OpenAgentsMode
} from "@openagentsinc/shared/openagents-mode.ts"
import type { WindowState } from "./windows/window-state.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

export type DesktopPanelTab = "files" | "review" | "context"
export type LocalModelReasoningEffort = "low" | "medium" | "high"
export type LocalModelEntryReasoningEffort = "off" | "low" | "medium" | "high" | "xhigh"

export interface LocalModelEntryConfig {
  readonly contextTokens?: number | undefined
  readonly mtpEnabled?: boolean | undefined
  readonly visionEnabled?: boolean | undefined
  readonly activeLoraId?: string | null | undefined
  readonly reasoningEffort?: LocalModelEntryReasoningEffort | undefined
}

export interface LocalModelLastVerifiedSelection {
  readonly variantId: string
  readonly contextTokens: number
  readonly activeLoraId?: string | null | undefined
}

/** Darklit is the only theme. A prefs file that names a retired theme id loads as Darklit. */
export type DesktopColorThemePref = "darklit"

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
  readonly localModelConfigs: Readonly<Record<string, LocalModelEntryConfig>>
  readonly localModelLastVerifiedSelection: LocalModelLastVerifiedSelection | null
  readonly localModelBootstrapEnabled: boolean
  readonly localOnlyMode: boolean
  readonly openagentsMode?: OpenAgentsMode | undefined
  readonly runtimeTrack?: "local" | "pro" | undefined
  readonly egressPolicy?: "strict_local" | "local_with_byo" | "pro_cloud" | undefined
  readonly offlineForced?: boolean | undefined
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
  readonly localModelSeedSwarm?: boolean | undefined
  readonly localModelMaxUploadMbps?: number | undefined
  readonly localModelMaxDownloadMbps?: number | undefined
  readonly localModelHfFirst?: boolean | undefined
  readonly agentQInferenceTarget?: string | undefined
  readonly agentQExecutionTarget?: string | undefined
  readonly agentQSecretEgressPolicy?: QSecretEgressPolicy | undefined
  readonly agentQFailoverPolicy?: QSplitFailoverPolicy | undefined
  readonly agentQManualInferenceUrls?: ReadonlyArray<string> | undefined
  readonly tailnetInferenceShareEnabled?: boolean | undefined
  readonly tailnetInferenceIdleUnloadMin?: number | undefined
  readonly agentQFastPathEnabled?: boolean | undefined
  readonly agentQFastPathBackgroundPrewarm?: boolean | undefined
}

export const DEFAULT_DESKTOP_PREFS: DesktopPrefs = {
  selectedModel: CANONICAL_AGENT_Q_MODEL_ID,
  colorTheme: "darklit",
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
  localModelConfigs: {
    "inkling-2-mini": {
      contextTokens: 0,
      mtpEnabled: true,
      reasoningEffort: "medium"
    },
    "qwen4-35b-a3b": {
      contextTokens: 0,
      mtpEnabled: true,
      visionEnabled: true,
      reasoningEffort: "medium"
    }
  },
  localModelLastVerifiedSelection: null,
  localModelBootstrapEnabled: true,
  localOnlyMode: true,
  openagentsMode: "local",
  runtimeTrack: "local",
  egressPolicy: "local_with_byo",
  offlineForced: false,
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
  qwen4ViewerWidthPx: DEFAULT_QWEN4_VIEWER_PREFS.widthPx,
  localModelSeedSwarm: true,
  localModelMaxUploadMbps: 10,
  localModelMaxDownloadMbps: 0,
  localModelHfFirst: false,
  agentQInferenceTarget: "local",
  agentQExecutionTarget: "local",
  agentQSecretEgressPolicy: "scrub_secrets",
  agentQFailoverPolicy: "ask",
  agentQManualInferenceUrls: [],
  tailnetInferenceShareEnabled: false,
  tailnetInferenceIdleUnloadMin: 15,
  agentQFastPathEnabled: true,
  agentQFastPathBackgroundPrewarm: true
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

const VALID_TABS = new Set<DesktopPanelTab>(["files", "review", "context"])
const VALID_REASONING_EFFORTS = new Set<LocalModelReasoningEffort>(["low", "medium", "high"])
const VALID_ENTRY_REASONING_EFFORTS = new Set<LocalModelEntryReasoningEffort>([
  "off",
  "low",
  "medium",
  "high",
  "xhigh"
])
const VALID_COLOR_THEMES = new Set<DesktopColorThemePref>(["darklit"])

function isQwen4ModelKey(rawKey: string): boolean {
  const k = rawKey.trim().toLowerCase()
  return k === "qwen4-35b-a3b" || k === "psionic/qwen4-35b-a3b" || k.startsWith("qwen4-")
}

function isInklingModelKey(rawKey: string): boolean {
  const k = rawKey.trim().toLowerCase()
  return k === "inkling-2-mini" || k === "psionic/inkling-2-mini" || k.startsWith("inkling-")
}

function coerceLegacyReasoningEffort(
  effort: LocalModelEntryReasoningEffort | undefined,
  fallback: LocalModelReasoningEffort
): LocalModelReasoningEffort {
  if (!effort) return fallback
  if (effort === "off") return "low"
  if (effort === "xhigh") return "high"
  return VALID_REASONING_EFFORTS.has(effort) ? effort : fallback
}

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

function normalizeEntryConfigForKey(key: string, rawEntry: unknown): LocalModelEntryConfig | null {
  if (typeof rawEntry !== "object" || rawEntry === null || Array.isArray(rawEntry)) {
    return null
  }
  const rec = rawEntry as Record<string, unknown>
  const isQwen = isQwen4ModelKey(key)
  const contextTokens =
    rec["contextTokens"] !== undefined
      ? isQwen
        ? normalizeQwen4ModelContextTokens(rec["contextTokens"], 0)
        : normalizeLocalModelContextTokens(rec["contextTokens"], 0)
      : undefined
  const mtpEnabled = typeof rec["mtpEnabled"] === "boolean" ? rec["mtpEnabled"] : undefined
  const visionEnabled = typeof rec["visionEnabled"] === "boolean" ? rec["visionEnabled"] : undefined
  const activeLoraId =
    rec["activeLoraId"] === null
      ? null
      : typeof rec["activeLoraId"] === "string"
        ? rec["activeLoraId"].trim() || null
        : undefined
  const reasoningEffort =
    typeof rec["reasoningEffort"] === "string" &&
    VALID_ENTRY_REASONING_EFFORTS.has(rec["reasoningEffort"] as LocalModelEntryReasoningEffort)
      ? (rec["reasoningEffort"] as LocalModelEntryReasoningEffort)
      : undefined

  return {
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    ...(mtpEnabled !== undefined ? { mtpEnabled } : {}),
    ...(visionEnabled !== undefined ? { visionEnabled } : {}),
    ...(activeLoraId !== undefined ? { activeLoraId } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {})
  }
}

function parseLocalModelConfigsMap(raw: unknown): Record<string, LocalModelEntryConfig> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {}
  }
  const out: Record<string, LocalModelEntryConfig> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = k.trim()
    if (!cleanKey) continue
    const normalized = normalizeEntryConfigForKey(cleanKey, v)
    if (normalized) {
      out[cleanKey] = normalized
    }
  }
  return out
}

function findFamilyEntryInMap(
  configs: Readonly<Record<string, LocalModelEntryConfig>>,
  family: "qwen4-35b-a3b" | "inkling-2-mini",
  preferredVariantId?: string
): LocalModelEntryConfig | undefined {
  if (family === "qwen4-35b-a3b") {
    if (configs["qwen4-35b-a3b"]) return configs["qwen4-35b-a3b"]
    if (configs["psionic/qwen4-35b-a3b"]) return configs["psionic/qwen4-35b-a3b"]
    if (preferredVariantId && configs[preferredVariantId]) return configs[preferredVariantId]
    for (const [k, v] of Object.entries(configs)) {
      if (isQwen4ModelKey(k)) return v
    }
    return undefined
  }
  if (configs["inkling-2-mini"]) return configs["inkling-2-mini"]
  if (configs["psionic/inkling-2-mini"]) return configs["psionic/inkling-2-mini"]
  if (preferredVariantId && !isQwen4ModelKey(preferredVariantId) && configs[preferredVariantId]) {
    return configs[preferredVariantId]
  }
  for (const [k, v] of Object.entries(configs)) {
    if (isInklingModelKey(k)) return v
  }
  return undefined
}

function parseLastVerifiedSelection(raw: unknown): LocalModelLastVerifiedSelection | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw !== "object" || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const variantId = typeof rec["variantId"] === "string" ? rec["variantId"].trim() : ""
  if (!variantId) return null
  const rawCtx = Number(rec["contextTokens"])
  if (!Number.isFinite(rawCtx) || rawCtx < 0) return null
  const contextTokens = rawCtx === 0 ? 0 : Math.max(4096, Math.min(1_048_576, Math.round(rawCtx)))
  const activeLoraId =
    rec["activeLoraId"] === null
      ? null
      : typeof rec["activeLoraId"] === "string"
        ? rec["activeLoraId"].trim() || null
        : undefined
  return {
    variantId,
    contextTokens,
    ...(activeLoraId !== undefined ? { activeLoraId } : {})
  }
}

export function getLocalModelEntryConfig(
  prefs: Pick<
    DesktopPrefs,
    | "localModelConfigs"
    | "localModelContextTokens"
    | "localModelDsparkEnabled"
    | "localModelQwen4ContextTokens"
    | "localModelQwen4MtpEnabled"
    | "localModelQwen4VisionEnabled"
    | "localModelReasoningEffort"
  >,
  modelOrVariantId: string
): LocalModelEntryConfig {
  const clean = modelOrVariantId.trim()
  const exact = clean ? prefs.localModelConfigs[clean] : undefined
  if (isQwen4ModelKey(clean)) {
    const base = prefs.localModelConfigs["qwen4-35b-a3b"]
    return {
      contextTokens: exact?.contextTokens ?? base?.contextTokens ?? prefs.localModelQwen4ContextTokens,
      mtpEnabled: exact?.mtpEnabled ?? base?.mtpEnabled ?? prefs.localModelQwen4MtpEnabled,
      visionEnabled: exact?.visionEnabled ?? base?.visionEnabled ?? prefs.localModelQwen4VisionEnabled,
      ...(exact?.activeLoraId !== undefined
        ? { activeLoraId: exact.activeLoraId }
        : base?.activeLoraId !== undefined
          ? { activeLoraId: base.activeLoraId }
          : {}),
      reasoningEffort: exact?.reasoningEffort ?? base?.reasoningEffort ?? prefs.localModelReasoningEffort
    }
  }
  const base = prefs.localModelConfigs["inkling-2-mini"]
  return {
    contextTokens: exact?.contextTokens ?? base?.contextTokens ?? prefs.localModelContextTokens,
    mtpEnabled: exact?.mtpEnabled ?? base?.mtpEnabled ?? prefs.localModelDsparkEnabled,
    ...(exact?.visionEnabled !== undefined ? { visionEnabled: exact.visionEnabled } : {}),
    ...(exact?.activeLoraId !== undefined
      ? { activeLoraId: exact.activeLoraId }
      : base?.activeLoraId !== undefined
        ? { activeLoraId: base.activeLoraId }
        : {}),
    reasoningEffort: exact?.reasoningEffort ?? base?.reasoningEffort ?? prefs.localModelReasoningEffort
  }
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

function hardenSqlitePermissions(dbPath: string): void {
  if (dbPath === ":memory:") return
  try {
    fs.chmodSync(path.dirname(dbPath), 0o700)
  } catch (err) { recordNonFatalError("desktop/storage", err) }
  for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      if (fs.existsSync(candidate)) {
        fs.chmodSync(candidate, 0o600)
      }
    } catch (err) { recordNonFatalError("desktop/storage", err) }
  }
}

export function createDesktopStore(dbPath: string = defaultDesktopDbPath()): DesktopStore {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 })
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
  hardenSqlitePermissions(dbPath)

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
    } catch (err) { recordNonFatalError("desktop/storage", err) }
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
    } catch (err) { recordNonFatalError("desktop/storage", err) }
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
    const rawModel = typeof raw["selectedModel"] === "string" ? raw["selectedModel"].trim() : ""
    const model = rawModel.length > 0 ? rawModel : CANONICAL_AGENT_Q_MODEL_ID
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
    const rawConfigs = parseLocalModelConfigsMap(raw["localModelConfigs"])
    const localModelVariantId =
      typeof raw["localModelVariantId"] === "string"
        ? raw["localModelVariantId"].trim()
        : DEFAULT_DESKTOP_PREFS.localModelVariantId
    const localModelQwen4VariantId =
      typeof raw["localModelQwen4VariantId"] === "string"
        ? raw["localModelQwen4VariantId"].trim()
        : DEFAULT_DESKTOP_PREFS.localModelQwen4VariantId

    const rawInklingEntry = findFamilyEntryInMap(rawConfigs, "inkling-2-mini", localModelVariantId)
    const rawQwen4Entry = findFamilyEntryInMap(rawConfigs, "qwen4-35b-a3b", localModelQwen4VariantId)

    const localModelContextTokens =
      raw["localModelContextTokens"] !== undefined
        ? normalizeLocalModelContextTokens(
            raw["localModelContextTokens"],
            DEFAULT_DESKTOP_PREFS.localModelContextTokens
          )
        : rawInklingEntry?.contextTokens !== undefined
          ? normalizeLocalModelContextTokens(
              rawInklingEntry.contextTokens,
              DEFAULT_DESKTOP_PREFS.localModelContextTokens
            )
          : DEFAULT_DESKTOP_PREFS.localModelContextTokens

    const localModelQwen4ContextTokens =
      raw["localModelQwen4ContextTokens"] !== undefined
        ? normalizeQwen4ModelContextTokens(
            raw["localModelQwen4ContextTokens"],
            DEFAULT_DESKTOP_PREFS.localModelQwen4ContextTokens
          )
        : rawQwen4Entry?.contextTokens !== undefined
          ? normalizeQwen4ModelContextTokens(
              rawQwen4Entry.contextTokens,
              DEFAULT_DESKTOP_PREFS.localModelQwen4ContextTokens
            )
          : DEFAULT_DESKTOP_PREFS.localModelQwen4ContextTokens

    const localModelReasoningEffort: LocalModelReasoningEffort =
      typeof raw["localModelReasoningEffort"] === "string" &&
      VALID_REASONING_EFFORTS.has(raw["localModelReasoningEffort"] as LocalModelReasoningEffort)
        ? (raw["localModelReasoningEffort"] as LocalModelReasoningEffort)
        : coerceLegacyReasoningEffort(
            rawQwen4Entry?.reasoningEffort ?? rawInklingEntry?.reasoningEffort,
            DEFAULT_DESKTOP_PREFS.localModelReasoningEffort
          )

    const localModelDsparkEnabled =
      typeof raw["localModelDsparkEnabled"] === "boolean"
        ? raw["localModelDsparkEnabled"]
        : typeof rawInklingEntry?.mtpEnabled === "boolean"
          ? rawInklingEntry.mtpEnabled
          : DEFAULT_DESKTOP_PREFS.localModelDsparkEnabled

    const localModelQwen4MtpEnabled =
      typeof raw["localModelQwen4MtpEnabled"] === "boolean"
        ? raw["localModelQwen4MtpEnabled"]
        : typeof rawQwen4Entry?.mtpEnabled === "boolean"
          ? rawQwen4Entry.mtpEnabled
          : DEFAULT_DESKTOP_PREFS.localModelQwen4MtpEnabled

    const localModelQwen4VisionEnabled =
      typeof raw["localModelQwen4VisionEnabled"] === "boolean"
        ? raw["localModelQwen4VisionEnabled"]
        : typeof rawQwen4Entry?.visionEnabled === "boolean"
          ? rawQwen4Entry.visionEnabled
          : DEFAULT_DESKTOP_PREFS.localModelQwen4VisionEnabled

    const inklingLoraFallback =
      localModelVariantId === "inkling-2-mini-uncensored-lora"
        ? "inkling-2-mini-uncensored-lora"
        : undefined

    const localModelConfigs: Record<string, LocalModelEntryConfig> = {
      ...rawConfigs,
      "inkling-2-mini": {
        contextTokens: rawInklingEntry?.contextTokens ?? localModelContextTokens,
        mtpEnabled: rawInklingEntry?.mtpEnabled ?? localModelDsparkEnabled,
        reasoningEffort: rawInklingEntry?.reasoningEffort ?? localModelReasoningEffort,
        ...(rawInklingEntry?.visionEnabled !== undefined
          ? { visionEnabled: rawInklingEntry.visionEnabled }
          : {}),
        ...(rawInklingEntry?.activeLoraId !== undefined
          ? { activeLoraId: rawInklingEntry.activeLoraId }
          : inklingLoraFallback !== undefined
            ? { activeLoraId: inklingLoraFallback }
            : {})
      },
      "qwen4-35b-a3b": {
        contextTokens: rawQwen4Entry?.contextTokens ?? localModelQwen4ContextTokens,
        mtpEnabled: rawQwen4Entry?.mtpEnabled ?? localModelQwen4MtpEnabled,
        visionEnabled: rawQwen4Entry?.visionEnabled ?? localModelQwen4VisionEnabled,
        reasoningEffort: rawQwen4Entry?.reasoningEffort ?? localModelReasoningEffort,
        ...(rawQwen4Entry?.activeLoraId !== undefined
          ? { activeLoraId: rawQwen4Entry.activeLoraId }
          : {})
      }
    }

    const localModelLastVerifiedSelection = parseLastVerifiedSelection(
      raw["localModelLastVerifiedSelection"]
    )
    const localModelBootstrapEnabled =
      typeof raw["localModelBootstrapEnabled"] === "boolean"
        ? raw["localModelBootstrapEnabled"]
        : DEFAULT_DESKTOP_PREFS.localModelBootstrapEnabled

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
      localModelDsparkEnabled,
      localModelQwen4MtpEnabled,
      localModelQwen4VisionEnabled,
      localModelConfigs,
      localModelLastVerifiedSelection,
      localModelBootstrapEnabled,
      localOnlyMode:
        typeof raw["localOnlyMode"] === "boolean"
          ? raw["localOnlyMode"]
          : DEFAULT_DESKTOP_PREFS.localOnlyMode,
      openagentsMode:
        raw["openagentsMode"] === "local" || raw["openagentsMode"] === "cloud"
          ? raw["openagentsMode"]
          : raw["runtimeTrack"] === "pro" || raw["runtimeTrack"] === "local"
            ? runtimeTrackToOpenAgentsMode(raw["runtimeTrack"])
            : DEFAULT_DESKTOP_PREFS.openagentsMode,
      runtimeTrack:
        raw["runtimeTrack"] === "pro" || raw["runtimeTrack"] === "local"
          ? raw["runtimeTrack"]
          : raw["openagentsMode"] === "cloud" || raw["openagentsMode"] === "local"
            ? openAgentsModeToRuntimeTrack(raw["openagentsMode"])
            : DEFAULT_DESKTOP_PREFS.runtimeTrack,
      egressPolicy:
        raw["egressPolicy"] === "strict_local" ||
        raw["egressPolicy"] === "local_with_byo" ||
        raw["egressPolicy"] === "pro_cloud"
          ? raw["egressPolicy"]
          : DEFAULT_DESKTOP_PREFS.egressPolicy,
      offlineForced:
        typeof raw["offlineForced"] === "boolean"
          ? raw["offlineForced"]
          : DEFAULT_DESKTOP_PREFS.offlineForced,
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
      })(),
      localModelSeedSwarm:
        typeof raw["localModelSeedSwarm"] === "boolean"
          ? raw["localModelSeedSwarm"]
          : true,
      localModelMaxUploadMbps: (() => {
        const m = Number(raw["localModelMaxUploadMbps"])
        return Number.isFinite(m) && m >= 0 ? Math.min(1000, Math.round(m)) : 10
      })(),
      localModelMaxDownloadMbps: (() => {
        const m = Number(raw["localModelMaxDownloadMbps"])
        return Number.isFinite(m) && m >= 0 ? Math.min(10000, Math.round(m)) : 0
      })(),
      localModelHfFirst:
        typeof raw["localModelHfFirst"] === "boolean"
          ? raw["localModelHfFirst"]
          : false,
      agentQInferenceTarget:
        typeof raw["agentQInferenceTarget"] === "string" && raw["agentQInferenceTarget"].trim().length > 0
          ? raw["agentQInferenceTarget"].trim()
          : "local",
      agentQExecutionTarget:
        typeof raw["agentQExecutionTarget"] === "string" && raw["agentQExecutionTarget"].trim().length > 0
          ? raw["agentQExecutionTarget"].trim()
          : "local",
      agentQSecretEgressPolicy:
        raw["agentQSecretEgressPolicy"] === "raw_owner_only"
          ? "raw_owner_only"
          : "scrub_secrets",
      agentQFailoverPolicy:
        raw["agentQFailoverPolicy"] === "fallback_local" || raw["agentQFailoverPolicy"] === "fail_closed"
          ? raw["agentQFailoverPolicy"]
          : "ask",
      agentQManualInferenceUrls: Array.isArray(raw["agentQManualInferenceUrls"])
        ? raw["agentQManualInferenceUrls"].filter((u): u is string => typeof u === "string" && u.trim().length > 0).map((u) => u.trim())
        : [],
      tailnetInferenceShareEnabled:
        typeof raw["tailnetInferenceShareEnabled"] === "boolean"
          ? raw["tailnetInferenceShareEnabled"]
          : false,
      tailnetInferenceIdleUnloadMin: (() => {
        const m = Number(raw["tailnetInferenceIdleUnloadMin"])
        return Number.isFinite(m) && m >= 0 ? Math.min(1440, Math.round(m)) : 15
      })()
    }
  }

  const savePrefs = (patch: Partial<DesktopPrefs>): DesktopPrefs => {
    const prev = getPrefs()
    const nextLocalModelVariantId =
      typeof patch.localModelVariantId === "string"
        ? patch.localModelVariantId.trim()
        : prev.localModelVariantId
    const nextLocalModelQwen4VariantId =
      typeof patch.localModelQwen4VariantId === "string"
        ? patch.localModelQwen4VariantId.trim()
        : prev.localModelQwen4VariantId

    const patchConfigs =
      patch.localModelConfigs !== undefined
        ? parseLocalModelConfigsMap(patch.localModelConfigs)
        : null
    const patchedInklingEntry = patchConfigs
      ? findFamilyEntryInMap(patchConfigs, "inkling-2-mini", nextLocalModelVariantId)
      : undefined
    const patchedQwen4Entry = patchConfigs
      ? findFamilyEntryInMap(patchConfigs, "qwen4-35b-a3b", nextLocalModelQwen4VariantId)
      : undefined

    const nextLocalModelContextTokens =
      patch.localModelContextTokens !== undefined
        ? normalizeLocalModelContextTokens(
            patch.localModelContextTokens,
            prev.localModelContextTokens
          )
        : patchedInklingEntry?.contextTokens !== undefined
          ? normalizeLocalModelContextTokens(
              patchedInklingEntry.contextTokens,
              prev.localModelContextTokens
            )
          : prev.localModelContextTokens

    const nextLocalModelQwen4ContextTokens =
      patch.localModelQwen4ContextTokens !== undefined
        ? normalizeQwen4ModelContextTokens(
            patch.localModelQwen4ContextTokens,
            prev.localModelQwen4ContextTokens
          )
        : patchedQwen4Entry?.contextTokens !== undefined
          ? normalizeQwen4ModelContextTokens(
              patchedQwen4Entry.contextTokens,
              prev.localModelQwen4ContextTokens
            )
          : prev.localModelQwen4ContextTokens

    const explicitLegacyEffort =
      patch.localModelReasoningEffort && VALID_REASONING_EFFORTS.has(patch.localModelReasoningEffort)
        ? patch.localModelReasoningEffort
        : undefined
    const nextLocalModelReasoningEffort: LocalModelReasoningEffort =
      explicitLegacyEffort ??
      coerceLegacyReasoningEffort(
        patchedQwen4Entry?.reasoningEffort ?? patchedInklingEntry?.reasoningEffort,
        prev.localModelReasoningEffort
      )

    const nextLocalModelDsparkEnabled =
      typeof patch.localModelDsparkEnabled === "boolean"
        ? patch.localModelDsparkEnabled
        : typeof patchedInklingEntry?.mtpEnabled === "boolean"
          ? patchedInklingEntry.mtpEnabled
          : prev.localModelDsparkEnabled

    const nextLocalModelQwen4MtpEnabled =
      typeof patch.localModelQwen4MtpEnabled === "boolean"
        ? patch.localModelQwen4MtpEnabled
        : typeof patchedQwen4Entry?.mtpEnabled === "boolean"
          ? patchedQwen4Entry.mtpEnabled
          : prev.localModelQwen4MtpEnabled

    const nextLocalModelQwen4VisionEnabled =
      typeof patch.localModelQwen4VisionEnabled === "boolean"
        ? patch.localModelQwen4VisionEnabled
        : typeof patchedQwen4Entry?.visionEnabled === "boolean"
          ? patchedQwen4Entry.visionEnabled
          : prev.localModelQwen4VisionEnabled

    const prevInklingEntry = prev.localModelConfigs["inkling-2-mini"]
    const prevQwen4Entry = prev.localModelConfigs["qwen4-35b-a3b"]
    const inklingReasoning: LocalModelEntryReasoningEffort =
      patchedInklingEntry?.reasoningEffort ??
      (explicitLegacyEffort !== undefined
        ? explicitLegacyEffort
        : (prevInklingEntry?.reasoningEffort ?? nextLocalModelReasoningEffort))
    const qwen4Reasoning: LocalModelEntryReasoningEffort =
      patchedQwen4Entry?.reasoningEffort ??
      (explicitLegacyEffort !== undefined
        ? explicitLegacyEffort
        : (prevQwen4Entry?.reasoningEffort ?? nextLocalModelReasoningEffort))

    const inklingActiveLora =
      patchedInklingEntry?.activeLoraId !== undefined
        ? patchedInklingEntry.activeLoraId
        : nextLocalModelVariantId === "inkling-2-mini-uncensored-lora"
          ? "inkling-2-mini-uncensored-lora"
          : prevInklingEntry?.activeLoraId
    const qwen4ActiveLora =
      patchedQwen4Entry?.activeLoraId !== undefined
        ? patchedQwen4Entry.activeLoraId
        : prevQwen4Entry?.activeLoraId

    const mergedConfigs: Record<string, LocalModelEntryConfig> = {
      ...prev.localModelConfigs,
      ...(patchConfigs ?? {})
    }
    mergedConfigs["inkling-2-mini"] = {
      contextTokens: nextLocalModelContextTokens,
      mtpEnabled: nextLocalModelDsparkEnabled,
      reasoningEffort: inklingReasoning,
      ...(patchedInklingEntry?.visionEnabled !== undefined
        ? { visionEnabled: patchedInklingEntry.visionEnabled }
        : prevInklingEntry?.visionEnabled !== undefined
          ? { visionEnabled: prevInklingEntry.visionEnabled }
          : {}),
      ...(inklingActiveLora !== undefined ? { activeLoraId: inklingActiveLora } : {})
    }
    mergedConfigs["qwen4-35b-a3b"] = {
      contextTokens: nextLocalModelQwen4ContextTokens,
      mtpEnabled: nextLocalModelQwen4MtpEnabled,
      visionEnabled: nextLocalModelQwen4VisionEnabled,
      reasoningEffort: qwen4Reasoning,
      ...(qwen4ActiveLora !== undefined ? { activeLoraId: qwen4ActiveLora } : {})
    }
    // Keep any variant-specific Qwen4/Inkling entry in sync when flat RC8 fields were mutated directly.
    if (
      nextLocalModelQwen4VariantId &&
      mergedConfigs[nextLocalModelQwen4VariantId] &&
      patchConfigs?.[nextLocalModelQwen4VariantId] === undefined
    ) {
      mergedConfigs[nextLocalModelQwen4VariantId] = {
        ...mergedConfigs[nextLocalModelQwen4VariantId]!,
        ...(patch.localModelQwen4ContextTokens !== undefined
          ? { contextTokens: nextLocalModelQwen4ContextTokens }
          : {}),
        ...(typeof patch.localModelQwen4MtpEnabled === "boolean"
          ? { mtpEnabled: nextLocalModelQwen4MtpEnabled }
          : {}),
        ...(typeof patch.localModelQwen4VisionEnabled === "boolean"
          ? { visionEnabled: nextLocalModelQwen4VisionEnabled }
          : {}),
        ...(explicitLegacyEffort !== undefined ? { reasoningEffort: explicitLegacyEffort } : {})
      }
    }

    const nextLastVerifiedSelection =
      patch.localModelLastVerifiedSelection === null
        ? null
        : patch.localModelLastVerifiedSelection !== undefined
          ? parseLastVerifiedSelection(patch.localModelLastVerifiedSelection)
          : prev.localModelLastVerifiedSelection

    const nextBootstrapEnabled =
      typeof patch.localModelBootstrapEnabled === "boolean"
        ? patch.localModelBootstrapEnabled
        : prev.localModelBootstrapEnabled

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
      localModelVariantId: nextLocalModelVariantId,
      localModelContextTokens: nextLocalModelContextTokens,
      localModelQwen4VariantId: nextLocalModelQwen4VariantId,
      localModelQwen4ContextTokens: nextLocalModelQwen4ContextTokens,
      localModelReasoningEffort: nextLocalModelReasoningEffort,
      localModelPrewarm:
        typeof patch.localModelPrewarm === "boolean"
          ? patch.localModelPrewarm
          : prev.localModelPrewarm,
      localModelDsparkEnabled: nextLocalModelDsparkEnabled,
      localModelQwen4MtpEnabled: nextLocalModelQwen4MtpEnabled,
      localModelQwen4VisionEnabled: nextLocalModelQwen4VisionEnabled,
      localModelConfigs: mergedConfigs,
      localModelLastVerifiedSelection: nextLastVerifiedSelection,
      localModelBootstrapEnabled: nextBootstrapEnabled,
      localModelSeedSwarm:
        typeof patch.localModelSeedSwarm === "boolean"
          ? patch.localModelSeedSwarm
          : (prev.localModelSeedSwarm ?? true),
      localModelMaxUploadMbps:
        typeof patch.localModelMaxUploadMbps === "number" &&
        Number.isFinite(patch.localModelMaxUploadMbps) &&
        patch.localModelMaxUploadMbps >= 0
          ? Math.min(1000, Math.round(patch.localModelMaxUploadMbps))
          : (prev.localModelMaxUploadMbps ?? 10),
      localModelMaxDownloadMbps:
        typeof patch.localModelMaxDownloadMbps === "number" &&
        Number.isFinite(patch.localModelMaxDownloadMbps) &&
        patch.localModelMaxDownloadMbps >= 0
          ? Math.min(10000, Math.round(patch.localModelMaxDownloadMbps))
          : (prev.localModelMaxDownloadMbps ?? 0),
      localModelHfFirst:
        typeof patch.localModelHfFirst === "boolean"
          ? patch.localModelHfFirst
          : (prev.localModelHfFirst ?? false),
      agentQInferenceTarget:
        typeof patch.agentQInferenceTarget === "string" && patch.agentQInferenceTarget.trim().length > 0
          ? patch.agentQInferenceTarget.trim()
          : (prev.agentQInferenceTarget ?? "local"),
      agentQExecutionTarget:
        typeof patch.agentQExecutionTarget === "string" && patch.agentQExecutionTarget.trim().length > 0
          ? patch.agentQExecutionTarget.trim()
          : (prev.agentQExecutionTarget ?? "local"),
      agentQSecretEgressPolicy:
        patch.agentQSecretEgressPolicy === "scrub_secrets" ||
        patch.agentQSecretEgressPolicy === "raw_owner_only"
          ? patch.agentQSecretEgressPolicy
          : (prev.agentQSecretEgressPolicy ?? "scrub_secrets"),
      agentQFailoverPolicy:
        patch.agentQFailoverPolicy === "ask" ||
        patch.agentQFailoverPolicy === "fallback_local" ||
        patch.agentQFailoverPolicy === "fail_closed"
          ? patch.agentQFailoverPolicy
          : (prev.agentQFailoverPolicy ?? "ask"),
      agentQManualInferenceUrls: Array.isArray(patch.agentQManualInferenceUrls)
        ? patch.agentQManualInferenceUrls
            .filter((u): u is string => typeof u === "string" && u.trim().length > 0)
            .map((u) => u.trim())
        : (prev.agentQManualInferenceUrls ?? []),
      tailnetInferenceShareEnabled:
        typeof patch.tailnetInferenceShareEnabled === "boolean"
          ? patch.tailnetInferenceShareEnabled
          : (prev.tailnetInferenceShareEnabled ?? false),
      tailnetInferenceIdleUnloadMin:
        typeof patch.tailnetInferenceIdleUnloadMin === "number" &&
        Number.isFinite(patch.tailnetInferenceIdleUnloadMin) &&
        patch.tailnetInferenceIdleUnloadMin >= 0
          ? Math.min(1440, Math.round(patch.tailnetInferenceIdleUnloadMin))
          : (prev.tailnetInferenceIdleUnloadMin ?? 15),
      localOnlyMode:
        typeof patch.localOnlyMode === "boolean"
          ? patch.localOnlyMode
          : prev.localOnlyMode,
      openagentsMode:
        patch.openagentsMode === "local" || patch.openagentsMode === "cloud"
          ? patch.openagentsMode
          : patch.runtimeTrack === "pro" || patch.runtimeTrack === "local"
            ? runtimeTrackToOpenAgentsMode(patch.runtimeTrack)
            : (prev.openagentsMode ?? DEFAULT_DESKTOP_PREFS.openagentsMode),
      runtimeTrack:
        patch.runtimeTrack === "pro" || patch.runtimeTrack === "local"
          ? patch.runtimeTrack
          : patch.openagentsMode === "local" || patch.openagentsMode === "cloud"
            ? openAgentsModeToRuntimeTrack(patch.openagentsMode)
            : (prev.runtimeTrack ?? DEFAULT_DESKTOP_PREFS.runtimeTrack),
      egressPolicy:
        patch.egressPolicy === "strict_local" ||
        patch.egressPolicy === "local_with_byo" ||
        patch.egressPolicy === "pro_cloud"
          ? patch.egressPolicy
          : (prev.egressPolicy ?? DEFAULT_DESKTOP_PREFS.egressPolicy),
      offlineForced:
        typeof patch.offlineForced === "boolean"
          ? patch.offlineForced
          : (prev.offlineForced ?? DEFAULT_DESKTOP_PREFS.offlineForced),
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

  const allowInsecurePlaintextSecrets = (): boolean =>
    process.env["OA_ALLOW_INSECURE_PLAINTEXT_SECRETS"] === "1"

  const setSecret = (key: string, value: string, cipher?: DesktopSecretCipher): void => {
    const cleanKey = key.trim()
    if (!cleanKey) return
    const useEncrypted = Boolean(cipher && cipher.isEncryptionAvailable())
    if (!useEncrypted && !allowInsecurePlaintextSecrets()) {
      throw new Error(
        "Desktop secret encryption unavailable: OS keyring/safeStorage is not available"
      )
    }
    const payload = useEncrypted
      ? cipher!.encryptString(value).toString("base64")
      : Buffer.from(value, "utf8").toString("base64")
    setJson(secretKey(cleanKey), {
      v: 1,
      mode: useEncrypted ? "encrypted" : "plain",
      payload
    })
    hardenSqlitePermissions(dbPath)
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
        const plain = raw.toString("utf8")
        if (cipher && cipher.isEncryptionAvailable()) {
          try {
            setJson(secretKey(cleanKey), {
              v: 1,
              mode: "encrypted",
              payload: cipher.encryptString(plain).toString("base64")
            })
            hardenSqlitePermissions(dbPath)
          } catch (err) { recordNonFatalError("desktop/storage", err) }
        }
        return plain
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
    } catch (err) { recordNonFatalError("desktop/storage", err) }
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
      } catch (err) { recordNonFatalError("desktop/storage", err) }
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
