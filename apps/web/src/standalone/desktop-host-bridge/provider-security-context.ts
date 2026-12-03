// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: provider-security-context, #14322).
import { timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { errCode as getErrCode, isObj, type UnknownRecord } from "./bridge-types.ts"
import { redactDesktopSecrets } from "./constants-and-env.ts"

export interface DesktopProviderCredential {
  readonly kind?: unknown
  readonly apiKey?: unknown
  readonly accessToken?: unknown
  readonly bedrockApiKey?: unknown
  readonly organizationId?: unknown
  readonly baseUrl?: unknown
  readonly gcpProject?: unknown
  readonly gcpLocation?: unknown
  readonly awsRegion?: unknown
  readonly [key: string]: unknown
}

export interface DesktopDefaultUpstreamOrigins {
  readonly anthropic?: string | undefined
  readonly openai?: string | undefined
  readonly google?: string | undefined
}

export type DesktopUpstreamModelIdResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: string }

export type DesktopUpstreamOriginResult =
  | { readonly ok: true; readonly origin: string }
  | { readonly ok: false; readonly message: string }

export interface WorktreeLibraryFileInput {
  readonly relativePath?: string | undefined
  readonly path?: string | undefined
  readonly content?: string | undefined
}

export interface MaterializeWorktreeProjectContextOptions {
  readonly memoryDoc?: string | undefined
  readonly libraryFiles?: ReadonlyArray<WorktreeLibraryFileInput | UnknownRecord> | undefined
}

export type DesktopHeadersLike =
  | Headers
  | { readonly get: (name: string) => string | null | undefined }
  | Readonly<Record<string, string | ReadonlyArray<string> | undefined>>
  | UnknownRecord

export type DesktopUsageLimitScope = "capacity" | "overloaded" | "quota_exhausted" | "rate_limit"

export type DesktopUsageLimitInfo = {
  readonly code: "usage_limit"
  readonly provider: string
  readonly providerAccountId?: string
  readonly scope: DesktopUsageLimitScope
  readonly message: string
  readonly retryable: true
  readonly resetAtMs?: number
  readonly retryAfterMs?: number
}

export interface ClassifyDesktopUsageLimitOptions {
  readonly provider?: string | undefined
  readonly providerAccountId?: string | undefined
  readonly status?: number | undefined
  readonly headers?: DesktopHeadersLike | null | undefined
  readonly body?: unknown
  readonly ending?: string | undefined
  readonly text?: string | undefined
  readonly cachedResetAtMs?: number | undefined
  readonly nowMs?: number | undefined
}

export const isDesktopLoopbackAddr = (addr: unknown): boolean =>
  addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1"

export const safeEqualDesktopSecret = (a: unknown, b: unknown): boolean => {
  if (typeof a !== "string" || typeof b !== "string" || a.length === 0 || b.length === 0) return false
  const ba = Buffer.from(a, "utf8")
  const bb = Buffer.from(b, "utf8")
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}

export const asDesktopRec = (v: unknown): UnknownRecord | null => (isObj(v) ? v : null)

type DesktopUpstreamBaseUrlResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly message: string }

