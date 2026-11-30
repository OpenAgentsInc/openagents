// Firm reason: 6 (Electron main desktop controller wiring WorkOS Auth, OpenCode v2 Effect SDK Neon engine, SQLite store, and IDE panels).
import { app, BrowserWindow, dialog, ipcMain } from "electron"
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
import {
  listWorkspaceDirectory,
  readWorkspaceFile,
  resolveWorkspaceAbsolutePath,
  searchWorkspaceFiles
} from "./ide/files.ts"
import {
  getGitFileDiff,
  getGitReviewSnapshot,
  stageGitFile,
  unstageGitFile,
  type GitReviewSnapshot
} from "./ide/git.ts"
import { DesktopTerminalManager } from "./ide/terminal.ts"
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
import { currentDesktopOs } from "./windows/defaults.ts"
import { createEarlyWindow, getEarlyWindow } from "./windows/early.ts"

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

const store = getSharedDesktopStore()
let prefs: DesktopPrefs = store.getPrefs()

let activeWindow: BrowserWindow | null = null
const authManager = new BareAuthManager()
let authVerified = false
let authCheckInFlight = false

const persistedCwd = loadPersistedCwdState()
let activeCwd = persistedCwd.cwd
let recentCwds: ReadonlyArray<string> = persistedCwd.recentCwds
let lastGitSnapshot: GitReviewSnapshot | null = null
let lastReplyPreview = ""

function sendToRenderer(channel: string, payload?: unknown): void {
  const win = activeWindow && !activeWindow.isDestroyed() ? activeWindow : getEarlyWindow()
  if (!win || win.isDestroyed()) return
  win.webContents.send(channel, payload)
}

function pushEventToWeb(event: Record<string, unknown>): void {
  sendToRenderer(OA_IPC.EVENT, event)
}

function pushIdeEventToWeb(event: Record<string, unknown>): void {
  sendToRenderer(OA_IPC.IDE_EVENT, event)
}

function pushRpcReplyToWeb(id: string, result: Record<string, unknown>): void {
  if (!id) return
  sendToRenderer(OA_IPC.RPC, { id, result })
}

function pushSubmitAckToWeb(id: string, accepted: boolean): void {
  if (!id) return
  sendToRenderer(OA_IPC.ACK, { id, accepted })
}

