// Firm reason: 6 (Electron native OS ergonomics: context menus, notifications, Finder reveal, diagnostics export).
import { app, BrowserWindow, clipboard, dialog, Menu, Notification, shell } from "electron"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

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
                void shell.openExternal(parsed.toString())
              }
            } catch {
              // ignore invalid links
            }
          }
        },
        {
          label: "Copy Link Address",
          click: () => clipboard.writeText(params.linkURL)
        }
      )
    }

    if (!app.isPackaged || import.meta.env.OA_CHANNEL === "dev") {
      if (items.length > 0) items.push({ type: "separator" })
      items.push({
        label: "Inspect Element",
        click: () => win.webContents.inspectElement(params.x, params.y)
      })
    }

    if (items.length === 0) return
    Menu.buildFromTemplate(items).popup({ window: win })
  })
}

export function showBackgroundNotification(
  win: BrowserWindow | null,
  enabled: boolean,
  title: string,
  body: string
): void {
  if (!enabled || process.env["OA_SMOKE_EXIT"] === "1") return
  if (win && !win.isDestroyed() && win.isFocused()) return
  if (!Notification.isSupported()) return

  const notification = new Notification({
    title,
    body: body.length > 180 ? `${body.slice(0, 177).trimEnd()}...` : body,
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
    shell.showItemInFolder(clean)
    return true
  } catch {
    return false
  }
}

export interface ExportDiagnosticsInferenceTraceSidecar {
  readonly json: string
  readonly frameCount: number
  readonly bytes: number
}

export interface ExportDiagnosticsBundleOptions {
  readonly outputPath?: string | undefined
  readonly inferenceTrace?: ExportDiagnosticsInferenceTraceSidecar | null | undefined
  readonly reveal?: boolean | undefined
}

export interface ExportDiagnosticsBundleResult {
  readonly ok: boolean
  readonly path?: string | undefined
  readonly inferenceTracePath?: string | undefined
  readonly inferenceTraceFrames?: number | undefined
  readonly inferenceTraceBytes?: number | undefined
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

    const res =
      win && !win.isDestroyed()
        ? await dialog.showSaveDialog(win, dialogOpts)
        : await dialog.showSaveDialog(dialogOpts)

    if (res.canceled || !res.filePath) {
      return { ok: false, canceled: true }
    }
    targetFilePath = res.filePath
  }

  try {
    const trace =
      options?.inferenceTrace && options.inferenceTrace.frameCount > 0
        ? options.inferenceTrace
        : null
    let inferenceTracePath: string | undefined
    if (trace) {
      inferenceTracePath = path.join(path.dirname(targetFilePath), "inference-trace.oa-trace.json")
      fs.writeFileSync(inferenceTracePath, `${trace.json}\n`, { mode: 0o600 })
    }

    const report = buildReport()
    const payload = {
      exportedAt: new Date().toISOString(),
      app: {
        name: app.getName(),
        version: app.getVersion(),
        isPackaged: app.isPackaged,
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
      ...report,
      ...(inferenceTracePath && trace
        ? {
            inferenceTraceFile: {
              fileName: path.basename(inferenceTracePath),
              path: inferenceTracePath,
              frameCount: trace.frameCount,
              bytes: trace.bytes
            }
          }
        : {})
    }
    fs.writeFileSync(targetFilePath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 })
    if (options?.reveal ?? interactive) {
      shell.showItemInFolder(targetFilePath)
    }
    return {
      ok: true,
      path: targetFilePath,
      ...(inferenceTracePath && trace
        ? {
            inferenceTracePath,
            inferenceTraceFrames: trace.frameCount,
            inferenceTraceBytes: trace.bytes
          }
        : {})
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