const validateDesktopUpstreamBaseUrl = (raw: unknown): DesktopUpstreamBaseUrlResult => {
  const trimmed = String(raw || "").trim()
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x20\x7f]/.test(trimmed) || trimmed.includes("?") || trimmed.includes("#")) {
    return { ok: false as const, message: "Base URL must be a valid public HTTPS URL." }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false as const, message: "Base URL must be a valid public HTTPS URL." }
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search !== "" || parsed.hash !== "") {
    return { ok: false as const, message: "Base URL must use https:// without credentials, query, or fragment." }
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "")
  if (
    !host ||
    host.includes(":") ||
    host.startsWith("[") ||
    !host.includes(".") ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localdomain") ||
    host.endsWith(".home.arpa") ||
    host === "metadata.google.internal" ||
    host === "metadata.goog" ||
    host === "instance-data" ||
    /^(?:0|10|127)\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.0\.0\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^198\.1[89]\./.test(host) ||
    /^172\.(?:1[6-9]|2\d|3[01])\./.test(host) ||
    /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
    /^(?:22[4-9]|2[3-5]\d)\./.test(host)
  ) {
    return { ok: false as const, message: "Base URL must target a public HTTPS host." }
  }
  return { ok: true as const, url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}` }
}

const DESKTOP_AWS_REGION_RE = /^[a-z]{2}(?:-[a-z]+)+-\d+$/

const DESKTOP_GCP_LOCATION_RE = /^(?:global|us|eu|[a-z]{2,}(?:-[a-z0-9]+)+\d)$/

const DESKTOP_GCP_PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/

const DESKTOP_UPSTREAM_MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,127}$/

export const validateDesktopUpstreamModelId = (raw: unknown): DesktopUpstreamModelIdResult => {
  const value = String(raw || "").trim()
  if (
    value.length === 0 ||
    value.length > 128 ||
    value === "." ||
    value === ".." ||
    value.includes("..") ||
    !DESKTOP_UPSTREAM_MODEL_ID_RE.test(value)
  ) {
    return { ok: false as const, message: "Invalid upstream model identifier." }
  }
  return { ok: true as const, value }
}

export const resolveDesktopUpstreamOrigin = (
  provider: string,
  cred?: DesktopProviderCredential | null | undefined,
  defaultUpstreamOrigins?: DesktopDefaultUpstreamOrigins | null | undefined
): DesktopUpstreamOriginResult => {
  let validatedVertexLocation = ""
  if (cred?.kind === "vertex_adc") {
    const gcpProject = String(cred.gcpProject || "").trim()
    const gcpLocation = String(cred.gcpLocation || "us-central1").trim() || "us-central1"
    if (
      gcpProject.length < 6 ||
      gcpProject.length > 30 ||
      !DESKTOP_GCP_PROJECT_RE.test(gcpProject) ||
      gcpLocation.length === 0 ||
      gcpLocation.length > 40 ||
      !DESKTOP_GCP_LOCATION_RE.test(gcpLocation)
    ) {
      return { ok: false as const, message: "Invalid Vertex gcpProject or gcpLocation." }
    }
    validatedVertexLocation = gcpLocation
  }
  let validatedAwsRegion = ""
  if (cred?.kind === "bedrock") {
    const region = String(cred.awsRegion || "us-east-1").trim() || "us-east-1"
    if (region.length === 0 || region.length > 32 || !DESKTOP_AWS_REGION_RE.test(region)) {
      return { ok: false as const, message: "Invalid Bedrock awsRegion." }
    }
    validatedAwsRegion = region
  }
  const customBase = typeof cred?.baseUrl === "string" ? cred.baseUrl.trim() : ""
  if (customBase.length > 0) {
    const validated = validateDesktopUpstreamBaseUrl(customBase)
    if (!validated.ok) return { ok: false as const, message: validated.message }
    return { ok: true as const, origin: validated.url }
  }
  if (cred?.kind === "vertex_adc") {
    const defaultOrigin =
      provider === "anthropic" ? defaultUpstreamOrigins?.anthropic : defaultUpstreamOrigins?.google
    if (defaultOrigin) return { ok: true as const, origin: String(defaultOrigin).replace(/\/+$/, "") }
    const candidate =
      validatedVertexLocation === "global"
        ? "https://aiplatform.googleapis.com"
        : `https://${validatedVertexLocation}-aiplatform.googleapis.com`
    const verified = validateDesktopUpstreamBaseUrl(candidate)
    if (!verified.ok) return { ok: false as const, message: verified.message }
    return { ok: true as const, origin: verified.url }
  }
  if (cred?.kind === "bedrock") {
    if (defaultUpstreamOrigins?.anthropic) {
      return { ok: true as const, origin: String(defaultUpstreamOrigins.anthropic).replace(/\/+$/, "") }
    }
    const candidate = `https://bedrock-runtime.${validatedAwsRegion}.amazonaws.com`
    const verified = validateDesktopUpstreamBaseUrl(candidate)
    if (!verified.ok) return { ok: false as const, message: verified.message }
    return { ok: true as const, origin: verified.url }
  }
  const fallback =
    provider === "anthropic"
      ? defaultUpstreamOrigins?.anthropic || "https://api.anthropic.com"
      : provider === "openai"
        ? defaultUpstreamOrigins?.openai || "https://api.openai.com"
        : defaultUpstreamOrigins?.google || "https://generativelanguage.googleapis.com"
  return { ok: true as const, origin: String(fallback).replace(/\/+$/, "") }
}

