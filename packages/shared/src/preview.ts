/**
 * Zero-dependency Live App Preview, Port Scanner, Loopback/SSRF Guard,
 * Desktop Preview Tunnel (`__oa_preview__`), and Inline `html_render` Protocol.
 *
 * IMPORTANT: This module MUST NOT import `effect` or any third-party packages
 * because it is imported directly by `src/sandbox/preview-manager.ts` and
 * `src/sandbox/bridge-server.ts` inside `Dockerfile.sandbox` under
 * `node --experimental-strip-types` (where only `convex` is installed).
 */

import type { ImageAttachmentWire } from "./wire-encode.ts"

// ---- Constants & Error Codes ----

export const PREVIEW_ERROR_CODES = [
  "invalid_url",
  "ssrf_blocked",
  "port_blocked",
  "session_required",
  "session_not_found",
  "preview_not_found",
  "forbidden",
  "human_control_active",
  "chrome_unavailable",
  "navigation_failed",
  "desktop_host_offline",
  "desktop_host_timeout",
  "desktop_host_upgrade_required",
  "sandbox_unavailable",
  "html_render_invalid",
  "asset_forbidden",
  "asset_too_large",
  "upstream_error"
] as const

export type PreviewErrorCode = (typeof PREVIEW_ERROR_CODES)[number]

const PREVIEW_ERROR_CODE_SET: ReadonlySet<string> = new Set(PREVIEW_ERROR_CODES)

export const isPreviewErrorCode = (value: unknown): value is PreviewErrorCode =>
  typeof value === "string" && PREVIEW_ERROR_CODE_SET.has(value)

export class PreviewError extends Error {
  readonly _tag = "PreviewError" as const
  readonly status: number
  readonly code: PreviewErrorCode
  constructor(message: string, status = 500, code: PreviewErrorCode = "upstream_error") {
    super(message)
    this.name = "PreviewError"
    this.status = status
    this.code = code
  }
}

export const PREVIEW_URL_MAX_LENGTH = 2048
export const PREVIEW_MAX_CONSOLE_LOGS = 200
export const PREVIEW_MAX_NETWORK_LOGS = 200
export const PREVIEW_MAX_DISCOVERED_SERVERS = 32
export const PREVIEW_TUNNEL_MAX_BODY_BYTES = 180 * 1024 // stays safely under 256 KiB desktop inline cap

export const DESKTOP_PREVIEW_CAPABILITY = "preview_tunnel"
export const DESKTOP_PREVIEW_COMMAND_PREFIX = "__oa_preview__ "

/**
 * Infrastructure, database, daemon, and control-plane ports that must NEVER
 * be exposed through live preview navigation or the local preview tunnel.
 */
export const DEFAULT_BLOCKED_PREVIEW_PORTS: ReadonlySet<number> = new Set([
  22, // SSH
  23, // Telnet
  25, // SMTP
  53, // DNS
  111, // RPCBind
  135, // MSRPC
  139, // NetBIOS
  445, // SMB
  2375, // Docker plaintext
  2376, // Docker TLS
  3210, // Self-hosted Convex backend
  3211, // Self-hosted Convex site proxy
  3306, // MySQL
  4774, // Effect UI DevTools MCP
  4775, // OAuth local callback
  5432, // PostgreSQL
  6379, // Redis
  8080, // Cloud Run sandbox bridge default
  8787, // Local sandbox bridge default
  9222, // Chrome DevTools default debugging port
  11211, // Memcached
  27017 // MongoDB
])

// ---- Viewport Presets & Rotation ----

export const PREVIEW_VIEWPORT_MODES = ["fill", "desktop", "tablet", "mobile", "custom"] as const
export type PreviewViewportMode = (typeof PREVIEW_VIEWPORT_MODES)[number]

export interface PreviewViewportPreset {
  readonly mode: Exclude<PreviewViewportMode, "custom">
  readonly label: string
  readonly width: number
  readonly height: number
  readonly detail: string
}

export const PREVIEW_VIEWPORT_PRESETS: ReadonlyArray<PreviewViewportPreset> = [
  { mode: "fill", label: "Fill", width: 1280, height: 800, detail: "Fit pane" },
  { mode: "desktop", label: "Desktop", width: 1280, height: 800, detail: "1280 × 800" },
  { mode: "tablet", label: "Tablet", width: 768, height: 1024, detail: "768 × 1024" },
  { mode: "mobile", label: "Mobile", width: 390, height: 844, detail: "390 × 844" }
]

export const PREVIEW_VIEWPORT_MIN_DIM = 240
export const PREVIEW_VIEWPORT_MAX_DIM = 3840

export interface PreviewViewport {
  readonly mode: PreviewViewportMode
  readonly width: number
  readonly height: number
  readonly rotated: boolean
}

export const DEFAULT_PREVIEW_VIEWPORT: PreviewViewport = {
  mode: "fill",
  width: 1280,
  height: 800,
  rotated: false
}

export const clampViewportDimension = (value: number, fallback: number): number => {
  if (!Number.isFinite(value)) return fallback
  return Math.max(PREVIEW_VIEWPORT_MIN_DIM, Math.min(PREVIEW_VIEWPORT_MAX_DIM, Math.round(value)))
}

export const resolvePreviewViewport = (input?: {
  readonly mode?: PreviewViewportMode | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly rotated?: boolean | undefined
}): PreviewViewport => {
  const mode: PreviewViewportMode =
    input?.mode && (PREVIEW_VIEWPORT_MODES as ReadonlyArray<string>).includes(input.mode)
      ? input.mode
      : "fill"
  const rotated = input?.rotated === true
  if (mode === "custom") {
    const w = clampViewportDimension(input?.width ?? 1280, 1280)
    const h = clampViewportDimension(input?.height ?? 800, 800)
    return { mode: "custom", width: w, height: h, rotated }
  }
  const preset = PREVIEW_VIEWPORT_PRESETS.find((p) => p.mode === mode) ?? PREVIEW_VIEWPORT_PRESETS[0]!
  const baseW = input?.width !== undefined ? clampViewportDimension(input.width, preset.width) : preset.width
  const baseH = input?.height !== undefined ? clampViewportDimension(input.height, preset.height) : preset.height
  if (rotated && mode !== "fill" && input?.width === undefined && input?.height === undefined) {
    return { mode, width: preset.height, height: preset.width, rotated: true }
  }
  return { mode, width: baseW, height: baseH, rotated }
}

export const rotatePreviewViewport = (viewport: PreviewViewport): PreviewViewport => ({
  mode: viewport.mode === "fill" ? "desktop" : viewport.mode,
  width: clampViewportDimension(viewport.height, 800),
  height: clampViewportDimension(viewport.width, 1280),
  rotated: !viewport.rotated
})

// ---- Loopback & SSRF Validation ----

const NON_WEB_SCHEMES: ReadonlySet<string> = new Set([
  "about:",
  "blob:",
  "chrome:",
  "chrome-extension:",
  "data:",
  "file:",
  "ftp:",
  "gopher:",
  "javascript:",
  "mailto:",
  "sms:",
  "ssh:",
  "tel:",
  "view-source:",
  "ws:",
  "wss:"
])

const STRICT_LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]"
])

export const LSOF_LOCAL_HOST_TOKENS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "[::1]",
  "*",
  "[::]"
])

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const BARE_LOOPBACK_PREFIX_RE = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i

const stripIpv6Brackets = (host: string): string =>
  host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host

