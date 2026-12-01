// Firm reason: 6 (Electron privileged custom renderer scheme registration — Electron API exists only in JS/TS).
import { app, protocol, type BrowserWindow } from "electron"

export const RENDERER_PROTOCOL = "openagents"
export const RENDERER_HOST = "app"

export interface IpcSenderEventLike {
  readonly senderFrame?: { readonly url?: string | null } | null | undefined
}

/**
 * Returns the dev server renderer URL only in unpackaged development builds.
 * Packaged apps always ignore `ELECTRON_RENDERER_URL` so environment injection
 * cannot load remote content into the preload bridge or bypass CSP headers.
 */
export function getDevRendererUrl(): string | undefined {
  if (app?.isPackaged) return undefined
  const raw = process.env["ELECTRON_RENDERER_URL"]?.trim()
  return raw && raw.length > 0 ? raw : undefined
}

export function loadRendererWindow(win: BrowserWindow, html = "index.html"): void {
  const devUrl = getDevRendererUrl()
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
    const devUrl = getDevRendererUrl()
    if (devUrl) {
      return url.origin === new URL(devUrl).origin
    }
    return false
  } catch {
    return false
  }
}

export function isTrustedIpcSender(event: IpcSenderEventLike | null | undefined): boolean {
  return isRendererUrl(event?.senderFrame?.url)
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
