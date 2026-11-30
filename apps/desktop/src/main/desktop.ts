// Firm reason: 6 (Electron main desktop controller wiring WorkOS Auth, OpenCode v2 Effect SDK, SQLite store, multi-window, dock progress, and full IDE panels).
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from "electron"
import {
  OPENAGENTS_NEON_MODELS,
  OpenAgentsEngine,
  type EngineImageAttachment
} from "../../../../web/src/opencode/index.ts"
import {
  OA_IPC,
  type DesktopIdeInvokeRequest,
  type DesktopInitialState
} from "../shared/ipc.ts"
import { BareAuthManager, type BareAuthSession } from "./auth.ts"
import { detectInstalledExternalApps, openPathInExternalApp } from "./files/apps.ts"
import {
  listWorkspaceDirectory,
  readWorkspaceFile,
  resolveWorkspaceAbsolutePath,
  searchWorkspaceFiles,
  writeWorkspaceFile
} from "./ide/files.ts"
import {
  commitGitChanges,
  createGitWorktree,
  discardGitFile,
  getGitFileDiff,
  getGitReviewSnapshot,
  initGitRepository,
  listGitWorktreesAndBranches,
  stageAllGitFiles,
  stageGitFile,
  switchGitBranch,
  unstageAllGitFiles,
  unstageGitFile,
  type GitReviewSnapshot
} from "./ide/git.ts"
import { DesktopTerminalManager } from "./ide/terminal.ts"
import { getDesktopLogger } from "./logging.ts"
import { installApplicationMenu } from "./menu.ts"
import {
  exportDiagnosticsBundle,
  revealInFileManager,
  showBackgroundNotification
} from "./native.ts"
import { resolveLoginShellEnv } from "./shell-env.ts"
import {
  canonicalExistingDirectory,
  loadPersistedCwdState,
  savePersistedCwdState
} from "./state.ts"
import {
  getSharedDesktopStore,
  type DesktopPanelTab,
  type DesktopPrefs
} from "./storage.ts"
import {
  applyDownloadedUpdateNow,
  checkForUpdatesNow,
  getUpdateSnapshot,
  initAutoUpdater
} from "./updater.ts"
import {
  requestWindowAttention,
  setDesktopBadgeCount,
  setDesktopStreamingProgress
} from "./windows/attention.ts"
import { currentDesktopOs } from "./windows/defaults.ts"
import {
  createAdditionalWindow,
  createEarlyWindow,
  getEarlyWindow
} from "./windows/early.ts"
import { DesktopWindowRegistry } from "./windows/registry.ts"

const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"])

function sanitizeImageAttachments(raw: unknown): ReadonlyArray<EngineImageAttachment> {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const out: Array<EngineImageAttachment> = []
  for (const item of raw) {
    if (out.length >= 4) break
    if (typeof item !== "object" || item === null) continue
    const rec = item as Record<string, unknown>
    const rawMime = String(rec["mimeType"] ?? rec["mime_type"] ?? "").trim().toLowerCase()
    const mimeType = rawMime === "image/jpg" ? "image/jpeg" : rawMime
    if (!ALLOWED_IMAGE_MIMES.has(mimeType)) continue
    let data = String(rec["data"] ?? "").trim()
    if (data.startsWith("data:")) {
      const comma = data.indexOf(",")
      if (comma >= 0) data = data.slice(comma + 1)
    }
    if (!data || Buffer.byteLength(data, "utf8") > 524_288) continue
    const rawName = String(rec["name"] ?? "").trim()
    out.push({
      mimeType,
      data,
      ...(rawName.length > 0 ? { name: rawName.slice(0, 128) } : {})
    })
  }
  return out
}

const logger = getDesktopLogger()
const store = getSharedDesktopStore()
const windows = new DesktopWindowRegistry()
let prefs: DesktopPrefs = store.getPrefs()

const authManager = new BareAuthManager()
let authVerified = false
let authCheckInFlight = false

const persistedCwd = loadPersistedCwdState()
let activeCwd = persistedCwd.cwd
let recentCwds: ReadonlyArray<string> = persistedCwd.recentCwds
let lastGitSnapshot: GitReviewSnapshot | null = null
const replyPreviewByConv = new Map<string, string>()
const pendingApprovalIds = new Set<string>()

function primaryWindow(): BrowserWindow | null {
  return windows.getPrimary() ?? getEarlyWindow()
}

function sendToAllRenderers(channel: string, payload?: unknown): void {
  const all = windows.all()
  if (all.length > 0) {
    windows.broadcast(channel, payload)
    return
  }
  const fallback = getEarlyWindow()
  if (fallback && !fallback.isDestroyed()) {
    fallback.webContents.send(channel, payload)
  }
}

function sendToFocusedRenderer(channel: string, payload?: unknown): void {
  const win = primaryWindow()
  if (!win || win.isDestroyed()) return
  win.webContents.send(channel, payload)
}

function pushEventToWeb(event: Record<string, unknown>): void {
  sendToAllRenderers(OA_IPC.EVENT, event)
}

function pushIdeEventToWeb(event: Record<string, unknown>): void {
  sendToAllRenderers(OA_IPC.IDE_EVENT, event)
}