/**
 * Strict loopback hostname detector.
 * Accepts ONLY `localhost`, `*.localhost` (RFC 6761), `127.0.0.1`, and `::1`.
 * Rejects `0.0.0.0`, cloud metadata IPs (`169.254.169.254`), RFC1918 private IPs,
 * IPv4-mapped IPv6 bypasses (`::ffff:169.254.169.254`), and numeric IP obfuscations.
 */
export const isStrictLoopbackHost = (rawHost: string): boolean => {
  const lower = rawHost.trim().toLowerCase()
  if (lower.length === 0) return false
  if (STRICT_LOOPBACK_HOSTS.has(lower)) return true
  const bare = stripIpv6Brackets(lower)
  if (bare === "::1" || bare === "0:0:0:0:0:0:0:1") return true
  if (bare.endsWith(".localhost") && /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.localhost$/.test(bare)) {
    return true
  }
  return false
}

export const isPrivateOrMetadataHost = (rawHost: string): boolean => {
  const bare = stripIpv6Brackets(rawHost.trim().toLowerCase())
  if (!bare) return true
  if (
    bare === "metadata.google.internal" ||
    bare === "metadata" ||
    bare === "metadata.goog" ||
    bare.endsWith(".internal") ||
    bare === "0.0.0.0" ||
    bare === "::"
  ) {
    return true
  }
  // Check IPv4-mapped IPv6
  if (bare.startsWith("::ffff:")) {
    const tail = bare.slice(7)
    if (tail !== "127.0.0.1" && tail !== "7f00:1") return true
  }
  // Check link-local IPv6 (fe80::/10) and unique-local (fc00::/7)
  if (/^(?:fe[89ab]|fc|fd)[0-9a-f]{0,2}:/i.test(bare)) return true
  // Check IPv4 ranges
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare)
  if (v4) {
    const a = Number(v4[1])
    const b = Number(v4[2])
    if (a === 127 && b === 0 && Number(v4[3]) === 0 && Number(v4[4]) === 1) return false
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true // AWS/GCP/Azure link-local metadata
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  }
  return false
}

export interface PreviewUrlValidationOptions {
  readonly blockedPorts?: ReadonlySet<number> | undefined
  readonly extraBlockedPorts?: ReadonlyArray<number> | undefined
  readonly allowLoopbackOnly?: boolean | undefined
}

export type PreviewUrlValidationResult =
  | {
    readonly ok: true
    readonly url: string
    readonly host: string
    readonly port: number
    readonly protocol: "http:" | "https:"
  }
  | {
    readonly ok: false
    readonly status: number
    readonly code: "invalid_url" | "ssrf_blocked" | "port_blocked"
    readonly error: string
  }

export const effectivePortOfUrl = (parsed: URL): number => {
  if (parsed.port.length > 0) {
    const n = Number.parseInt(parsed.port, 10)
    return Number.isInteger(n) ? n : -1
  }
  return parsed.protocol === "https:" ? 443 : 80
}

export const buildBlockedPreviewPorts = (
  extraPorts?: ReadonlyArray<number> | ReadonlySet<number> | undefined
): ReadonlySet<number> => {
  const out = new Set<number>(DEFAULT_BLOCKED_PREVIEW_PORTS)
  if (extraPorts) {
    for (const p of extraPorts) {
      if (Number.isInteger(p) && p >= 1 && p <= 65535) {
        out.add(p)
      }
    }
  }
  return out
}

/**
 * Validates and normalizes a preview target URL with strict loopback-only &
 * control-plane port SSRF guards.
 */
export const validatePreviewTargetUrl = (
  rawInput: string,
  opts?: PreviewUrlValidationOptions
): PreviewUrlValidationResult => {
  if (typeof rawInput !== "string") {
    return { ok: false, status: 400, code: "invalid_url", error: "Preview URL must be a string." }
  }
  const trimmed = rawInput.trim()
  if (trimmed.length === 0) {
    return { ok: false, status: 400, code: "invalid_url", error: "Preview URL is required." }
  }
  if (trimmed.length > PREVIEW_URL_MAX_LENGTH || CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false, status: 400, code: "invalid_url", error: "Preview URL is malformed or too long." }
  }

  // Reject explicit non-web schemes before normalization
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed)
  if (schemeMatch) {
    const proto = `${schemeMatch[1]!.toLowerCase()}:`
    if (NON_WEB_SCHEMES.has(proto)) {
      return {
        ok: false,
        status: 403,
        code: "ssrf_blocked",
        error: `Unsupported preview URL protocol "${proto}". Only http:// and https:// loopback targets are permitted.`
      }
    }
  }

  const hasAuthorityScheme = /^https?:\/\//i.test(trimmed)
  const candidate = hasAuthorityScheme
    ? trimmed
    : BARE_LOOPBACK_PREFIX_RE.test(trimmed) || /^:\d+(?:[/?#]|$)/.test(trimmed)
      ? trimmed.startsWith(":")
        ? `http://localhost${trimmed}`
        : `http://${trimmed}`
      : `http://${trimmed}`

  // Reject obfuscated numeric IPv4 / octal / hex host literals before URL parsing normalizes them
  const rawAuthMatch = /^https?:\/\/([^/?#]+)/i.exec(candidate)
  if (rawAuthMatch) {
    const rawAuth = rawAuthMatch[1]!
    if (rawAuth.includes("@")) {
      return {
        ok: false,
        status: 403,
        code: "ssrf_blocked",
        error: "Credentials in preview URLs are forbidden."
      }
    }
    const rawHostOnly = rawAuth.startsWith("[")
      ? rawAuth.slice(0, rawAuth.indexOf("]") + 1)
      : rawAuth.replace(/:\d+$/, "")
    if (
      /^0x[0-9a-f]+$/i.test(rawHostOnly) ||
      /^\d+$/.test(rawHostOnly) ||
      /^0[0-7]+\./.test(rawHostOnly)
    ) {
      return {
        ok: false,
        status: 403,
        code: "ssrf_blocked",
        error: "Numeric or obfuscated IP literals are forbidden in preview URLs."
      }
    }
  }

  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    return { ok: false, status: 400, code: "invalid_url", error: "Invalid preview URL syntax." }
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      status: 403,
      code: "ssrf_blocked",
      error: `Protocol "${parsed.protocol}" is forbidden in live preview.`
    }
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      ok: false,
      status: 403,
      code: "ssrf_blocked",
      error: "Embedded credentials in preview URLs are forbidden."
    }
  }

  const loopbackOnly = opts?.allowLoopbackOnly !== false
  const hostname = parsed.hostname.toLowerCase()
  const isLoopback = isStrictLoopbackHost(hostname)

  if (loopbackOnly && !isLoopback) {
    return {
      ok: false,
      status: 403,
      code: "ssrf_blocked",
      error: `Non-loopback preview host "${hostname}" is blocked by SSRF policy. Only localhost / 127.0.0.1 / [::1] dev servers may be previewed.`
    }
  }

  if (!isLoopback && isPrivateOrMetadataHost(hostname)) {
    return {
      ok: false,
      status: 403,
      code: "ssrf_blocked",
      error: `Private or cloud metadata host "${hostname}" is blocked by SSRF policy.`
    }
  }

  const port = effectivePortOfUrl(parsed)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, status: 400, code: "invalid_url", error: "Invalid preview port." }
  }

  const blocked = buildBlockedPreviewPorts(
    opts?.blockedPorts
      ? [...opts.blockedPorts, ...(opts.extraBlockedPorts ?? [])]
      : opts?.extraBlockedPorts
  )
  if (blocked.has(port)) {
    return {
      ok: false,
      status: 403,
      code: "port_blocked",
      error: `Port ${port} is reserved for control-plane or infrastructure services and cannot be previewed.`
    }
  }

  return {
    ok: true,
    url: parsed.href,
    host: hostname,
    port,
    protocol: parsed.protocol
  }
}

