// Firm reason: 6 (Electron custom protocol `oa-mcp-app://` untrusted MCP UI isolation & <= 256 KiB string-only bridge #14271).
/**
 * Untrusted Third-Party MCP UI Frame Isolation (`oa-mcp-app://panel/<namespace>/<panelId>`, #14271).
 *
 * Isolates MCP server UI panels inside a dedicated `oa-mcp-app://` origin with:
 * - Zero Node.js, OS, `window.electron`, or `window.OpenAgentsDesktop` globals
 * - Strict protocol lock (`location.protocol === "oa-mcp-app:"`)
 * - String-only `<= 256 KiB` JSON-RPC 2.0 `postMessage` bridge validated on the host via Effect `Schema`
 */
import {
  LibraryBridgeActionRequestSchema,
  type LibraryBridgeActionRequest,
  type LibraryRevisionRecord
} from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import { buildThemedBaseStyleTag } from "@openagentsinc/ui/tokens"
import { Schema } from "effect"
import { protocol } from "electron"
import {
  MAX_MCP_APP_POSTMESSAGE_BYTES,
  MCP_APP_HOST,
  MCP_APP_PROTOCOL,
  validateMcpAppPostMessage,
  type McpAppPostMessageValidation
} from "../../shared/ipc.ts"
import { RENDERER_HOST, RENDERER_PROTOCOL } from "../windows/scheme.ts"

export interface RegisteredMcpUiPanel {
  readonly namespace: string
  readonly panelId: string
  readonly title: string
  readonly htmlBody: string
}

export const buildMcpAppSandboxCsp = (options?: {
  readonly forMeta?: boolean | undefined
}): string => {
  const directives: Array<string> = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "font-src data:",
    "connect-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'"
  ]
  if (!options?.forMeta) {
    directives.push(
      `frame-ancestors ${RENDERER_PROTOCOL}://${RENDERER_HOST} http://127.0.0.1:* http://localhost:* https://openagents.com https://staging.openagents.com`
    )
  }
  return directives.join("; ")
}

const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")

/**
 * Minimal `~1 KB` least-privilege `oa-mcp-app://` frame bootstrap:
 * - Enforces `location.protocol === "oa-mcp-app:"`
 * - Scrubs/freezes Node/Electron globals (`process`, `require`, `electron`, `OpenAgentsDesktop`) to `undefined`
 * - Exposes `window.oaMcpBridge.send(jsonString)` which drops non-strings and payloads `> 256 KiB`
 *   before calling `window.parent.postMessage(jsonString, "*")`
 */
export const buildMinimalMcpAppBootstrapScript = (): string =>
  [
    "(function(){",
    `if(location.protocol!=="${MCP_APP_PROTOCOL}:")return;`,
    'for(const k of["electron","OpenAgentsDesktop","process","require","global","Buffer"]){try{Object.defineProperty(window,k,{value:undefined,configurable:false,writable:false});}catch(_){}}',
    `const MAX=${MAX_MCP_APP_POSTMESSAGE_BYTES};`,
    "const enc=new TextEncoder();",
    "const listeners=new Set();",
    'window.addEventListener("message",(ev)=>{if(typeof ev.data!=="string"||enc.encode(ev.data).byteLength>MAX)return;for(const fn of listeners){try{fn(ev.data);}catch(_){}}});',
    "Object.defineProperty(window,'oaMcpBridge',{configurable:false,writable:false,value:Object.freeze({",
    "send(raw){if(typeof raw!=='string')return false;const n=enc.encode(raw).byteLength;if(n===0||n>MAX)return false;if(window.parent&&window.parent!==window){window.parent.postMessage(raw,'*');}return true;},",
    "onMessage(fn){if(typeof fn==='function'){listeners.add(fn);return()=>listeners.delete(fn);}return()=>{};}",
    "})});",
    "})();"
  ].join("")

