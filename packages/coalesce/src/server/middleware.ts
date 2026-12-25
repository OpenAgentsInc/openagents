/**
 * Hardened HTTP Request/Response Primitives, Security Middleware Groups,
 * AES-256-GCM Cookies, Sessions, Constant-Time CSRF, Signed URLs, `backRedirect`,
 * `trustHosts`, `trustedProxies`, `trimStrings`, and Memory-Amplification Limits
 * (`#15085`, `docs/middleware.md`, `docs/requests.md`, `docs/responses.md`).
 */
import * as crypto from "node:crypto"
import * as net from "node:net"
import { Clock, Context, Duration, Effect, Option, Schema, Stream } from "effect"
import { expandIpv6Hextets, normalizeRateLimitIp } from "./rateLimit.js"
import {
  type StorageError,
  type UploadedFile,
  openInRoot,
  sanitizeClientFilename,
  sniffMimeType
} from "./storage.js"

export const SERVER_BODY_TIMEOUT = 60_000 as const
export const DEFAULT_MAX_BODY_BYTES = 2_097_152 as const // 2 MiB
export const MAX_CONTAINER_NESTING_DEPTH = 32 as const
export const MAX_CONTAINER_KEY_COUNT = 1_000 as const
export const DEFAULT_MAX_MULTIPART_PARTS = 64 as const
export const DEFAULT_MAX_MULTIPART_HEADERS = 32 as const

export class HttpSecurityError extends Schema.TaggedError<HttpSecurityError>()(
  "HttpSecurityError",
  {
    status: Schema.Number,
    code: Schema.Literals([
      "untrusted_host",
      "body_timeout",
      "payload_too_large",
      "malformed_body",
      "nesting_depth_exceeded",
      "key_count_exceeded",
      "multipart_parts_exceeded",
      "multipart_headers_exceeded",
      "csrf_mismatch",
      "invalid_signature",
      "expired_signature",
      "cors_origin_denied",
      "file_missing",
      "file_invalid"
    ]),
    message: Schema.String
  }
) {}

// ---- Pure Regex-Free Wildcard Matcher (`trimStrings` & `Precognition`) ----

/**
 * Matches a single path/field segment against a `*` wildcard pattern using an
 * iterative two-pointer scan — ZERO dynamic `new RegExp` allocations (100% ReDoS-immune).
 */
export function matchSingleSegmentWildcard(text: string, pattern: string): boolean {
  if (pattern === "*") return text.length > 0
  let ti = 0
  let pi = 0
  let starIdx = -1
  let matchIdx = 0
  while (ti < text.length) {
    if (pi < pattern.length && pattern[pi] === text[ti]) {
      ti += 1
      pi += 1
    } else if (pi < pattern.length && pattern[pi] === "*") {
      starIdx = pi
      matchIdx = ti
      pi += 1
    } else if (starIdx !== -1) {
      pi = starIdx + 1
      matchIdx += 1
      ti = matchIdx
    } else {
      return false
    }
  }
  while (pi < pattern.length && pattern[pi] === "*") {
    pi += 1
  }
  return pi === pattern.length
}

/**
 * Matches a dot-separated field path (`credentials.secret`, `users.0.password`)
 * against a wildcard exception pattern (`password`, `*_secret`, `credentials.*`, `*.raw_token`)
 * with ZERO dynamic `RegExp` construction.
 */
export function matchesWildcardFieldPattern(fieldPath: string, rawPattern: string): boolean {
  const pattern = rawPattern.trim()
  if (pattern.length === 0 || pattern.length > 256) return false
  const fSegs = fieldPath.split(".").filter((s) => s.length > 0)
  const pSegs = pattern.split(".").filter((s) => s.length > 0)
  if (fSegs.length === 0 || pSegs.length === 0 || pSegs.length > 32) return false

  // Single-segment pattern (e.g. `password`, `*_secret`) matches root key OR any nested leaf key
  if (pSegs.length === 1) {
    const singlePat = pSegs[0] ?? ""
    if (fSegs.length === 1 && matchSingleSegmentWildcard(fSegs[0] ?? "", singlePat)) {
      return true
    }
    const leaf = fSegs[fSegs.length - 1] ?? ""
    return matchSingleSegmentWildcard(leaf, singlePat)
  }

  // Multi-segment pattern: if last segment is `*` (e.g. `credentials.*`), match any descendant under prefix
  if (pSegs[pSegs.length - 1] === "*" && fSegs.length >= pSegs.length) {
    let prefixOk = true
    for (let i = 0; i < pSegs.length - 1; i++) {
      if (!matchSingleSegmentWildcard(fSegs[i] ?? "", pSegs[i] ?? "")) {
        prefixOk = false
        break
      }
    }
    if (prefixOk) return true
  }

  if (fSegs.length !== pSegs.length) return false
  for (let i = 0; i < pSegs.length; i++) {
    if (!matchSingleSegmentWildcard(fSegs[i] ?? "", pSegs[i] ?? "")) {
      return false
    }
  }
  return true
}

export function trimPayloadStrings(
  input: unknown,
  options?: {
    readonly except?: ReadonlyArray<string> | undefined
    readonly convertEmptyToNull?: boolean | undefined
  },
  currentPath = ""
): unknown {
  const exceptList = options?.except ?? ["password", "password_confirmation", "current_password"]
  const convertEmpty = options?.convertEmptyToNull ?? false

  if (typeof input === "string") {
    if (
      currentPath.length > 0 &&
      exceptList.some((pat) => matchesWildcardFieldPattern(currentPath, pat))
    ) {
      return input
    }
    const trimmed = input.trim()
    if (convertEmpty && trimmed.length === 0) {
      return null
    }
    return trimmed
  }
  if (Array.isArray(input)) {
    const out: Array<unknown> = []
    for (let i = 0; i < input.length; i++) {
      const nextPath = currentPath.length > 0 ? `${currentPath}.${i}` : String(i)
      out.push(trimPayloadStrings(input[i], options, nextPath))
    }
    return out
  }
  if (typeof input === "object" && input !== null && !(input instanceof Uint8Array)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(input)) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") continue
      const nextPath = currentPath.length > 0 ? `${currentPath}.${k}` : k
      out[k] = trimPayloadStrings(v, options, nextPath)
    }
    return out
  }
  return input
}

// ---- Trusted Proxies CIDR Matching & Host Validation ----

export interface ParsedCidrRule {
  readonly kind: "wildcard" | "ipv4" | "ipv6"
  readonly bits: bigint
  readonly prefixLen: number
}

function ipv4ToUint32BigInt(ip: string): bigint | null {
  if (net.isIPv4(ip) === false) return null
  const parts = ip.split(".").map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null
  }
  return (
    ((BigInt(parts[0] ?? 0) << 24n) |
      (BigInt(parts[1] ?? 0) << 16n) |
      (BigInt(parts[2] ?? 0) << 8n) |
      BigInt(parts[3] ?? 0)) &
    0xffff_ffffn
  )
}

function ipv6ToUint128BigInt(ip: string): bigint | null {
  const hextets = expandIpv6Hextets(ip)
  if (hextets === null) return null
  let acc = 0n
  for (const h of hextets) {
    acc = (acc << 16n) | BigInt(h & 0xffff)
  }
  return acc
}

export function parseTrustedProxyCidrs(
  rawList: string | ReadonlyArray<string>
): { readonly ok: true; readonly rules: ReadonlyArray<ParsedCidrRule> } | { readonly ok: false; readonly invalidEntry: string } {
  const tokens =
    typeof rawList === "string"
      ? rawList
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s.length > 0)
      : rawList.map((s) => s.trim()).filter((s) => s.length > 0)

  const rules: Array<ParsedCidrRule> = []
  for (const token of tokens) {
    if (token === "*") {
      rules.push({ kind: "wildcard", bits: 0n, prefixLen: 0 })
      continue
    }
    const slashIdx = token.indexOf("/")
    const addrPart = slashIdx >= 0 ? token.slice(0, slashIdx) : token
    const prefixRaw = slashIdx >= 0 ? token.slice(slashIdx + 1) : undefined

    const v4Bits = ipv4ToUint32BigInt(addrPart)
    if (v4Bits !== null) {
      const prefixLen = prefixRaw === undefined ? 32 : Number(prefixRaw)
      if (!Number.isInteger(prefixLen) || prefixLen < 0 || prefixLen > 32) {
        return { ok: false, invalidEntry: token }
      }
      rules.push({ kind: "ipv4", bits: v4Bits, prefixLen })
      continue
    }

    const v6Bits = ipv6ToUint128BigInt(addrPart)
    if (v6Bits !== null) {
      const prefixLen = prefixRaw === undefined ? 128 : Number(prefixRaw)
      if (!Number.isInteger(prefixLen) || prefixLen < 0 || prefixLen > 128) {
        return { ok: false, invalidEntry: token }
      }
      rules.push({ kind: "ipv6", bits: v6Bits, prefixLen })
      continue
    }

    return { ok: false, invalidEntry: token }
  }
  return { ok: true, rules }
}