export const validateTunnelTarget = (input: {
  readonly host?: string | undefined
  readonly port: number
  readonly path?: string | undefined
  readonly blockedPorts?: ReadonlySet<number> | undefined
  readonly extraBlockedPorts?: ReadonlyArray<number> | undefined
}):
  | { readonly ok: true; readonly host: "127.0.0.1" | "::1"; readonly port: number; readonly path: string; readonly url: string }
  | { readonly ok: false; readonly status: number; readonly code: "invalid_url" | "ssrf_blocked" | "port_blocked"; readonly error: string } => {
  const rawHost = (input.host ?? "127.0.0.1").trim().toLowerCase()
  if (!isStrictLoopbackHost(rawHost)) {
    return {
      ok: false,
      status: 403,
      code: "ssrf_blocked",
      error: `Preview tunnel only allows loopback hosts; "${rawHost}" is blocked.`
    }
  }
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) {
    return { ok: false, status: 400, code: "invalid_url", error: "Tunnel port must be between 1 and 65535." }
  }
  const blocked = buildBlockedPreviewPorts(
    input.blockedPorts
      ? [...input.blockedPorts, ...(input.extraBlockedPorts ?? [])]
      : input.extraBlockedPorts
  )
  if (blocked.has(input.port)) {
    return {
      ok: false,
      status: 403,
      code: "port_blocked",
      error: `Loopback port ${input.port} is a blocked control-plane or infrastructure port.`
    }
  }
  const rawPath = (input.path ?? "/").trim() || "/"
  if (!rawPath.startsWith("/") || rawPath.startsWith("//") || CONTROL_CHAR_RE.test(rawPath)) {
    return { ok: false, status: 400, code: "invalid_url", error: "Tunnel path must be a relative path starting with '/'." }
  }
  const dialHost: "127.0.0.1" | "::1" = rawHost === "::1" || rawHost === "[::1]" ? "::1" : "127.0.0.1"
  const hostLiteral = dialHost === "::1" ? "[::1]" : "127.0.0.1"
  return {
    ok: true,
    host: dialHost,
    port: input.port,
    path: rawPath,
    url: `http://${hostLiteral}:${input.port}${rawPath}`
  }
}

// ---- Preview Session & Interaction Types ----

export type PreviewTargetPlane = "cloud_sandbox" | "desktop_host" | "local"

export interface DiscoveredPreviewServer {
  readonly port: number
  readonly host: string
  readonly url: string
  readonly pid: number | null
  readonly processName: string | null
  readonly title?: string | undefined
  readonly protocol: "http" | "https"
  readonly source: PreviewTargetPlane
}

export type PreviewControlOwner = "agent" | "human"

export interface PreviewAgentCursor {
  readonly x: number
  readonly y: number
  readonly phase: "move" | "click" | "type"
  readonly label?: string | undefined
  readonly sequence: number
  readonly updatedAtMs: number
}

export interface PreviewConsoleEntry {
  readonly id: string
  readonly level: "log" | "info" | "warning" | "error"
  readonly text: string
  readonly timestampMs: number
  readonly url?: string | undefined
}

export interface PreviewNetworkEntry {
  readonly id: string
  readonly method: string
  readonly url: string
  readonly status: number | null
  readonly resourceType?: string | undefined
  readonly durationMs?: number | undefined
  readonly failed?: boolean | undefined
  readonly timestampMs: number
}

export interface ElementRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface PickedElementInfo {
  readonly selector: string
  readonly tagName: string
  readonly id?: string | undefined
  readonly classes: ReadonlyArray<string>
  readonly textPreview: string
  readonly role?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly rect: ElementRect
  readonly outerHtmlSnippet?: string | undefined
  readonly url: string
}

export interface PreviewAnnotationPoint {
  readonly x: number
  readonly y: number
}

export interface PreviewAnnotationStroke {
  readonly points: ReadonlyArray<PreviewAnnotationPoint>
  readonly width?: number | undefined
}

export interface PreviewAnnotationRegion {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly label?: string | undefined
}

export interface PreviewContextChip {
  readonly id: string
  readonly kind: "element" | "region" | "annotation"
  readonly label: string
  readonly url: string
  readonly selector?: string | undefined
  readonly tagName?: string | undefined
  readonly textPreview?: string | undefined
  readonly note?: string | undefined
  readonly rect?: ElementRect | undefined
  readonly imageAttachment?: ImageAttachmentWire | undefined
}

export interface PreviewFrameSnapshot {
  readonly dataBase64: string
  readonly mimeType: "image/jpeg" | "image/png"
  readonly width: number
  readonly height: number
  readonly seq: number
  readonly timestampMs: number
}

export type PreviewSessionStatus = "idle" | "loading" | "ready" | "error" | "closed"
export type PreviewBackendKind = "cdp" | "tunnel" | "http_snapshot"

export interface PreviewSessionSnapshot {
  readonly id: string
  readonly sessionId: string
  readonly url: string
  readonly title: string
  readonly status: PreviewSessionStatus
  readonly error?: string | undefined
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly viewport: PreviewViewport
  readonly controlOwner: PreviewControlOwner
  readonly controllerId: string | null
  readonly controlGeneration: number
  readonly agentCursor: PreviewAgentCursor | null
  readonly backend: PreviewBackendKind
  readonly frame: PreviewFrameSnapshot | null
  readonly consoleLogs: ReadonlyArray<PreviewConsoleEntry>
  readonly networkLogs: ReadonlyArray<PreviewNetworkEntry>
  readonly updatedAtMs: number
}

export type PreviewActor = "agent" | "human"

export type PreviewActionRequest =
  | { readonly type: "navigate"; readonly url: string; readonly actor?: PreviewActor | undefined }
  | { readonly type: "back"; readonly actor?: PreviewActor | undefined }
  | { readonly type: "forward"; readonly actor?: PreviewActor | undefined }
  | { readonly type: "reload"; readonly ignoreCache?: boolean | undefined; readonly actor?: PreviewActor | undefined }
  | {
    readonly type: "click"
    readonly x?: number | undefined
    readonly y?: number | undefined
    readonly selector?: string | undefined
    readonly button?: "left" | "middle" | "right" | undefined
    readonly clickCount?: number | undefined
    readonly actor?: PreviewActor | undefined
  }
  | {
    readonly type: "move"
    readonly x: number
    readonly y: number
    readonly actor?: PreviewActor | undefined
  }
  | {
    readonly type: "wheel"
    readonly x: number
    readonly y: number
    readonly deltaX: number
    readonly deltaY: number
    readonly actor?: PreviewActor | undefined
  }
  | {
    readonly type: "type"
    readonly text: string
    readonly selector?: string | undefined
    readonly submit?: boolean | undefined
    readonly actor?: PreviewActor | undefined
  }
  | {
    readonly type: "key"
    readonly key: string
    readonly code?: string | undefined
    readonly actor?: PreviewActor | undefined
  }
  | {
    readonly type: "viewport"
    readonly mode: PreviewViewportMode
    readonly width?: number | undefined
    readonly height?: number | undefined
    readonly rotated?: boolean | undefined
    readonly actor?: PreviewActor | undefined
  }
  | { readonly type: "rotate"; readonly actor?: PreviewActor | undefined }
  | {
    readonly type: "pick"
    readonly x?: number | undefined
    readonly y?: number | undefined
    readonly selector?: string | undefined
  }
  | { readonly type: "screenshot" }
  | { readonly type: "take_control"; readonly controllerId?: string | undefined }
  | { readonly type: "release_control"; readonly controllerId?: string | undefined }

