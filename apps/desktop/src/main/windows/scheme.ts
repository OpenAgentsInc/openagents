// Firm reason: 6 (Electron privileged custom renderer scheme registration — Electron API exists only in JS/TS).
import { protocol, type BrowserWindow } from "electron"

export const RENDERER_PROTOCOL = "openagents"
export const RENDERER_HOST = "app"

export function loadRendererWindow(win: BrowserWindow, html = "index.html"): void {
  const devUrl = process.env["ELECTRON_RENDERER_URL"]
  if (devUrl) {
    void win.loadURL(new URL(html, devUrl).toString())
    return
  }
  void win.loadURL(`${RENDERER_PROTOCOL}://${RENDERER_HOST}/${html}`)
}

export function isRendererUrl(value?: string | null): boolean {
  if (!value) return false
  try {
    const url = new URL(value)
    if (url.protocol === `${RENDERER_PROTOCOL}:` && url.host === RENDERER_HOST) {
      return true
    }
    const devUrl = process.env["ELECTRON_RENDERER_URL"]
    if (devUrl) {
      return url.origin === new URL(devUrl).origin
    }
    return false
  } catch {
    return false
  }
}

/**
 * Registers `openagents://` as a privileged standard/secure scheme before `app.whenReady()`
 * (modeled directly on OpenCode `packages/desktop/src/main/windows/scheme.ts`).
 */
export function registerRendererScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: RENDERER_PROTOCOL,
      privileges: {
        secure: true,
        standard: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        codeCache: true
      }
    }
  ])
}