export function ipMatchesTrustedProxyRules(
  rawIp: string,
  rules: ReadonlyArray<ParsedCidrRule>
): boolean {
  if (rules.length === 0) return false
  let ip = rawIp.trim()
  if (ip.toLowerCase().startsWith("::ffff:") && net.isIPv4(ip.slice(7))) {
    ip = ip.slice(7)
  }
  for (const rule of rules) {
    if (rule.kind === "wildcard") return true
    if (rule.kind === "ipv4") {
      const bits = ipv4ToUint32BigInt(ip)
      if (bits === null) continue
      if (rule.prefixLen === 0) return true
      const shift = BigInt(32 - rule.prefixLen)
      if (bits >> shift === rule.bits >> shift) return true
    } else {
      const bits = ipv6ToUint128BigInt(ip)
      if (bits === null) continue
      if (rule.prefixLen === 0) return true
      const shift = BigInt(128 - rule.prefixLen)
      if (bits >> shift === rule.bits >> shift) return true
    }
  }
  return false
}

export interface ResolvedTrustedClientInfo {
  readonly clientIp: string
  readonly protocol: "http" | "https"
  readonly hostHeader: string | undefined
  readonly fromTrustedProxy: boolean
}

export function resolveTrustedClientInfo(params: {
  readonly peerIp: string
  readonly headers: Headers
  readonly defaultProtocol: "http" | "https"
  readonly trustedRules: ReadonlyArray<ParsedCidrRule>
}): ResolvedTrustedClientInfo {
  const peerIp = params.peerIp.trim() || "127.0.0.1"
  const rawHost = params.headers.get("host") ?? undefined
  if (!ipMatchesTrustedProxyRules(peerIp, params.trustedRules)) {
    return {
      clientIp: peerIp,
      protocol: params.defaultProtocol,
      hostHeader: rawHost,
      fromTrustedProxy: false
    }
  }

  let resolvedIp = peerIp
  const xff = params.headers.get("x-forwarded-for")
  if (xff && xff.trim().length > 0) {
    const hops = xff
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
    // Walk right-to-left stopping at the first non-trusted hop (defends against XFF left-prepend spoofing!)
    resolvedIp = hops[0] ?? peerIp
    for (let i = hops.length - 1; i >= 0; i--) {
      const candidate = hops[i] ?? ""
      if (!ipMatchesTrustedProxyRules(candidate, params.trustedRules)) {
        resolvedIp = candidate
        break
      }
    }
  }

  const xfp = params.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase()
  const protocol: "http" | "https" =
    xfp === "https" || xfp === "http" ? xfp : params.defaultProtocol

  const xfh = params.headers.get("x-forwarded-host")?.split(",")[0]?.trim()
  const hostHeader = xfh && xfh.length > 0 ? xfh : rawHost

  return {
    clientIp: resolvedIp,
    protocol,
    hostHeader,
    fromTrustedProxy: true
  }
}

export function validateTrustedHostHeader(
  rawHostHeader: string | undefined,
  allowedPatterns: ReadonlyArray<string>
): boolean {
  if (!rawHostHeader) return false
  const trimmed = rawHostHeader.trim().toLowerCase()
  if (trimmed.length === 0 || trimmed.length > 255) return false
  if (
    trimmed.includes(",") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("@") ||
    trimmed.includes("?") ||
    trimmed.includes("#") ||
    /\s/.test(trimmed)
  ) {
    return false
  }

  let hostname = trimmed
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]")
    if (closeIdx <= 1) return false
    const rest = trimmed.slice(closeIdx + 1)
    if (rest.length > 0) {
      if (!/^:[1-9][0-9]{0,4}$/.test(rest)) return false
      const port = Number(rest.slice(1))
      if (port < 1 || port > 65_535) return false
    }
    hostname = trimmed.slice(0, closeIdx + 1)
  } else {
    const colonIdx = trimmed.indexOf(":")
    if (colonIdx >= 0) {
      const rest = trimmed.slice(colonIdx + 1)
      if (!/^[1-9][0-9]{0,4}$/.test(rest)) return false
      const port = Number(rest)
      if (port < 1 || port > 65_535) return false
      hostname = trimmed.slice(0, colonIdx)
    }
    if (!/^[a-z0-9.-]+$/.test(hostname) || hostname.startsWith(".") || hostname.endsWith(".")) {
      return false
    }
  }

  if (allowedPatterns.length === 0) return true

  for (const rawPat of allowedPatterns) {
    const pat = rawPat.trim().toLowerCase()
    if (pat === "*") return true
    if (pat === hostname || pat === trimmed) return true
    if (pat.startsWith("*.") && pat.length > 2) {
      const suffix = pat.slice(1) // ".example.com"
      if (hostname.endsWith(suffix) && hostname.length > suffix.length) {
        return true
      }
    }
  }
  return false
}

// ---- Safe `backRedirect` (Cross-Origin `Referer` & `//evil` Stripping) ----

function normalizeSafeFallbackPath(fallbackUrl: string): string {
  const trimmed = fallbackUrl.trim()
  if (
    trimmed.length === 0 ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    /[\r\n\0]/.test(trimmed)
  ) {
    return "/"
  }
  return trimmed
}

/**
 * Resolves a safe same-origin redirect path from `Referer`, stripping cross-origin URLs,
 * `//evil.example` protocol-relative paths, `/\evil` tricks, and non-HTTP(S) schemes.
 */
export function backRedirect(
  request: Request | { readonly url: string; readonly headers: Headers | { readonly get: (k: string) => string | null } },
  fallbackUrl = "/",
  options?: { readonly appOrigin?: string | undefined }
): string {
  const safeFallback = normalizeSafeFallbackPath(fallbackUrl)
  const rawReferer = request.headers.get("referer") ?? request.headers.get("Referer")
  if (!rawReferer || rawReferer.trim().length === 0 || /[\r\n\0]/.test(rawReferer)) {
    return safeFallback
  }
  const trimmedRef = rawReferer.trim()
  if (trimmedRef.startsWith("//") || trimmedRef.startsWith("/\\") || trimmedRef.includes("\\")) {
    return safeFallback
  }

  let expectedOrigin: string
  try {
    expectedOrigin = options?.appOrigin
      ? new URL(options.appOrigin).origin
      : new URL(request.url, "http://localhost").origin
  } catch {
    return safeFallback
  }

  if (trimmedRef.startsWith("/")) {
    return normalizeSafeFallbackPath(trimmedRef)
  }

  let parsedRef: URL
  try {
    parsedRef = new URL(trimmedRef)
  } catch {
    return safeFallback
  }
  if (parsedRef.protocol !== "http:" && parsedRef.protocol !== "https:") {
    return safeFallback
  }
  if (parsedRef.origin !== expectedOrigin) {
    return safeFallback
  }
  const candidate = `${parsedRef.pathname}${parsedRef.search}`
  return normalizeSafeFallbackPath(candidate)
}

// ---- Memory-Amplification & Slowloris Body/Query Framing ----

export interface BodyLimitOptions {
  readonly bodyTimeoutMs?: number | undefined
  readonly maxBodyBytes?: number | undefined
  readonly maxNestingDepth?: number | undefined
  readonly maxKeyCount?: number | undefined
  readonly maxMultipartParts?: number | undefined
  readonly maxMultipartHeadersPerPart?: number | undefined
}

/**
 * Iteratively checks container nesting depth (`<= 32`) and total object key count (`<= 1_000`)
 * while stripping `__proto__`/`constructor`/`prototype` keys. Zero recursion (cannot blow V8 stack).
 */
