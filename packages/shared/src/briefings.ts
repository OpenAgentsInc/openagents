import { Option, Schema } from "effect"
import { recordNonFatalError } from "./error-format.ts"

const BriefingsJsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeBriefingsJsonRecordOption = Schema.decodeUnknownOption(BriefingsJsonRecordSchema)
import { memorySha256Hex } from "./memory-ledger.ts"
import { extractHtmlRenderBlocks } from "./preview.ts"
import { validateProviderBaseUrl } from "./provider-security.ts"
import type { SessionSnapshot } from "./wire.ts"

/**
 * Shared domain schemas, pure workspace-mode inference, zero-dependency RSS/Atom/arXiv
 * XML parser, deterministic anti-slop signal scorer, and Knowledge/Reader artifact
 * extractors for Issue #52 ([ADE-4] Non-Repo Knowledge/Reader Mode & Signal-over-Slop
 * Daily Briefings).
 */

// ---- Workspace Mode Inference (Auto-Inferred, Zero UI Toggles) ----

export const WorkspaceModeKind = Schema.Literals(["code", "knowledge"])
export type WorkspaceModeKind = typeof WorkspaceModeKind.Type

export interface InferWorkspaceModeInput {
  readonly hasGitRepo?: boolean | null | undefined
  readonly repoCount?: number | null | undefined
  readonly workspacePath?: string | null | undefined
  readonly runtimeHasWorkspaceFs?: boolean | null | undefined
  readonly explicitMode?: WorkspaceModeKind | null | undefined
}

const NON_REPO_WORKSPACE_PATH_RE =
  /^(?:\/?(?:knowledge|briefings?|reader|notes|research|inbox|empty|scratch)(?:\/|$)|\/workspace\/(?:empty|knowledge|briefings?|reader|notes|research)(?:\/|$))/i

/**
 * Pure, deterministic inference for Code vs. Knowledge/Reader mode.
 *
 * - Explicit override wins when provided (`explicitMode`).
 * - Non-workspace-FS runtimes (`runtimeHasWorkspaceFs === false`) automatically use `"knowledge"`.
 * - Any attached git repository (`hasGitRepo === true` or `repoCount > 0`) uses `"code"`.
 * - Threads/projects with zero repos (`hasGitRepo === false` or `repoCount === 0`) use `"knowledge"`.
 * - When neither repo signal is specified, inspects `workspacePath` (defaulting to `"knowledge"`
 *   when empty or clearly a non-repo knowledge/research path, otherwise `"code"`).
 */
export const inferWorkspaceMode = (input: InferWorkspaceModeInput): WorkspaceModeKind => {
  if (input.explicitMode === "code" || input.explicitMode === "knowledge") {
    return input.explicitMode
  }
  if (input.runtimeHasWorkspaceFs === false) {
    return "knowledge"
  }
  if (input.hasGitRepo === true) {
    return "code"
  }
  if (typeof input.repoCount === "number" && Number.isFinite(input.repoCount)) {
    if (input.repoCount > 0) return "code"
    return "knowledge"
  }
  if (input.hasGitRepo === false) {
    return "knowledge"
  }
  const cleanPath = (input.workspacePath ?? "").trim()
  if (cleanPath.length === 0 || cleanPath === "/" || NON_REPO_WORKSPACE_PATH_RE.test(cleanPath)) {
    return "knowledge"
  }
  return "code"
}

// ---- Briefings Domain Schemas ----

export const BriefingSourceKind = Schema.Literals([
  "rss",
  "atom",
  "arxiv",
  "hn",
  "web",
  "email_digest"
])
export type BriefingSourceKind = typeof BriefingSourceKind.Type

export const BriefingItemStatus = Schema.Literals(["unread", "read", "saved", "muted"])
export type BriefingItemStatus = typeof BriefingItemStatus.Type

export const BRIEFING_DEFAULT_MIN_SIGNAL_SCORE = 55
export const BRIEFING_DEFAULT_NOTIFY_SCORE = 75
export const BRIEFING_MAX_TOPICS = 24
export const BRIEFING_MAX_ITEMS_PER_SOURCE = 50

export const BriefingSubscriptionRecord = Schema.Struct({
  subscriptionId: Schema.String,
  accountId: Schema.String,
  kind: BriefingSourceKind,
  label: Schema.String,
  url: Schema.String,
  topics: Schema.Array(Schema.String),
  mutedTopics: Schema.Array(Schema.String),
  minSignalScore: Schema.Number,
  enabled: Schema.Boolean,
  lastRunAtMs: Schema.NullOr(Schema.Number),
  createdAtMs: Schema.Number
})
export type BriefingSubscriptionRecord = typeof BriefingSubscriptionRecord.Type

export const BriefingItemRecord = Schema.Struct({
  itemId: Schema.String,
  accountId: Schema.String,
  subscriptionId: Schema.String,
  canonicalUrl: Schema.String,
  dedupeKey: Schema.String,
  title: Schema.String,
  sourceLabel: Schema.String,
  summary: Schema.String,
  signalScore: Schema.Number,
  topics: Schema.Array(Schema.String),
  status: BriefingItemStatus,
  publishedAtMs: Schema.Number,
  ingestedAtMs: Schema.Number
})
export type BriefingItemRecord = typeof BriefingItemRecord.Type

