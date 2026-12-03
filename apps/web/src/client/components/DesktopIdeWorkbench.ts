/**
 * OpenAgents Electron Desktop IDE Workbench (`@effect/ui`, Institute Noir `#09090a`).
 *
 * Full OpenCode Desktop core IDE parity inside OpenAgents Desktop while preserving
 * Gemini 4 Neon (`/api/v1/inference`), WorkOS auth, and Convex live sync:
 *   - Files: filterable tree, multi-tab open files, in-file Find, line-click `@file:L#` mention,
 *            inline Edit & Save, Open in External Editor (VS Code / Cursor / Zed / Finder)
 *   - Review & Git: branch & Git worktree manager (switch / create worktree), init Git repo,
 *                   Stage All / Unstage All / Stage / Unstage / Discard, inline Commit box,
 *                   unified diff (`parseUnifiedDiffLines`) with line-click `@file:L#` comment
 *   - Multi-Tab Terminal: create/switch/close shell tabs, Up/Down command history, Quote output
 *                         to prompt, `^C` interrupt, Clear, Restart
 *   - Context & Usage: Neon family switcher, token & USD credit stats, Compact / Fork / Revert /
 *                      Copy Transcript Markdown, MCP server list & config opener, tool history
 *   - Tool Approvals: live `permission.asked` cards (Allow Once / Always Allow / Deny)
 *   - Settings Modal (`⌘,`): General, Saved Permissions (view/revoke), MCP, Shortcuts, About
 *   - Quick Side Question (`/btw`, `⌘⇧K`): ephemeral Neon side-Q&A without polluting main thread
 *   - Command Palette (`⌘K`): fuzzy commands + workspace file quick-open
 *   - Resizable right dock persisted to SQLite `desktop.db`
 */
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { Badge } from "@openagentsinc/ui/primitives"
import { Button } from "@openagentsinc/ui/primitives"
import { Dialog } from "@openagentsinc/ui/primitives"
import { parseUnifiedDiffLines } from "@openagentsinc/ui/workbench"
import { Icon, type IconName } from "@openagentsinc/ui/icons"
import { Input } from "@openagentsinc/ui/primitives"
import { Kbd } from "@openagentsinc/ui/primitives"
import { Select } from "@openagentsinc/ui/primitives"
import { Textarea } from "@openagentsinc/ui/primitives"

/**
 * Parked OpenCode IDE workbench UI flag.
 * Keep false so Desktop & Mobile stay focused on rock-solid Chat + Tools + Model picker
 * + Tool Approvals + full-pane Settings; set true (or pass `ideDockEnabled: true`) to
 * re-activate the right IDE dock, Command Palette, and `/btw` side question piecemeal.
 */
export const ENABLE_IDE_WORKBENCH_UI = false

export type DesktopIdeTab = "files" | "review" | "terminal" | "context"
export type SettingsSection = "general" | "permissions" | "mcp" | "shortcuts" | "about"
export type IdePlatform = "electron" | "ios" | "android" | "web"

interface IdeBridge {
  readonly platform?: IdePlatform | undefined
  readonly invokeIde?: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>
  readonly onIdeEvent?: (listener: (event: unknown) => void) => () => void
}

interface IdeHostWindow extends Window {
  readonly electron?: IdeBridge
  readonly __oaIdeBridge?: IdeBridge
}

const getIdeBridge = (): IdeBridge | null => {
  if (typeof window === "undefined") return null
  const w = window as unknown as IdeHostWindow
  const bridge = w.__oaIdeBridge ?? w.electron
  if (!bridge || typeof bridge.invokeIde !== "function") return null
  return bridge
}

export const hasIdeBridge = (): boolean => getIdeBridge() !== null
export const hasElectronIdeBridge = (): boolean => hasIdeBridge()

export type IdeShortcutAction =
  | "toggle-panel"
  | "panel-files"
  | "panel-review"
  | "panel-terminal"
  | "panel-context"
  | "command-palette"
  | "open-settings"
  | "open-btw"

const shortcutListeners = new Set<(action: IdeShortcutAction) => void>()

export const dispatchDesktopIdeShortcut = (action: IdeShortcutAction): void => {
  for (const listener of shortcutListeners) {
    listener(action)
  }
}

export interface DesktopIdeExternalPrefsPatch {
  readonly selectedModel?: string | undefined
  readonly interactiveApprovals?: boolean | undefined
  readonly colorTheme?: string | undefined
}

const externalPrefsListeners = new Set<(patch: DesktopIdeExternalPrefsPatch) => void>()

/**
 * Syncs model / tool-approval / appearance theme changes made in BareApp's full-pane Settings view
 * directly into DesktopIdeWorkbench and persists them via `ideSetPreferences`.
 */
export const syncDesktopIdePreferences = (patch: DesktopIdeExternalPrefsPatch): void => {
  for (const listener of externalPrefsListeners) {
    listener(patch)
  }
  const bridge = getIdeBridge()
  if (bridge?.invokeIde) {
    const params: Record<string, unknown> = {}
    if (patch.selectedModel !== undefined) params["selectedModel"] = patch.selectedModel
    if (patch.interactiveApprovals !== undefined) {
      params["interactiveApprovals"] = patch.interactiveApprovals
    }
    if (patch.colorTheme !== undefined) {
      params["colorTheme"] = patch.colorTheme
    }
    if (Object.keys(params).length > 0) {
      void bridge.invokeIde("ideSetPreferences", params).catch(() => undefined)
    }
  }
}

/**
 * Updates Electron native window chrome/polarity live during theme hover/preview
 * without overwriting persisted SQLite `DesktopPrefs`.
 */
export const previewDesktopIdeTheme = (colorTheme: string): void => {
  const bridge = getIdeBridge()
  if (bridge?.invokeIde) {
    void bridge.invokeIde("idePreviewTheme", { colorTheme }).catch(() => undefined)
  }
}

const invokeIde = async <T = Record<string, unknown>>(
  method: string,
  params?: Record<string, unknown>
): Promise<T | null> => {
  const bridge = getIdeBridge()
  if (!bridge?.invokeIde) return null
  try {
    return await bridge.invokeIde<T>(method, params)
  } catch {
    return null
  }
}

const applyDockCssVars = (panelWidth: number, fontSize: number): void => {
  if (typeof document === "undefined") return
  document.documentElement.style.setProperty("--oa-ide-dock-width", `${panelWidth}px`)
  document.documentElement.style.setProperty("--oa-ide-code-size", `${Math.max(11, fontSize - 1)}px`)
}

const NeonModelOption = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  contextLimit: Schema.Number,
  outputLimit: Schema.Number,
  local: Schema.optional(Schema.Boolean),
  ready: Schema.optional(Schema.Boolean)
})
type NeonModelOption = typeof NeonModelOption.Type

const ExternalAppSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.String
})

const FileEntrySchema = Schema.Struct({
  name: Schema.String,
  relPath: Schema.String,
  isDir: Schema.Boolean,
  size: Schema.Number
})

const OpenFileSchema = Schema.Struct({
  relPath: Schema.String,
  content: Schema.String,
  truncated: Schema.Boolean,
  binary: Schema.Boolean,
  lineCount: Schema.Number,
  size: Schema.Number
})

const GitFileSchema = Schema.Struct({
  path: Schema.String,
  status: Schema.String,
  staged: Schema.Boolean,
  unstaged: Schema.Boolean,
  additions: Schema.Number,
  deletions: Schema.Number
})

const GitSnapshotSchema = Schema.Struct({
  isGitRepo: Schema.Boolean,
  branch: Schema.String,
  totalAdditions: Schema.Number,
  totalDeletions: Schema.Number,
  files: Schema.Array(GitFileSchema)
})

const GitWorktreeSchema = Schema.Struct({
  path: Schema.String,
  branch: Schema.String,
  head: Schema.String,
  isCurrent: Schema.Boolean
})

const TerminalTabSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  running: Schema.Boolean,
  cwd: Schema.String,
  shell: Schema.String,
  scrollback: Schema.String
})

const UsageSchema = Schema.Struct({
  sessionId: Schema.String,
  model: Schema.String,
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  reasoningTokens: Schema.Number,
  cacheReadTokens: Schema.Number,
  cacheWriteTokens: Schema.Number,
  costUsd: Schema.Number
})

const RecentToolSchema = Schema.Struct({
  name: Schema.String,
  command: Schema.String,
  ok: Schema.Boolean,
  atMs: Schema.Number
})

const PermissionRequestSchema = Schema.Struct({
  id: Schema.String,
  sessionId: Schema.String,
  action: Schema.String,
  resources: Schema.Array(Schema.String),
  message: Schema.String
})

const SavedPermissionSchema = Schema.Struct({
  id: Schema.String,
  action: Schema.String,
  resource: Schema.String
})

const McpServerSchema = Schema.Struct({
  name: Schema.String,
  status: Schema.String,
  error: Schema.String
})

const DesktopIdeProps = Schema.Struct({
  cwd: Schema.String,
  ideDockEnabled: Schema.optional(Schema.Boolean),
  hideTopbar: Schema.optional(Schema.Boolean)
})

const DesktopIdeModel = Schema.Struct({
  platform: Schema.Literals(["electron", "ios", "android", "web"]),
  cwd: Schema.String,
  panelOpen: Schema.Boolean,
  panelWidth: Schema.Number,
  activeTab: Schema.Literals(["files", "review", "terminal", "context"]),
  selectedModel: Schema.String,
  notificationsEnabled: Schema.Boolean,
  interactiveApprovals: Schema.Boolean,
  preferredEditor: Schema.String,
  fontSize: Schema.Number,
  models: Schema.Array(NeonModelOption),
  externalApps: Schema.Array(ExternalAppSchema),
  version: Schema.String,
  buildNumber: Schema.String,
  channel: Schema.String,
  electronVersion: Schema.String,
  nodeVersion: Schema.String,
  chromeVersion: Schema.String,
  // Files tab
  currentRelDir: Schema.String,
  dirFilter: Schema.String,
  dirEntries: Schema.Array(FileEntrySchema),
  openTabs: Schema.Array(Schema.String),
  openFile: Schema.NullOr(OpenFileSchema),
  fileFindQuery: Schema.String,
  fileEditing: Schema.Boolean,
  fileDraft: Schema.String,
  fileNotice: Schema.String,
  fileError: Schema.String,
  // Review & Git tab
  git: GitSnapshotSchema,
  branches: Schema.Array(Schema.String),
  worktrees: Schema.Array(GitWorktreeSchema),
  worktreesOpen: Schema.Boolean,
  newWorktreeBranch: Schema.String,
  selectedDiffPath: Schema.String,
  diffMode: Schema.Literals(["working", "staged"]),
  diffPatch: Schema.String,
  diffLoading: Schema.Boolean,
  commitMessage: Schema.String,
  gitNotice: Schema.String,
  // Multi-Tab Terminal
  termTabs: Schema.Array(TerminalTabSchema),
  activeTermId: Schema.String,
  termCommand: Schema.String,
  termHistory: Schema.Array(Schema.String),
  termHistoryIdx: Schema.Number,
  // Context & Session & MCP & Permissions
  usage: UsageSchema,
  recentTools: Schema.Array(RecentToolSchema),
  savedPermissions: Schema.Array(SavedPermissionSchema),
  mcpServers: Schema.Array(McpServerSchema),
  mcpConfigPath: Schema.String,
  sessionNotice: Schema.String,
  diagnosticsNotice: Schema.String,
  // Approvals
  pendingPermissions: Schema.Array(PermissionRequestSchema),
  // Command Palette
  paletteOpen: Schema.Boolean,
  paletteQuery: Schema.String,
  paletteFiles: Schema.Array(Schema.String),
  // Settings Modal
  settingsOpen: Schema.Boolean,
  settingsSection: Schema.Literals(["general", "permissions", "mcp", "shortcuts", "about"]),
  // /btw Side Question Modal
  btwOpen: Schema.Boolean,
  btwQuestion: Schema.String,
  btwAnswer: Schema.String,
  btwError: Schema.String,
  btwLoading: Schema.Boolean
})
type DesktopIdeModel = typeof DesktopIdeModel.Type

const DesktopIdeMsg = UiSchema.TaggedEnum({
  Noop: {},
  StateLoaded: {
    platform: Schema.Literals(["electron", "ios", "android", "web"]),
    cwd: Schema.String,
    panelOpen: Schema.Boolean,
    panelWidth: Schema.Number,
    activeTab: Schema.Literals(["files", "review", "terminal", "context"]),
    selectedModel: Schema.String,
    notificationsEnabled: Schema.Boolean,
    interactiveApprovals: Schema.Boolean,
    preferredEditor: Schema.String,
    fontSize: Schema.Number,
    models: Schema.Array(NeonModelOption),
    externalApps: Schema.Array(ExternalAppSchema),
    git: GitSnapshotSchema,
    branches: Schema.Array(Schema.String),
    worktrees: Schema.Array(GitWorktreeSchema),
    usage: UsageSchema,
    recentTools: Schema.Array(RecentToolSchema),
    termTabs: Schema.Array(TerminalTabSchema),
    activeTermId: Schema.String,
    version: Schema.String,
    buildNumber: Schema.String,
    channel: Schema.String,
    electronVersion: Schema.String,
    nodeVersion: Schema.String,
    chromeVersion: Schema.String
  },
  ToggledPanel: {},
  SelectedTab: { tab: Schema.Literals(["files", "review", "terminal", "context"]) },
  ClosedPanel: {},
  ResizedPanel: { width: Schema.Number },
  SelectedModel: { model: Schema.String },
  SelectedEditor: { editorId: Schema.String },
  SelectedFontSize: { size: Schema.Number },
  ToggledNotifications: {},
  ToggledInteractiveApprovals: {},
  RequestedNewWindow: {},
  // Files
  DirFilterChanged: { value: Schema.String },
  RequestedLoadDir: { relDir: Schema.String },
  DirLoaded: { relDir: Schema.String, entries: Schema.Array(FileEntrySchema), error: Schema.String },
  RequestedOpenFile: { relPath: Schema.String },
  FileLoaded: { file: Schema.NullOr(OpenFileSchema), error: Schema.String },
  ClosedOpenFile: {},
  ClosedFileTab: { relPath: Schema.String },
  FileFindChanged: { value: Schema.String },
  StartedFileEdit: {},
  CanceledFileEdit: {},
  FileDraftChanged: { value: Schema.String },
  RequestedSaveFile: {},
  FileSaved: { ok: Schema.Boolean, notice: Schema.String, content: Schema.String, lineCount: Schema.Number, size: Schema.Number },
  RequestedInsertMention: { text: Schema.String },
  RequestedRevealPath: { relPath: Schema.String },
  RequestedOpenInApp: { appId: Schema.String, relPath: Schema.String },
  // Git Review & Worktrees
  RequestedRefreshGit: {},
  GitUpdated: { git: GitSnapshotSchema },
  WorktreesLoaded: { branches: Schema.Array(Schema.String), worktrees: Schema.Array(GitWorktreeSchema) },
  ToggledWorktrees: {},
  NewWorktreeBranchChanged: { value: Schema.String },
  RequestedCreateWorktree: {},
  RequestedSwitchBranch: { branch: Schema.String },
  RequestedSwitchWorkspacePath: { path: Schema.String },
  SelectedDiffFile: { path: Schema.String },
  SelectedDiffMode: { mode: Schema.Literals(["working", "staged"]) },
  DiffLoaded: { path: Schema.String, patch: Schema.String },
  RequestedStageFile: { path: Schema.String },
  RequestedUnstageFile: { path: Schema.String },
  RequestedStageAll: {},
  RequestedUnstageAll: {},
  RequestedDiscardFile: { path: Schema.String, status: Schema.String },
  CommitMessageChanged: { value: Schema.String },
  RequestedCommit: {},
  RequestedInitGit: {},
  GitActionFinished: { notice: Schema.String, git: Schema.NullOr(GitSnapshotSchema) },
  // Multi-Tab Terminal
  TermTabsSynced: { tabs: Schema.Array(TerminalTabSchema), activeTabId: Schema.String },
  SelectedTermTab: { tabId: Schema.String },
  RequestedCreateTermTab: {},
  RequestedCloseTermTab: { tabId: Schema.String },
  TermCommandChanged: { value: Schema.String },
  TermHistoryNav: { dir: Schema.Literals(["prev", "next"]) },
  RequestedRunTermCommand: {},
  RequestedTermInterrupt: {},
  RequestedTermClear: {},
  RequestedTermRestart: {},
  RequestedQuoteTermOutput: {},
  TermDataReceived: { tabId: Schema.String, chunk: Schema.String },
  TermStatusReceived: { tabId: Schema.String, name: Schema.String, running: Schema.Boolean, cwd: Schema.String, shell: Schema.String },
  // Session, MCP, Permissions, Diagnostics
  UsageUpdated: { usage: UsageSchema },
  DiagnosticsUpdated: { usage: UsageSchema, recentTools: Schema.Array(RecentToolSchema) },
  SavedPermissionsLoaded: { permissions: Schema.Array(SavedPermissionSchema) },
  RequestedRemovePermission: { id: Schema.String },
  McpStatusLoaded: { servers: Schema.Array(McpServerSchema), configPath: Schema.String },
  RequestedToggleMcp: { name: Schema.String, connect: Schema.Boolean },
  RequestedOpenConfig: {},
  RequestedCompactSession: {},
  RequestedForkSession: {},
  RequestedRevertSession: {},
  RequestedExportTranscript: {},
  SessionActionFinished: { notice: Schema.String },
  RequestedExportDiagnostics: {},
  DiagnosticsExported: { notice: Schema.String },
  RequestedCheckUpdates: {},
  // Permissions
  PermissionAsked: { request: PermissionRequestSchema },
  PermissionReplied: { id: Schema.String },
  RequestedReplyPermission: {
    id: Schema.String,
    sessionId: Schema.String,
    decision: Schema.Literals(["once", "always", "reject"])
  },
  // Command Palette
  OpenedPalette: {},
  ClosedPalette: {},
  PaletteQueryChanged: { query: Schema.String },
  PaletteFilesLoaded: { files: Schema.Array(Schema.String) },
  PaletteExecutedAction: { action: Schema.String, payload: Schema.String },
  // Settings Modal
  OpenedSettings: { section: Schema.optional(Schema.Literals(["general", "permissions", "mcp", "shortcuts", "about"])) },
  ClosedSettings: {},
  SelectedSettingsSection: { section: Schema.Literals(["general", "permissions", "mcp", "shortcuts", "about"]) },
  RequestedLogout: {},
  // /btw Side Question
  OpenedBtw: {},
  ClosedBtw: {},
  BtwQuestionChanged: { value: Schema.String },
  RequestedSubmitBtw: {},
  BtwAnswered: { answer: Schema.String, error: Schema.String },
  // Host sync & shortcuts
  HostCwdChanged: { cwd: Schema.String },
  ExternalPrefsSynced: {
    selectedModel: Schema.optional(Schema.String),
    interactiveApprovals: Schema.optional(Schema.Boolean)
  },
  ShortcutReceived: {
    action: Schema.Literals([
      "toggle-panel",
      "panel-files",
      "panel-review",
      "panel-terminal",
      "panel-context",
      "command-palette",
      "open-settings",
      "open-btw"
    ])
  }
})
type DesktopIdeMsg = typeof DesktopIdeMsg.Type