function pushRpcReplyToWeb(id: string, result: Record<string, unknown>): void {
  if (!id) return
  sendToAllRenderers(OA_IPC.RPC, { id, result })
}

function pushSubmitAckToWeb(id: string, accepted: boolean): void {
  if (!id) return
  sendToAllRenderers(OA_IPC.ACK, { id, accepted })
}

function focusWebInput(): void {
  sendToFocusedRenderer(OA_IPC.FOCUS)
}

function pushAuthStateToWeb(session: BareAuthSession | null): void {
  if (session) {
    pushEventToWeb({
      kind: "auth",
      state: "signed_in",
      accountId: session.accountId,
      email: session.email,
      label: session.label
    })
  } else {
    pushEventToWeb({
      kind: "auth",
      state: "signed_out",
      accountId: "",
      email: "",
      label: ""
    })
  }
}

function pushCwdStateToWeb(): void {
  pushEventToWeb({
    kind: "cwd",
    cwd: activeCwd,
    recentCwds
  })
  pushIdeEventToWeb({
    kind: "cwd",
    cwd: activeCwd,
    recentCwds
  })
}

async function refreshGitStatusAndPush(): Promise<GitReviewSnapshot> {
  const snapshot = await getGitReviewSnapshot(activeCwd)
  lastGitSnapshot = snapshot
  pushIdeEventToWeb({ kind: "git", snapshot })
  return snapshot
}

const terminalManager = new DesktopTerminalManager(activeCwd, {
  onData: (chunk, tabId) => {
    pushIdeEventToWeb({ kind: "term_data", tabId, chunk })
  },
  onStatus: (status) => {
    pushIdeEventToWeb({ kind: "term_status", status })
  }
})

const engine = new OpenAgentsEngine({
  cwd: activeCwd,
  apiOrigin: authManager.apiOrigin,
  requireAuth: true,
  initialAuthHeader: null,
  onEvent: (event) => {
    if (event.kind === "ready") {
      logger.info("engine", "OpenCode v2 Effect SDK engine ready")
      return
    }
    if (event.kind === "turn_started") {
      replyPreviewByConv.delete(event.conversationId || "__default__")
      setDesktopStreamingProgress(windows.all(), true)
      pushEventToWeb(event as unknown as Record<string, unknown>)
      return
    }
    if (event.kind === "session_wakeups_sync") {
      if (event.notify === true && event.wakeups.length > 0) {
        const latest = event.wakeups[event.wakeups.length - 1]
        const preview = (latest?.text || latest?.errorText || "Subagent update ready.").slice(0, 240)
        showBackgroundNotification(
          primaryWindow(),
          prefs.notificationsEnabled,
          "OpenAgents finished",
          preview
        )
      }
      pushEventToWeb(event as unknown as Record<string, unknown>)
      return
    }
    if (event.kind === "reply") {
      const previewKey = event.conversationId || "__default__"
      replyPreviewByConv.set(
        previewKey,
        ((replyPreviewByConv.get(previewKey) ?? "") + event.text).slice(0, 240)
      )
    }
    if (event.kind === "permission_asked") {
      pendingApprovalIds.add(event.id)
      setDesktopBadgeCount(pendingApprovalIds.size)
      requestWindowAttention(primaryWindow())
      pushIdeEventToWeb({ kind: "permission_asked", request: event })
      showBackgroundNotification(
        primaryWindow(),
        prefs.notificationsEnabled,
        "OpenAgents needs approval",
        event.message || `${event.action}: ${event.resources.join(", ")}`
      )
      logger.info("permission", `Asked ${event.action} (${event.id})`)
      return
    }
    if (event.kind === "permission_replied") {
      pendingApprovalIds.delete(event.id)
      setDesktopBadgeCount(pendingApprovalIds.size)
      pushIdeEventToWeb({ kind: "permission_replied", id: event.id, reply: event.reply })
      logger.info("permission", `Replied ${event.reply} (${event.id})`)
      return
    }
    if (event.kind === "usage") {
      pushIdeEventToWeb({ kind: "usage", usage: event })
      return
    }
    if (event.kind === "ended") {
      const previewKey = event.conversationId || "__default__"
      const finishedPreview = replyPreviewByConv.get(previewKey) ?? ""
      replyPreviewByConv.delete(previewKey)
      if (!engine.isTurnActive()) {
        setDesktopStreamingProgress(windows.all(), false)
        pendingApprovalIds.clear()
        setDesktopBadgeCount(0)
      }
      if (event.ending === "finished") {
        showBackgroundNotification(
          primaryWindow(),
          prefs.notificationsEnabled,
          "OpenAgents finished",
          finishedPreview.trim() || "Turn completed."
        )
      }
      logger.info("engine", `Turn ended (${event.ending})`)
      void refreshGitStatusAndPush().catch(() => undefined)
      pushIdeEventToWeb({ kind: "diagnostics", diagnostics: engine.getDiagnostics() })
    }
    pushEventToWeb(event as unknown as Record<string, unknown>)
  }
})

engine.setModel(prefs.selectedModel)