export const SubscribeBriefingSourceRequest = Schema.Struct({
  kind: BriefingSourceKind,
  label: Schema.optional(Schema.String),
  url: Schema.String,
  topics: Schema.optional(Schema.Array(Schema.String)),
  mutedTopics: Schema.optional(Schema.Array(Schema.String)),
  minSignalScore: Schema.optional(Schema.Number),
  enabled: Schema.optional(Schema.Boolean)
})
export type SubscribeBriefingSourceRequest = typeof SubscribeBriefingSourceRequest.Type

export const MuteBriefingTopicRequest = Schema.Struct({
  topic: Schema.String,
  subscriptionId: Schema.optional(Schema.String)
})
export type MuteBriefingTopicRequest = typeof MuteBriefingTopicRequest.Type

export const RunBriefingsRequest = Schema.Struct({
  subscriptionId: Schema.optional(Schema.String),
  maxItemsPerSource: Schema.optional(Schema.Number)
})
export type RunBriefingsRequest = typeof RunBriefingsRequest.Type

export const UpdateBriefingStatusRequest = Schema.Struct({
  status: BriefingItemStatus
})
export type UpdateBriefingStatusRequest = typeof UpdateBriefingStatusRequest.Type

export const BriefingRunSourceError = Schema.Struct({
  subscriptionId: Schema.String,
  label: Schema.String,
  message: Schema.String
})
export type BriefingRunSourceError = typeof BriefingRunSourceError.Type

export const BriefingRunSummary = Schema.Struct({
  runAtMs: Schema.Number,
  sourcesChecked: Schema.Number,
  fetchedEntries: Schema.Number,
  ingestedCount: Schema.Number,
  dedupedCount: Schema.Number,
  filteredSlopCount: Schema.Number,
  mutedSkippedCount: Schema.Number,
  notifiedCount: Schema.Number,
  items: Schema.Array(BriefingItemRecord),
  errors: Schema.Array(BriefingRunSourceError)
})
export type BriefingRunSummary = typeof BriefingRunSummary.Type

export const BriefingsListResponse = Schema.Struct({
  items: Schema.Array(BriefingItemRecord),
  sources: Schema.Array(BriefingSubscriptionRecord),
  mutedTopics: Schema.Array(Schema.String),
  unreadCount: Schema.Number,
  checkedAtMs: Schema.Number
})
export type BriefingsListResponse = typeof BriefingsListResponse.Type

export const EMPTY_BRIEFINGS_LIST_RESPONSE: BriefingsListResponse = {
  items: [],
  sources: [],
  mutedTopics: [],
  unreadCount: 0,
  checkedAtMs: 0
}

// ---- Knowledge / Reader Mode Right-Panel Schemas ----

export const KnowledgeSourceItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  url: Schema.String,
  kind: Schema.Literals(["url", "arxiv", "pdf", "briefing", "citation"]),
  domain: Schema.String,
  excerpt: Schema.optional(Schema.String)
})
export type KnowledgeSourceItem = typeof KnowledgeSourceItem.Type

export const KnowledgeCanvasItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  versionLabel: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
  html: Schema.optional(Schema.String),
  perspectives: Schema.optional(Schema.Array(Schema.String))
})
export type KnowledgeCanvasItem = typeof KnowledgeCanvasItem.Type

export const KnowledgeDraftItem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  kind: Schema.Literals(["reply", "note", "brief", "outline"]),
  body: Schema.String,
  updatedAtLabel: Schema.optional(Schema.String)
})
export type KnowledgeDraftItem = typeof KnowledgeDraftItem.Type

// ---- Topic Normalization & SSRF-Safe Feed URL Validation ----

export const normalizeTopicToken = (raw: string): string =>
  raw
    .replace(/[\r\n\0]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, 80)

export const normalizeTopicList = (
  topics: ReadonlyArray<string> | undefined
): Array<string> => {
  if (!topics || topics.length === 0) return []
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const raw of topics) {
    const clean = normalizeTopicToken(raw)
    if (clean.length === 0 || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= BRIEFING_MAX_TOPICS) break
  }
  return out
}

export const clampSignalScoreThreshold = (raw: number | undefined): number => {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return BRIEFING_DEFAULT_MIN_SIGNAL_SCORE
  }
  return Math.max(0, Math.min(100, Math.round(raw)))
}

const URL_CONTROL_OR_SPACE_RE = /[\x00-\x20\x7f]/

export type ValidateBriefingUrlResult =
  | { readonly ok: true; readonly url: string; readonly host: string }
  | { readonly ok: false; readonly message: string }

/**
 * Strict SSRF-safe validator for briefing source URLs and feed redirects.
 * Delegates origin/host/IP/IPv6/metadata checks directly to `validateProviderBaseUrl`
 * while permitting clean query parameters required by real RSS/Atom/arXiv/HN feeds
 * (for example `https://export.arxiv.org/api/query?search_query=cat:cs.AI`).
 */
