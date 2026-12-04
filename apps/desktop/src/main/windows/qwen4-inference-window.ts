// Firm reason: 6 (Qwen4-35B-A3B exclusive 3D Inference HUD popout BrowserWindow controller).
import type { BrowserWindow } from "electron"
import { createAppBrowserWindow } from "./early.ts"

export interface Qwen4InferencePopoutControllerDeps {
  readonly isQwen4Active: () => boolean
  readonly onPopoutStateChanged: (poppedOut: boolean) => void
}

export interface Qwen4InferencePopoutController {
  readonly isOpen: () => boolean
  readonly setPoppedOut: (wantOpen: boolean) => boolean
  readonly closeIfOpen: () => void
}

export function createQwen4InferencePopoutController(
  deps: Qwen4InferencePopoutControllerDeps
): Qwen4InferencePopoutController {
  let popoutWin: BrowserWindow | null = null

  const isOpen = (): boolean => Boolean(popoutWin && !popoutWin.isDestroyed())

  const closeIfOpen = (): void => {
    if (!popoutWin) return
    const target = popoutWin
    popoutWin = null
    if (!target.isDestroyed()) {
      target.close()
    }
    deps.onPopoutStateChanged(false)
  }

  const setPoppedOut = (wantOpen: boolean): boolean => {
    if (!wantOpen) {
      closeIfOpen()
      return false
    }
    // Strict Qwen4-only gating: refuse popout when non-Qwen4 models are active.
    if (!deps.isQwen4Active()) {
      closeIfOpen()
      return false
    }
    if (popoutWin && !popoutWin.isDestroyed()) {
      popoutWin.focus()
      return true
    }
    const win = createAppBrowserWindow({
      kind: "additional",
      offsetPx: 42,
      entryHtml: "index.html?mode=qwen4-3d-popout",
      title: "OpenAgents — Qwen4-35B-A3B 3D Inference HUD",
      width: 860,
      height: 740
    })
    popoutWin = win
    win.once("closed", () => {
      if (popoutWin === win) {
        popoutWin = null
        deps.onPopoutStateChanged(false)
      }
    })
    deps.onPopoutStateChanged(true)
    return true
  }

  return {
    isOpen,
    setPoppedOut,
    closeIfOpen
  }
}