export function inspectAndSanitizeContainerBounds(
  root: unknown,
  options?: {
    readonly maxDepth?: number | undefined
    readonly maxKeys?: number | undefined
  }
): { readonly ok: true; readonly sanitized: unknown } | { readonly ok: false; readonly error: HttpSecurityError } {
  const maxDepth = options?.maxDepth ?? MAX_CONTAINER_NESTING_DEPTH
  const maxKeys = options?.maxKeys ?? MAX_CONTAINER_KEY_COUNT

  if (typeof root !== "object" || root === null || root instanceof Uint8Array) {
    return { ok: true, sanitized: root }
  }

  let totalKeys = 0
  interface StackItem {
    readonly source: unknown
    readonly target: Record<string, unknown> | Array<unknown>
    readonly keyInTarget: string | number | null
    readonly depth: number
  }

  const rootTarget: Record<string, unknown> | Array<unknown> = Array.isArray(root) ? [] : {}
  const stack: Array<StackItem> = []

  const enqueueChildren = (
    src: unknown,
    tgt: Record<string, unknown> | Array<unknown>,
    depth: number
  ): HttpSecurityError | null => {
    if (depth > maxDepth) {
      return new HttpSecurityError({
        status: 400,
        code: "nesting_depth_exceeded",
        message: `Payload container nesting depth exceeds maximum (${maxDepth}).`
      })
    }
    if (Array.isArray(src) && Array.isArray(tgt)) {
      for (let i = src.length - 1; i >= 0; i--) {
        stack.push({ source: src[i], target: tgt, keyInTarget: i, depth: depth + 1 })
      }
      return null
    }
    if (typeof src === "object" && src !== null && !Array.isArray(tgt)) {
      const entries = Object.entries(src)
      totalKeys += entries.length
      if (totalKeys > maxKeys) {
        return new HttpSecurityError({
          status: 400,
          code: "key_count_exceeded",
          message: `Payload object key count exceeds maximum (${maxKeys}).`
        })
      }
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i]
        if (!entry) continue
        const [k, v] = entry
        if (k === "__proto__" || k === "constructor" || k === "prototype") {
          continue
        }
        stack.push({ source: v, target: tgt, keyInTarget: k, depth: depth + 1 })
      }
    }
    return null
  }

  const rootErr = enqueueChildren(root, rootTarget, 1)
  if (rootErr !== null) return { ok: false, error: rootErr }

  while (stack.length > 0) {
    const item = stack.pop()
    if (!item) continue
    const val = item.source
    if (typeof val === "object" && val !== null && !(val instanceof Uint8Array)) {
      if (item.depth > maxDepth) {
        return {
          ok: false,
          error: new HttpSecurityError({
            status: 400,
            code: "nesting_depth_exceeded",
            message: `Payload container nesting depth exceeds maximum (${maxDepth}).`
          })
        }
      }
      const childContainer: Record<string, unknown> | Array<unknown> = Array.isArray(val) ? [] : {}
      if (Array.isArray(item.target) && typeof item.keyInTarget === "number") {
        item.target[item.keyInTarget] = childContainer
      } else if (!Array.isArray(item.target) && typeof item.keyInTarget === "string") {
        item.target[item.keyInTarget] = childContainer
      }
      const err = enqueueChildren(val, childContainer, item.depth)
      if (err !== null) return { ok: false, error: err }
    } else if (Array.isArray(item.target) && typeof item.keyInTarget === "number") {
      item.target[item.keyInTarget] = val
    } else if (!Array.isArray(item.target) && typeof item.keyInTarget === "string") {
      item.target[item.keyInTarget] = val
    }
  }

  return { ok: true, sanitized: rootTarget }
}

/**
 * Parses URL-encoded query/form pairs with bracket-depth (`<= 32`) and key-count (`<= 1_000`) bounds.
 */
export function parseBoundedUrlEncoded(
  raw: string,
  options?: { readonly maxDepth?: number | undefined; readonly maxKeys?: number | undefined }
): { readonly ok: true; readonly data: Record<string, unknown> } | { readonly ok: false; readonly error: HttpSecurityError } {
  const maxDepth = options?.maxDepth ?? MAX_CONTAINER_NESTING_DEPTH
  const maxKeys = options?.maxKeys ?? MAX_CONTAINER_KEY_COUNT
  const trimmed = raw.startsWith("?") ? raw.slice(1) : raw
  if (trimmed.length === 0) return { ok: true, data: {} }

  const rawPairs = trimmed.split("&")
  if (rawPairs.length > maxKeys) {
    return {
      ok: false,
      error: new HttpSecurityError({
        status: 400,
        code: "key_count_exceeded",
        message: `Query/form parameter count exceeds maximum (${maxKeys}).`
      })
    }
  }

  const out: Record<string, unknown> = {}
  let createdKeys = 0

  for (const pair of rawPairs) {
    if (pair.length === 0) continue
    const eqIdx = pair.indexOf("=")
    const rawKey = eqIdx >= 0 ? pair.slice(0, eqIdx) : pair
    const rawVal = eqIdx >= 0 ? pair.slice(eqIdx + 1) : ""
    let key: string
    let val: string
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, " "))
      val = decodeURIComponent(rawVal.replace(/\+/g, " "))
    } catch {
      return {
        ok: false,
        error: new HttpSecurityError({
          status: 400,
          code: "malformed_body",
          message: "Malformed percent-encoding in form/query string."
        })
      }
    }

    // Parse bracket notation `user[profile][name]` safely
    const segments: Array<string> = []
    const firstBracket = key.indexOf("[")
    if (firstBracket < 0) {
      segments.push(key)
    } else {
      const rootSeg = key.slice(0, firstBracket)
      if (rootSeg.length === 0) {
        return {
          ok: false,
          error: new HttpSecurityError({
            status: 400,
            code: "malformed_body",
            message: "Invalid empty root key in bracket form field."
          })
        }
      }
      segments.push(rootSeg)
      let rest = key.slice(firstBracket)
      while (rest.length > 0) {
        if (!rest.startsWith("[")) break
        const close = rest.indexOf("]")
        if (close < 0) {
          return {
            ok: false,
            error: new HttpSecurityError({
              status: 400,
              code: "malformed_body",
              message: "Unclosed bracket in form/query parameter name."
            })
          }
        }
        segments.push(rest.slice(1, close))
        rest = rest.slice(close + 1)
        if (segments.length > maxDepth) {
          return {
            ok: false,
            error: new HttpSecurityError({
              status: 400,
              code: "nesting_depth_exceeded",
              message: `Form/query bracket depth exceeds maximum (${maxDepth}).`
            })
          }
        }
      }
    }

    if (segments.some((s) => s === "__proto__" || s === "constructor" || s === "prototype")) {
      continue
    }

    let cursor: Record<string, unknown> = out
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i] ?? ""
      if (seg.length === 0) continue
      const existing = cursor[seg]
      if (typeof existing === "object" && existing !== null && !Array.isArray(existing)) {
        cursor = existing as Record<string, unknown>
      } else {
        createdKeys += 1
        if (createdKeys > maxKeys) {
          return {
            ok: false,
            error: new HttpSecurityError({
              status: 400,
              code: "key_count_exceeded",
              message: `Expanded form/query key count exceeds maximum (${maxKeys}).`
            })
          }
        }
        const fresh: Record<string, unknown> = {}
        cursor[seg] = fresh
        cursor = fresh
      }
    }

    const leaf = segments[segments.length - 1] ?? ""
    createdKeys += 1
    if (createdKeys > maxKeys) {
      return {
        ok: false,
        error: new HttpSecurityError({
          status: 400,
          code: "key_count_exceeded",
          message: `Form/query key count exceeds maximum (${maxKeys}).`
        })
      }
    }
    if (leaf.length === 0) {
      const arr = Array.isArray(cursor[""]) ? (cursor[""] as Array<unknown>) : []
      arr.push(val)
      cursor[""] = arr
    } else {
      cursor[leaf] = val
    }
  }

  return { ok: true, data: out }
}

function indexOfSubarray(haystack: Uint8Array, needle: Uint8Array, fromIndex: number): number {
  if (needle.byteLength === 0) return fromIndex
  const limit = haystack.byteLength - needle.byteLength
  outer: for (let i = Math.max(0, fromIndex); i <= limit; i++) {
    for (let j = 0; j < needle.byteLength; j++) {
      if (haystack[i + j] !== needle[j]) continue outer
    }
    return i
  }
  return -1
}

