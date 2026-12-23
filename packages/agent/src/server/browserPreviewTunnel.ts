/**
 * Ticketed Remote `localhost` Dev-Server Preview Tunnel (`/api/browser-tunnel` & `/_preview/:port/*`)
 * with DNS-Pinned Loopback-Only SSRF Egress Guard (`#15049`).
 *
 * Security invariants:
 * 1. Target port MUST be an integer in `1024..65535` AND MUST NOT equal `daemonPort` (or any
 *    bound `PairedNetworkGateway` port), preventing preview sheets from looping back into `PsionicApi`.
 * 2. Outbound HTTP and WebSocket `upgrade` sockets connect EXCLUSIVELY to literal `127.0.0.1`
 *    or `::1` via a pinned `lookup` callback (`0` OS DNS resolution on egress — immune to DNS
 *    rebinding, `169.254.169.254` cloud metadata, RFC 1918 LAN IPs, IPv4-mapped IPv6, and
 *    octal/hex/decimal IPv4 encodings).
 * 3. `POST /api/session/:sessionID/preview-ticket` mints a `30 s` (`30_000 ms`) single-use
 *    HMAC-SHA256 ticket (`ppt1.*`) bound to `(sessionID, port, nonce)`.
 * 4. `GET /api/browser-tunnel?ticket=...` atomically consumes the single-use nonce (`409` on replay),
 *    sets a port-scoped `HttpOnly; SameSite=Strict; Path=/_preview/<port>/` cookie (`ppc1.*`)
 *    with `Content-Security-Policy: frame-ancestors 'self' psionic:`, and redirects (`302`) to
 *    `/_preview/<port><path>` so the paired host's `pss1.*` bearer token NEVER enters preview URLs,
 *    cookies, headers, or DOM JavaScript.
 */
import crypto from "node:crypto"
import http from "node:http"
import net from "node:net"

export const PREVIEW_TICKET_TTL_MS = 30_000 as const
export const PREVIEW_COOKIE_MAX_AGE_SECONDS = 3_600 as const
export const MIN_PREVIEW_PORT = 1024 as const
export const MAX_PREVIEW_PORT = 65535 as const
export const PREVIEW_CSP_HEADER = "frame-ancestors 'self' psionic:" as const

const PREVIEW_TICKET_HMAC_LABEL = "psionic-preview-ticket-v1"
const PREVIEW_COOKIE_HMAC_LABEL = "psionic-preview-cookie-v1"
const MAX_PENDING_PREVIEW_TICKETS = 512
const COMPARE_KEY = crypto.randomBytes(32)

function constantTimeEqualStrings(a: string, b: string): boolean {
  const macA = crypto.createHmac("sha256", COMPARE_KEY).update(a, "utf8").digest()
  const macB = crypto.createHmac("sha256", COMPARE_KEY).update(b, "utf8").digest()
  return a.length === b.length && crypto.timingSafeEqual(macA, macB)
}

function deriveLabeledKey(masterSecret: string, label: string): Buffer {
  return crypto.createHmac("sha256", masterSecret).update(label, "utf8").digest()
}

export function previewCookieNameForPort(port: number): string {
  return `psionic_preview_${port}`
}

export function isStrictPinnedLoopbackIp(rawIp: string): rawIp is "127.0.0.1" | "::1" {
  const trimmed = rawIp.trim().toLowerCase()
  return trimmed === "127.0.0.1" || trimmed === "::1"
}

export type PreviewTargetValidationResult =
  | {
      readonly ok: true
      readonly port: number
      readonly normalizedPath: string
      readonly preferredFamily: 4 | 6
    }
  | {
      readonly ok: false
      readonly status: 400 | 403
      readonly reason:
        | "invalid_port"
        | "forbidden_daemon_port"
        | "forbidden_host"
        | "invalid_path"
        | "dns_rebinding_blocked"
      readonly message: string
    }

export interface ValidatePreviewTargetInput {
  readonly port: number
  readonly host?: string | undefined
  readonly targetUrl?: string | undefined
  readonly path?: string | undefined
  readonly forbiddenPorts?: Iterable<number> | undefined
  /**
   * Optional test-only hook simulating a DNS lookup result for `localhost` to prove
   * fail-closed `403` rejection of DNS-rebinding responses (`169.254.169.254`, `192.168.*`, etc.).
   */
  readonly simulatedResolvedIp?: string | undefined
}

function canonicalizeSingleRootPathname(rawPathname: string): string {
  let pathname = new URL(rawPathname.replace(/^\/+/, "/"), "http://127.0.0.1").pathname.replace(
    /^\/+/,
    "/"
  )
  let guard = 0
  while (
    guard < 8 &&
    (pathname.startsWith("//") ||
      pathname.includes("/./") ||
      pathname.includes("/../") ||
      pathname.endsWith("/.") ||
      pathname.endsWith("/.."))
  ) {
    pathname = new URL(pathname.replace(/^\/+/, "/"), "http://127.0.0.1").pathname.replace(
      /^\/+/,
      "/"
    )
    guard += 1
  }
  return pathname || "/"
}

