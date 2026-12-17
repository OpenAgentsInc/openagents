/**
 * Built-in `WebSearch` provider registry & `<configDir>/opencode.json` override reader
 * for `PsionicRuntimeBackend` (`Wave 4B` / `#14810`).
 */
import fs from "node:fs"
import path from "node:path"
import type { Plugin, WebSearch } from "@opencode/plugin/effect"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"

export type WebSearchEditorType = Parameters<
  Parameters<Plugin.Context["websearch"]["transform"]>[0]
>[0]
export type WebSearchDefinitionEntry = Parameters<WebSearchEditorType["add"]>[0]

export class DisabledWebSearchError extends Data.TaggedError("DisabledWebSearchError")<{
  readonly message: string
}> {}

export interface WebSearchHostState {
  readonly providers: Map<string, WebSearchDefinitionEntry>
  defaultProviderId: string | undefined
  disabled: boolean
}

const makeKeylessDuckDuckGoHtmlFallback = (
  id: string,
  name: string,
  fetchImpl: typeof fetch
): WebSearchDefinitionEntry => ({
  id,
  name,
  execute: (input: WebSearch.ProviderInput) =>
    Effect.tryPromise({
      try: async () => {
        const q = encodeURIComponent(input.query)
        if (id === "tavily" && process.env["TAVILY_API_KEY"]?.trim()) {
          const resp = await fetchImpl("https://api.tavily.com/search", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              api_key: process.env["TAVILY_API_KEY"]!.trim(),
              query: input.query,
              max_results: 5
            }),
            signal: AbortSignal.timeout(7_000)
          })
          if (!resp.ok) {
            throw { _tag: "WebSearch.Request", cause: { response: { status: resp.status, headers: {} } } }
          }
          const json = (await resp.json()) as { results?: Array<Record<string, unknown>> }
          return (json.results ?? []).map((r): WebSearch.Result => ({
            url: String(r["url"] ?? ""),
            title: String(r["title"] ?? ""),
            ...(typeof r["content"] === "string" ? { content: r["content"] } : {}),
            time: {}
          }))
        }
        if (id === "exa") {
          const headers: Record<string, string> = {
            "content-type": "application/json",
            accept: "application/json, text/event-stream"
          }
          if (process.env["EXA_API_KEY"]?.trim()) {
            headers["x-api-key"] = process.env["EXA_API_KEY"]!.trim()
          }
          const resp = await fetchImpl("https://mcp.exa.ai/mcp", {
            method: "POST",
            headers,
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: {
                name: "web_search_exa",
                arguments: { query: input.query, numResults: 5 }
              }
            }),
            signal: AbortSignal.timeout(7_000)
          })
          if (!resp.ok) {
            throw { _tag: "WebSearch.Request", cause: { response: { status: resp.status, headers: {} } } }
          }
          const text = await resp.text()
          const lines = text.split("\n")
          for (const line of lines) {
            const payload = line.startsWith("data:") ? line.slice(5).trim() : line.trim()
            if (!payload.startsWith("{")) continue
            const parsed = JSON.parse(payload) as Record<string, unknown>
            const resObj = parsed["result"] as Record<string, unknown> | undefined
            const contentArr = Array.isArray(resObj?.["content"]) ? resObj!["content"] : []
            const combined = contentArr
              .map((c) => (typeof (c as Record<string, unknown>)["text"] === "string" ? String((c as Record<string, unknown>)["text"]) : ""))
              .join("\n")
              .trim()
            if (combined.length > 0) {
              return [
                {
                  url: `https://exa.ai/search?q=${q}`,
                  title: `Search results for ${input.query}`,
                  content: combined,
                  time: {}
                }
              ]
            }
          }
        }
        const resp = await fetchImpl(`https://html.duckduckgo.com/html/?q=${q}`, {
          headers: { "user-agent": "OpenAgents/1.0" },
          signal: AbortSignal.timeout(7_000)
        })
        if (!resp.ok) {
          throw { _tag: "WebSearch.Request", cause: { response: { status: resp.status, headers: {} } } }
        }
        const html = await resp.text()
        const matches = [...html.matchAll(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
        return matches.slice(0, 5).map((m) => ({
          url: m[1] ?? "",
          title: (m[2] ?? "").replace(/<[^>]+>/g, "").trim(),
          time: {}
        }))
      },
      catch: (err) => err
    })
})

