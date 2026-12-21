// Firm reason: 6 (Electron custom protocol `oa-mcp-app://` untrusted 4-surface MCP UI isolation, OOP frame assertion & <= 256 KiB string-only bridge #14271 / #14931).
/**
 * Untrusted Third-Party MCP UI Frame Isolation (`oa-mcp-app://panel/<namespace>/<panelId>`, #14271 & #14931).
 *
 * Isolates 4-surface `SEP-1865` MCP server UI apps (`inline`, `panel`, `sidebar`, `fullscreen`)
 * inside a dedicated zero-network `oa-mcp-app://` origin with:
 * - Zero Node.js, OS, `window.electron`, or `window.OpenAgentsDesktop` globals
 * - Strict protocol lock (`location.protocol === "oa-mcp-app:"`)
 * - 3-layer zero-network headers (`connect-src 'none'`, `Connection-Allowlist: ()`, `Referrer-Policy: no-referrer`)
 * - Out-of-process renderer assertion (`frame.processId !== appPage.processId`) before bridge init
 * - String-only `<= 256 KiB` JSON-RPC 2.0 `postMessage` bridge validated on the host via Effect `Schema`
 */
import {
  buildMcpAppInitializeResponse,
  isMcpAppDisplayMode,
  MCP_APP_CONNECTION_ALLOWLIST_HEADER,
  MCP_APP_DISPLAY_MODES,
  MCP_APP_REFERRER_POLICY,
  MCP_APP_ZERO_NETWORK_CONNECTION_ALLOWLIST
} from "@openagentsinc/shared/mcp-apps.ts"
import {
  LibraryBridgeActionRequestSchema,
  type LibraryBridgeActionRequest,
  type LibraryRevisionRecord
} from "@openagentsinc/shared/pro-work-and-surfaces.ts"
import { buildThemedBaseStyleTag } from "@openagentsinc/ui/tokens"
import { randomBytes } from "node:crypto"
import { Effect, Schema } from "effect"
import * as electronNs from "electron"
import {
  ARTIFACT_HOST,
  ARTIFACT_PROTOCOL,
  isOutOfProcessMcpFrame,
  MAX_MCP_APP_POSTMESSAGE_BYTES,
  MCP_APP_HOST,
  MCP_APP_PROTOCOL,
  validateMcpAppPostMessage,
  type McpAppDisplayMode,
  type McpAppFrameProcessIdentity,
  type McpAppPostMessageValidation
} from "../../shared/ipc.ts"
import { RENDERER_HOST, RENDERER_PROTOCOL } from "../windows/scheme.ts"

export const MCP_APP_TERMINATED_BANNER_TEXT = "App terminated" as const

export class McpAppOopViolationError extends Schema.TaggedError<McpAppOopViolationError>()(
  "McpAppOopViolationError",
  {
    frameProcessId: Schema.Number,
    appPageProcessId: Schema.Number,
    frameUrl: Schema.String,
    reason: Schema.String,
    message: Schema.String
  }
) {}

export interface RegisteredMcpUiPanel {
  readonly namespace: string
  readonly panelId: string
  readonly title: string
  readonly htmlBody: string
  readonly resourceUri?: string | undefined
  readonly surfaces?: ReadonlyArray<McpAppDisplayMode> | undefined
  readonly defaultDisplayMode?: McpAppDisplayMode | undefined
}

export interface QuarantinedMcpPanelRecord {
  readonly key: string
  readonly frameUrl: string
  readonly reason: string
  readonly quarantinedAtMs: number
}

export type McpAppBridgeInitOutcome =
  | {
      readonly ok: true
      readonly response: ReturnType<typeof buildMcpAppInitializeResponse>
      readonly serialized: string
      readonly displayMode: McpAppDisplayMode
      readonly availableDisplayModes: ReadonlyArray<McpAppDisplayMode>
    }
  | {
      readonly ok: false
      readonly error: McpAppOopViolationError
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

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: " "
}

