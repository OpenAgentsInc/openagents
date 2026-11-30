/**
 * OpenAgents Electron Desktop IDE Workbench (`@effect/ui`, Institute Noir `#09090a`).
 *
 * Delivers OpenCode Desktop's core IDE capabilities inside OpenAgents Desktop while
 * keeping our Gemini 4 Neon + WorkOS + Convex chat workspace intact:
 *   - Workspace File Tree & line-numbered File Viewer (`@path` composer insert, Finder reveal)
 *   - Git Review & Unified Diff Viewer (branch, status, +/- stats, Stage/Unstage, `parseUnifiedDiffLines`)
 *   - Live Interactive Workspace Terminal (streaming PTY output, input, Ctrl+C, Clear, Restart)
 *   - Context & Usage Panel (Neon model switcher, token/USD usage, tool history, notifications, diagnostics export)
 *   - Native Tool Approval Banner (`permission.asked` -> Allow Once / Always / Deny via `@opencode/sdk/effect`)
 *   - Command Palette (`⌘K` / `Ctrl+K`) with fuzzy actions + workspace file quick-open
 */
import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { Badge } from "../../ui/Badge.ts"
import { Button } from "../../ui/Button.ts"
import { Dialog } from "../../ui/Dialog.ts"
import { parseUnifiedDiffLines } from "../../ui/DiffView.ts"
import { Icon, type IconName } from "../../ui/Icon.ts"
import { Input } from "../../ui/Input.ts"
import { Kbd } from "../../ui/Kbd.ts"

export type DesktopIdeTab = "files" | "review" | "terminal" | "context"

interface ElectronIdeBridge {
  readonly invokeIde?: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>
  ) => Promise<T>
  readonly onIdeEvent?: (listener: (event: unknown) => void) => () => void
}

interface ElectronIdeWindow extends Window {
  readonly electron?: ElectronIdeBridge
}

const getElectronIdeBridge = (): ElectronIdeBridge | null => {
  if (typeof window === "undefined") return null
  const bridge = (window as unknown as ElectronIdeWindow).electron
  if (!bridge || typeof bridge.invokeIde !== "function") return null
  return bridge
}

export const hasElectronIdeBridge = (): boolean => getElectronIdeBridge() !== null

export type IdeShortcutAction =
  | "toggle-panel"
  | "panel-files"
  | "panel-review"
  | "panel-terminal"
  | "panel-context"
  | "command-palette"

const shortcutListeners = new Set<(action: IdeShortcutAction) => void>()

export const dispatchDesktopIdeShortcut = (action: IdeShortcutAction): void => {
  for (const listener of shortcutListeners) {
    listener(action)
  }
}

const invokeIde = async <T = Record<string, unknown>>(
  method: string,
  params?: Record<string, unknown>
): Promise<T | null> => {
  const bridge = getElectronIdeBridge()
  if (!bridge?.invokeIde) return null
  try {
    return await bridge.invokeIde<T>(method, params)
  } catch {
    return null
  }
}

const NeonModelOption = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  contextLimit: Schema.Number,
  outputLimit: Schema.Number
})
type NeonModelOption = typeof NeonModelOption.Type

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

const DesktopIdeProps = Schema.Struct({
  cwd: Schema.String
})

const DesktopIdeModel = Schema.Struct({
  cwd: Schema.String,
  panelOpen: Schema.Boolean,
  activeTab: Schema.Literals(["files", "review", "terminal", "context"]),
  selectedModel: Schema.String,
  notificationsEnabled: Schema.Boolean,
  models: Schema.Array(NeonModelOption),
  version: Schema.String,
  currentRelDir: Schema.String,
  dirEntries: Schema.Array(FileEntrySchema),
  openFile: Schema.NullOr(OpenFileSchema),
  fileError: Schema.String,
  git: GitSnapshotSchema,
  selectedDiffPath: Schema.String,
  diffMode: Schema.Literals(["working", "staged"]),
  diffPatch: Schema.String,
  diffLoading: Schema.Boolean,
  termRunning: Schema.Boolean,
  termShell: Schema.String,
  termOutput: Schema.String,
  termCommand: Schema.String,
  usage: UsageSchema,
  recentTools: Schema.Array(RecentToolSchema),
  diagnosticsNotice: Schema.String,
  pendingPermissions: Schema.Array(PermissionRequestSchema),
  paletteOpen: Schema.Boolean,
  paletteQuery: Schema.String,
  paletteFiles: Schema.Array(Schema.String)
})
type DesktopIdeModel = typeof DesktopIdeModel.Type

