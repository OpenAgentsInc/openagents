// Firm reason: 6 (Electron main floating macOS Command Palette shortcut window & openCommandMenu controller).
import * as electronNs from "electron"
import type { BrowserWindow as BrowserWindowInstance } from "electron"

const el = (): typeof import("electron") =>
  "default" in electronNs && (electronNs as { readonly default?: unknown }).default
    ? ((electronNs as { readonly default: typeof import("electron") }).default)
    : (electronNs as typeof import("electron"))
type BrowserWindow = BrowserWindowInstance
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { OA_IPC } from "../../shared/ipc.ts"
import { isSmokeExitEnabled } from "../smoke/smokeEnv.ts"
import { isRendererUrl } from "./scheme.ts"

export const DEFAULT_COMMAND_PALETTE_ACCELERATOR = "CommandOrControl+Shift+Space"

let floatingCommandWindow: BrowserWindow | null = null
let registeredAccelerator: string | null = null

export function findPrimaryAppWindow(): BrowserWindow | null {
  try {
    const { BrowserWindow } = el()
    const focused = BrowserWindow.getFocusedWindow()
    if (focused && !focused.isDestroyed() && isRendererUrl(focused.webContents.getURL())) {
      return focused
    }
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && isRendererUrl(win.webContents.getURL())) {
        return win
      }
    }
  } catch (err) { recordNonFatalError("desktop/command-palette", err, "find-primary-window") }
  return null
}

/**
 * Focuses the active OpenAgents window and opens the in-app Command Palette (`command-palette` shortcut).
 * Also supports hiding an open floating overlay if toggled twice.
 */
export function openCommandPaletteMenu(): boolean {
  if (floatingCommandWindow && !floatingCommandWindow.isDestroyed()) {
    if (floatingCommandWindow.isVisible()) {
      floatingCommandWindow.hide()
      return true
    }
    centerWindowOnActiveDisplay(floatingCommandWindow)
    floatingCommandWindow.show()
    floatingCommandWindow.focus()
    return true
  }

  const target = findPrimaryAppWindow()
  if (!target) return false
  if (target.isMinimized()) target.restore()
  target.show()
  target.focus()
  target.webContents.send(OA_IPC.SHORTCUT, "command-palette")
  return true
}

function centerWindowOnActiveDisplay(win: BrowserWindow): void {
  try {
    const { screen } = el()
    const cursor = screen.getCursorScreenPoint()
    const display = screen.getDisplayNearestPoint(cursor)
    const { x, y, width, height } = display.workArea
    const [winW, winH] = win.getSize()
    const nextX = Math.round(x + (width - winW) / 2)
    const nextY = Math.round(y + Math.max(48, (height - winH) * 0.22))
    win.setPosition(nextX, nextY, false)
  } catch (err) { recordNonFatalError("desktop/command-palette", err, "position-palette-window") }
}

export function registerGlobalCommandPaletteShortcut(
  accelerator = DEFAULT_COMMAND_PALETTE_ACCELERATOR
): boolean {
  if (isSmokeExitEnabled()) return false
  if (registeredAccelerator === accelerator) return true
  unregisterGlobalCommandPaletteShortcut()
  try {
    const ok = el().globalShortcut.register(accelerator, () => {
      openCommandPaletteMenu()
    })
    if (ok) {
      registeredAccelerator = accelerator
    }
    return ok
  } catch {
    return false
  }
}

export function unregisterGlobalCommandPaletteShortcut(): void {
  if (!registeredAccelerator) return
  try {
    el().globalShortcut.unregister(registeredAccelerator)
  } catch (err) { recordNonFatalError("desktop/command-palette", err, "unregister-shortcut") }
  registeredAccelerator = null
}
