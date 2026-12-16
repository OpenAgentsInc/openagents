/**
 * Layer 3 — Resilient multi-provider `websearch` workspace tool for Psionic Code (#14753).
 *
 * Reuses `@openagentsinc/agent/webSearchPlugin.ts` (`DEFAULT_WEBSEARCH_PREFERRED_ORDER`,
 * `DEFAULT_WEBSEARCH_TOTAL_BUDGET_MS`, `orderWebSearchCandidates`, `classifyWebSearchFailure`)
 * to provide automatic provider ordering, cooldown tracking, per-attempt + total time budgets,
 * and injectable provider/fetch seams for deterministic offline tests.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  classifyWebSearchFailure,
  DEFAULT_WEBSEARCH_ATTEMPT_TIMEOUT_MS,
  DEFAULT_WEBSEARCH_MAX_ATTEMPTS,
  DEFAULT_WEBSEARCH_PREFERRED_ORDER,
  DEFAULT_WEBSEARCH_QUOTA_COOLDOWN_MS,
  DEFAULT_WEBSEARCH_TOTAL_BUDGET_MS,
  DEFAULT_WEBSEARCH_TRANSIENT_COOLDOWN_MS,
  orderWebSearchCandidates,
  WEBSEARCH_PROVIDER_ENV_KEYS
} from "@openagentsinc/agent/webSearchPlugin.ts"
import type { WorkspaceTool, WorkspaceToolOutput } from "./workspaceTools.ts"

export {
  classifyWebSearchFailure,
  DEFAULT_WEBSEARCH_ATTEMPT_TIMEOUT_MS,
  DEFAULT_WEBSEARCH_MAX_ATTEMPTS,
  DEFAULT_WEBSEARCH_PREFERRED_ORDER,
  DEFAULT_WEBSEARCH_QUOTA_COOLDOWN_MS,
  DEFAULT_WEBSEARCH_TOTAL_BUDGET_MS,
  DEFAULT_WEBSEARCH_TRANSIENT_COOLDOWN_MS,
  orderWebSearchCandidates,
  WEBSEARCH_PROVIDER_ENV_KEYS
}

export const WEBSEARCH_TOOL_NAME = "websearch"
const MIN_REMAINING_BUDGET_MS = 20
const MAX_WEBSEARCH_OUTPUT_CHARS = 8_000

const WebSearchArgsJson = Schema.fromJsonString(
  Schema.Struct({
    query: Schema.NonEmptyString,
    max_results: Schema.optionalKey(Schema.Number),
    numResults: Schema.optionalKey(Schema.Number),
    provider: Schema.optionalKey(Schema.String)
  })
)

export interface WebSearchResultItem {
  readonly title: string
  readonly url: string
  readonly snippet: string
}

export interface WebSearchProviderAdapter {
  readonly id: string
  readonly query: (
    input: {
      readonly query: string
      readonly maxResults: number
      readonly signal: AbortSignal
    },
    ctx: {
      readonly apiKey?: string | undefined
      readonly fetchImpl: typeof fetch
    }
  ) => Promise<ReadonlyArray<WebSearchResultItem>>
}

export interface CreateWebSearchToolOptions {
  readonly providers?: ReadonlyArray<WebSearchProviderAdapter> | undefined
  readonly preferredOrder?: ReadonlyArray<string> | undefined
  readonly attemptTimeoutMs?: number | undefined
  readonly totalBudgetMs?: number | undefined
  readonly maxAttempts?: number | undefined
  readonly quotaCooldownMs?: number | undefined
  readonly transientCooldownMs?: number | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly now?: (() => number) | undefined
}

class HttpStatusError extends Error {
  readonly response: { readonly status: number; readonly headers: Record<string, string> }
  constructor(message: string, status: number, retryAfter?: string | null) {
    super(message)
    this.response = {
      status,
      headers: retryAfter ? { "retry-after": retryAfter } : {}
    }
  }
}

function normalizeSearchItems(raw: unknown, maxResults: number): ReadonlyArray<WebSearchResultItem> {
  if (!Array.isArray(raw)) return []
  const items: Array<WebSearchResultItem> = []
  for (const entry of raw) {
    if (items.length >= maxResults) break
    if (typeof entry !== "object" || entry === null) continue
    const rec = entry as Record<string, unknown>
    const url = typeof rec["url"] === "string" ? rec["url"].trim() : ""
    const title =
      typeof rec["title"] === "string" && rec["title"].trim().length > 0
        ? rec["title"].trim()
        : url || "Result"
    const rawSnippet =
      (typeof rec["snippet"] === "string" && rec["snippet"]) ||
      (typeof rec["content"] === "string" && rec["content"]) ||
      (typeof rec["text"] === "string" && rec["text"]) ||
      (typeof rec["description"] === "string" && rec["description"]) ||
      ""
    const snippet = rawSnippet.replace(/\s+/g, " ").trim().slice(0, 420)
    if (url.length === 0 && snippet.length === 0) continue
    items.push({ title, url, snippet })
  }
  return items
}

function parseExaMcpTextResults(text: string, maxResults: number): ReadonlyArray<WebSearchResultItem> {
  const trimmed = text.trim()
  if (trimmed.length === 0) return []
  try {
    const parsed = JSON.parse(trimmed) as { readonly results?: unknown }
    const direct = normalizeSearchItems(parsed.results ?? parsed, maxResults)
    if (direct.length > 0) return direct
  } catch {
    // Fall through to text block parsing
  }
  const blocks = trimmed.split(/\n(?=Title: )/i)
  const items: Array<WebSearchResultItem> = []
  for (const block of blocks) {
    if (items.length >= maxResults) break
    const titleMatch = /^Title:\s*(.+)$/im.exec(block)
    const urlMatch = /^URL:\s*(https?:\/\/\S+)$/im.exec(block)
    const textMatch = /^Text:\s*([\s\S]+)$/im.exec(block)
    const title = titleMatch?.[1]?.trim() ?? ""
    const url = urlMatch?.[1]?.trim() ?? ""
    const snippet = (textMatch?.[1] ?? block).replace(/\s+/g, " ").trim().slice(0, 420)
    if (title || url) {
      items.push({ title: title || url, url, snippet })
    }
  }
  if (items.length === 0) {
    items.push({ title: "Search Results", url: "", snippet: trimmed.slice(0, 600) })
  }
  return items
}

export function createDefaultWebSearchProviders(): ReadonlyArray<WebSearchProviderAdapter> {
  const exaAdapter: WebSearchProviderAdapter = {
    id: "exa",
    query: async ({ query, maxResults, signal }, { apiKey, fetchImpl }) => {
      if (apiKey) {
        const res = await fetchImpl("https://api.exa.ai/search", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": apiKey
          },
          body: JSON.stringify({ query, numResults: maxResults, type: "auto", contents: { text: { maxCharacters: 500 } } }),
          signal
        })
        if (!res.ok) {
          throw new HttpStatusError(`Exa HTTP ${res.status}`, res.status, res.headers.get("retry-after"))
        }
        const data = (await res.json()) as { readonly results?: unknown }
        return normalizeSearchItems(data.results, maxResults)
      }
      // Keyless Exa MCP JSON-RPC endpoint
      const res = await fetchImpl("https://mcp.exa.ai/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream"
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "web_search_exa",
            arguments: { query, numResults: maxResults, type: "auto" }
          }
        }),
        signal
      })
      if (!res.ok) {
        throw new HttpStatusError(`Exa MCP HTTP ${res.status}`, res.status, res.headers.get("retry-after"))
      }
      const rawBody = await res.text()
      const dataLine = rawBody
        .split(/\r?\n/)
        .find((line) => line.startsWith("data:"))
      const jsonText = dataLine ? dataLine.slice(5).trim() : rawBody.trim()
      const payload = JSON.parse(jsonText) as {
        readonly result?: { readonly content?: ReadonlyArray<{ readonly text?: string }> }
        readonly error?: { readonly message?: string }
      }
      if (payload.error) {
        throw new Error(payload.error.message ?? "Exa MCP search error")
      }
      const text = (payload.result?.content ?? [])
        .map((c) => (typeof c.text === "string" ? c.text : ""))
        .join("\n")
      return parseExaMcpTextResults(text, maxResults)
    }
  }

  const tavilyAdapter: WebSearchProviderAdapter = {
    id: "tavily",
    query: async ({ query, maxResults, signal }, { apiKey, fetchImpl }) => {
      if (!apiKey) {
        throw new HttpStatusError("TAVILY_API_KEY not configured", 401)
      }
      const res = await fetchImpl("https://api.tavily.com/search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ api_key: apiKey, query, max_results: maxResults }),
        signal
      })
      if (!res.ok) {
        throw new HttpStatusError(`Tavily HTTP ${res.status}`, res.status, res.headers.get("retry-after"))
      }
      const data = (await res.json()) as { readonly results?: unknown }
      return normalizeSearchItems(data.results, maxResults)
    }
  }

  const parallelAdapter: WebSearchProviderAdapter = {
    id: "parallel",
    query: async ({ query, maxResults, signal }, { apiKey, fetchImpl }) => {
      if (!apiKey) {
        throw new HttpStatusError("PARALLEL_API_KEY not configured", 401)
      }
      const res = await fetchImpl("https://api.parallel.ai/v1beta/search", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey
        },
        body: JSON.stringify({ objective: query, max_results: maxResults }),
        signal
      })
      if (!res.ok) {
        throw new HttpStatusError(`Parallel HTTP ${res.status}`, res.status, res.headers.get("retry-after"))
      }
      const data = (await res.json()) as { readonly results?: unknown }
      return normalizeSearchItems(data.results, maxResults)
    }
  }

  const firecrawlAdapter: WebSearchProviderAdapter = {
    id: "firecrawl",
    query: async ({ query, maxResults, signal }, { apiKey, fetchImpl }) => {
      if (!apiKey) {
        throw new HttpStatusError("FIRECRAWL_API_KEY not configured", 401)
      }
      const res = await fetchImpl("https://api.firecrawl.dev/v1/search", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({ query, limit: maxResults }),
        signal
      })
      if (!res.ok) {
        throw new HttpStatusError(`Firecrawl HTTP ${res.status}`, res.status, res.headers.get("retry-after"))
      }
      const data = (await res.json()) as { readonly data?: unknown; readonly results?: unknown }
      return normalizeSearchItems(data.data ?? data.results, maxResults)
    }
  }

  return [exaAdapter, parallelAdapter, tavilyAdapter, firecrawlAdapter]
}

async function runWithHardTimeout<T>(
  timeoutMs: number,
  parentSignal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
  label: string
): Promise<T> {
  const controller = new AbortController()
  const onParentAbort = (): void => {
    controller.abort()
  }
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort()
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true })
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new Error(`Web search provider "${label}" timed out after ${timeoutMs}ms`))
      }, timeoutMs)
    })
    return await Promise.race([run(controller.signal), timeoutPromise])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    parentSignal?.removeEventListener("abort", onParentAbort)
  }
}

function formatWebSearchResults(
  query: string,
  providerId: string,
  items: ReadonlyArray<WebSearchResultItem>
): string {
  if (items.length === 0) {
    return `Web search (${providerId}) returned 0 results for "${query}".`
  }
  const lines: Array<string> = [
    `Web search results for "${query}" (provider: ${providerId}, ${items.length} result${items.length === 1 ? "" : "s"}):`
  ]
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!
    lines.push("")
    lines.push(`${i + 1}. **${item.title}**`)
    if (item.url) lines.push(`   ${item.url}`)
    if (item.snippet) lines.push(`   ${item.snippet}`)
  }
  const joined = lines.join("\n")
  if (joined.length <= MAX_WEBSEARCH_OUTPUT_CHARS) return joined
  return `${joined.slice(0, MAX_WEBSEARCH_OUTPUT_CHARS)}\n…[truncated]`
}

export function createWebSearchWorkspaceTool(
  options: CreateWebSearchToolOptions = {}
): WorkspaceTool {
  const providers = options.providers ?? createDefaultWebSearchProviders()
  const providerById = new Map<string, WebSearchProviderAdapter>(
    providers.map((p) => [p.id, p])
  )
  const preferredOrder = options.preferredOrder ?? DEFAULT_WEBSEARCH_PREFERRED_ORDER
  const attemptTimeoutMs = Math.max(
    25,
    Math.floor(options.attemptTimeoutMs ?? DEFAULT_WEBSEARCH_ATTEMPT_TIMEOUT_MS)
  )
  const totalBudgetMs = Math.max(
    attemptTimeoutMs,
    Math.floor(options.totalBudgetMs ?? DEFAULT_WEBSEARCH_TOTAL_BUDGET_MS)
  )
  const maxAttempts = Math.max(
    1,
    Math.floor(options.maxAttempts ?? DEFAULT_WEBSEARCH_MAX_ATTEMPTS)
  )
  const quotaCooldownMs = Math.max(
    100,
    Math.floor(options.quotaCooldownMs ?? DEFAULT_WEBSEARCH_QUOTA_COOLDOWN_MS)
  )
  const transientCooldownMs = Math.max(
    100,
    Math.floor(options.transientCooldownMs ?? DEFAULT_WEBSEARCH_TRANSIENT_COOLDOWN_MS)
  )
  const fetchImpl = options.fetchImpl ?? fetch
  const getNow = options.now ?? (() => Date.now())
  const cooldownUntilByProvider = new Map<string, number>()

  return {
    name: WEBSEARCH_TOOL_NAME,
    description:
      "Search the public web with automatic multi-provider failover, cooldown tracking, and bounded 15s total latency budget. Returns concise titles, URLs, and snippets.",
    origin: "builtin",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Web search query string."
        },
        max_results: {
          type: "number",
          description: "Optional max results to return (default 5, max 10)."
        },
        provider: {
          type: "string",
          description: "Optional preferred provider ID override (e.g. 'exa', 'tavily')."
        }
      },
      required: ["query"]
    },
    readOnly: true,
    concurrencySafe: true,
    destructive: false,
    isEnabled: () => true,
    isReadOnly: () => true,
    isConcurrencySafe: () => true,
    isDestructive: () => false,
    summarizeArgs: (raw) => {
      const decoded = Schema.decodeOption(WebSearchArgsJson)(raw.trim() || "{}")
      return Option.isSome(decoded) ? decoded.value.query.slice(0, 64) : ""
    },
    executeRaw: (rawArgs, context): Effect.Effect<WorkspaceToolOutput> =>
      Effect.tryPromise({
        try: async (): Promise<WorkspaceToolOutput> => {
          const decoded = Schema.decodeOption(WebSearchArgsJson)(rawArgs.trim() || "{}")
          if (Option.isNone(decoded)) {
            return {
              ok: false,
              preview: "invalid query",
              content: "Invalid `websearch` arguments. Expected `{ query: string, max_results?: number }`."
            }
          }
          const query = decoded.value.query.trim()
          const maxResults = Math.max(
            1,
            Math.min(10, Math.floor(decoded.value.max_results ?? decoded.value.numResults ?? 5))
          )
          const env = options.env ?? process.env
          const explicitProvider = decoded.value.provider?.trim()

          const ordered = explicitProvider
            ? providerById.has(explicitProvider)
              ? [explicitProvider]
              : []
            : orderWebSearchCandidates([...providerById.keys()], env, preferredOrder)

          if (ordered.length === 0) {
            return {
              ok: false,
              preview: "no providers",
              content: explicitProvider
                ? `Unknown websearch provider '${explicitProvider}'.`
                : "No websearch providers are configured."
            }
          }

          const startMs = getNow()
          for (const [id, until] of cooldownUntilByProvider.entries()) {
            if (until <= startMs) cooldownUntilByProvider.delete(id)
          }

          const healthy: Array<string> = []
          const cooling: Array<{ readonly id: string; readonly until: number }> = []
          for (const id of ordered) {
            const until = cooldownUntilByProvider.get(id)
            if (until === undefined || until <= startMs) {
              healthy.push(id)
            } else {
              cooling.push({ id, until })
            }
          }
          cooling.sort((a, b) => a.until - b.until)

          const candidates = [...healthy, ...cooling.map((c) => c.id)].slice(0, maxAttempts)
          const deadlineMs = startMs + totalBudgetMs
          const attemptErrors: Array<string> = []

          for (const candidateId of candidates) {
            const adapter = providerById.get(candidateId)
            if (!adapter) continue
            const nowMs = getNow()
            const remainingMs = deadlineMs - nowMs
            if (remainingMs < MIN_REMAINING_BUDGET_MS) {
              attemptErrors.push(`${candidateId}: total budget (${totalBudgetMs}ms) exhausted`)
              break
            }
            const timeoutMs = Math.min(attemptTimeoutMs, remainingMs)
            const envKey = WEBSEARCH_PROVIDER_ENV_KEYS[candidateId]
            const apiKey = envKey ? env[envKey]?.trim() || undefined : undefined

            try {
              const results = await runWithHardTimeout(
                timeoutMs,
                context.signal,
                (signal) => adapter.query({ query, maxResults, signal }, { apiKey, fetchImpl }),
                candidateId
              )
              cooldownUntilByProvider.delete(candidateId)
              const formatted = formatWebSearchResults(query, candidateId, results.slice(0, maxResults))
              return {
                ok: true,
                preview: `${results.length} results (${candidateId})`,
                content: formatted
              }
            } catch (err) {
              const failureNowMs = getNow()
              const classification = classifyWebSearchFailure(err, failureNowMs, {
                quotaCooldownMs,
                transientCooldownMs
              })
              cooldownUntilByProvider.set(candidateId, failureNowMs + classification.cooldownMs)
              attemptErrors.push(`${candidateId}: ${classification.reason}`)
            }
          }

          return {
            ok: false,
            preview: "search failed",
            content: `websearch failed across ${attemptErrors.length} provider attempt(s) (${attemptErrors.join("; ")})`
          }
        },
        catch: (err) => (err instanceof Error ? err.message : String(err))
      }).pipe(
        Effect.catch((msg) =>
          Effect.succeed({
            ok: false,
            preview: "search failed",
            content: `websearch failed: ${msg}`
          })
        )
      )
  }
}
