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

export const MCP_APP_DISPLAY_MODES = ["inline", "panel", "sidebar", "fullscreen"] as const
export type McpAppDisplayMode = (typeof MCP_APP_DISPLAY_MODES)[number]
export const McpAppDisplayModeSchema = Schema.Literals(MCP_APP_DISPLAY_MODES)

export const isMcpAppDisplayMode = (value: unknown): value is McpAppDisplayMode =>
  typeof value === "string" && (MCP_APP_DISPLAY_MODES as ReadonlyArray<string>).includes(value)

export const MCP_APP_CONNECTION_ALLOWLIST_HEADER = "Connection-Allowlist" as const
export const MCP_APP_ZERO_NETWORK_CONNECTION_ALLOWLIST = "()" as const
export const MCP_APP_SANDBOX_ATTR = "allow-scripts" as const
export const MCP_APP_REFERRER_POLICY = "no-referrer" as const

export const McpAppCspConfigSchema = Schema.Struct({
  connectDomains: Schema.optional(Schema.Array(Schema.String)),
  resourceDomains: Schema.optional(Schema.Array(Schema.String)),
  frameDomains: Schema.optional(Schema.Array(Schema.String)),
  baseUriDomains: Schema.optional(Schema.Array(Schema.String))
})

export type McpAppCspConfig = typeof McpAppCspConfigSchema.Type

export interface McpAppCspBuildOptions {
  readonly zeroNetwork?: boolean | undefined
}

export interface ShouldEnforceZeroNetworkOptions {
  readonly allowTrustedBuiltInNetwork?: boolean | undefined
}