function traversesAboveRoot(rawPathname: string): boolean {
  const normalized = rawPathname.replace(/%2e/gi, ".").replace(/^\/+/, "")
  let depth = 0
  for (const seg of normalized.split("/")) {
    if (seg === "" || seg === ".") continue
    if (seg === "..") {
      if (depth === 0) return true
      depth -= 1
    } else {
      depth += 1
    }
  }
  return false
}

export function sanitizePreviewSubpath(rawPath: string | undefined): string | undefined {
  if (rawPath === undefined || rawPath === "") return "/"
  const trimmed = rawPath.trim()
  if (!trimmed.startsWith("/")) return undefined
  // Reject protocol-relative `//evil.com`, backslashes, and ASCII controls
  if (trimmed.startsWith("//") || /[\u0000-\u0020\u007f\\]/.test(trimmed)) {
    return undefined
  }
  const hashIdx = trimmed.indexOf("#")
  const beforeHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed
  const hashPart = hashIdx >= 0 ? trimmed.slice(hashIdx) : ""
  const qIdx = beforeHash.indexOf("?")
  const rawPathname = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash
  const searchPart = qIdx >= 0 ? beforeHash.slice(qIdx) : ""

  let decodedPathname: string
  try {
    decodedPathname = decodeURIComponent(rawPathname)
  } catch {
    return undefined
  }
  if (/[\u0000-\u001f\u007f\\]/.test(decodedPathname)) {
    return undefined
  }
  if (/%2f/i.test(rawPathname) && (decodedPathname.includes("/..") || decodedPathname.includes("/."))) {
    return undefined
  }
  const prePathname = rawPathname.replace(/%2e/gi, ".").replace(/^\/+/, "/")
  let canonPathname: string
  let canonSearch: string
  try {
    const parsed = new URL(`${prePathname}${searchPart}`, "http://127.0.0.1")
    canonPathname = canonicalizeSingleRootPathname(parsed.pathname)
    canonSearch = parsed.search
  } catch {
    return undefined
  }
  if (!canonPathname.startsWith("/") || canonPathname.startsWith("//")) {
    return undefined
  }
  return `${canonPathname}${canonSearch}${hashPart}`
}

/**
 * Enforces strict loopback-only (`127.0.0.1` / `[::1]` / `localhost`), unprivileged user
 * port (`1024..65535`), and non-daemon-port confinement (`403` on any SSRF attempt).
 */
