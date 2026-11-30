// Firm reason: 6 (Electron auto-updater wiring via electron-updater — Node/Electron only).
import { app, dialog } from "electron"
import electronUpdater from "electron-updater"
import { formatUpdaterError } from "./updater-error.ts"

const { autoUpdater } = electronUpdater

export interface DesktopUpdateSnapshot {
  readonly kind: "update"
  readonly status: "idle" | "checking" | "up_to_date" | "available" | "updating" | "ready" | "error"
  readonly channel: "dev" | "production"
  readonly currentVersion: string
  readonly currentBuild: number
  readonly currentCommit: string
  readonly latestVersion: string
  readonly latestBuild: number
  readonly latestCommit: string
  readonly summary: string
  readonly canAutoApply: boolean
  readonly autoApplyMode: "download" | "none"
  readonly detail: string
}

let initialized = false
let onStateChange: ((snapshot: DesktopUpdateSnapshot) => void) | null = null
let updateDownloaded = false
let manualCheckInFlight = false

const resolvedChannel = (): "dev" | "production" => {
  const raw = String(import.meta.env.OA_CHANNEL ?? "prod")
  return raw === "dev" ? "dev" : "production"
}

let currentState: DesktopUpdateSnapshot = {
  kind: "update",
  status: "idle",
  channel: resolvedChannel(),
  currentVersion: app.getVersion(),
  currentBuild: 0,
  currentCommit: "",
  latestVersion: app.getVersion(),
  latestBuild: 0,
  latestCommit: "",
  summary: "",
  canAutoApply: false,
  autoApplyMode: "download",
  detail: ""
}

function setState(patch: Partial<DesktopUpdateSnapshot>): void {
  currentState = { ...currentState, ...patch, kind: "update", currentVersion: app.getVersion() }
  onStateChange?.(currentState)
}

function handleUpdaterFailure(err: unknown): void {
  const formatted = formatUpdaterError(err)
  const wasManual = manualCheckInFlight
  manualCheckInFlight = false
  console.warn("[updater] check failed:", formatted.message)

  // Background startup checks and unpublished update feeds (404) must fail silently
  // without cluttering the sidebar with an error banner.
  if (!wasManual) {
    setState({ status: "idle", detail: "", canAutoApply: false })
    return
  }

  if (formatted.missingFeed) {
    setState({ status: "up_to_date", detail: "", canAutoApply: false })
    return
  }

  setState({ status: "error", detail: formatted.message, canAutoApply: false })
}

export function getUpdateSnapshot(): DesktopUpdateSnapshot {
  return currentState
}

export function initAutoUpdater(listener?: (snapshot: DesktopUpdateSnapshot) => void): void {
  if (listener) onStateChange = listener
  if (initialized || !app.isPackaged || process.env["OA_SMOKE_EXIT"] === "1") return
  initialized = true

  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on("checking-for-update", () => {
    if (manualCheckInFlight) {
      setState({ status: "checking", detail: "" })
    }
  })

  autoUpdater.on("update-available", (info) => {
    manualCheckInFlight = false
    setState({
      status: "updating",
      latestVersion: info.version,
      summary: `Downloading OpenAgents ${info.version}…`,
      canAutoApply: true,
      autoApplyMode: "download",
      detail: ""
    })
  })

  autoUpdater.on("update-not-available", (info) => {
    manualCheckInFlight = false
    setState({
      status: "up_to_date",
      latestVersion: info.version || app.getVersion(),
      canAutoApply: false,
      detail: ""
    })
  })

  autoUpdater.on("error", (err) => {
    handleUpdaterFailure(err)
  })

  autoUpdater.on("update-downloaded", (info) => {
    manualCheckInFlight = false
    updateDownloaded = true
    setState({
      status: "ready",
      latestVersion: info.version,
      summary: `OpenAgents ${info.version} is ready to restart.`,
      canAutoApply: true,
      autoApplyMode: "download",
      detail: ""
    })
    void dialog
      .showMessageBox({
        type: "info",
        title: "OpenAgents Update Ready",
        message: `OpenAgents ${info.version} has been downloaded.`,
        detail: "Restart now to apply the update.",
        buttons: ["Restart & Update", "Later"],
        defaultId: 0,
        cancelId: 1
      })
      .then(({ response }) => {
        if (response === 0) autoUpdater.quitAndInstall()
      })
  })

  setTimeout(() => {
    manualCheckInFlight = false
    void autoUpdater.checkForUpdates().catch(() => undefined)
  }, 15_000)
}

export function checkForUpdatesNow(): void {
  if (!app.isPackaged) {
    setState({ status: "up_to_date", detail: "Local dev build" })
    return
  }
  manualCheckInFlight = true
  setState({ status: "checking", detail: "" })
  void autoUpdater.checkForUpdates().catch((err: unknown) => {
    handleUpdaterFailure(err)
  })
}

export function applyDownloadedUpdateNow(): void {
  if (!app.isPackaged) return
  if (updateDownloaded) {
    autoUpdater.quitAndInstall()
  } else {
    checkForUpdatesNow()
  }
}