async function verifyAuthStateAsync(): Promise<void> {
  if (authCheckInFlight) return
  authCheckInFlight = true
  try {
    const verified = await authManager.verifyOrRefreshSession()
    if (verified) {
      authVerified = true
      engine.setAccessToken(verified.accessToken)
      pushAuthStateToWeb(verified)
      logger.info("auth", `Session verified (${verified.email || verified.accountId})`)
      void engine.start().catch((err: unknown) => {
        logger.warn("engine", `Warm start failed: ${err instanceof Error ? err.message : String(err)}`)
      })
    } else {
      authVerified = false
      engine.setAccessToken(null)
      pushAuthStateToWeb(null)
    }
    focusWebInput()
  } finally {
    authCheckInFlight = false
  }
}

function applyWorkingDirectory(rawPath: string): void {
  const canonical = canonicalExistingDirectory(rawPath)
  if (!canonical) {
    pushCwdStateToWeb()
    return
  }
  if (!engine.setCwd(canonical)) {
    pushCwdStateToWeb()
    return
  }
  activeCwd = canonical
  const updated = [canonical, ...recentCwds.filter((p) => p !== canonical)].slice(0, 8)
  recentCwds = savePersistedCwdState(canonical, updated)
  logger.info("workspace", `Switched cwd to ${canonical}`)
  pushCwdStateToWeb()
  void refreshGitStatusAndPush().catch(() => undefined)
  if (terminalManager.isRunning()) {
    void terminalManager.restart(canonical).catch(() => undefined)
  }
  focusWebInput()
}

async function pickWorkingDirectory(): Promise<void> {
  const win = primaryWindow()
  const result = win
    ? await dialog.showOpenDialog(win, {
        title: "Choose a working directory for OpenAgents",
        defaultPath: activeCwd,
        properties: ["openDirectory", "createDirectory"]
      })
    : await dialog.showOpenDialog({
        title: "Choose a working directory for OpenAgents",
        defaultPath: activeCwd,
        properties: ["openDirectory", "createDirectory"]
      })
  if (!result.canceled && result.filePaths[0]) {
    applyWorkingDirectory(result.filePaths[0])
  } else {
    focusWebInput()
  }
}

async function performLogout(): Promise<void> {
  authVerified = false
  engine.setAccessToken(null)
  await engine.interruptAll()
  replyPreviewByConv.clear()
  setDesktopStreamingProgress(windows.all(), false)
  pushAuthStateToWeb(null)
  await authManager.logout()
  pushAuthStateToWeb(null)
  logger.info("auth", "Signed out")
  focusWebInput()
}

async function handleExportDiagnostics(): Promise<Record<string, unknown>> {
  const git = lastGitSnapshot ?? (await getGitReviewSnapshot(activeCwd).catch(() => null))
  return exportDiagnosticsBundle(primaryWindow(), () => ({
    workspace: {
      cwd: activeCwd,
      recentCount: recentCwds.length,
      gitBranch: git?.branch ?? "",
      gitChangedFiles: git?.files.length ?? 0
    },
    prefs,
    engine: engine.getDiagnostics(),
    updater: getUpdateSnapshot(),
    terminalTabs: terminalManager.listTabs().map((t) => ({
      id: t.id,
      name: t.name,
      running: t.running,
      cwd: t.cwd,
      shell: t.shell
    })),
    logs: logger.getRecentEntries()
  }))
}