export const McpAppUiMetaSchema = Schema.Struct({
  resourceUri: Schema.String,
  visibility: Schema.optional(Schema.Array(Schema.Literals(["model", "app"]))),
  surfaces: Schema.optional(Schema.Array(McpAppDisplayModeSchema)),
  defaultDisplayMode: Schema.optional(McpAppDisplayModeSchema),
  zeroNetwork: Schema.optional(Schema.Boolean),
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
 * Builds the 3-layer zero-network Content-Security-Policy enforced on all plugin
 * `ui://` and `oa-mcp-app://` frames (`SEP-1865`, `PLG-04`).
 */
export const buildZeroNetworkMcpAppCsp = (): string =>
  [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "connect-src 'none'",
    "frame-src 'none'",
    "form-action 'none'",
    "font-src data:",
    "base-uri 'none'",
    "object-src 'none'"
  ].join("; ")

/**
 * Builds a strict default-deny Content-Security-Policy for sandboxed MCP App iframes.
 * When `{ zeroNetwork: true }` is passed, enforces `buildZeroNetworkMcpAppCsp()`
 * unconditionally regardless of `_meta.ui.csp`. Otherwise honors validated HTTPS
 * domains explicitly declared in `_meta.ui.csp` for backward compatibility.
 */
export const buildMcpAppCsp = (
  csp?: McpAppCspConfig | undefined,
  options?: McpAppCspBuildOptions | undefined
): string => {
  if (options?.zeroNetwork === true) {
    return buildZeroNetworkMcpAppCsp()
  }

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

const hasConfiguredCspDomains = (csp: McpAppCspConfig | undefined): boolean => {
  if (!csp) return false
  return (
    sanitizeCspDomains(csp.connectDomains).length > 0 ||
    sanitizeCspDomains(csp.resourceDomains).length > 0 ||
    sanitizeCspDomains(csp.frameDomains).length > 0 ||
    sanitizeCspDomains(csp.baseUriDomains).length > 0
  )
}

/**
 * Determines whether zero-network isolation (`connect-src 'none'` + `Connection-Allowlist: ()`)
 * must be enforced on an MCP App frame:
 * - Always `true` when `zeroNetwork === true` or `resourceUri` uses `oa-mcp-app://`.
 * - Always `true` on `ui://` URIs regardless of untrusted `input.zeroNetwork === false`,
 *   except when `OPENAGENTS_STATUS_APP_URI` is explicitly opted in by the host via
 *   `options?.allowTrustedBuiltInNetwork === true` with verified built-in HTML.
 * - Defaults to `true` when no HTTPS CSP domains are configured.
 */
export const shouldEnforceZeroNetworkMcpApp = (
  input: {
    readonly resourceUri?: string | undefined
    readonly csp?: McpAppCspConfig | undefined
    readonly zeroNetwork?: boolean | undefined
  },
  options?: ShouldEnforceZeroNetworkOptions | undefined
): boolean => {
  if (input.zeroNetwork === true) return true
  const normalizedUri = input.resourceUri?.trim().toLowerCase() ?? ""
  if (normalizedUri.startsWith("oa-mcp-app://")) return true
  if (normalizedUri.startsWith("ui://")) {
    if (
      normalizedUri === OPENAGENTS_STATUS_APP_URI &&
      options?.allowTrustedBuiltInNetwork === true &&
      hasConfiguredCspDomains(input.csp)
    ) {
      return false
    }
    return true
  }
  if (input.zeroNetwork === false) return false
  return !hasConfiguredCspDomains(input.csp)
}

/**
 * Synthesizes HTTP/custom-protocol response headers for `SEP-1865` MCP App frames,
 * pairing `Content-Security-Policy` with `Connection-Allowlist: ()` and `Referrer-Policy: no-referrer`.
 */
export const buildMcpAppResponseHeaders = (options?: {
  readonly csp?: McpAppCspConfig | undefined
  readonly zeroNetwork?: boolean | undefined
  readonly contentType?: string | undefined
}): Record<string, string> => {
  const zeroNetwork = options?.zeroNetwork !== false
  const headers: Record<string, string> = {
    "Content-Type": options?.contentType ?? `${MCP_APP_MIME_TYPE}; charset=utf-8`,
    "Content-Security-Policy": buildMcpAppCsp(options?.csp, { zeroNetwork }),
    "Referrer-Policy": MCP_APP_REFERRER_POLICY,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store"
  }
  if (zeroNetwork) {
    headers[MCP_APP_CONNECTION_ALLOWLIST_HEADER] = MCP_APP_ZERO_NETWORK_CONNECTION_ALLOWLIST
  }
  return headers
}

const escapeHtmlAttr = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  colon: ":",
  gt: ">",
  lt: "<",
  nbsp: " ",
  newline: "\n",
  quot: '"',
  tab: "\t"
}

const decodeHtmlAttrNormalized = (raw: string): string =>
  raw
    .replace(
      /&(?:#x([0-9a-fA-F]{1,6})|#0*([0-9]{1,7})|([a-zA-Z]+));?/g,
      (full, hex?: string, dec?: string, named?: string) => {
        if (hex !== undefined || dec !== undefined) {
          const cp = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec ?? "0", 10)
          if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return ""
          try {
            return String.fromCodePoint(cp)
          } catch {
            return ""
          }
        }
        const key = (named ?? "").toLowerCase()
        return NAMED_HTML_ENTITIES[key] ?? full
      }
    )
    .replace(/[\x00-\x20]+/g, "")
    .toLowerCase()

type HtmlTagBoundary =
  | { readonly kind: "gt"; readonly index: number }
  | { readonly kind: "lt"; readonly index: number }
  | { readonly kind: "eof" }

const findHtmlTagBoundary = (html: string, startIdx: number): HtmlTagBoundary => {
  let quote: '"' | "'" | null = null
  for (let i = startIdx; i < html.length; i += 1) {
    const ch = html[i]!
    if (quote !== null) {
      if (ch === quote) quote = null
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === "<") {
      return { kind: "lt", index: i }
    } else if (ch === ">") {
      return { kind: "gt", index: i }
    }
  }
  return { kind: "eof" }
}

const findCommentCloseEnd = (html: string, lt: number): number => {
  if (html.startsWith("<!-->", lt)) return lt + 5
  if (html.startsWith("<!--->", lt)) return lt + 6
  const stdEnd = html.indexOf("-->", lt + 4)
  const bangEnd = html.indexOf("--!>", lt + 4)
  if (stdEnd < 0 && bangEnd < 0) return html.length
  if (stdEnd >= 0 && (bangEnd < 0 || stdEnd <= bangEnd)) return stdEnd + 3
  return bangEnd + 4
}

const findRawTextCloseEnd = (html: string, fromIdx: number, tagName: string): number => {
  let i = fromIdx
  while (i < html.length) {
    const lt = html.indexOf("<", i)
    if (lt < 0) return html.length
    if (html[lt + 1] === "/") {
      let k = lt + 2
      while (k < html.length && /[A-Za-z0-9-]/.test(html[k]!)) k += 1
      if (html.slice(lt + 2, k).toLowerCase() === tagName) {
        const boundary = findHtmlTagBoundary(html, k)
        return boundary.kind === "gt" ? boundary.index + 1 : html.length
      }
    }
    i = lt + 1
  }
  return html.length
}

const metaTagCarriesPolicyOverride = (attrSlice: string): boolean => {
  let i = 0
  const n = attrSlice.length
  while (i < n) {
    while (i < n && /[\s/]/.test(attrSlice[i]!)) i += 1
    if (i >= n) break
    const nameStart = i
    while (i < n && !/[\s=/>]/.test(attrSlice[i]!)) i += 1
    const normName = decodeHtmlAttrNormalized(attrSlice.slice(nameStart, i))
    if (normName.includes("http-equiv")) return true
    while (i < n && /\s/.test(attrSlice[i]!)) i += 1
    if (i < n && attrSlice[i] === "=") {
      i += 1
      while (i < n && /\s/.test(attrSlice[i]!)) i += 1
      let valStart = i
      let valEnd = i
      if (i < n && (attrSlice[i] === '"' || attrSlice[i] === "'")) {
        const q = attrSlice[i]!
        i += 1
        valStart = i
        while (i < n && attrSlice[i] !== q) i += 1
        valEnd = i
        if (i < n && attrSlice[i] === q) i += 1
      } else {
        while (i < n && !/\s/.test(attrSlice[i]!)) i += 1
        valEnd = i
      }
      const normVal = decodeHtmlAttrNormalized(attrSlice.slice(valStart, valEnd))
      if (normVal.includes("content-security-policy") || normVal.includes("connection-allowlist")) {
        return true
      }
    }
  }
  return false
}

const stripGuestPolicyOverridesPass = (html: string): string => {
  let out = ""
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf("<", i)
    if (lt < 0) {
      out += html.slice(i)
      break
    }
    out += html.slice(i, lt)
    if (html.startsWith("<!--", lt)) {
      i = findCommentCloseEnd(html, lt)
      continue
    }
    if (html.startsWith("<?", lt) || (html.startsWith("<!", lt) && !/^<!doctype\b/i.test(html.slice(lt, lt + 10)))) {
      const gt = html.indexOf(">", lt + 2)
      i = gt < 0 ? html.length : gt + 1
      continue
    }
    const nextCh = html[lt + 1]
    if (!nextCh || !/[/A-Za-z]/.test(nextCh)) {
      out += "<"
      i = lt + 1
      continue
    }
    const isClosing = nextCh === "/"
    const nameStart = isClosing ? lt + 2 : lt + 1
    let nameEnd = nameStart
    while (nameEnd < html.length && /[A-Za-z0-9-]/.test(html[nameEnd]!)) nameEnd += 1
    const tagName = html.slice(nameStart, nameEnd).toLowerCase()
    const boundary = findHtmlTagBoundary(html, nameEnd)
    if (boundary.kind === "lt") {
      out += html.slice(lt, boundary.index)
      i = boundary.index
      continue
    }
    const endExclusive = boundary.kind === "gt" ? boundary.index + 1 : html.length
    if (tagName === "base") {
      i = endExclusive
      continue
    }
    if (tagName === "meta") {
      if (
        isClosing ||
        boundary.kind === "eof" ||
        metaTagCarriesPolicyOverride(html.slice(nameEnd, boundary.index))
      ) {
        i = endExclusive
        continue
      }
    }
    if ((tagName === "script" || tagName === "style") && !isClosing && boundary.kind === "gt") {
      const closeEnd = findRawTextCloseEnd(html, endExclusive, tagName)
      out += html.slice(lt, closeEnd)
      i = closeEnd
      continue
    }
    out += html.slice(lt, endExclusive)
    i = endExclusive
  }
  return out
}

/**
 * Quote-aware, entity-decoding, fixpoint sanitizer for guest MCP App HTML:
 * strips HTML comments (`<!-- ... -->`), `<base>` tags (including unclosed EOF `<base`),
 * and any `<meta http-equiv=...>` override attempts (defeating `<ba<base>se>` & `data-note="a>b"`).
 */
export const stripGuestPolicyOverrides = (rawHtml: string): string => {
  let cur = rawHtml
  for (let pass = 0; pass < 16; pass += 1) {
    const next = stripGuestPolicyOverridesPass(cur)
    if (next === cur) return next
    cur = next
  }
  return cur.replace(/</g, "&lt;")
}

const findHeadInsertOffset = (html: string): number => {
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf("<", i)
    if (lt < 0) return -1
    if (html.startsWith("<!--", lt)) {
      i = findCommentCloseEnd(html, lt)
      continue
    }
    const nextCh = html[lt + 1]
    if (!nextCh || !/[/A-Za-z]/.test(nextCh)) {
      i = lt + 1
      continue
    }
    const isClosing = nextCh === "/"
    const nameStart = isClosing ? lt + 2 : lt + 1
    let nameEnd = nameStart
    while (nameEnd < html.length && /[A-Za-z0-9-]/.test(html[nameEnd]!)) nameEnd += 1
    const tagName = html.slice(nameStart, nameEnd).toLowerCase()
    const boundary = findHtmlTagBoundary(html, nameEnd)
    if (boundary.kind === "lt") {
      i = boundary.index
      continue
    }
    if (boundary.kind === "eof") return -1
    const endExclusive = boundary.index + 1
    if (tagName === "head" && !isClosing) {
      return endExclusive
    }
    if ((tagName === "script" || tagName === "style") && !isClosing) {
      i = findRawTextCloseEnd(html, endExclusive, tagName)
      continue
    }
    i = endExclusive
  }
  return -1
}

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
  csp?: McpAppCspConfig | undefined,
  options?: McpAppCspBuildOptions | undefined
): string => {
  const cleanedHtml = stripGuestPolicyOverrides(rawHtml)
  const cspHeader = buildMcpAppCsp(csp, options)
  const allowlistMeta =
    options?.zeroNetwork === true
      ? `<meta http-equiv="${MCP_APP_CONNECTION_ALLOWLIST_HEADER}" content="${MCP_APP_ZERO_NETWORK_CONNECTION_ALLOWLIST}">`
      : ""
  const metaTag = `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(cspHeader)}">${allowlistMeta}<style id="oa-frame-backdrop">${DARKLIT_FRAME_BACKDROP_CSS}</style>`
  const insertAt = findHeadInsertOffset(cleanedHtml)
  if (insertAt >= 0) {
    return `${cleanedHtml.slice(0, insertAt)}\n${metaTag}\n${cleanedHtml.slice(insertAt)}`
  }
  return `<!doctype html><html><head>${metaTag}</head><body>${cleanedHtml}</body></html>`
}

