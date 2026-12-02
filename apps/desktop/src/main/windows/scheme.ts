// Firm reason: 6 (Electron privileged custom renderer scheme & hybrid live-web/offline-fallback loader).
import {
  DEFAULT_LIVE_APP_ORIGIN,
  DEFAULT_LIVE_APP_PATH,
  DEFAULT_STAGING_APP_ORIGIN,
  DESKTOP_RENDERER_HOST,
  DESKTOP_RENDERER_PROTOCOL,
  isTrustedAppUrl
} from "@openagentsinc/shared/electron-bridge.ts"
import { app, protocol, type BrowserWindow } from "electron"
import { ARTIFACT_PROTOCOL, MCP_APP_PROTOCOL } from "../../shared/ipc.ts"

export const RENDERER_PROTOCOL = DESKTOP_RENDERER_PROTOCOL
export const RENDERER_HOST = DESKTOP_RENDERER_HOST
export const OFFLINE_FALLBACK_URL = `${RENDERER_PROTOCOL}://${RENDERER_HOST}/index.html`

export interface IpcSenderEventLike {
  readonly senderFrame?: { readonly url?: string | null } | null | undefined
}

function resolveChannel(): string {
  return String(import.meta.env.OA_CHANNEL ?? "prod").trim().toLowerCase()
}

/**
 * Returns the dev server renderer URL only in unpackaged development builds.
 * Packaged apps always ignore `ELECTRON_RENDERER_URL` so environment injection
 * cannot load remote content into the preload bridge or bypass CSP headers.
 */
export function getDevRendererUrl(): string | undefined {
  if (app?.isPackaged) return undefined
  const raw = (process.env["ELECTRON_RENDERER_URL"] ?? process.env["OA_WEB_ORIGIN"])?.trim()
  return raw && raw.length > 0 ? raw : undefined
}

/**
 * Resolves an optional live HTTPS web app URL when live-web wrapping is enabled
 * (`OA_DESKTOP_LIVE_WEB=1` or explicit `OA_WEB_ORIGIN` on non-prod channels),
 * honoring `OA_DESKTOP_OFFLINE=1` to force the packaged `openagents://app/` fallback.
 */
export function getLiveWebAppUrl(): string | undefined {
  if (process.env["OA_DESKTOP_OFFLINE"] === "1") return undefined
  if (process.env["OA_SMOKE_EXIT"] === "1") return undefined

  const channel = resolveChannel()
  const isNonProd = !app?.isPackaged || channel === "dev" || channel === "local" || channel === "beta"

  const explicitOrigin = process.env["OA_WEB_ORIGIN"]?.trim()
  if (explicitOrigin && isNonProd) {
    try {
      const parsed = new URL(explicitOrigin)
      if (parsed.protocol === "https:" || (!app?.isPackaged && parsed.protocol === "http:")) {
        return parsed.pathname === "/" ? new URL(DEFAULT_LIVE_APP_PATH, parsed.origin).toString() : parsed.toString()
      }
    } catch {
      // ignore invalid OA_WEB_ORIGIN
    }
  }

  if (process.env["OA_DESKTOP_LIVE_WEB"] === "1") {
    const origin = channel === "beta" ? DEFAULT_STAGING_APP_ORIGIN : DEFAULT_LIVE_APP_ORIGIN
    return `${origin}${DEFAULT_LIVE_APP_PATH}`
  }

  return undefined
}

export function resolveInitialRendererUrl(html = "index.html"): string {
  const devUrl = getDevRendererUrl()
  if (devUrl) {
    return new URL(html, devUrl).toString()
  }
  const liveUrl = getLiveWebAppUrl()
  if (liveUrl) {
    return liveUrl
  }
  return `${RENDERER_PROTOCOL}://${RENDERER_HOST}/${html}`
}

export function resolveInitialRendererOrigin(html = "index.html"): string {
  try {
    return new URL(resolveInitialRendererUrl(html)).origin
  } catch {
    return `${RENDERER_PROTOCOL}://${RENDERER_HOST}`
  }
}

export function loadRendererWindow(win: BrowserWindow, html = "index.html"): void {
  const targetUrl = resolveInitialRendererUrl(html)
  const fallbackUrl = `${RENDERER_PROTOCOL}://${RENDERER_HOST}/${html}`
  const isRemoteTarget = !targetUrl.startsWith(`${RENDERER_PROTOCOL}://${RENDERER_HOST}/`)

  if (isRemoteTarget) {
    let fellBack = false
    const triggerOfflineFallback = (validatedURL: string) => {
      if (fellBack) return
      if (validatedURL.startsWith(`${RENDERER_PROTOCOL}://${RENDERER_HOST}/`)) return
      fellBack = true
      if (!win.isDestroyed()) {
        void win.loadURL(fallbackUrl)
      }
    }
    const onFailLoad = (
      _event: Electron.Event,
      errorCode: number,
      _errorDescription: string,
      validatedURL: string,
      isMainFrame: boolean
    ) => {
      if (!isMainFrame || fellBack) return
      // Ignore ERR_ABORTED (-3) caused by intentional redirects/reloads
      if (errorCode === -3) return
      triggerOfflineFallback(validatedURL)
    }
    const onDidNavigate = (
      _event: Electron.Event,
      url: string,
      httpResponseCode: number
    ) => {
      if (fellBack) return
      if (typeof httpResponseCode === "number" && httpResponseCode >= 400) {
        triggerOfflineFallback(url)
      }
    }
    win.webContents?.on?.("did-fail-load", onFailLoad)
    win.webContents?.on?.("did-navigate", onDidNavigate)
  }

  void win.loadURL(targetUrl)
}

export function isRendererUrl(value?: string | null): boolean {
  const allowedOrigins: Array<string> = []
  const cloudOrigin = process.env["OA_CLOUD_ORIGIN"]?.trim()
  if (cloudOrigin) allowedOrigins.push(cloudOrigin)
  return isTrustedAppUrl(value, {
    isPackaged: Boolean(app?.isPackaged),
    channel: resolveChannel(),
    devOrigin: getDevRendererUrl(),
    allowedOrigins
  })
}

export function isTrustedIpcSender(event: IpcSenderEventLike | null | undefined): boolean {
  return isRendererUrl(event?.senderFrame?.url)
}

/**
 * Registers `openagents://` as the privileged main renderer scheme alongside isolated,
 * unprivileged-IPC `oa-artifact://` and `oa-mcp-app://` sandboxed frame schemes before `app.whenReady()`.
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
    },
    {
      scheme: ARTIFACT_PROTOCOL,
      privileges: {
        secure: true,
        standard: true,
        supportFetchAPI: false,
        corsEnabled: false,
        stream: false
      }
    },
    {
      scheme: MCP_APP_PROTOCOL,
      privileges: {
        secure: true,
        standard: true,
        supportFetchAPI: false,
        corsEnabled: false,
        stream: false
      }
    }
  ])
}