export interface PreviewActionResult {
  readonly ok: true
  readonly session: PreviewSessionSnapshot
  readonly picked?: PickedElementInfo | undefined
  readonly screenshot?: PreviewFrameSnapshot | undefined
}

// ---- Desktop Preview Tunnel Wire Codec (`__oa_preview__`) ----

export type DesktopPreviewRequest =
  | {
    readonly action: "discover_ports"
    readonly threadId: string
  }
  | {
    readonly action: "proxy_http"
    readonly threadId: string
    readonly port: number
    readonly host?: string | undefined
    readonly method?: "GET" | "HEAD" | "POST" | undefined
    readonly path: string
    readonly headers?: Readonly<Record<string, string>> | undefined
    readonly bodyBase64?: string | undefined
  }
  | {
    readonly action: "snapshot"
    readonly threadId: string
    readonly port: number
    readonly host?: string | undefined
    readonly path?: string | undefined
    readonly width?: number | undefined
    readonly height?: number | undefined
  }

export interface DesktopPreviewHttpProxyResult {
  readonly status: number
  readonly contentType: string
  readonly headers: Readonly<Record<string, string>>
  readonly bodyBase64: string
  readonly truncated: boolean
  readonly url: string
}

export interface DesktopPreviewSnapshotResult {
  readonly url: string
  readonly title: string
  readonly status: number
  readonly contentType: string
  readonly htmlExcerpt: string
  readonly frame?: PreviewFrameSnapshot | undefined
  readonly backend: PreviewBackendKind
}

export type DesktopPreviewResponse =
  | { readonly ok: true; readonly action: "discover_ports"; readonly servers: ReadonlyArray<DiscoveredPreviewServer> }
  | { readonly ok: true; readonly action: "proxy_http"; readonly data: DesktopPreviewHttpProxyResult }
  | { readonly ok: true; readonly action: "snapshot"; readonly data: DesktopPreviewSnapshotResult }
  | { readonly ok: false; readonly status: number; readonly code: PreviewErrorCode; readonly error: string }

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder("utf-8", { fatal: true })

const encodeB64Url = (input: string): string => {
  const bytes = utf8Encoder.encode(input)
  let binary = ""
  const chunkSize = 8192
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const end = Math.min(i + chunkSize, bytes.length)
    let chunk = ""
    for (let j = i; j < end; j += 1) {
      chunk += String.fromCharCode(bytes[j]!)
    }
    binary += chunk
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

const decodeB64Url = (encoded: string): string | null => {
  if (!/^[A-Za-z0-9_-]*$/.test(encoded)) return null
  const pad = encoded.length % 4 === 0 ? "" : "=".repeat(4 - (encoded.length % 4))
  const std = encoded.replace(/-/g, "+").replace(/_/g, "/") + pad
  try {
    const binary = atob(std)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    return utf8Decoder.decode(bytes)
  } catch {
    return null
  }
}

export const encodeDesktopPreviewCommand = (req: DesktopPreviewRequest): string =>
  `${DESKTOP_PREVIEW_COMMAND_PREFIX}b64:${encodeB64Url(JSON.stringify(req))}`

export type ParsedDesktopPreviewCommand =
  | { readonly matched: false }
  | { readonly matched: true; readonly ok: true; readonly request: DesktopPreviewRequest }
  | { readonly matched: true; readonly ok: false; readonly error: string }

export const parseDesktopPreviewCommand = (command: string): ParsedDesktopPreviewCommand => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_PREVIEW_COMMAND_PREFIX)) {
    return { matched: false }
  }
  const rest = command.slice(DESKTOP_PREVIEW_COMMAND_PREFIX.length).trim()
  let rawJson: string
  if (rest.startsWith("b64:")) {
    const decoded = decodeB64Url(rest.slice(4))
    if (decoded === null) {
      return { matched: true, ok: false, error: "Malformed base64url payload for __oa_preview__ command." }
    }
    rawJson = decoded
  } else {
    rawJson = rest
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return { matched: true, ok: false, error: "Malformed JSON payload for __oa_preview__ command." }
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { matched: true, ok: false, error: "Expected JSON object payload for __oa_preview__ command." }
  }
  const rec = parsed as Record<string, unknown>
  const action = rec["action"]
  const threadId = typeof rec["threadId"] === "string" ? rec["threadId"].trim() : ""
  if (action === "discover_ports") {
    return { matched: true, ok: true, request: { action: "discover_ports", threadId } }
  }
  if (action === "proxy_http") {
    const port = typeof rec["port"] === "number" ? rec["port"] : Number(rec["port"])
    const pathVal = typeof rec["path"] === "string" ? rec["path"] : "/"
    const host = typeof rec["host"] === "string" ? rec["host"] : undefined
    const methodRaw = typeof rec["method"] === "string" ? rec["method"].toUpperCase() : "GET"
    const method: "GET" | "HEAD" | "POST" =
      methodRaw === "HEAD" || methodRaw === "POST" ? methodRaw : "GET"
    const bodyBase64 = typeof rec["bodyBase64"] === "string" ? rec["bodyBase64"] : undefined
    const headersObj =
      typeof rec["headers"] === "object" && rec["headers"] !== null && !Array.isArray(rec["headers"])
        ? Object.fromEntries(
            Object.entries(rec["headers"] as Record<string, unknown>)
              .filter(([, v]) => typeof v === "string")
              .map(([k, v]) => [k, v as string])
          )
        : undefined
    return {
      matched: true,
      ok: true,
      request: {
        action: "proxy_http",
        threadId,
        port,
        path: pathVal,
        method,
        ...(host !== undefined ? { host } : {}),
        ...(headersObj !== undefined ? { headers: headersObj } : {}),
        ...(bodyBase64 !== undefined ? { bodyBase64 } : {})
      }
    }
  }
  if (action === "snapshot") {
    const port = typeof rec["port"] === "number" ? rec["port"] : Number(rec["port"])
    const pathVal = typeof rec["path"] === "string" ? rec["path"] : "/"
    const host = typeof rec["host"] === "string" ? rec["host"] : undefined
    const width = typeof rec["width"] === "number" && Number.isFinite(rec["width"]) ? rec["width"] : undefined
    const height = typeof rec["height"] === "number" && Number.isFinite(rec["height"]) ? rec["height"] : undefined
    return {
      matched: true,
      ok: true,
      request: {
        action: "snapshot",
        threadId,
        port,
        path: pathVal,
        ...(host !== undefined ? { host } : {}),
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {})
      }
    }
  }
  return { matched: true, ok: false, error: `Unsupported desktop preview action: ${String(action ?? "")}` }
}

// ---- Cross-Platform Port Scanner Output Parsers ----

export interface RawListeningPortEntry {
  readonly port: number
  readonly pid: number | null
  readonly processName: string | null
  readonly inode?: string | undefined
}

