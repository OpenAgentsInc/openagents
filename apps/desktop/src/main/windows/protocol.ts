// Firm reason: 6 (Electron custom protocol asset server with initial burst settling — Electron API exists only in JS/TS).
import * as electronNs from "electron"

const el = (): typeof import("electron") =>
  "default" in electronNs && (electronNs as { readonly default?: unknown }).default
    ? ((electronNs as { readonly default: typeof import("electron") }).default)
    : (electronNs as typeof import("electron"))
import path from "node:path"
import { pathToFileURL } from "node:url"
import { buildDesktopRendererCsp } from "./csp.ts"
import { RENDERER_HOST, RENDERER_PROTOCOL } from "./scheme.ts"

let settled = false
let inFlight = 0
let capTimer: ReturnType<typeof setTimeout> | undefined
let quietTimer: ReturnType<typeof setTimeout> | undefined
let quietDelayMs = 40
const waiters: Array<() => void> = []

function finishBurst(): void {
  if (settled) return
  settled = true
  if (capTimer) clearTimeout(capTimer)
  if (quietTimer) clearTimeout(quietTimer)
  capTimer = undefined
  quietTimer = undefined
  const pending = waiters.splice(0, waiters.length)
  for (const resolve of pending) resolve()
}

function scheduleQuietCheck(): void {
  if (settled || inFlight > 0) return
  if (quietTimer) clearTimeout(quietTimer)
  quietTimer = setTimeout(() => {
    if (inFlight === 0) finishBurst()
  }, quietDelayMs)
}

/**
 * Holds evaluation of the heavy main-process desktop bundle until the renderer's initial
 * burst of HTML/CSS/JS asset requests has settled (modeled on OpenCode `windows/protocol.ts`).
 */
export function rendererAssetsServed(options: { quietMs: number; capMs: number }): Promise<void> {
  if (settled) return Promise.resolve()
  quietDelayMs = options.quietMs
  return new Promise<void>((resolve) => {
    waiters.push(resolve)
    if (!capTimer) {
      capTimer = setTimeout(finishBurst, options.capMs)
    }
    if (inFlight === 0) {
      scheduleQuietCheck()
    }
  })
}

export function cancelRendererAssetsServed(): void {
  finishBurst()
}

export function registerRendererProtocol(rendererRoot: string): void {
  const { protocol } = el()
  if (protocol.isProtocolHandled(RENDERER_PROTOCOL)) return

  protocol.handle(RENDERER_PROTOCOL, async (request) => {
    if (!settled) {
      inFlight += 1
      if (quietTimer) {
        clearTimeout(quietTimer)
        quietTimer = undefined
      }
    }
    try {
      return await serveAsset(request, rendererRoot)
    } finally {
      if (!settled) {
        inFlight = Math.max(0, inFlight - 1)
        if (inFlight === 0) scheduleQuietCheck()
      }
    }
  })
}

async function serveAsset(request: Request, rendererRoot: string): Promise<Response> {
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return new Response("Bad request", { status: 400 })
  }

  if (url.host !== RENDERER_HOST) {
    return new Response("Not found", { status: 404 })
  }

  const rawPath = decodeURIComponent(url.pathname)
  const effectivePath =
    rawPath === "/" || rawPath.length === 0
      ? "/index.html"
        : rawPath
  const filePath = path.resolve(rendererRoot, `.${effectivePath}`)
  const rel = path.relative(rendererRoot, filePath)
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return new Response("Forbidden", { status: 403 })
  }

  try {
    const range = request.headers.get("range")
    const upstream = await el().net.fetch(pathToFileURL(filePath).toString(), {
      headers: range ? { range } : undefined
    })
    const headers = new Headers(upstream.headers)
    headers.set("X-Content-Type-Options", "nosniff")
    if (effectivePath.toLowerCase().endsWith(".html")) {
      headers.set("Content-Security-Policy", buildDesktopRendererCsp({ forMeta: false }))
    }
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers
    })
  } catch {
    return new Response("Not found", { status: 404 })
  }
}