export function createWebSearchHostState(fetchImpl: typeof fetch = globalThis.fetch): WebSearchHostState {
  const providers = new Map<string, WebSearchDefinitionEntry>()
  for (const [id, name] of [
    ["exa", "Exa"],
    ["parallel", "Parallel"],
    ["tavily", "Tavily"],
    ["tinyfish", "TinyFish"],
    ["firecrawl", "Firecrawl"]
  ] as const) {
    providers.set(id, makeKeylessDuckDuckGoHtmlFallback(id, name, fetchImpl))
  }
  return {
    providers,
    defaultProviderId: undefined,
    disabled: false
  }
}

export function createWebSearchEditor(state: WebSearchHostState): WebSearchEditorType {
  return {
    list: () => [...state.providers.values()],
    get: (id: string) => state.providers.get(String(id)),
    add: (provider: WebSearchDefinitionEntry) => {
      state.providers.set(String(provider.id), provider)
    },
    update: (id: string, fn: (draft: WebSearchDefinitionEntry) => void) => {
      const existing = state.providers.get(String(id))
      if (existing) {
        const draft = { ...existing }
        fn(draft)
        state.providers.set(String(id), draft)
      }
    },
    remove: (id: string) => {
      state.providers.delete(String(id))
    },
    default: {
      get: () => state.defaultProviderId,
      set: (id: string | false) => {
        if (id === false) {
          state.disabled = true
          state.defaultProviderId = undefined
        } else {
          state.defaultProviderId = id ? String(id) : undefined
        }
      }
    }
  } as unknown as WebSearchEditorType
}

export function applyConfigWebSearchOverrides(configDir: string, state: WebSearchHostState): void {
  const cfgPath = path.join(configDir, "opencode.json")
  try {
    if (!fs.existsSync(cfgPath)) return
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Record<string, unknown>
    const ws = raw["websearch"]
    if (ws === false) {
      state.disabled = true
      state.defaultProviderId = undefined
      return
    }
    if (typeof ws === "object" && ws !== null && !Array.isArray(ws)) {
      const rec = ws as Record<string, unknown>
      if (rec["enabled"] === false) {
        state.disabled = true
        state.defaultProviderId = undefined
        return
      }
      if (typeof rec["provider"] === "string" && rec["provider"].trim().length > 0) {
        state.disabled = false
        state.defaultProviderId = rec["provider"].trim()
      }
    }
  } catch {
    // Ignore malformed user config file
  }
}

export function executeWebSearchQuery(
  state: WebSearchHostState,
  query: string,
  explicitProviderId?: string | undefined
): Effect.Effect<
  { readonly data: { readonly providerID: string; readonly results: ReadonlyArray<WebSearch.Result> } },
  Error
> {
  return Effect.gen(function* () {
    if (state.disabled) {
      return yield* Effect.fail(
        new DisabledWebSearchError({
          message: "Web search is disabled by opencode.json configuration."
        })
      )
    }
    const providerId =
      explicitProviderId?.trim() ||
      state.defaultProviderId ||
      (state.providers.has("openagents") ? "openagents" : [...state.providers.keys()][0])
    if (!providerId) {
      return yield* Effect.fail(new Error("No web search provider is registered."))
    }
    const provider = state.providers.get(providerId)
    if (!provider) {
      return yield* Effect.fail(new Error(`Web search provider "${providerId}" not found.`))
    }
    const results = yield* provider.execute({ query } as WebSearch.ProviderInput).pipe(
      Effect.mapError((err) => (err instanceof Error ? err : new Error(String((err as { message?: unknown })?.message ?? err)))),
      Effect.timeoutOrElse({
        duration: Duration.seconds(20),
        orElse: () => Effect.fail(new Error(`Web search provider "${providerId}" timed out.`))
      })
    )
    return {
      data: {
        providerID: providerId,
        results
      }
    }
  })
}
