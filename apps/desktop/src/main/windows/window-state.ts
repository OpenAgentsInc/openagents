// Firm reason: 6 (Electron persisted window geometry helper clamped to active display bounds).
import type { BrowserWindow, Rectangle } from "electron"
import fs from "node:fs"
import path from "node:path"

export interface WindowState {
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly width: number
  readonly height: number
  readonly isMaximized: boolean
}

export interface DisplayBoundsProvider {
  readonly all: () => ReadonlyArray<Rectangle>
  readonly primary: () => Rectangle
  readonly matching: (bounds: Rectangle) => Rectangle
}

export function readWindowState(filePath: string): Partial<WindowState> | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return {
      x: typeof parsed["x"] === "number" ? parsed["x"] : undefined,
      y: typeof parsed["y"] === "number" ? parsed["y"] : undefined,
      width: typeof parsed["width"] === "number" ? parsed["width"] : undefined,
      height: typeof parsed["height"] === "number" ? parsed["height"] : undefined,
      isMaximized: parsed["isMaximized"] === true
    }
  } catch {
    return null
  }
}

export function resolveWindowState(
  saved: Partial<WindowState> | null,
  displays: DisplayBoundsProvider
): WindowState {
  const primary = displays.primary()
  const defaultWidth = Math.max(960, Math.min(1440, Math.round(primary.width * 0.8)))
  const defaultHeight = Math.max(680, Math.min(960, Math.round(primary.height * 0.84)))

  if (!saved || typeof saved.width !== "number" || typeof saved.height !== "number") {
    return {
      width: defaultWidth,
      height: defaultHeight,
      isMaximized: false
    }
  }

  const width = Math.max(720, Math.min(saved.width, primary.width))
  const height = Math.max(520, Math.min(saved.height, primary.height))
  if (typeof saved.x !== "number" || typeof saved.y !== "number") {
    return { width, height, isMaximized: saved.isMaximized === true }
  }

  const candidate: Rectangle = { x: saved.x, y: saved.y, width, height }
  const visible = displays.all().some(
    (d) =>
      candidate.x + 80 > d.x &&
      candidate.x < d.x + d.width - 80 &&
      candidate.y + 40 > d.y &&
      candidate.y < d.y + d.height - 40
  )

  if (!visible) {
    return { width, height, isMaximized: saved.isMaximized === true }
  }

  return {
    x: candidate.x,
    y: candidate.y,
    width,
    height,
    isMaximized: saved.isMaximized === true
  }
}

export function manageWindowState(win: BrowserWindow, filePath: string): void {
  let saveTimer: ReturnType<typeof setTimeout> | undefined

  const persistNow = () => {
    if (win.isDestroyed()) return
    const isMaximized = win.isMaximized()
    const bounds = isMaximized ? win.getNormalBounds() : win.getBounds()
    const next: WindowState = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      isMaximized
    }
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      fs.writeFileSync(filePath, JSON.stringify(next, null, 2), "utf8")
    } catch {
      // ignore persistence errors on exit
    }
  }

  const schedulePersist = () => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(persistNow, 250)
  }

  win.on("resize", schedulePersist)
  win.on("move", schedulePersist)
  win.on("close", () => {
    if (saveTimer) clearTimeout(saveTimer)
    persistNow()
  })
}