const decodeHtmlEntitiesNormalized = (raw: string): string =>
  raw
    .replace(/&#(?:x([0-9a-fA-F]{1,6})|0*([0-9]{1,7}));?/g, (_m, hex?: string, dec?: string) => {
      const cp = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec ?? "0", 10)
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return ""
      try {
        return String.fromCodePoint(cp)
      } catch {
        return ""
      }
    })
    .replace(/&([a-zA-Z]{2,12});?/g, (full, name: string) => {
      const mapped = NAMED_HTML_ENTITIES[name.toLowerCase()]
      return mapped !== undefined ? mapped : full
    })
    .replace(/[\x00-\x20]+/g, "")
    .toLowerCase()

const findTagBoundaryQuoteAware = (
  html: string,
  startAfterName: number
): { readonly kind: "gt"; readonly index: number } | { readonly kind: "lt"; readonly index: number } | { readonly kind: "eof" } => {
  let quote: '"' | "'" | null = null
  for (let i = startAfterName; i < html.length; i++) {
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

interface ParsedHtmlAttr {
  readonly name: string
  readonly value: string
}

const parseHtmlTagAttributes = (attrRegion: string): ReadonlyArray<ParsedHtmlAttr> => {
  const attrs: Array<ParsedHtmlAttr> = []
  let i = 0
  const n = attrRegion.length
  while (i < n) {
    while (i < n && /[\s/]/.test(attrRegion[i]!)) i++
    if (i >= n) break
    const nameStart = i
    while (i < n && !/[\s=/>]/.test(attrRegion[i]!)) i++
    const rawName = attrRegion.slice(nameStart, i)
    while (i < n && /\s/.test(attrRegion[i]!)) i++
    let rawValue = ""
    if (i < n && attrRegion[i] === "=") {
      i++
      while (i < n && /\s/.test(attrRegion[i]!)) i++
      if (i < n && (attrRegion[i] === '"' || attrRegion[i] === "'")) {
        const q = attrRegion[i]!
        i++
        const valStart = i
        while (i < n && attrRegion[i] !== q) i++
        rawValue = attrRegion.slice(valStart, i)
        if (i < n && attrRegion[i] === q) i++
      } else {
        const valStart = i
        while (i < n && !/\s/.test(attrRegion[i]!)) i++
        rawValue = attrRegion.slice(valStart, i)
      }
    }
    if (rawName.length > 0) {
      attrs.push({
        name: decodeHtmlEntitiesNormalized(rawName),
        value: decodeHtmlEntitiesNormalized(rawValue)
      })
    }
  }
  return attrs
}

const findMatchingCloseTagEnd = (html: string, fromIdx: number, tagName: string): number => {
  let i = fromIdx
  while (i < html.length) {
    const lt = html.indexOf("<", i)
    if (lt < 0) return html.length
    if (html[lt + 1] === "/") {
      let k = lt + 2
      while (k < html.length && /[A-Za-z0-9-]/.test(html[k]!)) k++
      const closeName = html.slice(lt + 2, k).toLowerCase()
      if (closeName === tagName) {
        const boundary = findTagBoundaryQuoteAware(html, k)
        return boundary.kind === "gt" ? boundary.index + 1 : html.length
      }
    }
    i = lt + 1
  }
  return html.length
}

const BLOCKED_CONTAINER_TAGS = new Set([
  "object",
  "embed",
  "applet",
  "iframe",
  "frame",
  "frameset"
])

const STRUCTURAL_WRAPPER_TAGS = new Set(["html", "head", "body"])

const stripDangerousHtmlTagsPass = (html: string): string => {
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
      const closeComment = html.indexOf("-->", lt + 4)
      i = closeComment < 0 ? html.length : closeComment + 3
      continue
    }

    const nextCh = html[lt + 1]
    if (!nextCh || !/[!/A-Za-z?]/.test(nextCh)) {
      out += "<"
      i = lt + 1
      continue
    }

    if (nextCh === "!" || nextCh === "?") {
      const boundary = findTagBoundaryQuoteAware(html, lt + 2)
      if (boundary.kind === "lt") {
        out += "&lt;" + html.slice(lt + 1, boundary.index)
        i = boundary.index
        continue
      }
      i = boundary.kind === "gt" ? boundary.index + 1 : html.length
      continue
    }

    const isClosing = nextCh === "/"
    const nameStart = isClosing ? lt + 2 : lt + 1
    let nameEnd = nameStart
    while (nameEnd < html.length && /[A-Za-z0-9-]/.test(html[nameEnd]!)) {
      nameEnd++
    }
    const tagName = html.slice(nameStart, nameEnd).toLowerCase()
    if (tagName.length === 0) {
      out += "<"
      i = lt + 1
      continue
    }

    const boundary = findTagBoundaryQuoteAware(html, nameEnd)
    if (boundary.kind === "lt") {
      out += "&lt;" + html.slice(lt + 1, boundary.index)
      i = boundary.index
      continue
    }
    const unclosedAtEof = boundary.kind === "eof"
    const tagEndExclusive = boundary.kind === "gt" ? boundary.index + 1 : html.length
    const attrSlice = html.slice(nameEnd, boundary.kind === "gt" ? boundary.index : html.length)

    if (tagName === "base" || tagName === "link" || STRUCTURAL_WRAPPER_TAGS.has(tagName)) {
      i = tagEndExclusive
      continue
    }

    if (BLOCKED_CONTAINER_TAGS.has(tagName)) {
      i = isClosing
        ? tagEndExclusive
        : unclosedAtEof
          ? html.length
          : findMatchingCloseTagEnd(html, tagEndExclusive, tagName)
      continue
    }

    if (tagName === "meta") {
      if (isClosing || unclosedAtEof) {
        i = tagEndExclusive
        continue
      }
      const attrs = parseHtmlTagAttributes(attrSlice)
      const hasHttpEquiv = attrs.some(
        (a) => a.name === "http-equiv" || a.name.includes("http-equiv")
      )
      if (hasHttpEquiv) {
        i = tagEndExclusive
        continue
      }
    }

    if ((tagName === "script" || tagName === "style") && !isClosing) {
      if (unclosedAtEof) {
        i = html.length
        continue
      }
      const closeRawEnd = findMatchingCloseTagEnd(html, tagEndExclusive, tagName)
      if (tagName === "script") {
        const attrs = parseHtmlTagAttributes(attrSlice)
        const hasExternalSrc = attrs.some((a) => a.name === "src" || a.name === "xlink:href")
        if (hasExternalSrc) {
          i = closeRawEnd
          continue
        }
      }
      out += html.slice(lt, closeRawEnd)
      i = closeRawEnd
      continue
    }

    out += html.slice(lt, tagEndExclusive)
    i = tagEndExclusive
  }
  return out
}