export const MAX_MCP_APP_BRIDGE_BYTES = 256 * 1024

const utf8ByteLength = (raw: string): number =>
  new TextEncoder().encode(raw).byteLength

/**
 * Decodes an incoming `window.postMessage` JSON-RPC frame from an MCP App guest iframe.
 * Strictly requires UTF-8 stringified JSON-RPC 2.0 (`typeof raw === "string"`) within the
 * `<= 256 KiB` (`262,144`-byte) bridge ceiling; structured-clone objects are rejected.
 */
export const parseMcpAppBridgeMessage = (raw: unknown): McpAppBridgeMessage | null => {
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  if (utf8ByteLength(raw) > MAX_MCP_APP_BRIDGE_BYTES) return null
  const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(McpAppBridgeRequestSchema))(raw)
  return decoded._tag === "Some" ? decoded.value : null
}

const decodeHtmlEntitiesPreserveSpaces = (raw: string): string =>
  raw
    .replace(
      /&(?:#x([0-9a-fA-F]{1,6})|#0*([0-9]{1,7})|([a-zA-Z]+));?/g,
      (full, hex?: string, dec?: string, named?: string) => {
        if (hex !== undefined || dec !== undefined) {
          const cp = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec ?? "0", 10)
          if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return ""
          try {
            return String.fromCodePoint(cp)
          } catch {
            return ""
          }
        }
        const key = (named ?? "").toLowerCase()
        return NAMED_HTML_ENTITIES[key] ?? full
      }
    )
    .trim()

