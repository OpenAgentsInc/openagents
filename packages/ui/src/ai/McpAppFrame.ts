import { uiFetch } from "../dom/httpTransport.ts"
import { Command, Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  buildMcpAppInitializeResponse,
  buildMcpAppToolResultNotification,
  detectCredentialInputHtml,
  isMcpAppDisplayMode,
  isSecretInputTaintMessage,
  MCP_APP_DISPLAY_MODES,
  MCP_APP_REFERRER_POLICY,
  MCP_APP_SANDBOX_ATTR,
  McpAppCspConfigSchema,
  McpAppDisplayModeSchema,
  parseMcpAppBridgeMessage,
  prepareSandboxedMcpAppHtml,
  resolveBuiltInMcpAppHtml,
  shouldEnforceZeroNetworkMcpApp,
  type McpAppDisplayMode
} from "@openagentsinc/shared/mcp-apps.ts"
import { Button } from "../Button.ts"
import { Icon } from "../Icon.ts"
import { RingGlyph } from "../RingGlyph.ts"
import { Card } from "../Surface.ts"

/**
 * Pure monochrome `@effect/ui` sandboxed host frame for 4-surface `SEP-1865` MCP Apps
 * (`io.modelcontextprotocol/ui`, `text/html;profile=mcp-app`).
 *
 * Security & interaction invariants:
 *  - Supports all 4 presentation surfaces (`inline`, `panel`, `sidebar`, `fullscreen`).
 *  - Renders guest HTML strictly inside `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">`
 *    (NEVER grants `allow-same-origin` or `allow-top-navigation`).
 *  - Enforces 3-layer zero-network CSP (`connect-src 'none'` + `Connection-Allowlist: ()`) by default
 *    on all plugin `ui://` and `oa-mcp-app://` frames while preserving explicit legacy `csp` compatibility.
 *  - Filters `window` `message` events strictly to `event.source === iframe.contentWindow`.
 *  - Gates guest `tools/call` invocations behind an inline monochrome confirmation prompt.
 *  - Renders a clean monochrome `"App terminated"` quarantine state when terminated by the OS watchdog.
 */

const MCP_APP_MIN_HEIGHT = 120
const MCP_APP_MAX_HEIGHT = 640
const MCP_APP_DEFAULT_HEIGHT = 220
const MCP_APP_PANEL_MIN_HEIGHT = 320

const clampAppHeight = (raw: number): number =>
  Math.max(MCP_APP_MIN_HEIGHT, Math.min(MCP_APP_MAX_HEIGHT, Math.round(raw)))

export {
  detectCredentialInputHtml,
  isSecretInputTaintMessage,
  MCP_APP_DISPLAY_MODES,
  McpAppDisplayModeSchema,
  type McpAppDisplayMode
}

export const PendingMcpAppToolCall = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  name: Schema.String,
  argumentsJson: Schema.String
})
export type PendingMcpAppToolCall = typeof PendingMcpAppToolCall.Type

export const McpAppFrameProps = Schema.Struct({
  title: Schema.String,
  serverName: Schema.optional(Schema.String),
  resourceUri: Schema.optional(Schema.String),
  fetchUrl: Schema.optional(Schema.String),
  html: Schema.optional(Schema.String),
  csp: Schema.optional(McpAppCspConfigSchema),
  zeroNetwork: Schema.optional(Schema.Boolean),
  surfaces: Schema.optional(Schema.Array(McpAppDisplayModeSchema)),
  initialDisplayMode: Schema.optional(McpAppDisplayModeSchema),
  terminated: Schema.optional(Schema.Boolean),
  terminatedReason: Schema.optional(Schema.String),
  toolResultJson: Schema.optional(Schema.String),
  prefersBorder: Schema.optional(Schema.Boolean),
  initialHeight: Schema.optional(Schema.Number),
  confirmToolCalls: Schema.optional(Schema.Boolean),
  emitDisplayModeEvents: Schema.optional(Schema.Boolean),
  showHeader: Schema.optional(Schema.Boolean),
  allowShare: Schema.optional(Schema.Boolean),
  shareTainted: Schema.optional(Schema.Boolean),
  testId: Schema.optional(Schema.String)
})

export type McpAppFrameProps = typeof McpAppFrameProps.Type

export const McpAppFrameModel = Schema.Struct({
  height: Schema.Number,
  initialized: Schema.Boolean,
  displayMode: McpAppDisplayModeSchema,
  closed: Schema.Boolean,
  terminatedByWatchdog: Schema.Boolean,
  terminatedReason: Schema.NullOr(Schema.String),
  pendingToolCall: Schema.NullOr(PendingMcpAppToolCall),
  loadedHtml: Schema.NullOr(Schema.String),
  registeredOopUrl: Schema.optional(Schema.NullOr(Schema.String)),
  desktopOopPending: Schema.optional(Schema.Boolean),
  loadState: Schema.Literals(["idle", "loading", "loaded", "failed"]),
  lastNotice: Schema.NullOr(Schema.String),
  shareTainted: Schema.Boolean,
  sharedCount: Schema.Number
})
export type McpAppFrameModel = typeof McpAppFrameModel.Type

export const McpAppFrameMessage = UiSchema.TaggedEnum({
  InitializedBridge: {},
  ChangedAppHeight: { height: Schema.Number },
  RequestedDisplayMode: { mode: McpAppDisplayModeSchema },
  SelectedDisplayMode: { mode: McpAppDisplayModeSchema },
  ClickedToggleFullscreen: {},
  ClickedExitFullscreen: {},
  ClickedCloseApp: {},
  ClickedReopenApp: {},
  DetectedSecretInputTaint: {},
  ClickedShareApp: {},
  TerminatedByWatchdog: {
    reason: Schema.optional(Schema.NullOr(Schema.String))
  },
  ReceivedToolCallRequest: {
    id: Schema.optional(Schema.NullOr(Schema.String)),
    name: Schema.String,
    argumentsJson: Schema.String
  },
  ClickedAllowToolCall: {},
  ClickedDeclineToolCall: {},
  ReceivedOpenLinkRequest: { url: Schema.String },
  ReceivedAppMessage: { text: Schema.String },
  SettledFetchAppHtml: {
    ok: Schema.Boolean,
    html: Schema.NullOr(Schema.String)
  },
  SettledDesktopOopRegistration: {
    ok: Schema.Boolean,
    url: Schema.NullOr(Schema.String)
  }
})
export type McpAppFrameMessage = typeof McpAppFrameMessage.Type