function parseBoundedMultipart(
  rawBytes: Uint8Array,
  boundary: string,
  options: BodyLimitOptions
): {
  readonly ok: true
  readonly fields: Record<string, unknown>
  readonly files: Map<string, UploadedFile>
} | { readonly ok: false; readonly error: HttpSecurityError } {
  const maxParts = options.maxMultipartParts ?? DEFAULT_MAX_MULTIPART_PARTS
  const maxHeaders = options.maxMultipartHeadersPerPart ?? DEFAULT_MAX_MULTIPART_HEADERS
  const maxKeys = options.maxKeyCount ?? MAX_CONTAINER_KEY_COUNT

  const encoder = new TextEncoder()
  const decoder = new TextDecoder("utf-8", { fatal: false })
  const delimiter = encoder.encode(`--${boundary}`)
  const headerSep = encoder.encode("\r\n\r\n")

  const fields: Record<string, unknown> = {}
  const files = new Map<string, UploadedFile>()
  let partCount = 0
  let keyCount = 0

  let pos = indexOfSubarray(rawBytes, delimiter, 0)
  if (pos < 0) {
    return {
      ok: false,
      error: new HttpSecurityError({
        status: 400,
        code: "malformed_body",
        message: "Missing multipart boundary."
      })
    }
  }

  while (pos >= 0) {
    const afterDelim = pos + delimiter.byteLength
    // Final `--boundary--`
    if (
      afterDelim + 2 <= rawBytes.byteLength &&
      rawBytes[afterDelim] === 0x2d &&
      rawBytes[afterDelim + 1] === 0x2d
    ) {
      break
    }
    const partStart =
      rawBytes[afterDelim] === 0x0d && rawBytes[afterDelim + 1] === 0x0a
        ? afterDelim + 2
        : afterDelim
    const nextBoundary = indexOfSubarray(rawBytes, delimiter, partStart)
    if (nextBoundary < 0) break

    partCount += 1
    if (partCount > maxParts) {
      return {
        ok: false,
        error: new HttpSecurityError({
          status: 413,
          code: "multipart_parts_exceeded",
          message: `Multipart part count exceeds maximum (${maxParts}).`
        })
      }
    }

    const hdrEnd = indexOfSubarray(rawBytes, headerSep, partStart)
    if (hdrEnd < 0 || hdrEnd >= nextBoundary) {
      return {
        ok: false,
        error: new HttpSecurityError({
          status: 400,
          code: "malformed_body",
          message: "Malformed multipart part headers."
        })
      }
    }

    const rawHeaderBlock = decoder.decode(rawBytes.subarray(partStart, hdrEnd))
    const headerLines = rawHeaderBlock.split("\r\n").filter((l) => l.length > 0)
    if (headerLines.length > maxHeaders) {
      return {
        ok: false,
        error: new HttpSecurityError({
          status: 400,
          code: "multipart_headers_exceeded",
          message: `Multipart part header count exceeds maximum (${maxHeaders}).`
        })
      }
    }

    let disposition = ""
    let partContentType = "application/octet-stream"
    for (const hl of headerLines) {
      const cIdx = hl.indexOf(":")
      if (cIdx <= 0) continue
      const hName = hl.slice(0, cIdx).trim().toLowerCase()
      const hVal = hl.slice(cIdx + 1).trim()
      if (hName === "content-disposition") disposition = hVal
      if (hName === "content-type") partContentType = hVal
    }

    const nameMatch = /\bname="([^"]+)"/.exec(disposition)
    const fieldName = nameMatch?.[1] ?? ""
    if (
      fieldName.length === 0 ||
      fieldName === "__proto__" ||
      fieldName === "constructor" ||
      fieldName === "prototype"
    ) {
      pos = nextBoundary
      continue
    }

    keyCount += 1
    if (keyCount > maxKeys) {
      return {
        ok: false,
        error: new HttpSecurityError({
          status: 400,
          code: "key_count_exceeded",
          message: `Multipart field count exceeds maximum (${maxKeys}).`
        })
      }
    }

    let bodyEnd = nextBoundary
    if (
      bodyEnd >= 2 &&
      rawBytes[bodyEnd - 2] === 0x0d &&
      rawBytes[bodyEnd - 1] === 0x0a
    ) {
      bodyEnd -= 2
    }
    const contentSlice = rawBytes.subarray(hdrEnd + 4, Math.max(hdrEnd + 4, bodyEnd))
    const filenameMatch = /\bfilename="([^"]*)"/.exec(disposition)

    if (filenameMatch !== null) {
      const copy = new Uint8Array(contentSlice.byteLength)
      copy.set(contentSlice)
      const sha256 = crypto.createHash("sha256").update(copy).digest("hex")
      const detectedMimeType = sniffMimeType(copy)
      files.set(fieldName, {
        fieldName,
        clientFilename: sanitizeClientFilename(filenameMatch[1] ?? "upload.bin"),
        clientContentType: partContentType,
        detectedMimeType,
        byteLength: copy.byteLength,
        sha256,
        bytes: copy
      })
    } else {
      fields[fieldName] = decoder.decode(contentSlice)
    }

    pos = nextBoundary
  }

  return { ok: true, fields, files }
}

async function readStreamWithDeadlineAndCap(
  request: Request,
  maxBytes: number,
  timeoutMs: number
): Promise<Uint8Array> {
  if (!request.body) {
    return new Uint8Array(0)
  }
  const reader = request.body.getReader()
  const chunks: Array<Uint8Array> = []
  let total = 0
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const timeoutError = new HttpSecurityError({
    status: 408,
    code: "body_timeout",
    message: `Request body timed out after ${timeoutMs} ms.`
  })

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      reject(timeoutError)
      void reader.cancel().catch(() => undefined)
    }, timeoutMs)
  })

  try {
    while (true) {
      const step = await Promise.race([reader.read(), timeoutPromise])
      if (timedOut) {
        throw timeoutError
      }
      if (step.done) break
      const chunk = step.value
      total += chunk.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new HttpSecurityError({
          status: 413,
          code: "payload_too_large",
          message: `Request body exceeds maximum size (${maxBytes} bytes).`
        })
      }
      chunks.push(chunk)
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }

  if (timedOut) {
    throw timeoutError
  }

  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

export interface ParsedRequestBody {
  readonly rawBytes: Uint8Array
  readonly body: unknown
  readonly files: ReadonlyMap<string, UploadedFile>
}

function safeParseUrl(raw: string, base?: string): URL | null {
  try {
    return new URL(raw, base)
  } catch {
    return null
  }
}

function safeParseJsonUnknown(raw: string): Option.Option<unknown> {
  try {
    return Option.some(JSON.parse(raw))
  } catch {
    return Option.none()
  }
}

export const parseBoundedRequestBody: (
  request: Request,
  options?: BodyLimitOptions
) => Effect.Effect<ParsedRequestBody, HttpSecurityError> = Effect.fn(
  "Middleware.parseBoundedRequestBody"
)(function* (request: Request, options: BodyLimitOptions = {}) {
  const method = request.method.toUpperCase()
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return { rawBytes: new Uint8Array(0), body: undefined, files: new Map() }
  }
  const maxBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const timeoutMs = options.bodyTimeoutMs ?? SERVER_BODY_TIMEOUT

  const contentLengthHeader = request.headers.get("content-length")
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      return yield* new HttpSecurityError({
        status: 413,
        code: "payload_too_large",
        message: `Declared Content-Length (${declared}) exceeds limit (${maxBytes}).`
      })
    }
  }

  const rawBytes = yield* Effect.tryPromise({
    try: () => readStreamWithDeadlineAndCap(request, maxBytes, timeoutMs),
    catch: (cause) =>
      cause instanceof HttpSecurityError
        ? cause
        : new HttpSecurityError({
            status: 400,
            code: "malformed_body",
            message: "Failed reading request body stream."
          })
  })

  if (rawBytes.byteLength === 0) {
    return { rawBytes, body: {}, files: new Map() }
  }

  const contentType = (request.headers.get("content-type") ?? "").toLowerCase()

  if (contentType.includes("application/json") || contentType.includes("+json")) {
    const parsedJsonOpt = safeParseJsonUnknown(new TextDecoder().decode(rawBytes))
    if (Option.isNone(parsedJsonOpt)) {
      return yield* new HttpSecurityError({
        status: 400,
        code: "malformed_body",
        message: "Malformed JSON request body."
      })
    }
    const inspected = inspectAndSanitizeContainerBounds(parsedJsonOpt.value, {
      maxDepth: options.maxNestingDepth,
      maxKeys: options.maxKeyCount
    })
    if (!inspected.ok) {
      return yield* inspected.error
    }
    return { rawBytes, body: inspected.sanitized, files: new Map() }
  }

  if (contentType.includes("application/x-www-form-urlencoded")) {
    const parsedForm = parseBoundedUrlEncoded(new TextDecoder().decode(rawBytes), {
      maxDepth: options.maxNestingDepth,
      maxKeys: options.maxKeyCount
    })
    if (!parsedForm.ok) {
      return yield* parsedForm.error
    }
    return { rawBytes, body: parsedForm.data, files: new Map() }
  }

  if (contentType.includes("multipart/form-data")) {
    const rawCt = request.headers.get("content-type") ?? ""
    const bMatch = /\bboundary=(?:"([^"]+)"|([^;\s]+))/i.exec(rawCt)
    const boundary = bMatch?.[1] ?? bMatch?.[2]
    if (!boundary) {
      return yield* new HttpSecurityError({
        status: 400,
        code: "malformed_body",
        message: "Missing multipart/form-data boundary parameter."
      })
    }
    const mp = parseBoundedMultipart(rawBytes, boundary, options)
    if (!mp.ok) {
      return yield* mp.error
    }
    return { rawBytes, body: mp.fields, files: mp.files }
  }

  return { rawBytes, body: new TextDecoder().decode(rawBytes), files: new Map() }
})