export const validateBriefingSourceUrl = (raw: string): ValidateBriefingUrlResult => {
  const trimmed = raw.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > 2048 ||
    URL_CONTROL_OR_SPACE_RE.test(trimmed)
  ) {
    return { ok: false, message: "Source URL must be a valid public HTTPS URL." }
  }
  if (trimmed.includes("#")) {
    return { ok: false, message: "Source URL must not contain a URL fragment." }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, message: "Source URL must be a valid public HTTPS URL." }
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, message: "Source URL must use the https:// protocol." }
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, message: "Source URL must not contain embedded credentials." }
  }

  const baseCandidate = `${parsed.origin}${parsed.pathname}`
  const baseCheck = validateProviderBaseUrl(baseCandidate)
  if (!baseCheck.ok) {
    return {
      ok: false,
      message: baseCheck.message.replace(/^Base URL\b/, "Source URL")
    }
  }

  const normalizedUrl = `${parsed.origin}${parsed.pathname}${parsed.search}`
  return {
    ok: true,
    url: normalizedUrl,
    host: parsed.hostname.toLowerCase()
  }
}

const TRACKING_QUERY_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "mc_cid",
  "mc_eid",
  "igshid",
  "ref",
  "ref_src",
  "si",
  "source",
  "s",
  "spm"
])

export const canonicalizeBriefingUrl = (rawUrl: string): string => {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) return ""
  try {
    const parsed = new URL(trimmed)
    const scheme = parsed.protocol.toLowerCase()
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "")
    const defaultPort = scheme === "https:" ? "443" : scheme === "http:" ? "80" : ""
    const port = parsed.port && parsed.port !== defaultPort ? `:${parsed.port}` : ""
    let pathname = parsed.pathname || "/"
    if (pathname.length > 1) {
      pathname = pathname.replace(/\/+$/, "")
    }
    const keptParams: Array<readonly [string, string]> = []
    parsed.searchParams.forEach((value, key) => {
      const lowerKey = key.toLowerCase()
      if (lowerKey.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(lowerKey)) return
      keptParams.push([key, value])
    })
    keptParams.sort(([aKey, aVal], [bKey, bVal]) =>
      aKey === bKey ? aVal.localeCompare(bVal) : aKey.localeCompare(bKey)
    )
    const qs =
      keptParams.length > 0
        ? `?${keptParams
            .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
            .join("&")}`
        : ""
    return `${scheme}//${host}${port}${pathname}${qs}`
  } catch {
    return trimmed
  }
}

export const computeBriefingDedupeKey = (
  canonicalUrl: string,
  fallbackTitle = ""
): string => {
  const basis =
    canonicalUrl.trim().length > 0
      ? canonicalizeBriefingUrl(canonicalUrl)
      : fallbackTitle.trim().toLowerCase().replace(/\s+/g, " ")
  return `brf_${memorySha256Hex(basis || "empty").slice(0, 24)}`
}

// ---- Zero-Dependency Pure RSS 2.0 / Atom 1.0 / arXiv XML Feed Parser ----

export interface ParsedFeedEntry {
  readonly title: string
  readonly url: string
  readonly canonicalUrl: string
  readonly dedupeKey: string
  readonly summary: string
  readonly publishedAtMs: number
  readonly categories: ReadonlyArray<string>
  readonly authors: ReadonlyArray<string>
  readonly guid?: string | undefined
}

const XML_NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  hellip: "…"
}

export const decodeXmlEntities = (input: string): string => {
  if (!input.includes("&")) return input
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (full, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : full
    }
    return XML_NAMED_ENTITIES[body.toLowerCase()] ?? full
  })
}

const unwrapCdata = (raw: string): string =>
  raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")

const stripHtmlTags = (raw: string): string =>
  raw
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")

const cleanXmlText = (raw: string | undefined, maxLen: number): string => {
  if (!raw) return ""
  const unwrapped = unwrapCdata(raw)
  const decodedOnce = decodeXmlEntities(unwrapped)
  const stripped = stripHtmlTags(decodedOnce)
  const decodedTwice = decodeXmlEntities(stripped)
  return decodedTwice.replace(/\s+/g, " ").trim().slice(0, maxLen)
}

const escapeTagRegex = (tag: string): string =>
  tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const extractFirstTagText = (
  block: string,
  tagNames: ReadonlyArray<string>
): string | undefined => {
  for (const tag of tagNames) {
    const escaped = escapeTagRegex(tag)
    const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "i")
    const m = re.exec(block)
    if (m && m[1] !== undefined) {
      return m[1]
    }
  }
  return undefined
}

const extractAllTagBlocks = (block: string, tagName: string): Array<string> => {
  const escaped = escapeTagRegex(tagName)
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, "gi")
  const out: Array<string> = []
  let m: RegExpExecArray | null
  while ((m = re.exec(block)) !== null) {
    if (m[1] !== undefined) out.push(m[1])
  }
  return out
}

const parseXmlAttrs = (rawAttrText: string): Record<string, string> => {
  const attrs: Record<string, string> = {}
  const attrRe = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = attrRe.exec(rawAttrText)) !== null) {
    const k = m[1]!.toLowerCase()
    const v = decodeXmlEntities(m[2] ?? m[3] ?? "").trim()
    attrs[k] = v
  }
  return attrs
}

