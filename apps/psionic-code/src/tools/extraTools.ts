/**
 * Layer 3 — Built-in productivity tools matching OpenCode & Coder Book:
 * - `todowrite` / `todoread` + `TodoStore` for structured session task tracking
 * - `webfetch` with SSRF host checks, bounded timeout, and HTML-to-Markdown conversion
 */
import dns from "node:dns/promises"
import { encodePlaceholderHeaderValue } from "@openagentsinc/agent/sandbox/lastHopCredentialProxy.ts"
import {
  createStreamingSecretMask,
  type SecretVault
} from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { TaskId } from "../contracts/ids.ts"
import type { WorkspaceTool } from "./workspaceTools.ts"

export const TodoItemStatus = Schema.Literals(["pending", "in_progress", "completed", "cancelled"])
export type TodoItemStatus = typeof TodoItemStatus.Type

export const TodoItemPriority = Schema.Literals(["high", "medium", "low"])
export type TodoItemPriority = typeof TodoItemPriority.Type

export const TodoItemSchema = Schema.Struct({
  id: TaskId,
  content: Schema.NonEmptyString,
  status: TodoItemStatus,
  priority: Schema.optionalKey(TodoItemPriority)
})
export type TodoItem = typeof TodoItemSchema.Type

const TodoListSchema = Schema.Array(TodoItemSchema)
const TodoListFromJsonString = Schema.fromJsonString(TodoListSchema)

const TodoWriteArgsSchema = Schema.Struct({
  todos: Schema.Union([TodoListSchema, TodoListFromJsonString])
})
const TodoWriteArgsJson = Schema.fromJsonString(TodoWriteArgsSchema)

const WebFetchArgsSchema = Schema.Struct({
  url: Schema.NonEmptyString,
  prompt: Schema.optionalKey(Schema.String),
  max_chars: Schema.optionalKey(Schema.Number)
})
const WebFetchArgsJson = Schema.fromJsonString(WebFetchArgsSchema)

export interface TodoSummaryCounts {
  readonly completed: number
  readonly total: number
}

export class TodoStore {
  private items: Array<TodoItem> = []
  private readonly listeners = new Set<() => void>()

  list(): ReadonlyArray<TodoItem> {
    return this.items
  }

  replaceAll(next: ReadonlyArray<TodoItem>): void {
    this.items = [...next]
    for (const listener of this.listeners) {
      listener()
    }
  }

  clear(): void {
    this.replaceAll([])
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSummaryCounts(): TodoSummaryCounts {
    let completed = 0
    for (const item of this.items) {
      if (item.status === "completed") completed += 1
    }
    return { completed, total: this.items.length }
  }

  formatList(): string {
    if (this.items.length === 0) {
      return "No active todos in this session."
    }
    const { completed, total } = this.getSummaryCounts()
    const lines: Array<string> = [`Session todos (${completed}/${total} completed):`]
    for (const item of this.items) {
      const icon = Match.value(item.status).pipe(
        Match.when("completed", () => "✓"),
        Match.when("in_progress", () => "◐"),
        Match.when("cancelled", () => "✕"),
        Match.when("pending", () => "○"),
        Match.exhaustive
      )
      const prio = item.priority ? ` [${item.priority}]` : ""
      lines.push(`  ${icon} ${item.content}${prio} (${item.id})`)
    }
    return lines.join("\n")
  }
}

export function createTodoTools(store: TodoStore): ReadonlyArray<WorkspaceTool> {
  const todowrite: WorkspaceTool = {
    name: "todowrite",
    description:
      "Create or update the structured session task checklist (`todos`: array of `{ id, content, status: 'pending'|'in_progress'|'completed'|'cancelled', priority?: 'high'|'medium'|'low' }`).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        todos: {
          type: "string",
          description:
            "JSON array of todo objects `{ id, content, status, priority? }` representing the complete updated checklist."
        }
      },
      required: ["todos"]
    },
    readOnly: false,
    concurrencySafe: false,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => false,
    isReadOnly: () => false,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(TodoWriteArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error:
            "Invalid `todowrite` arguments. Expected `{ todos: [{ id, content, status: 'pending'|'in_progress'|'completed'|'cancelled' }] }`."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(TodoWriteArgsJson)(raw.trim() || "{}")
      return Option.isSome(decoded) ? `${decoded.value.todos.length} items` : ""
    },
    executeRaw: (rawArgs) =>
      Effect.sync(() => {
        const decoded = Schema.decodeOption(TodoWriteArgsJson)(rawArgs.trim() || "{}")
        if (Option.isNone(decoded)) {
          return {
            ok: false,
            preview: "invalid todos",
            content:
              "Invalid `todowrite` arguments. Expected `{ todos: [{ id, content, status: 'pending'|'in_progress'|'completed'|'cancelled' }] }`."
          }
        }
        store.replaceAll(decoded.value.todos)
        const { completed, total } = store.getSummaryCounts()
        return {
          ok: true,
          preview: `${completed}/${total} done`,
          content: store.formatList()
        }
      })
  }

  const todoread: WorkspaceTool = {
    name: "todoread",
    description: "Read the current session todo checklist.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {},
      required: []
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    isDestructive: () => false,
    summarizeArgs: () => "",
    executeRaw: () =>
      Effect.sync(() => {
        const { completed, total } = store.getSummaryCounts()
        return {
          ok: true,
          preview: total === 0 ? "empty" : `${completed}/${total} done`,
          content: store.formatList()
        }
      })
  }

  return [todoread, todowrite]
}