export function validatePreviewTarget(input: ValidatePreviewTargetInput): PreviewTargetValidationResult {
  let effectiveHost = input.host
  let effectivePort = input.port
  let effectivePath = input.path

  if (input.targetUrl !== undefined) {
    const rawTarget = input.targetUrl.trim()
    if (!rawTarget || /[\u0000-\u0020\u007f\\]/.test(rawTarget)) {
      return {
        ok: false,
        status: 403,
        reason: "forbidden_host",
        message: "Malformed target URL"
      }
    }
    const rawSchemeAuth = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)(?:[/?#]|$)/.exec(rawTarget)
    if (!rawSchemeAuth || rawSchemeAuth[1]!.toLowerCase() !== "http") {
      return {
        ok: false,
        status: 403,
        reason: "forbidden_host",
        message: "Preview tunnel permits plain loopback http:// targets only"
      }
    }
    const rawAuthority = rawSchemeAuth[2]!
    if (!rawAuthority || rawAuthority.includes("@")) {
      return {
        ok: false,
        status: 403,
        reason: "forbidden_host",
        message: "Preview tunnel refuses non-loopback or credentialed authority"
      }
    }
    // Enforce exact literal host text BEFORE `new URL(rawTarget)` normalizes decimal/hex/octal IPv4!
    const strictRawHostPort = /^(\[::1\]|127\.0\.0\.1|localhost):(\d+)$/i.exec(rawAuthority)
    if (!strictRawHostPort) {
      const hostOnlyLower = rawAuthority.replace(/:\d*$/, "").toLowerCase()
      if (
        hostOnlyLower === "127.0.0.1" ||
        hostOnlyLower === "localhost" ||
        hostOnlyLower === "[::1]"
      ) {
        return {
          ok: false,
          status: 403,
          reason: "invalid_port",
          message: "Explicit user port (1024..65535) is required"
        }
      }
      return {
        ok: false,
        status: 403,
        reason: "forbidden_host",
        message: `Preview tunnel refuses non-loopback or non-canonical host '${rawAuthority}'`
      }
    }
    let parsed: URL
    try {
      parsed = new URL(rawTarget)
    } catch {
      return {
        ok: false,
        status: 403,
        reason: "forbidden_host",
        message: "Invalid target URL"
      }
    }
    if (parsed.protocol !== "http:" || parsed.username || parsed.password) {
      return {
        ok: false,
        status: 403,
        reason: "forbidden_host",
        message: "Preview tunnel permits plain loopback http:// targets only"
      }
    }
    effectiveHost = strictRawHostPort[1]!.toLowerCase()
    effectivePort = Number.parseInt(strictRawHostPort[2]!, 10)
    effectivePath = `${parsed.pathname || "/"}${parsed.search || ""}`
  }

  let preferredFamily: 4 | 6 = 4
  if (effectiveHost !== undefined && effectiveHost.trim().length > 0) {
    const lowerHost = effectiveHost.trim().toLowerCase()
    if (lowerHost === "127.0.0.1") {
      preferredFamily = 4
    } else if (lowerHost === "::1" || lowerHost === "[::1]") {
      preferredFamily = 6
    } else if (lowerHost === "localhost") {
      preferredFamily = 4
    } else {
      return {
        ok: false,
        status: 403,
        reason: "forbidden_host",
        message: `Preview tunnel refuses non-loopback host '${effectiveHost}'`
      }
    }
  }

  if (input.simulatedResolvedIp !== undefined && !isStrictPinnedLoopbackIp(input.simulatedResolvedIp)) {
    return {
      ok: false,
      status: 403,
      reason: "dns_rebinding_blocked",
      message: `Blocked DNS-rebound non-loopback address '${input.simulatedResolvedIp}'`
    }
  }

  if (
    typeof effectivePort !== "number" ||
    !Number.isInteger(effectivePort) ||
    effectivePort < MIN_PREVIEW_PORT ||
    effectivePort > MAX_PREVIEW_PORT
  ) {
    return {
      ok: false,
      status: 403,
      reason: "invalid_port",
      message: `Preview target port must be an integer in ${MIN_PREVIEW_PORT}..${MAX_PREVIEW_PORT}`
    }
  }

  if (input.forbiddenPorts) {
    for (const forbidden of input.forbiddenPorts) {
      if (forbidden === effectivePort) {
        return {
          ok: false,
          status: 403,
          reason: "forbidden_daemon_port",
          message: `Preview tunnel refuses daemon/gateway port ${effectivePort}`
        }
      }
    }
  }

  const normalizedPath = sanitizePreviewSubpath(effectivePath)
  if (!normalizedPath) {
    return {
      ok: false,
      status: 400,
      reason: "invalid_path",
      message: "Preview path must begin with a single '/'"
    }
  }

  return {
    ok: true,
    port: effectivePort,
    normalizedPath,
    preferredFamily
  }
}

interface PendingPreviewTicketSlot {
  readonly nonce: string
  readonly sessionID: string
  readonly port: number
  readonly path: string
  readonly expiresAtMs: number
  consumed: boolean
}

export interface MintedPreviewTicket {
  readonly ok: true
  readonly ticket: string
  readonly sessionID: string
  readonly port: number
  readonly path: string
  readonly expiresAtMs: number
  readonly expiresAt: string
  readonly redeemPath: string
}

export type RedeemedPreviewTicketOutcome =
  | {
      readonly ok: true
      readonly port: number
      readonly sessionID: string
      readonly redirectLocation: string
      readonly setCookieHeader: string
    }
  | {
      readonly ok: false
      readonly status: 400 | 403 | 404 | 409 | 410
      readonly message: string
    }

export class BrowserPreviewTunnelCoordinator {
  private readonly pendingTickets = new Map<string, PendingPreviewTicketSlot>()

  private pruneExpired(nowMs: number): void {
    for (const [nonce, slot] of this.pendingTickets.entries()) {
      if (slot.expiresAtMs <= nowMs) {
        this.pendingTickets.delete(nonce)
      }
    }
    while (this.pendingTickets.size >= MAX_PENDING_PREVIEW_TICKETS) {
      const oldestKey = this.pendingTickets.keys().next().value
      if (oldestKey === undefined) break
      this.pendingTickets.delete(oldestKey)
    }
  }

  mintTicket(options: {
    readonly masterSecret: string
    readonly sessionID: string
    readonly port: number
    readonly host?: string | undefined
    readonly targetUrl?: string | undefined
    readonly path?: string | undefined
    readonly forbiddenPorts?: Iterable<number> | undefined
    readonly nowMs?: number | undefined
  }): MintedPreviewTicket | { readonly ok: false; readonly status: 400 | 403; readonly message: string } {
    const check = validatePreviewTarget({
      port: options.port,
      host: options.host,
      targetUrl: options.targetUrl,
      path: options.path,
      forbiddenPorts: options.forbiddenPorts
    })
    if (!check.ok) {
      return { ok: false, status: check.status, message: check.message }
    }
    const sessionID = options.sessionID.trim()
    if (!sessionID || /[\u0000-\u0020\u007f]/.test(sessionID)) {
      return { ok: false, status: 400, message: "Valid sessionID is required" }
    }

    const nowMs = options.nowMs ?? Date.now()
    this.pruneExpired(nowMs)
    const expiresAtMs = nowMs + PREVIEW_TICKET_TTL_MS
    const expiresAt = new Date(expiresAtMs).toISOString()
    const nonce = crypto.randomBytes(16).toString("base64url")
    const key = deriveLabeledKey(options.masterSecret, PREVIEW_TICKET_HMAC_LABEL)
    const mac = crypto
      .createHmac("sha256", key)
      .update(`${expiresAtMs}\n${check.port}\n${nonce}\n${sessionID}`, "utf8")
      .digest("base64url")
    const ticket = `ppt1.${expiresAtMs}.${check.port}.${nonce}.${mac}`

    this.pendingTickets.set(nonce, {
      nonce,
      sessionID,
      port: check.port,
      path: check.normalizedPath,
      expiresAtMs,
      consumed: false
    })

    return {
      ok: true,
      ticket,
      sessionID,
      port: check.port,
      path: check.normalizedPath,
      expiresAtMs,
      expiresAt,
      redeemPath: `/api/browser-tunnel?ticket=${encodeURIComponent(ticket)}`
    }
  }

  redeemTicket(options: {
    readonly ticket: string | undefined
    readonly masterSecret: string
    readonly forbiddenPorts?: Iterable<number> | undefined
    readonly isSecureOrigin?: boolean | undefined
    readonly nowMs?: number | undefined
  }): RedeemedPreviewTicketOutcome {
    const raw = options.ticket?.trim() ?? ""
    if (!raw.startsWith("ppt1.")) {
      return { ok: false, status: 400, message: "Invalid preview ticket" }
    }
    const parts = raw.split(".")
    if (parts.length !== 5) {
      return { ok: false, status: 400, message: "Malformed preview ticket" }
    }
    const [, expStr, portStr, nonce, providedMac] = parts as [
      string,
      string,
      string,
      string,
      string
    ]
    if (!/^\d+$/.test(expStr) || !/^\d+$/.test(portStr) || !nonce || !providedMac) {
      return { ok: false, status: 400, message: "Malformed preview ticket fields" }
    }

    const expMs = Number(expStr)
    const port = Number.parseInt(portStr, 10)
    const nowMs = options.nowMs ?? Date.now()

    const slot = this.pendingTickets.get(nonce)
    if (!slot || slot.port !== port) {
      return { ok: false, status: 404, message: "Unknown or expired preview ticket" }
    }

    const key = deriveLabeledKey(options.masterSecret, PREVIEW_TICKET_HMAC_LABEL)
    const expectedMac = crypto
      .createHmac("sha256", key)
      .update(`${expStr}\n${port}\n${nonce}\n${slot.sessionID}`, "utf8")
      .digest("base64url")
    if (!constantTimeEqualStrings(providedMac, expectedMac)) {
      return { ok: false, status: 403, message: "Invalid preview ticket signature" }
    }

    if (expMs <= nowMs || slot.expiresAtMs <= nowMs) {
      this.pendingTickets.delete(nonce)
      return { ok: false, status: 410, message: "Preview ticket expired" }
    }

    if (slot.consumed) {
      return { ok: false, status: 409, message: "Preview ticket already consumed" }
    }

    const targetCheck = validatePreviewTarget({
      port,
      path: slot.path,
      forbiddenPorts: options.forbiddenPorts
    })
    if (!targetCheck.ok) {
      return { ok: false, status: targetCheck.status, message: targetCheck.message }
    }

    // Atomic single-use redemption
    slot.consumed = true

    const cookieValue = issuePreviewPortCookie({
      masterSecret: options.masterSecret,
      sessionID: slot.sessionID,
      port,
      nowMs
    })
    const cookieName = previewCookieNameForPort(port)
    const cookieAttrs = [
      `${cookieName}=${cookieValue}`,
      `Path=/_preview/${port}`,
      `Max-Age=${PREVIEW_COOKIE_MAX_AGE_SECONDS}`,
      "HttpOnly",
      "SameSite=Strict",
      ...(options.isSecureOrigin ? ["Secure"] : [])
    ]
    const redirectSubpath = targetCheck.normalizedPath.startsWith("/")
      ? targetCheck.normalizedPath
      : `/${targetCheck.normalizedPath}`

    return {
      ok: true,
      port,
      sessionID: slot.sessionID,
      redirectLocation: `/_preview/${port}${redirectSubpath}`,
      setCookieHeader: cookieAttrs.join("; ")
    }
  }
}

export function issuePreviewPortCookie(options: {
  readonly masterSecret: string
  readonly sessionID: string
  readonly port: number
  readonly nowMs?: number | undefined
  readonly maxAgeSeconds?: number | undefined
}): string {
  const nowMs = options.nowMs ?? Date.now()
  const ttlSec = Math.max(60, options.maxAgeSeconds ?? PREVIEW_COOKIE_MAX_AGE_SECONDS)
  const expSec = Math.floor(nowMs / 1000) + ttlSec
  const sidDigest = crypto
    .createHash("sha256")
    .update(options.sessionID, "utf8")
    .digest("base64url")
    .slice(0, 16)
  const key = deriveLabeledKey(options.masterSecret, PREVIEW_COOKIE_HMAC_LABEL)
  const mac = crypto
    .createHmac("sha256", key)
    .update(`${expSec}:${options.port}:${sidDigest}`, "utf8")
    .digest("base64url")
  return `ppc1.${expSec}.${options.port}.${sidDigest}.${mac}`
}

export function extractCookieValue(
  cookieHeader: string | undefined,
  cookieName: string
): string | undefined {
  if (!cookieHeader) return undefined
  const segments = cookieHeader.split(";")
  for (const rawSeg of segments) {
    const trimmed = rawSeg.trim()
    const eq = trimmed.indexOf("=")
    if (eq <= 0) continue
    if (trimmed.slice(0, eq).trim() === cookieName) {
      return trimmed.slice(eq + 1).trim()
    }
  }
  return undefined
}

export function verifyPreviewPortCookie(options: {
  readonly cookieHeader: string | undefined
  readonly port: number
  readonly masterSecret: string
  readonly forbiddenPorts?: Iterable<number> | undefined
  readonly nowMs?: number | undefined
}): boolean {
  const targetCheck = validatePreviewTarget({
    port: options.port,
    forbiddenPorts: options.forbiddenPorts
  })
  if (!targetCheck.ok) return false

  const rawCookie = extractCookieValue(
    options.cookieHeader,
    previewCookieNameForPort(options.port)
  )
  if (!rawCookie || !rawCookie.startsWith("ppc1.")) return false
  const parts = rawCookie.split(".")
  if (parts.length !== 5) return false
  const [, expStr, portStr, sidDigest, providedMac] = parts as [
    string,
    string,
    string,
    string,
    string
  ]
  if (!/^\d+$/.test(expStr) || portStr !== String(options.port) || !sidDigest || !providedMac) {
    return false
  }
  const key = deriveLabeledKey(options.masterSecret, PREVIEW_COOKIE_HMAC_LABEL)
  const expectedMac = crypto
    .createHmac("sha256", key)
    .update(`${expStr}:${options.port}:${sidDigest}`, "utf8")
    .digest("base64url")
  if (!constantTimeEqualStrings(providedMac, expectedMac)) return false
  const nowMs = options.nowMs ?? Date.now()
  return Number(expStr) * 1000 > nowMs
}

export function parsePreviewRoutePath(rawPathname: string): {
  readonly port: number
  readonly subpath: string
} | undefined {
  if (!rawPathname || /[\u0000-\u0020\u007f]/.test(rawPathname)) {
    return undefined
  }
  let decodedCheck: string
  try {
    decodedCheck = decodeURIComponent(rawPathname)
  } catch {
    return undefined
  }
  if (/[\u0000-\u001f\u007f]/.test(decodedCheck)) {
    return undefined
  }
  if (/%2f/i.test(rawPathname) && (decodedCheck.includes("/..") || decodedCheck.includes("/."))) {
    return undefined
  }
  const slashNormalized = rawPathname
    .replaceAll("\\", "/")
    .replace(/%5c/gi, "/")
    .replace(/%2e/gi, ".")
  const withLeadingSlash = slashNormalized.startsWith("/")
    ? slashNormalized.replace(/^\/+/, "/")
    : `/${slashNormalized}`
  let canonPathname: string
  try {
    canonPathname = canonicalizeSingleRootPathname(withLeadingSlash)
  } catch {
    return undefined
  }
  const m = /^\/_preview\/(\d+)(?:(\/.*))?$/.exec(canonPathname)
  if (!m) return undefined
  const port = Number.parseInt(m[1]!, 10)
  const subpath = m[2] && m[2].length > 0 ? m[2] : "/"
  return { port, subpath }
}

function scrubOutboundPreviewCookies(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined
  const kept: Array<string> = []
  for (const seg of cookieHeader.split(";")) {
    const trimmed = seg.trim()
    if (!trimmed) continue
    const eq = trimmed.indexOf("=")
    const name = (eq > 0 ? trimmed.slice(0, eq) : trimmed).trim().toLowerCase()
    if (name.startsWith("psionic_")) continue
    kept.push(trimmed)
  }
  return kept.length > 0 ? kept.join("; ") : undefined
}

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "authorization",
  "host",
  "content-length"
])