const extractAtomLink = (entryXml: string): string => {
  const linkRe = /<link\b([^>]*?)\/?>/gi
  let fallbackHref = ""
  let m: RegExpExecArray | null
  while ((m = linkRe.exec(entryXml)) !== null) {
    const attrs = parseXmlAttrs(m[1] ?? "")
    const href = attrs["href"]?.trim() ?? ""
    if (!href) continue
    const rel = (attrs["rel"] ?? "alternate").toLowerCase()
    const type = (attrs["type"] ?? "").toLowerCase()
    if (rel === "alternate" && (!type || type.includes("html"))) {
      return href
    }
    if (!fallbackHref && rel !== "self" && rel !== "enclosure") {
      fallbackHref = href
    }
  }
  if (fallbackHref) return fallbackHref
  const inlineLink = extractFirstTagText(entryXml, ["link", "id"])
  return cleanXmlText(inlineLink, 1024)
}

const extractCategories = (blockXml: string): Array<string> => {
  const found: Array<string> = []
  const seen = new Set<string>()
  const pushTopic = (raw: string) => {
    const norm = normalizeTopicToken(raw)
    if (norm.length > 0 && !seen.has(norm)) {
      seen.add(norm)
      found.push(norm)
    }
  }

  // Self-closing Atom/arXiv `<category term="cs.AI" />` or RSS `<category>Effect</category>`
  const attrCatRe = /<(?:[a-z0-9_-]+:)?(?:primary_)?category\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?(?:primary_)?category>)/gi
  let m: RegExpExecArray | null
  while ((m = attrCatRe.exec(blockXml)) !== null) {
    const attrs = parseXmlAttrs(m[1] ?? "")
    if (attrs["term"]) pushTopic(attrs["term"])
    if (attrs["label"]) pushTopic(attrs["label"])
    if (m[2]) pushTopic(cleanXmlText(m[2], 80))
  }
  return found.slice(0, 12)
}

const extractAuthors = (blockXml: string): Array<string> => {
  const out: Array<string> = []
  const seen = new Set<string>()
  const add = (raw: string | undefined) => {
    const cleaned = cleanXmlText(raw, 120)
    if (cleaned.length > 0 && !seen.has(cleaned)) {
      seen.add(cleaned)
      out.push(cleaned)
    }
  }
  for (const authorBlock of extractAllTagBlocks(blockXml, "author")) {
    const name = extractFirstTagText(authorBlock, ["name"])
    add(name ?? authorBlock)
  }
  for (const creator of extractAllTagBlocks(blockXml, "dc:creator")) {
    add(creator)
  }
  return out.slice(0, 8)
}

const parseTimestampMs = (raw: string | undefined, fallbackMs: number): number => {
  if (!raw) return fallbackMs
  const cleaned = cleanXmlText(raw, 128)
  if (cleaned.length === 0) return fallbackMs
  const parsed = Date.parse(cleaned)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallbackMs
}