const CREDENTIAL_AUTOCOMPLETE_TOKENS: ReadonlySet<string> = new Set([
  "current-password",
  "new-password",
  "one-time-code",
  "cc-number",
  "cc-csc"
])

const CREDENTIAL_FIELD_IDENT_RE =
  /(?:^|[^a-z0-9])(?:api[-_.\s]?key|secret[-_.\s]?(?:key|token)|access[-_.\s]?token|auth[-_.\s]?token|bearer[-_.\s]?token|private[-_.\s]?key|client[-_.\s]?secret|passphrase|password|one[-_.\s]?time[-_.\s]?code)(?:$|[^a-z0-9])/i

const parseElementAttributes = (attrSlice: string): ReadonlyArray<readonly [string, string]> => {
  const attrs: Array<readonly [string, string]> = []
  let i = 0
  const n = attrSlice.length
  while (i < n) {
    while (i < n && /[\s/]/.test(attrSlice[i]!)) i += 1
    if (i >= n) break
    const nameStart = i
    while (i < n && !/[\s=/>]/.test(attrSlice[i]!)) i += 1
    const attrName = decodeHtmlAttrNormalized(attrSlice.slice(nameStart, i))
    while (i < n && /\s/.test(attrSlice[i]!)) i += 1
    let attrVal = ""
    if (i < n && attrSlice[i] === "=") {
      i += 1
      while (i < n && /\s/.test(attrSlice[i]!)) i += 1
      if (i < n && (attrSlice[i] === '"' || attrSlice[i] === "'")) {
        const q = attrSlice[i]!
        i += 1
        const vStart = i
        while (i < n && attrSlice[i] !== q) i += 1
        attrVal = decodeHtmlEntitiesPreserveSpaces(attrSlice.slice(vStart, i))
        if (i < n && attrSlice[i] === q) i += 1
      } else {
        const vStart = i
        while (i < n && !/[\s/>]/.test(attrSlice[i]!)) i += 1
        attrVal = decodeHtmlEntitiesPreserveSpaces(attrSlice.slice(vStart, i))
      }
    }
    if (attrName.length > 0) {
      attrs.push([attrName, attrVal])
    }
  }
  return attrs
}

