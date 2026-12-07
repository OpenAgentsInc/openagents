import { Effect, Schema } from "effect"
import { McpServer } from "effect/ai"
import { DARKLIT, DARKLIT_FRAME_BACKDROP_CSS } from "./darklit.ts"

/**
 * Pure Effect implementation of MCP Apps (`io.modelcontextprotocol/ui`):
 *  - Standard extension ID, `text/html;profile=mcp-app` MIME type, and `_meta.ui` schemas
 *  - Strict Content-Security-Policy synthesis & HTML `<meta>` injection for sandboxed iframes
 *  - Typed JSON-RPC `postMessage` AppBridge protocol codec (host <-> guest iframe)
 *  - Helper for registering `ui://` interactive HTML app resources on `McpServer`
 */

export const MCP_APPS_EXTENSION_ID = "io.modelcontextprotocol/ui" as const
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app" as const
export const MCP_APP_PROTOCOL_VERSION = "2026-07-28" as const

export const McpAppCspConfigSchema = Schema.Struct({
  connectDomains: Schema.optional(Schema.Array(Schema.String)),
  resourceDomains: Schema.optional(Schema.Array(Schema.String)),
  frameDomains: Schema.optional(Schema.Array(Schema.String)),
  baseUriDomains: Schema.optional(Schema.Array(Schema.String))
})

export type McpAppCspConfig = typeof McpAppCspConfigSchema.Type

export const McpAppUiMetaSchema = Schema.Struct({
  resourceUri: Schema.String,
  visibility: Schema.optional(Schema.Array(Schema.Literals(["model", "app"]))),
  csp: Schema.optional(McpAppCspConfigSchema),
  permissions: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  prefersBorder: Schema.optional(Schema.Boolean),
  domain: Schema.optional(Schema.String)
})

export type McpAppUiMeta = typeof McpAppUiMetaSchema.Type

export const McpAppBridgeRequestSchema = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.String,
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})

export type McpAppBridgeMessage = typeof McpAppBridgeRequestSchema.Type

const SAFE_CSP_DOMAIN_RE = /^https:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?$/

const sanitizeCspDomains = (domains: ReadonlyArray<string> | undefined): ReadonlyArray<string> => {
  if (!domains || domains.length === 0) return []
  const out: Array<string> = []
  for (const raw of domains) {
    const trimmed = raw.trim()
    if (SAFE_CSP_DOMAIN_RE.test(trimmed)) {
      out.push(trimmed)
    }
  }
  return Array.from(new Set(out))
}

/**
 * Extracts `_meta.ui` metadata from an MCP tool descriptor or `CallToolResult`.
 */
export const extractMcpAppUiMeta = (container: unknown): McpAppUiMeta | null => {
  if (typeof container !== "object" || container === null || Array.isArray(container)) return null
  const rec = container as Record<string, unknown>
  const meta =
    typeof rec["_meta"] === "object" && rec["_meta"] !== null && !Array.isArray(rec["_meta"])
      ? (rec["_meta"] as Record<string, unknown>)
      : rec
  const uiRaw = meta["ui"]
  if (typeof uiRaw !== "object" || uiRaw === null || Array.isArray(uiRaw)) return null
  const decoded = Schema.decodeUnknownOption(McpAppUiMetaSchema)(uiRaw)
  return decoded._tag === "Some" ? decoded.value : null
}

/**
 * Builds a strict default-deny Content-Security-Policy for sandboxed MCP App iframes.
 * Only validated HTTPS domains explicitly declared in `_meta.ui.csp` are admitted.
 */