const DesktopIdeMsg = UiSchema.TaggedEnum({
  Noop: {},
  StateLoaded: {
    cwd: Schema.String,
    panelOpen: Schema.Boolean,
    activeTab: Schema.Literals(["files", "review", "terminal", "context"]),
    selectedModel: Schema.String,
    notificationsEnabled: Schema.Boolean,
    models: Schema.Array(NeonModelOption),
    git: GitSnapshotSchema,
    usage: UsageSchema,
    recentTools: Schema.Array(RecentToolSchema),
    termRunning: Schema.Boolean,
    termShell: Schema.String,
    termOutput: Schema.String,
    version: Schema.String
  },
  ToggledPanel: {},
  SelectedTab: { tab: Schema.Literals(["files", "review", "terminal", "context"]) },
  ClosedPanel: {},
  SelectedModel: { model: Schema.String },
  ToggledNotifications: {},
  RequestedLoadDir: { relDir: Schema.String },
  DirLoaded: {
    relDir: Schema.String,
    entries: Schema.Array(FileEntrySchema),
    error: Schema.String
  },
  RequestedOpenFile: { relPath: Schema.String },
  FileLoaded: {
    file: Schema.NullOr(OpenFileSchema),
    error: Schema.String
  },
  ClosedOpenFile: {},
  RequestedInsertMention: { relPath: Schema.String },
  RequestedRevealPath: { relPath: Schema.String },
  RequestedRefreshGit: {},
  GitUpdated: { git: GitSnapshotSchema },
  SelectedDiffFile: { path: Schema.String },
  SelectedDiffMode: { mode: Schema.Literals(["working", "staged"]) },
  DiffLoaded: { path: Schema.String, patch: Schema.String },
  RequestedStageFile: { path: Schema.String },
  RequestedUnstageFile: { path: Schema.String },
  TermCommandChanged: { value: Schema.String },
  RequestedRunTermCommand: {},
  RequestedTermInterrupt: {},
  RequestedTermClear: {},
  RequestedTermRestart: {},
  TermDataReceived: { chunk: Schema.String },
  TermStatusReceived: { running: Schema.Boolean, shell: Schema.String },
  UsageUpdated: { usage: UsageSchema },
  DiagnosticsUpdated: {
    usage: UsageSchema,
    recentTools: Schema.Array(RecentToolSchema)
  },
  RequestedExportDiagnostics: {},
  DiagnosticsExported: { notice: Schema.String },
  RequestedCheckUpdates: {},
  PermissionAsked: { request: PermissionRequestSchema },
  PermissionReplied: { id: Schema.String },
  RequestedReplyPermission: {
    id: Schema.String,
    sessionId: Schema.String,
    decision: Schema.Literals(["once", "always", "reject"])
  },
  OpenedPalette: {},
  ClosedPalette: {},
  PaletteQueryChanged: { query: Schema.String },
  PaletteFilesLoaded: { files: Schema.Array(Schema.String) },
  PaletteExecutedAction: { action: Schema.String, payload: Schema.String },
  HostCwdChanged: { cwd: Schema.String },
  ShortcutReceived: {
    action: Schema.Literals([
      "toggle-panel",
      "panel-files",
      "panel-review",
      "panel-terminal",
      "panel-context",
      "command-palette"
    ])
  }
})
type DesktopIdeMsg = typeof DesktopIdeMsg.Type