export const DesktopIdeEvents = UiSchema.TaggedEnum({
  RequestedInsertMention: { text: Schema.String },
  RequestedNewChat: {},
  RequestedPickFolder: {},
  RequestedOpenSettings: {},
  PreferencesSynced: {
    selectedModel: Schema.String,
    interactiveApprovals: Schema.Boolean,
    models: Schema.Array(NeonModelOption)
  }
})

const EMPTY_GIT: typeof GitSnapshotSchema.Type = {
  isGitRepo: false,
  branch: "",
  totalAdditions: 0,
  totalDeletions: 0,
  files: []
}

const EMPTY_USAGE: typeof UsageSchema.Type = {
  sessionId: "",
  model: "google/gemini-4-neon",
  inputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0
}

const parseGitSnapshot = (raw: unknown): typeof GitSnapshotSchema.Type => {
  if (typeof raw !== "object" || raw === null) return EMPTY_GIT
  const rec = raw as Record<string, unknown>
  const files = Array.isArray(rec["files"])
    ? rec["files"]
        .filter((f): f is Record<string, unknown> => typeof f === "object" && f !== null)
        .map((f) => ({
          path: String(f["path"] ?? ""),
          status: String(f["status"] ?? "modified"),
          staged: f["staged"] === true,
          unstaged: f["unstaged"] === true,
          additions: Number(f["additions"] ?? 0) || 0,
          deletions: Number(f["deletions"] ?? 0) || 0
        }))
    : []
  return {
    isGitRepo: rec["isGitRepo"] === true,
    branch: String(rec["branch"] ?? ""),
    totalAdditions: Number(rec["totalAdditions"] ?? 0) || 0,
    totalDeletions: Number(rec["totalDeletions"] ?? 0) || 0,
    files
  }
}

const parseWorktrees = (raw: unknown): Array<typeof GitWorktreeSchema.Type> => {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((w): w is Record<string, unknown> => typeof w === "object" && w !== null)
    .map((w) => ({
      path: String(w["path"] ?? ""),
      branch: String(w["branch"] ?? ""),
      head: String(w["head"] ?? ""),
      isCurrent: w["isCurrent"] === true
    }))
}

const parseTerminalTabs = (raw: unknown): Array<typeof TerminalTabSchema.Type> => {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((t): t is Record<string, unknown> => typeof t === "object" && t !== null)
    .map((t) => ({
      id: String(t["id"] ?? "term-1"),
      name: String(t["name"] ?? "Terminal 1"),
      running: t["running"] === true,
      cwd: String(t["cwd"] ?? ""),
      shell: String(t["shell"] ?? ""),
      scrollback: String(t["scrollback"] ?? "")
    }))
}

const parseUsageSnapshot = (raw: unknown): typeof UsageSchema.Type => {
  if (typeof raw !== "object" || raw === null) return EMPTY_USAGE
  const rec = raw as Record<string, unknown>
  return {
    sessionId: String(rec["sessionId"] ?? ""),
    model: String(rec["model"] ?? "google/gemini-4-neon"),
    inputTokens: Number(rec["inputTokens"] ?? 0) || 0,
    outputTokens: Number(rec["outputTokens"] ?? 0) || 0,
    reasoningTokens: Number(rec["reasoningTokens"] ?? 0) || 0,
    cacheReadTokens: Number(rec["cacheReadTokens"] ?? 0) || 0,
    cacheWriteTokens: Number(rec["cacheWriteTokens"] ?? 0) || 0,
    costUsd: Number(rec["costUsd"] ?? 0) || 0
  }
}

const parseRecentTools = (raw: unknown): Array<typeof RecentToolSchema.Type> => {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((t): t is Record<string, unknown> => typeof t === "object" && t !== null)
    .map((t) => ({
      name: String(t["name"] ?? "tool"),
      command: String(t["command"] ?? ""),
      ok: t["ok"] !== false,
      atMs: Number(t["atMs"] ?? 0) || 0
    }))
}

const parseSavedPermissions = (raw: unknown): Array<typeof SavedPermissionSchema.Type> => {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null)
    .map((p) => ({
      id: String(p["id"] ?? ""),
      action: String(p["action"] ?? ""),
      resource: String(p["resource"] ?? "")
    }))
}

const parseMcpServers = (raw: unknown): Array<typeof McpServerSchema.Type> => {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((s): s is Record<string, unknown> => typeof s === "object" && s !== null)
    .map((s) => ({
      name: String(s["name"] ?? ""),
      status: String(s["status"] ?? "unknown"),
      error: String(s["error"] ?? "")
    }))
}

// ---------------------------------------------------------------------------
// Self-contained Effect UI Commands (`R = never` via `Command.make`)
// ---------------------------------------------------------------------------

const SaveIdePrefsCmd = Command.make(
  "desktopIde/SavePrefs",
  {
    args: {
      panelOpen: Schema.optional(Schema.Boolean),
      panelWidth: Schema.optional(Schema.Number),
      activePanelTab: Schema.optional(Schema.Literals(["files", "review", "terminal", "context"])),
      selectedModel: Schema.optional(Schema.String),
      notificationsEnabled: Schema.optional(Schema.Boolean),
      interactiveApprovals: Schema.optional(Schema.Boolean),
      preferredEditor: Schema.optional(Schema.String),
      fontSize: Schema.optional(Schema.Number)
    }
  },
  (input) =>
    Effect.promise(async () => {
      await invokeIde("ideSetPrefs", input as unknown as Record<string, unknown>)
      return DesktopIdeMsg.Noop()
    })
)

const NewWindowCmd = Command.make("desktopIde/NewWindow", { args: {} }, () =>
  Effect.promise(async () => {
    await invokeIde("ideNewWindow")
    return DesktopIdeMsg.Noop()
  })
)

const LoadDirCmd = Command.make(
  "desktopIde/LoadDir",
  { args: { relDir: Schema.String }, mode: "switch" },
  ({ relDir }) =>
    Effect.promise(async () => {
      const res = await invokeIde<Record<string, unknown>>("ideListDir", { relDir })
      if (!res || res["ok"] !== true) {
        return DesktopIdeMsg.DirLoaded({
          relDir,
          entries: [],
          error: String(res?.["error"] ?? "Unable to read workspace directory.")
        })
      }
      const entries = Array.isArray(res["entries"])
        ? res["entries"]
            .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
            .map((e) => ({
              name: String(e["name"] ?? ""),
              relPath: String(e["relPath"] ?? ""),
              isDir: e["isDir"] === true,
              size: Number(e["size"] ?? 0) || 0
            }))
        : []
      return DesktopIdeMsg.DirLoaded({
        relDir: String(res["relDir"] ?? relDir),
        entries,
        error: ""
      })
    })
)

const ReadFileCmd = Command.make(
  "desktopIde/ReadFile",
  { args: { relPath: Schema.String }, mode: "switch" },
  ({ relPath }) =>
    Effect.promise(async () => {
      const res = await invokeIde<Record<string, unknown>>("ideReadFile", { relPath })
      if (!res || res["ok"] !== true) {
        return DesktopIdeMsg.FileLoaded({
          file: null,
          error: String(res?.["error"] ?? "Unable to read file.")
        })
      }
      return DesktopIdeMsg.FileLoaded({
        file: {
          relPath: String(res["relPath"] ?? relPath),
          content: String(res["content"] ?? ""),
          truncated: res["truncated"] === true,
          binary: res["binary"] === true,
          lineCount: Number(res["lineCount"] ?? 0) || 0,
          size: Number(res["size"] ?? 0) || 0
        },
        error: ""
      })
    })
)

const SaveFileCmd = Command.make(
  "desktopIde/SaveFile",
  { args: { relPath: Schema.String, content: Schema.String } },
  ({ relPath, content }) =>
    Effect.promise(async () => {
      const res = await invokeIde<Record<string, unknown>>("ideWriteFile", { relPath, content })
      if (!res || res["ok"] !== true) {
        return DesktopIdeMsg.FileSaved({
          ok: false,
          notice: String(res?.["error"] ?? "Failed to save file."),
          content,
          lineCount: 0,
          size: 0
        })
      }
      return DesktopIdeMsg.FileSaved({
        ok: true,
        notice: `Saved ${relPath}`,
        content,
        lineCount: Number(res["lineCount"] ?? 0) || 0,
        size: Number(res["size"] ?? 0) || 0
      })
    })
)

const RevealPathCmd = Command.make(
  "desktopIde/RevealPath",
  { args: { relPath: Schema.String } },
  ({ relPath }) =>
    Effect.promise(async () => {
      await invokeIde("ideRevealPath", { relPath })
      return DesktopIdeMsg.Noop()
    })
)

const OpenInAppCmd = Command.make(
  "desktopIde/OpenInApp",
  { args: { appId: Schema.String, relPath: Schema.String } },
  ({ appId, relPath }) =>
    Effect.promise(async () => {
      await invokeIde("ideOpenInApp", { appId, relPath })
      return DesktopIdeMsg.Noop()
    })
)

const RefreshGitCmd = Command.make("desktopIde/RefreshGit", { args: {}, mode: "switch" }, () =>
  Effect.promise(async () => {
    const res = await invokeIde<Record<string, unknown>>("ideGitStatus")
    if (!res) return DesktopIdeMsg.Noop()
    return DesktopIdeMsg.GitUpdated({ git: parseGitSnapshot(res["git"]) })
  })
)

const LoadWorktreesCmd = Command.make("desktopIde/LoadWorktrees", { args: {}, mode: "switch" }, () =>
  Effect.promise(async () => {
    const res = await invokeIde<Record<string, unknown>>("ideGitWorktrees")
    const branches = Array.isArray(res?.["branches"])
      ? res["branches"].filter((b): b is string => typeof b === "string")
      : []
    return DesktopIdeMsg.WorktreesLoaded({
      branches,
      worktrees: parseWorktrees(res?.["worktrees"])
    })
  })
)

const LoadDiffCmd = Command.make(
  "desktopIde/LoadDiff",
  { args: { path: Schema.String, mode: Schema.Literals(["working", "staged"]) }, mode: "switch" },
  ({ path, mode }) =>
    Effect.promise(async () => {
      const res = await invokeIde<Record<string, unknown>>("ideGitDiff", { path, mode })
      return DesktopIdeMsg.DiffLoaded({ path, patch: String(res?.["patch"] ?? "") })
    })
)

const GitMutationCmd = Command.make(
  "desktopIde/GitMutation",
  {
    args: {
      op: Schema.Literals([
        "stage",
        "unstage",
        "stage-all",
        "unstage-all",
        "discard",
        "commit",
        "init",
        "switch-branch",
        "create-worktree",
        "switch-path"
      ]),
      path: Schema.optional(Schema.String),
      status: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
      branch: Schema.optional(Schema.String)
    }
  },
  ({ op, path, status, message, branch }) =>
    Effect.promise(async () => {
      let res: Record<string, unknown> | null = null
      let successNotice = ""
      if (op === "stage") res = await invokeIde("ideGitStage", { path })
      else if (op === "unstage") res = await invokeIde("ideGitUnstage", { path })
      else if (op === "stage-all") res = await invokeIde("ideGitStageAll")
      else if (op === "unstage-all") res = await invokeIde("ideGitUnstageAll")
      else if (op === "discard") {
        res = await invokeIde("ideGitDiscard", { path, status })
        successNotice = `Discarded ${path ?? "file"}`
      } else if (op === "commit") {
        res = await invokeIde("ideGitCommit", { message })
        successNotice = "Committed changes."
      } else if (op === "init") {
        res = await invokeIde("ideGitInit")
        successNotice = "Initialized Git repository."
      } else if (op === "switch-branch") {
        res = await invokeIde("ideGitSwitchBranch", { branch })
        successNotice = `Switched to branch ${branch ?? ""}`
      } else if (op === "create-worktree") {
        res = await invokeIde("ideGitCreateWorktree", { branch })
        successNotice = `Created worktree for ${branch ?? ""}`
      } else if (op === "switch-path") {
        res = await invokeIde("ideSwitchFolder", { path })
        successNotice = `Switched workspace to ${path ?? ""}`
      }
      const ok = res?.["ok"] === true
      const notice = ok ? successNotice : String(res?.["error"] ?? "Git action failed.")
      return DesktopIdeMsg.GitActionFinished({
        notice,
        git: res?.["git"] ? parseGitSnapshot(res["git"]) : null
      })
    })
)

const TermOpCmd = Command.make(
  "desktopIde/TermOp",
  {
    args: {
      op: Schema.Literals(["start", "create", "close", "write", "interrupt", "clear", "restart"]),
      tabId: Schema.optional(Schema.String),
      data: Schema.optional(Schema.String)
    }
  },
  ({ op, tabId, data }) =>
    Effect.promise(async () => {
      if (op === "start" || op === "create" || op === "close" || op === "restart") {
        const rpc =
          op === "create"
            ? "ideTermCreate"
            : op === "close"
              ? "ideTermClose"
              : op === "restart"
                ? "ideTermRestart"
                : "ideTermStart"
        const res = await invokeIde<Record<string, unknown>>(rpc, tabId ? { tabId } : undefined)
        const tabs = parseTerminalTabs(res?.["tabs"])
        const activeId =
          String(
            (res?.["tab"] as Record<string, unknown> | undefined)?.["id"] ??
              res?.["activeTabId"] ??
              tabs[0]?.id ??
              ""
          )
        return DesktopIdeMsg.TermTabsSynced({ tabs, activeTabId: activeId })
      }
      if (op === "write") {
        await invokeIde("ideTermWrite", { data: data ?? "", ...(tabId ? { tabId } : {}) })
      } else if (op === "interrupt") {
        await invokeIde("ideTermInterrupt", tabId ? { tabId } : undefined)
      } else if (op === "clear") {
        await invokeIde("ideTermClear", tabId ? { tabId } : undefined)
      }
      return DesktopIdeMsg.Noop()
    })
)

const ReplyPermissionCmd = Command.make(
  "desktopIde/ReplyPermission",
  {
    args: {
      id: Schema.String,
      sessionId: Schema.String,
      decision: Schema.Literals(["once", "always", "reject"])
    }
  },
  ({ id, sessionId, decision }) =>
    Effect.promise(async () => {
      await invokeIde("ideReplyPermission", { id, sessionId, decision })
      return DesktopIdeMsg.PermissionReplied({ id })
    })
)

const LoadSavedPermissionsCmd = Command.make(
  "desktopIde/LoadSavedPermissions",
  { args: {}, mode: "switch" },
  () =>
    Effect.promise(async () => {
      const res = await invokeIde<Record<string, unknown>>("ideSavedPermissions")
      return DesktopIdeMsg.SavedPermissionsLoaded({
        permissions: parseSavedPermissions(res?.["permissions"])
      })
    })
)

const RemovePermissionCmd = Command.make(
  "desktopIde/RemovePermission",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.promise(async () => {
      const res = await invokeIde<Record<string, unknown>>("ideRemovePermission", { id })
      return DesktopIdeMsg.SavedPermissionsLoaded({
        permissions: parseSavedPermissions(res?.["permissions"])
      })
    })
)

const LoadMcpCmd = Command.make("desktopIde/LoadMcp", { args: {}, mode: "switch" }, () =>
  Effect.promise(async () => {
    const res = await invokeIde<Record<string, unknown>>("ideMcpStatus")
    return DesktopIdeMsg.McpStatusLoaded({
      servers: parseMcpServers(res?.["servers"]),
      configPath: String(res?.["configPath"] ?? "")
    })
  })
)

const ToggleMcpCmd = Command.make(
  "desktopIde/ToggleMcp",
  { args: { name: Schema.String, connect: Schema.Boolean } },
  ({ name, connect }) =>
    Effect.promise(async () => {
      const res = await invokeIde<Record<string, unknown>>("ideMcpToggle", { name, connect })
      return DesktopIdeMsg.McpStatusLoaded({
        servers: parseMcpServers(res?.["servers"]),
        configPath: ""
      })
    })
)

const OpenConfigCmd = Command.make("desktopIde/OpenConfig", { args: {} }, () =>
  Effect.promise(async () => {
    await invokeIde("ideOpenConfig")
    return DesktopIdeMsg.Noop()
  })
)

const SessionActionCmd = Command.make(
  "desktopIde/SessionAction",
  { args: { op: Schema.Literals(["compact", "fork", "revert", "export"]) } },
  ({ op }) =>
    Effect.promise(async () => {
      if (op === "compact") {
        const res = await invokeIde<Record<string, unknown>>("ideCompactSession")
        return DesktopIdeMsg.SessionActionFinished({
          notice:
            res?.["ok"] === true
              ? String(res["notice"] ?? "Compacted session context.")
              : String(res?.["error"] ?? "Compact failed.")
        })
      }
      if (op === "fork") {
        const res = await invokeIde<Record<string, unknown>>("ideForkSession")
        return DesktopIdeMsg.SessionActionFinished({
          notice:
            res?.["ok"] === true
              ? String(res["notice"] ?? `Forked session (${String(res["sessionId"] ?? "").slice(0, 12)})`)
              : String(res?.["error"] ?? "Fork failed.")
        })
      }
      if (op === "revert") {
        const res = await invokeIde<Record<string, unknown>>("ideRevertSession", { files: true })
        return DesktopIdeMsg.SessionActionFinished({
          notice:
            res?.["ok"] === true
              ? String(res["notice"] ?? "Reverted last turn.")
              : String(res?.["error"] ?? "Revert failed.")
        })
      }
      const res = await invokeIde<Record<string, unknown>>("ideExportTranscript")
      return DesktopIdeMsg.SessionActionFinished({
        notice:
          res?.["ok"] === true
            ? String(res["notice"] ?? "Copied session transcript Markdown to clipboard.")
            : String(res?.["error"] ?? "Transcript export failed.")
      })
    })
)