const PROC_TCP_LISTEN = "0A"

const isProcLocalHexAddress = (hex: string): boolean => {
  const upper = hex.toUpperCase()
  if (upper.length === 8) {
    return upper === "00000000" || upper === "0100007F"
  }
  if (upper.length === 32) {
    if (upper === "0".repeat(32) || upper === `${"0".repeat(24)}01000000`) return true
    return upper.startsWith(`${"0".repeat(16)}FFFF0000`) && isProcLocalHexAddress(upper.slice(24))
  }
  return false
}

/**
 * Parses Linux `/proc/net/tcp` and `/proc/net/tcp6` tables for loopback & wildcard
 * TCP LISTEN sockets (`st == 0A`).
 */
export const parseProcNetTcpListeningPorts = (raw: string): ReadonlyArray<RawListeningPortEntry> => {
  const out: Array<RawListeningPortEntry> = []
  const seen = new Set<number>()
  const lines = raw.split("\n")
  for (let i = 1; i < lines.length; i += 1) {
    const fields = lines[i]!.trim().split(/\s+/)
    if (fields.length < 10) continue
    if (fields[3] !== PROC_TCP_LISTEN) continue
    const [addrHex, portHex] = (fields[1] ?? "").split(":")
    if (!addrHex || !portHex) continue
    if (!isProcLocalHexAddress(addrHex)) continue
    const port = Number.parseInt(portHex, 16)
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue
    if (seen.has(port)) continue
    seen.add(port)
    out.push({
      port,
      pid: null,
      processName: null,
      inode: fields[9]
    })
  }
  return out.sort((a, b) => a.port - b.port)
}

const parseLsofPortFromName = (name: string): number | null => {
  const trimmed = name.split(" ", 1)[0]?.trim() ?? ""
  if (!trimmed) return null
  const lastColon = trimmed.lastIndexOf(":")
  if (lastColon < 0) return null
  const hostPart = trimmed.slice(0, lastColon)
  const portPart = trimmed.slice(lastColon + 1)
  if (!LSOF_LOCAL_HOST_TOKENS.has(hostPart)) return null
  const port = Number.parseInt(portPart, 10)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return port
}

/**
 * Parses `lsof -nP -iTCP -sTCP:LISTEN -F pcn` output across macOS and Linux.
 */
export const parseLsofListeningPorts = (raw: string): ReadonlyArray<RawListeningPortEntry> => {
  const byPort = new Map<number, RawListeningPortEntry>()
  let currentPid: number | null = null
  let currentName: string | null = null

  for (const line of raw.split("\n")) {
    if (!line) continue
    const tag = line[0]
    const val = line.slice(1)
    if (tag === "p") {
      const n = Number.parseInt(val, 10)
      currentPid = Number.isInteger(n) && n > 0 ? n : null
      currentName = null
    } else if (tag === "c") {
      currentName = val.trim() || null
    } else if (tag === "n") {
      const port = parseLsofPortFromName(val)
      if (port === null) continue
      if (!byPort.has(port)) {
        byPort.set(port, { port, pid: currentPid, processName: currentName })
      }
    }
  }
  return Array.from(byPort.values()).sort((a, b) => a.port - b.port)
}

/**
 * Parses `ss -tlnp` output on Linux as a fallback when `/proc/net/tcp` or `lsof` is unavailable.
 */
export const parseSsListeningPorts = (raw: string): ReadonlyArray<RawListeningPortEntry> => {
  const byPort = new Map<number, RawListeningPortEntry>()
  for (const line of raw.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || !trimmed.startsWith("LISTEN")) continue
    const cols = trimmed.split(/\s+/)
    const localAddr = cols[3] ?? ""
    const lastColon = localAddr.lastIndexOf(":")
    if (lastColon < 0) continue
    const hostPart = localAddr.slice(0, lastColon)
    const port = Number.parseInt(localAddr.slice(lastColon + 1), 10)
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue
    if (
      hostPart !== "127.0.0.1" &&
      hostPart !== "0.0.0.0" &&
      hostPart !== "*" &&
      hostPart !== "[::]" &&
      hostPart !== "[::1]" &&
      hostPart !== "::" &&
      hostPart !== "::1"
    ) {
      continue
    }
    const procMatch = /users:\(\("([^"]+)",pid=(\d+)/.exec(trimmed)
    const processName = procMatch?.[1] ?? null
    const pid = procMatch?.[2] ? Number.parseInt(procMatch[2], 10) : null
    if (!byPort.has(port)) {
      byPort.set(port, { port, pid, processName })
    }
  }
  return Array.from(byPort.values()).sort((a, b) => a.port - b.port)
}

// ---- Dev Server Classification & Noise Filtering ----

export type DiscoveredServerCategory = "dev_server" | "system"

export interface ClassifiedDiscoveredServer {
  readonly server: DiscoveredPreviewServer
  readonly category: DiscoveredServerCategory
  readonly score: number
  readonly reason: string
}

export interface PartitionedDiscoveredServers {
  readonly devServers: ReadonlyArray<ClassifiedDiscoveredServer>
  readonly systemServers: ReadonlyArray<ClassifiedDiscoveredServer>
  readonly all: ReadonlyArray<ClassifiedDiscoveredServer>
}

const COMMON_DEV_SERVER_PORTS: ReadonlySet<number> = new Set([
  80,
  443,
  1313,
  3000,
  3001,
  3002,
  3003,
  3004,
  3005,
  3006,
  3007,
  3008,
  3009,
  3010,
  3333,
  4000,
  4001,
  4002,
  4003,
  4004,
  4005,
  4173,
  4174,
  4200,
  4321,
  4322,
  5000,
  5001,
  5002,
  5173,
  5174,
  5175,
  5176,
  5177,
  5178,
  5179,
  5500,
  6006,
  8000,
  8001,
  8002,
  8008,
  8081,
  8082,
  8083,
  8088,
  8443,
  8888,
  9000,
  9001
])

/**
 * Background system, desktop app, IDE, LSP, VPN, browser, and local daemon
 * process patterns that should NOT clutter the primary dev-server picker.
 */
const SYSTEM_OR_DAEMON_PROCESS_PATTERNS: ReadonlyArray<string> = [
  "language_server",
  "language-server",
  "antigravity",
  "battle.net",
  "blizzard",
  "ipnextension",
  "devin helper",
  "devin",
  "ollama",
  "lmstudio",
  "llama-server",
  "controlcenter",
  "control center",
  "rapportd",
  "airplay",
  "sharingd",
  "mdnsresponder",
  "identityservicesd",
  "bluetoothd",
  "cupsd",
  "tailscaled",
  "mullvad",
  "wireguard",
  "warp-svc",
  "google chrome",
  "chrome",
  "chromium",
  "firefox",
  "safari",
  "brave",
  "arc",
  "electron",
  "code helper",
  "cursor",
  "windsurf",
  "zed",
  "copilot",
  "tsserver",
  "rust-analyzer",
  "gopls",
  "clangd",
  "pylsp",
  "sourcekit",
  "jetbrains",
  "pycharm",
  "webstorm",
  "intellij",
  "xcode",
  "spotify",
  "discord",
  "slack",
  "zoom",
  "steam",
  "raycast",
  "1password",
  "dropbox",
  "figma",
  "linear",
  "notion",
  "obsidian",
  "docker",
  "orbstack",
  "colima",
  "lima",
  "postgres",
  "mysqld",
  "redis-server",
  "mongod",
  "memcached",
  "convex",
  "nats-server",
  "rabbitmq",
  "clickhouse",
  "qdrant",
  "weaviate"
]

