/**
 * First-Party Metered Web Search & SSRF-Safe URL/PDF Reader Service (`#49` / ADE-1).
 *
 * - Direct Exa REST mode (when `EXA_API_KEY` is configured): single-hop
 *   `POST https://api.exa.ai/search` & `POST https://api.exa.ai/contents` with
 *   `Exa-Beta: dynamic-highlights-2026-08-28`, server-side clamping, exact
 *   `costDollars.total` -> `upstreamUsdMicros` / `retailUsdMicros` (+25% markup),
 *   and metered usage recording (zero X402/micropayment coupling).
 * - Direct SSRF-Safe HTML / arXiv / PDF Fallback (when `EXA_API_KEY` is absent or
 *   `preferDirect: true`): enforces `validatePublicWebUrl` (delegating to
 *   `validateProviderBaseUrl`) on EVERY fetch and redirect hop, caps streamed body
 *   size at `MAX_WEB_FETCH_BYTES`, extracts clean readable text from HTML or PDF
 *   (via isolated `DocumentText` worker), normalizes arXiv `/abs/` metadata, and
 *   tags ALL external text with explicit untrusted-content attribution.
 */
import { Config, ConfigProvider, Context, Data, Effect, Layer } from "effect"
import {
  buildFivePerspectivesOutline,
  clampExaMaxCharacters,
  clampExaNumResults,
  EXA_BETA_DYNAMIC_HIGHLIGHTS_HEADER,
  EXA_DEFAULT_BASE_URL,
  EXA_MARKUP_BPS,
  EXA_MAX_DOMAINS,
  EXA_MAX_URLS,
  isAllowedExaCategory,
  isAllowedExaSearchType,
  isValidExaDomain,
  MAX_WEB_FETCH_BYTES,
  MAX_WEB_REDIRECTS,
  settleExaBilling,
  validatePublicWebUrl,
  type WebBillingReceipt,
  type WebDocumentResult,
  type WebFetchRequest,
  type WebFetchResponse,
  type WebSearchRequest,
  type WebSearchResponse,
  type WebSearchResultItem
} from "@openagentsinc/shared/web-reader.ts"
import { isSeededTestAccountId } from "@openagentsinc/shared/dev-seed-fixture.ts"
import { DocumentText, type DocumentTextServiceApi } from "./DocumentText.ts"

export type UrlReaderErrorCode =
  | "invalid_input"
  | "invalid_search_type"
  | "invalid_category"
  | "invalid_domain"
  | "ssrf_blocked"
  | "too_many_redirects"
  | "oversized"
  | "search_unconfigured"
  | "upstream_failed"
  | "extraction_failed"

export class UrlReaderError extends Data.TaggedError("UrlReaderError")<{
  readonly code: UrlReaderErrorCode
  readonly message: string
  readonly status: number
}> {
  constructor(message: string, code: UrlReaderErrorCode = "invalid_input", status = 400) {
    super({ message, code, status })
  }
}

export interface WebUsageRecord {
  readonly accountId: string
  readonly model: WebBillingReceipt["model"]
  readonly provider: WebBillingReceipt["provider"]
  readonly httpStatus: number
  readonly upstreamUsdMicros: number
  readonly retailUsdMicros: number
  readonly markupBps: number
  readonly durationMs: number
  readonly timestampMs: number
}

export interface WebUsageSummary {
  readonly calls: number
  readonly upstreamUsdMicros: number
  readonly retailUsdMicros: number
}

export interface UrlReaderCallContext {
  readonly accountId?: string | undefined
}

export interface UrlReaderServiceConfig {
  readonly fetch?: typeof globalThis.fetch | undefined
  readonly documentText?: DocumentTextServiceApi | undefined
  readonly exaApiKey?: string | undefined
  readonly exaBaseUrl?: string | undefined
  readonly maxFetchBytes?: number | undefined
  readonly markupBps?: number | undefined
  readonly timeoutMs?: number | undefined
  readonly now?: (() => number) | undefined
  readonly onUsageRecorded?: ((record: WebUsageRecord) => void | Effect.Effect<void>) | undefined
}

export interface UrlReaderServiceApi {
  readonly search: (
    input: WebSearchRequest,
    ctx?: UrlReaderCallContext
  ) => Effect.Effect<WebSearchResponse, UrlReaderError>
  readonly fetchUrls: (
    input: WebFetchRequest,
    ctx?: UrlReaderCallContext
  ) => Effect.Effect<WebFetchResponse, UrlReaderError>
  readonly ingestUrl: (
    input: {
      readonly url: string
      readonly maxCharacters?: number | undefined
      readonly explain5Ways?: boolean | undefined
      readonly preferDirect?: boolean | undefined
    },
    ctx?: UrlReaderCallContext
  ) => Effect.Effect<
    {
      readonly document: WebDocumentResult
      readonly billing: WebBillingReceipt
      readonly untrustedSource: true
      readonly fetchedAtMs: number
    },
    UrlReaderError
  >
  readonly getUsageLog: (accountId?: string) => ReadonlyArray<WebUsageRecord>
  readonly getUsageSummary: (accountId?: string) => WebUsageSummary
}

