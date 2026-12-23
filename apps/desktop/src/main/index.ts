// Firm reason: 6 (Electron window-first lazy-boot entrypoint modeled on OpenCode packages/desktop/src/main/index.ts).
import { app, ipcMain } from "electron"
import {
  OA_IPC,
  validateIdeInvokePayload,
  type DesktopInitialState
} from "../shared/ipc.ts"
import { getDesktopLogger, installBrokenStdioPipeGuard } from "./logging.ts"
import { prewarmLoginShellEnvOffThread } from "./shell-env.ts"
import { consumeDesktopSmokeEnv, isSmokeExitEnabled } from "./smoke/smokeEnv.ts"
import { loadPersistedCwdState } from "./state.ts"
import { formatDesktopDisplayVersion, readStampedBuildInfo } from "./updater-error.ts"
import { currentDesktopOs } from "./windows/defaults.ts"
import { createEarlyWindow, getEarlyWindow, isEarlyWindowClosed } from "./windows/early.ts"
import { applyLinuxWaylandGpuWorkarounds } from "./windows/linuxWaylandGpu.ts"
import { rendererAssetsServed } from "./windows/protocol.ts"
import {
  getDevRendererUrl,
  isTrustedIpcSender,
  registerRendererScheme
} from "./windows/scheme.ts"

// Guard stdio before any boot logging or dependency console writes (Windows NSIS detached pipes can emit EPIPE).
installBrokenStdioPipeGuard()

const pendingDeepLinks: Array<string> = []
let deepLinkHandler: ((url: string) => void) | null = null

function extractOpenAgentsUrl(argv: ReadonlyArray<string>): string | null {
  for (const arg of argv) {
    if (arg.startsWith("openagents://")) return arg
  }
  return null
}

function recordDeepLink(url: string): void {
  if (deepLinkHandler) {
    deepLinkHandler(url)
  } else {
    pendingDeepLinks.push(url)
  }
}

const initialSmokeEnv = consumeDesktopSmokeEnv(process.env)

app.setName("OpenAgents")

const customUserDataDir = process.env["OA_USER_DATA_DIR"]?.trim()
if (customUserDataDir) {
  app.setPath("userData", customUserDataDir)
}

applyLinuxWaylandGpuWorkarounds(app.commandLine)

if (
  initialSmokeEnv.exit ||
  (!app.isPackaged && process.env["OA_DEV_USE_REAL_KEYCHAIN"] !== "1")
) {
  app.commandLine.appendSwitch("use-mock-keychain")
  app.commandLine.appendSwitch("password-store", "basic")
}
if ((initialSmokeEnv.exit || process.env["OA_HEADLESS_E2E"] === "1") && process.platform === "darwin") {
  app.dock?.hide()
}

if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient("openagents", process.execPath, [process.argv[1]!])
} else {
  app.setAsDefaultProtocolClient("openagents")
}

const gotSingleInstanceLock = app.requestSingleInstanceLock()

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  const initialLink = extractOpenAgentsUrl(process.argv)
  if (initialLink) recordDeepLink(initialLink)

  app.on("open-url", (event, url) => {
    event.preventDefault()
    recordDeepLink(url)
  })

  app.on("second-instance", (_event, argv) => {
    const link = extractOpenAgentsUrl(argv)
    if (link) recordDeepLink(link)
    const win = getEarlyWindow()
    if (win) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    }
  })

  registerRendererScheme()

  void app.whenReady().then(async () => {
    // Register initial-state IPC before creating the early window (matching OpenCode's registerStorageSnapshotHandler).
    const initialCwd = loadPersistedCwdState()
    const rawChannel = String(import.meta.env.OA_CHANNEL ?? "prod")
    const earlyBuildIdentity = readStampedBuildInfo(app.isPackaged ? process.resourcesPath : undefined, {
      channel: rawChannel === "dev" ? "dev" : "production",
      version: String(import.meta.env.OA_VERSION ?? "").trim() || app.getVersion(),
      build: Number.parseInt(String(import.meta.env.OA_BUILD ?? "0"), 10) || 0,
      commit: String(import.meta.env.OA_COMMIT ?? "")
    })
    const earlyIsDevBuild =
      !app.isPackaged ||
      earlyBuildIdentity.channel === "dev" ||
      String(import.meta.env.OA_IS_DEV_BUILD ?? "") === "true"
    const earlyVersionLabel = formatDesktopDisplayVersion(earlyBuildIdentity, earlyIsDevBuild)
    ipcMain.handle(
      OA_IPC.GET_INITIAL_STATE,
      (event): DesktopInitialState => {
        if (!isTrustedIpcSender(event)) {
          throw new Error("Untrusted sender.")
        }
        return {
          os: currentDesktopOs(),
          cwd: initialCwd.cwd,
          recentCwds: initialCwd.recentCwds,
          version: earlyBuildIdentity.version,
          channel: earlyBuildIdentity.channel,
          commit: earlyBuildIdentity.commit,
          isDevBuild: earlyIsDevBuild,
          appVersionLabel: earlyVersionLabel
        }
      }
    )

    // Buffer early IDE_INVOKE calls (e.g. pre-sign-in localModelGetState) while desktop.ts lazy-boots.
    let resolveDesktopReady: (mod: typeof import("./desktop.ts") | null) => void = () => {}
    const desktopReady = new Promise<typeof import("./desktop.ts") | null>((resolve) => {
      resolveDesktopReady = resolve
    })
    ipcMain.handle(
      OA_IPC.IDE_INVOKE,
      async (event, payload: unknown) => {
        if (!isTrustedIpcSender(event)) {
          return { ok: false, error: "Untrusted sender." }
        }
        const validated = validateIdeInvokePayload(payload)
        if (!validated.ok) {
          return { ok: false, error: validated.error }
        }
        const desktop = await desktopReady
        if (!desktop) return { ok: false, error: "Desktop bootstrap did not complete." }
        return desktop.handleIdeInvoke(validated.value)
      }
    )

    // Kick off non-blocking off-main-thread `shell-path` harvesting before showing the early window (#14271).
    prewarmLoginShellEnvOffThread()
    createEarlyWindow()

    // Let the renderer's initial HTML/CSS/JS burst finish before evaluating the main desktop graph.
    if (!getDevRendererUrl()) {
      await rendererAssetsServed({ quietMs: 40, capMs: 400 })
    }

    if (isEarlyWindowClosed()) {
      resolveDesktopReady(null)
      return
    }

    const desktop = await import("./desktop.ts")
    deepLinkHandler = desktop.handleIncomingDeepLink
    desktop.bootstrapDesktop(pendingDeepLinks.splice(0, pendingDeepLinks.length))
    resolveDesktopReady(desktop)
  }).catch((err: unknown) => {
    const detail = err instanceof Error ? (err.stack ?? err.message) : String(err)
    getDesktopLogger().error("boot", `OpenAgents Desktop failed to boot: ${detail}`)
    process.stderr.write(`OpenAgents Desktop failed to boot: ${detail}\n`)
    if (isSmokeExitEnabled()) {
      app.exit(1)
    }
  })
}