/**
 * Detects credential, password, OTP, or API-key `<input>` / `<textarea>` controls inside
 * guest HTML so hosts can set `data-share-edit="poisoned"` and block share/export.
 */
export const detectCredentialInputHtml = (html: string): boolean => {
  if (!html || html.length === 0) return false
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf("<", i)
    if (lt < 0) break
    if (html.startsWith("<!--", lt)) {
      i = findCommentCloseEnd(html, lt)
      continue
    }
    const nextCh = html[lt + 1]
    if (!nextCh || !/[A-Za-z]/.test(nextCh)) {
      i = lt + 1
      continue
    }
    let nameEnd = lt + 1
    while (nameEnd < html.length && /[A-Za-z0-9-]/.test(html[nameEnd]!)) nameEnd += 1
    const tagName = html.slice(lt + 1, nameEnd).toLowerCase()
    const boundary = findHtmlTagBoundary(html, nameEnd)
    const endExclusive = boundary.kind === "gt" ? boundary.index + 1 : html.length

    if (tagName === "input" || tagName === "textarea") {
      const attrs = parseElementAttributes(html.slice(nameEnd, boundary.kind === "eof" ? html.length : boundary.index))
      for (const [k, v] of attrs) {
        const normVal = v.trim().toLowerCase()
        if (tagName === "input" && k === "type" && normVal === "password") {
          return true
        }
        if (k === "autocomplete") {
          const tokens = normVal.split(/\s+/).filter(Boolean)
          if (tokens.some((tok) => CREDENTIAL_AUTOCOMPLETE_TOKENS.has(tok))) {
            return true
          }
        }
        if (
          k === "name" ||
          k === "id" ||
          k === "placeholder" ||
          k === "aria-label" ||
          k === "data-secret"
        ) {
          if (
            CREDENTIAL_FIELD_IDENT_RE.test(v) ||
            normVal === "secret" ||
            normVal === "apikey" ||
            /^sk-[a-z0-9_-]{3,}/i.test(v.trim())
          ) {
            return true
          }
        }
      }
    } else if (tagName === "script" && boundary.kind === "gt") {
      const closeEnd = findRawTextCloseEnd(html, endExclusive, "script")
      const scriptBody = html.slice(endExclusive, closeEnd)
      if (
        /\.type\s*=\s*["'`]password["'`]/i.test(scriptBody) ||
        /setAttribute\s*\(\s*["'`]type["'`]\s*,\s*["'`]password["'`]\s*\)/i.test(scriptBody)
      ) {
        return true
      }
      i = closeEnd
      continue
    }

    i = boundary.kind === "lt" ? boundary.index : endExclusive
  }
  return false
}