function createPinnedLoopbackLookup(ip: "127.0.0.1" | "::1"): net.LookupFunction {
  const family = ip === "127.0.0.1" ? 4 : 6
  return (_hostname, opts, cb) => {
    const wantAll = typeof opts === "object" && opts !== null && opts.all === true
    if (wantAll) {
      ;(cb as (err: NodeJS.ErrnoException | null, addresses: Array< { address: string; family: number }>) => void)(
        null,
        [{ address: ip, family }]
      )
    } else {
      cb(null, ip, family)
    }
  }
}

function injectPreviewBaseHrefIfNeeded(html: string, port: number): string {
  if (/<base\s/i.test(html)) return html
  const baseTag = `<base href="/_preview/${port}/">`
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (match) => `${match}${baseTag}`)
  }
  return `${baseTag}${html}`
}

export function rewriteUpstreamLocationHeader(
  location: string,
  port: number,
  forbiddenPorts?: Iterable<number>
): string | undefined {
  const trimmed = location.trim()
  if (
    !trimmed ||
    /[\u0000-\u001f\u007f\\]/.test(trimmed) ||
    trimmed.startsWith("//")
  ) {
    return undefined
  }
  if (
    !Number.isInteger(port) ||
    port < MIN_PREVIEW_PORT ||
    port > MAX_PREVIEW_PORT
  ) {
    return undefined
  }
  if (forbiddenPorts) {
    for (const fp of forbiddenPorts) {
      if (fp === port) return undefined
    }
  }
  const previewPrefix = `/_preview/${port}`
  const isExactPreviewBoundary = (p: string): boolean =>
    p === previewPrefix ||
    p.startsWith(`${previewPrefix}/`) ||
    p.startsWith(`${previewPrefix}?`) ||
    p.startsWith(`${previewPrefix}#`)

  // 1. Explicit scheme (`http://...`, `https://...`, `javascript:...`, `data:...`, etc.)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    const strictLoopback = /^http:\/\/(\[::1\]|127\.0\.0\.1|localhost)(?::(\d+))?([/?#].*)?$/i.exec(
      trimmed
    )
    if (!strictLoopback) {
      return undefined
    }
    const targetPort = strictLoopback[2] ? Number.parseInt(strictLoopback[2], 10) : 80
    if (targetPort !== port) {
      return undefined
    }
    const rawSuffix = strictLoopback[3] ?? "/"
    const normalizedSuffix = rawSuffix.startsWith("/") ? rawSuffix : `/${rawSuffix}`
    if (normalizedSuffix === "/_preview" || normalizedSuffix.startsWith("/_preview/")) {
      return rewriteUpstreamLocationHeader(normalizedSuffix, port, forbiddenPorts)
    }
    const pathBeforeQuery = normalizedSuffix.split(/[?#]/)[0] ?? "/"
    if (traversesAboveRoot(pathBeforeQuery)) {
      return undefined
    }
    const cleanSubpath = sanitizePreviewSubpath(normalizedSuffix)
    if (!cleanSubpath) return undefined
    return `${previewPrefix}${cleanSubpath}`
  }

  // 2. Root-relative path (`/dashboard`, `/_preview/<port>/...`, etc.)
  if (trimmed.startsWith("/")) {
    if (trimmed === "/_preview" || trimmed.startsWith("/_preview/")) {
      if (!isExactPreviewBoundary(trimmed)) {
        return undefined
      }
      const canonFull = sanitizePreviewSubpath(trimmed)
      if (!canonFull) return undefined
      const canonPathname = canonFull.split(/[?#]/)[0] ?? "/"
      if (canonPathname !== previewPrefix && !canonPathname.startsWith(`${previewPrefix}/`)) {
        return undefined
      }
      if (canonPathname === previewPrefix) {
        const rest = canonFull.slice(previewPrefix.length)
        return `${previewPrefix}/${rest}`
      }
      return canonFull
    }
    const pathBeforeQuery = trimmed.split(/[?#]/)[0] ?? "/"
    if (traversesAboveRoot(pathBeforeQuery)) {
      return undefined
    }
    const cleanSubpath = sanitizePreviewSubpath(trimmed)
    if (!cleanSubpath) return undefined
    return `${previewPrefix}${cleanSubpath}`
  }

  // 3. Relative path without leading slash (`login`, `./sub/page`, etc.)
  const relPathPart = trimmed.split(/[?#]/)[0] ?? ""
  try {
    const dec = decodeURIComponent(relPathPart)
    if (/[\u0000-\u001f\u007f\\]/.test(dec)) return undefined
    if (/%2f/i.test(relPathPart) && (dec.includes("..") || dec.includes("/."))) return undefined
  } catch {
    return undefined
  }
  if (traversesAboveRoot(`/${relPathPart}`)) {
    return undefined
  }
  const cleanRel = sanitizePreviewSubpath(`/${trimmed}`)
  if (!cleanRel) return undefined
  return `${previewPrefix}${cleanRel}`
}

/**
 * Proxies an authenticated `/_preview/<port>/*` HTTP `Request` strictly to pinned
 * loopback (`127.0.0.1:<port>`, with `::1:<port>` fallback on `ECONNREFUSED`).
 */
export async function proxyLoopbackPreviewHttp(
  request: Request,
  options: {
    readonly port: number
    readonly subpath: string
    readonly search: string
    readonly forbiddenPorts?: Iterable<number> | undefined
    readonly simulatedResolvedIp?: string | undefined
  }
): Promise<Response> {
  const targetCheck = validatePreviewTarget({
    port: options.port,
    path: `${options.subpath}${options.search}`,
    forbiddenPorts: options.forbiddenPorts,
    simulatedResolvedIp: options.simulatedResolvedIp
  })
  if (!targetCheck.ok) {
    return new Response(
      JSON.stringify({ _tag: "NonLoopbackForbiddenError", message: targetCheck.message }),
      {
        status: targetCheck.status,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy": PREVIEW_CSP_HEADER
        }
      }
    )
  }

  const method = request.method || "GET"
  let bodyBuf: Buffer | undefined
  if (method !== "GET" && method !== "HEAD") {
    const ab = await request.arrayBuffer()
    if (ab.byteLength > 0) {
      bodyBuf = Buffer.from(ab)
    }
  }

  const outHeaders: Record<string, string> = {
    host: `localhost:${options.port}`,
    "accept-encoding": "identity"
  }
  request.headers.forEach((value, key) => {
    const lower = key.toLowerCase()
    if (HOP_BY_HOP_HEADERS.has(lower) || lower === "cookie" || lower === "accept-encoding") {
      return
    }
    outHeaders[key] = value
  })
  const scrubbedCookies = scrubOutboundPreviewCookies(request.headers.get("cookie") ?? undefined)
  if (scrubbedCookies) {
    outHeaders["cookie"] = scrubbedCookies
  }
  if (bodyBuf) {
    outHeaders["content-length"] = String(bodyBuf.byteLength)
  }

  const attemptTarget = (ip: "127.0.0.1" | "::1"): Promise<{
    readonly status: number
    readonly headers: http.IncomingHttpHeaders
    readonly body: Buffer
  }> =>
    new Promise((resolve, reject) => {
      if (!isStrictPinnedLoopbackIp(ip)) {
        reject(new Error("Internal SSRF invariant violation"))
        return
      }
      const req = http.request(
        {
          host: ip,
          family: ip === "127.0.0.1" ? 4 : 6,
          port: options.port,
          method,
          path: targetCheck.normalizedPath,
          headers: outHeaders,
          lookup: createPinnedLoopbackLookup(ip),
          timeout: 15_000
        },
        (res) => {
          const chunks: Array<Buffer> = []
          res.on("data", (c: Buffer) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
          res.on("end", () => {
            resolve({
              status: res.statusCode ?? 502,
              headers: res.headers,
              body: Buffer.concat(chunks)
            })
          })
          res.on("error", reject)
        }
      )
      req.on("timeout", () => {
        req.destroy(new Error("Upstream loopback dev server timed out"))
      })
      req.on("error", reject)
      if (bodyBuf) req.write(bodyBuf)
      req.end()
    })

  let upstream: {
    readonly status: number
    readonly headers: http.IncomingHttpHeaders
    readonly body: Buffer
  }
  try {
    upstream = await attemptTarget("127.0.0.1")
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === "ECONNREFUSED" || code === "EADDRNOTAVAIL") {
      try {
        upstream = await attemptTarget("::1")
      } catch (err6) {
        return new Response(
          JSON.stringify({
            _tag: "UpstreamPreviewUnreachableError",
            port: options.port,
            message:
              err6 instanceof Error
                ? err6.message
                : `No local server listening on localhost:${options.port}`
          }),
          {
            status: 502,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "no-store",
              "content-security-policy": PREVIEW_CSP_HEADER
            }
          }
        )
      }
    } else {
      return new Response(
        JSON.stringify({
          _tag: "UpstreamPreviewUnreachableError",
          port: options.port,
          message: err instanceof Error ? err.message : "Upstream preview error"
        }),
        {
          status: 502,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy": PREVIEW_CSP_HEADER
          }
        }
      )
    }
  }

  const respHeaders = new Headers()
  for (const [k, v] of Object.entries(upstream.headers)) {
    if (v === undefined) continue
    const lower = k.toLowerCase()
    if (
      HOP_BY_HOP_HEADERS.has(lower) ||
      lower === "content-security-policy" ||
      lower === "x-frame-options"
    ) {
      continue
    }
    if (lower === "location") {
      const locValues = Array.isArray(v) ? v : [v]
      if (locValues.length !== 1 || typeof locValues[0] !== "string") {
        return new Response(
          JSON.stringify({
            _tag: "NonLoopbackForbiddenError",
            message: "Ambiguous upstream Location header blocked"
          }),
          {
            status: 403,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "no-store",
              "content-security-policy": PREVIEW_CSP_HEADER
            }
          }
        )
      }
      const rewrittenLoc = rewriteUpstreamLocationHeader(
        locValues[0],
        options.port,
        options.forbiddenPorts
      )
      if (!rewrittenLoc) {
        return new Response(
          JSON.stringify({
            _tag: "NonLoopbackForbiddenError",
            message: "Upstream redirect outside confined preview origin was blocked"
          }),
          {
            status: 403,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "cache-control": "no-store",
              "content-security-policy": PREVIEW_CSP_HEADER
            }
          }
        )
      }
      respHeaders.set("location", rewrittenLoc)
      continue
    }
    if (Array.isArray(v)) {
      for (const item of v) respHeaders.append(k, item)
    } else {
      respHeaders.set(k, v)
    }
  }
  respHeaders.set("content-security-policy", PREVIEW_CSP_HEADER)
  respHeaders.set("x-robots-tag", "noindex, nofollow")

  const contentType = (respHeaders.get("content-type") ?? "").toLowerCase()
  let finalBody: Uint8Array = new Uint8Array(upstream.body)
  if (method !== "HEAD" && contentType.includes("text/html")) {
    const rewrittenHtml = injectPreviewBaseHrefIfNeeded(
      upstream.body.toString("utf8"),
      options.port
    )
    finalBody = Buffer.from(rewrittenHtml, "utf8")
  }

  return new Response(method === "HEAD" ? null : (finalBody as BodyInit), {
    status: upstream.status,
    headers: respHeaders
  })
}

function writeRawHttpRejection(
  socket: net.Socket,
  status: number,
  reasonPhrase: string,
  message: string
): void {
  if (socket.destroyed) return
  const body = JSON.stringify({ message })
  socket.end(
    `HTTP/1.1 ${status} ${reasonPhrase}\r\n` +
      `Content-Type: application/json; charset=utf-8\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      `Connection: close\r\n\r\n` +
      body
  )
}

function connectPinnedLoopbackSocket(port: number): Promise<net.Socket> {
  const tryIp = (ip: "127.0.0.1" | "::1"): Promise<net.Socket> =>
    new Promise((resolve, reject) => {
      if (!isStrictPinnedLoopbackIp(ip)) {
        reject(new Error("Internal SSRF invariant violation"))
        return
      }
      const sock = net.connect({
        host: ip,
        port,
        family: ip === "127.0.0.1" ? 4 : 6,
        lookup: createPinnedLoopbackLookup(ip)
      })
      const onErr = (err: Error): void => {
        sock.destroy()
        reject(err)
      }
      sock.once("error", onErr)
      sock.once("connect", () => {
        sock.off("error", onErr)
        resolve(sock)
      })
    })

  return tryIp("127.0.0.1").catch((err) => {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === "ECONNREFUSED" || code === "EADDRNOTAVAIL") {
      return tryIp("::1")
    }
    throw err
  })
}

/**
 * Authenticates & proxies raw HTTP `Upgrade: websocket` requests on `/_preview/<port>/*`
 * (e.g. Vite HMR WebSocket) strictly to pinned `127.0.0.1:<port>` / `[::1]:<port>`,
 * stripping `Authorization` and `psionic_*` cookies.
 */
export function handlePreviewWebSocketUpgrade(
  req: http.IncomingMessage,
  clientSocket: net.Socket,
  head: Buffer,
  options: {
    readonly masterSecret: string | undefined
    readonly getForbiddenPorts?: (() => Iterable<number>) | undefined
  }
): boolean {
  const rawUrl = req.url ?? "/"
  if (/[\u0000-\u0020\u007f]/.test(rawUrl)) {
    writeRawHttpRejection(clientSocket, 400, "Bad Request", "Invalid characters in upgrade URL")
    return true
  }
  const hashIdx = rawUrl.indexOf("#")
  const noHash = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl
  const qIdx = noHash.indexOf("?")
  const pathname = qIdx >= 0 ? noHash.slice(0, qIdx) : noHash
  const search = qIdx >= 0 ? noHash.slice(qIdx) : ""
  try {
    decodeURIComponent(pathname)
  } catch {
    if (pathname.includes("_preview")) {
      writeRawHttpRejection(clientSocket, 400, "Bad Request", "Malformed upgrade URL encoding")
      return true
    }
    return false
  }
  const parsed = parsePreviewRoutePath(pathname)
  if (!parsed) return false

  const forbidden = options.getForbiddenPorts?.() ?? []
  const targetCheck = validatePreviewTarget({
    port: parsed.port,
    path: `${parsed.subpath}${search}`,
    forbiddenPorts: forbidden
  })
  if (!targetCheck.ok) {
    writeRawHttpRejection(clientSocket, 403, "Forbidden", targetCheck.message)
    return true
  }

  if (options.masterSecret) {
    const cookieHeader =
      typeof req.headers.cookie === "string" ? req.headers.cookie : undefined
    const authed = verifyPreviewPortCookie({
      cookieHeader,
      port: parsed.port,
      masterSecret: options.masterSecret,
      forbiddenPorts: forbidden
    })
    if (!authed) {
      writeRawHttpRejection(
        clientSocket,
        401,
        "Unauthorized",
        "Valid preview session cookie is required"
      )
      return true
    }
  }

  void (async () => {
    let upstreamSock: net.Socket
    try {
      upstreamSock = await connectPinnedLoopbackSocket(parsed.port)
    } catch {
      writeRawHttpRejection(
        clientSocket,
        502,
        "Bad Gateway",
        `No local WebSocket server listening on localhost:${parsed.port}`
      )
      return
    }

    const headerLines: Array<string> = [
      `${req.method ?? "GET"} ${targetCheck.normalizedPath} HTTP/1.1`,
      `Host: localhost:${parsed.port}`
    ]
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
      const key = req.rawHeaders[i]!
      const val = req.rawHeaders[i + 1]!
      const lower = key.toLowerCase()
      if (
        lower === "host" ||
        lower === "authorization" ||
        lower === "proxy-authorization" ||
        lower === "cookie"
      ) {
        continue
      }
      if (/[\r\n]/.test(key) || /[\r\n]/.test(val)) continue
      headerLines.push(`${key}: ${val}`)
    }
    const cleanCookies = scrubOutboundPreviewCookies(
      typeof req.headers.cookie === "string" ? req.headers.cookie : undefined
    )
    if (cleanCookies) {
      headerLines.push(`Cookie: ${cleanCookies}`)
    }
    headerLines.push("", "")

    upstreamSock.setNoDelay(true)
    clientSocket.setNoDelay(true)
    upstreamSock.write(headerLines.join("\r\n"))
    if (head.byteLength > 0) {
      upstreamSock.write(head)
    }

    const closeBoth = (): void => {
      if (!upstreamSock.destroyed) upstreamSock.destroy()
      if (!clientSocket.destroyed) clientSocket.destroy()
    }
    upstreamSock.on("error", closeBoth)
    clientSocket.on("error", closeBoth)
    upstreamSock.on("end", closeBoth)
    clientSocket.on("end", closeBoth)
    upstreamSock.on("close", closeBoth)
    clientSocket.on("close", closeBoth)

    upstreamSock.pipe(clientSocket)
    clientSocket.pipe(upstreamSock)
  })()

  return true
}