/** Dedicated web servers & dev-server binaries (always likely web previews). */
const DEDICATED_WEB_SERVER_PROCESSES: ReadonlySet<string> = new Set([
  "vite",
  "next",
  "next-server",
  "nuxt",
  "remix",
  "astro",
  "svelte",
  "webpack",
  "esbuild",
  "parcel",
  "turbopack",
  "rspack",
  "storybook",
  "wrangler",
  "workerd",
  "http-server",
  "serve",
  "live-server",
  "browser-sync",
  "uvicorn",
  "gunicorn",
  "hypercorn",
  "flask",
  "django",
  "fastapi",
  "streamlit",
  "gradio",
  "jupyter",
  "rails",
  "puma",
  "unicorn",
  "thin",
  "jekyll",
  "hugo",
  "trunk",
  "nginx",
  "caddy",
  "httpd",
  "apache2",
  "lighttpd",
  "traefik",
  "php-fpm"
])

/** General developer runtimes (classified as web dev server on web ports or with HTML title). */
const DEV_RUNTIME_PROCESSES: ReadonlySet<string> = new Set([
  "node",
  "nodejs",
  "bun",
  "deno",
  "tsx",
  "ts-node",
  "pnpm",
  "npm",
  "yarn",
  "python",
  "python3",
  "ruby",
  "go",
  "air",
  "cargo",
  "dx",
  "php",
  "java",
  "gradle",
  "mvn",
  "dotnet",
  "beam.smp",
  "elixir",
  "mix"
])

/**
 * Normalizes `lsof` process names (decoding `\x20` hex escapes and trimming
 * version suffixes like `python3.12` -> `python3`).
 */
export const normalizeDiscoveredProcessName = (raw: string | null | undefined): string => {
  if (!raw) return ""
  const decoded = raw.replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  )
  return decoded.trim().toLowerCase()
}

const stripRuntimeVersionSuffix = (normalized: string): string => {
  if (/^python3(?:\.\d+)*$/.test(normalized)) return "python3"
  if (/^python(?:\d+(?:\.\d+)*)?$/.test(normalized)) return "python"
  if (/^ruby(?:\d+(?:\.\d+)*)?$/.test(normalized)) return "ruby"
  if (/^php(?:\d+(?:\.\d+)*)?$/.test(normalized)) return "php"
  if (/^node(?:\d+)?$/.test(normalized)) return "node"
  return normalized
}

export const isLikelyWebPort = (port: number): boolean =>
  COMMON_DEV_SERVER_PORTS.has(port) || (port >= 1024 && port < 49152 && !DEFAULT_BLOCKED_PREVIEW_PORTS.has(port))

/**
 * Classifies a discovered listening loopback port as either a likely web/dev server
 * (`dev_server`) or a background system/IDE/LSP/daemon port (`system`), returning a
 * relevance score for deterministic ranking.
 */
export const classifyDiscoveredServer = (
  server: DiscoveredPreviewServer
): ClassifiedDiscoveredServer => {
  const norm = normalizeDiscoveredProcessName(server.processName)
  const canonical = stripRuntimeVersionSuffix(norm)
  const hasHtmlTitle = typeof server.title === "string" && server.title.trim().length > 0
  const isCommonPort = COMMON_DEV_SERVER_PORTS.has(server.port)
  const isWebPort = isLikelyWebPort(server.port)

  // 1. Explicit system/IDE/LSP/desktop daemon denylist always wins
  if (norm.length > 0) {
    for (const pattern of SYSTEM_OR_DAEMON_PROCESS_PATTERNS) {
      if (norm === pattern || norm.includes(pattern)) {
        return {
          server,
          category: "system",
          score: 5,
          reason: `background process (${server.processName})`
        }
      }
    }
  }

  // 2. Dedicated web framework / dev server binary
  if (
    canonical.length > 0 &&
    (DEDICATED_WEB_SERVER_PROCESSES.has(canonical) ||
      canonical.startsWith("next-") ||
      canonical.startsWith("vite"))
  ) {
    const score = (isCommonPort ? 110 : isWebPort ? 95 : 80) + (hasHtmlTitle ? 20 : 0)
    return {
      server,
      category: "dev_server",
      score,
      reason: `web server (${server.processName})`
    }
  }

  // 3. Developer runtime on a web port (or serving an HTML title)
  if (canonical.length > 0 && DEV_RUNTIME_PROCESSES.has(canonical)) {
    if (isCommonPort || isWebPort || hasHtmlTitle) {
      const score = (isCommonPort ? 100 : isWebPort ? 80 : 65) + (hasHtmlTitle ? 20 : 0)
      return {
        server,
        category: "dev_server",
        score,
        reason: `dev runtime (${server.processName})`
      }
    }
    return {
      server,
      category: "system",
      score: 20,
      reason: `ephemeral runtime port (${server.processName}:${server.port})`
    }
  }

  // 4. Unknown or absent process name (e.g. Linux /proc/net/tcp without pid lookup)
  if (hasHtmlTitle && isWebPort) {
    return {
      server,
      category: "dev_server",
      score: isCommonPort ? 85 : 65,
      reason: "responding with HTML title"
    }
  }

  if (norm.length === 0 && isCommonPort) {
    return {
      server,
      category: "dev_server",
      score: 60,
      reason: `common dev port :${server.port}`
    }
  }

  return {
    server,
    category: "system",
    score: 10,
    reason: norm.length > 0 ? `unrecognized process (${server.processName})` : `port :${server.port}`
  }
}

/**
 * Partitions and ranks discovered loopback servers into primary likely web dev servers
 * and secondary background/system ports.
 */
export const partitionDiscoveredServers = (
  servers: ReadonlyArray<DiscoveredPreviewServer>
): PartitionedDiscoveredServers => {
  const classified = servers.map(classifyDiscoveredServer)
  const devServers = classified
    .filter((item) => item.category === "dev_server")
    .sort((a, b) => b.score - a.score || a.server.port - b.server.port)
  const systemServers = classified
    .filter((item) => item.category === "system")
    .sort((a, b) => a.server.port - b.server.port)
  return {
    devServers,
    systemServers,
    all: [...devServers, ...systemServers]
  }
}

// ---- Inline `html_render` Protocol, Strict CSP & Monochrome Theme ----

export const HTML_RENDER_FENCE_LANG = "openagents-html-render"
export const HTML_RENDER_MIN_HEIGHT = 80
export const HTML_RENDER_MAX_HEIGHT = 2000
export const HTML_RENDER_DEFAULT_HEIGHT = 320
export const HTML_RENDER_MAX_TITLE_LENGTH = 180
export const HTML_RENDER_MAX_HTML_BYTES = 2 * 1024 * 1024
export const HTML_RENDER_MAX_ASSET_BYTES = 1024 * 1024
export const HTML_RENDER_MAX_TOTAL_BYTES = 4 * 1024 * 1024

export interface HtmlRenderArtifact {
  readonly id: string
  readonly title: string
  readonly html: string
  readonly height: number
  readonly width?: number | undefined
  readonly verified: boolean
  readonly verifiedBy: "chromium" | "static"
  readonly consoleErrors: ReadonlyArray<string>
  readonly inlinedAssets: number
  readonly csp: string
  readonly createdAtMs: number
}