export const isSafeDesktopRawProxyPath = (rawUrl: unknown): boolean => {
  const rawPath = String(rawUrl || "/").split(/[?#]/, 1)[0] || ""
  if (!rawPath.startsWith("/") || rawPath.length > 1024) return false
  if (/[\x00-\x1f\x7f\\@]/.test(rawPath)) return false
  if (rawPath.includes("..") || rawPath.includes("//")) return false
  const lower = rawPath.toLowerCase()
  if (
    lower.includes("%2e") ||
    lower.includes("%2f") ||
    lower.includes("%5c") ||
    lower.includes("%00") ||
    lower.includes("%40")
  ) {
    return false
  }
  return true
}

export const isSafeDesktopSubpath = (subpath: unknown): subpath is string => {
  if (typeof subpath !== "string" || !subpath.startsWith("/") || subpath.length > 512) return false
  if (/[\x00-\x1f\x7f\\@]/.test(subpath)) return false
  if (subpath.includes("..") || subpath.includes("//")) return false
  const lower = subpath.toLowerCase()
  if (
    lower.includes("%2e") ||
    lower.includes("%2f") ||
    lower.includes("%5c") ||
    lower.includes("%00") ||
    lower.includes("%40")
  ) {
    return false
  }
  return true
}

export const normalizeDesktopPassthroughPath = (provider: string, subpath: unknown): string | null => {
  if (!isSafeDesktopSubpath(subpath)) return null
  if (provider === "anthropic") {
    if (subpath === "/v1/messages" || subpath === "/messages") return "/v1/messages"
    if (subpath === "/v1/messages/count_tokens" || subpath === "/messages/count_tokens") {
      return "/v1/messages/count_tokens"
    }
    if (subpath === "/v1/models" || subpath === "/models") return "/v1/models"
    return null
  }
  if (provider === "openai") {
    if (subpath === "/v1/responses" || subpath === "/responses") return "/v1/responses"
    if (subpath === "/v1/models" || subpath === "/models") return "/v1/models"
    return null
  }
  if (provider === "google") {
    if (subpath.startsWith("/v1beta/") || subpath.startsWith("/v1/")) return subpath
    return null
  }
  return null
}

const DESKTOP_STRIPPED_QUERY_KEYS = new Set([
  "key",
  "api_key",
  "apikey",
  "access_token",
  "auth",
  "token"
])

export const sanitizeDesktopUpstreamSearch = (rawSearch: string | null | undefined): string => {
  if (!rawSearch) return ""
  const sp = new URLSearchParams(rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch)
  for (const k of Array.from(sp.keys())) {
    if (DESKTOP_STRIPPED_QUERY_KEYS.has(k.toLowerCase())) sp.delete(k)
  }
  const s = sp.toString()
  return s ? `?${s}` : ""
}

export const joinDesktopBaseAndPath = (baseOrigin: string | null | undefined, targetPath: string): string => {
  const cleanBase = String(baseOrigin || "").replace(/\/+$/, "")
  const cleanPath = targetPath.startsWith("/") ? targetPath : `/${targetPath}`
  if (cleanBase.endsWith("/v1") && cleanPath.startsWith("/v1/")) {
    return `${cleanBase}${cleanPath.slice(3)}`
  }
  return `${cleanBase}${cleanPath}`
}

const isSafeLibraryRelativePath = (rel: unknown): rel is string => {
  if (typeof rel !== "string" || rel.length === 0 || rel.length > 240) return false
  if (rel.startsWith("/") || rel.startsWith("\\") || rel.includes("\\") || /[\x00-\x1f\x7f]/.test(rel)) {
    return false
  }
  const parts = rel.split("/")
  for (const p of parts) {
    if (!p || p === "." || p === ".." || p === ".git" || p === "node_modules") return false
  }
  return true
}

const lstatOrNull = (p: string): fs.Stats | null => {
  try {
    return fs.lstatSync(p)
  } catch (err) {
    if (getErrCode(err) === "ENOENT") return null
    throw err
  }
}

export const isSymlinkOrDangling = (p: string): boolean => {
  const st = lstatOrNull(p)
  return st !== null && st.isSymbolicLink()
}

const ensureSafeDirSegments = (baseRealDir: string, dirParts: ReadonlyArray<string>): string => {
  let cur = baseRealDir
  const rootPrefix = `${baseRealDir}${path.sep}`
  for (const part of dirParts) {
    cur = path.join(cur, part)
    const st = lstatOrNull(cur)
    if (st !== null) {
      if (st.isSymbolicLink()) {
        throw new Error(`Refusing to traverse symlink inside worktree: ${part}`)
      }
      if (!st.isDirectory()) {
        throw new Error(`Expected directory inside worktree, found non-directory: ${part}`)
      }
    } else {
      fs.mkdirSync(cur)
    }
  }
  const realCur = fs.realpathSync(cur)
  if (realCur !== baseRealDir && !realCur.startsWith(rootPrefix)) {
    throw new Error(`Directory path escaped worktree root: ${cur}`)
  }
  return realCur
}

const writeFileNoFollow = (filePath: string, content: string, label: string): void => {
  const st = lstatOrNull(filePath)
  if (st !== null) {
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to write ${label} through symlink.`)
    }
    if (st.isDirectory()) {
      throw new Error(`Refusing to overwrite directory ${label}.`)
    }
  }
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_TRUNC |
    (typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0)
  let fd: number | undefined
  try {
    fd = fs.openSync(filePath, flags, 0o644)
    fs.writeFileSync(fd, content, "utf8")
  } catch (err) {
    const code = getErrCode(err)
    if (code === "ELOOP" || code === "EMLINK") {
      throw new Error(`Refusing to write ${label} through symlink (${code}).`)
    }
    throw err
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore close error
      }
    }
  }
}

export const materializeWorktreeProjectContext = (
  worktreeDir: string,
  { memoryDoc = "", libraryFiles = [] }: MaterializeWorktreeProjectContextOptions = {}
): { root: string; written: Array<string> } => {
  const realRoot = fs.realpathSync(path.resolve(worktreeDir))
  const rootPrefix = `${realRoot}${path.sep}`
  const written: Array<string> = []

  if (typeof memoryDoc === "string" && memoryDoc.trim().length > 0) {
    const memPath = path.resolve(realRoot, "MEMORY.md")
    if (!memPath.startsWith(rootPrefix)) {
      throw new Error("MEMORY.md path escaped worktree root.")
    }
    writeFileNoFollow(memPath, `${memoryDoc.trim()}\n`, "MEMORY.md")
    written.push("MEMORY.md")
  }

  if (Array.isArray(libraryFiles) && libraryFiles.length > 0) {
    const validatedItems: Array<{ rel: string; content: string }> = []
    for (const item of libraryFiles.slice(0, 100)) {
      if (!isObj(item)) continue
      const rel = String(item.relativePath || item.path || "").trim()
      if (!isSafeLibraryRelativePath(rel)) {
        throw new Error(`Unsafe library file path rejected: ${rel}`)
      }
      validatedItems.push({ rel, content: String(item.content ?? "") })
    }
    if (validatedItems.length > 0) {
      const realLibRoot = ensureSafeDirSegments(realRoot, [".library"])
      const libPrefix = `${realLibRoot}${path.sep}`

      for (const { rel, content } of validatedItems) {
        const parts = rel.split("/")
        const dirParts = parts.slice(0, -1)
        const fileName = parts[parts.length - 1] ?? ""
        const realParent = ensureSafeDirSegments(realLibRoot, dirParts)
        const target = path.join(realParent, fileName)
        if (!target.startsWith(libPrefix)) {
          throw new Error(`Library file path escaped .library root: ${rel}`)
        }
        writeFileNoFollow(target, content, `.library/${rel}`)
        written.push(`.library/${rel}`)
      }
    }
  }
  return { root: realRoot, written }
}

export const stripDesktopModelPrefix = (model: unknown): string => {
  const t = String(model || "").trim()
  const lower = t.toLowerCase()
  for (const p of ["anthropic/", "openai/", "google/"]) {
    if (lower.startsWith(p)) return t.slice(p.length)
  }
  return t
}

const DESKTOP_SIGNED_NUM_RE = /^[+-]?\d+(?:\.\d+)?$/

const DESKTOP_FULL_DURATION_RE =
  /^(?:\d+(?:\.\d+)?\s*(?:ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)\s*)+$/i

const DESKTOP_USAGE_LIMIT_TEXT_RE =
  /\b(?:rate[\s_-]*limit(?:ed|s|\s+exceeded|\s+reached)?|too\s+many\s+requests|usage[\s_-]*limit(?:ed|\s+exceeded|\s+reached)?|quota[\s_-]*(?:exceeded|exhausted|limit)|insufficient_quota|resource_exhausted|overloaded_error|capacity\s+exhausted|hit\s+your\s+(?:usage|rate|session|weekly|daily)\s+limit|out\s+of\s+(?:extra\s+)?usage)\b/i

const DESKTOP_HTTP_429_FP_RE =
  /\b(?:line|lines|col|column|port|id|pr|issue|commit|build|run|test|step|code)\s*#?\s*429\b/gi

const DESKTOP_HTTP_429_POS_RE =
  /\b(?:http(?:\/\d(?:\.\d)?)?\s+429|status(?:\s+code)?\s*[:=]?\s*429|error\s+429|\b429\s+(?:too\s+many|rate\s+limit|resource_exhausted))\b/i

export const normalizeDesktopEpochMs = (raw: number): number | undefined => {
  if (!Number.isFinite(raw) || raw <= 0) return undefined
  return raw < 100_000_000_000 ? Math.round(raw * 1000) : Math.round(raw)
}

const parseDesktopDurationMs = (raw: unknown): number | undefined => {
  const clean = String(raw || "").trim()
  if (clean.length === 0 || clean.startsWith("-")) return undefined
  const plainNumber = /^(\d+(?:\.\d+)?)$/.exec(clean)
  if (plainNumber) {
    const secs = Number(plainNumber[1])
    return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : undefined
  }
  if (!DESKTOP_FULL_DURATION_RE.test(clean)) return undefined
  const tokenRe =
    /(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)(?![a-zA-Z])/gi
  let totalMs = 0
  let matched = false
  let match: RegExpExecArray | null
  while ((match = tokenRe.exec(clean)) !== null) {
    const num = Number(match[1])
    const unit = (match[2] ?? "").toLowerCase()
    if (!Number.isFinite(num) || num < 0) continue
    matched = true
    if (unit === "ms" || unit.startsWith("millisecond")) totalMs += num
    else if (unit === "s" || unit.startsWith("sec")) totalMs += num * 1000
    else if (unit === "m" || unit.startsWith("min")) totalMs += num * 60_000
    else if (unit === "h" || unit.startsWith("hr") || unit.startsWith("hour")) totalMs += num * 3_600_000
    else if (unit === "d" || unit.startsWith("day")) totalMs += num * 86_400_000
  }
  return matched ? Math.round(totalMs) : undefined
}

const parseDesktopIsoOrHttpDateMs = (raw: unknown): number | undefined => {
  const trimmed = String(raw || "").trim()
  if (!trimmed || DESKTOP_SIGNED_NUM_RE.test(trimmed)) return undefined
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

const isHeaderGetter = (
  h: unknown
): h is { readonly get: (name: string) => string | null | undefined } =>
  typeof h === "object" && h !== null && typeof (h as { readonly get?: unknown }).get === "function"

const getDesktopHeader = (
  headers: DesktopHeadersLike | null | undefined,
  name: string
): string | undefined => {
  if (!headers) return undefined
  const lower = name.toLowerCase()
  if (isHeaderGetter(headers)) {
    const v = headers.get(lower)
    return v === null ? undefined : v
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      if (typeof v === "string") return v
      if (Array.isArray(v) && typeof v[0] === "string") return v[0]
    }
  }
  return undefined
}

export const classifyDesktopUsageLimit = ({
  provider = "unknown",
  providerAccountId = undefined,
  status = undefined,
  headers = undefined,
  body = undefined,
  ending = undefined,
  text = undefined,
  cachedResetAtMs = undefined,
  nowMs = Date.now()
}: ClassifyDesktopUsageLimitOptions = {}): DesktopUsageLimitInfo | null => {
  const endingLower = String(ending || "").trim().toLowerCase()
  if (
    (endingLower === "finished" || endingLower === "completed" || endingLower === "end_turn") &&
    status !== 429 &&
    status !== 529
  ) {
    return null
  }
  let bodyObj: UnknownRecord | null = null
  let bodyRawText = ""
  if (typeof body === "string") {
    bodyRawText = body
    try {
      bodyObj = asDesktopRec(JSON.parse(body))
    } catch {
      bodyObj = null
    }
  } else if (body && typeof body === "object") {
    bodyObj = asDesktopRec(body)
    try {
      bodyRawText = JSON.stringify(body)
    } catch {
      bodyRawText = ""
    }
  }
  const errObj = asDesktopRec(bodyObj?.error) || bodyObj
  const errType = typeof errObj?.type === "string" ? errObj.type : ""
  const errCode = typeof errObj?.code === "string" ? errObj.code : ""
  const errStatus = typeof errObj?.status === "string" ? errObj.status : ""
  const errNumCode = typeof errObj?.code === "number" ? errObj.code : undefined
  const errMessage = typeof errObj?.message === "string" ? errObj.message.trim() : ""
  const rateLimitInfo =
    asDesktopRec(bodyObj?.rate_limit_info) || asDesktopRec(errObj?.rate_limit_info)
  const rateLimitStatus = typeof rateLimitInfo?.status === "string" ? rateLimitInfo.status : ""
  const rawMessage = String(text || errMessage || bodyRawText || "").trim()
  const combined = [rawMessage, errType, errCode, errStatus].filter(Boolean).join(" ")

  const isStatusLimit = status === 429 || status === 529 || errNumCode === 429
  const isEndingLimit = endingLower === "usage_limit" || endingLower === "no_capacity"
  const isStructuredLimit =
    errType === "rate_limit_error" ||
    errType === "overloaded_error" ||
    errCode === "rate_limit_exceeded" ||
    errCode === "insufficient_quota" ||
    errCode === "usage_limit" ||
    errStatus === "RESOURCE_EXHAUSTED" ||
    rateLimitStatus === "rejected" ||
    bodyObj?.error === "rate_limit"
  const stripped429 = combined.replace(DESKTOP_HTTP_429_FP_RE, "")
  const isTextLimit =
    DESKTOP_USAGE_LIMIT_TEXT_RE.test(combined) ||
    (combined.includes("429") && DESKTOP_HTTP_429_POS_RE.test(stripped429))

  if (!isStatusLimit && !isEndingLimit && !isStructuredLimit && !isTextLimit) return null

  let resetAtMs: number | undefined
  let retryAfterMs: number | undefined

  const epochCandidates = [
    rateLimitInfo?.resetsAt,
    rateLimitInfo?.resets_at,
    bodyObj?.resetsAt,
    bodyObj?.resets_at,
    bodyObj?.reset_at_ms,
    bodyObj?.resetAtMs,
    errObj?.resetsAt,
    errObj?.resets_at,
    errObj?.reset_at_ms,
    errObj?.resetAtMs
  ]
  for (const val of epochCandidates) {
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      resetAtMs = normalizeDesktopEpochMs(val)
      if (resetAtMs !== undefined) break
    } else if (typeof val === "string" && val.trim().length > 0) {
      const t = val.trim()
      if (DESKTOP_SIGNED_NUM_RE.test(t)) {
        const n = Number(t)
        if (Number.isFinite(n) && n > 0) resetAtMs = normalizeDesktopEpochMs(n)
      } else {
        resetAtMs = parseDesktopIsoOrHttpDateMs(t)
      }
      if (resetAtMs !== undefined) break
    }
  }

  if (headers) {
    const retryMsHdr = getDesktopHeader(headers, "retry-after-ms")
    if (retryAfterMs === undefined && retryMsHdr !== undefined) {
      const ms = Number(retryMsHdr)
      if (Number.isFinite(ms) && ms > 0) {
        retryAfterMs = Math.round(ms)
        if (resetAtMs === undefined) resetAtMs = nowMs + retryAfterMs
      }
    }
    const retryHdr = getDesktopHeader(headers, "retry-after")
    if (retryHdr !== undefined) {
      const t = retryHdr.trim()
      if (DESKTOP_SIGNED_NUM_RE.test(t)) {
        const secs = Number(t)
        if (Number.isFinite(secs) && secs >= 0) {
          const ms = Math.round(secs * 1000)
          if (retryAfterMs === undefined) retryAfterMs = ms
          if (resetAtMs === undefined) resetAtMs = nowMs + ms
        }
      } else {
        const dateMs = parseDesktopIsoOrHttpDateMs(t)
        if (dateMs !== undefined) {
          if (resetAtMs === undefined) resetAtMs = dateMs
          if (retryAfterMs === undefined) retryAfterMs = Math.max(0, dateMs - nowMs)
        }
      }
    }
    for (const h of [
      "anthropic-ratelimit-unified-reset",
      "anthropic-ratelimit-requests-reset",
      "anthropic-ratelimit-tokens-reset",
      "anthropic-ratelimit-input-tokens-reset",
      "anthropic-ratelimit-output-tokens-reset"
    ]) {
      const raw = getDesktopHeader(headers, h)
      if (!raw) continue
      const t = raw.trim()
      let ms: number | undefined
      if (DESKTOP_SIGNED_NUM_RE.test(t)) {
        const n = Number(t)
        if (Number.isFinite(n) && n > 0) ms = normalizeDesktopEpochMs(n)
      } else {
        ms = parseDesktopIsoOrHttpDateMs(t)
      }
      if (ms !== undefined && (resetAtMs === undefined || ms > resetAtMs)) {
        resetAtMs = ms
        retryAfterMs = Math.max(0, ms - nowMs)
      }
    }
    for (const h of ["x-ratelimit-reset-requests", "x-ratelimit-reset-tokens"]) {
      const raw = getDesktopHeader(headers, h)
      if (!raw) continue
      const durMs = parseDesktopDurationMs(raw)
      if (durMs !== undefined && durMs > 0) {
        const cand = nowMs + durMs
        if (resetAtMs === undefined || cand > resetAtMs) {
          resetAtMs = cand
          retryAfterMs = durMs
        }
      }
    }
    const xReset = getDesktopHeader(headers, "x-ratelimit-reset")
    if (resetAtMs === undefined && xReset !== undefined) {
      const t = xReset.trim()
      if (DESKTOP_SIGNED_NUM_RE.test(t)) {
        const n = Number(t)
        if (Number.isFinite(n) && n > 0) resetAtMs = normalizeDesktopEpochMs(n)
      } else {
        resetAtMs = parseDesktopIsoOrHttpDateMs(t)
      }
    }
  }

  if (resetAtMs === undefined && rawMessage.length > 0) {
    const emb = /reset_at_ms\s*[:=]\s*(\d{10,16})/i.exec(rawMessage)
    if (emb) resetAtMs = normalizeDesktopEpochMs(Number(emb[1]))
  }
  if (resetAtMs === undefined && cachedResetAtMs !== undefined && cachedResetAtMs > 0) {
    resetAtMs = normalizeDesktopEpochMs(cachedResetAtMs)
  }
  if (retryAfterMs === undefined && resetAtMs !== undefined) {
    retryAfterMs = Math.max(0, resetAtMs - nowMs)
  }

  const scope: DesktopUsageLimitScope =
    status === 529 || errType === "overloaded_error"
      ? endingLower === "no_capacity"
        ? "capacity"
        : "overloaded"
      : errCode === "insufficient_quota" || errStatus === "RESOURCE_EXHAUSTED"
        ? "quota_exhausted"
        : "rate_limit"

  const message = redactDesktopSecrets(
    (rawMessage || "Provider usage limit exceeded.").replace(/[\r\n\0]+/g, " ").trim()
  ).slice(0, 240)

  return {
    code: "usage_limit",
    provider,
    ...(providerAccountId ? { providerAccountId } : {}),
    scope,
    message,
    retryable: true,
    ...(resetAtMs !== undefined ? { resetAtMs } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {})
  }
}