// ---- App Key Ring, AES-256-GCM Cookies, CSRF & HMAC Signed URLs ----

export interface AppKeyRing {
  readonly primaryKey: Uint8Array
  readonly previousKeys: ReadonlyArray<Uint8Array>
  readonly appOrigin: string
}

export function decodeSingleAppKey(raw: string): Uint8Array | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  if (trimmed.startsWith("base64:")) {
    const b64 = trimmed.slice(7).trim()
    if (b64.length === 0 || !/^[A-Za-z0-9+/=_-]+$/.test(b64)) return null
    const buf = Buffer.from(b64, "base64")
    return buf.byteLength === 32 ? new Uint8Array(buf) : null
  }
  if (trimmed.startsWith("hex:")) {
    const hex = trimmed.slice(4).trim()
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null
    return new Uint8Array(Buffer.from(hex, "hex"))
  }
  const utf8 = new TextEncoder().encode(trimmed)
  return utf8.byteLength >= 32 ? utf8.subarray(0, 32) : null
}

export class AppSigningKey extends Context.Service<AppSigningKey, AppKeyRing>()(
  "@openagentsinc/coalesce/server/AppSigningKey"
) {}

function deriveCookieKey(masterKey: Uint8Array): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(masterKey),
      Buffer.from("coalesce-cookie-salt-v1", "utf8"),
      Buffer.from("coalesce-cookie-aes-256-gcm", "utf8"),
      32
    )
  )
}

/**
 * Encrypts a cookie value with AES-256-GCM, binding `cookieName` into AEAD AAD
 * so cookie-swapping attacks fail authentication.
 */