export const clampHtmlRenderHeight = (height: number): number => {
  if (!Number.isFinite(height)) return HTML_RENDER_DEFAULT_HEIGHT
  return Math.max(HTML_RENDER_MIN_HEIGHT, Math.min(HTML_RENDER_MAX_HEIGHT, Math.round(height)))
}

/**
 * Strict default-deny Content-Security-Policy for inline `html_render` iframes:
 * - Zero outbound network access (`connect-src 'none'`, `font-src 'none'`, `frame-src 'none'`)
 * - Images restricted strictly to inlined `data:` URIs (`img-src data:`)
 * - Forms, objects, and base-uri strictly disabled
 * - Paired with `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` (NEVER `allow-same-origin`)
 */
export const buildHtmlRenderCsp = (): string =>
  [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data:",
    "font-src 'none'",
    "connect-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'"
  ].join("; ")

/**
 * OpenAgents monochrome black-and-white CSS theme variables injected into every
 * inline `html_render` reply so visual diagrams/charts match Institute Noir & Light mode.
 */
export const MONOCHROME_HTML_RENDER_THEME_DARK: Readonly<Record<string, string>> = {
  "--bg-surface": "#09090a",
  "--bg-surface-secondary": "#111113",
  "--bg-surface-elevated": "#18181b",
  "--text-primary": "#f3f2ee",
  "--text-secondary": "rgba(255, 255, 255, 0.64)",
  "--text-tertiary": "rgba(255, 255, 255, 0.42)",
  "--border-default": "rgba(255, 255, 255, 0.14)",
  "--border-subtle": "rgba(255, 255, 255, 0.08)",
  "--border-strong": "rgba(255, 255, 255, 0.24)",
  "--background": "#09090a",
  "--foreground": "#f3f2ee",
  "--card": "#111113",
  "--card-foreground": "#f3f2ee",
  "--muted": "#161618",
  "--muted-foreground": "rgba(255, 255, 255, 0.58)",
  "--border": "rgba(255, 255, 255, 0.14)",
  "--primary": "#f3f2ee",
  "--primary-foreground": "#09090a",
  "--accent": "#242427",
  "--accent-foreground": "#f3f2ee",
  "--radius": "0.5rem",
  "--font-sans": 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
  "--font-mono": 'ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, monospace'
}

export const MONOCHROME_HTML_RENDER_THEME_LIGHT: Readonly<Record<string, string>> = {
  "--bg-surface": "#ffffff",
  "--bg-surface-secondary": "#f6f6f7",
  "--bg-surface-elevated": "#ffffff",
  "--text-primary": "#0a0a0b",
  "--text-secondary": "rgba(10, 10, 11, 0.64)",
  "--text-tertiary": "rgba(10, 10, 11, 0.42)",
  "--border-default": "rgba(10, 10, 11, 0.14)",
  "--border-subtle": "rgba(10, 10, 11, 0.08)",
  "--border-strong": "rgba(10, 10, 11, 0.24)",
  "--background": "#ffffff",
  "--foreground": "#0a0a0b",
  "--card": "#f6f6f7",
  "--card-foreground": "#0a0a0b",
  "--muted": "#f0f0f2",
  "--muted-foreground": "rgba(10, 10, 11, 0.58)",
  "--border": "rgba(10, 10, 11, 0.14)",
  "--primary": "#0a0a0b",
  "--primary-foreground": "#ffffff",
  "--accent": "#e9e9ec",
  "--accent-foreground": "#0a0a0b",
  "--radius": "0.5rem",
  "--font-sans": 'ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
  "--font-mono": 'ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, monospace'
}

const VIEWPORT_HEIGHT_UNIT_RE =
  /(?<![\w.+/\\-])[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?[sld]?v(?:h|b|max)(?![\w-])/i

const HTML_STYLE_BLOCK_RE =
  /<style(?=[\s/>])[^>]*>([\s\S]*?)(?:<\/style\s*>|$)|\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi

export type HtmlRenderValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "html_render_invalid"; readonly error: string }

/**
 * Validates raw HTML before rendering inline:
 * - Rejects empty or oversized documents (> 2 MiB raw HTML)
 * - Rejects viewport-height CSS units (`vh`, `svh`, `lvh`, `dvh`, `vb`, `vmax`)
 *   that cause auto-sizing inline iframes to grow infinitely
 */
export const validateHtmlRenderSource = (rawHtml: string): HtmlRenderValidationResult => {
  if (typeof rawHtml !== "string" || rawHtml.trim().length === 0) {
    return { ok: false, code: "html_render_invalid", error: "HTML content is required." }
  }
  const bytes = utf8Encoder.encode(rawHtml).byteLength
  if (bytes > HTML_RENDER_MAX_HTML_BYTES) {
    return {
      ok: false,
      code: "html_render_invalid",
      error: `HTML document exceeds ${Math.round(HTML_RENDER_MAX_HTML_BYTES / 1024)} KiB limit.`
    }
  }
  HTML_STYLE_BLOCK_RE.lastIndex = 0
  for (const match of rawHtml.matchAll(HTML_STYLE_BLOCK_RE)) {
    const css = match[1] ?? match[2] ?? match[3] ?? ""
    // Strip CSS comments and quoted strings before checking for viewport height units
    const stripped = css
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""')
    const found = VIEWPORT_HEIGHT_UNIT_RE.exec(stripped)
    if (found) {
      return {
        ok: false,
        code: "html_render_invalid",
        error: `Inline HTML render cannot use viewport height unit "${found[0]}". Use intrinsic content height or fixed pixel heights instead.`
      }
    }
  }
  return { ok: true }
}

const escapeHtmlAttr = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

const cssVarsBlock = (vars: Readonly<Record<string, string>>): string =>
  Object.entries(vars)
    .map(([k, v]) => `${k}:${v};`)
    .join("")

const HTML_RENDER_RESIZE_BOOTSTRAP = `<script>(function(){if(window.parent===window)return;var last=0;var send=function(){var r=document.documentElement;var b=document.body;var h=Math.ceil(Math.max(b?b.scrollHeight:0,r?r.scrollHeight:0,r?r.getBoundingClientRect().height:0));if(h>0&&h!==last){last=h;window.parent.postMessage({jsonrpc:"2.0",method:"ui/size-changed",params:{height:h}},"*");}};if(typeof ResizeObserver==="function"){var ro=new ResizeObserver(send);ro.observe(document.documentElement);document.addEventListener("DOMContentLoaded",function(){if(document.body)ro.observe(document.body);send();});}window.addEventListener("load",send);setTimeout(send,60);document.addEventListener("click",function(e){var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;if(!a)return;var href=a.getAttribute("href")||"";if(/^https:\\/\\//i.test(href)){e.preventDefault();window.parent.postMessage({jsonrpc:"2.0",method:"ui/open-link",params:{url:href}},"*");}},true);})();</script>`

/**
 * Wraps raw HTML with:
 *  1. Strict default-deny CSP `<meta>` (always prepended first in `<head>`),
 *  2. OpenAgents monochrome B&W CSS variables (dark + light media/theme support),
 *  3. Safe resize & link `postMessage` bootstrap.
 */