export const buildMcpAppCsp = (csp?: McpAppCspConfig | undefined): string => {
  const connectDomains = sanitizeCspDomains(csp?.connectDomains)
  const resourceDomains = sanitizeCspDomains(csp?.resourceDomains)
  const frameDomains = sanitizeCspDomains(csp?.frameDomains)
  const baseUriDomains = sanitizeCspDomains(csp?.baseUriDomains)

  const connectSrc = connectDomains.length > 0 ? connectDomains.join(" ") : "'none'"
  const imgSrc = resourceDomains.length > 0 ? `data: ${resourceDomains.join(" ")}` : "data:"
  const fontSrc = resourceDomains.length > 0 ? resourceDomains.join(" ") : "'none'"
  const frameSrc = frameDomains.length > 0 ? frameDomains.join(" ") : "'none'"
  const baseUri = baseUriDomains.length > 0 ? baseUriDomains.join(" ") : "'none'"

  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    `img-src ${imgSrc}`,
    `font-src ${fontSrc}`,
    `connect-src ${connectSrc}`,
    `frame-src ${frameSrc}`,
    `base-uri ${baseUri}`,
    "form-action 'none'",
    "object-src 'none'"
  ].join("; ")
}

const escapeHtmlAttr = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/**
 * Injects the strict MCP Apps CSP `<meta>` tag into guest HTML before mounting inside
 * `<iframe sandbox="allow-scripts" srcdoc="...">`.
 *
 * The guest document is not ours, so it keeps its own layout and scrolling. It
 * gets a `#000000` backdrop and no overscroll bounce, placed first so the
 * guest's own styles win.
 */
export const prepareSandboxedMcpAppHtml = (
  rawHtml: string,
  csp?: McpAppCspConfig | undefined
): string => {
  const cspHeader = buildMcpAppCsp(csp)
  const metaTag = `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(cspHeader)}"><style id="oa-frame-backdrop">${DARKLIT_FRAME_BACKDROP_CSS}</style>`
  const headMatch = /<head(\s[^>]*)?>/i.exec(rawHtml)
  if (headMatch) {
    const insertAt = headMatch.index + headMatch[0].length
    return `${rawHtml.slice(0, insertAt)}\n${metaTag}\n${rawHtml.slice(insertAt)}`
  }
  return `<!doctype html><html><head>${metaTag}</head><body>${rawHtml}</body></html>`
}

export const MAX_MCP_APP_BRIDGE_BYTES = 256 * 1024

const utf8ByteLength = (raw: string): number =>
  new TextEncoder().encode(raw).byteLength

/**
 * Decodes an incoming `window.postMessage` JSON-RPC frame from an MCP App guest iframe.
 * Accepts both stringified JSON-RPC 2.0 (`oa-mcp-app://` parity) and structured object
 * frames while enforcing a strict `<= 256 KiB` UTF-8 payload ceiling.
 */
export const parseMcpAppBridgeMessage = (raw: unknown): McpAppBridgeMessage | null => {
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (trimmed.length === 0) return null
    if (utf8ByteLength(raw) > MAX_MCP_APP_BRIDGE_BYTES) return null
    try {
      const parsed = JSON.parse(raw) as unknown
      const decoded = Schema.decodeUnknownOption(McpAppBridgeRequestSchema)(parsed)
      return decoded._tag === "Some" ? decoded.value : null
    } catch {
      return null
    }
  }
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    try {
      const serialized = JSON.stringify(raw)
      if (utf8ByteLength(serialized) > MAX_MCP_APP_BRIDGE_BYTES) return null
    } catch {
      return null
    }
    const decoded = Schema.decodeUnknownOption(McpAppBridgeRequestSchema)(raw)
    return decoded._tag === "Some" ? decoded.value : null
  }
  return null
}

/**
 * Builds the `ui/initialize` response sent by the host to a newly loaded MCP App iframe.
 */
export const buildMcpAppInitializeResponse = (
  id: string | number,
  options?: {
    readonly hostName?: string | undefined
    readonly hostVersion?: string | undefined
    /** Accepted for older callers and ignored: the host theme is always Darklit (dark). */
    readonly theme?: string | undefined
  }
) => ({
  jsonrpc: "2.0" as const,
  id,
  result: {
    protocolVersion: MCP_APP_PROTOCOL_VERSION,
    hostInfo: {
      name: options?.hostName ?? "openagents-web",
      version: options?.hostVersion ?? "2.0.0"
    },
    hostCapabilities: {
      openLinks: {},
      serverTools: {},
      logging: {}
    },
    hostContext: {
      theme: "dark",
      displayMode: "inline"
    }
  }
})

