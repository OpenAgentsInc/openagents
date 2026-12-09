// Firm reason: 6 (Behavioral Surgery 3D Studio popout BrowserWindow controller for multi-family 3D weight surgery, gate vault, and hillclimb observatory).
import type { BrowserWindow } from "electron"
import { createAppBrowserWindow } from "./early.ts"

export interface SurgeryStudioPopoutControllerDeps {
  readonly onPopoutStateChanged: (poppedOut: boolean) => void
}

export interface SurgeryStudioPopoutController {
  readonly isOpen: () => boolean
  readonly setPoppedOut: (wantOpen: boolean) => boolean
  readonly closeIfOpen: () => void
}

export function createSurgeryStudioPopoutController(
  deps: SurgeryStudioPopoutControllerDeps
): SurgeryStudioPopoutController {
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
    if (popoutWin && !popoutWin.isDestroyed()) {
      popoutWin.focus()
      return true
    }
    const win = createAppBrowserWindow({
      kind: "additional",
      offsetPx: 54,
      entryHtml: "index.html?mode=surgery-3d-popout",
      title: "Surgery Studio",
      width: 1080,
      height: 820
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