export const DesktopIdeEvents = UiSchema.TaggedEnum({
  RequestedInsertMention: { text: Schema.String },
  RequestedNewChat: {},
  RequestedPickFolder: {}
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

// ---------------------------------------------------------------------------
// Self-contained Effect UI Commands (`R = never` via `Command.make`)
// ---------------------------------------------------------------------------

const SaveIdePrefsCmd = Command.make(
  "desktopIde/SavePrefs",
  {
    args: {
      panelOpen: Schema.optional(Schema.Boolean),
      activePanelTab: Schema.optional(Schema.Literals(["files", "review", "terminal", "context"])),
      selectedModel: Schema.optional(Schema.String),
      notificationsEnabled: Schema.optional(Schema.Boolean)
    }
  },
  (input) =>
    Effect.promise(async () => {
      await invokeIde("ideSetPrefs", input as unknown as Record<string, unknown>)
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

const RevealPathCmd = Command.make(
  "desktopIde/RevealPath",
  { args: { relPath: Schema.String } },
  ({ relPath }) =>
    Effect.promise(async () => {
      await invokeIde("ideRevealPath", { relPath })
      return DesktopIdeMsg.Noop()
    })
)

const RefreshGitCmd = Command.make(
  "desktopIde/RefreshGit",
  { args: {}, mode: "switch" },
  () =>
    Effect.promise(async () => {
      const res = await invokeIde<Record<string, unknown>>("ideGitStatus")
      if (!res) return DesktopIdeMsg.Noop()
      return DesktopIdeMsg.GitUpdated({ git: parseGitSnapshot(res["git"]) })
    })
)

const LoadDiffCmd = Command.make(
  "desktopIde/LoadDiff",
  {
    args: { path: Schema.String, mode: Schema.Literals(["working", "staged"]) },
    mode: "switch"
  },
  ({ path, mode }) =>
    Effect.promise(async () => {
      const res = await invokeIde<Record<string, unknown>>("ideGitDiff", { path, mode })
      return DesktopIdeMsg.DiffLoaded({
        path,
        patch: String(res?.["patch"] ?? "")
      })
    })
)

const GitStageOpCmd = Command.make(
  "desktopIde/GitStageOp",
  { args: { path: Schema.String, stage: Schema.Boolean } },
  ({ path, stage }) =>
    Effect.promise(async () => {
      const res = await invokeIde<Record<string, unknown>>(stage ? "ideGitStage" : "ideGitUnstage", {
        path
      })
      if (!res?.["git"]) return DesktopIdeMsg.Noop()
      return DesktopIdeMsg.GitUpdated({ git: parseGitSnapshot(res["git"]) })
    })
)

const TermOpCmd = Command.make(
  "desktopIde/TermOp",
  {
    args: {
      op: Schema.Literals(["start", "write", "interrupt", "clear", "restart"]),
      data: Schema.optional(Schema.String)
    }
  },
  ({ op, data }) =>
    Effect.promise(async () => {
      if (op === "start") {
        const res = await invokeIde<Record<string, unknown>>("ideTermStart")
        const st = (res?.["status"] ?? {}) as Record<string, unknown>
        return DesktopIdeMsg.TermStatusReceived({
          running: st["running"] === true,
          shell: String(st["shell"] ?? "")
        })
      }
      if (op === "write") {
        await invokeIde("ideTermWrite", { data: data ?? "" })
      } else if (op === "interrupt") {
        await invokeIde("ideTermInterrupt")
      } else if (op === "clear") {
        await invokeIde("ideTermClear")
      } else if (op === "restart") {
        await invokeIde("ideTermRestart")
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

const ExportDiagnosticsCmd = Command.make(
  "desktopIde/ExportDiagnostics",
  { args: {} },
  () =>
    Effect.promise(async () => {
      const res = await invokeIde<Record<string, unknown>>("ideExportDiagnostics")
      if (res?.["ok"] === true) {
        return DesktopIdeMsg.DiagnosticsExported({
          notice: `Saved diagnostics to ${String(res["path"] ?? "file")}`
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

const CheckUpdatesCmd = Command.make(
  "desktopIde/CheckUpdates",
  { args: {} },
  () =>
    Effect.promise(async () => {
      await invokeIde("ideCheckUpdate")
      return DesktopIdeMsg.Noop()
    })
)

const ideEventsSubscription = Subscription.make(
  "openagents/DesktopIdeEvents",
  Stream.callback<DesktopIdeMsg>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const bridge = getElectronIdeBridge()
        // Hydrate initial IDE state from Electron main SQLite store + Git status.
        void invokeIde<Record<string, unknown>>("ideGetState").then((res) => {
          if (!res) return
          const prefs = (res["prefs"] ?? {}) as Record<string, unknown>
          const diag = (res["diagnostics"] ?? {}) as Record<string, unknown>
          const term = (res["terminalStatus"] ?? {}) as Record<string, unknown>
          const rawTab = String(prefs["activePanelTab"] ?? "review")
          const activeTab: DesktopIdeTab =
            rawTab === "files" || rawTab === "review" || rawTab === "terminal" || rawTab === "context"
              ? rawTab
              : "review"
          const models: Array<NeonModelOption> = Array.isArray(res["models"])
            ? res["models"]
                .filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null)
                .map((m) => ({
                  id: String(m["id"] ?? "google/gemini-4-neon"),
                  name: String(m["name"] ?? "Gemini 4 Neon"),
                  contextLimit: Number(m["contextLimit"] ?? 1_000_000) || 1_000_000,
                  outputLimit: Number(m["outputLimit"] ?? 65_536) || 65_536
                }))
            : []
          Queue.offerUnsafe(
            queue,
            DesktopIdeMsg.StateLoaded({
              cwd: String(res["cwd"] ?? ""),
              panelOpen: prefs["panelOpen"] === true,
              activeTab,
              selectedModel: String(prefs["selectedModel"] ?? "google/gemini-4-neon"),
              notificationsEnabled: prefs["notificationsEnabled"] !== false,
              models,
              git: parseGitSnapshot(res["git"]),
              usage: parseUsageSnapshot(diag["usage"]),
              recentTools: parseRecentTools(diag["recentTools"]),
              termRunning: term["running"] === true,
              termShell: String(term["shell"] ?? ""),
              termOutput: String(res["terminalScrollback"] ?? ""),
              version: String(res["version"] ?? "1.0.0")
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
            if (chunk) Queue.offerUnsafe(queue, DesktopIdeMsg.TermDataReceived({ chunk }))
          } else if (kind === "term_status") {
            const st = (ev["status"] ?? {}) as Record<string, unknown>
            Queue.offerUnsafe(
              queue,
              DesktopIdeMsg.TermStatusReceived({
                running: st["running"] === true,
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

        const onKeyDown = (e: KeyboardEvent) => {
          const mod = e.metaKey || e.ctrlKey
          if (!mod || e.altKey) return
          const key = e.key.toLowerCase()
          if (key === "k") {
            e.preventDefault()
            Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action: "command-palette" }))
          } else if (key === "j") {
            e.preventDefault()
            Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action: "toggle-panel" }))
          } else if (key === "1") {
            e.preventDefault()
            Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action: "panel-files" }))
          } else if (key === "2") {
            e.preventDefault()
            Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action: "panel-review" }))
          } else if (key === "3") {
            e.preventDefault()
            Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action: "panel-terminal" }))
          } else if (key === "4") {
            e.preventDefault()
            Queue.offerUnsafe(queue, DesktopIdeMsg.ShortcutReceived({ action: "panel-context" }))
          }
        }
        if (typeof window !== "undefined") {
          window.addEventListener("keydown", onKeyDown)
        }
        return { unsubIpc, onShortcut, onKeyDown }
      }),
      ({ unsubIpc, onShortcut, onKeyDown }) =>
        Effect.sync(() => {
          unsubIpc?.()
          shortcutListeners.delete(onShortcut)
          if (typeof window !== "undefined") {
            window.removeEventListener("keydown", onKeyDown)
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
  readonly shortcut?: string
}

const buildPaletteActions = (model: DesktopIdeModel): ReadonlyArray<PaletteActionItem> => {
  const base: Array<PaletteActionItem> = [
    { id: "new-chat", label: "New Chat", subtitle: "Start a fresh conversation", icon: "square-pen", payload: "", shortcut: "⌘N" },
    { id: "pick-folder", label: "Open Folder…", subtitle: model.cwd || "Choose workspace directory", icon: "folder", payload: "", shortcut: "⌘O" },
    { id: "reveal-folder", label: "Reveal Workspace in Finder", subtitle: model.cwd || "Open in file manager", icon: "external-link", payload: "" },
    { id: "tab", label: "Open Files", subtitle: "Browse workspace files and preview code", icon: "file-code", payload: "files", shortcut: "⌘1" },
    { id: "tab", label: "Open Review & Git Diff", subtitle: model.git.branch ? `Branch: ${model.git.branch}` : "Inspect workspace diffs", icon: "git-diff", payload: "review", shortcut: "⌘2" },
    { id: "tab", label: "Open Terminal", subtitle: "Interactive workspace shell", icon: "terminal", payload: "terminal", shortcut: "⌘3" },
    { id: "tab", label: "Open Context & Usage", subtitle: "Model, tokens, tools & diagnostics", icon: "activity", payload: "context", shortcut: "⌘4" },
    { id: "toggle-panel", label: model.panelOpen ? "Hide Workspace Panel" : "Show Workspace Panel", subtitle: "Toggle right IDE dock", icon: "panel-right", payload: "", shortcut: "⌘J" },
    { id: "export-diag", label: "Export Diagnostics…", subtitle: "Save JSON diagnostics bundle", icon: "download", payload: "" },
    { id: "check-updates", label: "Check for Updates", subtitle: `Version ${model.version}`, icon: "refresh", payload: "" }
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

const activationCommandForTab = (tab: DesktopIdeTab, relDir: string) => {
  if (tab === "files") return LoadDirCmd.make({ relDir })
  if (tab === "review") return RefreshGitCmd.make({})
  if (tab === "terminal") return TermOpCmd.make({ op: "start" })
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
    cwd: props.cwd,
    panelOpen: false,
    activeTab: "review" as const,
    selectedModel: "google/gemini-4-neon",
    notificationsEnabled: true,
    models: [
      {
        id: "google/gemini-4-neon",
        name: "Gemini 4 Neon",
        contextLimit: 1_000_000,
        outputLimit: 65_536
      }
    ],
    version: "1.0.0",
    currentRelDir: "",
    dirEntries: [],
    openFile: null,
    fileError: "",
    git: EMPTY_GIT,
    selectedDiffPath: "",
    diffMode: "working" as const,
    diffPatch: "",
    diffLoading: false,
    termRunning: false,
    termShell: "",
    termOutput: "",
    termCommand: "",
    usage: EMPTY_USAGE,
    recentTools: [],
    diagnosticsNotice: "",
    pendingPermissions: [],
    paletteOpen: false,
    paletteQuery: "",
    paletteFiles: []
  }),
  subscriptions: () => [ideEventsSubscription],
  update: {
    Noop: ($) => $.model,

    StateLoaded: ($, msg) => {
      const next = $.evolve({
        cwd: msg.cwd || $.model.cwd,
        panelOpen: msg.panelOpen,
        activeTab: msg.activeTab,
        selectedModel: msg.selectedModel,
        notificationsEnabled: msg.notificationsEnabled,
        models: msg.models.length > 0 ? [...msg.models] : $.model.models,
        git: msg.git,
        usage: msg.usage,
        recentTools: [...msg.recentTools],
        termRunning: msg.termRunning,
        termShell: msg.termShell,
        termOutput: msg.termOutput,
        version: msg.version
      })
      if (msg.panelOpen) {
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

    SelectedTab: ($, { tab }) => {
      const panelOpen = !($.model.panelOpen && $.model.activeTab === tab)
      let tr = $.evolve({ panelOpen, activeTab: tab }).run(
        SaveIdePrefsCmd.make({ panelOpen, activePanelTab: tab })
      )
      if (panelOpen) {
        const cmd = activationCommandForTab(tab, $.model.currentRelDir)
        if (cmd) tr = tr.run(cmd)
      }
      return tr
    },

    SelectedModel: ($, { model }) =>
      $.evolve({ selectedModel: model }).run(SaveIdePrefsCmd.make({ selectedModel: model })),

    ToggledNotifications: ($) => {
      const notificationsEnabled = !$.model.notificationsEnabled
      return $.evolve({ notificationsEnabled }).run(
        SaveIdePrefsCmd.make({ notificationsEnabled })
      )
    },

    RequestedLoadDir: ($, { relDir }) =>
      $.evolve({ fileError: "" }).run(LoadDirCmd.make({ relDir })),

    DirLoaded: ($, { relDir, entries, error }) =>
      $.evolve({ currentRelDir: relDir, dirEntries: [...entries], fileError: error }),

    RequestedOpenFile: ($, { relPath }) =>
      $.evolve({ fileError: "" }).run(ReadFileCmd.make({ relPath })),

    FileLoaded: ($, { file, error }) =>
      $.evolve({ openFile: file, fileError: error }),

    ClosedOpenFile: ($) => $.evolve({ openFile: null, fileError: "" }),

    RequestedInsertMention: ($, { relPath }) =>
      $.emit(DesktopIdeEvents.RequestedInsertMention({ text: `@${relPath} ` })),

    RequestedRevealPath: ($, { relPath }) =>
      $.run(RevealPathCmd.make({ relPath })),

    RequestedRefreshGit: ($) => $.run(RefreshGitCmd.make({})),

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

    RequestedStageFile: ($, { path }) =>
      $.run(GitStageOpCmd.make({ path, stage: true })),

    RequestedUnstageFile: ($, { path }) =>
      $.run(GitStageOpCmd.make({ path, stage: false })),

    TermCommandChanged: ($, { value }) => $.evolve({ termCommand: value }),

    RequestedRunTermCommand: ($) => {
      const cmd = $.model.termCommand
      if (!cmd.trim()) return $.model
      return $.evolve({ termCommand: "" }).run(TermOpCmd.make({ op: "write", data: `${cmd}\n` }))
    },

    RequestedTermInterrupt: ($) => $.run(TermOpCmd.make({ op: "interrupt" })),

    RequestedTermClear: ($) =>
      $.evolve({ termOutput: "" }).run(TermOpCmd.make({ op: "clear" })),

    RequestedTermRestart: ($) =>
      $.evolve({ termOutput: "" }).run(TermOpCmd.make({ op: "restart" })),

    TermDataReceived: ($, { chunk }) => {
      const combined = $.model.termOutput + chunk
      return $.evolve({
        termOutput: combined.length > 100_000 ? combined.slice(-100_000) : combined
      })
    },

    TermStatusReceived: ($, { running, shell }) =>
      $.evolve({ termRunning: running, termShell: shell || $.model.termShell }),

    UsageUpdated: ($, { usage }) => $.evolve({ usage }),

    DiagnosticsUpdated: ($, { usage, recentTools }) =>
      $.evolve({ usage, recentTools: [...recentTools] }),

    RequestedExportDiagnostics: ($) => $.run(ExportDiagnosticsCmd.make({})),

    DiagnosticsExported: ($, { notice }) => $.evolve({ diagnosticsNotice: notice }),

    RequestedCheckUpdates: ($) => $.run(CheckUpdatesCmd.make({})),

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

    OpenedPalette: ($) =>
      $.evolve({ paletteOpen: true, paletteQuery: "" }).run(SearchFilesCmd.make({ query: "" })),

    ClosedPalette: ($) => $.evolve({ paletteOpen: false, paletteQuery: "" }),

    PaletteQueryChanged: ($, { query }) =>
      $.evolve({ paletteQuery: query }).run(SearchFilesCmd.make({ query })),

    PaletteFilesLoaded: ($, { files }) => $.evolve({ paletteFiles: [...files] }),

    PaletteExecutedAction: ($, { action, payload }) => {
      const base = $.evolve({ paletteOpen: false, paletteQuery: "" })
      if (action === "new-chat") return base.emit(DesktopIdeEvents.RequestedNewChat())
      if (action === "pick-folder") return base.emit(DesktopIdeEvents.RequestedPickFolder())
      if (action === "reveal-folder") return base.run(RevealPathCmd.make({ relPath: "" }))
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
        return base
          .evolve({ panelOpen: true, activeTab: "files" as const })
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
      return base
    },

    HostCwdChanged: ($, { cwd }) => {
      const tr = $.evolve({
        cwd,
        currentRelDir: "",
        openFile: null,
        selectedDiffPath: "",
        diffPatch: ""
      })
      if ($.model.panelOpen) {
        const cmd = activationCommandForTab($.model.activeTab, "")
        return cmd ? tr.run(cmd) : tr
      }
      return tr.run(RefreshGitCmd.make({}))
    },

    ShortcutReceived: ($, { action }) => {
      if (action === "command-palette") {
        const paletteOpen = !$.model.paletteOpen
        const tr = $.evolve({ paletteOpen, paletteQuery: "" })
        return paletteOpen ? tr.run(SearchFilesCmd.make({ query: "" })) : tr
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
      return tr
    }
  },
  view: (h, model) => {
    const changedCount = model.git.files.length
    const modelName = shortModelLabel(model.selectedModel, model.models)
    const diffLines = model.diffPatch ? parseUnifiedDiffLines(model.diffPatch) : []

    const parentRelDir = model.currentRelDir.includes("/")
      ? model.currentRelDir.slice(0, model.currentRelDir.lastIndexOf("/"))
      : ""

    const queryLower = model.paletteQuery.trim().toLowerCase()
    const filteredActions = buildPaletteActions(model).filter(
      (a) =>
        !queryLower ||
        a.label.toLowerCase().includes(queryLower) ||
        a.subtitle.toLowerCase().includes(queryLower)
    )

    const topbar = h.div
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
              className: "oa-ide-pill-btn",
              attrs: { "data-testid": "desktop-ide-git-pill", title: "Review & Git Diff (⌘2)" },
              onClick: DesktopIdeMsg.SelectedTab({ tab: "review" }),
              children: h.span.class("inline-flex items-center gap-1.5").children(
                Icon(h, { name: "git-branch", size: 12 }),
                h.span.class("truncate max-w-28").children(model.git.branch),
                changedCount > 0
                  ? Badge(h, {
                      size: "sm",
                      variant: "soft",
                      color: "secondary",
                      children: String(changedCount)
                    })
                  : null
              )
            })
          : null,
        Button(h, {
          size: "xs",
          variant: "ghost",
          color: "secondary",
          className: "oa-ide-pill-btn",
          attrs: { "data-testid": "desktop-ide-model-pill", title: "Context & Model (⌘4)" },
          onClick: DesktopIdeMsg.SelectedTab({ tab: "context" }),
          children: h.span.class("inline-flex items-center gap-1.5").children(
            Icon(h, { name: "sparkles", size: 12 }),
            h.span.children(modelName)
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
          variant: "ghost",
          color: "secondary",
          className: "oa-ide-pill-btn",
          attrs: { "aria-label": "Command Palette", title: "Command Palette (⌘K)", "data-testid": "desktop-ide-btn-palette" },
          onClick: DesktopIdeMsg.OpenedPalette(),
          children: h.span.class("inline-flex items-center gap-1").children(
            Icon(h, { name: "command", size: 12 }),
            Kbd(h, "K")
          )
        })
      )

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
          Button(h, {
            size: "xs",
            variant: "ghost",
            color: "secondary",
            uniform: true,
            attrs: { "aria-label": "Reveal in Finder", title: "Reveal in file manager" },
            onClick: DesktopIdeMsg.RequestedRevealPath({
              relPath: model.openFile?.relPath ?? model.currentRelDir
            }),
            children: Icon(h, { name: "external-link", size: 13 })
          }),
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
      model.fileError
        ? h.div.class("px-3 py-2 text-xs text-danger").children(model.fileError)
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
              Button(h, {
                size: "xs",
                variant: "soft",
                color: "secondary",
                attrs: { title: "Insert @path into prompt" },
                onClick: DesktopIdeMsg.RequestedInsertMention({ relPath: model.openFile.relPath }),
                children: "@ Mention"
              })
            ),
            model.openFile.binary
              ? h.div
                  .class("p-4 text-xs text-tertiary")
                  .children(`Binary file (${formatBytes(model.openFile.size)})`)
              : h.div.class("oa-ide-code-scroll").children(
                  ...model.openFile.content.split("\n").slice(0, 1200).map((line, idx) =>
                    h.div.key(`ln-${idx}`).class("oa-ide-code-line").children(
                      h.span.class("oa-ide-code-num").children(String(idx + 1)),
                      h.span.class("oa-ide-code-text").children(line.length > 0 ? line : " ")
                    )
                  ),
                  model.openFile.truncated
                    ? h.div.class("px-3 py-2 text-xs text-tertiary").children("File truncated at 256 KB.")
                    : null
                )
          )
        : h.div.class("oa-ide-list-scroll").children(
            ...model.dirEntries.map((entry) =>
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
            model.dirEntries.length === 0
              ? h.div.class("p-4 text-xs text-tertiary").children("No files in this directory.")
              : null
          )
    )

    const reviewBody = h.div.class("oa-ide-tab-body").children(
      h.div.class("oa-ide-subbar").children(
        h.div.class("flex items-center gap-2 min-w-0 flex-1").children(
          Icon(h, { name: "git-branch", size: 13 }),
          h.span
            .class("text-xs font-mono text-primary truncate")
            .children(model.git.isGitRepo ? model.git.branch || "HEAD" : "Not a Git repo"),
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
            children: "Staged"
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
      !model.git.isGitRepo
        ? h.div.class("p-4 text-xs text-tertiary").children("Open a Git repository to review working tree diffs.")
        : model.git.files.length === 0
          ? h.div.class("p-4 text-xs text-tertiary").children("Working tree clean — no uncommitted changes.")
          : h.div.class("oa-ide-review-split").children(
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
                          Badge(h, {
                            size: "sm",
                            variant: "soft",
                            color: "secondary",
                            children: statusGlyph(file.status)
                          }),
                          h.span
                            .class("truncate flex-1 text-left font-mono text-xs")
                            .attrs({ title: file.path })
                            .children(file.path),
                          h.span
                            .class("text-[11px] font-mono text-tertiary")
                            .children(`+${file.additions} -${file.deletions}`)
                        )
                      }),
                      Button(h, {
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
                        ...diffLines.slice(0, 1500).map((line, idx) =>
                          h.div
                            .key(`d-${idx}`)
                            .class("oa-ide-diff-line")
                            .attrs({ "data-kind": line.kind })
                            .children(
                              h.span
                                .class("oa-ide-diff-num")
                                .children(line.oldNum !== null ? String(line.oldNum) : ""),
                              h.span
                                .class("oa-ide-diff-num")
                                .children(line.newNum !== null ? String(line.newNum) : ""),
                              h.span.class("oa-ide-diff-text").children(line.text || " ")
                            )
                        )
                      )
              )
            )
    )

    const terminalBody = h.div.class("oa-ide-tab-body").children(
      h.div.class("oa-ide-subbar").children(
        h.div.class("flex items-center gap-2 min-w-0 flex-1").children(
          Icon(h, { name: "terminal", size: 13 }),
          h.span
            .class("text-xs font-mono text-secondary truncate")
            .children(model.termShell ? model.termShell.split("/").pop() ?? "shell" : "shell"),
          Badge(h, {
            size: "sm",
            variant: "soft",
            color: model.termRunning ? "success" : "secondary",
            children: model.termRunning ? "Live" : "Idle"
          })
        ),
        h.div.class("flex items-center gap-1").children(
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
          model.termOutput || `Shell ready in ${model.cwd || "~"}\nType a command below and press Enter.`
        ),
      h.div.class("oa-ide-term-input-row").children(
        Input(h, {
          value: model.termCommand,
          placeholder: "Run shell command…",
          size: "sm",
          className: "flex-1",
          ariaLabel: "Terminal command",
          testId: "desktop-ide-term-input",
          onInput: (value) => DesktopIdeMsg.TermCommandChanged({ value }),
          onKeyDown: (evt) => {
            if (evt.key === "Enter" && !evt.composing) {
              return DesktopIdeMsg.RequestedRunTermCommand()
            }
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
        h.div.class("text-xs font-medium text-primary").children("Recent Tool Calls"),
        model.recentTools.length === 0
          ? h.div.class("text-xs text-tertiary").children("No tool calls recorded in this session yet.")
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
        h.div.class("text-xs font-medium text-primary").children("Desktop"),
        Button(h, {
          size: "xs",
          variant: "soft",
          color: "secondary",
          block: true,
          onClick: DesktopIdeMsg.ToggledNotifications(),
          children: model.notificationsEnabled
            ? "Background Notifications: On"
            : "Background Notifications: Off"
        }),
        Button(h, {
          size: "xs",
          variant: "soft",
          color: "secondary",
          block: true,
          onClick: DesktopIdeMsg.RequestedCheckUpdates(),
          children: `Check for Updates (v${model.version})`
        }),
        Button(h, {
          size: "xs",
          variant: "soft",
          color: "secondary",
          block: true,
          onClick: DesktopIdeMsg.RequestedExportDiagnostics(),
          children: "Export Diagnostics Bundle…"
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
                ...filteredActions.slice(0, 8).map((item, idx) =>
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

    return h.span.class("contents").children(topbar, approvalTray, dock, paletteDialog)
  }
})
