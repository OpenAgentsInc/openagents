// Firm reason: 6 (Electron auto-updater wiring via electron-updater + #14189 dev/prod channel manifest policy — Node/Electron only).
import { app, dialog } from "electron"
import electronUpdater from "electron-updater"
import os from "node:os"
import path from "node:path"
import type { QuitScope } from "@openagentsinc/agent"
import { defaultApiHttpBoundary } from "@openagentsinc/shared/effect-http-client.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { getDesktopLogger, type DesktopLogger } from "./logging.ts"
import { isSmokeExitEnabled } from "./smoke/smokeEnv.ts"
import {
  bundlePathFromExecutable,
  downloadAndUnpackAppUpdate,
  installExtractedAppBundle
} from "./updater/streamingUpdater.ts"
import {
  evaluateDesktopManifestUpdate,
  formatDesktopDisplayVersion,
  formatUpdaterError,
  readStampedBuildInfo,
  type DesktopBuildIdentity,
  type DesktopManifestPayload
} from "./updater-error.ts"

const { autoUpdater } = electronUpdater
const DEFAULT_CLOUD_ORIGIN = (process.env["OA_CLOUD_ORIGIN"] ?? "https://openagents.com").replace(/\/+$/, "")
const DEV_POLL_INTERVAL_MS = 10 * 60 * 1000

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
let pendingQuitScope: QuitScope = "quit"

export function setNextQuitScope(scope: QuitScope): void {
  pendingQuitScope = scope
}

export function getPendingQuitScope(): QuitScope {
  if (process.env["OA_QUIT_SCOPE"] === "restart") return "restart"
  return pendingQuitScope
}

const resolvedChannel = (): "dev" | "production" => {
  const raw = String(import.meta.env.OA_CHANNEL ?? "prod")
  return raw === "dev" ? "dev" : "production"
}

const buildIdentity = readStampedBuildInfo(app.isPackaged ? process.resourcesPath : undefined, {
  channel: resolvedChannel(),
  version: String(import.meta.env.OA_VERSION ?? "").trim() || app.getVersion(),
  build: Number.parseInt(String(import.meta.env.OA_BUILD ?? "0"), 10) || 0,
  commit: String(import.meta.env.OA_COMMIT ?? "")
})

export function getBuildIdentity(): DesktopBuildIdentity {
  return buildIdentity
}

export function isDesktopDevBuild(): boolean {
  return (
    !app.isPackaged ||
    buildIdentity.channel === "dev" ||
    String(import.meta.env.OA_IS_DEV_BUILD ?? "") === "true"
  )
}

export function getDisplayAppVersion(): string {
  return formatDesktopDisplayVersion(buildIdentity, isDesktopDevBuild())
}

let currentState: DesktopUpdateSnapshot = {
  kind: "update",
  status: "idle",
  channel: buildIdentity.channel,
  currentVersion: buildIdentity.version,
  currentBuild: buildIdentity.build,
  currentCommit: buildIdentity.commit,
  latestVersion: buildIdentity.version,
  latestBuild: buildIdentity.build,
  latestCommit: buildIdentity.commit,
  summary: "",
  canAutoApply: false,
  autoApplyMode: "download",
  detail: ""
}

async function checkDevMainManifest(manual: boolean): Promise<boolean> {
  if (buildIdentity.channel !== "dev" || !buildIdentity.commit) return false
  const url = `${DEFAULT_CLOUD_ORIGIN}/api/updates/manifest?app=desktop-bare&channel=dev&platform=${buildIdentity.platform}&arch=${buildIdentity.arch}`
  try {
    const resp = await defaultApiHttpBoundary.fetch(url, { headers: { accept: "application/json" } })
    if (!resp.ok) return false
    const manifest = (await resp.json()) as DesktopManifestPayload
    const evaluated = evaluateDesktopManifestUpdate(buildIdentity, manifest)
    if (evaluated.decision === "available") {
      setState({
        status: updateDownloaded ? "ready" : "available",
        latestVersion: evaluated.latestVersion,
        latestBuild: evaluated.latestBuild,
        latestCommit: evaluated.latestCommit,
        summary: evaluated.summary,
        canAutoApply: true,
        autoApplyMode: "download",
        detail: ""
      })
      return true
    }
    if (manual && evaluated.decision === "up_to_date") {
      setState({
        status: "up_to_date",
        latestVersion: evaluated.latestVersion,
        latestBuild: evaluated.latestBuild,
        latestCommit: evaluated.latestCommit || buildIdentity.commit,
        canAutoApply: false,
        detail: ""
      })
    }
  } catch (err) { recordNonFatalError("desktop/updater", err, "dev-manifest-check") }
  return false
}

function setState(patch: Partial<DesktopUpdateSnapshot>): void {
  currentState = { ...currentState, ...patch, kind: "update", currentVersion: buildIdentity.version }
  onStateChange?.(currentState)
}