async function handleIdeInvoke(req: DesktopIdeInvokeRequest): Promise<Record<string, unknown>> {
  const method = typeof req?.method === "string" ? req.method : ""
  const params = req?.params ?? {}

  switch (method) {
    case "ideGetState": {
      const [git, worktreeInfo] = await Promise.all([
        refreshGitStatusAndPush(),
        listGitWorktreesAndBranches(activeCwd)
      ])
      return {
        cwd: activeCwd,
        recentCwds,
        prefs,
        models: OPENAGENTS_NEON_MODELS,
        git,
        worktrees: worktreeInfo.worktrees,
        branches: worktreeInfo.branches,
        externalApps: detectInstalledExternalApps(),
        diagnostics: engine.getDiagnostics(),
        terminalTabs: terminalManager.listTabs(),
        activeTerminalId: terminalManager.getActiveTabId(),
        terminalStatus: terminalManager.getStatus(),
        terminalScrollback: terminalManager.getScrollback(),
        updater: getUpdateSnapshot(),
        version: app.getVersion(),
        channel: String(import.meta.env.OA_CHANNEL ?? "prod"),
        os: currentDesktopOs(),
        versions: {
          electron: process.versions.electron,
          node: process.versions.node,
          chrome: process.versions.chrome
        },
        windowCount: windows.all().length
      }
    }

    case "ideSetPrefs": {
      const patch: Partial<DesktopPrefs> = {
        ...(typeof params["selectedModel"] === "string"
          ? { selectedModel: params["selectedModel"] }
          : {}),
        ...(typeof params["panelOpen"] === "boolean"
          ? { panelOpen: params["panelOpen"] }
          : {}),
        ...(params["activePanelTab"] === "files" ||
        params["activePanelTab"] === "review" ||
        params["activePanelTab"] === "terminal" ||
        params["activePanelTab"] === "context"
          ? { activePanelTab: params["activePanelTab"] as DesktopPanelTab }
          : {}),
        ...(typeof params["panelWidth"] === "number"
          ? { panelWidth: params["panelWidth"] }
          : {}),
        ...(typeof params["notificationsEnabled"] === "boolean"
          ? { notificationsEnabled: params["notificationsEnabled"] }
          : {}),
        ...(typeof params["preferredEditor"] === "string"
          ? { preferredEditor: params["preferredEditor"] }
          : {}),
        ...(typeof params["fontSize"] === "number"
          ? { fontSize: params["fontSize"] }
          : {})
      }
      prefs = store.savePrefs(patch)
      engine.setModel(prefs.selectedModel)
      pushIdeEventToWeb({ kind: "prefs", prefs })
      return { ok: true, prefs }
    }

    case "ideListDir": {
      const relDir = typeof params["relDir"] === "string" ? params["relDir"] : ""
      return listWorkspaceDirectory(activeCwd, relDir)
    }

    case "ideSearchFiles": {
      const query = typeof params["query"] === "string" ? params["query"] : ""
      const limit = typeof params["limit"] === "number" ? Math.max(1, Math.min(200, params["limit"])) : 60
      return { ok: true, files: searchWorkspaceFiles(activeCwd, query, limit) }
    }

    case "ideReadFile": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      return readWorkspaceFile(activeCwd, relPath) as unknown as Record<string, unknown>
    }

    case "ideWriteFile": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const content = typeof params["content"] === "string" ? params["content"] : ""
      const res = writeWorkspaceFile(activeCwd, relPath, content)
      if (res.ok) {
        void refreshGitStatusAndPush().catch(() => undefined)
      }
      return res as unknown as Record<string, unknown>
    }

    case "ideRevealPath": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const abs = relPath ? resolveWorkspaceAbsolutePath(activeCwd, relPath) : activeCwd
      return { ok: abs ? revealInFileManager(abs) : false }
    }

    case "ideDetectApps": {
      return { ok: true, apps: detectInstalledExternalApps() }
    }

    case "ideOpenInApp": {
      const appId = typeof params["appId"] === "string" ? params["appId"] : prefs.preferredEditor
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const abs = relPath ? resolveWorkspaceAbsolutePath(activeCwd, relPath) : activeCwd
      if (!abs) return { ok: false, error: "Path not found in workspace." }
      return openPathInExternalApp(appId, abs)
    }

    case "ideGitStatus": {
      const git = await refreshGitStatusAndPush()
      return { ok: true, git }
    }

    case "ideGitDiff": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const mode = params["mode"] === "staged" ? "staged" : "working"
      return getGitFileDiff(activeCwd, filePath, mode)
    }

    case "ideGitStage": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const res = await stageGitFile(activeCwd, filePath)
      const git = await refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitUnstage": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const res = await unstageGitFile(activeCwd, filePath)
      const git = await refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitStageAll": {
      const res = await stageAllGitFiles(activeCwd)
      const git = await refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitUnstageAll": {
      const res = await unstageAllGitFiles(activeCwd)
      const git = await refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitDiscard": {
      const filePath = typeof params["path"] === "string" ? params["path"] : ""
      const status = typeof params["status"] === "string" ? params["status"] : "modified"
      const res = await discardGitFile(activeCwd, filePath, status)
      const git = await refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitCommit": {
      const message = typeof params["message"] === "string" ? params["message"] : ""
      const res = await commitGitChanges(activeCwd, message)
      const git = await refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitInit": {
      const res = await initGitRepository(activeCwd)
      const git = await refreshGitStatusAndPush()
      return { ...res, git }
    }

    case "ideGitWorktrees": {
      const info = await listGitWorktreesAndBranches(activeCwd)
      return { ok: true, ...info }
    }

    case "ideGitSwitchBranch": {
      const branch = typeof params["branch"] === "string" ? params["branch"] : ""
      const res = await switchGitBranch(activeCwd, branch)
      const git = await refreshGitStatusAndPush()
      const info = await listGitWorktreesAndBranches(activeCwd)
      return { ...res, git, ...info }
    }

    case "ideGitCreateWorktree": {
      const branch = typeof params["branch"] === "string" ? params["branch"] : ""
      const res = await createGitWorktree(activeCwd, branch)
      if (res.ok && res.path) {
        applyWorkingDirectory(res.path)
      }
      const info = await listGitWorktreesAndBranches(activeCwd)
      return { ...res, ...info }
    }

    case "ideTermList": {
      return {
        ok: true,
        tabs: terminalManager.listTabs(),
        activeTabId: terminalManager.getActiveTabId()
      }
    }

    case "ideTermCreate": {
      const name = typeof params["name"] === "string" ? params["name"] : undefined
      const tab = await terminalManager.createTab(activeCwd, name)
      return { ok: true, tab, tabs: terminalManager.listTabs() }
    }

    case "ideTermClose": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : ""
      const ok = terminalManager.closeTab(tabId)
      return { ok, tabs: terminalManager.listTabs(), activeTabId: terminalManager.getActiveTabId() }
    }

    case "ideTermRename": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : ""
      const name = typeof params["name"] === "string" ? params["name"] : ""
      const ok = terminalManager.renameTab(tabId, name)
      return { ok, tabs: terminalManager.listTabs() }
    }

    case "ideTermStart": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      const tab = await terminalManager.ensureStarted(activeCwd, tabId)
      return {
        ok: true,
        tab,
        tabs: terminalManager.listTabs(),
        status: terminalManager.getStatus(tab.id),
        scrollback: tab.scrollback
      }
    }

    case "ideTermWrite": {
      const data = typeof params["data"] === "string" ? params["data"] : ""
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      if (data.length > 0) {
        await terminalManager.write(data, tabId)
      }
      return { ok: true }
    }

    case "ideTermInterrupt": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      terminalManager.interrupt(tabId)
      return { ok: true }
    }

    case "ideTermClear": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      terminalManager.clear(tabId)
      return { ok: true }
    }

    case "ideTermRestart": {
      const tabId = typeof params["tabId"] === "string" ? params["tabId"] : undefined
      const tab = await terminalManager.restart(activeCwd, tabId)
      return { ok: true, tab, tabs: terminalManager.listTabs() }
    }

    case "ideReplyPermission": {
      const id = typeof params["id"] === "string" ? params["id"] : ""
      const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : undefined
      const decision =
        params["decision"] === "always" || params["decision"] === "reject"
          ? params["decision"]
          : "once"
      const ok = await engine.replyPermission(id, decision, sessionId)
      if (ok) {
        pendingApprovalIds.delete(id)
        setDesktopBadgeCount(pendingApprovalIds.size)
      }
      return { ok }
    }

    case "ideSavedPermissions": {
      const permissions = await engine.listSavedPermissions()
      return { ok: true, permissions }
    }

    case "ideRemovePermission": {
      const id = typeof params["id"] === "string" ? params["id"] : ""
      const ok = await engine.removeSavedPermission(id)
      const permissions = await engine.listSavedPermissions()
      return { ok, permissions }
    }

    case "ideMcpStatus": {
      const servers = await engine.listMcpServers()
      return { ok: true, servers, configPath: engine.getConfigFilePath() }
    }

    case "ideMcpToggle": {
      const name = typeof params["name"] === "string" ? params["name"] : ""
      const connect = params["connect"] === true
      const res = await engine.toggleMcpServer(name, connect)
      const servers = await engine.listMcpServers()
      return { ...res, servers }
    }

    case "ideOpenConfig": {
      const configPath = engine.getConfigFilePath()
      await shell.openPath(configPath)
      return { ok: true, path: configPath }
    }

    case "ideCompactSession": {
      return engine.compactSession()
    }

    case "ideForkSession": {
      return engine.forkSession()
    }

    case "ideRevertSession": {
      const includeFiles = params["files"] !== false
      const res = await engine.revertLastTurn(includeFiles)
      if (res.ok) {
        void refreshGitStatusAndPush().catch(() => undefined)
      }
      return res
    }

    case "ideExportTranscript": {
      const res = await engine.exportSessionMarkdown()
      if (res.ok && res.markdown) {
        clipboard.writeText(res.markdown)
      }
      return res as unknown as Record<string, unknown>
    }

    case "ideAskBtw": {
      const question = typeof params["question"] === "string" ? params["question"] : ""
      return engine.askSideQuestion(question)
    }

    case "ideNewWindow": {
      const extra = createAdditionalWindow()
      attachWindowListeners(extra)
      logger.info("window", `Opened additional window (total: ${windows.all().length})`)
      return { ok: true, windowCount: windows.all().length }
    }

    case "idePickFolder": {
      if (authVerified) {
        await pickWorkingDirectory()
      }
      return { ok: true, cwd: activeCwd }
    }

    case "ideSwitchFolder": {
      const target = typeof params["path"] === "string" ? params["path"] : ""
      if (target) applyWorkingDirectory(target)
      return { ok: true, cwd: activeCwd }
    }

    case "ideCheckUpdate": {
      checkForUpdatesNow()
      return { ok: true }
    }

    case "ideExportDiagnostics": {
      return handleExportDiagnostics()
    }

    case "ideLogs": {
      return { ok: true, logPath: logger.getLogFilePath(), entries: logger.getRecentEntries() }
    }

    default:
      return { ok: false, error: `Unknown IDE method: ${method}` }
  }
}