const AskBtwCmd = Command.make(
  "desktopIde/AskBtw",
  { args: { question: Schema.String }, mode: "switch" },
  ({ question }) =>
    Effect.promise(async () => {
      const res = await invokeIde<Record<string, unknown>>("ideAskBtw", { question })
      if (res?.["ok"] === true) {
        return DesktopIdeMsg.BtwAnswered({ answer: String(res["answer"] ?? ""), error: "" })
      }
      return DesktopIdeMsg.BtwAnswered({
        answer: "",
        error: String(res?.["error"] ?? "Side question failed.")
      })
    })
)

const SearchFilesCmd = Command.make(
  "desktopIde/SearchFiles",
  { args: { query: Schema.String }, mode: "switch" },
  ({ query }) =>
    Effect.promise(async () => {
      const res = await invokeIde<Record<string, unknown>>("ideSearchFiles", { query, limit: 30 })
      const files = Array.isArray(res?.["files"])
        ? res["files"].filter((f): f is string => typeof f === "string")
        : []
      return DesktopIdeMsg.PaletteFilesLoaded({ files })
    })
)

const ExportDiagnosticsCmd = Command.make("desktopIde/ExportDiagnostics", { args: {} }, () =>
  Effect.promise(async () => {
    const res = await invokeIde<Record<string, unknown>>("ideExportDiagnostics")
    if (res?.["ok"] === true) {
      return DesktopIdeMsg.DiagnosticsExported({
        notice: String(res["notice"] ?? `Saved diagnostics to ${String(res["path"] ?? "file")}`)
      })
    }
    if (res?.["canceled"] === true) {
      return DesktopIdeMsg.DiagnosticsExported({ notice: "" })
    }
    return DesktopIdeMsg.DiagnosticsExported({
      notice: String(res?.["error"] ?? "Diagnostics export failed.")
    })
  })
)

const CheckUpdatesCmd = Command.make("desktopIde/CheckUpdates", { args: {} }, () =>
  Effect.promise(async () => {
    await invokeIde("ideCheckUpdate")
    return DesktopIdeMsg.Noop()
  })
)

const LogoutCmd = Command.make("desktopIde/Logout", { args: {} }, () =>
  Effect.promise(async () => {
    const res = await invokeIde<Record<string, unknown>>("ideLogout")
    if (res?.["ok"] !== true) {
      // Fallback: invoke native bare authLogout directly or sign out web session.
      const win = typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : null
      const post = win?.["__oaDesktopPostMessage"]
      const wk = (
        win?.["webkit"] as { messageHandlers?: { oaDesktop?: { postMessage: (m: unknown) => void } } } | undefined
      )?.messageHandlers?.oaDesktop
      const msg = { method: "authLogout", id: `logout_${Date.now()}` }
      if (typeof post === "function") {
        ;(post as (m: unknown) => void)(msg)
      } else if (wk) {
        wk.postMessage(msg)
      } else if (typeof fetch === "function") {
        await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => undefined)
        if (typeof window !== "undefined") window.location.reload()
      }
    }
    return DesktopIdeMsg.ClosedSettings()
  })
)

const ideEventsSubscription = Subscription.make(
  "openagents/DesktopIdeEvents",
  Stream.callback<DesktopIdeMsg>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const bridge = getIdeBridge()

        void invokeIde<Record<string, unknown>>("ideGetState").then((res) => {
          if (!res) return
          const platform: IdePlatform =
            res["platform"] === "android" || bridge?.platform === "android"
              ? "android"
              : res["platform"] === "ios" || bridge?.platform === "ios"
                ? "ios"
                : res["platform"] === "web" || bridge?.platform === "web"
                  ? "web"
                  : "electron"
          const prefs = (res["prefs"] ?? {}) as Record<string, unknown>
          const diag = (res["diagnostics"] ?? {}) as Record<string, unknown>
          const versions = (res["versions"] ?? {}) as Record<string, unknown>
          const rawTab = String(prefs["activePanelTab"] ?? "review")
          const activeTab: DesktopIdeTab =
            rawTab === "files" || rawTab === "review" || rawTab === "terminal" || rawTab === "context"
              ? rawTab
              : "review"
          const panelWidth = Math.max(300, Math.min(760, Number(prefs["panelWidth"] ?? 440) || 440))
          const fontSize = Math.max(11, Math.min(18, Number(prefs["fontSize"] ?? 13) || 13))
          applyDockCssVars(panelWidth, fontSize)
          const models: Array<NeonModelOption> = Array.isArray(res["models"])
            ? res["models"]
                .filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null)
                .map((m) => ({
                  id: String(m["id"] ?? "google/gemini-4-neon"),
                  name: String(m["name"] ?? "Gemini 4 Neon"),
                  contextLimit: Number(m["contextLimit"] ?? 1_000_000) || 1_000_000,
                  outputLimit: Number(m["outputLimit"] ?? 65_536) || 65_536,
                  ...(typeof m["local"] === "boolean" ? { local: m["local"] } : {}),
                  ...(typeof m["ready"] === "boolean" ? { ready: m["ready"] } : {})
                }))
            : []
          const externalApps = Array.isArray(res["externalApps"])
            ? res["externalApps"]
                .filter((a): a is Record<string, unknown> => typeof a === "object" && a !== null)
                .map((a) => ({
                  id: String(a["id"] ?? ""),
                  name: String(a["name"] ?? ""),
                  kind: String(a["kind"] ?? "editor")
                }))
            : []
          const branches = Array.isArray(res["branches"])
            ? res["branches"].filter((b): b is string => typeof b === "string")
            : []
          const termTabs = parseTerminalTabs(res["terminalTabs"])
          const activeTermId = String(res["activeTerminalId"] ?? termTabs[0]?.id ?? "")

          Queue.offerUnsafe(
            queue,
            DesktopIdeMsg.StateLoaded({
              platform,
              cwd: String(res["cwd"] ?? ""),
              panelOpen: prefs["panelOpen"] === true,
              panelWidth,
              activeTab,
              selectedModel: String(prefs["selectedModel"] ?? "google/gemini-4-neon"),
              notificationsEnabled: prefs["notificationsEnabled"] !== false,
              interactiveApprovals: prefs["interactiveApprovals"] === true,
              preferredEditor: String(prefs["preferredEditor"] ?? externalApps[0]?.id ?? "cursor"),
              fontSize,
              models,
              externalApps,
              git: parseGitSnapshot(res["git"]),
              branches,
              worktrees: parseWorktrees(res["worktrees"]),
              usage: parseUsageSnapshot(diag["usage"]),
              recentTools: parseRecentTools(diag["recentTools"]),
              termTabs,
              activeTermId,
              version: String(res["version"] ?? "1.0.0"),
              buildNumber: String(res["buildNumber"] ?? ""),
              channel: String(res["channel"] ?? "prod"),
              electronVersion: String(versions["electron"] ?? ""),
              nodeVersion: String(versions["node"] ?? ""),
              chromeVersion: String(versions["chrome"] ?? "")
            })
          )
        })

        const unsubIpc = bridge?.onIdeEvent?.((raw) => {
          if (typeof raw !== "object" || raw === null) return
          const ev = raw as Record<string, unknown>
          const kind = String(ev["kind"] ?? "")
          if (kind === "git") {
            Queue.offerUnsafe(queue, DesktopIdeMsg.GitUpdated({ git: parseGitSnapshot(ev["snapshot"]) }))
          } else if (kind === "term_data") {
            const chunk = String(ev["chunk"] ?? "")
            const tabId = String(ev["tabId"] ?? "")
            if (chunk) Queue.offerUnsafe(queue, DesktopIdeMsg.TermDataReceived({ tabId, chunk }))
          } else if (kind === "term_status") {
            const st = (ev["status"] ?? {}) as Record<string, unknown>
            Queue.offerUnsafe(
              queue,
              DesktopIdeMsg.TermStatusReceived({
                tabId: String(st["tabId"] ?? ""),
                name: String(st["name"] ?? "Terminal"),
                running: st["running"] === true,
                cwd: String(st["cwd"] ?? ""),
                shell: String(st["shell"] ?? "")
              })
            )
          } else if (kind === "permission_asked") {
            const req = (ev["request"] ?? {}) as Record<string, unknown>
            const id = String(req["id"] ?? "")
            if (id) {
              Queue.offerUnsafe(
                queue,
                DesktopIdeMsg.PermissionAsked({
                  request: {
                    id,
                    sessionId: String(req["sessionId"] ?? ""),
                    action: String(req["action"] ?? "tool"),
                    resources: Array.isArray(req["resources"])
                      ? req["resources"].filter((r): r is string => typeof r === "string")
                      : [],
                    message: String(req["message"] ?? "")
                  }
                })
              )
            }
          } else if (kind === "permission_replied") {
            const id = String(ev["id"] ?? "")
            if (id) Queue.offerUnsafe(queue, DesktopIdeMsg.PermissionReplied({ id }))
          } else if (kind === "usage") {
            Queue.offerUnsafe(queue, DesktopIdeMsg.UsageUpdated({ usage: parseUsageSnapshot(ev["usage"]) }))
          } else if (kind === "diagnostics") {
            const diag = (ev["diagnostics"] ?? {}) as Record<string, unknown>
            Queue.offerUnsafe(
              queue,
              DesktopIdeMsg.DiagnosticsUpdated({
                usage: parseUsageSnapshot(diag["usage"]),
                recentTools: parseRecentTools(diag["recentTools"])
              })
            )
          } else if (kind === "cwd") {
            const cwd = String(ev["cwd"] ?? "")
            if (cwd) Queue.offerUnsafe(queue, DesktopIdeMsg.HostCwdChanged({ cwd }))
          }
        })

        const onShortcut = (action: IdeShortcutAction) => {
          Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action }))
        }
        shortcutListeners.add(onShortcut)

        const onExternalPrefs = (patch: DesktopIdeExternalPrefsPatch) => {
          Queue.offerUnsafe(
            queue,
            DesktopIdeMsg.ExternalPrefsSynced({
              ...(patch.selectedModel !== undefined ? { selectedModel: patch.selectedModel } : {}),
              ...(patch.interactiveApprovals !== undefined
                ? { interactiveApprovals: patch.interactiveApprovals }
                : {})
            })
          )
        }
        externalPrefsListeners.add(onExternalPrefs)

        // Drag-to-resize left edge of `.oa-ide-dock`
        let draggingResize = false
        let latestWidth = 440
        const onMouseDown = (e: MouseEvent) => {
          const target = e.target
          if (target instanceof Element && target.closest("[data-ide-resize-handle='true']")) {
            e.preventDefault()
            draggingResize = true
            document.body.style.cursor = "col-resize"
            document.body.style.userSelect = "none"
          }
        }
        const onMouseMove = (e: MouseEvent) => {
          if (!draggingResize) return
          const w = Math.max(300, Math.min(760, Math.round(window.innerWidth - e.clientX)))
          latestWidth = w
          document.documentElement.style.setProperty("--oa-ide-dock-width", `${w}px`)
        }
        const onMouseUp = () => {
          if (!draggingResize) return
          draggingResize = false
          document.body.style.cursor = ""
          document.body.style.userSelect = ""
          Queue.offerUnsafe(queue, DesktopIdeMsg.ResizedPanel({ width: latestWidth }))
        }

        const onKeyDown = (e: KeyboardEvent) => {
          const mod = e.metaKey || e.ctrlKey
          if (!mod || e.altKey) return
          const key = e.key.toLowerCase()
          if (key === "," && !e.shiftKey) {
            e.preventDefault()
            Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action: "open-settings" }))
            return
          }
          if (!ENABLE_IDE_WORKBENCH_UI) return
          if (key === "k" && e.shiftKey) {
            e.preventDefault()
            Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action: "open-btw" }))
          } else if (key === "k" && !e.shiftKey) {
            e.preventDefault()
            Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action: "command-palette" }))
          } else if (key === "j" && !e.shiftKey) {
            e.preventDefault()
            Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action: "toggle-panel" }))
          } else if (key === "1" && !e.shiftKey) {
            e.preventDefault()
            Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action: "panel-files" }))
          } else if (key === "2" && !e.shiftKey) {
            e.preventDefault()
            Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action: "panel-review" }))
          } else if (key === "3" && !e.shiftKey) {
            e.preventDefault()
            Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action: "panel-terminal" }))
          } else if (key === "4" && !e.shiftKey) {
            e.preventDefault()
            Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action: "panel-context" }))
          }
        }
        if (typeof window !== "undefined") {
          window.addEventListener("keydown", onKeyDown)
          window.addEventListener("mousedown", onMouseDown)
          window.addEventListener("mousemove", onMouseMove)
          window.addEventListener("mouseup", onMouseUp)
        }
        return { unsubIpc, onShortcut, onExternalPrefs, onKeyDown, onMouseDown, onMouseMove, onMouseUp }
      }),
      ({ unsubIpc, onShortcut, onExternalPrefs, onKeyDown, onMouseDown, onMouseMove, onMouseUp }) =>
        Effect.sync(() => {
          unsubIpc?.()
          shortcutListeners.delete(onShortcut)
          externalPrefsListeners.delete(onExternalPrefs)
          if (typeof window !== "undefined") {
            window.removeEventListener("keydown", onKeyDown)
            window.removeEventListener("mousedown", onMouseDown)
            window.removeEventListener("mousemove", onMouseMove)
            window.removeEventListener("mouseup", onMouseUp)
          }
        })
    )
  )
)