export const McpAppFrameEvents = UiSchema.TaggedEnum({
  RequestedToolCall: { name: Schema.String, argumentsJson: Schema.String },
  RequestedOpenLink: { url: Schema.String },
  SentAppMessage: { text: Schema.String },
  ChangedDisplayMode: { mode: McpAppDisplayModeSchema }
})

export type McpAppFrameEvents = typeof McpAppFrameEvents.Type

const isSafeSameOriginFetchUrl = (url: string | undefined): url is string =>
  typeof url === "string" && url.startsWith("/api/") && !url.startsWith("//")

const resolveAllowedSurfaces = (
  declared: ReadonlyArray<McpAppDisplayMode> | undefined
): ReadonlyArray<McpAppDisplayMode> => {
  if (!declared || declared.length === 0) {
    return MCP_APP_DISPLAY_MODES
  }
  const set = new Set<McpAppDisplayMode>(["inline", ...declared])
  return MCP_APP_DISPLAY_MODES.filter((mode) => set.has(mode))
}

const isModeAllowed = (
  mode: McpAppDisplayMode,
  declared: ReadonlyArray<McpAppDisplayMode> | undefined
): boolean => resolveAllowedSurfaces(declared).includes(mode)

const FetchMcpAppResourceCommand = Command.make(
  "openagents/FetchMcpAppResource",
  { args: { fetchUrl: Schema.String }, mode: "switch" },
  ({ fetchUrl }) =>
    Effect.tryPromise({
      try: async () => {
        if (!isSafeSameOriginFetchUrl(fetchUrl)) {
          return McpAppFrameMessage.SettledFetchAppHtml({ ok: false, html: null })
        }
        const res = await uiFetch(fetchUrl, {
          method: "GET",
          headers: { accept: "application/json" }
        })
        if (!res.ok) {
          return McpAppFrameMessage.SettledFetchAppHtml({ ok: false, html: null })
        }
        const data = (await res.json()) as { html?: unknown } | null
        const html = typeof data?.html === "string" && data.html.trim().length > 0 ? data.html : null
        return McpAppFrameMessage.SettledFetchAppHtml({ ok: html !== null, html })
      },
      catch: () => McpAppFrameMessage.SettledFetchAppHtml({ ok: false, html: null })
    }).pipe(Effect.catch((fallback) => Effect.succeed(fallback)))
)

const JsonUnknownSchema = Schema.fromJsonString(Schema.Unknown)
const decodeJsonUnknownOption = Schema.decodeUnknownOption(JsonUnknownSchema)

const formatToolArgumentsPreview = (rawJson: string): string => {
  const decoded = decodeJsonUnknownOption(rawJson)
  return decoded._tag === "Some" ? JSON.stringify(decoded.value, null, 2) : rawJson
}

export const resolveOaMcpAppProtocolSrc = (resourceUri: string | undefined): string | null => {
  if (!resourceUri) return null
  const trimmed = resourceUri.trim()
  if (!trimmed.toLowerCase().startsWith("oa-mcp-app://")) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== "oa-mcp-app:" || parsed.host !== "panel") return null
  const segments = parsed.pathname
    .split("/")
    .map((part) => decodeURIComponent(part.trim()))
    .filter(Boolean)
  if (segments.length < 2) return null
  if (segments.some((part) => part === "." || part === "..")) return null
  return parsed.toString()
}

const decodeGuestAttrNormalized = (raw: string): string =>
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
    .replace(/&(?:quot|apos|amp|lt|gt|colon|tab|newline|nbsp);?/gi, " ")
    .replace(/[\x00-\x20]+/g, "")
    .toLowerCase()

const findGuestTagBoundary = (
  html: string,
  startIdx: number
): { readonly kind: "gt"; readonly index: number } | { readonly kind: "lt"; readonly index: number } | { readonly kind: "eof" } => {
  let quote: '"' | "'" | null = null
  for (let i = startIdx; i < html.length; i++) {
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

const findRawCloseTagEnd = (html: string, fromIdx: number, tagName: string): number => {
  let i = fromIdx
  while (i < html.length) {
    const lt = html.indexOf("<", i)
    if (lt < 0) return html.length
    if (html[lt + 1] === "/") {
      let k = lt + 2
      while (k < html.length && /[A-Za-z0-9-]/.test(html[k]!)) k++
      if (html.slice(lt + 2, k).toLowerCase() === tagName) {
        const b = findGuestTagBoundary(html, k)
        return b.kind === "gt" ? b.index + 1 : html.length
      }
    }
    i = lt + 1
  }
  return html.length
}

const tagContainsHttpEquivAttr = (attrRegion: string): boolean => {
  let i = 0
  const n = attrRegion.length
  while (i < n) {
    while (i < n && /[\s/]/.test(attrRegion[i]!)) i++
    if (i >= n) break
    const nameStart = i
    while (i < n && !/[\s=/>]/.test(attrRegion[i]!)) i++
    const normName = decodeGuestAttrNormalized(attrRegion.slice(nameStart, i))
    if (normName === "http-equiv" || normName.includes("http-equiv")) return true
    while (i < n && /\s/.test(attrRegion[i]!)) i++
    if (i < n && attrRegion[i] === "=") {
      i++
      while (i < n && /\s/.test(attrRegion[i]!)) i++
      if (i < n && (attrRegion[i] === '"' || attrRegion[i] === "'")) {
        const q = attrRegion[i]!
        i++
        while (i < n && attrRegion[i] !== q) i++
        if (i < n && attrRegion[i] === q) i++
      } else {
        while (i < n && !/\s/.test(attrRegion[i]!)) i++
      }
    }
  }
  return false
}

const scrubGuestPolicyBypassPass = (html: string): string => {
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
      const endComment = html.indexOf("-->", lt + 4)
      i = endComment < 0 ? html.length : endComment + 3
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
    while (nameEnd < html.length && /[A-Za-z0-9-]/.test(html[nameEnd]!)) nameEnd++
    const tagName = html.slice(nameStart, nameEnd).toLowerCase()
    const boundary = findGuestTagBoundary(html, nameEnd)
    if (boundary.kind === "lt") {
      out += "&lt;" + html.slice(lt + 1, boundary.index)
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
        tagContainsHttpEquivAttr(html.slice(nameEnd, boundary.index))
      ) {
        i = endExclusive
        continue
      }
    }
    if ((tagName === "script" || tagName === "style") && !isClosing && boundary.kind === "gt") {
      const closeRawEnd = findRawCloseTagEnd(html, endExclusive, tagName)
      out += html.slice(lt, closeRawEnd)
      i = closeRawEnd
      continue
    }
    out += html.slice(lt, endExclusive)
    i = endExclusive
  }
  return out
}