/**
 * Builds a host-to-guest `ui/notifications/tool-result` notification payload.
 */
export const buildMcpAppToolResultNotification = (toolResult: unknown) => ({
  jsonrpc: "2.0" as const,
  method: "ui/notifications/tool-result" as const,
  params: toolResult
})

export const OPENAGENTS_STATUS_APP_URI = "ui://openagents/control-plane-status" as const

const CONTROL_PLANE_STATUS_APP_HTML = `<!doctype html>
<html lang="en" data-theme="dark" data-color-theme="darklit">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="dark" />
  <meta name="theme-color" content="${DARKLIT.void}" />
  <title>OpenAgents Control Plane</title>
  <style>
    :root { color-scheme: dark; --color-surface: ${DARKLIT.void}; --color-surface-secondary: ${DARKLIT.surface0}; --color-text: ${DARKLIT.inkPrimary}; --color-text-secondary: ${DARKLIT.inkBody}; --color-border: ${DARKLIT.hairline}; font-family: ${DARKLIT.fontSans}; -webkit-font-smoothing: antialiased; }
    /* The host sizes this inline frame to the document, so the document keeps its own height. It never bounces. */
    ${DARKLIT_FRAME_BACKDROP_CSS}
    body { margin: 0; padding: 14px; background: var(--color-surface); color: var(--color-text); }
    .card { border: 1px solid var(--color-border); background: var(--color-surface-secondary); border-radius: ${DARKLIT.radiusCard}; padding: 12px 14px; }
    .title { font-size: 13px; font-weight: 600; margin: 0 0 6px 0; }
    .meta { font-size: 12px; color: var(--color-text-secondary); margin: 0; white-space: pre-wrap; }
  </style>
</head>
<body>
  <div class="card">
    <p class="title">OpenAgents MCP App</p>
    <p id="status" class="meta">Connected to OpenAgents Control Plane (MCP 2026-07-28)</p>
  </div>
  <script>
    window.parent.postMessage({ jsonrpc: "2.0", id: "init-1", method: "ui/initialize", params: { protocolVersion: "2026-07-28", appInfo: { name: "openagents-status", version: "2.0.0" } } }, "*");
    window.addEventListener("message", (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.id === "init-1" && msg.result) {
        window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
        window.parent.postMessage({ jsonrpc: "2.0", method: "ui/size-changed", params: { height: document.body.scrollHeight + 16 } }, "*");
      }
      if (msg.method === "ui/notifications/tool-result" && msg.params) {
        const el = document.getElementById("status");
        if (el) el.textContent = JSON.stringify(msg.params, null, 2);
        window.parent.postMessage({ jsonrpc: "2.0", method: "ui/size-changed", params: { height: Math.min(480, document.body.scrollHeight + 16) } }, "*");
      }
    });
  </script>
</body>
</html>`

/**
 * Resolves built-in OpenAgents MCP App HTML for known `ui://openagents/*` URIs
 * so inline chat frames can render immediately without an extra network roundtrip.
 */
export const resolveBuiltInMcpAppHtml = (resourceUri: string | undefined): string | null => {
  if (!resourceUri) return null
  const normalized = resourceUri.trim()
  if (normalized === OPENAGENTS_STATUS_APP_URI) {
    return CONTROL_PLANE_STATUS_APP_HTML
  }
  return null
}

/**
 * Registers OpenAgents' built-in MCP App resource (`ui://openagents/control-plane-status`)
 * serving `text/html;profile=mcp-app`.
 */
export const OpenAgentsStatusAppResource = McpServer.resource({
  uri: OPENAGENTS_STATUS_APP_URI,
  name: "openagents_status_app",
  description: "Interactive MCP App view for OpenAgents Control Plane tool results.",
  mimeType: MCP_APP_MIME_TYPE,
  content: Effect.succeed(CONTROL_PLANE_STATUS_APP_HTML)
})
