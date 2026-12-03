// Firm reason: 6 (Electron desktop renderer Content-Security-Policy header builder & session webRequest hook — Electron API exists only in JS/TS).
import * as electronNs from "electron"
import {
  ARTIFACT_HOST,
  ARTIFACT_PROTOCOL,
  MCP_APP_HOST,
  MCP_APP_PROTOCOL
} from "../../shared/ipc.ts"
import {
  getDevRendererUrl,
  getLiveWebAppUrl,
  isPackagedProdChannel,
  RENDERER_HOST,
  RENDERER_PROTOCOL
} from "./scheme.ts"

function getElectronSession(): typeof import("electron").session | undefined {
  return (electronNs as Partial<typeof import("electron")>).session
}

export interface DesktopCspOptions {
  /** Omit directives unsupported in `<meta http-equiv>` (`frame-ancestors`) when generating HTML meta tags. */
  readonly forMeta?: boolean
  /** Optional additional connect-src origins (e.g. custom `OA_CLOUD_ORIGIN`). */
  readonly extraConnectOrigins?: ReadonlyArray<string>
}

const DEFAULT_CONNECT_ORIGINS: ReadonlyArray<string> = [
  `${RENDERER_PROTOCOL}://${RENDERER_HOST}`,
  "https://openagents.com",
  "wss://openagents.com",
  "https://staging.openagents.com",
  "wss://staging.openagents.com",
  "https://convex.openagents.com",
  "wss://convex.openagents.com",
  "https://*.convex.cloud",
  "wss://*.convex.cloud",
  "https://generativelanguage.googleapis.com",
  "wss://generativelanguage.googleapis.com",
  "http://127.0.0.1:*",
  "ws://127.0.0.1:*",
  "http://localhost:*",
  "ws://localhost:*"
]

function normalizeOrigin(raw: string | undefined): ReadonlyArray<string> {
  if (!raw) return []
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol === "https:") {
      return [parsed.origin, `wss://${parsed.host}`]
    }
    if (parsed.protocol === "http:") {
      return [parsed.origin, `ws://${parsed.host}`]
    }
    return []
  } catch {
    return []
  }
}

/**
 * Builds the strict defense-in-depth Content-Security-Policy for the packaged
 * OpenAgents Desktop Electron renderer.
 *
 * Blocks inline `<script>` execution, `eval()`, and remote scripts while permitting
 * bundled ES modules (`'self'`), `ghostty-vt` WebAssembly (`'wasm-unsafe-eval'`),
 * Tailwind/inline styles, local/blob/data media, and OpenAgents API / local daemon sockets.
 */
export function buildDesktopRendererCsp(options?: DesktopCspOptions): string {
  const connectSet = new Set<string>(["'self'", ...DEFAULT_CONNECT_ORIGINS])
  if (!isPackagedProdChannel()) {
    for (const extra of normalizeOrigin(process.env["OA_CLOUD_ORIGIN"])) {
      connectSet.add(extra)
    }
  }
  for (const raw of options?.extraConnectOrigins ?? []) {
    for (const normalized of normalizeOrigin(raw)) {
      connectSet.add(normalized)
    }
  }

  const directives: Array<string> = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://openagents.com https://*.openagents.com https://avatars.githubusercontent.com",
    "font-src 'self' data:",
    "media-src 'self' blob: data:",
    "worker-src 'self' blob:",
    `connect-src ${[...connectSet].join(" ")}`,
    `frame-src 'self' blob: data: ${ARTIFACT_PROTOCOL}://${ARTIFACT_HOST} ${MCP_APP_PROTOCOL}://${MCP_APP_HOST}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'"
  ]

  if (!options?.forMeta) {
    directives.push("frame-ancestors 'none'")
  }

  return directives.join("; ")
}

let cspInstalled = false

export function resetDesktopCspHeadersForTests(): void {
  cspInstalled = false
}

/**
 * Installs a session-level `onHeadersReceived` hook that enforces the desktop
 * Content-Security-Policy on every `openagents://app/*` response.
 */
export function installDesktopCspHeaders(): void {
  if (cspInstalled) return
  if (getDevRendererUrl()) return
  cspInstalled = true

  const csp = buildDesktopRendererCsp({ forMeta: false })
  const urls: Array<string> = [`${RENDERER_PROTOCOL}://${RENDERER_HOST}/*`]
  const liveUrl = getLiveWebAppUrl()
  if (liveUrl) {
    try {
      urls.push(`${new URL(liveUrl).origin}/*`)
    } catch {
      // ignore invalid live URL
    }
  }
  const filter = { urls }
  getElectronSession()?.defaultSession.webRequest.onHeadersReceived(filter, (details, callback) => {
    const responseHeaders: Record<string, string | Array<string>> = {
      ...(details.responseHeaders ?? {}),
      "Content-Security-Policy": [csp],
      "X-Content-Type-Options": ["nosniff"]
    }
    callback({ responseHeaders })
  })
}