function handleDesktopMessage(raw: unknown): void {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return
  const body = raw as Record<string, unknown>
  const method = typeof body["method"] === "string" ? body["method"] : ""
  const id = typeof body["id"] === "string" ? body["id"] : ""

  switch (method) {
    case "drag":
      return

    case "getAuth":
      if (authVerified && authManager.currentSession) {
        pushAuthStateToWeb(authManager.currentSession)
      } else {
        void verifyAuthStateAsync()
      }
      return

    case "authMagicStart": {
      const email = typeof body["email"] === "string" ? body["email"] : ""
      void authManager.startMagicAuth(email).then((res) => pushRpcReplyToWeb(id, res))
      return
    }

    case "authMagicVerify": {
      const email = typeof body["email"] === "string" ? body["email"] : ""
      const code = typeof body["code"] === "string" ? body["code"] : ""
      void authManager.verifyMagicAuth(email, code).then(({ ack, session }) => {
        if (session) {
          authVerified = true
          engine.setAccessToken(session.accessToken)
          pushAuthStateToWeb(session)
          void engine.start().catch(() => undefined)
        }
        pushRpcReplyToWeb(id, ack)
      })
      return
    }

    case "authOAuth": {
      const provider = typeof body["provider"] === "string" ? body["provider"] : "GoogleOAuth"
      const emailHint = typeof body["emailHint"] === "string" ? body["emailHint"] : undefined
      void authManager.startOAuth(provider, emailHint).then(({ ack, session }) => {
        if (session) {
          authVerified = true
          engine.setAccessToken(session.accessToken)
          pushAuthStateToWeb(session)
          void engine.start().catch(() => undefined)
        }
        primaryWindow()?.focus()
        pushRpcReplyToWeb(id, ack)
      })
      return
    }

    case "authSyncToken": {
      const forceRefresh = body["forceRefresh"] === true
      if (!authVerified) {
        pushRpcReplyToWeb(id, { ok: false, message: "Not signed in." })
        return
      }
      void authManager.getSyncToken(forceRefresh).then((res) => pushRpcReplyToWeb(id, res))
      return
    }

    case "authLogout":
      void performLogout().then(() => {
        if (id) pushRpcReplyToWeb(id, { ok: true })
      })
      return

    case "creditsStatus":
      if (!authVerified) {
        pushRpcReplyToWeb(id, { ok: false, error: "Not signed in." })
        return
      }
      void authManager.getCreditsStatus().then((res) => pushRpcReplyToWeb(id, res))
      return

    case "creditsClaim":
      if (!authVerified) {
        pushRpcReplyToWeb(id, { ok: false, error: "Not signed in." })
        return
      }
      void authManager.claimStarterCredits().then((res) => pushRpcReplyToWeb(id, res))
      return

    case "connectGitHub":
      if (!authVerified) {
        pushRpcReplyToWeb(id, { ok: false, message: "Not signed in." })
        return
      }
      void authManager.startGitHubConnect().then((res) => pushRpcReplyToWeb(id, res))
      return

    case "cloudApi": {
      if (!authVerified) {
        pushRpcReplyToWeb(id, { ok: false, status: 401, error: "Not signed in." })
        return
      }
      const reqMethod = typeof body["httpMethod"] === "string" ? body["httpMethod"] : "GET"
      const reqPath = typeof body["path"] === "string" ? body["path"] : ""
      const rawPayload = body["payload"]
      const reqBody =
        typeof rawPayload === "object" && rawPayload !== null && !Array.isArray(rawPayload)
          ? (rawPayload as Record<string, unknown>)
          : undefined
      void authManager.cloudApiRequest(reqMethod, reqPath, reqBody).then((res) => pushRpcReplyToWeb(id, res))
      return
    }

    case "getUpdateState":
      pushEventToWeb(getUpdateSnapshot() as unknown as Record<string, unknown>)
      return

    case "checkForUpdate":
      checkForUpdatesNow()
      return

    case "applyUpdate":
      if (!engine.isTurnActive()) {
        applyDownloadedUpdateNow()
      }
      return

    case "getCwd":
      pushCwdStateToWeb()
      return

    case "pickCwd":
      if (authVerified) void pickWorkingDirectory()
      return

    case "setCwd":
      if (authVerified && typeof body["path"] === "string") {
        applyWorkingDirectory(body["path"])
      }
      return

    case "setConversation":
      if (authVerified) {
        const conversationId = typeof body["conversationId"] === "string" ? body["conversationId"] : ""
        const knownChildIds = Array.isArray(body["knownChildIds"])
          ? body["knownChildIds"].filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          : undefined
        engine.setConversation(conversationId)
        if (conversationId.trim().length > 0 || (knownChildIds && knownChildIds.length > 0)) {
          void engine.hydrateSubagentsForConversation(conversationId, knownChildIds).catch(() => undefined)
        }
      }
      return

    case "getSubagents": {
      if (!authVerified) {
        pushRpcReplyToWeb(id, { ok: false, subagents: [] })
        return
      }
      const conversationId = typeof body["conversationId"] === "string" ? body["conversationId"] : undefined
      const knownChildIds = Array.isArray(body["knownChildIds"])
        ? body["knownChildIds"].filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        : undefined
      void engine
        .hydrateSubagentsForConversation(conversationId, knownChildIds)
        .then((subagents) => pushRpcReplyToWeb(id, { ok: true, subagents }))
        .catch(() => pushRpcReplyToWeb(id, { ok: false, subagents: [] }))
      return
    }

    case "getSubagentDetail": {
      if (!authVerified) {
        pushRpcReplyToWeb(id, { ok: false, subagent: null })
        return
      }
      const subagentId = typeof body["subagentId"] === "string" ? body["subagentId"] : ""
      void engine
        .getSubagentDetail(subagentId)
        .then((subagent) => pushRpcReplyToWeb(id, { ok: subagent !== null, subagent }))
        .catch(() => pushRpcReplyToWeb(id, { ok: false, subagent: null }))
      return
    }

    case "stopSubagent": {
      if (!authVerified) {
        pushRpcReplyToWeb(id, { ok: false, error: "Not signed in." })
        return
      }
      const subagentId = typeof body["subagentId"] === "string" ? body["subagentId"] : ""
      void engine
        .stopSubagent(subagentId)
        .then((res) => pushRpcReplyToWeb(id, res))
        .catch((err: unknown) =>
          pushRpcReplyToWeb(id, { ok: false, error: err instanceof Error ? err.message : String(err) })
        )
      return
    }

    case "sendSubagentMessage": {
      if (!authVerified) {
        pushRpcReplyToWeb(id, { ok: false, error: "Not signed in." })
        return
      }
      const subagentId = typeof body["subagentId"] === "string" ? body["subagentId"] : ""
      const text = typeof body["text"] === "string" ? body["text"] : ""
      void engine
        .sendSubagentMessage(subagentId, text)
        .then((res) => pushRpcReplyToWeb(id, res))
        .catch((err: unknown) =>
          pushRpcReplyToWeb(id, { ok: false, error: err instanceof Error ? err.message : String(err) })
        )
      return
    }

    case "interrupt":
      if (authVerified) {
        const conversationId =
          typeof body["conversationId"] === "string" ? body["conversationId"].trim() : ""
        void engine.interrupt(conversationId || undefined).finally(() => {
          if (!engine.isTurnActive()) {
            setDesktopStreamingProgress(windows.all(), false)
          }
        })
      }
      return

    case "submit": {
      if (!authVerified || !authManager.isAuthenticated) {
        pushAuthStateToWeb(null)
        pushSubmitAckToWeb(id, false)
        return
      }
      const conversationId =
        typeof body["conversationId"] === "string" ? body["conversationId"].trim() : ""
      const rawText = typeof body["text"] === "string" ? body["text"] : ""
      const attachments = sanitizeImageAttachments(body["attachments"])
      const trimmed = rawText.trim()
      const candidateText =
        trimmed.length === 0 && attachments.length > 0
          ? attachments.length === 1
            ? "Analyze the attached image."
            : "Analyze the attached images."
          : trimmed
      if (candidateText.length === 0) {
        pushSubmitAckToWeb(id, false)
        return
      }
      replyPreviewByConv.delete(conversationId || "__default__")
      setDesktopStreamingProgress(windows.all(), true)
      pushSubmitAckToWeb(id, true)
      void engine.sendPrompt(candidateText, {
        ...(conversationId.length > 0 ? { conversationId } : {}),
        attachments,
        model: prefs.selectedModel
      })
      return
    }

    default:
      return
  }
}

