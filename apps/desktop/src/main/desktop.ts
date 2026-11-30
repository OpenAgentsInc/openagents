// Firm reason: 6 (Electron main desktop controller wiring WorkOS Auth, OpenCode v2 Effect SDK Neon engine, and BareApp IPC).
import { app, BrowserWindow, dialog, ipcMain } from "electron"
import {
  OpenAgentsEngine,
  type EngineImageAttachment
} from "../../../../web/src/opencode/index.ts"
import { OA_IPC, type DesktopInitialState } from "../shared/ipc.ts"
import { BareAuthManager, type BareAuthSession } from "./auth.ts"
import { installApplicationMenu } from "./menu.ts"
import {
  canonicalExistingDirectory,
  loadPersistedCwdState,
  savePersistedCwdState
} from "./state.ts"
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

let activeWindow: BrowserWindow | null = null
const authManager = new BareAuthManager()
let authVerified = false
let authCheckInFlight = false

const persistedCwd = loadPersistedCwdState()
let activeCwd = persistedCwd.cwd
let recentCwds: ReadonlyArray<string> = persistedCwd.recentCwds

function sendToRenderer(channel: string, payload?: unknown): void {
  const win = activeWindow && !activeWindow.isDestroyed() ? activeWindow : getEarlyWindow()
  if (!win || win.isDestroyed()) return
  win.webContents.send(channel, payload)
}

function pushEventToWeb(event: Record<string, unknown>): void {
  sendToRenderer(OA_IPC.EVENT, event)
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
}

const engine = new OpenAgentsEngine({
  cwd: activeCwd,
  apiOrigin: authManager.apiOrigin,
  requireAuth: true,
  initialAuthHeader: null,
  onEvent: (event) => {
    if (event.kind === "ready") return
    pushEventToWeb(event as unknown as Record<string, unknown>)
  }
})

async function verifyAuthStateAsync(): Promise<void> {
  if (authCheckInFlight) return
  authCheckInFlight = true
  try {
    const verified = await authManager.verifyOrRefreshSession()
    if (verified) {
      authVerified = true
      engine.setAccessToken(verified.accessToken)
      pushAuthStateToWeb(verified)
      // Warm OpenCode Effect host once authentication is verified.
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

function handleDesktopMessage(raw: unknown): void {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return
  const body = raw as Record<string, unknown>
  const method = typeof body["method"] === "string" ? body["method"] : ""
  const id = typeof body["id"] === "string" ? body["id"] : ""

  switch (method) {
    case "drag":
      // Electron handles dragging natively via CSS -webkit-app-region: drag.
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
      pushSubmitAckToWeb(id, true)
      void engine.sendPrompt(candidateText, { attachments })
      return
    }

    default:
      return
  }
}

function attachWindowListeners(win: BrowserWindow): void {
  activeWindow = win
  win.on("focus", () => focusWebInput())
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

  ipcMain.on(OA_IPC.MESSAGE, (_event, payload: unknown) => {
    handleDesktopMessage(payload)
  })

  installApplicationMenu({
    newChat: () => sendToRenderer(OA_IPC.SHORTCUT, "new-chat"),
    toggleSidebar: () => sendToRenderer(OA_IPC.SHORTCUT, "toggle-sidebar"),
    pickFolder: () => {
      if (authVerified) void pickWorkingDirectory()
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

  // If the page already finished loading while we waited for the asset burst, push state immediately.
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
    void engine.close()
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
          typeof window.electron?.postMessage === "function";
        const initialState = window.electron?.initialState ? await window.electron.initialState : null;
        const appChildren = document.getElementById("app")?.children.length ?? 0;
        return { url: window.location.href, hostAttr, osAttr, hasBridge, appChildren, initialState };
      })()`
    )) as {
      readonly url: string
      readonly hostAttr: string
      readonly osAttr: string
      readonly hasBridge: boolean
      readonly appChildren: number
      readonly initialState: DesktopInitialState | null
    }

    const oc = await engine.start()
    const clientReady = Boolean(oc)

    const ok =
      domCheck.hostAttr === "electron" &&
      domCheck.hasBridge &&
      domCheck.appChildren > 0 &&
      domCheck.initialState !== null &&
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
        clientReady
      })}`
    )
    await engine.close()
    app.exit(ok ? 0 : 1)
  } catch (err) {
    console.error("OA_SMOKE_ERROR", err instanceof Error ? err.stack ?? err.message : String(err))
    await engine.close().catch(() => undefined)
    app.exit(1)
  }
}