// ---- HTML / arXiv Readability Helpers ----

const HTML_ENTITY_MAP: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”"
}

export const decodeHtmlEntities = (input: string): string =>
  input.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const cp = Number.parseInt(entity.slice(2), 16)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full
    }
    if (entity.startsWith("#")) {
      const cp = Number.parseInt(entity.slice(1), 10)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full
    }
    return HTML_ENTITY_MAP[entity.toLowerCase()] ?? full
  })

const extractMetaContent = (html: string, names: ReadonlyArray<string>): ReadonlyArray<string> => {
  const matches: Array<string> = []
  const metaRe = /<meta\b[^>]*>/gi
  let m: RegExpExecArray | null
  while ((m = metaRe.exec(html)) !== null) {
    const tag = m[0]
    const nameMatch = /\b(?:name|property)\s*=\s*["']([^"']+)["']/i.exec(tag)
    if (!nameMatch) continue
    const key = nameMatch[1]!.trim().toLowerCase()
    if (!names.includes(key)) continue
    const contentMatch = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag)
    const val = (contentMatch?.[1] ?? contentMatch?.[2] ?? "").trim()
    if (val.length > 0) matches.push(decodeHtmlEntities(val))
  }
  return matches
}

const stripHtmlTags = (fragment: string): string =>
  decodeHtmlEntities(fragment.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim()

export const extractReadableHtml = (
  html: string,
  fallbackTitle: string
): {
  readonly title: string
  readonly text: string
  readonly author?: string | undefined
  readonly publishedDate?: string | undefined
} => {
  const ogTitle = extractMetaContent(html, ["og:title", "twitter:title", "citation_title"])[0]
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  const h1Match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)
  const title =
    ogTitle ||
    (titleMatch ? stripHtmlTags(titleMatch[1]!) : "") ||
    (h1Match ? stripHtmlTags(h1Match[1]!) : "") ||
    fallbackTitle

  const author = extractMetaContent(html, ["author", "article:author", "citation_author"])[0]
  const publishedDate = extractMetaContent(html, [
    "article:published_time",
    "citation_publication_date",
    "citation_date",
    "date",
    "pubdate"
  ])[0]

  // Prefer <article> or <main> body when present and substantive
  const mainMatch =
    /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html) ??
    /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html) ??
    /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html)
  let working = mainMatch ? mainMatch[1]! : html

  // Remove script, style, noscript, svg, template, iframe, nav, footer, aside, header chrome
  working = working
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|template|iframe|nav|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1>/gi, "\n")
    .replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, "\n")

  // Convert semantic structure to clean markdown
  working = working
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_full, level: string, inner: string) => {
      const clean = stripHtmlTags(inner)
      if (!clean) return ""
      return `\n\n${"#".repeat(Math.min(6, Math.max(1, Number(level))))} ${clean}\n\n`
    })
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_full, inner: string) => {
      const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, "")).trim()
      return code ? `\n\n\`\`\`\n${code}\n\`\`\`\n\n` : ""
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_full, inner: string) => {
      const clean = stripHtmlTags(inner)
      return clean ? `\n- ${clean}` : ""
    })
    .replace(/<(?:br|hr)\b[^>]*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|section|blockquote|tr|article|main|ul|ol|table|dl|dt|dd)>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ")

  const decoded = decodeHtmlEntities(working)
  const lines = decoded
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())

  const collapsed: Array<string> = []
  let blankRun = 0
  for (const line of lines) {
    if (line.length === 0) {
      blankRun += 1
      if (blankRun <= 1 && collapsed.length > 0) collapsed.push("")
    } else {
      blankRun = 0
      collapsed.push(line)
    }
  }

  return {
    title,
    text: collapsed.join("\n").trim(),
    ...(author ? { author } : {}),
    ...(publishedDate ? { publishedDate } : {})
  }
}