function focusWebInput(): void {
  sendToRenderer(OA_IPC.FOCUS)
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
  onData: (chunk) => {
    pushIdeEventToWeb({ kind: "term_data", chunk })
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
    if (event.kind === "ready") return
    if (event.kind === "reply") {
      lastReplyPreview = (lastReplyPreview + event.text).slice(0, 240)
    }
    if (event.kind === "permission_asked") {
      pushIdeEventToWeb({ kind: "permission_asked", request: event })
      showBackgroundNotification(
        activeWindow,
        prefs.notificationsEnabled,
        "OpenAgents needs approval",
        event.message || `${event.action}: ${event.resources.join(", ")}`
      )
      return
    }
    if (event.kind === "permission_replied") {
      pushIdeEventToWeb({ kind: "permission_replied", id: event.id, reply: event.reply })
      return
    }
    if (event.kind === "usage") {
      pushIdeEventToWeb({ kind: "usage", usage: event })
      return
    }
    if (event.kind === "ended") {
      if (event.ending === "finished") {
        showBackgroundNotification(
          activeWindow,
          prefs.notificationsEnabled,
          "OpenAgents finished",
          lastReplyPreview.trim() || "Turn completed."
        )
      }
      lastReplyPreview = ""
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
      void engine.start().catch(() => undefined)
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
  pushCwdStateToWeb()
  void refreshGitStatusAndPush().catch(() => undefined)
  if (terminalManager.isRunning()) {
    void terminalManager.restart(canonical).catch(() => undefined)
  }
  focusWebInput()
}

async function pickWorkingDirectory(): Promise<void> {
  const win = activeWindow && !activeWindow.isDestroyed() ? activeWindow : getEarlyWindow()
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
  await engine.interrupt()
  pushAuthStateToWeb(null)
  await authManager.logout()
  pushAuthStateToWeb(null)
  focusWebInput()
}

async function handleExportDiagnostics(): Promise<Record<string, unknown>> {
  const git = lastGitSnapshot ?? (await getGitReviewSnapshot(activeCwd).catch(() => null))
  return exportDiagnosticsBundle(activeWindow, () => ({
    workspace: {
      cwd: activeCwd,
      recentCount: recentCwds.length,
      gitBranch: git?.branch ?? "",
      gitChangedFiles: git?.files.length ?? 0
    },
    prefs,
    engine: engine.getDiagnostics(),
    updater: getUpdateSnapshot(),
    terminal: terminalManager.getStatus()
  }))
}

async function handleIdeInvoke(req: DesktopIdeInvokeRequest): Promise<Record<string, unknown>> {
  const method = typeof req?.method === "string" ? req.method : ""
  const params = req?.params ?? {}

  switch (method) {
    case "ideGetState": {
      const git = await refreshGitStatusAndPush()
      return {
        cwd: activeCwd,
        recentCwds,
        prefs,
        models: OPENAGENTS_NEON_MODELS,
        git,
        diagnostics: engine.getDiagnostics(),
        terminalStatus: terminalManager.getStatus(),
        terminalScrollback: terminalManager.getScrollback(),
        updater: getUpdateSnapshot(),
        version: app.getVersion(),
        os: currentDesktopOs()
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

    case "ideRevealPath": {
      const relPath = typeof params["relPath"] === "string" ? params["relPath"] : ""
      const abs = relPath ? resolveWorkspaceAbsolutePath(activeCwd, relPath) : activeCwd
      return { ok: abs ? revealInFileManager(abs) : false }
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

    case "ideTermStart": {
      await terminalManager.ensureStarted(activeCwd)
      return {
        ok: true,
        status: terminalManager.getStatus(),
        scrollback: terminalManager.getScrollback()
      }
    }

    case "ideTermWrite": {
      const data = typeof params["data"] === "string" ? params["data"] : ""
      if (data.length > 0) {
        await terminalManager.write(data)
      }
      return { ok: true }
    }

    case "ideTermInterrupt": {
      terminalManager.interrupt()
      return { ok: true }
    }

    case "ideTermClear": {
      terminalManager.clear()
      return { ok: true }
    }

    case "ideTermRestart": {
      await terminalManager.restart(activeCwd)
      return { ok: true, status: terminalManager.getStatus() }
    }

    case "ideReplyPermission": {
      const id = typeof params["id"] === "string" ? params["id"] : ""
      const sessionId = typeof params["sessionId"] === "string" ? params["sessionId"] : undefined
      const decision =
        params["decision"] === "always" || params["decision"] === "reject"
          ? params["decision"]
          : "once"
      const ok = await engine.replyPermission(id, decision, sessionId)
      return { ok }
    }

    case "idePickFolder": {
      if (authVerified) {
        await pickWorkingDirectory()
      }
      return { ok: true, cwd: activeCwd }
    }

    case "ideCheckUpdate": {
      checkForUpdatesNow()
      return { ok: true }
    }

    case "ideExportDiagnostics": {
      return handleExportDiagnostics()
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
        activeWindow?.focus()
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
        engine.setConversation(conversationId)
      }
      return

    case "interrupt":
      if (authVerified) {
        void engine.interrupt()
      }
      return

    case "submit": {
      if (!authVerified || !authManager.isAuthenticated) {
        pushAuthStateToWeb(null)
        pushSubmitAckToWeb(id, false)
        return
      }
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
      lastReplyPreview = ""
      pushSubmitAckToWeb(id, true)
      void engine.sendPrompt(candidateText, { attachments, model: prefs.selectedModel })
      return
    }

    default:
      return
  }
}

function attachWindowListeners(win: BrowserWindow): void {
  activeWindow = win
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
  if (activeWindow && !activeWindow.isDestroyed()) {
    if (activeWindow.isMinimized()) activeWindow.restore()
    activeWindow.focus()
  }
}

export function bootstrapDesktop(pendingDeepLinks: ReadonlyArray<string>): void {
  // Resolve login shell PATH asynchronously so Finder-launched macOS/Linux apps see user toolchains.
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
    newChat: () => sendToRenderer(OA_IPC.SHORTCUT, "new-chat"),
    toggleSidebar: () => sendToRenderer(OA_IPC.SHORTCUT, "toggle-sidebar"),
    togglePanel: () => sendToRenderer(OA_IPC.SHORTCUT, "toggle-panel"),
    openPanelTab: (tab) => sendToRenderer(OA_IPC.SHORTCUT, `panel-${tab}`),
    openCommandPalette: () => sendToRenderer(OA_IPC.SHORTCUT, "command-palette"),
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
    const existing = getEarlyWindow()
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
      readonly modelCount: number
    }

    const oc = await engine.start()
    const clientReady = Boolean(oc)

    const ok =
      domCheck.hostAttr === "electron" &&
      domCheck.hasBridge &&
      domCheck.appChildren > 0 &&
      domCheck.initialState !== null &&
      domCheck.ideOk &&
      domCheck.dirOk &&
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