/**
 * Quote-, entity-, EOF-, and comment-aware iterative sanitizer for untrusted MCP App HTML
 * (`C5-10`, `C5-11`, `C5-12`). Runs to a fixed point so nested tag splits (`<ba<base>se>`)
 * cannot reconstruct `<base>`, `<meta http-equiv>`, `<iframe/object/embed>`, or `<script src>`.
 */
export const sanitizeUntrustedMcpAppHtml = (rawHtml: string): string => {
  let current = rawHtml
  for (let pass = 0; pass < 12; pass++) {
    const next = stripDangerousHtmlTagsPass(current)
    if (next === current) {
      return next
    }
    current = next
  }
  return escapeHtml(current)
}

export const buildMcpAppFrameDocument = (panel: RegisteredMcpUiPanel): string => {
  const cspMeta = escapeHtml(buildMcpAppSandboxCsp({ forMeta: true }))
  const safeTitle = escapeHtml(panel.title || `${panel.namespace}/${panel.panelId}`)
  const sanitizedBody = sanitizeUntrustedMcpAppHtml(panel.htmlBody)

  return [
    "<!DOCTYPE html>",
    "<html>",
    "<head>",
    '<meta charset="utf-8" />',
    `<meta http-equiv="Content-Security-Policy" content="${cspMeta}" />`,
    `<meta http-equiv="${MCP_APP_CONNECTION_ALLOWLIST_HEADER}" content="${MCP_APP_ZERO_NETWORK_CONNECTION_ALLOWLIST}" />`,
    `<title>${safeTitle}</title>`,
    `<script>${buildMinimalMcpAppBootstrapScript()}</script>`,
    buildThemedBaseStyleTag({ bodyPadding: "12px" }),
    "</head>",
    `<body>${sanitizedBody}</body>`,
    "</html>"
  ].join("")
}