function isBlockedIpv4Int(ipv4: number): boolean {
  const a = (ipv4 >>> 24) & 0xff
  const b = (ipv4 >>> 16) & 0xff
  const c = (ipv4 >>> 8) & 0xff
  // 0.0.0.0/8 (unspecified / current network)
  if (a === 0) return true
  // 10.0.0.0/8 (RFC 1918)
  if (a === 10) return true
  // 100.64.0.0/10 (CGNAT, RFC 6598)
  if (a === 100 && b >= 64 && b <= 127) return true
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true
  // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 169 && b === 254) return true
  // 172.16.0.0/12 (RFC 1918)
  if (a === 172 && b >= 16 && b <= 31) return true
  // 192.0.0.0/24 (IETF protocol assignments) & 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  // 192.168.0.0/16 (RFC 1918)
  if (a === 192 && b === 168) return true
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true
  // 198.51.100.0/24 (TEST-NET-2) & 203.0.113.0/24 (TEST-NET-3)
  if ((a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) return true
  // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved / broadcast)
  if (a >= 224) return true
  return false
}

function parseIpv4Part(part: string): number | undefined {
  if (part.length === 0) return undefined
  if (/^0x[0-9a-f]+$/i.test(part)) {
    const val = Number.parseInt(part.slice(2), 16)
    return Number.isSafeInteger(val) && val >= 0 ? val : undefined
  }
  if (/^0[0-7]+$/.test(part)) {
    const val = Number.parseInt(part, 8)
    return Number.isSafeInteger(val) && val >= 0 ? val : undefined
  }
  if (/^\d+$/.test(part)) {
    const val = Number.parseInt(part, 10)
    return Number.isSafeInteger(val) && val >= 0 ? val : undefined
  }
  return undefined
}

/**
 * Parse canonical dotted-quad IPv4 as well as non-canonical encodings accepted by
 * URL/OS resolvers (decimal integer `2130706433`, hex `0x7f000001`, octal `0177.0.0.1`,
 * shorthand `127.1`). Returns unsigned 32-bit integer or `undefined` if not an IPv4 literal.
 */
function parseIpv4Literal(host: string): number | undefined {
  const parts = host.split(".")
  if (parts.length < 1 || parts.length > 4) return undefined
  const nums: Array<number> = []
  for (const p of parts) {
    const parsed = parseIpv4Part(p)
    if (parsed === undefined) return undefined
    nums.push(parsed)
  }
  if (nums.length === 1) {
    const n = nums[0]!
    return n <= 0xffffffff ? n >>> 0 : undefined
  }
  if (nums.length === 2) {
    const [a, b] = nums as [number, number]
    if (a > 0xff || b > 0xffffff) return undefined
    return ((a << 24) | b) >>> 0
  }
  if (nums.length === 3) {
    const [a, b, c] = nums as [number, number, number]
    if (a > 0xff || b > 0xff || c > 0xffff) return undefined
    return ((a << 24) | (b << 16) | c) >>> 0
  }
  const [a, b, c, d] = nums as [number, number, number, number]
  if (a > 0xff || b > 0xff || c > 0xff || d > 0xff) return undefined
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0
}

function parseIpv6Groups(raw: string): ReadonlyArray<number> | undefined {
  // Strip optional zone ID (e.g. `fe80::1%en0`)
  const zoneIdx = raw.indexOf("%")
  const addr = zoneIdx >= 0 ? raw.slice(0, zoneIdx) : raw
  if (!addr.includes(":")) return undefined

  let working = addr
  // Handle embedded dotted-quad IPv4 tail (e.g. `::ffff:127.0.0.1`)
  const lastColon = working.lastIndexOf(":")
  const tail = working.slice(lastColon + 1)
  if (tail.includes(".")) {
    const ipv4 = parseIpv4Literal(tail)
    if (ipv4 === undefined) return undefined
    const hi = ((ipv4 >>> 16) & 0xffff).toString(16)
    const lo = (ipv4 & 0xffff).toString(16)
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`
  }

  const halves = working.split("::")
  if (halves.length > 2) return undefined
  const left = halves[0] && halves[0].length > 0 ? halves[0].split(":") : []
  const right = halves.length === 2 && halves[1] && halves[1].length > 0 ? halves[1].split(":") : []

  const parseSide = (items: ReadonlyArray<string>): Array<number> | undefined => {
    const out: Array<number> = []
    for (const item of items) {
      if (!/^[0-9a-f]{1,4}$/i.test(item)) return undefined
      out.push(Number.parseInt(item, 16))
    }
    return out
  }

  const leftNums = parseSide(left)
  const rightNums = parseSide(right)
  if (!leftNums || !rightNums) return undefined

  if (halves.length === 1) {
    return leftNums.length === 8 ? leftNums : undefined
  }
  const missing = 8 - (leftNums.length + rightNums.length)
  if (missing < 1) return undefined
  return [...leftNums, ...Array<number>(missing).fill(0), ...rightNums]
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const clean = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "")
  if (clean.length === 0) return true

  const ipv4 = parseIpv4Literal(clean)
  if (ipv4 !== undefined) {
    return isBlockedIpv4Int(ipv4)
  }

  const v6 = parseIpv6Groups(clean)
  if (v6 !== undefined) {
    const [g0, g1, g2, g3, g4, g5, g6, g7] = v6 as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number
    ]
    // Unspecified `::` or loopback `::1`
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0) {
      if (g7 === 0 || g7 === 1) return true
    }
    // IPv4-mapped IPv6 `::ffff:0:0/96` or IPv4-compatible `::/96`
    if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) {
      const mapped = ((g6 << 16) | g7) >>> 0
      return isBlockedIpv4Int(mapped)
    }
    // NAT64 well-known prefix `64:ff9b::/96` or local `64:ff9b:1::/48`
    if (g0 === 0x0064 && g1 === 0xff9b && ((g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) || g2 === 1)) {
      const mapped = ((g6 << 16) | g7) >>> 0
      return isBlockedIpv4Int(mapped)
    }
    // Unique local addresses `fc00::/7`
    if ((g0 & 0xfe00) === 0xfc00) return true
    // Link-local `fe80::/10`
    if ((g0 & 0xffc0) === 0xfe80) return true
    // Site-local deprecated `fec0::/10`
    if ((g0 & 0xffc0) === 0xfec0) return true
    // Multicast `ff00::/8`
    if ((g0 & 0xff00) === 0xff00) return true
    // Documentation `2001:db8::/32`
    if (g0 === 0x2001 && g1 === 0x0db8) return true
    return false
  }

  return false
}

export function isBlockedWebFetchHost(hostname: string): boolean {
  const lower = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "")
  if (
    lower.length === 0 ||
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal") ||
    lower === "metadata.google.internal"
  ) {
    return true
  }
  return isBlockedIpAddress(lower)
}

export const DEFAULT_WEBFETCH_CACHE_TTL_MS = 15 * 60 * 1000
export const DEFAULT_WEBFETCH_CACHE_MAX_ENTRIES = 100
export const DEFAULT_WEBFETCH_CACHE_MAX_BYTES = 50 * 1024 * 1024

export type WebFetchDnsLookup = (
  hostname: string
) => Promise<ReadonlyArray<{ readonly address: string }>>

export interface WebFetchCrossHostRedirectInfo {
  readonly status: number
  readonly fromUrl: string
  readonly toUrl: string
  readonly fromHost: string
  readonly toHost: string
}

export interface WebFetchPromptExtractionInput {
  readonly url: string
  readonly prompt: string
  readonly content: string
  readonly contentType: string
  readonly status: number
  readonly cached: boolean
  readonly signal?: AbortSignal | undefined
}

export type WebFetchPromptExtractor = (
  input: WebFetchPromptExtractionInput
) => Promise<string>

export interface WebFetchCacheEntry {
  readonly url: string
  readonly finalUrl: string
  readonly status: number
  readonly contentType: string
  readonly readableContent: string
  readonly byteLength: number
  readonly fetchedAt: number
  readonly expiresAt: number
}

export interface WebFetchUrlCacheOptions {
  readonly ttlMs?: number | undefined
  readonly maxEntries?: number | undefined
  readonly maxBytes?: number | undefined
  readonly now?: (() => number) | undefined
}

export interface WebFetchCacheStats {
  readonly entries: number
  readonly totalBytes: number
  readonly hits: number
  readonly misses: number
  readonly evictions: number
}

/**
 * Bounded LRU + TTL URL cache for `webfetch` (default 15-minute TTL, 100 entries, 50 MiB).
 */
export class WebFetchUrlCache {
  private readonly ttlMs: number
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly getNow: () => number
  private readonly entries = new Map<string, WebFetchCacheEntry>()
  private totalBytesCount = 0
  private hitsCount = 0
  private missesCount = 0
  private evictionsCount = 0

  constructor(options: WebFetchUrlCacheOptions = {}) {
    this.ttlMs = Math.max(1_000, Math.floor(options.ttlMs ?? DEFAULT_WEBFETCH_CACHE_TTL_MS))
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_WEBFETCH_CACHE_MAX_ENTRIES))
    this.maxBytes = Math.max(1_024, Math.floor(options.maxBytes ?? DEFAULT_WEBFETCH_CACHE_MAX_BYTES))
    this.getNow = options.now ?? (() => Date.now())
  }

  get size(): number {
    return this.entries.size
  }

  get totalBytes(): number {
    return this.totalBytesCount
  }

  getStats(): WebFetchCacheStats {
    return {
      entries: this.entries.size,
      totalBytes: this.totalBytesCount,
      hits: this.hitsCount,
      misses: this.missesCount,
      evictions: this.evictionsCount
    }
  }

  pruneExpired(): number {
    const now = this.getNow()
    let pruned = 0
    for (const [key, entry] of this.entries.entries()) {
      if (now >= entry.expiresAt) {
        this.entries.delete(key)
        this.totalBytesCount = Math.max(0, this.totalBytesCount - entry.byteLength)
        pruned += 1
      }
    }
    return pruned
  }

  get(url: string): WebFetchCacheEntry | undefined {
    const key = normalizeWebFetchCacheKey(url)
    const entry = this.entries.get(key)
    if (!entry) {
      this.missesCount += 1
      return undefined
    }
    const now = this.getNow()
    if (now >= entry.expiresAt) {
      this.entries.delete(key)
      this.totalBytesCount = Math.max(0, this.totalBytesCount - entry.byteLength)
      this.missesCount += 1
      return undefined
    }
    // Promote to most-recently-used
    this.entries.delete(key)
    this.entries.set(key, entry)
    this.hitsCount += 1
    return entry
  }

  set(
    url: string,
    input: {
      readonly finalUrl: string
      readonly status: number
      readonly contentType: string
      readonly readableContent: string
    }
  ): boolean {
    const byteLength = Buffer.byteLength(input.readableContent, "utf8")
    if (byteLength > this.maxBytes) {
      return false
    }
    const key = normalizeWebFetchCacheKey(url)
    const existing = this.entries.get(key)
    if (existing) {
      this.entries.delete(key)
      this.totalBytesCount = Math.max(0, this.totalBytesCount - existing.byteLength)
    }

    this.pruneExpired()

    const now = this.getNow()
    const entry: WebFetchCacheEntry = {
      url: key,
      finalUrl: input.finalUrl,
      status: input.status,
      contentType: input.contentType,
      readableContent: input.readableContent,
      byteLength,
      fetchedAt: now,
      expiresAt: now + this.ttlMs
    }
    this.entries.set(key, entry)
    this.totalBytesCount += byteLength

    // Evict least-recently-used entries until within both entry and byte caps
    while (this.entries.size > this.maxEntries || this.totalBytesCount > this.maxBytes) {
      const oldestKey = this.entries.keys().next().value as string | undefined
      if (oldestKey === undefined) break
      const oldest = this.entries.get(oldestKey)
      this.entries.delete(oldestKey)
      if (oldest) {
        this.totalBytesCount = Math.max(0, this.totalBytesCount - oldest.byteLength)
      }
      this.evictionsCount += 1
    }
    return true
  }

  delete(url: string): boolean {
    const key = normalizeWebFetchCacheKey(url)
    const existing = this.entries.get(key)
    if (!existing) return false
    this.entries.delete(key)
    this.totalBytesCount = Math.max(0, this.totalBytesCount - existing.byteLength)
    return true
  }

  clear(): void {
    this.entries.clear()
    this.totalBytesCount = 0
  }
}

export function normalizeWebFetchCacheKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl.trim())
    parsed.hash = ""
    return parsed.toString()
  } catch {
    return rawUrl.trim()
  }
}

function normalizeHostForRedirectCheck(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "")
}

/**
 * Return `true` when redirecting from `fromUrl` to `toUrl` crosses host boundaries
 * (different hostname, different effective port, or HTTPS -> HTTP downgrade).
 * Same-host redirects and same-host HTTP -> HTTPS upgrades return `false`.
 */
export function isCrossHostRedirect(fromUrl: URL, toUrl: URL): boolean {
  const fromHost = normalizeHostForRedirectCheck(fromUrl.hostname)
  const toHost = normalizeHostForRedirectCheck(toUrl.hostname)
  if (fromHost !== toHost) {
    return true
  }
  // Allow seamless same-host http:// -> https:// upgrade on default ports
  const fromDefaultPort = fromUrl.port === "" || (fromUrl.protocol === "http:" && fromUrl.port === "80") || (fromUrl.protocol === "https:" && fromUrl.port === "443")
  const toDefaultPort = toUrl.port === "" || (toUrl.protocol === "http:" && toUrl.port === "80") || (toUrl.protocol === "https:" && toUrl.port === "443")
  if (fromUrl.protocol === "http:" && toUrl.protocol === "https:" && fromDefaultPort && toDefaultPort) {
    return false
  }
  if (fromUrl.protocol === "https:" && toUrl.protocol === "http:") {
    return true
  }
  const fromPort = fromUrl.port || (fromUrl.protocol === "https:" ? "443" : "80")
  const toPort = toUrl.port || (toUrl.protocol === "https:" ? "443" : "80")
  return fromPort !== toPort
}

export interface CreateWebFetchToolOptions {
  readonly lookupImpl?: WebFetchDnsLookup | undefined
  readonly maxRedirects?: number | undefined
  /** Optional secondary-model extractor invoked when the caller supplies `prompt`. */
  readonly extractWithPrompt?: WebFetchPromptExtractor | undefined
  /** Shared URL cache instance, or `false` to disable caching (default: 15-min bounded LRU cache). */
  readonly cache?: WebFetchUrlCache | false | undefined
  readonly cacheTtlMs?: number | undefined
  readonly cacheMaxEntries?: number | undefined
  readonly cacheMaxBytes?: number | undefined
  readonly now?: (() => number) | undefined
  /**
   * Optional approval callback for cross-host redirects.
   * When omitted (and `allowCrossHostRedirects` is false), cross-host redirects return
   * a structured redirect notice requiring re-approval instead of blindly following.
   */
  readonly onCrossHostRedirect?: (
    (info: WebFetchCrossHostRedirectInfo) => boolean | Promise<boolean>
  ) | undefined
  /** Opt-in override to blindly follow cross-host redirects (default `false`). */
  readonly allowCrossHostRedirects?: boolean | undefined
  /** Optional `LastHopCredentialProxy` loopback URL (`http://127.0.0.1:<port>`) for zero-plaintext-secret forwarding. */
  readonly lastHopProxyUrl?: string | (() => string | undefined) | undefined
  /** Optional `SessionNonceSecretVault` whose `⟦secret:<nonce>:<name>⟧` placeholders are substituted at the last hop. */
  readonly secretVault?: SecretVault | undefined
  /** Optional child-safe request headers (e.g. `Authorization: Bearer ⟦secret:<nonce>:<name>⟧`). */
  readonly defaultHeaders?:
    | Readonly<Record<string, string>>
    | (() => Readonly<Record<string, string>>)
    | undefined
}

const defaultWebFetchLookup: WebFetchDnsLookup = (hostname) =>
  dns.lookup(hostname, { all: true })

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

export type SafePublicUrlResult =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly preview: string; readonly content: string }

/**
 * Validate that a target URL is a public `http://` or `https://` endpoint:
 * rejects embedded userinfo, loopback/private/link-local/metadata hostnames & IP literals
 * (including decimal/hex/octal/IPv4-mapped IPv6/NAT64 encodings), and DNS records resolving
 * to any private, loopback, or cloud-metadata IP address.
 */
export async function assertSafePublicUrl(
  rawUrl: string,
  lookupImpl: WebFetchDnsLookup = defaultWebFetchLookup
): Promise<SafePublicUrlResult> {
  return validateWebFetchUrlTarget(rawUrl, lookupImpl)
}

async function validateWebFetchUrlTarget(
  rawUrl: string,
  lookupImpl: WebFetchDnsLookup
): Promise<SafePublicUrlResult> {
  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawUrl.trim())
  } catch {
    return {
      ok: false,
      preview: "malformed url",
      content: `Invalid URL: '${rawUrl}'.`
    }
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return {
      ok: false,
      preview: "unsupported protocol",
      content: `Blocked protocol '${parsedUrl.protocol}'. Only http:// and https:// are allowed.`
    }
  }
  if (parsedUrl.username.length > 0 || parsedUrl.password.length > 0) {
    return {
      ok: false,
      preview: "credentials in url blocked",
      content: "Blocked URL containing embedded userinfo credentials."
    }
  }
  if (isBlockedWebFetchHost(parsedUrl.hostname)) {
    return {
      ok: false,
      preview: "private host blocked",
      content: `Blocked private/loopback host '${parsedUrl.hostname}'.`
    }
  }
  // Resolve DNS records before connecting so hostnames pointing to loopback/private/metadata IPs are rejected.
  const bareHost = parsedUrl.hostname.replace(/^\[|\]$/g, "")
  const isLiteralIp = parseIpv4Literal(bareHost) !== undefined || parseIpv6Groups(bareHost) !== undefined
  if (!isLiteralIp) {
    let records: ReadonlyArray<{ readonly address: string }>
    try {
      records = await lookupImpl(bareHost)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        preview: "dns resolution failed",
        content: `DNS resolution failed for '${parsedUrl.hostname}': ${msg}`
      }
    }
    if (records.length === 0) {
      return {
        ok: false,
        preview: "dns resolution failed",
        content: `DNS resolution returned no addresses for '${parsedUrl.hostname}'.`
      }
    }
    for (const rec of records) {
      if (isBlockedIpAddress(rec.address)) {
        return {
          ok: false,
          preview: "private ip blocked",
          content: `Blocked host '${parsedUrl.hostname}' resolving to private/loopback IP '${rec.address}'.`
        }
      }
    }
  }
  return { ok: true, url: parsedUrl }
}