function attachWindowListeners(win: BrowserWindow): void {
  windows.register(win)
  win.on("focus", () => {
    focusWebInput()
    void refreshGitStatusAndPush().catch(() => undefined)
  })
  win.on("enter-full-screen", () => {
    void win.webContents.executeJavaScript(
      `document.documentElement.setAttribute("data-desktop-fullscreen", "true");`
    )
  })
  win.on("leave-full-screen", () => {
    void win.webContents.executeJavaScript(
      `document.documentElement.removeAttribute("data-desktop-fullscreen");`
    )
  })
  win.webContents.on("did-finish-load", () => {
    pushCwdStateToWeb()
    if (authVerified && authManager.currentSession) {
      pushAuthStateToWeb(authManager.currentSession)
    } else {
      void verifyAuthStateAsync()
    }
    focusWebInput()
  })
}

export function handleIncomingDeepLink(url: string): void {
  authManager.handleDeepLink(url)
  const win = primaryWindow()
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
}

export function bootstrapDesktop(pendingDeepLinks: ReadonlyArray<string>): void {
  logger.info("boot", `OpenAgents Desktop ${app.getVersion()} starting`)
  void resolveLoginShellEnv().catch(() => undefined)

  ipcMain.removeHandler(OA_IPC.GET_INITIAL_STATE)
  ipcMain.handle(
    OA_IPC.GET_INITIAL_STATE,
    (): DesktopInitialState => ({
      os: currentDesktopOs(),
      cwd: activeCwd,
      recentCwds,
      version: app.getVersion(),
      channel: String(import.meta.env.OA_CHANNEL ?? "prod")
    })
  )

  ipcMain.removeHandler(OA_IPC.IDE_INVOKE)
  ipcMain.handle(OA_IPC.IDE_INVOKE, (_event, payload: DesktopIdeInvokeRequest) =>
    handleIdeInvoke(payload)
  )

  ipcMain.on(OA_IPC.MESSAGE, (_event, payload: unknown) => {
    handleDesktopMessage(payload)
  })

  installApplicationMenu({
    newChat: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "new-chat"),
    newWindow: () => {
      const extra = createAdditionalWindow()
      attachWindowListeners(extra)
    },
    openSettings: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "open-settings"),
    openBtw: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "open-btw"),
    toggleSidebar: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "toggle-sidebar"),
    togglePanel: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "toggle-panel"),
    openPanelTab: (tab) => sendToFocusedRenderer(OA_IPC.SHORTCUT, `panel-${tab}`),
    openCommandPalette: () => sendToFocusedRenderer(OA_IPC.SHORTCUT, "command-palette"),
    pickFolder: () => {
      if (authVerified) void pickWorkingDirectory()
    },
    revealFolder: () => {
      revealInFileManager(activeCwd)
    },
    exportDiagnostics: () => {
      void handleExportDiagnostics()
    },
    checkForUpdates: () => checkForUpdatesNow(),
    logout: () => {
      void performLogout()
    }
  })

  authManager.setGitHubCallbackHandler(() => {
    pushEventToWeb({ kind: "creditsRefresh", autoClaim: true })
  })

  const win = getEarlyWindow() ?? createEarlyWindow()
  attachWindowListeners(win)

  for (const link of pendingDeepLinks) {
    handleIncomingDeepLink(link)
  }

  if (!win.webContents.isLoadingMainFrame()) {
    pushCwdStateToWeb()
    void verifyAuthStateAsync()
    focusWebInput()
  }

  app.on("activate", () => {
    const existing = primaryWindow()
    if (existing) {
      existing.show()
      existing.focus()
      focusWebInput()
    } else {
      const recreated = createEarlyWindow()
      attachWindowListeners(recreated)
    }
  })

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit()
    }
  })

  app.on("before-quit", () => {
    setDesktopStreamingProgress(windows.all(), false)
    setDesktopBadgeCount(0)
    terminalManager.kill()
    void engine.close()
    store.close()
  })

  initAutoUpdater((snapshot) => {
    pushEventToWeb(snapshot as unknown as Record<string, unknown>)
  })

  if (process.env["OA_SMOKE_EXIT"] === "1") {
    void runPackagedSmokeCheck(win)
  }
}