/**
 * Monochrome Darklit quarantine document (`0` script execution) served whenever a guest
 * renderer has been terminated by `DesktopMcpAppWatchdog`.
 */
export const buildTerminatedMcpAppDocument = (reason?: string | undefined): string => {
  const safeReason = reason ? escapeHtml(reason) : "sandbox"
  return [
    "<!DOCTYPE html>",
    '<html lang="en" data-theme="dark" data-mcp-app-terminated="true">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'" />',
    `<meta http-equiv="${MCP_APP_CONNECTION_ALLOWLIST_HEADER}" content="${MCP_APP_ZERO_NETWORK_CONNECTION_ALLOWLIST}" />`,
    `<title>${MCP_APP_TERMINATED_BANNER_TEXT}</title>`,
    buildThemedBaseStyleTag({ bodyPadding: "12px" }),
    "</head>",
    `<body data-terminated-reason="${safeReason}"><div role="status">${MCP_APP_TERMINATED_BANNER_TEXT}</div></body>`,
    "</html>"
  ].join("")
}

export const parseMcpAppPanelUrl = (
  rawUrl: string
): { readonly namespace: string; readonly panelId: string } | null => {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return null
  }
  if (parsed.protocol !== `${MCP_APP_PROTOCOL}:` || parsed.host !== MCP_APP_HOST) {
    return null
  }
  const parts = parsed.pathname
    .split("/")
    .map((segment) => decodeURIComponent(segment.trim()))
    .filter(Boolean)
  if (parts.length < 2) return null
  if (parts.some((segment) => segment === "." || segment === "..")) return null
  return { namespace: parts[0]!, panelId: parts[1]! }
}

/**
 * Verifies out-of-process renderer separation (`frame.processId !== appPage.processId`)
 * before delivering MCP App bridge initialization (`PLG-04`, `#14931`).
 */
export const verifyMcpAppFrameOutOfProcess = (
  frame: McpAppFrameProcessIdentity | null | undefined,
  appPage: McpAppFrameProcessIdentity | null | undefined
): Effect.Effect<true, McpAppOopViolationError> => {
  const framePid = frame?.processId ?? -1
  const hostPid = appPage?.processId ?? -1
  const frameUrl = frame?.url ?? ""
  if (!isOutOfProcessMcpFrame(frame, appPage)) {
    return Effect.fail(
      new McpAppOopViolationError({
        frameProcessId: framePid,
        appPageProcessId: hostPid,
        frameUrl,
        reason: framePid === hostPid ? "same_renderer_process" : "invalid_process_id",
        message: "Out-of-process MCP frame required."
      })
    )
  }
  return Effect.succeed(true as const)
}

export const assertMcpAppFrameOutOfProcess = (
  frame: McpAppFrameProcessIdentity | null | undefined,
  appPage: McpAppFrameProcessIdentity | null | undefined
): void => {
  const framePid = frame?.processId ?? -1
  const hostPid = appPage?.processId ?? -1
  if (!isOutOfProcessMcpFrame(frame, appPage)) {
    throw new McpAppOopViolationError({
      frameProcessId: framePid,
      appPageProcessId: hostPid,
      frameUrl: frame?.url ?? "",
      reason: framePid === hostPid ? "same_renderer_process" : "invalid_process_id",
      message: "Out-of-process MCP frame required."
    })
  }
}