export const prepareMonochromeHtmlRenderDocument = (
  rawHtml: string,
  opts?: { readonly theme?: "dark" | "light" | undefined }
): string => {
  const csp = buildHtmlRenderCsp()
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(csp)}">`
  const theme = opts?.theme ?? "dark"
  const activeVars =
    theme === "light" ? MONOCHROME_HTML_RENDER_THEME_LIGHT : MONOCHROME_HTML_RENDER_THEME_DARK
  const styleBlock = `<style id="oa-html-render-theme">:root{color-scheme:${theme};${cssVarsBlock(activeVars)}}html{box-sizing:border-box;background:var(--bg-surface);color:var(--text-primary);font-family:var(--font-sans);font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased}*,*::before,*::after{box-sizing:inherit}body{margin:0;padding:12px;background:transparent;color:var(--text-primary)}code,pre,kbd{font-family:var(--font-mono)}</style>`
  const headInjection = `${cspMeta}<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${styleBlock}${HTML_RENDER_RESIZE_BOOTSTRAP}`

  // Remove any author-provided CSP meta tags so only our strict policy governs the document
  const sanitized = rawHtml.replace(
    /<meta\b[^>]*http-equiv\s*=\s*(?:"content-security-policy"|'content-security-policy'|content-security-policy)[^>]*>/gi,
    ""
  )

  const headMatch = /<head(\s[^>]*)?>/i.exec(sanitized)
  if (headMatch) {
    const insertAt = headMatch.index + headMatch[0].length
    return `${sanitized.slice(0, insertAt)}\n${headInjection}\n${sanitized.slice(insertAt)}`
  }
  const htmlMatch = /<html(\s[^>]*)?>/i.exec(sanitized)
  if (htmlMatch) {
    const insertAt = htmlMatch.index + htmlMatch[0].length
    return `${sanitized.slice(0, insertAt)}<head>${headInjection}</head>${sanitized.slice(insertAt)}`
  }
  return `<!doctype html><html><head>${headInjection}</head><body>${sanitized}</body></html>`
}

/**
 * Validates image file magic bytes (PNG, JPEG, GIF, WEBP, SVG) so local asset
 * embedding can NEVER inline a renamed secret file (e.g., `.env` renamed to `.png`).
 */
export const isImageMagicBytes = (bytes: Uint8Array): boolean => {
  if (bytes.byteLength < 4) return false
  // PNG: 89 50 4E 47
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true
  // GIF: GIF8
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return true
  // WEBP: RIFF....WEBP
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return true
  }
  // SVG text check
  const headText = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.byteLength, 1024))).trimStart()
  if (/^(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(headText)) {
    return true
  }
  return false
}

export const imageMimeForExtension = (filePath: string): string | null => {
  const dot = filePath.lastIndexOf(".")
  if (dot < 0) return null
  const ext = filePath.slice(dot + 1).toLowerCase()
  switch (ext) {
    case "png":
      return "image/png"
    case "jpg":
    case "jpeg":
      return "image/jpeg"
    case "gif":
      return "image/gif"
    case "webp":
      return "image/webp"
    case "svg":
      return "image/svg+xml"
    default:
      return null
  }
}

// ---- Markdown Embedded `html_render` Block Codec ----

export const formatHtmlRenderBlock = (artifact: HtmlRenderArtifact): string =>
  `\`\`\`${HTML_RENDER_FENCE_LANG}\n${JSON.stringify(artifact)}\n\`\`\``

export interface ExtractedHtmlRenderContent {
  readonly textWithoutBlocks: string
  readonly renders: ReadonlyArray<HtmlRenderArtifact>
}

const HTML_RENDER_FENCE_RE = /```openagents-html-render\s*\r?\n([\s\S]*?)\r?\n```/g

export const extractHtmlRenderBlocks = (markdown: string): ExtractedHtmlRenderContent => {
  if (!markdown.includes(HTML_RENDER_FENCE_LANG)) {
    return { textWithoutBlocks: markdown, renders: [] }
  }
  const renders: Array<HtmlRenderArtifact> = []
  const cleaned = markdown.replace(HTML_RENDER_FENCE_RE, (full, body: string) => {
    try {
      const parsed = JSON.parse(body.trim()) as Record<string, unknown>
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed) ||
        typeof parsed["html"] !== "string" ||
        parsed["html"].trim().length === 0
      ) {
        return full
      }
      const id =
        typeof parsed["id"] === "string" && parsed["id"].trim().length > 0
          ? parsed["id"].trim()
          : `hr_${renders.length + 1}`
      const title =
        typeof parsed["title"] === "string" && parsed["title"].trim().length > 0
          ? parsed["title"].trim().slice(0, HTML_RENDER_MAX_TITLE_LENGTH)
          : "Visual Reply"
      const height = clampHtmlRenderHeight(
        typeof parsed["height"] === "number" ? parsed["height"] : HTML_RENDER_DEFAULT_HEIGHT
      )
      const width =
        typeof parsed["width"] === "number" && Number.isFinite(parsed["width"])
          ? Math.round(parsed["width"])
          : undefined
      const verified = parsed["verified"] === true
      const verifiedBy = parsed["verifiedBy"] === "chromium" ? "chromium" : "static"
      const consoleErrors = Array.isArray(parsed["consoleErrors"])
        ? parsed["consoleErrors"].filter((e): e is string => typeof e === "string").slice(0, 20)
        : []
      const inlinedAssets =
        typeof parsed["inlinedAssets"] === "number" && Number.isFinite(parsed["inlinedAssets"])
          ? Math.max(0, Math.floor(parsed["inlinedAssets"]))
          : 0
      const createdAtMs =
        typeof parsed["createdAtMs"] === "number" && Number.isFinite(parsed["createdAtMs"])
          ? parsed["createdAtMs"]
          : Date.now()
      renders.push({
        id,
        title,
        html: parsed["html"],
        height,
        ...(width !== undefined ? { width } : {}),
        verified,
        verifiedBy,
        consoleErrors,
        inlinedAssets,
        csp: buildHtmlRenderCsp(),
        createdAtMs
      })
      return ""
    } catch {
      return full
    }
  })
  return {
    textWithoutBlocks: cleaned.replace(/\n{3,}/g, "\n\n").trim(),
    renders
  }
}

/**
 * Formats attached preview ContextChips into a clean structured block prepended
 * to the user's message so agents receive exact URL, selector, region, and notes.
 */
export const formatPreviewContextChipsForPrompt = (
  chips: ReadonlyArray<PreviewContextChip>,
  prompt: string
): string => {
  if (chips.length === 0) return prompt
  const lines: Array<string> = ["[Attached Preview Context]"]
  for (const chip of chips) {
    const parts: Array<string> = [`- (${chip.kind}) ${chip.label}`, `URL: ${chip.url}`]
    if (chip.selector) parts.push(`Selector: \`${chip.selector}\``)
    if (chip.tagName) parts.push(`Tag: <${chip.tagName}>`)
    if (chip.rect) {
      parts.push(
        `Rect: x=${Math.round(chip.rect.x)}, y=${Math.round(chip.rect.y)}, w=${Math.round(chip.rect.width)}, h=${Math.round(chip.rect.height)}`
      )
    }
    if (chip.textPreview) parts.push(`Text: "${chip.textPreview.slice(0, 140)}"`)
    if (chip.note) parts.push(`Note: ${chip.note}`)
    lines.push(parts.join(" | "))
  }
  const trimmedPrompt = prompt.trim()
  return trimmedPrompt.length > 0 ? `${lines.join("\n")}\n\n${trimmedPrompt}` : lines.join("\n")
}