export const buildMcpAppFrameDocument = (panel: RegisteredMcpUiPanel): string => {
  const cspMeta = escapeHtml(buildMcpAppSandboxCsp({ forMeta: true }))
  const safeTitle = escapeHtml(panel.title || `${panel.namespace}/${panel.panelId}`)
  const sanitizedBody = panel.htmlBody
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi, "")
    .replace(/<base\b[^>]*>/gi, "")
    .replace(/<(?:object|embed|applet|iframe|frame|frameset)\b[\s\S]*?<\/(?:object|embed|applet|iframe|frame|frameset)>/gi, "")
    .replace(/<script\b[^>]*\bsrc\s*=\s*["']?(?:https?:|\/\/|openagents:|file:)[^>]*>[\s\S]*?<\/script>/gi, "")

  return [
    "<!DOCTYPE html>",
    "<html>",
    "<head>",
    '<meta charset="utf-8" />',
    `<meta http-equiv="Content-Security-Policy" content="${cspMeta}" />`,
    `<title>${safeTitle}</title>`,
    `<script>${buildMinimalMcpAppBootstrapScript()}</script>`,
    buildThemedBaseStyleTag({ bodyPadding: "12px" }),
    "</head>",
    `<body>${sanitizedBody}</body>`,
    "</html>"
  ].join("")
}

export class DesktopMcpAppRegistry {
  private readonly panels = new Map<string, RegisteredMcpUiPanel>()

  private key(namespace: string, panelId: string): string {
    const ns = namespace.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "_")
    const pid = panelId.trim().replace(/[^a-zA-Z0-9._-]/g, "_")
    return `${ns}/${pid}`
  }

  registerPanel(panel: RegisteredMcpUiPanel): string {
    const k = this.key(panel.namespace, panel.panelId)
    this.panels.set(k, panel)
    return `${MCP_APP_PROTOCOL}://${MCP_APP_HOST}/${k}`
  }

  registerSurfaceRevision(rev: LibraryRevisionRecord): string {
    return this.registerPanel({
      namespace: "pro-surface",
      panelId: `${rev.itemId}_r${rev.revision}`,
      title: rev.title,
      htmlBody: rev.content
    })
  }

  getPanel(namespace: string, panelId: string): RegisteredMcpUiPanel | null {
    return this.panels.get(this.key(namespace, panelId)) ?? null
  }

  /**
   * Host-side receiver gating untrusted `postMessage` frames coming from `oa-mcp-app://` iframes
   * (accepting `"oa-mcp-app://panel"` or sandboxed opaque `"null"` when `verifiedFrameSource === true`).
   */
  receivePostMessage(
    origin: string,
    rawData: unknown,
    options?: { readonly verifiedFrameSource?: boolean | undefined }
  ): McpAppPostMessageValidation {
    const validOrigin =
      origin === `${MCP_APP_PROTOCOL}://${MCP_APP_HOST}` ||
      (origin === "null" && options?.verifiedFrameSource === true)
    if (!validOrigin) {
      return { ok: false, reason: "schema_validation_failed", byteLength: 0 }
    }
    return validateMcpAppPostMessage(rawData)
  }

  clear(): void {
    this.panels.clear()
  }
}

export const extractSurfaceBridgeRequest = (
  validation: McpAppPostMessageValidation
): LibraryBridgeActionRequest | null => {
  if (!validation.ok) return null
  const env = validation.envelope
  if (env.method === "tools/call") {
    const toolName = typeof env.params?.["name"] === "string" ? env.params["name"] : ""
    if (toolName !== "surface_bridge") return null
    try {
      return Schema.decodeUnknownSync(LibraryBridgeActionRequestSchema)(
        env.params?.["arguments"] ?? {}
      )
    } catch {
      return null
    }
  }
  if (env.method === "ui/message") {
    const text = typeof env.params?.["text"] === "string" ? env.params["text"].trim() : ""
    if (!text) return null
    return {
      action: "submit_turn",
      turnText: text,
      summaryNote: text.slice(0, 120)
    }
  }
  return null
}

let sharedMcpAppRegistry: DesktopMcpAppRegistry | null = null

export const getSharedDesktopMcpAppRegistry = (): DesktopMcpAppRegistry => {
  if (!sharedMcpAppRegistry) {
    sharedMcpAppRegistry = new DesktopMcpAppRegistry()
  }
  return sharedMcpAppRegistry
}

export const serveMcpAppProtocolRequest = (
  requestUrl: string,
  registry: DesktopMcpAppRegistry = getSharedDesktopMcpAppRegistry()
): Response => {
  let url: URL
  try {
    url = new URL(requestUrl)
  } catch {
    return new Response("Bad MCP App URL", { status: 400 })
  }

  if (url.protocol !== `${MCP_APP_PROTOCOL}:` || url.host !== MCP_APP_HOST) {
    return new Response("Not found", { status: 404 })
  }

  const parts = url.pathname
    .split("/")
    .map((s) => decodeURIComponent(s.trim()))
    .filter(Boolean)
  if (parts.length < 2) {
    return new Response("Missing MCP namespace/panelId", { status: 404 })
  }
  const panel = registry.getPanel(parts[0]!, parts[1]!)
  if (!panel) {
    return new Response("MCP UI panel not found", { status: 404 })
  }

  const html = buildMcpAppFrameDocument(panel)
  return new Response(html, {
    status: 200,
    headers: new Headers({
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": buildMcpAppSandboxCsp({ forMeta: false }),
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "cross-origin",
      "Cache-Control": "no-store"
    })
  })
}

export const registerMcpAppProtocol = (
  registry: DesktopMcpAppRegistry = getSharedDesktopMcpAppRegistry()
): void => {
  if (protocol.isProtocolHandled(MCP_APP_PROTOCOL)) return
  protocol.handle(MCP_APP_PROTOCOL, (request) => serveMcpAppProtocolRequest(request.url, registry))
}