const parseHtmlFallbackEntries = (
  html: string,
  baseUrl?: string | undefined,
  fallbackMs = Date.now()
): Array<ParsedFeedEntry> => {
  const out: Array<ParsedFeedEntry> = []
  const seen = new Set<string>()
  const pageTitle = cleanXmlText(extractFirstTagText(html, ["title"]), 240)
  const metaDescMatch =
    /<meta\b[^>]*name\s*=\s*["']description["'][^>]*content\s*=\s*["']([^"']+)["'][^>]*>/i.exec(html) ??
    /<meta\b[^>]*content\s*=\s*["']([^"']+)["'][^>]*name\s*=\s*["']description["'][^>]*>/i.exec(html)
  const metaDesc = cleanXmlText(metaDescMatch?.[1], 600)

  const anchorRe = /<a\b([^>]*?)>([\s\S]*?)<\/a>/gi
  let m: RegExpExecArray | null
  while ((m = anchorRe.exec(html)) !== null) {
    const attrs = parseXmlAttrs(m[1] ?? "")
    const hrefRaw = attrs["href"]?.trim() ?? ""
    if (!hrefRaw || hrefRaw.startsWith("#") || /^(?:javascript|mailto):/i.test(hrefRaw)) continue
    const title = cleanXmlText(m[2], 240)
    if (title.length < 12) continue
    let resolvedUrl = hrefRaw
    if (baseUrl) {
      try {
        resolvedUrl = new URL(hrefRaw, baseUrl).toString()
      } catch {
        continue
      }
    }
    if (!/^https?:\/\//i.test(resolvedUrl)) continue
    const canonicalUrl = canonicalizeBriefingUrl(resolvedUrl)
    const dedupeKey = computeBriefingDedupeKey(canonicalUrl, title)
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    out.push({
      title,
      url: resolvedUrl,
      canonicalUrl,
      dedupeKey,
      summary: metaDesc || title,
      publishedAtMs: fallbackMs,
      categories: [],
      authors: []
    })
    if (out.length >= 25) break
  }

  if (out.length === 0 && pageTitle.length > 0 && baseUrl) {
    const canonicalUrl = canonicalizeBriefingUrl(baseUrl)
    out.push({
      title: pageTitle,
      url: baseUrl,
      canonicalUrl,
      dedupeKey: computeBriefingDedupeKey(canonicalUrl, pageTitle),
      summary: metaDesc || cleanXmlText(html, 480),
      publishedAtMs: fallbackMs,
      categories: [],
      authors: []
    })
  }
  return out
}

/**
 * Pure zero-dependency parser for RSS 2.0, Atom 1.0, arXiv Atom, HN RSS,
 * and web/email HTML digests.
 */
export const parseFeedXml = (
  xml: string,
  sourceKind: BriefingSourceKind,
  opts?: { readonly baseUrl?: string | undefined; readonly fallbackTimestampMs?: number | undefined }
): Array<ParsedFeedEntry> => {
  const input = xml.trim()
  if (input.length === 0) return []
  const fallbackMs = opts?.fallbackTimestampMs ?? Date.now()

  const isAtom = /<entry(?:\s[^>]*)?>/i.test(input)
  const isRss = /<item(?:\s[^>]*)?>/i.test(input)

  if (!isAtom && !isRss) {
    if (sourceKind === "web" || sourceKind === "email_digest") {
      return parseHtmlFallbackEntries(input, opts?.baseUrl, fallbackMs)
    }
    return []
  }

  const rawBlocks = isAtom
    ? extractAllTagBlocks(input, "entry")
    : extractAllTagBlocks(input, "item")

  const entries: Array<ParsedFeedEntry> = []
  const seenLocal = new Set<string>()

  for (const block of rawBlocks) {
    const title = cleanXmlText(extractFirstTagText(block, ["title"]), 280)
    const rawUrl = isAtom
      ? extractAtomLink(block)
      : cleanXmlText(extractFirstTagText(block, ["link", "guid"]), 1024)
    const rawGuid = cleanXmlText(extractFirstTagText(block, ["id", "guid"]), 512)
    let resolvedUrl = rawUrl
    if (resolvedUrl.length === 0 && rawGuid.startsWith("http")) {
      resolvedUrl = rawGuid
    }
    if (resolvedUrl.length > 0 && opts?.baseUrl && !/^https?:\/\//i.test(resolvedUrl)) {
      try {
        resolvedUrl = new URL(resolvedUrl, opts.baseUrl).toString()
      } catch (err) {
        recordNonFatalError("briefings.resolveRelativeUrl", err)
      }
    }
    if (title.length === 0 && resolvedUrl.length === 0) continue

    const summaryRaw = isAtom
      ? extractFirstTagText(block, ["summary", "content"])
      : extractFirstTagText(block, ["description", "content:encoded", "summary"])
    const summary = cleanXmlText(summaryRaw, 600)
    const publishedAtMs = parseTimestampMs(
      isAtom
        ? extractFirstTagText(block, ["published", "updated"])
        : extractFirstTagText(block, ["pubDate", "dc:date", "published", "updated"]),
      fallbackMs
    )
    const categories = extractCategories(block)
    const authors = extractAuthors(block)
    const canonicalUrl = canonicalizeBriefingUrl(resolvedUrl || rawGuid)
    const dedupeKey = computeBriefingDedupeKey(canonicalUrl, title)

    if (seenLocal.has(dedupeKey)) continue
    seenLocal.add(dedupeKey)

    entries.push({
      title: title || canonicalUrl,
      url: resolvedUrl || canonicalUrl,
      canonicalUrl,
      dedupeKey,
      summary,
      publishedAtMs,
      categories,
      authors,
      ...(rawGuid.length > 0 ? { guid: rawGuid } : {})
    })
    if (entries.length >= 100) break
  }

  return entries
}

// ---- Deterministic Anti-Slop Signal Scorer ----

export interface BriefingCandidateInput {
  readonly title: string
  readonly summary: string
  readonly canonicalUrl: string
  readonly dedupeKey?: string | undefined
  readonly topics?: ReadonlyArray<string> | undefined
  readonly sourceKind?: BriefingSourceKind | undefined
}

export interface ScoreBriefingCandidateOptions {
  readonly interestTopics: ReadonlyArray<string>
  readonly mutedTopics: ReadonlyArray<string>
  readonly seenKeys: ReadonlySet<string> | ReadonlyArray<string>
}

export interface BriefingSignalScoreResult {
  readonly score: number
  readonly seen: boolean
  readonly muted: boolean
  readonly matchedTopics: ReadonlyArray<string>
  readonly mutedMatches: ReadonlyArray<string>
  readonly slopSignals: ReadonlyArray<string>
  readonly reason: string
}

const SLOP_RULES: ReadonlyArray<{ readonly name: string; readonly penalty: number; readonly re: RegExp }> = [
  {
    name: "clickbait_hype",
    penalty: 45,
    re: /\b(?:you won't believe|mind[- ]blowing|shocking truth|will blow your mind|number \d+ will|doctors hate|secret trick|this one weird|game[- ]changer that changes everything)\b/i
  },
  {
    name: "recycled_listicle",
    penalty: 35,
    re: /\b(?:top \d+ (?:ai |insane |crazy )?tools|10x your|100x your|ultimate guide to everything|\d+ prompts to (?:get rich|make money|replace)|why [a-z0-9 ]+ is dead forever)\b/i
  },
  {
    name: "promotional_spam",
    penalty: 50,
    re: /\b(?:sponsored post|paid partnership|promo code|use code [a-z0-9]+|limited[- ]time offer|buy now|subscribe now for|affiliate link|giveaway alert)\b/i
  },
  {
    name: "engagement_bait",
    penalty: 35,
    re: /\b(?:hot take thread|nobody is talking about this|repost if you agree|like and retweet|drop a comment|thread 🧵|bookmark this before)\b/i
  }
]

const SUBSTANCE_SIGNAL_RE =
  /\b(?:paper|arxiv|benchmark|evaluation|architecture|protocol|rfc|specification|compiler|runtime|formal|verification|theorem|postmortem|release notes|v\d+\.\d+|open[- ]source|implementation|latency|throughput|security|sandbox|isolation|type[- ]safe|agent|mcp|acp|effect)\b/gi

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const containsTopicPhrase = (haystackLower: string, topicLower: string): boolean => {
  if (topicLower.length === 0) return false
  // Use boundary match for short alphanumeric topics so "ai" doesn't match "daily" or "wait"
  if (/^[a-z0-9._+-]+$/i.test(topicLower) && topicLower.length <= 4) {
    const re = new RegExp(`(?<![a-z0-9])${escapeRegex(topicLower)}(?![a-z0-9])`, "i")
    return re.test(haystackLower)
  }
  return haystackLower.includes(topicLower)
}

/**
 * Deterministic, zero-LLM anti-slop signal scorer (0..100).
 *
 * - Immediately rejects items already present in the provenance-backed `seenKeys` set.
 * - Immediately rejects items matching any `mutedTopics`.
 * - Heavily penalizes clickbait, recycled listicles, engagement bait, promotional spam,
 *   excessive ALL-CAPS/punctuation, and thin/empty blurbs.
 * - Rewards matching user `interestTopics`, primary research/engineering substance,
 *   and structured summaries.
 */
export const scoreBriefingCandidate = (
  item: BriefingCandidateInput,
  opts: ScoreBriefingCandidateOptions
): BriefingSignalScoreResult => {
  const seenSet =
    opts.seenKeys instanceof Set ? opts.seenKeys : new Set<string>(opts.seenKeys)
  const canonicalUrl = canonicalizeBriefingUrl(item.canonicalUrl)
  const dedupeKey = item.dedupeKey || computeBriefingDedupeKey(canonicalUrl, item.title)

  if (
    (dedupeKey.length > 0 && seenSet.has(dedupeKey)) ||
    (canonicalUrl.length > 0 && seenSet.has(canonicalUrl))
  ) {
    return {
      score: 0,
      seen: true,
      muted: false,
      matchedTopics: [],
      mutedMatches: [],
      slopSignals: [],
      reason: "already_seen"
    }
  }

  const title = item.title.trim()
  const summary = item.summary.trim()
  const itemTopics = normalizeTopicList(item.topics)
  const titleLower = title.toLowerCase()
  const summaryLower = summary.toLowerCase()
  const combinedLower = `${titleLower}\n${summaryLower}\n${itemTopics.join(" ")}`

  const normalizedMuted = normalizeTopicList(opts.mutedTopics)
  const mutedMatches: Array<string> = []
  for (const muted of normalizedMuted) {
    if (
      itemTopics.includes(muted) ||
      containsTopicPhrase(combinedLower, muted)
    ) {
      mutedMatches.push(muted)
    }
  }
  if (mutedMatches.length > 0) {
    return {
      score: 0,
      seen: false,
      muted: true,
      matchedTopics: [],
      mutedMatches,
      slopSignals: [],
      reason: `muted_topic:${mutedMatches[0]}`
    }
  }

  let score = 46

  // Source kind baseline
  switch (item.sourceKind) {
    case "arxiv":
      score += 16
      break
    case "hn":
    case "rss":
    case "atom":
      score += 8
      break
    case "email_digest":
      score += 6
      break
    case "web":
      score += 4
      break
    default:
      score += 6
      break
  }

  // Interest topic matching
  const normalizedInterests = normalizeTopicList(opts.interestTopics)
  const matchedTopics: Array<string> = []
  let topicBoost = 0
  for (const topic of normalizedInterests) {
    const inTitle = containsTopicPhrase(titleLower, topic)
    const inBody =
      itemTopics.includes(topic) || containsTopicPhrase(summaryLower, topic)
    if (inTitle || inBody) {
      matchedTopics.push(topic)
      topicBoost += inTitle ? 18 : 11
    }
  }
  score += Math.min(34, topicBoost)

  // Substantive engineering / primary research density
  const substanceMatches = new Set(
    (combinedLower.match(SUBSTANCE_SIGNAL_RE) ?? []).map((m) => m.toLowerCase())
  )
  score += Math.min(14, substanceMatches.size * 3)

  // Summary substance check
  const slopSignals: Array<string> = []
  if (summary.length >= 90 && summary.length <= 1500) {
    score += 6
  } else if (summary.length < 24 && title.length < 24) {
    score -= 18
    slopSignals.push("thin_content")
  }

  // Anti-slop rules
  for (const rule of SLOP_RULES) {
    if (rule.re.test(combinedLower)) {
      score -= rule.penalty
      slopSignals.push(rule.name)
    }
  }

  // Excessive shouting (ALL CAPS words) or punctuation spam
  const letters = title.replace(/[^A-Za-z]/g, "")
  if (letters.length >= 16) {
    const upperCount = title.replace(/[^A-Z]/g, "").length
    if (upperCount / letters.length >= 0.65) {
      score -= 22
      slopSignals.push("excessive_caps")
    }
  }
  if (/[!?]{3,}/.test(title) || /[!?]{4,}/.test(summary)) {
    score -= 18
    slopSignals.push("punctuation_spam")
  }

  const finalScore = Math.max(0, Math.min(100, Math.round(score)))
  const reason =
    slopSignals.length > 0
      ? `slop_penalized:${slopSignals.join(",")}`
      : matchedTopics.length > 0
        ? `topic_match:${matchedTopics.slice(0, 3).join(",")}`
        : "baseline_signal"

  return {
    score: finalScore,
    seen: false,
    muted: false,
    matchedTopics,
    mutedMatches: [],
    slopSignals,
    reason
  }
}

// ---- Knowledge / Reader Mode Snapshot Artifact Extractors ----

const HTTP_URL_SCAN_RE = /https:\/\/[^\s<>()[\]"'`]+/gi
const DRAFT_HEADING_RE =
  /(?:^|\n)#{1,3}\s+(Draft|Reply|Email Draft|Memo|Summary|Brief|Outline)\b[^\n]*\n([\s\S]{20,1200}?)(?=\n#{1,3}\s|$)/gi

const cleanScannedUrl = (raw: string): string =>
  raw.replace(/[.,;:!?]+$/, "").trim()

const classifySourceKind = (url: string): KnowledgeSourceItem["kind"] => {
  const lower = url.toLowerCase()
  if (lower.includes("arxiv.org/")) return "arxiv"
  if (lower.endsWith(".pdf") || lower.includes(".pdf?")) return "pdf"
  return "url"
}

const hostnameOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, "")
  } catch {
    return "source"
  }
}

export interface ExtractedKnowledgeArtifacts {
  readonly sources: ReadonlyArray<KnowledgeSourceItem>
  readonly canvases: ReadonlyArray<KnowledgeCanvasItem>
  readonly drafts: ReadonlyArray<KnowledgeDraftItem>
}

/**
 * Extracts ingested URLs/arXiv/PDF citations (`Sources`), `html_render` visual
 * artifacts (`Canvas`), and structured draft blocks (`Drafts`) from the active
 * `SessionSnapshot` for Knowledge/Reader Mode's adaptive Right Panel.
 */
export const extractKnowledgeArtifactsFromSnapshot = (
  snapshot: SessionSnapshot | null | undefined
): ExtractedKnowledgeArtifacts => {
  if (!snapshot) {
    return { sources: [], canvases: [], drafts: [] }
  }

  const sourcesByUrl = new Map<string, KnowledgeSourceItem>()
  const canvases: Array<KnowledgeCanvasItem> = []
  const drafts: Array<KnowledgeDraftItem> = []
  const seenCanvasIds = new Set<string>()
  const seenDraftTitles = new Set<string>()

  for (const msg of snapshot.messages) {
    const text = msg.text ?? ""

    // 1. Scan markdown links `[Title](https://...)` first for richer titles
    const mdLinkRe = /\[([^\]]{2,160})\]\((https:\/\/[^)\s]+)\)/g
    let mdMatch: RegExpExecArray | null
    while ((mdMatch = mdLinkRe.exec(text)) !== null) {
      const label = mdMatch[1]!.trim()
      const url = cleanScannedUrl(mdMatch[2]!)
      const canon = canonicalizeBriefingUrl(url)
      if (!sourcesByUrl.has(canon)) {
        sourcesByUrl.set(canon, {
          id: `src_${sourcesByUrl.size + 1}`,
          title: label,
          url,
          kind: classifySourceKind(url),
          domain: hostnameOf(url)
        })
      }
    }

    // 2. Scan bare https:// URLs
    const bareMatches = text.match(HTTP_URL_SCAN_RE) ?? []
    for (const rawUrl of bareMatches) {
      const url = cleanScannedUrl(rawUrl)
      const canon = canonicalizeBriefingUrl(url)
      if (!sourcesByUrl.has(canon)) {
        const domain = hostnameOf(url)
        sourcesByUrl.set(canon, {
          id: `src_${sourcesByUrl.size + 1}`,
          title: url.length > 68 ? `${domain}${new URL(url).pathname.slice(0, 44)}…` : url,
          url,
          kind: classifySourceKind(url),
          domain
        })
      }
    }

    // 3a. Extract embedded `openagents-html-render` visual blocks from assistant markdown
    const extractedRenders = extractHtmlRenderBlocks(text)
    for (const render of extractedRenders.renders) {
      const id = render.id || `canvas_${canvases.length + 1}`
      if (seenCanvasIds.has(id)) continue
      seenCanvasIds.add(id)
      const looksFiveVersions =
        /\b5\s*(?:versions|perspectives|views)\b/i.test(`${render.title} ${render.html}`)
      canvases.push({
        id,
        title: render.title,
        versionLabel: looksFiveVersions ? "5 versions" : "Canvas",
        html: render.html
      })
    }

    // 3b. Extract `html_render` tool invocations from ToolCallEntry records
    for (const tool of msg.tools ?? []) {
      const lowerCommand = tool.command.toLowerCase()
      if (
        lowerCommand.includes("html_render") ||
        lowerCommand.includes("openagents.preview.html_render")
      ) {
        const id = tool.id || `canvas_${canvases.length + 1}`
        if (seenCanvasIds.has(id)) continue
        seenCanvasIds.add(id)
        let title = "Interactive Explainer"
        let html: string | undefined
        let summary: string | undefined
        let perspectives: Array<string> | undefined
        const embedded = extractHtmlRenderBlocks(tool.output)
        if (embedded.renders.length > 0) {
          const first = embedded.renders[0]!
          title = first.title
          html = first.html
        } else {
          const decodedOutput = decodeBriefingsJsonRecordOption(tool.output || "{}")
          if (Option.isSome(decodedOutput)) {
            const parsed = decodedOutput.value
            if (typeof parsed["title"] === "string" && parsed["title"].trim().length > 0) {
              title = parsed["title"].trim()
            }
            if (typeof parsed["html"] === "string" && parsed["html"].trim().length > 0) {
              html = parsed["html"]
            }
            if (typeof parsed["summary"] === "string" && parsed["summary"].trim().length > 0) {
              summary = parsed["summary"].trim()
            }
            if (Array.isArray(parsed["perspectives"])) {
              perspectives = parsed["perspectives"].filter(
                (p): p is string => typeof p === "string" && p.trim().length > 0
              )
            }
          } else if (tool.output.trim().length > 0) {
            summary = tool.output.trim().slice(0, 240)
          }
        }
        const looksFiveVersions =
          /\b5\s*(?:versions|perspectives|views)\b/i.test(`${title} ${summary ?? ""}`)
        canvases.push({
          id,
          title,
          versionLabel:
            perspectives && perspectives.length > 0
              ? `${perspectives.length} versions`
              : looksFiveVersions
                ? "5 versions"
                : "Canvas",
          ...(summary !== undefined ? { summary } : {}),
          ...(html !== undefined ? { html } : {}),
          ...(perspectives !== undefined && perspectives.length > 0 ? { perspectives } : {})
        })
      }
    }

    // 4. Extract structured drafts from assistant messages
    if (msg.role === "assistant" && text.length > 0) {
      DRAFT_HEADING_RE.lastIndex = 0
      let dMatch: RegExpExecArray | null
      while ((dMatch = DRAFT_HEADING_RE.exec(text)) !== null) {
        const headingKind = (dMatch[1] ?? "Draft").toLowerCase()
        const body = (dMatch[2] ?? "").trim()
        if (body.length < 20) continue
        const key = `${headingKind}:${body.slice(0, 48)}`
        if (seenDraftTitles.has(key)) continue
        seenDraftTitles.add(key)
        const kind: KnowledgeDraftItem["kind"] =
          headingKind.includes("reply") || headingKind.includes("email")
            ? "reply"
            : headingKind.includes("brief") || headingKind.includes("summary")
              ? "brief"
              : headingKind.includes("outline")
                ? "outline"
                : "note"
        drafts.push({
          id: `draft_${drafts.length + 1}`,
          title: dMatch[1] ?? "Draft",
          kind,
          body
        })
      }
    }
  }

  return {
    sources: Array.from(sourcesByUrl.values()).slice(0, 40),
    canvases: canvases.slice(0, 20),
    drafts: drafts.slice(0, 20)
  }
}

export const buildBriefingTalkPrompt = (item: BriefingItemRecord): string =>
  [
    `Let's discuss this briefing item in Knowledge/Reader mode:`,
    `Title: ${item.title}`,
    `Source: ${item.sourceLabel} (signal ${item.signalScore}/100)`,
    `URL: ${item.canonicalUrl}`,
    item.summary ? `Summary: ${item.summary}` : "",
    ``,
    `Walk me through the core ideas, what is genuinely new here, and how it applies to our current work.`
  ]
    .filter((line) => line !== undefined)
    .join("\n")

export const buildBriefingFiveVersionsPrompt = (item: BriefingItemRecord): string =>
  [
    `Use html_render to create a "5 versions" interactive explainer for this briefing item:`,
    `Title: ${item.title}`,
    `Source: ${item.sourceLabel}`,
    `URL: ${item.canonicalUrl}`,
    item.summary ? `Summary: ${item.summary}` : "",
    ``,
    `Render 5 switchable monochrome perspectives in the Canvas: (1) ELI5 intuitive mental model, (2) 60-second executive brief, (3) Technical architecture deep-dive, (4) Skeptic / counter-arguments & edge cases, and (5) Actionable implementation checklist.`
  ]
    .filter((line) => line !== undefined)
    .join("\n")