export const SECRET_INPUT_TAINT_MESSAGE_TYPE = "oa:secret-input-taint" as const

/**
 * Matches guest `{ type: "oa:secret-input-taint" }` (or stringified JSON equivalent)
 * `postMessage` notifications signaling dynamic credential `<input>` insertion.
 */
export const isSecretInputTaintMessage = (raw: unknown): boolean => {
  if (typeof raw === "string") {
    if (raw.length === 0 || raw.length > 4096 || !raw.includes("secret-input-taint")) {
      return false
    }
    try {
      const parsed: unknown = JSON.parse(raw)
      return isSecretInputTaintMessage(parsed)
    } catch {
      return false
    }
  }
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    return (
      rec["type"] === SECRET_INPUT_TAINT_MESSAGE_TYPE ||
      rec["method"] === "oa/secret-input-taint" ||
      rec["method"] === SECRET_INPUT_TAINT_MESSAGE_TYPE
    )
  }
  return false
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
    readonly displayMode?: McpAppDisplayMode | undefined
    readonly availableDisplayModes?: ReadonlyArray<McpAppDisplayMode> | undefined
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
      displayMode: options?.displayMode ?? "inline",
      availableDisplayModes: [...(options?.availableDisplayModes ?? MCP_APP_DISPLAY_MODES)]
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
    window.parent.postMessage(JSON.stringify({ jsonrpc: "2.0", id: "init-1", method: "ui/initialize", params: { protocolVersion: "2026-07-28", appInfo: { name: "openagents-status", version: "2.0.0" } } }), "*");
    window.addEventListener("message", (event) => {
      let msg = event.data;
      if (typeof msg === "string") {
        try { msg = JSON.parse(msg); } catch { return; }
      }
      if (!msg || typeof msg !== "object") return;
      if (msg.id === "init-1" && msg.result) {
        window.parent.postMessage(JSON.stringify({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }), "*");
        window.parent.postMessage(JSON.stringify({ jsonrpc: "2.0", method: "ui/size-changed", params: { height: document.body.scrollHeight + 16 } }), "*");
      }
      if (msg.method === "ui/notifications/tool-result" && msg.params) {
        const el = document.getElementById("status");
        if (el) el.textContent = JSON.stringify(msg.params, null, 2);
        window.parent.postMessage(JSON.stringify({ jsonrpc: "2.0", method: "ui/size-changed", params: { height: Math.min(480, document.body.scrollHeight + 16) } }), "*");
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