export const extractArxivAbstractPage = (
  html: string,
  url: string
): {
  readonly arxivId: string
  readonly title: string
  readonly author?: string | undefined
  readonly publishedDate?: string | undefined
  readonly text: string
} | null => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const host = parsed.hostname.toLowerCase()
  if (host !== "arxiv.org" && !host.endsWith(".arxiv.org")) return null
  const m = /^\/abs\/([^/?#]+)/i.exec(parsed.pathname)
  if (!m) return null
  const arxivId = m[1]!

  const citationTitles = extractMetaContent(html, ["citation_title", "og:title"])
  const h1Title = /<h1\b[^>]*class="[^"]*title[^"]*"[^>]*>([\s\S]*?)<\/h1>/i.exec(html)
  const rawTitle =
    citationTitles[0] ??
    (h1Title ? stripHtmlTags(h1Title[1]!).replace(/^Title:\s*/i, "") : "") ??
    `arXiv:${arxivId}`
  const title = rawTitle.trim() || `arXiv:${arxivId}`

  const authors = extractMetaContent(html, ["citation_author"])
  const publishedDate = extractMetaContent(html, ["citation_date", "citation_online_date"])[0]
  const abstractBlock =
    /<blockquote\b[^>]*class="[^"]*abstract[^"]*"[^>]*>([\s\S]*?)<\/blockquote>/i.exec(html)
  const rawAbstract = abstractBlock
    ? stripHtmlTags(abstractBlock[1]!).replace(/^Abstract:\s*/i, "").trim()
    : extractMetaContent(html, ["description", "og:description"])[0] ?? ""

  const sections: Array<string> = [`# ${title}`]
  if (authors.length > 0) sections.push(`Authors: ${authors.join(", ")}`)
  if (publishedDate) sections.push(`Published: ${publishedDate}`)
  sections.push(`arXiv: ${arxivId}`)
  sections.push(`PDF: https://arxiv.org/pdf/${arxivId}.pdf`)
  if (rawAbstract.length > 0) {
    sections.push("", "## Abstract", rawAbstract)
  }

  return {
    arxivId,
    title,
    ...(authors.length > 0 ? { author: authors.join(", ") } : {}),
    ...(publishedDate ? { publishedDate } : {}),
    text: sections.join("\n").trim()
  }
}

const makeExcerpt = (text: string, maxLen = 280): string => {
  const single = text.replace(/\s+/g, " ").trim()
  if (single.length <= maxLen) return single
  return `${single.slice(0, maxLen - 1)}…`
}

const isPdfBytes = (bytes: Uint8Array): boolean =>
  bytes.byteLength >= 5 &&
  bytes[0] === 0x25 && // %
  bytes[1] === 0x50 && // P
  bytes[2] === 0x44 && // D
  bytes[3] === 0x46 && // F
  bytes[4] === 0x2d // -

const readResponseWithByteCap = async (
  response: Response,
  maxBytes: number
): Promise<Uint8Array> => {
  const contentLengthHeader = response.headers.get("content-length")
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10)
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new UrlReaderError(
        `Response exceeds maximum allowed fetch size (${declared} > ${maxBytes} bytes).`,
        "oversized",
        413
      )
    }
  }

  if (!response.body || typeof response.body.getReader !== "function") {
    const ab = await response.arrayBuffer()
    if (ab.byteLength > maxBytes) {
      throw new UrlReaderError(
        `Response exceeds maximum allowed fetch size (${ab.byteLength} > ${maxBytes} bytes).`,
        "oversized",
        413
      )
    }
    return new Uint8Array(ab)
  }

  const reader = response.body.getReader()
  const chunks: Array<Uint8Array> = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new UrlReaderError(
          `Response exceeds maximum allowed fetch size (${total} > ${maxBytes} bytes).`,
          "oversized",
          413
        )
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

const safeOriginOf = (url: string): string => {
  try {
    return new URL(url).origin
  } catch {
    return ""
  }
}

const deriveFileNameFromUrl = (url: string, fallback = "document.pdf"): string => {
  try {
    const pathname = new URL(url).pathname
    const seg = pathname.split("/").filter(Boolean).pop()
    if (seg && seg.length > 0) {
      return seg.toLowerCase().endsWith(".pdf") ? seg : `${seg}.pdf`
    }
  } catch {
    // ignore
  }
  return fallback
}

// ---- Service Definition ----