async function runPackagedSmokeCheck(win: BrowserWindow): Promise<void> {
  try {
    if (win.webContents.isLoadingMainFrame()) {
      await new Promise<void>((resolve) => {
        win.webContents.once("did-finish-load", () => resolve())
      })
    }

    const oc = await engine.start()
    const clientReady = Boolean(oc)

    const domCheck = (await win.webContents.executeJavaScript(
      `(async () => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const appEl = document.getElementById("app");
          if (appEl && appEl.children.length > 0) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const hostAttr = document.documentElement.getAttribute("data-desktop-host") || "";
        const osAttr = document.documentElement.getAttribute("data-desktop-os") || "";
        const hasBridge =
          typeof window.__oaDesktopPostMessage === "function" &&
          typeof window.electron?.postMessage === "function" &&
          typeof window.electron?.invokeIde === "function";
        const initialState = window.electron?.initialState ? await window.electron.initialState : null;
        const ideState = window.electron?.invokeIde ? await window.electron.invokeIde("ideGetState") : null;
        const dirListing = window.electron?.invokeIde ? await window.electron.invokeIde("ideListDir", { relDir: "" }) : null;
        const appsRes = window.electron?.invokeIde ? await window.electron.invokeIde("ideDetectApps") : null;
        const permsRes = window.electron?.invokeIde ? await window.electron.invokeIde("ideSavedPermissions") : null;
        const mcpRes = window.electron?.invokeIde ? await window.electron.invokeIde("ideMcpStatus") : null;
        const wtRes = window.electron?.invokeIde ? await window.electron.invokeIde("ideGitWorktrees") : null;
        const appChildren = document.getElementById("app")?.children.length ?? 0;
        return {
          url: window.location.href,
          hostAttr,
          osAttr,
          hasBridge,
          appChildren,
          initialState,
          ideOk: Boolean(ideState && Array.isArray(ideState.models) && ideState.models.length > 0),
          dirOk: Boolean(dirListing && dirListing.ok === true),
          appsCount: Array.isArray(appsRes?.apps) ? appsRes.apps.length : 0,
          permsOk: Boolean(permsRes && permsRes.ok === true),
          mcpOk: Boolean(mcpRes && mcpRes.ok === true),
          wtOk: Boolean(wtRes && wtRes.ok === true),
          modelCount: Array.isArray(ideState?.models) ? ideState.models.length : 0
        };
      })()`
    )) as {
      readonly url: string
      readonly hostAttr: string
      readonly osAttr: string
      readonly hasBridge: boolean
      readonly appChildren: number
      readonly initialState: DesktopInitialState | null
      readonly ideOk: boolean
      readonly dirOk: boolean
      readonly appsCount: number
      readonly permsOk: boolean
      readonly mcpOk: boolean
      readonly wtOk: boolean
      readonly modelCount: number
    }

    const ok =
      domCheck.hostAttr === "electron" &&
      domCheck.hasBridge &&
      domCheck.appChildren > 0 &&
      domCheck.initialState !== null &&
      domCheck.ideOk &&
      domCheck.dirOk &&
      domCheck.permsOk &&
      domCheck.mcpOk &&
      domCheck.wtOk &&
      clientReady

    console.log(
      `OA_SMOKE_RESULT ${JSON.stringify({
        ok,
        isPackaged: app.isPackaged,
        url: domCheck.url,
        hostAttr: domCheck.hostAttr,
        osAttr: domCheck.osAttr,
        hasBridge: domCheck.hasBridge,
        appChildren: domCheck.appChildren,
        os: domCheck.initialState?.os ?? null,
        channel: domCheck.initialState?.channel ?? null,
        ideOk: domCheck.ideOk,
        dirOk: domCheck.dirOk,
        appsCount: domCheck.appsCount,
        permsOk: domCheck.permsOk,
        mcpOk: domCheck.mcpOk,
        wtOk: domCheck.wtOk,
        modelCount: domCheck.modelCount,
        clientReady
      })}`
    )
    terminalManager.kill()
    await engine.close()
    store.close()
    app.exit(ok ? 0 : 1)
  } catch (err) {
    console.error("OA_SMOKE_ERROR", err instanceof Error ? err.stack ?? err.message : String(err))
    terminalManager.kill()
    await engine.close().catch(() => undefined)
    store.close()
    app.exit(1)
  }
}