const preSanitizeGuestSrcdocHtml = (rawHtml: string): string => {
  let cur = rawHtml
  for (let pass = 0; pass < 12; pass++) {
    const next = scrubGuestPolicyBypassPass(cur)
    if (next === cur) return next
    cur = next
  }
  return cur.replace(/</g, "&lt;")
}

export interface DesktopInlineMcpAppRegisterParams {
  readonly namespace?: string | undefined
  readonly panelId?: string | undefined
  readonly title?: string | undefined
  readonly html?: string | undefined
  readonly htmlBody?: string | undefined
  readonly resourceUri?: string | undefined
  readonly surfaces?: ReadonlyArray<McpAppDisplayMode> | undefined
  readonly defaultDisplayMode?: McpAppDisplayMode | undefined
}

export interface DesktopInlineMcpAppRegisterResult {
  readonly ok: boolean
  readonly url?: string | undefined
  readonly frameUrl?: string | undefined
  readonly error?: string | undefined
  readonly reason?: string | undefined
}

export interface DesktopMcpBridgeGlobal {
  readonly initMcpAppBridge?: (params: {
    readonly requestId: string | number
    readonly frameUrl?: string | undefined
    readonly displayMode?: McpAppDisplayMode | undefined
  }) => Promise<{
    readonly ok: boolean
    readonly serialized?: string | undefined
    readonly reason?: string | undefined
  }>
  readonly registerInlineMcpAppHtml?: (
    params: DesktopInlineMcpAppRegisterParams
  ) => Promise<DesktopInlineMcpAppRegisterResult>
  readonly onMcpAppTerminated?: (
    listener: (record: {
      readonly appId?: string | undefined
      readonly frameUrl?: string | undefined
      readonly reason?: string | undefined
    }) => void
  ) => () => void
}

export interface HostMcpAppWindowEnvLike {
  readonly addEventListener: (
    type: "message",
    listener: (event: MessageEvent) => void
  ) => void
  readonly removeEventListener: (
    type: "message",
    listener: (event: MessageEvent) => void
  ) => void
  readonly OpenAgentsDesktop?: DesktopMcpBridgeGlobal | undefined
}

const getDefaultHostWindowEnv = (): HostMcpAppWindowEnvLike | null =>
  typeof window === "undefined" ? null : (window as unknown as HostMcpAppWindowEnvLike)

const getDesktopInlineRegistrar = ():
  | NonNullable<DesktopMcpBridgeGlobal["registerInlineMcpAppHtml"]>
  | null => {
  const fromGlobal = (globalThis as { readonly OpenAgentsDesktop?: DesktopMcpBridgeGlobal })
    .OpenAgentsDesktop
  if (typeof fromGlobal?.registerInlineMcpAppHtml === "function") {
    return fromGlobal.registerInlineMcpAppHtml.bind(fromGlobal)
  }
  const winBridge = getDefaultHostWindowEnv()?.OpenAgentsDesktop
  if (typeof winBridge?.registerInlineMcpAppHtml === "function") {
    return winBridge.registerInlineMcpAppHtml.bind(winBridge)
  }
  return null
}

const sanitizeMcpSlug = (raw: string | undefined, fallback: string): string => {
  if (!raw) return fallback
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
  return cleaned.length > 0 ? cleaned : fallback
}

const deriveInlineOopIdentity = (props: {
  readonly serverName?: string | undefined
  readonly resourceUri?: string | undefined
}): { readonly namespace: string; readonly panelId?: string | undefined } => {
  const uri = props.resourceUri?.trim() ?? ""
  if (uri.toLowerCase().startsWith("ui://")) {
    const rest = uri.slice(5)
    const parts = rest
      .split("/")
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && p !== "." && p !== "..")
    if (parts.length >= 2) {
      return {
        namespace: sanitizeMcpSlug(parts[0], "inline"),
        panelId: sanitizeMcpSlug(parts.slice(1).join("-"), "panel")
      }
    }
    if (parts.length === 1) {
      return { namespace: sanitizeMcpSlug(parts[0], "inline") }
    }
  }
  return {
    namespace: sanitizeMcpSlug(props.serverName, "inline")
  }
}

const prepareInlineHtmlForHost = (
  rawHtml: string,
  props: McpAppFrameProps,
  isBuiltInHtml: boolean
): string => {
  const enforceZeroNetwork = shouldEnforceZeroNetworkMcpApp(
    {
      resourceUri: props.resourceUri,
      csp: props.csp,
      zeroNetwork: props.zeroNetwork
    },
    { allowTrustedBuiltInNetwork: isBuiltInHtml }
  )
  return prepareSandboxedMcpAppHtml(preSanitizeGuestSrcdocHtml(rawHtml), props.csp, {
    zeroNetwork: enforceZeroNetwork
  })
}