function handleUpdaterFailure(err: unknown): void {
  const formatted = formatUpdaterError(err)
  const wasManual = manualCheckInFlight
  manualCheckInFlight = false
  getDesktopLogger().warn("updater", `check failed: ${formatted.message}`)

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

function formatUpdaterLogMessage(message: unknown): string {
  if (typeof message === "string") return message
  if (message instanceof Error) return message.message || String(message)
  try {
    return JSON.stringify(message)
  } catch {
    return String(message)
  }
}

/**
 * Routes `electron-updater` logs into `DesktopLogger`'s rotating file logger instead of
 * Node's default `console` (which writes to `process.stdout` and throws `EPIPE` on Windows
 * when launched from NSIS after the installer closes its pipe).
 */
export function createAutoUpdaterLogger(
  logger: Pick<DesktopLogger, "info" | "warn" | "error">
): {
  info: (message?: unknown) => void
  warn: (message?: unknown) => void
  error: (message?: unknown) => void
  debug: (message?: unknown) => void
} {
  return {
    info: (message?: unknown) => {
      logger.info("updater", formatUpdaterLogMessage(message))
    },
    warn: (message?: unknown) => {
      logger.warn("updater", formatUpdaterLogMessage(message))
    },
    error: (message?: unknown) => {
      logger.error("updater", formatUpdaterLogMessage(message))
    },
    debug: (message?: unknown) => {
      logger.info("updater", formatUpdaterLogMessage(message))
    }
  }
}

export function initAutoUpdater(listener?: (snapshot: DesktopUpdateSnapshot) => void): void {
  if (listener) onStateChange = listener
  if (initialized || !app.isPackaged || isSmokeExitEnabled()) return
  initialized = true

  autoUpdater.logger = createAutoUpdaterLogger(getDesktopLogger())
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
        title: "Update Ready",
        message: `OpenAgents ${info.version} is ready.`,
        detail: "Restart to update.",
        buttons: ["Restart & Update", "Later"],
        defaultId: 0,
        cancelId: 1
      })
      .then(({ response }) => {
        if (response === 0) {
          setNextQuitScope("restart")
          autoUpdater.quitAndInstall()
        }
      })
  })

  setTimeout(() => {
    manualCheckInFlight = false
    if (buildIdentity.channel === "dev") {
      void checkDevMainManifest(false)
      setInterval(() => {
        void checkDevMainManifest(false)
      }, DEV_POLL_INTERVAL_MS).unref()
    }
    void autoUpdater.checkForUpdates().catch((err) => {
      recordNonFatalError("desktop/updater", err, "auto-updater-check")
    })
  }, 15_000)
}

export function checkForUpdatesNow(): void {
  if (!app.isPackaged) {
    if (buildIdentity.channel === "dev" && buildIdentity.commit) {
      setState({ status: "checking", detail: "" })
      void checkDevMainManifest(true)
      return
    }
    setState({ status: "up_to_date", detail: "Local dev build" })
    return
  }
  manualCheckInFlight = true
  setState({ status: "checking", detail: "" })
  if (buildIdentity.channel === "dev") {
    void checkDevMainManifest(true)
  }
  void autoUpdater.checkForUpdates().catch((err: unknown) => {
    handleUpdaterFailure(err)
  })
}

export function applyDownloadedUpdateNow(): void {
  if (!app.isPackaged) return
  if (updateDownloaded) {
    setNextQuitScope("restart")
    autoUpdater.quitAndInstall()
  } else {
    checkForUpdatesNow()
  }
}

export async function downloadAndInstallStreamingArchiveUpdate(params: {
  readonly archiveUrl: string
  readonly expectedSha256Hex: string
  readonly targetVersion: string
  readonly signatureBase64?: string | undefined
  readonly ed25519PublicKeyPem?: string | undefined
}): Promise<void> {
  const stagingDir = path.join(os.tmpdir(), `openagents_update_download_${process.pid}`)
  setState({
    status: "updating",
    latestVersion: params.targetVersion,
    summary: `Downloading and unpacking OpenAgents ${params.targetVersion}…`,
    canAutoApply: true,
    autoApplyMode: "download",
    detail: ""
  })
  try {
    const result = await downloadAndUnpackAppUpdate({
      archiveUrl: params.archiveUrl,
      stagingDir,
      expectedSha256Hex: params.expectedSha256Hex,
      ...(params.signatureBase64 ? { signatureBase64: params.signatureBase64 } : {}),
      ...(params.ed25519PublicKeyPem ? { ed25519PublicKeyPem: params.ed25519PublicKeyPem } : {}),
      runInSubprocess: true,
      onProgress: ({ downloadedBytes, contentLength }) => {
        const pct =
          contentLength && contentLength > 0
            ? ` (${Math.min(100, Math.round((downloadedBytes / contentLength) * 100))}%)`
            : ""
        setState({
          status: "updating",
          latestVersion: params.targetVersion,
          summary: `Unpacking OpenAgents ${params.targetVersion}${pct}…`,
          detail: ""
        })
      }
    })
    const targetAppPath = bundlePathFromExecutable(process.execPath)
    await installExtractedAppBundle({
      extractedAppDir: result.extractedAppDir,
      targetAppPath
    })
    setNextQuitScope("restart")
    app.relaunch()
    app.quit()
  } catch (err) {
    handleUpdaterFailure(err)
    throw err
  }
}
