// Firm reason: 6 (Electron native OS ergonomics: context menus, notifications, Finder reveal, diagnostics export).
import * as electronNs from "electron"
import type { BrowserWindow } from "electron"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { isSmokeExitEnabled } from "./smoke/smokeEnv.ts"

function getElectron(): Partial<typeof import("electron")> {
  return electronNs as Partial<typeof import("electron")>
}

export function attachNativeContextMenu(win: BrowserWindow): void {
  win.webContents.on("context-menu", (_event, params) => {
    const items: Array<Electron.MenuItemConstructorOptions> = []

    if (params.isEditable) {
      items.push(
        { role: "undo", enabled: params.editFlags.canUndo },
        { role: "redo", enabled: params.editFlags.canRedo },
        { type: "separator" },
        { role: "cut", enabled: params.editFlags.canCut },
        { role: "copy", enabled: params.editFlags.canCopy },
        { role: "paste", enabled: params.editFlags.canPaste },
        { role: "selectAll", enabled: params.editFlags.canSelectAll }
      )
    } else if (params.selectionText.trim().length > 0) {
      items.push(
        { role: "copy" },
        { role: "selectAll" }
      )
    }

    if (params.linkURL) {
      if (items.length > 0) items.push({ type: "separator" })
      items.push(
        {
          label: "Open Link in Browser",
          click: () => {
            try {
              const parsed = new URL(params.linkURL)
              if (parsed.protocol === "https:" || parsed.protocol === "http:") {
                void getElectron().shell?.openExternal(parsed.toString())
              }
            } catch {
              // ignore invalid links
            }
          }
        },
        {
          label: "Copy Link Address",
          click: () => getElectron().clipboard?.writeText(params.linkURL)
        }
      )
    }

    if (!getElectron().app?.isPackaged || import.meta.env.OA_CHANNEL === "dev") {
      if (items.length > 0) items.push({ type: "separator" })
      items.push({
        label: "Inspect Element",
        click: () => win.webContents.inspectElement(params.x, params.y)
      })
    }

    if (items.length === 0) return
    getElectron().Menu?.buildFromTemplate(items).popup({ window: win })
  })
}

export function showBackgroundNotification(
  win: BrowserWindow | null,
  enabled: boolean,
  title: string,
  body: string
): void {
  if (!enabled || isSmokeExitEnabled()) return
  if (win && !win.isDestroyed() && win.isFocused()) return
  const NotificationCtor = getElectron().Notification
  if (!NotificationCtor?.isSupported()) return

  const cleanTitle = title.replace(/^OpenAgents\s+/i, "").trim() || title
  const normalizedBody = body.replace(/\s+/g, " ").trim()
  const notification = new NotificationCtor({
    title: cleanTitle,
    body: normalizedBody.length > 80 ? `${normalizedBody.slice(0, 79).trimEnd()}…` : normalizedBody,
    silent: false
  })
  notification.on("click", () => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    }
  })
  notification.show()
}

export function revealInFileManager(targetPath: string): boolean {
  const clean = targetPath.trim()
  if (!clean) return false
  try {
    if (!fs.existsSync(clean)) return false
    getElectron().shell?.showItemInFolder(clean)
    return true
  } catch {
    return false
  }
}

export interface ExportDiagnosticsBundleOptions {
  readonly outputPath?: string | undefined
  readonly reveal?: boolean | undefined
}

export interface ExportDiagnosticsBundleResult {
  readonly ok: boolean
  readonly path?: string | undefined
  readonly canceled?: boolean | undefined
  readonly error?: string | undefined
}

export async function exportDiagnosticsBundle(
  win: BrowserWindow | null,
  buildReport: () => Record<string, unknown>,
  options?: ExportDiagnosticsBundleOptions
): Promise<ExportDiagnosticsBundleResult> {
  let targetFilePath = options?.outputPath?.trim() ?? ""
  const interactive = targetFilePath.length === 0

  if (interactive) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-")
    const defaultPath = path.join(os.homedir(), `openagents-diagnostics-${stamp}.json`)

    const dialogOpts: Electron.SaveDialogOptions = {
      title: "Export OpenAgents Diagnostics",
      defaultPath,
      filters: [{ name: "JSON", extensions: ["json"] }]
    }

    const dialogMod = getElectron().dialog
    if (!dialogMod) {
      return { ok: false, canceled: true }
    }
    const res =
      win && !win.isDestroyed()
        ? await dialogMod.showSaveDialog(win, dialogOpts)
        : await dialogMod.showSaveDialog(dialogOpts)

    if (res.canceled || !res.filePath) {
      return { ok: false, canceled: true }
    }
    targetFilePath = res.filePath
  }

  try {
    const report = buildReport()
    const payload = {
      exportedAt: new Date().toISOString(),
      app: {
        name: getElectron().app?.getName() ?? "OpenAgents",
        version: getElectron().app?.getVersion() ?? "0.0.0",
        isPackaged: getElectron().app?.isPackaged ?? false,
        channel: String(import.meta.env.OA_CHANNEL ?? "prod")
      },
      platform: {
        os: process.platform,
        arch: process.arch,
        release: os.release(),
        electron: process.versions.electron,
        node: process.versions.node,
        chrome: process.versions.chrome
      },
      ...report
    }
    fs.writeFileSync(targetFilePath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 })
    if (options?.reveal ?? interactive) {
      getElectron().shell?.showItemInFolder(targetFilePath)
    }
    return {
      ok: true,
      path: targetFilePath
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
