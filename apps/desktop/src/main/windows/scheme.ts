// Firm reason: 6 (Electron privileged custom renderer scheme & hybrid live-web/offline-fallback loader).
import {
  DEFAULT_LIVE_APP_ORIGIN,
  DEFAULT_LIVE_APP_PATH,
  DEFAULT_STAGING_APP_ORIGIN,
  DESKTOP_RENDERER_HOST,
  DESKTOP_RENDERER_PROTOCOL,
  isTrustedAppUrl
} from "@openagentsinc/shared/electron-bridge.ts"
import { Option } from "effect"
import * as electronNs from "electron"
import type { BrowserWindow } from "electron"
import { ARTIFACT_PROTOCOL, MCP_APP_PROTOCOL } from "../../shared/ipc.ts"
import { loadDesktopWindowSchemeEnvConfig } from "../desktopEnvConfig.ts"
import { isSmokeExitEnabled } from "../smoke/smokeEnv.ts"

function getElectronApp(): typeof import("electron").app | undefined {
  return (electronNs as Partial<typeof import("electron")>).app
}

function getElectronProtocol(): typeof import("electron").protocol | undefined {
  return (electronNs as Partial<typeof import("electron")>).protocol
}

export const RENDERER_PROTOCOL = DESKTOP_RENDERER_PROTOCOL
export const RENDERER_HOST = DESKTOP_RENDERER_HOST
export const OFFLINE_FALLBACK_URL = `${RENDERER_PROTOCOL}://${RENDERER_HOST}/index.html`

export interface IpcSenderFrameLike {
  readonly url?: string | null
}

export interface IpcMessageSenderLike {
  readonly mainFrame?: IpcSenderFrameLike | null | undefined
  readonly isDestroyed?: (() => boolean) | undefined
  readonly send?: ((channel: string, ...args: Array<unknown>) => void) | undefined
  readonly navigationHistory?: Electron.NavigationHistory | undefined
}

export interface IpcSenderEventLike {
  readonly senderFrame?: IpcSenderFrameLike | null | undefined
  readonly sender?: IpcMessageSenderLike | null | undefined
}

function resolveChannel(): string {
  const viteChannel =
    typeof import.meta.env !== "undefined" ? import.meta.env.OA_CHANNEL : undefined
  const envChannel = Option.getOrUndefined(loadDesktopWindowSchemeEnvConfig().channel)
  return String(viteChannel ?? envChannel ?? "prod").trim().toLowerCase()
}

export function isPackagedProdChannel(): boolean {
  const app = getElectronApp()
  const channel = resolveChannel()
  const isNonProd =
    !app?.isPackaged || channel === "dev" || channel === "local" || channel === "beta"
  return !isNonProd
}

/**
 * Returns the dev server renderer URL only in unpackaged development builds.
 * Packaged apps always ignore `ELECTRON_RENDERER_URL` so environment injection
 * cannot load remote content into the preload bridge or bypass CSP headers.
 */
export function getDevRendererUrl(): string | undefined {
  const app = getElectronApp()
  if (app?.isPackaged) return undefined
  const cfg = loadDesktopWindowSchemeEnvConfig()
  return Option.getOrUndefined(Option.orElse(cfg.electronRendererUrl, () => cfg.webOrigin))
}

/**
 * Resolves an optional live HTTPS web app URL when live-web wrapping is enabled
 * (`OA_DESKTOP_LIVE_WEB=1` or explicit `OA_WEB_ORIGIN` on non-prod channels),
 * honoring `OA_DESKTOP_OFFLINE=1` to force the packaged `openagents://app/` fallback.
 */
export function getLiveWebAppUrl(): string | undefined {
  const cfg = loadDesktopWindowSchemeEnvConfig()
  if (cfg.desktopOffline) return undefined
  if (isSmokeExitEnabled()) return undefined

  const app = getElectronApp()
  const channel = resolveChannel()
  const isNonProd = !app?.isPackaged || channel === "dev" || channel === "local" || channel === "beta"

  const explicitOrigin = Option.getOrUndefined(cfg.webOrigin)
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

  if (cfg.desktopLiveWeb && isNonProd) {
    const origin = channel === "beta" ? DEFAULT_STAGING_APP_ORIGIN : DEFAULT_LIVE_APP_ORIGIN
    return `${origin}${DEFAULT_LIVE_APP_PATH}`
  }

  return undefined
}

export function resolveInitialRendererUrl(html = "index.html"): string {
  const qIdx = html.indexOf("?")
  const query = qIdx >= 0 ? html.slice(qIdx) : ""
  const devUrl = getDevRendererUrl()
  if (devUrl) {
    try {
      const parsed = new URL(devUrl)
      if (parsed.pathname && parsed.pathname !== "/") {
        if (query) {
          const extra = new URLSearchParams(query)
          for (const [k, v] of extra.entries()) {
            parsed.searchParams.set(k, v)
          }
        }
        return parsed.toString()
      }
    } catch {
      // Fall back to standard relative URL resolution below.
    }
    return new URL(html, devUrl).toString()
  }
  const liveUrl = getLiveWebAppUrl()
  if (liveUrl) {
    if (!query) return liveUrl
    const parsed = new URL(liveUrl)
    const extra = new URLSearchParams(query)
    for (const [k, v] of extra.entries()) {
      parsed.searchParams.set(k, v)
    }
    return parsed.toString()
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
  const app = getElectronApp()
  const allowedOrigins: Array<string> = []
  if (!isPackagedProdChannel()) {
    const cloudOrigin = Option.getOrUndefined(loadDesktopWindowSchemeEnvConfig().cloudOrigin)
    if (cloudOrigin) allowedOrigins.push(cloudOrigin)
  }
  return isTrustedAppUrl(value, {
    isPackaged: Boolean(app?.isPackaged),
    channel: resolveChannel(),
    devOrigin: getDevRendererUrl(),
    allowedOrigins
  })
}

export function isTrustedIpcSender(event: IpcSenderEventLike | null | undefined): boolean {
  const senderFrame = event?.senderFrame
  const mainFrame = event?.sender?.mainFrame
  if (!senderFrame || !mainFrame || senderFrame !== mainFrame) {
    return false
  }
  return isRendererUrl(senderFrame.url)
}

/**
 * Registers `openagents://` as the privileged main renderer scheme alongside isolated,
 * unprivileged-IPC `oa-artifact://` and `oa-mcp-app://` sandboxed frame schemes before `app.whenReady()`.
 */
export function registerRendererScheme(): void {
  getElectronProtocol()?.registerSchemesAsPrivileged([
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