export function encryptCookieValue(
  cookieName: string,
  plaintext: string,
  masterKey: Uint8Array
): string {
  const key = deriveCookieKey(masterKey)
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv)
  cipher.setAAD(Buffer.from(cookieName, "utf8"))
  const encrypted = Buffer.concat([cipher.update(Buffer.from(plaintext, "utf8")), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`
}

/**
 * Decrypts and authenticates an AES-256-GCM cookie across `[primaryKey, ...previousKeys]`.
 */
export function decryptCookieValue(
  cookieName: string,
  sealed: string,
  keyRing: { readonly primaryKey: Uint8Array; readonly previousKeys?: ReadonlyArray<Uint8Array> | undefined }
): Option.Option<string> {
  const parts = sealed.split(".")
  if (parts.length !== 4 || parts[0] !== "v1") {
    return Option.none()
  }
  const iv = Buffer.from(parts[1] ?? "", "base64url")
  const tag = Buffer.from(parts[2] ?? "", "base64url")
  const ciphertext = Buffer.from(parts[3] ?? "", "base64url")
  if (iv.byteLength !== 12 || tag.byteLength !== 16) {
    return Option.none()
  }

  const candidates = [keyRing.primaryKey, ...(keyRing.previousKeys ?? [])]
  for (const candidateKey of candidates) {
    try {
      const key = deriveCookieKey(candidateKey)
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv)
      decipher.setAAD(Buffer.from(cookieName, "utf8"))
      decipher.setAuthTag(tag)
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
      return Option.some(decrypted.toString("utf8"))
    } catch {
      // Try next rotation key
    }
  }
  return Option.none()
}

export function constantTimeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8")
  const bufB = Buffer.from(b, "utf8")
  if (bufA.byteLength !== bufB.byteLength || bufA.byteLength === 0) {
    return false
  }
  return crypto.timingSafeEqual(bufA, bufB)
}

function canonicalSignedPayload(pathname: string, params: URLSearchParams): string {
  const entries: Array<readonly [string, string]> = []
  params.forEach((v, k) => {
    if (k !== "signature") {
      entries.push([k, v])
    }
  })
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
  const qs = entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")
  return qs.length > 0 ? `${pathname}?${qs}` : pathname
}

export interface SignedUrlOptions {
  readonly expiresInMs?: number | undefined
  readonly expiresIn?: Duration.Input | undefined
  readonly query?: Readonly<Record<string, string | number | boolean>> | undefined
  readonly origin?: string | undefined
  readonly key?: Uint8Array | string | undefined
}

const DEFAULT_FALLBACK_SIGNING_KEY = new TextEncoder().encode(
  "coalesce-dev-default-signing-key"
)

export const signedUrl: (
  pathOrUrl: string,
  options?: SignedUrlOptions
) => Effect.Effect<string> = Effect.fn("Middleware.signedUrl")(function* (
  pathOrUrl: string,
  options: SignedUrlOptions = {}
) {
  const keySvcOpt = yield* Effect.serviceOption(AppSigningKey)
  const nowMs = yield* Clock.currentTimeMillis
  const baseOrigin =
    options.origin ??
    (Option.isSome(keySvcOpt) ? keySvcOpt.value.appOrigin : "http://localhost:3000")

  const explicitKey =
    typeof options.key === "string"
      ? (decodeSingleAppKey(options.key) ?? new TextEncoder().encode(options.key))
      : options.key
  const signingKey =
    explicitKey ??
    (Option.isSome(keySvcOpt) ? keySvcOpt.value.primaryKey : DEFAULT_FALLBACK_SIGNING_KEY)

  const url = new URL(pathOrUrl, baseOrigin)
  for (const [k, v] of Object.entries(options.query ?? {})) {
    url.searchParams.set(k, String(v))
  }
  const ttlMs =
    options.expiresInMs ??
    (options.expiresIn !== undefined
      ? Duration.toMillis(Duration.fromInputUnsafe(options.expiresIn))
      : undefined)
  if (ttlMs !== undefined) {
    url.searchParams.set("expires", String(Math.trunc(nowMs + Math.max(1, ttlMs))))
  }
  const canonical = canonicalSignedPayload(url.pathname, url.searchParams)
  const mac = crypto
    .createHmac("sha256", Buffer.from(signingKey))
    .update(canonical, "utf8")
    .digest("hex")
  url.searchParams.set("signature", mac)
  return url.toString()
})

export const verifySignedUrl: (
  requestOrUrl: Request | CoalesceRequest | string,
  options?: {
    readonly key?: Uint8Array | string | undefined
    readonly previousKeys?: ReadonlyArray<Uint8Array> | undefined
  }
) => Effect.Effect<void, HttpSecurityError> = Effect.fn("Middleware.verifySignedUrl")(function* (
  requestOrUrl: Request | CoalesceRequest | string,
  options?: {
    readonly key?: Uint8Array | string | undefined
    readonly previousKeys?: ReadonlyArray<Uint8Array> | undefined
  }
) {
  const keySvcOpt = yield* Effect.serviceOption(AppSigningKey)
  const nowMs = yield* Clock.currentTimeMillis
  const rawUrl = typeof requestOrUrl === "string" ? requestOrUrl : requestOrUrl.url
  const parsed = safeParseUrl(rawUrl, "http://localhost:3000")
  if (parsed === null) {
    return yield* new HttpSecurityError({
      status: 403,
      code: "invalid_signature",
      message: "Malformed signed URL."
    })
  }
  const providedSig = parsed.searchParams.get("signature")
  if (!providedSig || !/^[0-9a-f]{64}$/i.test(providedSig)) {
    return yield* new HttpSecurityError({
      status: 403,
      code: "invalid_signature",
      message: "Missing or malformed URL signature."
    })
  }

  const expiresRaw = parsed.searchParams.get("expires")
  if (expiresRaw !== null) {
    if (!/^[0-9]{1,16}$/.test(expiresRaw)) {
      return yield* new HttpSecurityError({
        status: 403,
        code: "invalid_signature",
        message: "Malformed URL expiration timestamp."
      })
    }
    const expiresMs = Number(expiresRaw)
    if (nowMs > expiresMs) {
      return yield* new HttpSecurityError({
        status: 403,
        code: "expired_signature",
        message: "Signed URL has expired."
      })
    }
  }

  const explicitKey =
    typeof options?.key === "string"
      ? (decodeSingleAppKey(options.key) ?? new TextEncoder().encode(options.key))
      : options?.key
  const candidates: Array<Uint8Array> = []
  if (explicitKey) {
    candidates.push(explicitKey)
  } else if (Option.isSome(keySvcOpt)) {
    candidates.push(keySvcOpt.value.primaryKey, ...keySvcOpt.value.previousKeys)
  } else {
    candidates.push(DEFAULT_FALLBACK_SIGNING_KEY)
  }
  for (const prev of options?.previousKeys ?? []) {
    candidates.push(prev)
  }

  const canonical = canonicalSignedPayload(parsed.pathname, parsed.searchParams)
  const lowerProvided = providedSig.toLowerCase()
  let verified = false
  for (const key of candidates) {
    const expected = crypto
      .createHmac("sha256", Buffer.from(key))
      .update(canonical, "utf8")
      .digest("hex")
    if (constantTimeEqualStrings(lowerProvided, expected)) {
      verified = true
      break
    }
  }
  if (!verified) {
    return yield* new HttpSecurityError({
      status: 403,
      code: "invalid_signature",
      message: "Invalid URL signature."
    })
  }
})

// ---- Core `CoalesceRequest`, `CoalesceResponse` (`Response`), and `RequestContext` ----

export interface CookieSerializeOptions {
  readonly maxAgeSec?: number | undefined
  readonly path?: string | undefined
  readonly domain?: string | undefined
  readonly httpOnly?: boolean | undefined
  readonly secure?: boolean | undefined
  readonly sameSite?: "lax" | "strict" | "none" | undefined
  readonly encrypted?: boolean | undefined
}

export interface PendingCookieInstruction {
  readonly name: string
  readonly value: string
  readonly options: CookieSerializeOptions
}

export function parseRawCookieHeader(header: string | null | undefined): Map<string, string> {
  const map = new Map<string, string>()
  if (!header || header.trim().length === 0) return map
  const parts = header.split(";")
  for (const part of parts) {
    const eqIdx = part.indexOf("=")
    if (eqIdx <= 0) continue
    const k = part.slice(0, eqIdx).trim()
    const v = part.slice(eqIdx + 1).trim()
    if (k.length === 0) continue
    try {
      map.set(k, decodeURIComponent(v))
    } catch {
      map.set(k, v)
    }
  }
  return map
}

const SAME_SITE_LABELS: Readonly<Record<"lax" | "strict" | "none", string>> = {
  lax: "Lax",
  strict: "Strict",
  none: "None"
}

export function serializeSetCookieHeader(
  name: string,
  encodedValue: string,
  options: CookieSerializeOptions = {}
): string {
  const segments: Array<string> = [`${name}=${encodeURIComponent(encodedValue)}`]
  segments.push(`Path=${options.path ?? "/"}`)
  if (options.maxAgeSec !== undefined) {
    segments.push(`Max-Age=${Math.trunc(options.maxAgeSec)}`)
  }
  if (options.domain) {
    segments.push(`Domain=${options.domain}`)
  }
  const sameSite = options.sameSite ?? "lax"
  segments.push(`SameSite=${SAME_SITE_LABELS[sameSite]}`)
  if (options.httpOnly !== false) {
    segments.push("HttpOnly")
  }
  if (options.secure === true) {
    segments.push("Secure")
  }
  return segments.join("; ")
}

export interface FileValidationOptions {
  readonly maxBytes?: number | undefined
  readonly allowedMimeTypes?: ReadonlyArray<string> | undefined
}

export interface CoalesceRequest {
  readonly raw: Request
  readonly method: string
  readonly url: string
  readonly path: string
  readonly headers: Headers
  readonly header: (name: string) => string | undefined
  readonly ip: () => string
  readonly normalizedIp: () => string
  readonly protocol: () => "http" | "https"
  readonly cookie: (name: string) => Option.Option<string>
  readonly rawCookie: (name: string) => Option.Option<string>
  readonly expectsJson: () => boolean
  readonly isCoalesceVisit: () => boolean
  readonly isPrecognitive: () => boolean
  readonly file: (
    fieldName: string,
    options?: FileValidationOptions | undefined
  ) => Effect.Effect<UploadedFile, HttpSecurityError>
}

export interface SseEventChunk {
  readonly id?: string | undefined
  readonly event?: string | undefined
  readonly retryMs?: number | undefined
  readonly data: unknown
}

export class CoalesceResponse {
  readonly statusCode: number
  readonly headers: Headers
  readonly bodyPayload: Uint8Array | string | ReadableStream<Uint8Array> | null
  readonly cookiesToSet: ReadonlyArray<PendingCookieInstruction>
  readonly deferredBackFallback?: string | undefined
  readonly flashData?: Readonly<Record<string, unknown>> | undefined
  readonly isSseStream: boolean

  constructor(params: {
    readonly statusCode: number
    readonly headers?: HeadersInit | undefined
    readonly bodyPayload?: Uint8Array | string | ReadableStream<Uint8Array> | null | undefined
    readonly cookiesToSet?: ReadonlyArray<PendingCookieInstruction> | undefined
    readonly deferredBackFallback?: string | undefined
    readonly flashData?: Readonly<Record<string, unknown>> | undefined
    readonly isSseStream?: boolean | undefined
  }) {
    this.statusCode = params.statusCode
    this.headers = new Headers(params.headers)
    this.bodyPayload = params.bodyPayload ?? null
    this.cookiesToSet = params.cookiesToSet ?? []
    this.deferredBackFallback = params.deferredBackFallback
    this.flashData = params.flashData
    this.isSseStream = params.isSseStream ?? false
  }

  withStatus(status: number): CoalesceResponse {
    return new CoalesceResponse({
      statusCode: status,
      headers: this.headers,
      bodyPayload: this.bodyPayload,
      cookiesToSet: this.cookiesToSet,
      deferredBackFallback: this.deferredBackFallback,
      flashData: this.flashData,
      isSseStream: this.isSseStream
    })
  }

  withHeader(name: string, value: string): CoalesceResponse {
    const nextHeaders = new Headers(this.headers)
    nextHeaders.set(name, value)
    return new CoalesceResponse({
      statusCode: this.statusCode,
      headers: nextHeaders,
      bodyPayload: this.bodyPayload,
      cookiesToSet: this.cookiesToSet,
      deferredBackFallback: this.deferredBackFallback,
      flashData: this.flashData,
      isSseStream: this.isSseStream
    })
  }

  withCookie(
    name: string,
    value: string,
    options: CookieSerializeOptions = {}
  ): CoalesceResponse {
    const nextCookies = this.cookiesToSet.slice()
    nextCookies.push({ name, value, options })
    return new CoalesceResponse({
      statusCode: this.statusCode,
      headers: this.headers,
      bodyPayload: this.bodyPayload,
      cookiesToSet: nextCookies,
      deferredBackFallback: this.deferredBackFallback,
      flashData: this.flashData,
      isSseStream: this.isSseStream
    })
  }

  static json(
    data: unknown,
    options?: {
      readonly status?: number | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
    }
  ): CoalesceResponse {
    const headers = new Headers(options?.headers)
    if (!headers.has("content-type")) {
      headers.set("Content-Type", "application/json; charset=utf-8")
    }
    return new CoalesceResponse({
      statusCode: options?.status ?? 200,
      headers,
      bodyPayload: JSON.stringify(data)
    })
  }

  static html(
    markup: string,
    options?: {
      readonly status?: number | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
    }
  ): CoalesceResponse {
    const headers = new Headers(options?.headers)
    if (!headers.has("content-type")) {
      headers.set("Content-Type", "text/html; charset=utf-8")
    }
    return new CoalesceResponse({
      statusCode: options?.status ?? 200,
      headers,
      bodyPayload: markup
    })
  }

  static text(
    content: string,
    options?: {
      readonly status?: number | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
    }
  ): CoalesceResponse {
    const headers = new Headers(options?.headers)
    if (!headers.has("content-type")) {
      headers.set("Content-Type", "text/plain; charset=utf-8")
    }
    return new CoalesceResponse({
      statusCode: options?.status ?? 200,
      headers,
      bodyPayload: content
    })
  }

  static noContent(headers?: Readonly<Record<string, string>> | undefined): CoalesceResponse {
    return new CoalesceResponse({
      statusCode: 204,
      headers,
      bodyPayload: null
    })
  }

  static redirect(
    location: string,
    options?: {
      readonly status?: number | undefined
      readonly flash?: Readonly<Record<string, unknown>> | undefined
    }
  ): CoalesceResponse {
    const headers = new Headers({ Location: location })
    return new CoalesceResponse({
      statusCode: options?.status ?? 302,
      headers,
      bodyPayload: null,
      flashData: options?.flash
    })
  }

  static back(
    fallbackUrl = "/",
    options?: {
      readonly status?: number | undefined
      readonly flash?: Readonly<Record<string, unknown>> | undefined
    }
  ): CoalesceResponse {
    return new CoalesceResponse({
      statusCode: options?.status ?? 302,
      headers: new Headers({ Location: normalizeSafeFallbackPath(fallbackUrl) }),
      bodyPayload: null,
      deferredBackFallback: fallbackUrl,
      flashData: options?.flash
    })
  }
}

export const Response = CoalesceResponse

export class CoalesceResponseBuilder {
  private currentStatus = 200
  private readonly currentHeaders = new Headers()
  private readonly pendingCookies: Array<PendingCookieInstruction> = []

  status(code: number): this {
    this.currentStatus = code
    return this
  }

  header(name: string, value: string): this {
    this.currentHeaders.set(name, value)
    return this
  }

  cookie(name: string, value: string, options: CookieSerializeOptions = {}): this {
    this.pendingCookies.push({ name, value, options })
    return this
  }

  json(data: unknown): CoalesceResponse {
    if (!this.currentHeaders.has("content-type")) {
      this.currentHeaders.set("Content-Type", "application/json; charset=utf-8")
    }
    return new CoalesceResponse({
      statusCode: this.currentStatus,
      headers: this.currentHeaders,
      bodyPayload: JSON.stringify(data),
      cookiesToSet: this.pendingCookies
    })
  }

  html(markup: string): CoalesceResponse {
    if (!this.currentHeaders.has("content-type")) {
      this.currentHeaders.set("Content-Type", "text/html; charset=utf-8")
    }
    return new CoalesceResponse({
      statusCode: this.currentStatus,
      headers: this.currentHeaders,
      bodyPayload: markup,
      cookiesToSet: this.pendingCookies
    })
  }

  empty(): CoalesceResponse {
    return new CoalesceResponse({
      statusCode: this.currentStatus,
      headers: this.currentHeaders,
      bodyPayload: null,
      cookiesToSet: this.pendingCookies
    })
  }
}

export interface AuthActorSummary {
  readonly id: string
  readonly handle?: string | undefined
  readonly email?: string | undefined
  readonly role?: string | undefined
  readonly accountId?: string | undefined
  readonly workspaceIds: ReadonlyArray<string>
  readonly tokenAbilities?: ReadonlyArray<string> | undefined
  readonly guard?: "session" | "pat" | "oa3e" | "passkey" | undefined
}

export interface RequestAuthContext {
  readonly user: Option.Option<AuthActorSummary>
  readonly guard: string | undefined
  readonly sessionId: string | undefined
  readonly actorIdOrUndefined: () => string | undefined
  readonly requireActor: <Actor = AuthActorSummary>() => Effect.Effect<Actor, unknown>
  readonly tokenCan: (ability: string) => boolean
  readonly login: (
    user: AuthActorSummary,
    options?: { readonly rememberFor?: Duration.Input | undefined }
  ) => Effect.Effect<void, unknown>
  readonly loginById: (
    userId: string,
    options?: { readonly rememberFor?: Duration.Input | undefined }
  ) => Effect.Effect<AuthActorSummary, unknown>
  readonly logoutCurrentDevice: () => Effect.Effect<void, unknown>
  readonly logoutAllDevices: () => Effect.Effect<void, unknown>
}

export interface RenderablePageLike<Props, R = never> {
  readonly render: (
    ctx: RequestContext,
    props: Props
  ) => Effect.Effect<CoalesceResponse, unknown, R>
}

export interface RequestSessionBag {
  readonly id: string
  readonly get: (key: string) => unknown
  readonly set: (key: string, value: unknown) => void
  readonly delete: (key: string) => void
  readonly regenerate: () => string
  readonly csrfToken: () => string
  readonly flash: (key: string, value: unknown) => void
  readonly getFlash: (key: string) => unknown
}

export interface RequestContext {
  readonly requestId: string
  readonly request: CoalesceRequest
  readonly params: Readonly<Record<string, string>>
  readonly models: Readonly<Record<string, unknown>>
  readonly query: Readonly<Record<string, string | undefined>>
  readonly parsedQuery: Readonly<Record<string, unknown>>
  readonly body: unknown
  readonly validated: unknown
  readonly wantsJson: boolean
  readonly user: AuthActorSummary | null
  readonly auth: RequestAuthContext
  readonly session: RequestSessionBag
  readonly sharedProps: Readonly<Record<string, unknown>>
  readonly meta: Readonly<Record<string, unknown>>
  readonly assetVersion: string
  readonly defaultTheme: "psionic" | "darklit" | "arcade"
  readonly viteManifest?: Readonly<Record<string, ViteManifestChunk>> | undefined
  readonly response: () => CoalesceResponseBuilder
  readonly json: (
    data: unknown,
    options?: {
      readonly status?: number | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
    }
  ) => Effect.Effect<CoalesceResponse>
  readonly html: (
    markup: string,
    options?: {
      readonly status?: number | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
    }
  ) => Effect.Effect<CoalesceResponse>
  readonly text: (
    content: string,
    options?: {
      readonly status?: number | undefined
      readonly headers?: Readonly<Record<string, string>> | undefined
    }
  ) => Effect.Effect<CoalesceResponse>
  readonly noContent: () => Effect.Effect<CoalesceResponse>
  readonly redirect: (
    location: string,
    options?: {
      readonly status?: number | undefined
      readonly flash?: Readonly<Record<string, unknown>> | undefined
    }
  ) => Effect.Effect<CoalesceResponse>
  readonly back: (
    optionsOrFallback?:
      | string
      | {
          readonly fallback?: string | undefined
          readonly status?: number | undefined
          readonly flash?: Readonly<Record<string, unknown>> | undefined
        }
  ) => Effect.Effect<CoalesceResponse>
  readonly page: <Props, R = never>(
    pageDef: RenderablePageLike<Props, R>,
    props: Props
  ) => Effect.Effect<CoalesceResponse, unknown, R>
  readonly sse: <E, R>(
    events: Stream.Stream<SseEventChunk, E, R>,
    options?: { readonly keepAliveMs?: number | undefined }
  ) => Effect.Effect<CoalesceResponse, never, R>
  readonly download: (
    rootDir: string,
    relativePath: string,
    options?: { readonly filename?: string | undefined }
  ) => Effect.Effect<CoalesceResponse, StorageError>
  readonly onFinish: (callback: Effect.Effect<void> | (() => void | Promise<void>)) => void
  readonly afterResponse: (callback: Effect.Effect<void> | (() => void | Promise<void>)) => void
  readonly withMeta: (key: string, value: unknown) => RequestContext
  readonly withBody: (nextBody: unknown) => RequestContext
  readonly withValidated: (nextValidated: unknown) => RequestContext
  readonly withAuth: (actor: AuthActorSummary | null, guard?: string | undefined) => RequestContext
  readonly withSharedProps: (extra: Readonly<Record<string, unknown>>) => RequestContext
  readonly withModels: (models: Readonly<Record<string, unknown>>) => RequestContext
}

export interface ViteManifestChunk {
  readonly file: string
  readonly src?: string | undefined
  readonly isEntry?: boolean | undefined
  readonly css?: ReadonlyArray<string> | undefined
  readonly imports?: ReadonlyArray<string> | undefined
}

export type MiddlewareNext = (
  ctx: RequestContext
) => Effect.Effect<CoalesceResponse, unknown, unknown>

export interface MiddlewareDefinition<E = unknown, R = never> {
  readonly _kind: "CoalesceMiddleware"
  readonly name: string
  readonly handle: (
    ctx: RequestContext,
    next: MiddlewareNext
  ) => Effect.Effect<CoalesceResponse, E, R>
}

export type MiddlewareRef = string | MiddlewareDefinition<unknown, unknown>

export interface CorsMiddlewareOptions {
  readonly allowedOrigins: ReadonlyArray<string>
  readonly allowedMethods?: ReadonlyArray<string> | undefined
  readonly allowedHeaders?: ReadonlyArray<string> | undefined
  readonly exposeHeaders?: ReadonlyArray<string> | undefined
  readonly allowCredentials?: boolean | undefined
  readonly maxAgeSec?: number | undefined
}

export interface MiddlewareConfig {
  readonly global?: ReadonlyArray<MiddlewareRef> | undefined
  readonly web?: ReadonlyArray<MiddlewareRef> | undefined
  readonly api?: ReadonlyArray<MiddlewareRef> | undefined
  readonly realtime?: ReadonlyArray<MiddlewareRef> | undefined
  readonly aliases?: Readonly<Record<string, MiddlewareDefinition<unknown, unknown>>> | undefined
  readonly trustedProxies?: string | ReadonlyArray<string> | undefined
  readonly trustedHosts?: ReadonlyArray<string> | undefined
  readonly trimStrings?: {
    readonly except?: ReadonlyArray<string> | undefined
    readonly convertEmptyToNull?: boolean | undefined
  } | undefined
  readonly cors?: CorsMiddlewareOptions | undefined
  readonly bodyLimits?: BodyLimitOptions | undefined
  readonly unencryptedCookies?: ReadonlyArray<string> | undefined
}

export const Middleware = {
  define: <E = never, R = never>(options: {
    readonly name: string
    readonly handle: (
      ctx: RequestContext,
      next: MiddlewareNext
    ) => Effect.Effect<CoalesceResponse, E, R>
  }): MiddlewareDefinition<E, R> => ({
    _kind: "CoalesceMiddleware",
    name: options.name,
    handle: options.handle
  })
} as const

// ---- Built-In Security Middleware Constructors ----

export function trustHosts(
  allowedPatterns: ReadonlyArray<string>
): MiddlewareDefinition<HttpSecurityError> {
  return Middleware.define({
    name: "trustHosts",
    handle: (ctx, next) =>
      Effect.gen(function* () {
        let host = ctx.request.header("host")
        if (host === undefined) {
          host = safeParseUrl(ctx.request.url)?.host
        }
        if (!validateTrustedHostHeader(host, allowedPatterns)) {
          return yield* new HttpSecurityError({
            status: 400,
            code: "untrusted_host",
            message: "Untrusted Host header rejected."
          })
        }
        return yield* next(ctx) as Effect.Effect<CoalesceResponse, HttpSecurityError>
      })
  })
}

export function trustedProxies(
  cidrsOrIps: string | ReadonlyArray<string>
): MiddlewareDefinition<never> {
  const parsed = parseTrustedProxyCidrs(cidrsOrIps)
  const rules = parsed.ok ? parsed.rules : []
  return Middleware.define({
    name: "trustProxies",
    handle: (ctx, next) =>
      next(ctx.withMeta("trustedProxyRuleCount", rules.length)) as Effect.Effect<CoalesceResponse>
  })
}

export function trimStrings(options?: {
  readonly except?: ReadonlyArray<string> | undefined
  readonly convertEmptyToNull?: boolean | undefined
}): MiddlewareDefinition<never> {
  return Middleware.define({
    name: "trimStrings",
    handle: (ctx, next) => {
      const trimmedBody = trimPayloadStrings(ctx.body, options)
      return next(ctx.withBody(trimmedBody)) as Effect.Effect<CoalesceResponse>
    }
  })
}

export function cors(options: CorsMiddlewareOptions): MiddlewareDefinition<never> {
  const methods = (options.allowedMethods ?? ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]).join(", ")
  const headers = (
    options.allowedHeaders ?? ["Content-Type", "Authorization", "X-CSRF-Token", "X-Coalesce", "Precognition"]
  ).join(", ")
  const maxAge = String(options.maxAgeSec ?? 600)

  return Middleware.define({
    name: "cors",
    handle: (ctx, next) =>
      Effect.gen(function* () {
        const origin = ctx.request.header("origin")
        if (!origin) {
          return yield* next(ctx) as Effect.Effect<CoalesceResponse>
        }
        const allowsWildcard =
          options.allowedOrigins.includes("*") && options.allowCredentials !== true
        const originMatched =
          allowsWildcard ||
          options.allowedOrigins.some((o) => o.toLowerCase() === origin.toLowerCase())

        if (!originMatched) {
          if (ctx.request.method === "OPTIONS") {
            return CoalesceResponse.json(
              { code: "cors_origin_denied", message: "Origin not permitted." },
              { status: 403 }
            ).withHeader("Vary", "Origin")
          }
          return yield* next(ctx) as Effect.Effect<CoalesceResponse>
        }

        const allowOriginValue = allowsWildcard ? "*" : origin
        const applyHeaders = (res: CoalesceResponse): CoalesceResponse => {
          let updated = res
            .withHeader("Access-Control-Allow-Origin", allowOriginValue)
            .withHeader("Vary", "Origin")
          if (options.allowCredentials === true && !allowsWildcard) {
            updated = updated.withHeader("Access-Control-Allow-Credentials", "true")
          }
          if (options.exposeHeaders && options.exposeHeaders.length > 0) {
            updated = updated.withHeader(
              "Access-Control-Expose-Headers",
              options.exposeHeaders.join(", ")
            )
          }
          return updated
        }

        if (ctx.request.method === "OPTIONS" && ctx.request.header("access-control-request-method")) {
          return applyHeaders(
            CoalesceResponse.noContent({
              "Access-Control-Allow-Methods": methods,
              "Access-Control-Allow-Headers": headers,
              "Access-Control-Max-Age": maxAge
            })
          )
        }

        const res = yield* next(ctx) as Effect.Effect<CoalesceResponse>
        return applyHeaders(res)
      })
  })
}

export function securityHeaders(options?: {
  readonly hsts?: boolean | undefined
}): MiddlewareDefinition<never> {
  return Middleware.define({
    name: "securityHeaders",
    handle: (ctx, next) =>
      Effect.gen(function* () {
        let res = yield* next(ctx) as Effect.Effect<CoalesceResponse>
        res = res
          .withHeader("X-Content-Type-Options", "nosniff")
          .withHeader("X-Frame-Options", "DENY")
          .withHeader("Referrer-Policy", "strict-origin-when-cross-origin")
        if (options?.hsts === true) {
          res = res.withHeader(
            "Strict-Transport-Security",
            "max-age=63072000; includeSubDomains; preload"
          )
        }
        return res
      })
  })
}

const SAFE_CSRF_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS", "TRACE"])

export function verifyCsrfToken(): MiddlewareDefinition<HttpSecurityError> {
  return Middleware.define({
    name: "csrf",
    handle: (ctx, next) =>
      Effect.gen(function* () {
        if (SAFE_CSRF_METHODS.has(ctx.request.method)) {
          return yield* next(ctx) as Effect.Effect<CoalesceResponse, HttpSecurityError>
        }
        // Stateless Bearer PAT / OA3E token authentication is not vulnerable to ambient browser CSRF
        if (ctx.auth.guard === "pat" || ctx.auth.guard === "oa3e") {
          return yield* next(ctx) as Effect.Effect<CoalesceResponse, HttpSecurityError>
        }
        const expected = ctx.session.csrfToken()
        const headerToken =
          ctx.request.header("x-csrf-token") ?? ctx.request.header("x-xsrf-token")
        const bodyToken =
          typeof ctx.body === "object" && ctx.body !== null && "_token" in ctx.body
            ? ctx.body._token
            : undefined
        const candidate =
          typeof headerToken === "string" && headerToken.length > 0
            ? headerToken
            : typeof bodyToken === "string"
              ? bodyToken
              : ""

        if (!constantTimeEqualStrings(candidate, expected)) {
          return yield* new HttpSecurityError({
            status: 419,
            code: "csrf_mismatch",
            message: "CSRF token mismatch."
          })
        }
        return yield* next(ctx) as Effect.Effect<CoalesceResponse, HttpSecurityError>
      })
  })
}

export function createDownloadResponse(
  rootDir: string,
  relativePath: string,
  options?: { readonly filename?: string | undefined }
): Effect.Effect<CoalesceResponse, StorageError> {
  return Effect.map(openInRoot(rootDir, relativePath), (file) => {
    const safeFilename = sanitizeClientFilename(
      options?.filename ?? file.relativePath.split("/").pop() ?? "download"
    )
    return new CoalesceResponse({
      statusCode: 200,
      headers: {
        "Content-Type": file.contentType,
        "Content-Length": String(file.byteLength),
        "Content-Disposition": `attachment; filename="${safeFilename}"`,
        "X-Content-Type-Options": "nosniff"
      },
      bodyPayload: file.bytes
    })
  })
}

export { normalizeRateLimitIp }