export function htmlToReadableMarkdown(html: string): string {
  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "\n- $1")
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, "\n```\n$1\n```\n")
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, "`$1`")
    .replace(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, "[$2]($1)")
    .replace(/<\/(p|div|section|article|tr|br)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")

  text = text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()

  return text
}

export function createWebFetchTool(
  fetchImpl: typeof fetch = fetch,
  options: CreateWebFetchToolOptions = {}
): WorkspaceTool {
  const lookupImpl = options.lookupImpl ?? defaultWebFetchLookup
  const maxRedirects = Math.max(0, Math.min(10, options.maxRedirects ?? 5))
  const cache: WebFetchUrlCache | undefined =
    options.cache === false
      ? undefined
      : options.cache ??
        new WebFetchUrlCache({
          ttlMs: options.cacheTtlMs,
          maxEntries: options.cacheMaxEntries,
          maxBytes: options.cacheMaxBytes,
          now: options.now
        })
  const extractWithPrompt = options.extractWithPrompt
  const onCrossHostRedirect = options.onCrossHostRedirect
  const allowCrossHostRedirects = options.allowCrossHostRedirects === true

  return {
    name: "webfetch",
    description:
      "Fetch a public http(s) web page or API document and return readable Markdown/text (15s timeout, 15-minute URL LRU cache, cross-host redirect protection, optional `prompt`-guided extraction).",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Public http:// or https:// URL to fetch."
        },
        prompt: {
          type: "string",
          description:
            "Optional focused extraction prompt describing what information to extract from the fetched page."
        },
        max_chars: {
          type: "number",
          description: "Optional max characters to return (default 8000, max 12000)."
        }
      },
      required: ["url"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isConcurrencySafe: () => true,
    isReadOnly: () => true,
    isDestructive: () => false,
    validateInput: (input) => {
      const decoded = Schema.decodeUnknownOption(WebFetchArgsSchema)(input)
      if (Option.isNone(decoded)) {
        return {
          ok: false,
          error: "Invalid `webfetch` arguments. Expected `{ url: string, prompt?: string }`."
        }
      }
      return { ok: true }
    },
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(WebFetchArgsJson)(raw.trim() || "{}")
      return Option.isSome(decoded) ? decoded.value.url.slice(0, 64) : ""
    },
    executeRaw: (rawArgs, context) =>
      Effect.tryPromise({
        try: async () => {
          const decoded = Schema.decodeOption(WebFetchArgsJson)(rawArgs.trim() || "{}")
          if (Option.isNone(decoded)) {
            return {
              ok: false,
              preview: "invalid url",
              content: "Invalid `webfetch` arguments. Expected `{ url: string, prompt?: string }`."
            }
          }
          const resolvedProxyBaseUrl = (
            (typeof options.lastHopProxyUrl === "function"
              ? options.lastHopProxyUrl()
              : options.lastHopProxyUrl) ?? context?.sandbox?.lastHopProxy?.baseUrl
          )?.trim()
          const activeVault =
            options.secretVault ??
            context?.sandbox?.secretVault ??
            context?.sandbox?.lastHopProxy?.vault

          let initialUrl: URL
          if (resolvedProxyBaseUrl && !options.lookupImpl) {
            let parsedCandidate: URL
            try {
              parsedCandidate = new URL(decoded.value.url.trim())
            } catch {
              return {
                ok: false,
                preview: "malformed url",
                content: `Invalid URL: '${decoded.value.url}'.`
              }
            }
            if (parsedCandidate.protocol !== "http:" && parsedCandidate.protocol !== "https:") {
              return {
                ok: false,
                preview: "unsupported protocol",
                content: `Blocked protocol '${parsedCandidate.protocol}'. Only http:// and https:// are allowed.`
              }
            }
            if (parsedCandidate.username.length > 0 || parsedCandidate.password.length > 0) {
              return {
                ok: false,
                preview: "credentials in url blocked",
                content: "Blocked URL containing embedded userinfo credentials."
              }
            }
            initialUrl = parsedCandidate
          } else {
            const initialCheck = await validateWebFetchUrlTarget(decoded.value.url, lookupImpl)
            if (!initialCheck.ok) {
              return initialCheck
            }
            initialUrl = initialCheck.url
          }

          const maxChars = Math.max(
            500,
            Math.min(12_000, Math.round(decoded.value.max_chars ?? 8_000))
          )
          const extractionPrompt = decoded.value.prompt?.trim()
          const cacheKey = normalizeWebFetchCacheKey(initialUrl.toString())

          let finalUrl = initialUrl.toString()
          let status = 200
          let contentType = "text/plain"
          let readable: string
          let fromCache = false

          const cachedEntry = cache?.get(cacheKey)
          if (cachedEntry) {
            finalUrl = cachedEntry.finalUrl
            status = cachedEntry.status
            contentType = cachedEntry.contentType
            readable = cachedEntry.readableContent
            fromCache = true
          } else {
            let currentUrl = initialUrl
            let res: Response | undefined
            const rawExtraHeaders =
              typeof options.defaultHeaders === "function"
                ? options.defaultHeaders()
                : (options.defaultHeaders ?? {})
            const extraHeaders: Record<string, string> = {}
            for (const [hk, hv] of Object.entries(rawExtraHeaders)) {
              extraHeaders[hk] = encodePlaceholderHeaderValue(hv)
            }
            for (let hop = 0; hop <= maxRedirects; hop += 1) {
              const reqSignal = context?.signal
                ? AbortSignal.any([context.signal, AbortSignal.timeout(15_000)])
                : AbortSignal.timeout(15_000)
              const fetchTargetUrl = resolvedProxyBaseUrl
                ? `${resolvedProxyBaseUrl.replace(/\/+$/, "")}/${currentUrl.toString()}`
                : currentUrl.toString()
              res = await fetchImpl(fetchTargetUrl, {
                method: "GET",
                redirect: "manual",
                headers: {
                  "user-agent": "PsionicCode/0.2",
                  accept: "text/markdown, text/html, text/plain, application/json;q=0.9",
                  ...extraHeaders,
                  ...(resolvedProxyBaseUrl
                    ? {
                        "x-psionic-target-url": encodePlaceholderHeaderValue(
                          currentUrl.toString()
                        )
                      }
                    : {})
                },
                signal: reqSignal
              })
              if (REDIRECT_STATUSES.has(res.status)) {
                const location = res.headers.get("location")
                if (!location) {
                  return {
                    ok: false,
                    preview: `HTTP ${res.status}`,
                    content: `Redirect response (${res.status}) missing Location header.`
                  }
                }
                if (hop === maxRedirects) {
                  return {
                    ok: false,
                    preview: "too many redirects",
                    content: `Aborted after exceeding ${maxRedirects} redirects.`
                  }
                }
                let nextUrlStr: string
                try {
                  nextUrlStr = new URL(location, currentUrl).toString()
                } catch {
                  return {
                    ok: false,
                    preview: "malformed redirect",
                    content: `Invalid redirect Location '${location}'.`
                  }
                }
                // SSRF check runs BEFORE cross-host check so private/metadata redirects always hard-fail.
                const hopCheck = await validateWebFetchUrlTarget(nextUrlStr, lookupImpl)
                if (!hopCheck.ok) {
                  return hopCheck
                }
                if (isCrossHostRedirect(currentUrl, hopCheck.url) && !allowCrossHostRedirects) {
                  const redirectInfo: WebFetchCrossHostRedirectInfo = {
                    status: res.status,
                    fromUrl: currentUrl.toString(),
                    toUrl: hopCheck.url.toString(),
                    fromHost: currentUrl.hostname,
                    toHost: hopCheck.url.hostname
                  }
                  const approved = onCrossHostRedirect
                    ? await onCrossHostRedirect(redirectInfo)
                    : false
                  if (!approved) {
                    return {
                      ok: false,
                      preview: `redirect -> ${hopCheck.url.hostname}`,
                      content: JSON.stringify({
                        redirectRequired: true,
                        reason: "cross_host_redirect",
                        ...redirectInfo,
                        message: `Cross-host redirect detected (HTTP ${res.status}): '${redirectInfo.fromHost}' redirected to '${redirectInfo.toHost}' (${redirectInfo.toUrl}). Re-invoke webfetch with url='${redirectInfo.toUrl}' to approve fetching from the new host.`
                      })
                    }
                  }
                }
                currentUrl = hopCheck.url
                continue
              }
              break
            }
            if (!res || !res.ok) {
              const resStatus = res?.status ?? 0
              return {
                ok: false,
                preview: `HTTP ${resStatus}`,
                content: `GET ${currentUrl.toString()} failed with HTTP ${resStatus}.`
              }
            }
            finalUrl = currentUrl.toString()
            status = res.status
            contentType = (res.headers.get("content-type") ?? "").toLowerCase()
            let rawBody = await res.text()
            if (activeVault && !activeVault.isDisposed() && rawBody.length > 0) {
              const rawSecrets = activeVault.getScrubEntries().map((e) => e.secretValue)
              if (rawSecrets.length > 0) {
                const bodyMask = createStreamingSecretMask(rawSecrets, {
                  includeBuiltinPatterns: false,
                  learnKeyValueTokens: false,
                  detectEncodedSecrets: true,
                  replacement: "[REDACTED]"
                })
                rawBody = `${bodyMask.push(rawBody)}${bodyMask.flush()}`
              }
            }
            readable = contentType.includes("text/html")
              ? htmlToReadableMarkdown(rawBody)
              : rawBody.trim()
            cache?.set(cacheKey, {
              finalUrl,
              status,
              contentType,
              readableContent: readable
            })
          }

          let outputText = readable
          let extracted = false
          if (extractionPrompt && extractionPrompt.length > 0 && extractWithPrompt) {
            outputText = (
              await extractWithPrompt({
                url: finalUrl,
                prompt: extractionPrompt,
                content: readable,
                contentType,
                status,
                cached: fromCache,
                signal: context?.signal
              })
            ).trim()
            extracted = true
          }

          const clipped =
            outputText.length > maxChars
              ? `${outputText.slice(0, maxChars)}\n…[truncated ${outputText.length - maxChars} chars]`
              : outputText
          const suffixParts: Array<string> = []
          if (fromCache) suffixParts.push("cached")
          if (extracted) suffixParts.push("extracted")
          const previewSuffix = suffixParts.length > 0 ? ` (${suffixParts.join(", ")})` : ""
          return {
            ok: true,
            preview: `${clipped.length} chars${previewSuffix}`,
            content: clipped.length > 0 ? clipped : "(empty response body)"
          }
        },
        catch: (err) => (err instanceof Error ? err.message : String(err))
      }).pipe(
        Effect.catch((msg) =>
          Effect.succeed({
            ok: false,
            preview: "fetch failed",
            content: `webfetch failed: ${msg}`
          })
        )
      )
  }
}