const RegisterDesktopInlineMcpAppCommand = Command.make(
  "openagents/RegisterDesktopInlineMcpApp",
  {
    args: {
      namespace: Schema.String,
      panelId: Schema.optional(Schema.String),
      title: Schema.String,
      html: Schema.String,
      resourceUri: Schema.optional(Schema.String),
      surfaces: Schema.optional(Schema.Array(McpAppDisplayModeSchema)),
      defaultDisplayMode: McpAppDisplayModeSchema
    },
    mode: "switch"
  },
  (args) =>
    Effect.tryPromise({
      try: async () => {
        const registrar = getDesktopInlineRegistrar()
        if (!registrar) {
          return McpAppFrameMessage.SettledDesktopOopRegistration({ ok: false, url: null })
        }
        const res = await registrar({
          namespace: args.namespace,
          ...(args.panelId !== undefined ? { panelId: args.panelId } : {}),
          title: args.title,
          html: args.html,
          htmlBody: args.html,
          ...(args.resourceUri !== undefined ? { resourceUri: args.resourceUri } : {}),
          ...(args.surfaces !== undefined ? { surfaces: args.surfaces } : {}),
          defaultDisplayMode: args.defaultDisplayMode
        })
        const validUrl = res.ok ? resolveOaMcpAppProtocolSrc(res.url ?? res.frameUrl) : null
        return McpAppFrameMessage.SettledDesktopOopRegistration({
          ok: validUrl !== null,
          url: validUrl
        })
      },
      catch: () => McpAppFrameMessage.SettledDesktopOopRegistration({ ok: false, url: null })
    }).pipe(Effect.catch((fallback) => Effect.succeed(fallback)))
)

const matchesTerminatedTarget = (
  resourceUri: string | undefined,
  record: { readonly appId?: string | undefined; readonly frameUrl?: string | undefined }
): boolean => {
  if (!resourceUri) return true
  const target = resourceUri.trim().toLowerCase()
  const recUrl = record.frameUrl?.trim().toLowerCase() ?? ""
  if (recUrl.length > 0 && recUrl === target) return true
  const recAppId = record.appId?.trim().toLowerCase() ?? ""
  if (recAppId.length > 0 && target.endsWith(`/${recAppId}`)) return true
  if (recAppId.length > 0 && target === `ui://${recAppId}`) return true
  return recUrl.length === 0 && recAppId.length === 0
}

export const attachHostMcpAppBridgeSession = (params: {
  readonly win: HostMcpAppWindowEnvLike | null
  readonly getContentWindow: () => {
    readonly postMessage: (message: unknown, targetOrigin: string) => void
  } | null
  readonly args: {
    readonly resourceUri?: string | undefined
    readonly toolResultJson?: string | undefined
    readonly displayMode: McpAppDisplayMode
    readonly surfaces?: ReadonlyArray<McpAppDisplayMode> | undefined
  }
  readonly enqueue: (next: typeof McpAppFrameMessage.Type) => void
}): (() => void) | null => {
  const { win, getContentWindow, args, enqueue } = params
  if (!win) return null
  const desktopBridge =
    win.OpenAgentsDesktop && typeof win.OpenAgentsDesktop === "object"
      ? win.OpenAgentsDesktop
      : null
  const unsubscribeTerminated =
    typeof desktopBridge?.onMcpAppTerminated === "function"
      ? desktopBridge.onMcpAppTerminated((record) => {
          if (matchesTerminatedTarget(args.resourceUri, record)) {
            enqueue(
              McpAppFrameMessage.TerminatedByWatchdog({
                reason: record.reason ?? "watchdog_terminated"
              })
            )
          }
        })
      : null
  const deliverToolResultIfPresent = () => {
    const contentWin = getContentWindow()
    if (!args.toolResultJson || !contentWin) return
    const parsedToolResult = decodeJsonUnknownOption(args.toolResultJson)
    if (parsedToolResult._tag === "Some") {
      const notif = buildMcpAppToolResultNotification(parsedToolResult.value)
      contentWin.postMessage(JSON.stringify(notif), "*")
    }
  }

  const handleMessage = (event: MessageEvent) => {
    const contentWin = getContentWindow()
    if (!contentWin || (event.source as unknown) !== contentWin) return
    if (isSecretInputTaintMessage(event.data)) {
      enqueue(McpAppFrameMessage.DetectedSecretInputTaint())
      return
    }
    const msg = parseMcpAppBridgeMessage(event.data)
    if (!msg) return

    if (msg.method === "ui/initialize" && msg.id !== undefined) {
      const reqId = msg.id
      const allowedSurfaces = resolveAllowedSurfaces(args.surfaces)
      if (typeof desktopBridge?.initMcpAppBridge === "function") {
        void desktopBridge
          .initMcpAppBridge({
            requestId: reqId,
            ...(args.resourceUri !== undefined ? { frameUrl: args.resourceUri } : {}),
            displayMode: args.displayMode
          })
          .then(
            (verdict) => {
              if (!verdict.ok) {
                enqueue(
                  McpAppFrameMessage.TerminatedByWatchdog({
                    reason: verdict.reason ?? "oop_violation"
                  })
                )
                return
              }
              const targetWin = getContentWindow()
              if (!targetWin) return
              const fallbackResp = buildMcpAppInitializeResponse(reqId, {
                displayMode: args.displayMode,
                availableDisplayModes: allowedSurfaces
              })
              targetWin.postMessage(verdict.serialized ?? JSON.stringify(fallbackResp), "*")
              deliverToolResultIfPresent()
              enqueue(McpAppFrameMessage.InitializedBridge())
            },
            () => {
              enqueue(
                McpAppFrameMessage.TerminatedByWatchdog({
                  reason: "bridge_init_failed"
                })
              )
            }
          )
        return
      }

      const initResp = buildMcpAppInitializeResponse(reqId, {
        displayMode: args.displayMode,
        availableDisplayModes: allowedSurfaces
      })
      contentWin.postMessage(JSON.stringify(initResp), "*")
      deliverToolResultIfPresent()
      enqueue(McpAppFrameMessage.InitializedBridge())
      return
    }

    if (msg.method === "ui/size-changed") {
      const rawHeight = msg.params?.["height"]
      if (typeof rawHeight === "number" && Number.isFinite(rawHeight)) {
        enqueue(McpAppFrameMessage.ChangedAppHeight({ height: clampAppHeight(rawHeight) }))
      }
      return
    }

    if (msg.method === "ui/request-display-mode") {
      const rawMode = msg.params?.["mode"]
      if (isMcpAppDisplayMode(rawMode) && isModeAllowed(rawMode, args.surfaces)) {
        enqueue(McpAppFrameMessage.RequestedDisplayMode({ mode: rawMode }))
      }
      return
    }

    if (msg.method === "ui/request-teardown") {
      enqueue(McpAppFrameMessage.ClickedCloseApp())
      return
    }

    if (msg.method === "tools/call") {
      const name = typeof msg.params?.["name"] === "string" ? msg.params["name"] : ""
      if (name.length > 0) {
        enqueue(
          McpAppFrameMessage.ReceivedToolCallRequest({
            id: msg.id !== undefined ? String(msg.id) : null,
            name,
            argumentsJson: JSON.stringify(msg.params?.["arguments"] ?? {})
          })
        )
      }
      return
    }

    if (msg.method === "ui/open-link") {
      const url = typeof msg.params?.["url"] === "string" ? msg.params["url"] : ""
      if (url.startsWith("https://")) {
        enqueue(McpAppFrameMessage.ReceivedOpenLinkRequest({ url }))
      }
      return
    }

    if (msg.method === "ui/message") {
      const text = typeof msg.params?.["text"] === "string" ? msg.params["text"] : ""
      if (text.length > 0) {
        enqueue(McpAppFrameMessage.ReceivedAppMessage({ text }))
      }
    }
  }

  win.addEventListener("message", handleMessage)
  return () => {
    win.removeEventListener("message", handleMessage)
    unsubscribeTerminated?.()
  }
}