const formatCompactNumber = (n: number): string => {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

const formatBytes = (bytes: number): string => {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

const shortModelLabel = (modelId: string, models: ReadonlyArray<NeonModelOption>): string => {
  const found = models.find((m) => m.id === modelId)
  if (found) return found.name
  const tail = modelId.split("/").pop() ?? modelId
  return tail || "Gemini 4 Neon"
}

const statusGlyph = (status: string): string => {
  switch (status) {
    case "added":
      return "A"
    case "deleted":
      return "D"
    case "renamed":
      return "R"
    case "untracked":
      return "?"
    default:
      return "M"
  }
}

interface PaletteActionItem {
  readonly id: string
  readonly label: string
  readonly subtitle: string
  readonly icon: IconName
  readonly payload: string
  readonly shortcut?: string | undefined
}

const buildPaletteActions = (model: DesktopIdeModel): ReadonlyArray<PaletteActionItem> => {
  const isMobile = model.platform === "ios" || model.platform === "android"
  const isCloud = model.platform !== "electron"
  const preferredApp = model.externalApps.find((a) => a.id === model.preferredEditor) ?? model.externalApps[0]
  const base: Array<PaletteActionItem> = [
    { id: "new-chat", label: "New Chat", subtitle: "Start a fresh conversation", icon: "square-pen", payload: "", shortcut: isMobile ? undefined : "⌘N" },
    ...(!isCloud
      ? [{ id: "new-window", label: "New Window", subtitle: "Open an additional OpenAgents window", icon: "maximize-2" as IconName, payload: "", shortcut: "⌘⇧N" }]
      : []),
    { id: "btw", label: "Quick Side Question (/btw)", subtitle: "Ask Neon a side question without polluting this chat", icon: "message-square", payload: "", shortcut: isMobile ? undefined : "⌘⇧K" },
    { id: "settings", label: "Open Settings", subtitle: isMobile ? "Model, permissions, MCP & account" : "Model, permissions, MCP, shortcuts & diagnostics", icon: "settings", payload: "", shortcut: isMobile ? undefined : "⌘," },
    ...(!isCloud
      ? [
          { id: "pick-folder", label: "Open Folder…", subtitle: model.cwd || "Choose workspace directory", icon: "folder" as IconName, payload: "", shortcut: "⌘O" },
          ...(preferredApp
            ? [{ id: "open-app", label: `Open Workspace in ${preferredApp.name}`, subtitle: model.cwd, icon: "external-link" as IconName, payload: preferredApp.id }]
            : []),
          { id: "reveal-folder", label: "Reveal Workspace in Finder", subtitle: model.cwd || "Open in file manager", icon: "external-link" as IconName, payload: "" }
        ]
      : []),
    { id: "tab", label: "Open Files", subtitle: "Browse, search & edit workspace files", icon: "file-code", payload: "files", shortcut: isMobile ? undefined : "⌘1" },
    { id: "tab", label: "Open Review & Git Diff", subtitle: model.git.branch ? `Branch: ${model.git.branch}` : "Inspect workspace diffs & worktrees", icon: "git-diff", payload: "review", shortcut: isMobile ? undefined : "⌘2" },
    { id: "tab", label: "Open Terminal", subtitle: "Interactive multi-tab workspace shell", icon: "terminal", payload: "terminal", shortcut: isMobile ? undefined : "⌘3" },
    { id: "new-term", label: "New Terminal Tab", subtitle: "Spawn another shell tab in this workspace", icon: "plus", payload: "" },
    { id: "tab", label: "Open Context & Usage", subtitle: "Model, tokens, session actions & MCP", icon: "activity", payload: "context", shortcut: isMobile ? undefined : "⌘4" },
    { id: "compact", label: "Compact Session Context", subtitle: isCloud ? "Generate handoff summary via Gemini 4 Neon" : "Summarize history via OpenCode compaction", icon: "layers", payload: "" },
    { id: "fork", label: "Fork Current Session", subtitle: "Branch the session from here", icon: "git-fork", payload: "" },
    { id: "revert", label: "Revert Last Turn", subtitle: "Undo the latest turn", icon: "undo-2", payload: "" },
    { id: "export-md", label: "Copy Transcript Markdown", subtitle: "Copy full session transcript to clipboard", icon: "copy", payload: "" },
    ...(!isCloud
      ? [{ id: "open-config", label: "Open opencode.json Config", subtitle: "Edit OpenCode MCP and provider config", icon: "code" as IconName, payload: "" }]
      : []),
    { id: "toggle-panel", label: model.panelOpen ? "Hide Workspace Panel" : "Show Workspace Panel", subtitle: "Toggle workspace panel", icon: "panel-right", payload: "", shortcut: isMobile ? undefined : "⌘J" },
    { id: "export-diag", label: isMobile ? "Share Diagnostics…" : isCloud ? "Download Diagnostics…" : "Export Diagnostics…", subtitle: isMobile ? "Share sanitized JSON diagnostics bundle" : "Download sanitized JSON diagnostics bundle", icon: "download", payload: "" },
    { id: "check-updates", label: model.platform === "android" ? "Check App Updates" : isMobile ? "Check TestFlight Updates" : isCloud ? "Reload Web App" : "Check for Updates", subtitle: `Version ${model.version}`, icon: "refresh", payload: "" },
    { id: "logout", label: "Log Out", subtitle: "Sign out of your OpenAgents account on this device", icon: "log-out", payload: "" }
  ]

  for (const m of model.models) {
    base.push({
      id: "model",
      label: `Use Model: ${m.name}`,
      subtitle: m.id === model.selectedModel ? `${m.id} (active)` : m.id,
      icon: "sparkles",
      payload: m.id
    })
  }
  return base
}

const KEYBOARD_SHORTCUTS: ReadonlyArray<{ readonly label: string; readonly keys: string }> = [
  { label: "Command Palette", keys: "⌘K" },
  { label: "Quick Side Question (/btw)", keys: "⌘⇧K" },
  { label: "Settings", keys: "⌘," },
  { label: "Toggle Sidebar", keys: "⌘B" },
  { label: "Toggle Workspace Panel", keys: "⌘J" },
  { label: "Files Panel", keys: "⌘1" },
  { label: "Review & Git Diff", keys: "⌘2" },
  { label: "Terminal Panel", keys: "⌘3" },
  { label: "Context & Usage", keys: "⌘4" },
  { label: "New Chat", keys: "⌘N" },
  { label: "New Window", keys: "⌘⇧N" },
  { label: "Open Folder", keys: "⌘O" },
  { label: "Reveal Workspace in Finder", keys: "⌘⇧R" }
]

const activationCommandForTab = (tab: DesktopIdeTab, relDir: string) => {
  if (tab === "files") return LoadDirCmd.make({ relDir })
  if (tab === "review") return RefreshGitCmd.make({})
  if (tab === "terminal") return TermOpCmd.make({ op: "start" })
  if (tab === "context") return LoadMcpCmd.make({})
  return null
}

export const DesktopIdeWorkbench = Html.component({
  name: "DesktopIdeWorkbench",
  props: DesktopIdeProps,
  model: DesktopIdeModel,
  message: DesktopIdeMsg,
  events: DesktopIdeEvents,
  restore: false
}).make({
  init: ({ props }) => ({
    platform:
      getIdeBridge()?.platform === "android"
        ? ("android" as const)
        : getIdeBridge()?.platform === "ios"
          ? ("ios" as const)
          : getIdeBridge()?.platform === "web"
            ? ("web" as const)
            : ("electron" as const),
    cwd: props.cwd,
    panelOpen: false,
    panelWidth: 440,
    activeTab: "review" as const,
    selectedModel: "google/gemini-4-neon",
    notificationsEnabled: true,
    interactiveApprovals: false,
    preferredEditor: "cursor",
    fontSize: 13,
    models: [
      {
        id: "google/gemini-4-neon",
        name: "Gemini 4 Neon",
        contextLimit: 1_000_000,
        outputLimit: 65_536
      }
    ],
    externalApps: [],
    version: "1.0.0",
    buildNumber: "",
    channel: "prod",
    electronVersion: "",
    nodeVersion: "",
    chromeVersion: "",
    currentRelDir: "",
    dirFilter: "",
    dirEntries: [],
    openTabs: [],
    openFile: null,
    fileFindQuery: "",
    fileEditing: false,
    fileDraft: "",
    fileNotice: "",
    fileError: "",
    git: EMPTY_GIT,
    branches: [],
    worktrees: [],
    worktreesOpen: false,
    newWorktreeBranch: "",
    selectedDiffPath: "",
    diffMode: "working" as const,
    diffPatch: "",
    diffLoading: false,
    commitMessage: "",
    gitNotice: "",
    termTabs: [],
    activeTermId: "",
    termCommand: "",
    termHistory: [],
    termHistoryIdx: -1,
    usage: EMPTY_USAGE,
    recentTools: [],
    savedPermissions: [],
    mcpServers: [],
    mcpConfigPath: "",
    sessionNotice: "",
    diagnosticsNotice: "",
    pendingPermissions: [],
    paletteOpen: false,
    paletteQuery: "",
    paletteFiles: [],
    settingsOpen: false,
    settingsSection: "general" as const,
    btwOpen: false,
    btwQuestion: "",
    btwAnswer: "",
    btwError: "",
    btwLoading: false
  }),
  subscriptions: () => [ideEventsSubscription],
  update: {
    Noop: ($) => $.model,

    StateLoaded: ($, msg) => {
      const ideDockEnabled = $.props.ideDockEnabled ?? ENABLE_IDE_WORKBENCH_UI
      const resolvedModels = msg.models.length > 0 ? [...msg.models] : [...$.model.models]
      const nextPanelOpen = ideDockEnabled ? msg.panelOpen : false
      const next = $.evolve({
        platform: msg.platform,
        cwd: msg.cwd || $.model.cwd,
        panelOpen: nextPanelOpen,
        panelWidth: msg.panelWidth,
        activeTab: msg.activeTab,
        selectedModel: msg.selectedModel,
        notificationsEnabled: msg.notificationsEnabled,
        interactiveApprovals: msg.interactiveApprovals,
        preferredEditor: msg.preferredEditor,
        fontSize: msg.fontSize,
        models: resolvedModels,
        externalApps: [...msg.externalApps],
        git: msg.git,
        branches: [...msg.branches],
        worktrees: [...msg.worktrees],
        usage: msg.usage,
        recentTools: [...msg.recentTools],
        termTabs: [...msg.termTabs],
        activeTermId: msg.activeTermId,
        version: msg.version,
        buildNumber: msg.buildNumber,
        channel: msg.channel,
        electronVersion: msg.electronVersion,
        nodeVersion: msg.nodeVersion,
        chromeVersion: msg.chromeVersion
      }).emit(
        DesktopIdeEvents.PreferencesSynced({
          selectedModel: msg.selectedModel,
          interactiveApprovals: msg.interactiveApprovals,
          models: resolvedModels
        })
      )
      if (nextPanelOpen) {
        const cmd = activationCommandForTab(msg.activeTab, $.model.currentRelDir)
        if (cmd) return next.run(cmd)
      }
      return next
    },

    ToggledPanel: ($) => {
      const panelOpen = !$.model.panelOpen
      let tr = $.evolve({ panelOpen }).run(SaveIdePrefsCmd.make({ panelOpen }))
      if (panelOpen) {
        const cmd = activationCommandForTab($.model.activeTab, $.model.currentRelDir)
        if (cmd) tr = tr.run(cmd)
      }
      return tr
    },

    ClosedPanel: ($) =>
      $.evolve({ panelOpen: false }).run(SaveIdePrefsCmd.make({ panelOpen: false })),

    ResizedPanel: ($, { width }) => {
      const clamped = Math.max(300, Math.min(760, Math.round(width)))
      applyDockCssVars(clamped, $.model.fontSize)
      return $.evolve({ panelWidth: clamped }).run(SaveIdePrefsCmd.make({ panelWidth: clamped }))
    },

    SelectedTab: ($, { tab }) => {
      const panelOpen = !($.model.panelOpen && $.model.activeTab === tab)
      let tr = $.evolve({ panelOpen, activeTab: tab }).run(
        SaveIdePrefsCmd.make({ panelOpen, activePanelTab: tab })
      )
      if (panelOpen) {
        const cmd = activationCommandForTab(tab, $.model.currentRelDir)
        if (cmd) tr = tr.run(cmd)
        if (tab === "review") tr = tr.run(LoadWorktreesCmd.make({}))
      }
      return tr
    },

    SelectedModel: ($, { model }) =>
      $.evolve({ selectedModel: model })
        .emit(
          DesktopIdeEvents.PreferencesSynced({
            selectedModel: model,
            interactiveApprovals: $.model.interactiveApprovals,
            models: [...$.model.models]
          })
        )
        .run(SaveIdePrefsCmd.make({ selectedModel: model })),

    SelectedEditor: ($, { editorId }) =>
      $.evolve({ preferredEditor: editorId }).run(SaveIdePrefsCmd.make({ preferredEditor: editorId })),

    SelectedFontSize: ($, { size }) => {
      const clamped = Math.max(11, Math.min(18, Math.round(size)))
      applyDockCssVars($.model.panelWidth, clamped)
      return $.evolve({ fontSize: clamped }).run(SaveIdePrefsCmd.make({ fontSize: clamped }))
    },

    ToggledNotifications: ($) => {
      const notificationsEnabled = !$.model.notificationsEnabled
      return $.evolve({ notificationsEnabled }).run(
        SaveIdePrefsCmd.make({ notificationsEnabled })
      )
    },

    ToggledInteractiveApprovals: ($) => {
      const interactiveApprovals = !$.model.interactiveApprovals
      return $.evolve({ interactiveApprovals })
        .emit(
          DesktopIdeEvents.PreferencesSynced({
            selectedModel: $.model.selectedModel,
            interactiveApprovals,
            models: [...$.model.models]
          })
        )
        .run(SaveIdePrefsCmd.make({ interactiveApprovals }))
    },

    RequestedNewWindow: ($) => $.run(NewWindowCmd.make({})),

    // Files
    DirFilterChanged: ($, { value }) => $.evolve({ dirFilter: value }),

    RequestedLoadDir: ($, { relDir }) =>
      $.evolve({ fileError: "", fileNotice: "" }).run(LoadDirCmd.make({ relDir })),

    DirLoaded: ($, { relDir, entries, error }) =>
      $.evolve({ currentRelDir: relDir, dirEntries: [...entries], fileError: error }),

    RequestedOpenFile: ($, { relPath }) => {
      const tabs = $.model.openTabs.includes(relPath)
        ? $.model.openTabs
        : [...$.model.openTabs.slice(-7), relPath]
      return $.evolve({
        openTabs: tabs,
        fileError: "",
        fileNotice: "",
        fileEditing: false,
        fileFindQuery: ""
      }).run(ReadFileCmd.make({ relPath }))
    },

    FileLoaded: ($, { file, error }) =>
      $.evolve({
        openFile: file,
        fileEditing: false,
        fileDraft: file?.content ?? "",
        fileError: error
      }),

    ClosedOpenFile: ($) =>
      $.evolve({ openFile: null, fileEditing: false, fileDraft: "", fileFindQuery: "", fileError: "" }),

    ClosedFileTab: ($, { relPath }) => {
      const remaining = $.model.openTabs.filter((t) => t !== relPath)
      if ($.model.openFile?.relPath !== relPath) {
        return $.evolve({ openTabs: remaining })
      }
      const nextTab = remaining[remaining.length - 1]
      if (nextTab) {
        return $.evolve({ openTabs: remaining, fileEditing: false }).run(
          ReadFileCmd.make({ relPath: nextTab })
        )
      }
      return $.evolve({ openTabs: remaining, openFile: null, fileEditing: false, fileDraft: "" })
    },

    FileFindChanged: ($, { value }) => $.evolve({ fileFindQuery: value }),

    StartedFileEdit: ($) =>
      $.model.openFile && !$.model.openFile.binary && !$.model.openFile.truncated
        ? $.evolve({ fileEditing: true, fileDraft: $.model.openFile.content, fileNotice: "" })
        : $.model,

    CanceledFileEdit: ($) =>
      $.evolve({ fileEditing: false, fileDraft: $.model.openFile?.content ?? "", fileNotice: "" }),

    FileDraftChanged: ($, { value }) => $.evolve({ fileDraft: value }),

    RequestedSaveFile: ($) => {
      if (!$.model.openFile || !$.model.fileEditing) return $.model
      return $.run(
        SaveFileCmd.make({ relPath: $.model.openFile.relPath, content: $.model.fileDraft })
      )
    },

    FileSaved: ($, msg) => {
      if (!msg.ok) return $.evolve({ fileError: msg.notice })
      return $.evolve({
        fileEditing: false,
        fileError: "",
        fileNotice: msg.notice,
        openFile: $.model.openFile
          ? {
              ...$.model.openFile,
              content: msg.content,
              lineCount: msg.lineCount,
              size: msg.size
            }
          : null
      })
    },

    RequestedInsertMention: ($, { text }) =>
      $.emit(DesktopIdeEvents.RequestedInsertMention({ text })),

    RequestedRevealPath: ($, { relPath }) => $.run(RevealPathCmd.make({ relPath })),

    RequestedOpenInApp: ($, { appId, relPath }) =>
      $.run(OpenInAppCmd.make({ appId, relPath })),

    // Git Review & Worktrees
    RequestedRefreshGit: ($) =>
      $.evolve({ gitNotice: "" }).run(RefreshGitCmd.make({})).run(LoadWorktreesCmd.make({})),

    GitUpdated: ($, { git }) => {
      const stillExists =
        $.model.selectedDiffPath.length > 0 &&
        git.files.some((f) => f.path === $.model.selectedDiffPath)
      const nextDiffPath = stillExists ? $.model.selectedDiffPath : (git.files[0]?.path ?? "")
      const shouldFetchDiff =
        $.model.panelOpen && $.model.activeTab === "review" && nextDiffPath.length > 0
      const tr = $.evolve({
        git,
        selectedDiffPath: nextDiffPath,
        diffPatch: nextDiffPath ? $.model.diffPatch : "",
        diffLoading: shouldFetchDiff
      })
      return shouldFetchDiff
        ? tr.run(LoadDiffCmd.make({ path: nextDiffPath, mode: $.model.diffMode }))
        : tr
    },

    WorktreesLoaded: ($, { branches, worktrees }) =>
      $.evolve({ branches: [...branches], worktrees: [...worktrees] }),

    ToggledWorktrees: ($) => {
      const open = !$.model.worktreesOpen
      const tr = $.evolve({ worktreesOpen: open })
      return open ? tr.run(LoadWorktreesCmd.make({})) : tr
    },

    NewWorktreeBranchChanged: ($, { value }) => $.evolve({ newWorktreeBranch: value }),

    RequestedCreateWorktree: ($) => {
      const branch = $.model.newWorktreeBranch.trim()
      if (!branch) return $.model
      return $.evolve({ newWorktreeBranch: "", gitNotice: "Creating worktree…" }).run(
        GitMutationCmd.make({ op: "create-worktree", branch })
      )
    },

    RequestedSwitchBranch: ($, { branch }) =>
      $.evolve({ gitNotice: `Switching to ${branch}…` }).run(
        GitMutationCmd.make({ op: "switch-branch", branch })
      ),

    RequestedSwitchWorkspacePath: ($, { path }) =>
      $.evolve({ worktreesOpen: false, gitNotice: "" }).run(
        GitMutationCmd.make({ op: "switch-path", path })
      ),

    SelectedDiffFile: ($, { path }) =>
      $.evolve({ selectedDiffPath: path, diffLoading: true }).run(
        LoadDiffCmd.make({ path, mode: $.model.diffMode })
      ),

    SelectedDiffMode: ($, { mode }) => {
      const hasFile = $.model.selectedDiffPath.length > 0
      const tr = $.evolve({ diffMode: mode, diffLoading: hasFile })
      return hasFile ? tr.run(LoadDiffCmd.make({ path: $.model.selectedDiffPath, mode })) : tr
    },

    DiffLoaded: ($, { path, patch }) => {
      if (path !== $.model.selectedDiffPath) return $.model
      return $.evolve({ diffPatch: patch, diffLoading: false })
    },

    RequestedStageFile: ($, { path }) => $.run(GitMutationCmd.make({ op: "stage", path })),
    RequestedUnstageFile: ($, { path }) => $.run(GitMutationCmd.make({ op: "unstage", path })),
    RequestedStageAll: ($) => $.run(GitMutationCmd.make({ op: "stage-all" })),
    RequestedUnstageAll: ($) => $.run(GitMutationCmd.make({ op: "unstage-all" })),
    RequestedDiscardFile: ($, { path, status }) =>
      $.run(GitMutationCmd.make({ op: "discard", path, status })),

    CommitMessageChanged: ($, { value }) => $.evolve({ commitMessage: value }),

    RequestedCommit: ($) => {
      const msg = $.model.commitMessage.trim()
      if (!msg) return $.model
      return $.evolve({ commitMessage: "", gitNotice: "Committing…" }).run(
        GitMutationCmd.make({ op: "commit", message: msg })
      )
    },

    RequestedInitGit: ($) => $.run(GitMutationCmd.make({ op: "init" })),

    GitActionFinished: ($, { notice, git }) => {
      let tr = $.evolve({ gitNotice: notice, ...(git ? { git } : {}) })
      if (git && $.model.selectedDiffPath) {
        const exists = git.files.some((f) => f.path === $.model.selectedDiffPath)
        const nextPath = exists ? $.model.selectedDiffPath : (git.files[0]?.path ?? "")
        tr = tr.evolve({ selectedDiffPath: nextPath, diffPatch: nextPath ? $.model.diffPatch : "" })
        if (nextPath) tr = tr.run(LoadDiffCmd.make({ path: nextPath, mode: $.model.diffMode }))
      }
      return tr.run(LoadWorktreesCmd.make({}))
    },

    // Multi-Tab Terminal
    TermTabsSynced: ($, { tabs, activeTabId }) =>
      $.evolve({
        termTabs: [...tabs],
        activeTermId: activeTabId || tabs[0]?.id || ""
      }),

    SelectedTermTab: ($, { tabId }) => $.evolve({ activeTermId: tabId }),

    RequestedCreateTermTab: ($) => $.run(TermOpCmd.make({ op: "create" })),

    RequestedCloseTermTab: ($, { tabId }) => $.run(TermOpCmd.make({ op: "close", tabId })),

    TermCommandChanged: ($, { value }) => $.evolve({ termCommand: value, termHistoryIdx: -1 }),

    TermHistoryNav: ($, { dir }) => {
      const hist = $.model.termHistory
      if (hist.length === 0) return $.model
      if (dir === "prev") {
        const nextIdx =
          $.model.termHistoryIdx < 0 ? hist.length - 1 : Math.max(0, $.model.termHistoryIdx - 1)
        return $.evolve({ termHistoryIdx: nextIdx, termCommand: hist[nextIdx] ?? "" })
      }
      if ($.model.termHistoryIdx < 0) return $.model
      const nextIdx = $.model.termHistoryIdx + 1
      if (nextIdx >= hist.length) {
        return $.evolve({ termHistoryIdx: -1, termCommand: "" })
      }
      return $.evolve({ termHistoryIdx: nextIdx, termCommand: hist[nextIdx] ?? "" })
    },

    RequestedRunTermCommand: ($) => {
      const cmd = $.model.termCommand
      if (!cmd.trim()) return $.model
      const history = [...$.model.termHistory.slice(-49), cmd]
      return $.evolve({ termCommand: "", termHistory: history, termHistoryIdx: -1 }).run(
        TermOpCmd.make({
          op: "write",
          ...( $.model.activeTermId ? { tabId: $.model.activeTermId } : {} ),
          data: `${cmd}\n`
        })
      )
    },

    RequestedTermInterrupt: ($) =>
      $.run(
        TermOpCmd.make({
          op: "interrupt",
          ...($.model.activeTermId ? { tabId: $.model.activeTermId } : {})
        })
      ),

    RequestedTermClear: ($) => {
      const targetId = $.model.activeTermId
      return $.evolve({
        termTabs: $.model.termTabs.map((t) => (t.id === targetId ? { ...t, scrollback: "" } : t))
      }).run(TermOpCmd.make({ op: "clear", ...(targetId ? { tabId: targetId } : {}) }))
    },

    RequestedTermRestart: ($) => {
      const targetId = $.model.activeTermId
      return $.run(TermOpCmd.make({ op: "restart", ...(targetId ? { tabId: targetId } : {}) }))
    },

    RequestedQuoteTermOutput: ($) => {
      const active =
        $.model.termTabs.find((t) => t.id === $.model.activeTermId) ?? $.model.termTabs[0]
      const tail = (active?.scrollback ?? "").trim().split("\n").slice(-25).join("\n")
      if (!tail) return $.model
      return $.emit(
        DesktopIdeEvents.RequestedInsertMention({
          text: `\n\`\`\`text\n${tail}\n\`\`\`\n`
        })
      )
    },

    TermDataReceived: ($, { tabId, chunk }) => {
      const exists = $.model.termTabs.some((t) => t.id === tabId)
      if (!exists) {
        return $.evolve({
          termTabs: [
            ...$.model.termTabs,
            {
              id: tabId || "term-1",
              name: "Terminal 1",
              running: true,
              cwd: $.model.cwd,
              shell: "shell",
              scrollback: chunk
            }
          ],
          activeTermId: $.model.activeTermId || tabId || "term-1"
        })
      }
      return $.evolve({
        termTabs: $.model.termTabs.map((t) => {
          if (t.id !== tabId) return t
          const combined = t.scrollback + chunk
          return {
            ...t,
            scrollback: combined.length > 100_000 ? combined.slice(-100_000) : combined
          }
        })
      })
    },

    TermStatusReceived: ($, { tabId, name, running, cwd, shell }) => {
      const exists = $.model.termTabs.some((t) => t.id === tabId)
      if (!exists && tabId) {
        return $.evolve({
          termTabs: [...$.model.termTabs, { id: tabId, name, running, cwd, shell, scrollback: "" }],
          activeTermId: $.model.activeTermId || tabId
        })
      }
      return $.evolve({
        termTabs: $.model.termTabs.map((t) =>
          t.id === tabId ? { ...t, name: name || t.name, running, cwd: cwd || t.cwd, shell: shell || t.shell } : t
        )
      })
    },

    // Session, MCP, Permissions, Diagnostics
    UsageUpdated: ($, { usage }) => $.evolve({ usage }),

    DiagnosticsUpdated: ($, { usage, recentTools }) =>
      $.evolve({ usage, recentTools: [...recentTools] }),

    SavedPermissionsLoaded: ($, { permissions }) =>
      $.evolve({ savedPermissions: [...permissions] }),

    RequestedRemovePermission: ($, { id }) => $.run(RemovePermissionCmd.make({ id })),

    McpStatusLoaded: ($, { servers, configPath }) =>
      $.evolve({
        mcpServers: [...servers],
        ...(configPath ? { mcpConfigPath: configPath } : {})
      }),

    RequestedToggleMcp: ($, { name, connect }) =>
      $.run(ToggleMcpCmd.make({ name, connect })),

    RequestedOpenConfig: ($) => $.run(OpenConfigCmd.make({})),

    RequestedCompactSession: ($) =>
      $.evolve({ sessionNotice: "Compacting context…" }).run(SessionActionCmd.make({ op: "compact" })),

    RequestedForkSession: ($) =>
      $.evolve({ sessionNotice: "Forking session…" }).run(SessionActionCmd.make({ op: "fork" })),

    RequestedRevertSession: ($) =>
      $.evolve({ sessionNotice: "Reverting last turn…" }).run(SessionActionCmd.make({ op: "revert" })),

    RequestedExportTranscript: ($) =>
      $.run(SessionActionCmd.make({ op: "export" })),

    SessionActionFinished: ($, { notice }) => $.evolve({ sessionNotice: notice }),

    RequestedExportDiagnostics: ($) => $.run(ExportDiagnosticsCmd.make({})),

    DiagnosticsExported: ($, { notice }) => $.evolve({ diagnosticsNotice: notice }),

    RequestedCheckUpdates: ($) => $.run(CheckUpdatesCmd.make({})),

    // Approvals
    PermissionAsked: ($, { request }) =>
      $.evolve({
        pendingPermissions: [
          ...$.model.pendingPermissions.filter((p) => p.id !== request.id),
          request
        ]
      }),

    PermissionReplied: ($, { id }) =>
      $.evolve({
        pendingPermissions: $.model.pendingPermissions.filter((p) => p.id !== id)
      }),

    RequestedReplyPermission: ($, { id, sessionId, decision }) =>
      $.evolve({
        pendingPermissions: $.model.pendingPermissions.filter((p) => p.id !== id)
      }).run(ReplyPermissionCmd.make({ id, sessionId, decision })),

    // Command Palette
    OpenedPalette: ($) =>
      $.evolve({ paletteOpen: true, paletteQuery: "" }).run(SearchFilesCmd.make({ query: "" })),

    ClosedPalette: ($) => $.evolve({ paletteOpen: false, paletteQuery: "" }),

    PaletteQueryChanged: ($, { query }) =>
      $.evolve({ paletteQuery: query }).run(SearchFilesCmd.make({ query })),

    PaletteFilesLoaded: ($, { files }) => $.evolve({ paletteFiles: [...files] }),

    PaletteExecutedAction: ($, { action, payload }) => {
      const base = $.evolve({ paletteOpen: false, paletteQuery: "" })
      if (action === "new-chat") return base.emit(DesktopIdeEvents.RequestedNewChat())
      if (action === "new-window") return base.run(NewWindowCmd.make({}))
      if (action === "btw") return base.evolve({ btwOpen: true, btwError: "" })
      if (action === "settings") {
        return base
          .evolve({ settingsOpen: true, settingsSection: "general" as const })
          .run(LoadSavedPermissionsCmd.make({}))
          .run(LoadMcpCmd.make({}))
      }
      if (action === "pick-folder") return base.emit(DesktopIdeEvents.RequestedPickFolder())
      if (action === "open-app") return base.run(OpenInAppCmd.make({ appId: payload, relPath: "" }))
      if (action === "reveal-folder") return base.run(RevealPathCmd.make({ relPath: "" }))
      if (action === "new-term") {
        return base
          .evolve({ panelOpen: true, activeTab: "terminal" as const })
          .run(SaveIdePrefsCmd.make({ panelOpen: true, activePanelTab: "terminal" }))
          .run(TermOpCmd.make({ op: "create" }))
      }
      if (action === "compact") return base.run(SessionActionCmd.make({ op: "compact" }))
      if (action === "fork") return base.run(SessionActionCmd.make({ op: "fork" }))
      if (action === "revert") return base.run(SessionActionCmd.make({ op: "revert" }))
      if (action === "export-md") return base.run(SessionActionCmd.make({ op: "export" }))
      if (action === "open-config") return base.run(OpenConfigCmd.make({}))
      if (action === "toggle-panel") {
        const panelOpen = !$.model.panelOpen
        let tr = base.evolve({ panelOpen }).run(SaveIdePrefsCmd.make({ panelOpen }))
        if (panelOpen) {
          const cmd = activationCommandForTab($.model.activeTab, $.model.currentRelDir)
          if (cmd) tr = tr.run(cmd)
        }
        return tr
      }
      if (action === "tab") {
        const tab: DesktopIdeTab =
          payload === "files" || payload === "review" || payload === "terminal" || payload === "context"
            ? payload
            : "files"
        let tr = base.evolve({ panelOpen: true, activeTab: tab }).run(
          SaveIdePrefsCmd.make({ panelOpen: true, activePanelTab: tab })
        )
        const cmd = activationCommandForTab(tab, $.model.currentRelDir)
        if (cmd) tr = tr.run(cmd)
        return tr
      }
      if (action === "open-file") {
        const tabs = $.model.openTabs.includes(payload)
          ? $.model.openTabs
          : [...$.model.openTabs.slice(-7), payload]
        return base
          .evolve({ panelOpen: true, activeTab: "files" as const, openTabs: tabs })
          .run(SaveIdePrefsCmd.make({ panelOpen: true, activePanelTab: "files" }))
          .run(ReadFileCmd.make({ relPath: payload }))
      }
      if (action === "model") {
        return base.evolve({ selectedModel: payload }).run(
          SaveIdePrefsCmd.make({ selectedModel: payload })
        )
      }
      if (action === "export-diag") return base.run(ExportDiagnosticsCmd.make({}))
      if (action === "check-updates") return base.run(CheckUpdatesCmd.make({}))
      if (action === "logout") return base.run(LogoutCmd.make({}))
      return base
    },

    // Settings Modal
    OpenedSettings: ($, { section }) => {
      const mobile = $.model.platform === "ios" || $.model.platform === "android"
      const candidate = section ?? $.model.settingsSection
      const safeSection = mobile && candidate === "shortcuts" ? ("general" as const) : candidate
      return $.evolve({
        settingsOpen: true,
        settingsSection: safeSection
      })
        .run(LoadSavedPermissionsCmd.make({}))
        .run(LoadMcpCmd.make({}))
    },

    ClosedSettings: ($) => $.evolve({ settingsOpen: false }),

    SelectedSettingsSection: ($, { section }) => {
      const mobile = $.model.platform === "ios" || $.model.platform === "android"
      const safeSection = mobile && section === "shortcuts" ? ("general" as const) : section
      let tr = $.evolve({ settingsSection: safeSection })
      if (safeSection === "permissions") tr = tr.run(LoadSavedPermissionsCmd.make({}))
      if (safeSection === "mcp") tr = tr.run(LoadMcpCmd.make({}))
      return tr
    },

    RequestedLogout: ($) => $.evolve({ settingsOpen: false }).run(LogoutCmd.make({})),

    // /btw Side Question
    OpenedBtw: ($) => $.evolve({ btwOpen: true, btwError: "" }),
    ClosedBtw: ($) => $.evolve({ btwOpen: false }),
    BtwQuestionChanged: ($, { value }) => $.evolve({ btwQuestion: value }),
    RequestedSubmitBtw: ($) => {
      const q = $.model.btwQuestion.trim()
      if (!q || $.model.btwLoading) return $.model
      return $.evolve({ btwLoading: true, btwError: "", btwAnswer: "" }).run(
        AskBtwCmd.make({ question: q })
      )
    },
    BtwAnswered: ($, { answer, error }) =>
      $.evolve({ btwLoading: false, btwAnswer: answer, btwError: error }),

    // Host sync & shortcuts
    HostCwdChanged: ($, { cwd }) => {
      const tr = $.evolve({
        cwd,
        currentRelDir: "",
        openFile: null,
        openTabs: [],
        selectedDiffPath: "",
        diffPatch: ""
      })
      if ($.model.panelOpen) {
        const cmd = activationCommandForTab($.model.activeTab, "")
        return cmd ? tr.run(cmd).run(LoadWorktreesCmd.make({})) : tr
      }
      return tr.run(RefreshGitCmd.make({})).run(LoadWorktreesCmd.make({}))
    },

    ExternalPrefsSynced: ($, msg) =>
      $.evolve({
        ...(msg.selectedModel !== undefined ? { selectedModel: msg.selectedModel } : {}),
        ...(msg.interactiveApprovals !== undefined
          ? { interactiveApprovals: msg.interactiveApprovals }
          : {})
      }),

    ShortcutReceived: ($, { action }) => {
      const ideDockEnabled = $.props.ideDockEnabled ?? ENABLE_IDE_WORKBENCH_UI
      if (action === "open-settings") {
        if (!ideDockEnabled) {
          return $.emit(DesktopIdeEvents.RequestedOpenSettings())
        }
        const nextOpen = !$.model.settingsOpen
        const tr = $.evolve({ settingsOpen: nextOpen })
        return nextOpen
          ? tr.run(LoadSavedPermissionsCmd.make({})).run(LoadMcpCmd.make({}))
          : tr
      }
      if (!ideDockEnabled) {
        return $.model
      }
      if (action === "command-palette") {
        const paletteOpen = !$.model.paletteOpen
        const tr = $.evolve({ paletteOpen, paletteQuery: "" })
        return paletteOpen ? tr.run(SearchFilesCmd.make({ query: "" })) : tr
      }
      if (action === "open-btw") {
        return $.evolve({ btwOpen: !$.model.btwOpen, btwError: "" })
      }
      if (action === "toggle-panel") {
        const panelOpen = !$.model.panelOpen
        let tr = $.evolve({ panelOpen }).run(SaveIdePrefsCmd.make({ panelOpen }))
        if (panelOpen) {
          const cmd = activationCommandForTab($.model.activeTab, $.model.currentRelDir)
          if (cmd) tr = tr.run(cmd)
        }
        return tr
      }
      const tabMap: Record<string, DesktopIdeTab> = {
        "panel-files": "files",
        "panel-review": "review",
        "panel-terminal": "terminal",
        "panel-context": "context"
      }
      const tab = tabMap[action] ?? "review"
      let tr = $.evolve({ panelOpen: true, activeTab: tab }).run(
        SaveIdePrefsCmd.make({ panelOpen: true, activePanelTab: tab })
      )
      const cmd = activationCommandForTab(tab, $.model.currentRelDir)
      if (cmd) tr = tr.run(cmd)
      if (tab === "review") tr = tr.run(LoadWorktreesCmd.make({}))
      return tr
    }
  },
  view: (h, model) => {
    const changedCount = model.git.files.length
    const stagedCount = model.git.files.filter((f) => f.staged).length
    const modelName = shortModelLabel(model.selectedModel, model.models)
    const diffLines = model.diffPatch ? parseUnifiedDiffLines(model.diffPatch) : []
    const preferredApp =
      model.externalApps.find((a) => a.id === model.preferredEditor) ?? model.externalApps[0]

    const parentRelDir = model.currentRelDir.includes("/")
      ? model.currentRelDir.slice(0, model.currentRelDir.lastIndexOf("/"))
      : ""

    const dirFilterLower = model.dirFilter.trim().toLowerCase()
    const visibleDirEntries = model.dirEntries.filter(
      (e) => !dirFilterLower || e.name.toLowerCase().includes(dirFilterLower)
    )

    const findLower = model.fileFindQuery.trim().toLowerCase()
    const fileLines = model.openFile && !model.openFile.binary ? model.openFile.content.split("\n") : []
    const findMatchCount =
      findLower.length > 0
        ? fileLines.reduce((acc, line) => (line.toLowerCase().includes(findLower) ? acc + 1 : acc), 0)
        : 0

    const activeTermTab =
      model.termTabs.find((t) => t.id === model.activeTermId) ?? model.termTabs[0] ?? null

    const queryLower = model.paletteQuery.trim().toLowerCase()
    const filteredActions = buildPaletteActions(model).filter(
      (a) =>
        !queryLower ||
        a.label.toLowerCase().includes(queryLower) ||
        a.subtitle.toLowerCase().includes(queryLower)
    )

    const ideDockEnabled = h.props.ideDockEnabled ?? ENABLE_IDE_WORKBENCH_UI
    const isMobile = model.platform === "ios" || model.platform === "android"
    const isCloud = model.platform !== "electron"
    const modelSelectItems = (model.models.length > 0
      ? model.models
      : [
          {
            id: "google/gemini-4-neon",
            name: "Gemini 4 Neon",
            contextLimit: 1_000_000,
            outputLimit: 65_536
          }
        ]
    ).map((m) => ({
      value: m.id,
      label: m.name
    }))

    // Desktop (Electron) shows no model picker in the corner: it sat under the native window
    // controls, and the default model lives in Settings -> Default Model.
    const minimalTopbar = model.platform === "electron"
      ? null
      : h.div
      .class("oa-ide-topbar")
      .attrs({
        "data-panel-open": "false",
        "data-testid": "desktop-ide-topbar"
      })
      .children(
        Select(h, {
          key: "desktop-ide-model-select",
          props: {
            value: model.selectedModel,
            items: modelSelectItems,
            size: "xs",
            variant: "ghost",
            ariaLabel: "Model",
            testId: "desktop-ide-model-select",
            className: "oa-ide-model-select"
          },
          onEmit: {
            Picked: ({ value }) => DesktopIdeMsg.SelectedModel({ model: value })
          }
        })
      )

    const topbar = ideDockEnabled
      ? h.div
      .class("oa-ide-topbar")
      .attrs({
        "data-panel-open": model.panelOpen ? "true" : "false",
        "data-testid": "desktop-ide-topbar"
      })
      .children(
        model.git.isGitRepo && model.git.branch
          ? Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              className: "oa-ide-pill-btn oa-ide-topbar-hide-narrow",
              attrs: { "data-testid": "desktop-ide-git-pill", title: "Review & Git Diff (⌘2)" },
              onClick: DesktopIdeMsg.SelectedTab({ tab: "review" }),
              children: h.span.class("inline-flex items-center gap-1.5").children(
                Icon(h, { name: "git-branch", size: 12 }),
                h.span.class("truncate max-w-28").children(model.git.branch),
                changedCount > 0
                  ? Badge(h, { size: "sm", variant: "soft", color: "secondary", children: String(changedCount) })
                  : null
              )
            })
          : null,
        Button(h, {
          size: "xs",
          variant: model.panelOpen && model.activeTab === "context" ? "soft" : "ghost",
          color: "secondary",
          className: "oa-ide-pill-btn",
          attrs: { "data-testid": "desktop-ide-model-pill", title: "Context & Model (⌘4)" },
          onClick: DesktopIdeMsg.SelectedTab({ tab: "context" }),
          children: h.span.class("inline-flex items-center gap-1.5").children(
            Icon(h, { name: "sparkles", size: 12 }),
            h.span.class("oa-ide-topbar-hide-narrow").children(modelName)
          )
        }),
        Button(h, {
          size: "xs",
          variant: model.panelOpen && model.activeTab === "files" ? "soft" : "ghost",
          color: "secondary",
          uniform: true,
          attrs: { "aria-label": "Files", title: "Files (⌘1)", "data-testid": "desktop-ide-btn-files" },
          onClick: DesktopIdeMsg.SelectedTab({ tab: "files" }),
          children: Icon(h, { name: "folder", size: 14 })
        }),
        Button(h, {
          size: "xs",
          variant: model.panelOpen && model.activeTab === "review" ? "soft" : "ghost",
          color: "secondary",
          uniform: true,
          attrs: { "aria-label": "Review", title: "Review & Git Diff (⌘2)", "data-testid": "desktop-ide-btn-review" },
          onClick: DesktopIdeMsg.SelectedTab({ tab: "review" }),
          children: Icon(h, { name: "git-diff", size: 14 })
        }),
        Button(h, {
          size: "xs",
          variant: model.panelOpen && model.activeTab === "terminal" ? "soft" : "ghost",
          color: "secondary",
          uniform: true,
          attrs: { "aria-label": "Terminal", title: "Terminal (⌘3)", "data-testid": "desktop-ide-btn-terminal" },
          onClick: DesktopIdeMsg.SelectedTab({ tab: "terminal" }),
          children: Icon(h, { name: "terminal", size: 14 })
        }),
        Button(h, {
          size: "xs",
          variant: model.btwOpen ? "soft" : "ghost",
          color: "secondary",
          uniform: true,
          attrs: { "aria-label": "Quick Side Question (/btw)", title: "Quick Side Question (/btw, ⌘⇧K)", "data-testid": "desktop-ide-btn-btw" },
          onClick: DesktopIdeMsg.OpenedBtw(),
          children: Icon(h, { name: "message-square", size: 14 })
        }),
        Button(h, {
          size: "xs",
          variant: model.settingsOpen ? "soft" : "ghost",
          color: "secondary",
          uniform: true,
          attrs: { "aria-label": "Settings", title: "Settings (⌘,)", "data-testid": "desktop-ide-btn-settings" },
          onClick: DesktopIdeMsg.OpenedSettings({}),
          children: Icon(h, { name: "settings", size: 14 })
        }),
        Button(h, {
          size: "xs",
          variant: "ghost",
          color: "secondary",
          uniform: isMobile,
          className: isMobile ? undefined : "oa-ide-pill-btn",
          attrs: { "aria-label": "Command Palette", title: "Command Palette (⌘K)", "data-testid": "desktop-ide-btn-palette" },
          onClick: DesktopIdeMsg.OpenedPalette(),
          children: isMobile
            ? Icon(h, { name: "search", size: 14 })
            : h.span.class("inline-flex items-center gap-1").children(
                Icon(h, { name: "command", size: 12 }),
                Kbd(h, "K")
              )
        })
      )
      : minimalTopbar

    const approvalTray =
      model.pendingPermissions.length > 0
        ? h.div
            .class("oa-ide-approval-tray")
            .attrs({ "data-testid": "desktop-ide-approvals" })
            .children(
              ...model.pendingPermissions.map((req) =>
                h.div
                  .key(req.id)
                  .class("oa-ide-approval-card")
                  .children(
                    h.div.class("flex items-center gap-2 text-xs font-medium text-primary").children(
                      Icon(h, { name: "shield", size: 14 }),
                      h.span.children(`Approval required: ${req.action}`)
                    ),
                    req.message || req.resources.length > 0
                      ? h.div
                          .class("text-xs text-secondary font-mono truncate")
                          .attrs({ title: req.message || req.resources.join(", ") })
                          .children(req.message || req.resources.join(", "))
                      : null,
                    h.div.class("flex items-center gap-1.5 pt-1").children(
                      Button(h, {
                        size: "xs",
                        variant: "solid",
                        color: "primary",
                        onClick: DesktopIdeMsg.RequestedReplyPermission({
                          id: req.id,
                          sessionId: req.sessionId,
                          decision: "once"
                        }),
                        children: "Allow Once"
                      }),
                      Button(h, {
                        size: "xs",
                        variant: "soft",
                        color: "secondary",
                        onClick: DesktopIdeMsg.RequestedReplyPermission({
                          id: req.id,
                          sessionId: req.sessionId,
                          decision: "always"
                        }),
                        children: "Always Allow"
                      }),
                      Button(h, {
                        size: "xs",
                        variant: "ghost",
                        color: "danger",
                        onClick: DesktopIdeMsg.RequestedReplyPermission({
                          id: req.id,
                          sessionId: req.sessionId,
                          decision: "reject"
                        }),
                        children: "Deny"
                      })
                    )
                  )
              )
            )
        : null

    // ---------------- FILES TAB ----------------
    const filesBody = h.div.class("oa-ide-tab-body").children(
      h.div.class("oa-ide-subbar").children(
        h.div.class("flex items-center gap-1 min-w-0 flex-1").children(
          model.currentRelDir
            ? Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                attrs: { "aria-label": "Up directory", title: "Up" },
                onClick: DesktopIdeMsg.RequestedLoadDir({ relDir: parentRelDir }),
                children: Icon(h, { name: "arrow-left", size: 13 })
              })
            : null,
          h.span
            .class("text-xs font-mono text-secondary truncate")
            .attrs({ title: model.currentRelDir || model.cwd })
            .children(model.currentRelDir ? `/${model.currentRelDir}` : "/")
        ),
        h.div.class("flex items-center gap-1").children(
          !isCloud && preferredApp
            ? Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                attrs: { title: `Open in ${preferredApp.name}` },
                onClick: DesktopIdeMsg.RequestedOpenInApp({
                  appId: preferredApp.id,
                  relPath: model.openFile?.relPath ?? model.currentRelDir
                }),
                children: preferredApp.name
              })
            : null,
          !isCloud
            ? Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                attrs: { "aria-label": "Reveal in Finder", title: "Reveal in file manager" },
                onClick: DesktopIdeMsg.RequestedRevealPath({
                  relPath: model.openFile?.relPath ?? model.currentRelDir
                }),
                children: Icon(h, { name: "external-link", size: 13 })
              })
            : null,
          Button(h, {
            size: "xs",
            variant: "ghost",
            color: "secondary",
            uniform: true,
            attrs: { "aria-label": "Refresh files", title: "Refresh" },
            onClick: DesktopIdeMsg.RequestedLoadDir({ relDir: model.currentRelDir }),
            children: Icon(h, { name: "refresh", size: 13 })
          })
        )
      ),
      model.openTabs.length > 0
        ? h.div.class("oa-ide-tabstrip").children(
            ...model.openTabs.map((tabPath) => {
              const active = model.openFile?.relPath === tabPath
              const label = tabPath.split("/").pop() ?? tabPath
              return h.div
                .key(`ft-${tabPath}`)
                .class("oa-ide-chip-tab")
                .attrs({ "data-active": active ? "true" : "false" })
                .children(
                  Button(h, {
                    size: "xs",
                    variant: active ? "soft" : "ghost",
                    color: active ? "primary" : "secondary",
                    attrs: { title: tabPath },
                    onClick: DesktopIdeMsg.RequestedOpenFile({ relPath: tabPath }),
                    children: label
                  }),
                  Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    uniform: true,
                    attrs: { "aria-label": `Close ${label}` },
                    onClick: DesktopIdeMsg.ClosedFileTab({ relPath: tabPath }),
                    children: Icon(h, { name: "x", size: 10 })
                  })
                )
            })
          )
        : null,
      model.fileError
        ? h.div.class("px-3 py-1.5 text-xs text-danger").children(model.fileError)
        : model.fileNotice
          ? h.div.class("px-3 py-1.5 text-xs text-tertiary").children(model.fileNotice)
          : null,
      model.openFile
        ? h.div.class("oa-ide-file-viewer").children(
            h.div.class("oa-ide-file-header").children(
              Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                attrs: { "aria-label": "Back to files" },
                onClick: DesktopIdeMsg.ClosedOpenFile(),
                children: Icon(h, { name: "arrow-left", size: 13 })
              }),
              h.span
                .class("text-xs font-mono text-primary truncate flex-1")
                .attrs({ title: model.openFile.relPath })
                .children(model.openFile.relPath),
              !model.openFile.binary && !model.openFile.truncated
                ? model.fileEditing
                  ? h.div.class("flex items-center gap-1").children(
                      Button(h, {
                        size: "xs",
                        variant: "solid",
                        color: "primary",
                        onClick: DesktopIdeMsg.RequestedSaveFile(),
                        children: "Save"
                      }),
                      Button(h, {
                        size: "xs",
                        variant: "ghost",
                        color: "secondary",
                        onClick: DesktopIdeMsg.CanceledFileEdit(),
                        children: "Cancel"
                      })
                    )
                  : Button(h, {
                      size: "xs",
                      variant: "ghost",
                      color: "secondary",
                      onClick: DesktopIdeMsg.StartedFileEdit(),
                      children: "Edit"
                    })
                : null,
              Button(h, {
                size: "xs",
                variant: "soft",
                color: "secondary",
                attrs: { title: "Insert @path into prompt" },
                onClick: DesktopIdeMsg.RequestedInsertMention({ text: `@${model.openFile.relPath} ` }),
                children: "@ Mention"
              })
            ),
            !model.openFile.binary && !model.fileEditing
              ? h.div.class("px-2.5 py-1.5 border-b border-subtle flex items-center gap-2").children(
                  Input(h, {
                    value: model.fileFindQuery,
                    placeholder: "Find in file…",
                    size: "xs",
                    className: "flex-1",
                    ariaLabel: "Find in file",
                    startAdornment: Icon(h, { name: "search", size: 12 }),
                    onInput: (value) => DesktopIdeMsg.FileFindChanged({ value })
                  }),
                  findLower.length > 0
                    ? h.span.class("text-[11px] font-mono text-tertiary").children(`${findMatchCount} matches`)
                    : null
                )
              : null,
            model.openFile.binary
              ? h.div
                  .class("p-4 text-xs text-tertiary")
                  .children(`Binary file (${formatBytes(model.openFile.size)})`)
              : model.fileEditing
                ? h.div.class("flex-1 min-h-0 p-2 flex flex-col").children(
                    Textarea(h, {
                      value: model.fileDraft,
                      rows: 22,
                      className: "flex-1 font-mono text-xs",
                      onInput: (value) => DesktopIdeMsg.FileDraftChanged({ value })
                    })
                  )
                : h.div.class("oa-ide-code-scroll").children(
                    ...fileLines.slice(0, 1200).map((line, idx) => {
                      const matched = findLower.length > 0 && line.toLowerCase().includes(findLower)
                      const lineNo = idx + 1
                      return h.div
                        .key(`ln-${idx}`)
                        .class("oa-ide-code-line")
                        .attrs({ "data-match": matched ? "true" : undefined })
                        .children(
                          Button(h, {
                            size: "xs",
                            variant: "ghost",
                            color: "secondary",
                            className: "oa-ide-code-num-btn",
                            attrs: { title: `Quote @${model.openFile!.relPath}:L${lineNo}` },
                            onClick: DesktopIdeMsg.RequestedInsertMention({
                              text: `@${model.openFile!.relPath}:L${lineNo} `
                            }),
                            children: String(lineNo)
                          }),
                          h.span.class("oa-ide-code-text").children(line.length > 0 ? line : " ")
                        )
                    }),
                    model.openFile.truncated
                      ? h.div.class("px-3 py-2 text-xs text-tertiary").children("File truncated at 256 KB.")
                      : null
                  )
          )
        : h.div.class("flex-1 min-h-0 flex flex-col").children(
            h.div.class("px-2.5 py-1.5 border-b border-subtle").children(
              Input(h, {
                value: model.dirFilter,
                placeholder: "Filter folder…",
                size: "xs",
                ariaLabel: "Filter folder entries",
                startAdornment: Icon(h, { name: "filter", size: 12 }),
                onInput: (value) => DesktopIdeMsg.DirFilterChanged({ value })
              })
            ),
            h.div.class("oa-ide-list-scroll").children(
              ...visibleDirEntries.map((entry) =>
                Button(h, {
                  key: entry.relPath,
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  block: true,
                  className: "oa-ide-row-btn",
                  onClick: entry.isDir
                    ? DesktopIdeMsg.RequestedLoadDir({ relDir: entry.relPath })
                    : DesktopIdeMsg.RequestedOpenFile({ relPath: entry.relPath }),
                  children: h.span.class("flex items-center gap-2 w-full min-w-0").children(
                    Icon(h, { name: entry.isDir ? "folder" : "file-code", size: 13 }),
                    h.span.class("truncate flex-1 text-left font-mono text-xs").children(entry.name),
                    !entry.isDir
                      ? h.span.class("text-tertiary text-[11px]").children(formatBytes(entry.size))
                      : Icon(h, { name: "chevron-right", size: 12 })
                  )
                })
              ),
              visibleDirEntries.length === 0
                ? h.div.class("p-4 text-xs text-tertiary").children("No matching files in this directory.")
                : null
            )
          )
    )

    // ---------------- REVIEW & GIT TAB ----------------
    const reviewBody = h.div.class("oa-ide-tab-body").children(
      h.div.class("oa-ide-subbar").children(
        h.div.class("flex items-center gap-1.5 min-w-0 flex-1").children(
          Button(h, {
            size: "xs",
            variant: model.worktreesOpen ? "soft" : "ghost",
            color: "secondary",
            attrs: { title: "Branches & Git Worktrees" },
            onClick: DesktopIdeMsg.ToggledWorktrees(),
            children: h.span.class("inline-flex items-center gap-1.5").children(
              Icon(h, { name: "git-branch", size: 12 }),
              h.span
                .class("text-xs font-mono text-primary truncate max-w-28")
                .children(model.git.isGitRepo ? model.git.branch || "HEAD" : "No Git")
            )
          }),
          model.git.isGitRepo
            ? h.span.class("text-[11px] font-mono text-tertiary").children(
                `+${model.git.totalAdditions} -${model.git.totalDeletions}`
              )
            : null
        ),
        h.div.class("flex items-center gap-1").children(
          Button(h, {
            size: "xs",
            variant: model.diffMode === "working" ? "soft" : "ghost",
            color: "secondary",
            onClick: DesktopIdeMsg.SelectedDiffMode({ mode: "working" }),
            children: "Working"
          }),
          Button(h, {
            size: "xs",
            variant: model.diffMode === "staged" ? "soft" : "ghost",
            color: "secondary",
            onClick: DesktopIdeMsg.SelectedDiffMode({ mode: "staged" }),
            children: stagedCount > 0 ? `Staged (${stagedCount})` : "Staged"
          }),
          Button(h, {
            size: "xs",
            variant: "ghost",
            color: "secondary",
            uniform: true,
            attrs: { "aria-label": "Refresh Git", title: "Refresh Git" },
            onClick: DesktopIdeMsg.RequestedRefreshGit(),
            children: Icon(h, { name: "refresh", size: 13 })
          })
        )
      ),
      model.worktreesOpen && model.git.isGitRepo
        ? h.div.class("oa-ide-worktrees-box").children(
            h.div.class("flex flex-col gap-1").children(
              h.div.class("text-[11px] text-tertiary").children("Worktrees"),
              ...model.worktrees.map((wt) =>
                Button(h, {
                  key: wt.path,
                  size: "xs",
                  variant: wt.isCurrent ? "soft" : "ghost",
                  color: wt.isCurrent ? "primary" : "secondary",
                  block: true,
                  className: "oa-ide-row-btn",
                  onClick: DesktopIdeMsg.RequestedSwitchWorkspacePath({ path: wt.path }),
                  children: h.span.class("flex items-center justify-between gap-2 w-full").children(
                    h.span.class("font-mono text-xs truncate").children(wt.branch),
                    h.span.class("text-[11px] font-mono text-tertiary truncate").children(
                      wt.isCurrent ? "current" : wt.path.split("/").pop() ?? wt.path
                    )
                  )
                })
              )
            ),
            h.div.class("flex items-center gap-1.5 pt-1").children(
              Input(h, {
                value: model.newWorktreeBranch,
                placeholder: "New worktree branch…",
                size: "xs",
                className: "flex-1",
                ariaLabel: "New worktree branch name",
                onInput: (value) => DesktopIdeMsg.NewWorktreeBranchChanged({ value }),
                onKeyDown: (evt) =>
                  evt.key === "Enter" && !evt.composing ? DesktopIdeMsg.RequestedCreateWorktree() : undefined
              }),
              Button(h, {
                size: "xs",
                variant: "soft",
                color: "primary",
                onClick: DesktopIdeMsg.RequestedCreateWorktree(),
                children: "Create"
              })
            ),
            model.branches.length > 1
              ? h.div.class("flex flex-wrap gap-1 pt-1").children(
                  ...model.branches.slice(0, 8).map((br) =>
                    Button(h, {
                      key: `br-${br}`,
                      size: "xs",
                      variant: br === model.git.branch ? "soft" : "ghost",
                      color: "secondary",
                      onClick: DesktopIdeMsg.RequestedSwitchBranch({ branch: br }),
                      children: br
                    })
                  )
                )
              : null
          )
        : null,
      model.gitNotice
        ? h.div.class("px-3 py-1 text-[11px] text-tertiary border-b border-subtle").children(model.gitNotice)
        : null,
      !model.git.isGitRepo
        ? h.div.class("p-4 flex flex-col gap-2").children(
            h.div.class("text-xs text-tertiary").children(
              isCloud
                ? "Connect or start a Cloud workspace with a Git repo to inspect diffs."
                : "This folder is not a Git repository."
            ),
            !isCloud
              ? Button(h, {
                  size: "xs",
                  variant: "soft",
                  color: "primary",
                  onClick: DesktopIdeMsg.RequestedInitGit(),
                  children: "Initialize Git Repository"
                })
              : null
          )
        : model.git.files.length === 0
          ? h.div.class("p-4 text-xs text-tertiary").children("Working tree clean — no uncommitted changes.")
          : h.div.class("oa-ide-review-split").children(
              h.div.class("oa-ide-commit-bar").children(
                h.div.class("flex items-center gap-1.5").children(
                  Input(h, {
                    value: model.commitMessage,
                    placeholder: isCloud
                      ? `Commit ${model.git.files.length} changed file(s)…`
                      : stagedCount > 0
                        ? `Commit ${stagedCount} staged file(s)…`
                        : "Stage files to commit…",
                    size: "xs",
                    className: "flex-1",
                    ariaLabel: "Git commit message",
                    onInput: (value) => DesktopIdeMsg.CommitMessageChanged({ value }),
                    onKeyDown: (evt) =>
                      evt.key === "Enter" && !evt.composing ? DesktopIdeMsg.RequestedCommit() : undefined
                  }),
                  Button(h, {
                    size: "xs",
                    variant: "soft",
                    color: "primary",
                    disabled: (isCloud ? model.git.files.length === 0 : stagedCount === 0) || !model.commitMessage.trim(),
                    onClick: DesktopIdeMsg.RequestedCommit(),
                    children: "Commit"
                  })
                ),
                !isCloud
                  ? h.div.class("flex items-center gap-1 pt-1").children(
                      Button(h, {
                        size: "xs",
                        variant: "ghost",
                        color: "secondary",
                        onClick: DesktopIdeMsg.RequestedStageAll(),
                        children: "Stage All"
                      }),
                      Button(h, {
                        size: "xs",
                        variant: "ghost",
                        color: "secondary",
                        onClick: DesktopIdeMsg.RequestedUnstageAll(),
                        children: "Unstage All"
                      })
                    )
                  : null
              ),
              h.div.class("oa-ide-review-files").children(
                ...model.git.files.map((file) =>
                  h.div
                    .key(file.path)
                    .class("oa-ide-git-file-row")
                    .attrs({ "data-selected": model.selectedDiffPath === file.path ? "true" : "false" })
                    .children(
                      Button(h, {
                        size: "xs",
                        variant: model.selectedDiffPath === file.path ? "soft" : "ghost",
                        color: "secondary",
                        className: "oa-ide-row-btn flex-1 min-w-0",
                        onClick: DesktopIdeMsg.SelectedDiffFile({ path: file.path }),
                        children: h.span.class("flex items-center gap-2 w-full min-w-0").children(
                          Badge(h, { size: "sm", variant: "soft", color: "secondary", children: statusGlyph(file.status) }),
                          h.span
                            .class("truncate flex-1 text-left font-mono text-xs")
                            .attrs({ title: file.path })
                            .children(file.path),
                          h.span
                            .class("text-[11px] font-mono text-tertiary")
                            .children(`+${file.additions} -${file.deletions}`)
                        )
                      }),
                      !isCloud
                        ? Button(h, {
                            size: "xs",
                            variant: "ghost",
                            color: "secondary",
                            uniform: true,
                            attrs: {
                              "aria-label": file.staged && !file.unstaged ? "Unstage file" : "Stage file",
                              title: file.staged && !file.unstaged ? "Unstage" : "Stage"
                            },
                            onClick:
                              file.staged && !file.unstaged
                                ? DesktopIdeMsg.RequestedUnstageFile({ path: file.path })
                                : DesktopIdeMsg.RequestedStageFile({ path: file.path }),
                            children: Icon(h, {
                              name: file.staged && !file.unstaged ? "minus" : "plus",
                              size: 12
                            })
                          })
                        : null,
                      !isCloud
                        ? Button(h, {
                            size: "xs",
                            variant: "ghost",
                            color: "secondary",
                            uniform: true,
                            attrs: { "aria-label": "Discard changes", title: "Discard changes" },
                            onClick: DesktopIdeMsg.RequestedDiscardFile({ path: file.path, status: file.status }),
                            children: Icon(h, { name: "undo-2", size: 12 })
                          })
                        : null
                    )
                )
              ),
              h.div.class("oa-ide-diff-scroll").children(
                model.diffLoading
                  ? h.div.class("p-3 text-xs text-tertiary").children("Loading diff…")
                  : diffLines.length === 0
                    ? h.div
                        .class("p-3 text-xs text-tertiary")
                        .children(
                          model.selectedDiffPath
                            ? `No ${model.diffMode} diff for ${model.selectedDiffPath}.`
                            : "Select a changed file to inspect its diff."
                        )
                    : h.div.class("oa-ide-diff-lines").children(
                        ...diffLines.slice(0, 1500).map((line, idx) => {
                          const targetLine = line.newNum ?? line.oldNum
                          return h.div
                            .key(`d-${idx}`)
                            .class("oa-ide-diff-line")
                            .attrs({ "data-kind": line.kind })
                            .children(
                              h.span
                                .class("oa-ide-diff-num")
                                .children(line.oldNum !== null ? String(line.oldNum) : ""),
                              targetLine !== null && model.selectedDiffPath
                                ? Button(h, {
                                    size: "xs",
                                    variant: "ghost",
                                    color: "secondary",
                                    className: "oa-ide-diff-num-btn",
                                    attrs: { title: `Comment on @${model.selectedDiffPath}:L${targetLine}` },
                                    onClick: DesktopIdeMsg.RequestedInsertMention({
                                      text: `@${model.selectedDiffPath}:L${targetLine} `
                                    }),
                                    children: String(targetLine)
                                  })
                                : h.span
                                    .class("oa-ide-diff-num")
                                    .children(line.newNum !== null ? String(line.newNum) : ""),
                              h.span.class("oa-ide-diff-text").children(line.text || " ")
                            )
                        })
                      )
              )
            )
    )

    // ---------------- MULTI-TAB TERMINAL TAB ----------------
    const terminalBody = h.div.class("oa-ide-tab-body").children(
      h.div.class("oa-ide-tabstrip").children(
        ...model.termTabs.map((tab) => {
          const active = tab.id === activeTermTab?.id
          return h.div
            .key(tab.id)
            .class("oa-ide-chip-tab")
            .attrs({ "data-active": active ? "true" : "false" })
            .children(
              Button(h, {
                size: "xs",
                variant: active ? "soft" : "ghost",
                color: active ? "primary" : "secondary",
                onClick: DesktopIdeMsg.SelectedTermTab({ tabId: tab.id }),
                children: tab.name
              }),
              model.termTabs.length > 1
                ? Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    uniform: true,
                    attrs: { "aria-label": `Close ${tab.name}` },
                    onClick: DesktopIdeMsg.RequestedCloseTermTab({ tabId: tab.id }),
                    children: Icon(h, { name: "x", size: 10 })
                  })
                : null
            )
        }),
        Button(h, {
          size: "xs",
          variant: "ghost",
          color: "secondary",
          uniform: true,
          attrs: { "aria-label": "New terminal tab", title: "New terminal tab" },
          onClick: DesktopIdeMsg.RequestedCreateTermTab(),
          children: Icon(h, { name: "plus", size: 12 })
        })
      ),
      h.div.class("oa-ide-subbar").children(
        h.div.class("flex items-center gap-2 min-w-0 flex-1").children(
          Icon(h, { name: "terminal", size: 13 }),
          h.span
            .class("text-xs font-mono text-secondary truncate")
            .children(activeTermTab?.shell ? activeTermTab.shell.split("/").pop() ?? "shell" : "shell"),
          Badge(h, {
            size: "sm",
            variant: "soft",
            color: activeTermTab?.running ? "success" : "secondary",
            children: activeTermTab?.running ? "Live" : "Idle"
          })
        ),
        h.div.class("flex items-center gap-1").children(
          Button(h, {
            size: "xs",
            variant: "ghost",
            color: "secondary",
            attrs: { title: "Quote recent output into prompt" },
            onClick: DesktopIdeMsg.RequestedQuoteTermOutput(),
            children: "Quote"
          }),
          Button(h, {
            size: "xs",
            variant: "ghost",
            color: "secondary",
            attrs: { title: "Send Ctrl+C" },
            onClick: DesktopIdeMsg.RequestedTermInterrupt(),
            children: "^C"
          }),
          Button(h, {
            size: "xs",
            variant: "ghost",
            color: "secondary",
            attrs: { title: "Clear output" },
            onClick: DesktopIdeMsg.RequestedTermClear(),
            children: "Clear"
          }),
          Button(h, {
            size: "xs",
            variant: "ghost",
            color: "secondary",
            uniform: true,
            attrs: { "aria-label": "Restart shell", title: "Restart shell" },
            onClick: DesktopIdeMsg.RequestedTermRestart(),
            children: Icon(h, { name: "rotate-cw", size: 12 })
          })
        )
      ),
      h.pre
        .class("oa-ide-term-output")
        .attrs({ "data-testid": "desktop-ide-term-output" })
        .children(
          activeTermTab?.scrollback ||
            `Shell ready in ${model.cwd || "~"}\nType a command below and press Enter (↑/↓ for history).`
        ),
      h.div.class("oa-ide-term-input-row").children(
        Input(h, {
          value: model.termCommand,
          placeholder: "Run shell command… (↑/↓ history)",
          size: "sm",
          className: "flex-1",
          ariaLabel: "Terminal command",
          testId: "desktop-ide-term-input",
          onInput: (value) => DesktopIdeMsg.TermCommandChanged({ value }),
          onKeyDown: (evt) => {
            if (evt.key === "Enter" && !evt.composing) return DesktopIdeMsg.RequestedRunTermCommand()
            if (evt.key === "ArrowUp") return DesktopIdeMsg.TermHistoryNav({ dir: "prev" })
            if (evt.key === "ArrowDown") return DesktopIdeMsg.TermHistoryNav({ dir: "next" })
            return undefined
          }
        }),
        Button(h, {
          size: "sm",
          variant: "soft",
          color: "primary",
          onClick: DesktopIdeMsg.RequestedRunTermCommand(),
          children: "Run"
        })
      )
    )

    // ---------------- CONTEXT & SESSION TAB ----------------
    const contextBody = h.div.class("oa-ide-tab-body oa-ide-list-scroll p-3 flex flex-col gap-4").children(
      h.div.class("flex flex-col gap-1.5").children(
        h.div.class("text-xs font-medium text-primary").children("Model (OpenAgents Cloud)"),
        h.div.class("flex flex-col gap-1").children(
          ...model.models.map((m) =>
            Button(h, {
              key: m.id,
              size: "xs",
              variant: model.selectedModel === m.id ? "soft" : "ghost",
              color: model.selectedModel === m.id ? "primary" : "secondary",
              block: true,
              className: "oa-ide-row-btn",
              onClick: DesktopIdeMsg.SelectedModel({ model: m.id }),
              children: h.span.class("flex items-center justify-between w-full gap-2").children(
                h.span.class("truncate text-xs").children(m.name),
                h.span.class("text-[11px] font-mono text-tertiary").children(
                  model.selectedModel === m.id ? "Active" : `${Math.round(m.contextLimit / 1000)}k`
                )
              )
            })
          )
        )
      ),
      h.div.class("flex flex-col gap-1.5").children(
        h.div.class("text-xs font-medium text-primary").children("Session Usage"),
        h.div.class("oa-ide-stat-grid").children(
          h.div.class("oa-ide-stat-cell").children(
            h.span.class("text-[11px] text-tertiary").children("Input"),
            h.span.class("text-xs font-mono text-primary").children(formatCompactNumber(model.usage.inputTokens))
          ),
          h.div.class("oa-ide-stat-cell").children(
            h.span.class("text-[11px] text-tertiary").children("Output"),
            h.span.class("text-xs font-mono text-primary").children(formatCompactNumber(model.usage.outputTokens))
          ),
          h.div.class("oa-ide-stat-cell").children(
            h.span.class("text-[11px] text-tertiary").children("Reasoning"),
            h.span.class("text-xs font-mono text-primary").children(formatCompactNumber(model.usage.reasoningTokens))
          ),
          h.div.class("oa-ide-stat-cell").children(
            h.span.class("text-[11px] text-tertiary").children("Credits (USD)"),
            h.span.class("text-xs font-mono text-primary").children(`$${model.usage.costUsd.toFixed(4)}`)
          )
        ),
        model.usage.sessionId
          ? h.div
              .class("text-[11px] font-mono text-tertiary truncate")
              .attrs({ title: model.usage.sessionId })
              .children(`Session: ${model.usage.sessionId}`)
          : null
      ),
      h.div.class("flex flex-col gap-1.5").children(
        h.div.class("text-xs font-medium text-primary").children("Session Controls"),
        h.div.class("oa-ide-stat-grid").children(
          Button(h, {
            size: "xs",
            variant: "soft",
            color: "secondary",
            onClick: DesktopIdeMsg.RequestedCompactSession(),
            children: "Compact"
          }),
          Button(h, {
            size: "xs",
            variant: "soft",
            color: "secondary",
            onClick: DesktopIdeMsg.RequestedForkSession(),
            children: "Fork"
          }),
          Button(h, {
            size: "xs",
            variant: "soft",
            color: "secondary",
            onClick: DesktopIdeMsg.RequestedRevertSession(),
            children: "Revert Turn"
          }),
          Button(h, {
            size: "xs",
            variant: "soft",
            color: "secondary",
            onClick: DesktopIdeMsg.RequestedExportTranscript(),
            children: "Copy MD"
          })
        ),
        model.sessionNotice
          ? h.div.class("text-[11px] text-tertiary").children(model.sessionNotice)
          : null
      ),
      h.div.class("flex flex-col gap-1.5").children(
        h.div.class("flex items-center justify-between").children(
          h.span.class("text-xs font-medium text-primary").children("MCP Servers"),
          Button(h, {
            size: "xs",
            variant: "ghost",
            color: "secondary",
            onClick: DesktopIdeMsg.RequestedOpenConfig(),
            children: "Config"
          })
        ),
        model.mcpServers.length === 0
          ? h.div.class("text-xs text-tertiary").children("No MCP servers configured in opencode.json.")
          : h.div.class("flex flex-col gap-1").children(
              ...model.mcpServers.map((srv) => {
                const connected = srv.status === "connected"
                return h.div.key(srv.name).class("flex items-center justify-between gap-2 text-xs").children(
                  h.span.class("font-mono truncate text-secondary").children(srv.name),
                  Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: connected ? "success" : "secondary",
                    onClick: DesktopIdeMsg.RequestedToggleMcp({ name: srv.name, connect: !connected }),
                    children: srv.status
                  })
                )
              })
            )
      ),
      h.div.class("flex flex-col gap-1.5").children(
        h.div.class("text-xs font-medium text-primary").children("Recent Tool Calls"),
        model.recentTools.length === 0
          ? h.div.class("text-xs text-tertiary").children("No tool calls recorded yet.")
          : h.div.class("flex flex-col gap-1").children(
              ...model.recentTools.slice(0, 10).map((tool, idx) =>
                h.div.key(`tool-${idx}`).class("flex items-center gap-2 text-xs text-secondary").children(
                  Icon(h, { name: tool.ok ? "check-circle" : "alert-circle", size: 12 }),
                  h.span.class("font-mono truncate").attrs({ title: tool.command }).children(tool.command)
                )
              )
            )
      ),
      h.div.class("flex flex-col gap-1.5").children(
        Button(h, {
          size: "xs",
          variant: "soft",
          color: "secondary",
          block: true,
          onClick: DesktopIdeMsg.OpenedSettings({}),
          children: isMobile ? "Open Settings" : isCloud ? "Open Settings (⌘,)" : "Open Desktop Settings (⌘,)"
        }),
        Button(h, {
          size: "xs",
          variant: "soft",
          color: "secondary",
          block: true,
          onClick: DesktopIdeMsg.RequestedExportDiagnostics(),
          children: isMobile ? "Share Diagnostics Bundle…" : isCloud ? "Download Diagnostics Bundle…" : "Export Diagnostics Bundle…"
        }),
        model.diagnosticsNotice
          ? h.div.class("text-[11px] text-tertiary break-words").children(model.diagnosticsNotice)
          : null
      )
    )

    const dock = model.panelOpen
      ? h.aside
          .class("oa-ide-dock")
          .attrs({ "data-testid": "desktop-ide-dock", "data-active-tab": model.activeTab })
          .children(
            h.div
              .class("oa-ide-resize-handle")
              .attrs({ "data-ide-resize-handle": "true", title: "Drag to resize panel" }),
            h.div.class("oa-ide-dock-header").children(
              h.div.class("flex items-center gap-1").children(
                Button(h, {
                  size: "xs",
                  variant: model.activeTab === "files" ? "soft" : "ghost",
                  color: model.activeTab === "files" ? "primary" : "secondary",
                  onClick: DesktopIdeMsg.SelectedTab({ tab: "files" }),
                  children: "Files"
                }),
                Button(h, {
                  size: "xs",
                  variant: model.activeTab === "review" ? "soft" : "ghost",
                  color: model.activeTab === "review" ? "primary" : "secondary",
                  onClick: DesktopIdeMsg.SelectedTab({ tab: "review" }),
                  children: changedCount > 0 ? `Review (${changedCount})` : "Review"
                }),
                Button(h, {
                  size: "xs",
                  variant: model.activeTab === "terminal" ? "soft" : "ghost",
                  color: model.activeTab === "terminal" ? "primary" : "secondary",
                  onClick: DesktopIdeMsg.SelectedTab({ tab: "terminal" }),
                  children: "Terminal"
                }),
                Button(h, {
                  size: "xs",
                  variant: model.activeTab === "context" ? "soft" : "ghost",
                  color: model.activeTab === "context" ? "primary" : "secondary",
                  onClick: DesktopIdeMsg.SelectedTab({ tab: "context" }),
                  children: "Context"
                })
              ),
              Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                uniform: true,
                attrs: { "aria-label": "Close panel", title: "Close panel (⌘J)" },
                onClick: DesktopIdeMsg.ClosedPanel(),
                children: Icon(h, { name: "x", size: 13 })
              })
            ),
            model.activeTab === "files"
              ? filesBody
              : model.activeTab === "review"
                ? reviewBody
                : model.activeTab === "terminal"
                  ? terminalBody
                  : contextBody
          )
      : null

    // ---------------- COMMAND PALETTE DIALOG ----------------
    const paletteDialog = Dialog(h, {
      key: "desktop-ide-palette",
      open: model.paletteOpen,
      onClose: DesktopIdeMsg.ClosedPalette(),
      title: "Command Palette",
      hideHeader: true,
      size: "md",
      placement: "top",
      testId: "desktop-ide-palette",
      children: h.div.class("flex flex-col gap-2").children(
        Input(h, {
          value: model.paletteQuery,
          placeholder: "Search commands or workspace files…",
          size: "md",
          ariaLabel: "Command palette search",
          testId: "desktop-ide-palette-input",
          startAdornment: Icon(h, { name: "search", size: 14 }),
          onInput: (query) => DesktopIdeMsg.PaletteQueryChanged({ query }),
          onKeyDown: (evt) => {
            if (evt.key === "Escape") return DesktopIdeMsg.ClosedPalette()
            if (evt.key === "Enter") {
              const firstAction = filteredActions[0]
              if (firstAction) {
                return DesktopIdeMsg.PaletteExecutedAction({
                  action: firstAction.id,
                  payload: firstAction.payload
                })
              }
              const firstFile = model.paletteFiles[0]
              if (firstFile) {
                return DesktopIdeMsg.PaletteExecutedAction({
                  action: "open-file",
                  payload: firstFile
                })
              }
            }
            return undefined
          }
        }),
        h.div.class("oa-ide-palette-list").children(
          filteredActions.length > 0
            ? h.div.class("flex flex-col gap-0.5").children(
                h.div.class("px-2 py-1 text-[11px] text-tertiary").children("Commands"),
                ...filteredActions.slice(0, 10).map((item, idx) =>
                  Button(h, {
                    key: `act-${idx}-${item.id}-${item.payload}`,
                    size: "sm",
                    variant: "ghost",
                    color: "secondary",
                    block: true,
                    className: "oa-ide-row-btn",
                    onClick: DesktopIdeMsg.PaletteExecutedAction({
                      action: item.id,
                      payload: item.payload
                    }),
                    children: h.span.class("flex items-center gap-2 w-full min-w-0").children(
                      Icon(h, { name: item.icon, size: 14 }),
                      h.span.class("flex-1 min-w-0 text-left truncate").children(item.label),
                      item.shortcut ? Kbd(h, item.shortcut) : null
                    )
                  })
                )
              )
            : null,
          model.paletteFiles.length > 0
            ? h.div.class("flex flex-col gap-0.5 pt-1").children(
                h.div.class("px-2 py-1 text-[11px] text-tertiary").children("Workspace Files"),
                ...model.paletteFiles.slice(0, 10).map((filePath) =>
                  Button(h, {
                    key: `file-${filePath}`,
                    size: "sm",
                    variant: "ghost",
                    color: "secondary",
                    block: true,
                    className: "oa-ide-row-btn",
                    onClick: DesktopIdeMsg.PaletteExecutedAction({
                      action: "open-file",
                      payload: filePath
                    }),
                    children: h.span.class("flex items-center gap-2 w-full min-w-0").children(
                      Icon(h, { name: "file-code", size: 13 }),
                      h.span.class("flex-1 min-w-0 text-left truncate font-mono text-xs").children(filePath)
                    )
                  })
                )
              )
            : null,
          filteredActions.length === 0 && model.paletteFiles.length === 0
            ? h.div.class("p-4 text-xs text-tertiary text-center").children("No matching commands or files.")
            : null
        )
      )
    })

    // ---------------- SETTINGS MODAL (⌘,) ----------------
    const settingsNavItems: ReadonlyArray<{
      readonly id: SettingsSection
      readonly label: string
      readonly icon: IconName
    }> = [
      { id: "general", label: "General", icon: "sliders" },
      { id: "permissions", label: "Permissions", icon: "shield" },
      { id: "mcp", label: "MCP", icon: "layers" },
      ...(!isMobile ? [{ id: "shortcuts" as const, label: "Shortcuts", icon: "keyboard" as IconName }] : []),
      { id: "about", label: "About", icon: "info" }
    ]
    const activeSettingsSection: SettingsSection =
      isMobile && model.settingsSection === "shortcuts" ? "general" : model.settingsSection

    const settingsDialog = Dialog(h, {
      key: "desktop-ide-settings",
      open: model.settingsOpen,
      onClose: DesktopIdeMsg.ClosedSettings(),
      title: "OpenAgents Settings",
      size: "lg",
      testId: "desktop-ide-settings",
      children: h.div.class("oa-ide-settings-layout").children(
        h.div.class("oa-ide-settings-nav").children(
          ...settingsNavItems.map((item) =>
            Button(h, {
              key: item.id,
              size: "sm",
              variant: activeSettingsSection === item.id ? "soft" : "ghost",
              color: activeSettingsSection === item.id ? "primary" : "secondary",
              block: true,
              className: "oa-ide-row-btn",
              onClick: DesktopIdeMsg.SelectedSettingsSection({ section: item.id }),
              children: h.span.class("inline-flex items-center gap-2").children(
                Icon(h, { name: item.icon, size: 13 }),
                h.span.children(item.label)
              )
            })
          )
        ),
        h.div.class("oa-ide-settings-body").children(
          activeSettingsSection === "general"
            ? h.div.class("flex flex-col gap-4").children(
                h.div.class("flex flex-col gap-1.5").children(
                  h.div.class("text-xs font-medium text-primary").children("Default Model"),
                  h.div.class("flex flex-wrap gap-1.5").children(
                    ...model.models.map((m) =>
                      Button(h, {
                        key: m.id,
                        size: "xs",
                        variant: model.selectedModel === m.id ? "solid" : "soft",
                        color: model.selectedModel === m.id ? "primary" : "secondary",
                        onClick: DesktopIdeMsg.SelectedModel({ model: m.id }),
                        children: m.name
                      })
                    )
                  )
                ),
                model.externalApps.length > 0
                  ? h.div.class("flex flex-col gap-1.5").children(
                      h.div.class("text-xs font-medium text-primary").children("Preferred External Editor"),
                      h.div.class("flex flex-wrap gap-1.5").children(
                        ...model.externalApps.map((a) =>
                          Button(h, {
                            key: a.id,
                            size: "xs",
                            variant: model.preferredEditor === a.id ? "solid" : "soft",
                            color: model.preferredEditor === a.id ? "primary" : "secondary",
                            onClick: DesktopIdeMsg.SelectedEditor({ editorId: a.id }),
                            children: a.name
                          })
                        )
                      )
                    )
                  : null,
                h.div.class("flex flex-col gap-1.5").children(
                  h.div.class("text-xs font-medium text-primary").children(`Code Font Size (${model.fontSize}px)`),
                  h.div.class("flex items-center gap-1.5").children(
                    ...[11, 12, 13, 14, 15, 16].map((sz) =>
                      Button(h, {
                        key: `fs-${sz}`,
                        size: "xs",
                        variant: model.fontSize === sz ? "solid" : "soft",
                        color: model.fontSize === sz ? "primary" : "secondary",
                        onClick: DesktopIdeMsg.SelectedFontSize({ size: sz }),
                        children: `${sz}px`
                      })
                    )
                  )
                ),
                h.div.class("flex flex-wrap items-center gap-2").children(
                  Button(h, {
                    size: "xs",
                    variant: "soft",
                    color: "secondary",
                    onClick: DesktopIdeMsg.ToggledNotifications(),
                    children: model.notificationsEnabled
                      ? "Background Notifications: Enabled"
                      : "Background Notifications: Disabled"
                  }),
                  !isCloud
                    ? Button(h, {
                        size: "xs",
                        variant: "soft",
                        color: "secondary",
                        onClick: DesktopIdeMsg.RequestedNewWindow(),
                        children: "Open New Window"
                      })
                    : null
                ),
                h.div.class("flex flex-col gap-2 pt-3 border-t border-subtle").children(
                  h.div.class("text-xs font-medium text-primary").children("Account"),
                  h.div.class("flex items-center justify-between gap-2").children(
                    h.span.class("text-xs text-secondary").children("Sign out of OpenAgents on this device"),
                    Button(h, {
                      size: "xs",
                      variant: "soft",
                      color: "danger",
                      attrs: { "data-testid": "desktop-ide-logout-btn" },
                      onClick: DesktopIdeMsg.RequestedLogout(),
                      children: h.span.class("inline-flex items-center gap-1.5").children(
                        Icon(h, { name: "log-out", size: 12 }),
                        h.span.children("Log out")
                      )
                    })
                  )
                )
              )
            : activeSettingsSection === "permissions"
              ? h.div.class("flex flex-col gap-2").children(
                  isCloud
                    ? h.div.class("flex flex-col gap-2 pb-2 border-b border-subtle").children(
                        h.div.class("text-xs text-secondary").children(
                          "Control whether Cloud tool actions prompt for per-step approval."
                        ),
                        Button(h, {
                          size: "xs",
                          variant: model.interactiveApprovals ? "solid" : "soft",
                          color: model.interactiveApprovals ? "primary" : "secondary",
                          onClick: DesktopIdeMsg.ToggledInteractiveApprovals(),
                          children: model.interactiveApprovals
                            ? "Interactive Tool Approvals: On"
                            : "Interactive Tool Approvals: Off (Auto-Approve)"
                        })
                      )
                    : null,
                  h.div.class("text-xs text-secondary").children(
                    isCloud
                      ? "Saved \"Always Allow\" rules remembered in this browser/device."
                      : "Saved \"Always Allow\" rules managed by OpenCode's native permission system."
                  ),
                  model.savedPermissions.length === 0
                    ? h.div.class("text-xs text-tertiary py-3").children("No saved permission rules.")
                    : h.div.class("flex flex-col gap-1.5").children(
                        ...model.savedPermissions.map((rule) =>
                          h.div
                            .key(rule.id)
                            .class("flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-subtle bg-surface")
                            .children(
                              h.div.class("min-w-0 flex-1").children(
                                h.div.class("text-xs font-mono text-primary truncate").children(rule.action),
                                h.div.class("text-[11px] font-mono text-tertiary truncate").children(rule.resource || "*")
                              ),
                              Button(h, {
                                size: "xs",
                                variant: "ghost",
                                color: "danger",
                                onClick: DesktopIdeMsg.RequestedRemovePermission({ id: rule.id }),
                                children: "Revoke"
                              })
                            )
                        )
                      )
                )
              : activeSettingsSection === "mcp"
                ? h.div.class("flex flex-col gap-3").children(
                    h.div.class("flex items-center justify-between gap-2").children(
                      h.span.class("text-xs text-secondary").children(
                        isCloud ? "Connected OpenAgents Cloud MCP & Runtimes" : "Connected OpenCode MCP servers"
                      ),
                      !isCloud
                        ? Button(h, {
                            size: "xs",
                            variant: "soft",
                            color: "secondary",
                            onClick: DesktopIdeMsg.RequestedOpenConfig(),
                            children: "Open opencode.json"
                          })
                        : null
                    ),
                    model.mcpConfigPath
                      ? h.div.class("text-[11px] font-mono text-tertiary truncate").children(model.mcpConfigPath)
                      : null,
                    model.mcpServers.length === 0
                      ? h.div.class("text-xs text-tertiary py-2").children("No MCP servers configured.")
                      : h.div.class("flex flex-col gap-1.5").children(
                          ...model.mcpServers.map((srv) => {
                            const connected = srv.status === "connected"
                            return h.div
                              .key(srv.name)
                              .class("flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-subtle bg-surface")
                              .children(
                                h.div.class("min-w-0 flex-1").children(
                                  h.div.class("text-xs font-mono text-primary truncate").children(srv.name),
                                  h.div.class("text-[11px] text-tertiary truncate").children(srv.error || srv.status)
                                ),
                                !isCloud
                                  ? Button(h, {
                                      size: "xs",
                                      variant: "soft",
                                      color: connected ? "secondary" : "primary",
                                      onClick: DesktopIdeMsg.RequestedToggleMcp({
                                        name: srv.name,
                                        connect: !connected
                                      }),
                                      children: connected ? "Disconnect" : "Connect"
                                    })
                                  : Badge(h, {
                                      size: "sm",
                                      variant: "soft",
                                      color: connected ? "success" : "secondary",
                                      children: srv.status
                                    })
                              )
                          })
                        )
                  )
                : !isMobile && activeSettingsSection === "shortcuts"
                  ? h.div.class("flex flex-col gap-1.5").children(
                      ...KEYBOARD_SHORTCUTS.map((sc) =>
                        h.div
                          .key(sc.label)
                          .class("flex items-center justify-between py-1 border-b border-subtle text-xs")
                          .children(
                            h.span.class("text-secondary").children(sc.label),
                            Kbd(h, sc.keys)
                          )
                      )
                    )
                  : h.div.class("flex flex-col gap-3 text-xs").children(
                      h.div.class("flex flex-col gap-1").children(
                        h.div.class("text-primary font-medium").children(
                          model.platform === "android"
                            ? `OpenAgents Android v${model.version}${model.buildNumber ? ` (${model.buildNumber})` : ""}`
                            : isMobile
                              ? `OpenAgents iOS v${model.version}${model.buildNumber ? ` (${model.buildNumber})` : ""}`
                              : isCloud
                                ? `OpenAgents Web v${model.version}`
                                : `OpenAgents Desktop v${model.version}`
                        ),
                        h.div.class("text-tertiary font-mono").children(
                          model.platform === "android"
                            ? `Channel: ${model.channel} • Native WebView + Cloud Session API`
                            : isMobile
                              ? `Channel: ${model.channel} • Native WKWebView + Cloud Session API`
                              : isCloud
                                ? `Channel: ${model.channel} • Effect UI + OpenAgents Cloud Session API`
                                : `Channel: ${model.channel} • Desktop Runtime`
                        ),
                        h.div.class("text-tertiary font-mono").children(
                          isCloud
                            ? `Runtime: OpenAgents Cloud • Model: ${modelName}`
                            : `Runtime: @opencode/sdk/effect • Model: ${modelName}`
                        )
                      ),
                      h.div.class("flex flex-wrap items-center gap-2").children(
                        Button(h, {
                          size: "xs",
                          variant: "soft",
                          color: "secondary",
                          onClick: DesktopIdeMsg.RequestedCheckUpdates(),
                          children: model.platform === "android" ? "Check App Updates" : isMobile ? "Check TestFlight Updates" : isCloud ? "Reload Web App" : "Check for Updates"
                        }),
                        Button(h, {
                          size: "xs",
                          variant: "soft",
                          color: "secondary",
                          onClick: DesktopIdeMsg.RequestedExportDiagnostics(),
                          children: isMobile ? "Share Diagnostics…" : isCloud ? "Download Diagnostics…" : "Export Diagnostics…"
                        })
                      ),
                      model.diagnosticsNotice
                        ? h.div.class("text-[11px] text-tertiary").children(model.diagnosticsNotice)
                        : null
                    )
        )
      )
    })

    // ---------------- /btw SIDE QUESTION DIALOG (⌘⇧K) ----------------
    const btwDialog = Dialog(h, {
      key: "desktop-ide-btw",
      open: model.btwOpen,
      onClose: DesktopIdeMsg.ClosedBtw(),
      title: "Quick Side Question (/btw)",
      description: "Ask Gemini 4 Neon in an isolated side session without adding turns to this chat.",
      size: "md",
      testId: "desktop-ide-btw",
      children: h.div.class("flex flex-col gap-3").children(
        h.div.class("flex items-center gap-2").children(
          Input(h, {
            value: model.btwQuestion,
            placeholder: "Ask a quick question about this repo or concept…",
            size: "md",
            className: "flex-1",
            ariaLabel: "Quick side question",
            onInput: (value) => DesktopIdeMsg.BtwQuestionChanged({ value }),
            onKeyDown: (evt) =>
              evt.key === "Enter" && !evt.composing ? DesktopIdeMsg.RequestedSubmitBtw() : undefined
          }),
          Button(h, {
            size: "md",
            variant: "solid",
            color: "primary",
            loading: model.btwLoading,
            onClick: DesktopIdeMsg.RequestedSubmitBtw(),
            children: "Ask"
          })
        ),
        model.btwError
          ? h.div.class("text-xs text-danger").children(model.btwError)
          : null,
        model.btwAnswer
          ? h.div.class("flex flex-col gap-2").children(
              h.pre.class("oa-ide-btw-answer").children(model.btwAnswer),
              h.div.class("flex justify-end").children(
                Button(h, {
                  size: "xs",
                  variant: "soft",
                  color: "secondary",
                  onClick: DesktopIdeMsg.RequestedInsertMention({ text: `${model.btwAnswer}\n` }),
                  children: "Insert into Prompt"
                })
              )
            )
          : null
      )
    })

    if (!ideDockEnabled) {
      return h.span.class("contents").children(
        h.props.hideTopbar ? null : topbar,
        approvalTray
      )
    }

    return h.span.class("contents").children(
      topbar,
      approvalTray,
      dock,
      paletteDialog,
      settingsDialog,
      btwDialog
    )
  }
})