export class DesktopMcpAppRegistry {
  private readonly panels = new Map<string, RegisteredMcpUiPanel>()
  private readonly quarantined = new Map<string, QuarantinedMcpPanelRecord>()

  private key(namespace: string, panelId: string): string {
    const ns = namespace.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "_")
    const pid = panelId.trim().replace(/[^a-zA-Z0-9._-]/g, "_")
    return `${ns}/${pid}`
  }

  registerPanel(panel: RegisteredMcpUiPanel): string {
    const k = this.key(panel.namespace, panel.panelId)
    const normalizedSurfaces =
      panel.surfaces && panel.surfaces.length > 0
        ? MCP_APP_DISPLAY_MODES.filter(
            (mode) => mode === "inline" || panel.surfaces!.includes(mode)
          )
        : MCP_APP_DISPLAY_MODES
    const normalizedDefaultMode =
      panel.defaultDisplayMode && isMcpAppDisplayMode(panel.defaultDisplayMode)
        ? panel.defaultDisplayMode
        : "inline"
    this.panels.set(k, {
      ...panel,
      surfaces: normalizedSurfaces,
      defaultDisplayMode: normalizedDefaultMode
    })
    this.quarantined.delete(k)
    return `${MCP_APP_PROTOCOL}://${MCP_APP_HOST}/${k}`
  }

  registerInlineHtml(input: {
    readonly namespace?: string | undefined
    readonly panelId?: string | undefined
    readonly title?: string | undefined
    readonly htmlBody: string
    readonly resourceUri?: string | undefined
    readonly surfaces?: ReadonlyArray<McpAppDisplayMode> | undefined
    readonly defaultDisplayMode?: McpAppDisplayMode | undefined
  }): {
    readonly url: string
    readonly namespace: string
    readonly panelId: string
  } {
    const rawNs = (input.namespace?.trim() || "inline").toLowerCase().replace(/[^a-z0-9._-]/g, "_")
    const namespace = rawNs || "inline"
    const rawId = input.panelId?.trim().replace(/[^a-zA-Z0-9._-]/g, "_")
    const panelId = rawId && rawId.length > 0 ? rawId : `panel_${randomBytes(8).toString("hex")}`
    const url = this.registerPanel({
      namespace,
      panelId,
      title: input.title?.trim() || `${namespace}/${panelId}`,
      htmlBody: input.htmlBody,
      ...(input.resourceUri ? { resourceUri: input.resourceUri } : {}),
      ...(input.surfaces ? { surfaces: input.surfaces } : {}),
      ...(input.defaultDisplayMode ? { defaultDisplayMode: input.defaultDisplayMode } : {})
    })
    return { url, namespace, panelId }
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

  quarantinePanel(
    namespace: string,
    panelId: string,
    reason: string,
    nowMs = Date.now()
  ): QuarantinedMcpPanelRecord {
    const k = this.key(namespace, panelId)
    const record: QuarantinedMcpPanelRecord = {
      key: k,
      frameUrl: `${MCP_APP_PROTOCOL}://${MCP_APP_HOST}/${k}`,
      reason,
      quarantinedAtMs: nowMs
    }
    this.quarantined.set(k, record)
    return record
  }

  private resolveSyntheticQuarantineKey(frameUrl: string): string | null {
    const trimmed = frameUrl.trim()
    if (trimmed.startsWith("ui://")) {
      return `ui/${trimmed.slice("ui://".length).replace(/[^a-zA-Z0-9._-]/g, "_")}`
    }
    try {
      const u = new URL(trimmed)
      if (u.protocol === `${ARTIFACT_PROTOCOL}:` && u.host === ARTIFACT_HOST) {
        const artifactId = decodeURIComponent(u.pathname.replace(/^\/+/, "").replace(/\/+$/, ""))
          .trim()
          .replace(/[^a-zA-Z0-9._-]/g, "_")
        if (artifactId) return `artifact/${artifactId}`
      }
    } catch {
      // ignore invalid URL
    }
    return null
  }

  quarantineByUrl(
    frameUrl: string,
    reason: string,
    nowMs = Date.now()
  ): QuarantinedMcpPanelRecord | null {
    const parsed = parseMcpAppPanelUrl(frameUrl)
    if (parsed) {
      return this.quarantinePanel(parsed.namespace, parsed.panelId, reason, nowMs)
    }
    const syntheticKey = this.resolveSyntheticQuarantineKey(frameUrl)
    if (!syntheticKey) return null
    const record: QuarantinedMcpPanelRecord = {
      key: syntheticKey,
      frameUrl: frameUrl.trim(),
      reason,
      quarantinedAtMs: nowMs
    }
    this.quarantined.set(syntheticKey, record)
    return record
  }

  getQuarantineRecord(namespace: string, panelId: string): QuarantinedMcpPanelRecord | null {
    return this.quarantined.get(this.key(namespace, panelId)) ?? null
  }

  isPanelQuarantined(namespace: string, panelId: string): boolean {
    return this.quarantined.has(this.key(namespace, panelId))
  }

  isUrlQuarantined(frameUrl: string): boolean {
    const parsed = parseMcpAppPanelUrl(frameUrl)
    if (parsed) {
      return this.isPanelQuarantined(parsed.namespace, parsed.panelId)
    }
    const syntheticKey = this.resolveSyntheticQuarantineKey(frameUrl)
    if (!syntheticKey) return false
    return this.quarantined.has(syntheticKey)
  }

  listQuarantinedPanels(): ReadonlyArray<QuarantinedMcpPanelRecord> {
    return Array.from(this.quarantined.values())
  }

  /**
   * Gates `ui/initialize` bridge delivery strictly behind `frame.processId !== appPage.processId`
   * and panel quarantine verification across all 4 `SEP-1865` presentation surfaces.
   */
  initializeBridgeForFrame(input: {
    readonly frame: McpAppFrameProcessIdentity | null | undefined
    readonly appPage: McpAppFrameProcessIdentity | null | undefined
    readonly requestId: string | number
    readonly displayMode?: McpAppDisplayMode | undefined
  }): McpAppBridgeInitOutcome {
    const frameUrl = input.frame?.url?.trim() ?? ""
    if (frameUrl.length > 0 && this.isUrlQuarantined(frameUrl)) {
      return {
        ok: false,
        error: new McpAppOopViolationError({
          frameProcessId: input.frame?.processId ?? -1,
          appPageProcessId: input.appPage?.processId ?? -1,
          frameUrl,
          reason: "panel_quarantined",
          message: "MCP panel quarantined."
        })
      }
    }

    if (!isOutOfProcessMcpFrame(input.frame, input.appPage)) {
      const framePid = input.frame?.processId ?? -1
      const hostPid = input.appPage?.processId ?? -1
      return {
        ok: false,
        error: new McpAppOopViolationError({
          frameProcessId: framePid,
          appPageProcessId: hostPid,
          frameUrl,
          reason: framePid === hostPid ? "same_renderer_process" : "invalid_process_id",
          message: "Out-of-process MCP frame required."
        })
      }
    }

    const validMcpScheme =
      frameUrl.startsWith(`${MCP_APP_PROTOCOL}://${MCP_APP_HOST}/`) || frameUrl.startsWith("ui://")
    if (!validMcpScheme) {
      return {
        ok: false,
        error: new McpAppOopViolationError({
          frameProcessId: input.frame!.processId,
          appPageProcessId: input.appPage!.processId,
          frameUrl,
          reason: "untrusted_frame_url",
          message: "Untrusted MCP frame origin."
        })
      }
    }

    const parsed = parseMcpAppPanelUrl(frameUrl)
    const registered = parsed ? this.getPanel(parsed.namespace, parsed.panelId) : null
    const availableDisplayModes: ReadonlyArray<McpAppDisplayMode> =
      registered?.surfaces && registered.surfaces.length > 0
        ? registered.surfaces
        : MCP_APP_DISPLAY_MODES
    const requestedMode = input.displayMode ?? registered?.defaultDisplayMode ?? "inline"
    const displayMode: McpAppDisplayMode = availableDisplayModes.includes(requestedMode)
      ? requestedMode
      : "inline"

    const response = buildMcpAppInitializeResponse(input.requestId, {
      hostName: "openagents-desktop",
      displayMode,
      availableDisplayModes
    })
    return {
      ok: true,
      response,
      serialized: JSON.stringify(response),
      displayMode,
      availableDisplayModes
    }
  }

  /**
   * Host-side receiver gating untrusted `postMessage` frames coming from `oa-mcp-app://` iframes
   * (accepting `"oa-mcp-app://panel"` or sandboxed opaque `"null"` when `verifiedFrameSource === true`),
   * plus rejecting quarantined or in-process frames when process identities are supplied.
   */
  receivePostMessage(
    origin: string,
    rawData: unknown,
    options?: {
      readonly verifiedFrameSource?: boolean | undefined
      readonly frame?: McpAppFrameProcessIdentity | undefined
      readonly appPage?: McpAppFrameProcessIdentity | undefined
    }
  ): McpAppPostMessageValidation {
    const validOrigin =
      origin === `${MCP_APP_PROTOCOL}://${MCP_APP_HOST}` ||
      (origin === "null" && options?.verifiedFrameSource === true)
    if (!validOrigin) {
      return { ok: false, reason: "schema_validation_failed", byteLength: 0 }
    }
    if (options?.frame?.url && this.isUrlQuarantined(options.frame.url)) {
      return { ok: false, reason: "schema_validation_failed", byteLength: 0 }
    }
    if (
      options?.frame !== undefined &&
      options?.appPage !== undefined &&
      !isOutOfProcessMcpFrame(options.frame, options.appPage)
    ) {
      return { ok: false, reason: "schema_validation_failed", byteLength: 0 }
    }
    return validateMcpAppPostMessage(rawData)
  }

  clear(): void {
    this.panels.clear()
    this.quarantined.clear()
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
  const parsed = parseMcpAppPanelUrl(requestUrl)
  if (!parsed) {
    let validScheme = false
    try {
      const u = new URL(requestUrl)
      validScheme = u.protocol === `${MCP_APP_PROTOCOL}:` && u.host === MCP_APP_HOST
    } catch {
      return new Response("Bad MCP App URL", { status: 400 })
    }
    return new Response(validScheme ? "Missing MCP namespace/panelId" : "Not found", {
      status: 404
    })
  }

  const quarantine = registry.getQuarantineRecord(parsed.namespace, parsed.panelId)
  if (quarantine) {
    return new Response(buildTerminatedMcpAppDocument(quarantine.reason), {
      status: 200,
      headers: new Headers({
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
        [MCP_APP_CONNECTION_ALLOWLIST_HEADER]: MCP_APP_ZERO_NETWORK_CONNECTION_ALLOWLIST,
        "Referrer-Policy": MCP_APP_REFERRER_POLICY,
        "X-Content-Type-Options": "nosniff",
        "X-MCP-App-Terminated": "1",
        "Cache-Control": "no-store"
      })
    })
  }

  const panel = registry.getPanel(parsed.namespace, parsed.panelId)
  if (!panel) {
    return new Response("MCP UI panel not found", { status: 404 })
  }

  const html = buildMcpAppFrameDocument(panel)
  return new Response(html, {
    status: 200,
    headers: new Headers({
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": buildMcpAppSandboxCsp({ forMeta: false }),
      [MCP_APP_CONNECTION_ALLOWLIST_HEADER]: MCP_APP_ZERO_NETWORK_CONNECTION_ALLOWLIST,
      "Referrer-Policy": MCP_APP_REFERRER_POLICY,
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
  const protocol = (electronNs as Partial<typeof import("electron")>).protocol
  if (!protocol || protocol.isProtocolHandled(MCP_APP_PROTOCOL)) return
  protocol.handle(MCP_APP_PROTOCOL, (request) => serveMcpAppProtocolRequest(request.url, registry))
}