const HostMcpAppBridge = Mount.makeStream(
  "HostMcpAppBridge",
  {
    args: {
      resourceUri: Schema.optional(Schema.String),
      toolResultJson: Schema.optional(Schema.String),
      displayMode: McpAppDisplayModeSchema,
      surfaces: Schema.optional(Schema.Array(McpAppDisplayModeSchema))
    }
  },
  (node: HTMLIFrameElement, args) =>
    Stream.callback<typeof McpAppFrameMessage.Type>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          attachHostMcpAppBridgeSession({
            win: getDefaultHostWindowEnv(),
            getContentWindow: () => node.contentWindow,
            args,
            enqueue: (next) => {
              Queue.offerUnsafe(queue, next)
            }
          })
        ),
        (cleanup) =>
          Effect.sync(() => {
            cleanup?.()
          })
      )
    )
)

const resolveInitialHtml = (props: McpAppFrameProps): string | null => {
  if (props.html !== undefined && props.html.trim().length > 0) {
    return props.html
  }
  return resolveBuiltInMcpAppHtml(props.resourceUri)
}

export const McpAppFrame = Html.component({
  name: "McpAppFrame",
  props: McpAppFrameProps,
  model: McpAppFrameModel,
  message: McpAppFrameMessage,
  events: McpAppFrameEvents,
  restore: false
}).make({
  init: ($) => {
    const immediateHtml = resolveInitialHtml($.props)
    const isBuiltInImmediate =
      ($.props.html === undefined || $.props.html.trim().length === 0) && immediateHtml !== null
    const shouldRegisterDesktopOop =
      immediateHtml !== null && getDesktopInlineRegistrar() !== null
    const protocolSrc =
      immediateHtml === null ? resolveOaMcpAppProtocolSrc($.props.resourceUri) : null
    const shouldFetch =
      immediateHtml === null && protocolSrc === null && isSafeSameOriginFetchUrl($.props.fetchUrl)
    const initialMode: McpAppDisplayMode =
      $.props.initialDisplayMode && isModeAllowed($.props.initialDisplayMode, $.props.surfaces)
        ? $.props.initialDisplayMode
        : "inline"
    const baseModel: McpAppFrameModel = {
      height: clampAppHeight($.props.initialHeight ?? MCP_APP_DEFAULT_HEIGHT),
      initialized: false,
      displayMode: initialMode,
      closed: false,
      terminatedByWatchdog: $.props.terminated === true,
      terminatedReason: $.props.terminatedReason ?? null,
      pendingToolCall: null,
      loadedHtml: null,
      registeredOopUrl: null,
      desktopOopPending: shouldRegisterDesktopOop,
      loadState: shouldRegisterDesktopOop
        ? "loading"
        : immediateHtml !== null || protocolSrc !== null
          ? "loaded"
          : shouldFetch
            ? "loading"
            : "idle",
      lastNotice: null,
      shareTainted:
        $.props.shareTainted === true ||
        (immediateHtml !== null && detectCredentialInputHtml(immediateHtml)),
      sharedCount: 0
    }
    if (shouldRegisterDesktopOop && immediateHtml !== null) {
      const id = deriveInlineOopIdentity($.props)
      const preparedHtml = prepareInlineHtmlForHost(immediateHtml, $.props, isBuiltInImmediate)
      return $.set(baseModel).run(
        RegisterDesktopInlineMcpAppCommand.make({
          namespace: id.namespace,
          ...(id.panelId !== undefined ? { panelId: id.panelId } : {}),
          title: $.props.title,
          html: preparedHtml,
          ...($.props.resourceUri !== undefined ? { resourceUri: $.props.resourceUri } : {}),
          ...($.props.surfaces !== undefined ? { surfaces: [...$.props.surfaces] } : {}),
          defaultDisplayMode: initialMode
        })
      )
    }
    if (shouldFetch && $.props.fetchUrl) {
      return $.set(baseModel).run(FetchMcpAppResourceCommand.make({ fetchUrl: $.props.fetchUrl }))
    }
    return baseModel
  },

  update: {
    InitializedBridge: ($) => $.evolve({ initialized: true }),

    ChangedAppHeight: ($, { height }) =>
      $.model.displayMode === "fullscreen" || $.model.displayMode === "sidebar"
        ? $.model
        : $.evolve({ height: clampAppHeight(height) }),

    RequestedDisplayMode: ($, { mode }) => {
      if (!isModeAllowed(mode, $.props.surfaces)) return $.model
      if ($.model.pendingToolCall !== null && mode === "fullscreen") {
        return $.model
      }
      const next = $.evolve({ displayMode: mode })
      return $.props.emitDisplayModeEvents === true
        ? next.emit(McpAppFrameEvents.ChangedDisplayMode({ mode }))
        : next
    },

    SelectedDisplayMode: ($, { mode }) => {
      if (!isModeAllowed(mode, $.props.surfaces)) return $.model
      if ($.model.pendingToolCall !== null && mode === "fullscreen") {
        return $.model
      }
      const next = $.evolve({ displayMode: mode })
      return $.props.emitDisplayModeEvents === true
        ? next.emit(McpAppFrameEvents.ChangedDisplayMode({ mode }))
        : next
    },

    ClickedToggleFullscreen: ($) => {
      const nextMode: McpAppDisplayMode =
        $.model.displayMode === "fullscreen" ? "inline" : "fullscreen"
      if (!isModeAllowed(nextMode, $.props.surfaces)) return $.model
      const next = $.evolve({ displayMode: nextMode })
      return $.props.emitDisplayModeEvents === true
        ? next.emit(McpAppFrameEvents.ChangedDisplayMode({ mode: nextMode }))
        : next
    },

    ClickedExitFullscreen: ($) => {
      const next = $.evolve({ displayMode: "inline" })
      return $.props.emitDisplayModeEvents === true
        ? next.emit(McpAppFrameEvents.ChangedDisplayMode({ mode: "inline" }))
        : next
    },

    ClickedCloseApp: ($) => {
      if ($.model.displayMode === "fullscreen") {
        const next = $.evolve({ displayMode: "inline" })
        return $.props.emitDisplayModeEvents === true
          ? next.emit(McpAppFrameEvents.ChangedDisplayMode({ mode: "inline" }))
          : next
      }
      return $.evolve({ closed: true, pendingToolCall: null })
    },

    ClickedReopenApp: ($) =>
      $.model.terminatedByWatchdog || $.props.terminated === true
        ? $.model
        : $.evolve({ closed: false, lastNotice: null }),

    DetectedSecretInputTaint: ($) => $.evolve({ shareTainted: true }),

    ClickedShareApp: ($) => {
      if ($.model.terminatedByWatchdog || $.props.terminated === true) {
        return $.model
      }
      const curHtml = resolveInitialHtml($.props) ?? $.model.loadedHtml
      if (
        $.model.shareTainted ||
        $.props.shareTainted === true ||
        (curHtml !== null && detectCredentialInputHtml(curHtml))
      ) {
        return $.model
      }
      return $.evolve({ sharedCount: $.model.sharedCount + 1, lastNotice: "Shared" })
    },

    TerminatedByWatchdog: ($, { reason }) =>
      $.evolve({
        terminatedByWatchdog: true,
        terminatedReason: reason ?? null,
        displayMode: "inline",
        pendingToolCall: null
      }),

    ReceivedToolCallRequest: ($, { id, name, argumentsJson }) => {
      if ($.model.terminatedByWatchdog || $.props.terminated === true) {
        return $.model
      }
      if ($.props.confirmToolCalls === false) {
        return $.emit(McpAppFrameEvents.RequestedToolCall({ name, argumentsJson }))
      }
      // Step out of fullscreen so the user approval prompt stays visible inline.
      return $.evolve({
        displayMode: $.model.displayMode === "fullscreen" ? "inline" : $.model.displayMode,
        pendingToolCall: {
          id: id ?? null,
          name,
          argumentsJson
        },
        lastNotice: null
      })
    },

    ClickedAllowToolCall: ($) => {
      const pending = $.model.pendingToolCall
      if (!pending) return $.model
      return $.evolve({
        pendingToolCall: null,
        lastNotice: `Allowed ${pending.name}`
      }).emit(
        McpAppFrameEvents.RequestedToolCall({
          name: pending.name,
          argumentsJson: pending.argumentsJson
        })
      )
    },

    ClickedDeclineToolCall: ($) => {
      const pending = $.model.pendingToolCall
      if (!pending) return $.model
      return $.evolve({
        pendingToolCall: null,
        lastNotice: `Declined ${pending.name}`
      })
    },

    ReceivedOpenLinkRequest: ($, { url }) =>
      $.model.terminatedByWatchdog || $.props.terminated === true
        ? $.model
        : $.emit(McpAppFrameEvents.RequestedOpenLink({ url })),

    ReceivedAppMessage: ($, { text }) =>
      $.model.terminatedByWatchdog || $.props.terminated === true
        ? $.model
        : $.emit(McpAppFrameEvents.SentAppMessage({ text })),

    SettledFetchAppHtml: ($, { ok, html }) => {
      const nextShareTainted =
        $.model.shareTainted ||
        $.props.shareTainted === true ||
        (html !== null && detectCredentialInputHtml(html))
      if (ok && html !== null && getDesktopInlineRegistrar() !== null) {
        const id = deriveInlineOopIdentity($.props)
        const preparedHtml = prepareInlineHtmlForHost(html, $.props, false)
        return $.evolve({
          loadedHtml: html,
          registeredOopUrl: null,
          desktopOopPending: true,
          loadState: "loading",
          shareTainted: nextShareTainted
        }).run(
          RegisterDesktopInlineMcpAppCommand.make({
            namespace: id.namespace,
            ...(id.panelId !== undefined ? { panelId: id.panelId } : {}),
            title: $.props.title,
            html: preparedHtml,
            ...($.props.resourceUri !== undefined ? { resourceUri: $.props.resourceUri } : {}),
            ...($.props.surfaces !== undefined ? { surfaces: [...$.props.surfaces] } : {}),
            defaultDisplayMode: $.model.displayMode
          })
        )
      }
      return $.evolve({
        loadedHtml: html,
        desktopOopPending: false,
        loadState: ok && html !== null ? "loaded" : "failed",
        shareTainted: nextShareTainted
      })
    },

    SettledDesktopOopRegistration: ($, { ok, url }) => {
      const hasFallbackHtml = resolveInitialHtml($.props) !== null || $.model.loadedHtml !== null
      return $.evolve({
        registeredOopUrl: ok && url !== null ? url : null,
        desktopOopPending: false,
        loadState: (ok && url !== null) || hasFallbackHtml ? "loaded" : "failed"
      })
    }
  },

  view: (h, model) => {
    const props = h.props
    const serverLabel = props.serverName?.trim() || props.title
    const isTerminated = props.terminated === true || model.terminatedByWatchdog
    const terminatedReason = props.terminatedReason ?? model.terminatedReason

    if (isTerminated) {
      return h.div
        .attrs({
          "data-testid": props.testId ?? "mcp-app-frame",
          "data-mcp-app-terminated": "true",
          "data-mcp-app-surface": "inline",
          ...(terminatedReason ? { "data-mcp-app-terminated-reason": terminatedReason } : {}),
          role: "status"
        })
        .class(
          "flex items-center gap-2 rounded-xl border border-subtle bg-surface-secondary px-3 py-2.5 text-xs text-secondary"
        )
        .children(
          RingGlyph(h, { state: "semantic", tone: "alert", decorative: true }),
          h.span
            .attrs({ "data-testid": "mcp-app-terminated-label" })
            .class("truncate text-primary")
            .children("App terminated")
        )
    }

    if (model.closed) {
      return h.div
        .attrs({
          "data-testid": props.testId ?? "mcp-app-frame",
          "data-mcp-app-closed": "true",
          "data-mcp-app-surface": model.displayMode
        })
        .class(
          "flex items-center justify-between gap-2 rounded-xl border border-subtle bg-surface-secondary px-3 py-2 text-xs text-secondary"
        )
        .children(
          h.span.class("truncate").children(`${serverLabel} app closed`),
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "xs",
            attrs: { "data-testid": "mcp-app-reopen" },
            onClick: McpAppFrameMessage.ClickedReopenApp(),
            children: "Show app"
          })
        )
    }

    const allowedSurfaces = resolveAllowedSurfaces(props.surfaces)
    const isVerifiedBuiltInHtml =
      (props.html === undefined || props.html.trim().length === 0) &&
      model.loadedHtml === null &&
      resolveBuiltInMcpAppHtml(props.resourceUri) !== null
    const enforceZeroNetwork = shouldEnforceZeroNetworkMcpApp(
      {
        resourceUri: props.resourceUri,
        csp: props.csp,
        zeroNetwork: props.zeroNetwork
      },
      { allowTrustedBuiltInNetwork: isVerifiedBuiltInHtml }
    )
    const resolvedHtml = resolveInitialHtml(props) ?? model.loadedHtml
    const isSharePoisoned =
      model.shareTainted ||
      props.shareTainted === true ||
      (resolvedHtml !== null && detectCredentialInputHtml(resolvedHtml))
    const registeredOopSrc = model.registeredOopUrl ?? null
    const pendingDesktopOop = model.desktopOopPending === true && registeredOopSrc === null
    const srcdoc =
      !pendingDesktopOop && registeredOopSrc === null && resolvedHtml !== null
        ? prepareSandboxedMcpAppHtml(preSanitizeGuestSrcdocHtml(resolvedHtml), props.csp, {
            zeroNetwork: enforceZeroNetwork
          })
        : null
    const protocolSrc =
      registeredOopSrc ?? (srcdoc === null && !pendingDesktopOop ? resolveOaMcpAppProtocolSrc(props.resourceUri) : null)
    const effectiveBridgeResourceUri = registeredOopSrc ?? props.resourceUri

    const fullscreen = model.displayMode === "fullscreen"
    const sidebar = model.displayMode === "sidebar"
    const panel = model.displayMode === "panel"
    const showHeader = props.showHeader !== false

    const borderClass = fullscreen
      ? "fixed inset-0 z-50 m-0 flex h-dvh w-dvw flex-col border-0 bg-surface rounded-none"
      : sidebar
        ? "fixed inset-y-0 right-0 z-40 m-0 flex h-dvh w-full max-w-md flex-col border-l border-subtle bg-surface rounded-none"
        : panel
          ? "relative flex w-full flex-col overflow-hidden rounded-xl border border-subtle bg-surface-secondary"
          : props.prefersBorder === false
            ? "relative flex flex-col overflow-hidden rounded-lg bg-surface"
            : "relative flex flex-col overflow-hidden rounded-xl border border-subtle bg-surface"

    const frameHeightStyle =
      fullscreen || sidebar
        ? {}
        : {
            height: `${panel ? Math.max(model.height, MCP_APP_PANEL_MIN_HEIGHT) : model.height}px`
          }

    const frameContent = Card(h, {
      elevation: "surface",
      className: borderClass
    })
      .attrs({
        "data-testid": props.testId ?? "mcp-app-frame",
        "data-mcp-app-surface": model.displayMode,
        "data-mcp-app-zero-network": enforceZeroNetwork ? "true" : "false",
        "data-mcp-app-fullscreen": fullscreen ? "true" : undefined,
        "data-mcp-app-sidebar": sidebar ? "true" : undefined,
        "data-mcp-app-panel": panel ? "true" : undefined,
        ...(isSharePoisoned ? { "data-share-edit": "poisoned" } : {}),
        ...(props.resourceUri !== undefined ? { "data-resource-uri": props.resourceUri } : {})
      })
      .children(
        fullscreen
          ? h.div
              .attrs({ "data-testid": "mcp-app-fullscreen-bar" })
              .class(
                "flex h-10 shrink-0 items-center justify-between gap-2 border-b border-subtle bg-surface px-3 text-xs text-primary"
              )
              .children(
                h.span.class("truncate font-medium").children(serverLabel),
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  attrs: {
                    "aria-label": "Exit full screen",
                    "data-testid": "mcp-app-exit-fullscreen"
                  },
                  onClick: McpAppFrameMessage.ClickedExitFullscreen(),
                  children: Icon(h, { name: "minimize-2", size: 14 })
                })
              )
          : showHeader
            ? h.div
                .attrs({ "data-testid": "mcp-app-header" })
                .class(
                  "flex items-center justify-between gap-2 border-b border-subtle bg-surface-secondary px-3 py-1.5 text-xs"
                )
                .children(
                  h.div.class("flex min-w-0 items-center gap-2").children(
                    h.span.class("truncate font-medium text-primary").children(props.title),
                    model.lastNotice !== null
                      ? h.span.class("truncate text-xs text-tertiary").children(`· ${model.lastNotice}`)
                      : null
                  ),
                  h.div.class("flex shrink-0 items-center gap-1").children(
                    props.allowShare === true
                      ? Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "2xs",
                          disabled: isSharePoisoned,
                          attrs: {
                            "aria-label": "Share app",
                            "data-testid": "mcp-app-share",
                            "data-share-action": "share",
                            ...(isSharePoisoned ? { "aria-disabled": "true" } : {})
                          },
                          ...(isSharePoisoned
                            ? {}
                            : { onClick: McpAppFrameMessage.ClickedShareApp() }),
                          children: "Share"
                        })
                      : null,
                    model.displayMode !== "inline"
                      ? Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "2xs",
                          attrs: {
                            "aria-label": "Inline view",
                            "data-testid": "mcp-app-mode-inline"
                          },
                          onClick: McpAppFrameMessage.SelectedDisplayMode({ mode: "inline" }),
                          children: Icon(h, { name: "minimize-2", size: 14 })
                        })
                      : null,
                    allowedSurfaces.includes("panel") && model.displayMode !== "panel"
                      ? Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "2xs",
                          attrs: {
                            "aria-label": "Dock panel",
                            "data-testid": "mcp-app-mode-panel"
                          },
                          onClick: McpAppFrameMessage.SelectedDisplayMode({ mode: "panel" }),
                          children: Icon(h, { name: "rows", size: 14 })
                        })
                      : null,
                    allowedSurfaces.includes("sidebar") && model.displayMode !== "sidebar"
                      ? Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "2xs",
                          attrs: {
                            "aria-label": "Dock sidebar",
                            "data-testid": "mcp-app-mode-sidebar"
                          },
                          onClick: McpAppFrameMessage.SelectedDisplayMode({ mode: "sidebar" }),
                          children: Icon(h, { name: "panel-right", size: 14 })
                        })
                      : null,
                    allowedSurfaces.includes("fullscreen")
                      ? Button(h, {
                          color: "secondary",
                          variant: "ghost",
                          size: "2xs",
                          attrs: {
                            "aria-label": "Expand full screen",
                            "data-testid": "mcp-app-expand-fullscreen"
                          },
                          onClick: McpAppFrameMessage.ClickedToggleFullscreen(),
                          children: Icon(h, { name: "maximize-2", size: 14 })
                        })
                      : null,
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "2xs",
                      attrs: {
                        "aria-label": "Close app",
                        "data-testid": "mcp-app-close"
                      },
                      onClick: McpAppFrameMessage.ClickedCloseApp(),
                      children: Icon(h, { name: "x", size: 14 })
                    })
                  )
                )
            : null,

        model.pendingToolCall !== null
          ? h.div
              .attrs({
                role: "region",
                "aria-label": "Confirm app tool call",
                "data-testid": "mcp-app-tool-confirm"
              })
              .class(
                "flex flex-col gap-2 border-b border-subtle bg-surface-secondary px-3 py-2.5 text-xs"
              )
              .children(
                h.div.class("flex items-center gap-2 text-primary font-medium").children(
                  Icon(h, { name: "shield", size: 14, className: "shrink-0 text-secondary" }),
                  h.span(`Allow ${serverLabel} to run ${model.pendingToolCall.name}?`)
                ),
                h.pre
                  .class(
                    "max-h-32 overflow-auto rounded-md border border-subtle bg-surface px-2.5 py-1.5 font-mono text-xs text-secondary whitespace-pre-wrap"
                  )
                  .children(formatToolArgumentsPreview(model.pendingToolCall.argumentsJson)),
                h.div.class("flex items-center justify-end gap-1.5").children(
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "mcp-app-tool-decline" },
                    onClick: McpAppFrameMessage.ClickedDeclineToolCall(),
                    children: "Decline"
                  }),
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    attrs: { "data-testid": "mcp-app-tool-allow" },
                    onClick: McpAppFrameMessage.ClickedAllowToolCall(),
                    children: "Allow"
                  })
                )
              )
          : null,

        srcdoc !== null || protocolSrc !== null
          ? h.iframe
              .class(
                fullscreen || sidebar
                  ? "block min-h-0 w-full flex-1 border-0 bg-transparent"
                  : "block w-full border-0 bg-transparent"
              )
              .attrs({
                "data-testid": "mcp-app-iframe",
                title: props.title,
                sandbox: MCP_APP_SANDBOX_ATTR,
                referrerpolicy: MCP_APP_REFERRER_POLICY,
                ...(protocolSrc !== null ? { src: protocolSrc } : { srcdoc: srcdoc! })
              })
              .style(frameHeightStyle)
              .onMount(
                HostMcpAppBridge({
                  ...(effectiveBridgeResourceUri !== undefined
                    ? { resourceUri: effectiveBridgeResourceUri }
                    : {}),
                  displayMode: model.displayMode,
                  ...(props.surfaces !== undefined ? { surfaces: [...props.surfaces] } : {}),
                  ...(props.toolResultJson !== undefined
                    ? { toolResultJson: props.toolResultJson }
                    : {})
                })
              )
          : h.div
              .attrs({ "data-testid": "mcp-app-fallback" })
              .class("flex items-center justify-center px-3 py-6 text-xs text-tertiary")
              .style({ minHeight: `${MCP_APP_MIN_HEIGHT}px` })
              .children(
                model.loadState === "loading"
                  ? `Loading ${serverLabel} app…`
                  : `Unable to load the ${serverLabel} app`
              )
      )

    // Preserve inline row height while expanded fullscreen or docked in sidebar so transcript scroll stays steady.
    if (fullscreen || sidebar) {
      return h.div.style({ height: `${model.height}px` }).children(frameContent)
    }

    return frameContent
  }
})