export class UrlReaderService extends Context.Service<UrlReaderService, UrlReaderServiceApi>()(
  "openagents/UrlReaderService"
) {
  static readonly make = (config?: UrlReaderServiceConfig): UrlReaderServiceApi => {
    const fetchImpl: typeof globalThis.fetch = config?.fetch ?? globalThis.fetch
    const docText: DocumentTextServiceApi = config?.documentText ?? DocumentText.make()
    const exaApiKey = (config?.exaApiKey ?? "").trim()
    const exaBaseUrl = (config?.exaBaseUrl ?? EXA_DEFAULT_BASE_URL).trim().replace(/\/+$/, "")
    const maxFetchBytes = Math.max(1024, Math.floor(config?.maxFetchBytes ?? MAX_WEB_FETCH_BYTES))
    const markupBps = config?.markupBps ?? EXA_MARKUP_BPS
    const timeoutMs = Math.max(500, Math.floor(config?.timeoutMs ?? 20_000))
    const getNow = (): number => config?.now?.() ?? Date.now()
    const usageLog: Array<WebUsageRecord> = []

    const recordUsage = (record: WebUsageRecord): Effect.Effect<void> =>
      Effect.gen(function*() {
        usageLog.push(record)
        if (config?.onUsageRecorded) {
          const res = config.onUsageRecorded(record)
          if (Effect.isEffect(res)) {
            yield* res.pipe(Effect.ignore)
          }
        }
      })

    const fetchWithTimeout = (
      url: string,
      init: RequestInit
    ): Effect.Effect<Response, UrlReaderError> =>
      Effect.tryPromise({
        try: async () => {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), timeoutMs)
          try {
            return await fetchImpl(url, { ...init, signal: controller.signal })
          } finally {
            clearTimeout(timer)
          }
        },
        catch: (err) =>
          err instanceof UrlReaderError
            ? err
            : new UrlReaderError(
                `Upstream web request failed: ${err instanceof Error ? err.message : String(err)}`,
                "upstream_failed",
                502
              )
      })

    const search: UrlReaderServiceApi["search"] = (input, ctx) =>
      Effect.gen(function*() {
        const query = input.query.trim()
        if (query.length === 0 || query.length > 1000) {
          return yield* Effect.fail(
            new UrlReaderError("query must be a non-empty string (max 1000 chars).", "invalid_input", 400)
          )
        }

        const searchType = (input.type ?? "auto").trim().toLowerCase()
        if (!isAllowedExaSearchType(searchType)) {
          return yield* Effect.fail(
            new UrlReaderError(
              `Search type "${input.type}" is not permitted on the metered endpoint (allowed: auto, fast).`,
              "invalid_search_type",
              400
            )
          )
        }

        const category = (input.category ?? "").trim().toLowerCase()
        if (!isAllowedExaCategory(category)) {
          return yield* Effect.fail(
            new UrlReaderError(`Unsupported search category "${input.category}".`, "invalid_category", 400)
          )
        }

        const rawAllowed = input.allowedDomains ?? input.allowed_domains ?? input.include_domains ?? []
        const rawBlocked = input.blockedDomains ?? input.blocked_domains ?? input.exclude_domains ?? []
        if (rawAllowed.length > 0 && rawBlocked.length > 0) {
          return yield* Effect.fail(
            new UrlReaderError(
              "allowed_domains and blocked_domains are mutually exclusive.",
              "invalid_domain",
              400
            )
          )
        }
        if (rawAllowed.length > EXA_MAX_DOMAINS || rawBlocked.length > EXA_MAX_DOMAINS) {
          return yield* Effect.fail(
            new UrlReaderError(`At most ${EXA_MAX_DOMAINS} domains may be specified.`, "invalid_domain", 400)
          )
        }
        const allowedDomains: Array<string> = []
        for (const d of rawAllowed) {
          if (!isValidExaDomain(d)) {
            return yield* Effect.fail(
              new UrlReaderError(`Invalid domain "${d}".`, "invalid_domain", 400)
            )
          }
          allowedDomains.push(d.trim().toLowerCase())
        }
        const blockedDomains: Array<string> = []
        for (const d of rawBlocked) {
          if (!isValidExaDomain(d)) {
            return yield* Effect.fail(
              new UrlReaderError(`Invalid domain "${d}".`, "invalid_domain", 400)
            )
          }
          blockedDomains.push(d.trim().toLowerCase())
        }

        if (exaApiKey.length === 0) {
          return yield* Effect.fail(
            new UrlReaderError(
              "Web search requires EXA_API_KEY to be configured on the control plane.",
              "search_unconfigured",
              503
            )
          )
        }

        const numResults = clampExaNumResults(input.numResults ?? input.num_results)
        const maxCharacters = clampExaMaxCharacters(input.maxCharacters ?? input.max_characters)
        const useHighlights = input.highlights !== false
        const startPublishedDate = (input.startPublishedDate ?? input.start_published_date ?? "").trim()
        const endPublishedDate = (input.endPublishedDate ?? input.end_published_date ?? "").trim()

        const requestBody: Record<string, unknown> = {
          query,
          numResults,
          type: searchType || "auto",
          contents: useHighlights
            ? { highlights: { dynamic: true } }
            : { text: { maxCharacters } }
        }
        if (category.length > 0) requestBody["category"] = category
        if (allowedDomains.length > 0) requestBody["includeDomains"] = allowedDomains
        if (blockedDomains.length > 0) requestBody["excludeDomains"] = blockedDomains
        if (startPublishedDate.length > 0) requestBody["startPublishedDate"] = startPublishedDate
        if (endPublishedDate.length > 0) requestBody["endPublishedDate"] = endPublishedDate

        const headers: Record<string, string> = {
          "content-type": "application/json",
          "x-api-key": exaApiKey
        }
        if (useHighlights) {
          headers["Exa-Beta"] = EXA_BETA_DYNAMIC_HIGHLIGHTS_HEADER
        }

        const startedAt = getNow()
        const res = yield* fetchWithTimeout(`${exaBaseUrl}/search`, {
          method: "POST",
          headers,
          body: JSON.stringify(requestBody)
        })
        const finishedAt = getNow()
        const durationMs = Math.max(0, finishedAt - startedAt)

        const rawJson = yield* Effect.tryPromise({
          try: () => res.json() as Promise<Record<string, unknown>>,
          catch: () =>
            new UrlReaderError("Exa search returned non-JSON response.", "upstream_failed", 502)
        }).pipe(Effect.catch(() => Effect.succeed({} as Record<string, unknown>)))

        const costObj =
          rawJson["costDollars"] && typeof rawJson["costDollars"] === "object"
            ? (rawJson["costDollars"] as Record<string, unknown>)
            : undefined
        const billing = settleExaBilling({
          model: "exa/search",
          httpStatus: res.status,
          rawCostDollars: costObj?.["total"],
          markupBps
        })

        yield* recordUsage({
          accountId: ctx?.accountId ?? "anonymous",
          model: billing.model,
          provider: billing.provider,
          httpStatus: res.status,
          upstreamUsdMicros: billing.upstreamUsdMicros,
          retailUsdMicros: billing.retailUsdMicros,
          markupBps: billing.markupBps,
          durationMs,
          timestampMs: finishedAt
        })

        if (!res.ok) {
          const upstreamErr =
            typeof rawJson["error"] === "string"
              ? rawJson["error"]
              : typeof rawJson["message"] === "string"
                ? rawJson["message"]
                : `Exa search failed with HTTP ${res.status}`
          return yield* Effect.fail(
            new UrlReaderError(upstreamErr, "upstream_failed", res.status >= 500 ? 502 : res.status)
          )
        }

        const rawResults = Array.isArray(rawJson["results"]) ? rawJson["results"] : []
        const results: Array<WebSearchResultItem> = []
        for (const item of rawResults) {
          if (!item || typeof item !== "object") continue
          const rec = item as Record<string, unknown>
          const itemUrl = typeof rec["url"] === "string" ? rec["url"].trim() : ""
          if (itemUrl.length === 0) continue
          const title = typeof rec["title"] === "string" && rec["title"].trim().length > 0
            ? rec["title"].trim()
            : itemUrl
          const highlights = Array.isArray(rec["highlights"])
            ? rec["highlights"].filter((h): h is string => typeof h === "string" && h.trim().length > 0)
            : undefined
          const text =
            typeof rec["text"] === "string" && rec["text"].length > 0
              ? rec["text"].slice(0, maxCharacters)
              : undefined
          results.push({
            title,
            url: itemUrl,
            origin: safeOriginOf(itemUrl),
            ...(typeof rec["publishedDate"] === "string" && rec["publishedDate"].length > 0
              ? { publishedDate: rec["publishedDate"] }
              : {}),
            ...(typeof rec["author"] === "string" && rec["author"].length > 0
              ? { author: rec["author"] }
              : {}),
            ...(highlights && highlights.length > 0 ? { highlights } : {}),
            ...(text !== undefined ? { text } : {}),
            untrustedSource: true,
            fetchedAtMs: finishedAt
          })
        }

        const searchTimeMs =
          typeof rawJson["searchTime"] === "number" && Number.isFinite(rawJson["searchTime"])
            ? rawJson["searchTime"]
            : durationMs

        return {
          query,
          results,
          searchTimeMs,
          billing,
          untrustedSource: true,
          fetchedAtMs: finishedAt
        }
      })

    const fetchSingleDirectUrl = (
      initialUrl: string,
      maxCharacters: number,
      explain5Ways: boolean
    ): Effect.Effect<WebDocumentResult, UrlReaderError> =>
      Effect.gen(function*() {
        let currentUrl = initialUrl
        let response: Response | null = null

        for (let hop = 0; hop <= MAX_WEB_REDIRECTS; hop += 1) {
          const check = validatePublicWebUrl(currentUrl)
          if (!check.ok) {
            return yield* Effect.fail(new UrlReaderError(check.message, "ssrf_blocked", 400))
          }
          currentUrl = check.url

          const res = yield* fetchWithTimeout(currentUrl, {
            method: "GET",
            redirect: "manual",
            headers: {
              accept: "text/html,application/xhtml+xml,application/pdf,text/markdown,text/plain;q=0.9,*/*;q=0.5",
              "user-agent": "OpenAgentsWebReader/1.0 (+https://openagents.com)"
            }
          })

          if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get("location")
            if (!loc) {
              return yield* Effect.fail(
                new UrlReaderError(`Redirect ${res.status} without Location header.`, "upstream_failed", 502)
              )
            }
            if (hop === MAX_WEB_REDIRECTS) {
              return yield* Effect.fail(
                new UrlReaderError(`Exceeded maximum redirect hops (${MAX_WEB_REDIRECTS}).`, "too_many_redirects", 400)
              )
            }
            let nextUrl: string
            try {
              nextUrl = new URL(loc, currentUrl).toString()
            } catch {
              return yield* Effect.fail(
                new UrlReaderError("Invalid redirect target URL.", "ssrf_blocked", 400)
              )
            }
            const nextCheck = validatePublicWebUrl(nextUrl)
            if (!nextCheck.ok) {
              return yield* Effect.fail(
                new UrlReaderError(
                  `Blocked unsafe redirect target: ${nextCheck.message}`,
                  "ssrf_blocked",
                  400
                )
              )
            }
            currentUrl = nextCheck.url
            continue
          }

          response = res
          break
        }

        if (!response) {
          return yield* Effect.fail(
            new UrlReaderError("Failed to fetch URL.", "upstream_failed", 502)
          )
        }
        if (!response.ok) {
          return yield* Effect.fail(
            new UrlReaderError(
              `Direct fetch returned HTTP ${response.status} for ${currentUrl}.`,
              "upstream_failed",
              response.status >= 500 ? 502 : response.status
            )
          )
        }

        const bytes = yield* Effect.tryPromise({
          try: () => readResponseWithByteCap(response!, maxFetchBytes),
          catch: (err) =>
            err instanceof UrlReaderError
              ? err
              : new UrlReaderError(
                  `Failed reading response body: ${err instanceof Error ? err.message : String(err)}`,
                  "upstream_failed",
                  502
                )
        })

        const fetchedAtMs = getNow()
        const origin = safeOriginOf(currentUrl)
        const contentTypeHeader = (response.headers.get("content-type") ?? "text/plain")
          .split(";")[0]!
          .trim()
          .toLowerCase()
        const looksLikePdf =
          contentTypeHeader === "application/pdf" ||
          new URL(currentUrl).pathname.toLowerCase().endsWith(".pdf") ||
          isPdfBytes(bytes)

        if (looksLikePdf) {
          const fileName = deriveFileNameFromUrl(currentUrl)
          const extracted = yield* docText
            .extractBuffer(bytes, fileName, { timeoutMs })
            .pipe(
              Effect.mapError(
                (err) =>
                  new UrlReaderError(
                    `PDF text extraction failed: ${err.message}`,
                    err.code === "oversized" ? "oversized" : "extraction_failed",
                    err.status
                  )
              )
            )
          const fullText = extracted.text.trim()
          const truncated = extracted.truncated || fullText.length > maxCharacters
          const clipped = fullText.slice(0, maxCharacters)
          const firstLine = clipped
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l.length > 0 && !/^---\s*Page\s+\d+(?:\s+of\s+\d+)?\s*---$/i.test(l))
          const metaTitle = extracted.metadata?.title?.trim()
          const title =
            metaTitle && metaTitle.length >= 2 && metaTitle.length <= 200
              ? metaTitle
              : firstLine && firstLine.length >= 4 && firstLine.length <= 120
                ? firstLine
                : fileName
          const baseDoc: WebDocumentResult = {
            url: initialUrl,
            finalUrl: currentUrl,
            origin,
            title,
            contentType: "application/pdf",
            sourceKind: "pdf",
            text: clipped,
            excerpt: makeExcerpt(clipped),
            charCount: clipped.length,
            truncated,
            ...(extracted.metadata?.author ? { author: extracted.metadata.author } : {}),
            untrustedSource: true,
            fetchedAtMs
          }
          return explain5Ways
            ? { ...baseDoc, fivePerspectives: buildFivePerspectivesOutline(baseDoc) }
            : baseDoc
        }

        const decodedText = new TextDecoder("utf-8", { fatal: false }).decode(bytes)
        const isHtml =
          contentTypeHeader.includes("html") ||
          contentTypeHeader.includes("xhtml") ||
          /^\s*<!doctype\s+html|^\s*<html\b/i.test(decodedText)

        if (isHtml) {
          const arxiv = extractArxivAbstractPage(decodedText, currentUrl)
          if (arxiv) {
            const truncated = arxiv.text.length > maxCharacters
            const clipped = arxiv.text.slice(0, maxCharacters)
            const baseDoc: WebDocumentResult = {
              url: initialUrl,
              finalUrl: currentUrl,
              origin,
              title: arxiv.title,
              contentType: contentTypeHeader || "text/html",
              sourceKind: "arxiv",
              text: clipped,
              excerpt: makeExcerpt(clipped),
              charCount: clipped.length,
              truncated,
              ...(arxiv.publishedDate ? { publishedDate: arxiv.publishedDate } : {}),
              ...(arxiv.author ? { author: arxiv.author } : {}),
              arxivId: arxiv.arxivId,
              untrustedSource: true,
              fetchedAtMs
            }
            return explain5Ways
              ? { ...baseDoc, fivePerspectives: buildFivePerspectivesOutline(baseDoc) }
              : baseDoc
          }

          const readable = extractReadableHtml(decodedText, new URL(currentUrl).hostname)
          const truncated = readable.text.length > maxCharacters
          const clipped = readable.text.slice(0, maxCharacters)
          const baseDoc: WebDocumentResult = {
            url: initialUrl,
            finalUrl: currentUrl,
            origin,
            title: readable.title,
            contentType: contentTypeHeader || "text/html",
            sourceKind: "html",
            text: clipped,
            excerpt: makeExcerpt(clipped),
            charCount: clipped.length,
            truncated,
            ...(readable.publishedDate ? { publishedDate: readable.publishedDate } : {}),
            ...(readable.author ? { author: readable.author } : {}),
            untrustedSource: true,
            fetchedAtMs
          }
          return explain5Ways
            ? { ...baseDoc, fivePerspectives: buildFivePerspectivesOutline(baseDoc) }
            : baseDoc
        }

        // Plain text / markdown / JSON
        const trimmed = decodedText.trim()
        const truncated = trimmed.length > maxCharacters
        const clipped = trimmed.slice(0, maxCharacters)
        const heading = /^#\s+(.+)$/m.exec(clipped)?.[1]?.trim()
        const title = heading || new URL(currentUrl).hostname
        const baseDoc: WebDocumentResult = {
          url: initialUrl,
          finalUrl: currentUrl,
          origin,
          title,
          contentType: contentTypeHeader || "text/plain",
          sourceKind: "text",
          text: clipped,
          excerpt: makeExcerpt(clipped),
          charCount: clipped.length,
          truncated,
          untrustedSource: true,
          fetchedAtMs
        }
        return explain5Ways
          ? { ...baseDoc, fivePerspectives: buildFivePerspectivesOutline(baseDoc) }
          : baseDoc
      })

    const fetchUrls: UrlReaderServiceApi["fetchUrls"] = (input, ctx) =>
      Effect.gen(function*() {
        const rawList: Array<string> = []
        if (Array.isArray(input.urls)) {
          for (const u of input.urls) {
            if (typeof u === "string" && u.trim().length > 0) rawList.push(u.trim())
          }
        }
        if (typeof input.url === "string" && input.url.trim().length > 0) {
          rawList.push(input.url.trim())
        }
        const deduped = Array.from(new Set(rawList))
        if (deduped.length === 0 || deduped.length > EXA_MAX_URLS) {
          return yield* Effect.fail(
            new UrlReaderError(
              `Provide between 1 and ${EXA_MAX_URLS} public HTTPS URLs.`,
              "invalid_input",
              400
            )
          )
        }

        // Enforce validateProviderBaseUrl SSRF guard on EVERY URL before any upstream call
        const validatedUrls: Array<string> = []
        for (const u of deduped) {
          const check = validatePublicWebUrl(u)
          if (!check.ok) {
            return yield* Effect.fail(new UrlReaderError(check.message, "ssrf_blocked", 400))
          }
          validatedUrls.push(check.url)
        }

        const maxCharacters = clampExaMaxCharacters(input.maxCharacters ?? input.max_characters)
        const preferDirect = input.preferDirect === true || input.prefer_direct === true
        const explain5Ways = input.explain5Ways === true || input.explain_5_ways === true

        if (exaApiKey.length > 0 && !preferDirect) {
          const startedAt = getNow()
          const res = yield* fetchWithTimeout(`${exaBaseUrl}/contents`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-api-key": exaApiKey,
              "Exa-Beta": EXA_BETA_DYNAMIC_HIGHLIGHTS_HEADER
            },
            body: JSON.stringify({
              urls: validatedUrls,
              text: { maxCharacters }
            })
          })
          const finishedAt = getNow()
          const durationMs = Math.max(0, finishedAt - startedAt)

          const rawJson = yield* Effect.tryPromise({
            try: () => res.json() as Promise<Record<string, unknown>>,
            catch: () =>
              new UrlReaderError("Exa contents returned non-JSON response.", "upstream_failed", 502)
          }).pipe(Effect.catch(() => Effect.succeed({} as Record<string, unknown>)))

          const costObj =
            rawJson["costDollars"] && typeof rawJson["costDollars"] === "object"
              ? (rawJson["costDollars"] as Record<string, unknown>)
              : undefined
          const billing = settleExaBilling({
            model: "exa/contents",
            httpStatus: res.status,
            rawCostDollars: costObj?.["total"],
            markupBps
          })

          yield* recordUsage({
            accountId: ctx?.accountId ?? "anonymous",
            model: billing.model,
            provider: billing.provider,
            httpStatus: res.status,
            upstreamUsdMicros: billing.upstreamUsdMicros,
            retailUsdMicros: billing.retailUsdMicros,
            markupBps: billing.markupBps,
            durationMs,
            timestampMs: finishedAt
          })

          if (!res.ok) {
            const upstreamErr =
              typeof rawJson["error"] === "string"
                ? rawJson["error"]
                : typeof rawJson["message"] === "string"
                  ? rawJson["message"]
                  : `Exa contents failed with HTTP ${res.status}`
            return yield* Effect.fail(
              new UrlReaderError(
                upstreamErr,
                "upstream_failed",
                res.status >= 500 ? 502 : res.status
              )
            )
          }

          const rawResults = Array.isArray(rawJson["results"]) ? rawJson["results"] : []
          const documents: Array<WebDocumentResult> = []
          for (const item of rawResults) {
            if (!item || typeof item !== "object") continue
            const rec = item as Record<string, unknown>
            const docUrl =
              typeof rec["url"] === "string" && rec["url"].trim().length > 0
                ? rec["url"].trim()
                : validatedUrls[0]!
            const fullText = typeof rec["text"] === "string" ? rec["text"] : ""
            const truncated = fullText.length > maxCharacters
            const clipped = fullText.slice(0, maxCharacters)
            const title =
              typeof rec["title"] === "string" && rec["title"].trim().length > 0
                ? rec["title"].trim()
                : docUrl
            const baseDoc: WebDocumentResult = {
              url: docUrl,
              finalUrl: docUrl,
              origin: safeOriginOf(docUrl),
              title,
              contentType: "text/markdown",
              sourceKind: "exa",
              text: clipped,
              excerpt: makeExcerpt(clipped),
              charCount: clipped.length,
              truncated,
              ...(typeof rec["publishedDate"] === "string" && rec["publishedDate"].length > 0
                ? { publishedDate: rec["publishedDate"] }
                : {}),
              ...(typeof rec["author"] === "string" && rec["author"].length > 0
                ? { author: rec["author"] }
                : {}),
              untrustedSource: true,
              fetchedAtMs: finishedAt
            }
            documents.push(
              explain5Ways
                ? { ...baseDoc, fivePerspectives: buildFivePerspectivesOutline(baseDoc) }
                : baseDoc
            )
          }

          return {
            documents,
            billing,
            untrustedSource: true,
            fetchedAtMs: finishedAt
          }
        }

        // Direct SSRF-safe HTML / arXiv / PDF fetch path
        const startedAt = getNow()
        const documents = yield* Effect.forEach(
          validatedUrls,
          (u) => fetchSingleDirectUrl(u, maxCharacters, explain5Ways),
          { concurrency: 3 }
        )
        const finishedAt = getNow()
        const hasPdf = documents.some((d) => d.sourceKind === "pdf")
        const billing: WebBillingReceipt = {
          model: hasPdf ? "direct/pdf" : "direct/html",
          provider: "direct",
          upstreamUsdMicros: 0,
          retailUsdMicros: 0,
          markupBps: 0
        }
        yield* recordUsage({
          accountId: ctx?.accountId ?? "anonymous",
          model: billing.model,
          provider: billing.provider,
          httpStatus: 200,
          upstreamUsdMicros: 0,
          retailUsdMicros: 0,
          markupBps: 0,
          durationMs: Math.max(0, finishedAt - startedAt),
          timestampMs: finishedAt
        })

        return {
          documents,
          billing,
          untrustedSource: true,
          fetchedAtMs: finishedAt
        }
      })

    const ingestUrl: UrlReaderServiceApi["ingestUrl"] = (input, ctx) =>
      Effect.gen(function*() {
        const res = yield* fetchUrls(
          {
            url: input.url,
            ...(input.maxCharacters !== undefined ? { maxCharacters: input.maxCharacters } : {}),
            ...(input.explain5Ways !== undefined ? { explain5Ways: input.explain5Ways } : {}),
            ...(input.preferDirect !== undefined ? { preferDirect: input.preferDirect } : {})
          },
          ctx
        )
        const doc = res.documents[0]
        if (!doc) {
          return yield* Effect.fail(
            new UrlReaderError(`No readable content returned for ${input.url}.`, "extraction_failed", 422)
          )
        }
        return {
          document: doc,
          billing: res.billing,
          untrustedSource: true as const,
          fetchedAtMs: res.fetchedAtMs
        }
      })

    const getUsageLog: UrlReaderServiceApi["getUsageLog"] = (accountId) =>
      accountId !== undefined
        ? usageLog.filter((entry) => entry.accountId === accountId && !isSeededTestAccountId(entry.accountId))
        : usageLog.filter((entry) => !isSeededTestAccountId(entry.accountId))

    const getUsageSummary: UrlReaderServiceApi["getUsageSummary"] = (accountId) => {
      const items = getUsageLog(accountId)
      let upstreamUsdMicros = 0
      let retailUsdMicros = 0
      for (const item of items) {
        upstreamUsdMicros += item.upstreamUsdMicros
        retailUsdMicros += item.retailUsdMicros
      }
      return {
        calls: items.length,
        upstreamUsdMicros,
        retailUsdMicros
      }
    }

    return UrlReaderService.of({
      search,
      fetchUrls,
      ingestUrl,
      getUsageLog,
      getUsageSummary
    })
  }

  static readonly layer = (config?: UrlReaderServiceConfig): Layer.Layer<UrlReaderService> =>
    Layer.effect(
      UrlReaderService,
      Effect.gen(function*() {
        const docTextOpt = yield* Effect.serviceOption(DocumentText)
        return UrlReaderService.make({
          ...config,
          ...(config?.documentText === undefined && docTextOpt._tag === "Some"
            ? { documentText: docTextOpt.value }
            : {})
        })
      })
    )

  static readonly layerFromEnv: Layer.Layer<UrlReaderService> = Layer.effect(
    UrlReaderService,
    Effect.gen(function*() {
      const docTextOpt = yield* Effect.serviceOption(DocumentText)
      const readOpt = (name: string, fallback: string) =>
        Effect.suspend(() =>
          Config.withDefault(Config.String(name), fallback).parse(ConfigProvider.fromEnv())
        ).pipe(Effect.orElseSucceed(() => fallback))
      const primaryKey = (yield* readOpt("EXA_API_KEY", "")).trim()
      const exaApiKey =
        primaryKey.length > 0 ? primaryKey : (yield* readOpt("OA_EXA_API_KEY", "")).trim()
      const primaryUrl = (yield* readOpt("EXA_BASE_URL", "")).trim()
      const exaBaseUrl =
        primaryUrl.length > 0
          ? primaryUrl
          : (yield* readOpt("OA_EXA_BASE_URL", EXA_DEFAULT_BASE_URL)).trim()
      return UrlReaderService.make({
        exaApiKey,
        exaBaseUrl,
        ...(docTextOpt._tag === "Some" ? { documentText: docTextOpt.value } : {})
      })
    })
  )
}
