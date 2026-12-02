import { Effect, Stream } from "effect"
import type { McpCacheStoreApi } from "./CacheStore.ts"

/**
 * Pure Effect client for MCP `2026-07-28` `subscriptions/listen` server-to-client
 * change notifications (`notifications/tools/list_changed`,
 * `notifications/resources/list_changed`, `notifications/prompts/list_changed`,
 * `notifications/resources/updated`) wired directly to `McpCacheStore` invalidation.
 */

export type McpSubscriptionEvent =
  | { readonly _tag: "ToolsListChanged"; readonly serverUrl: string }
  | { readonly _tag: "ResourcesListChanged"; readonly serverUrl: string }
  | { readonly _tag: "PromptsListChanged"; readonly serverUrl: string }
  | { readonly _tag: "ResourceUpdated"; readonly serverUrl: string; readonly uri: string }
  | { readonly _tag: "OtherNotification"; readonly serverUrl: string; readonly method: string; readonly params: unknown }

export interface SubscribeMcpOptions {
  readonly serverUrl: string
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly cacheStore?: McpCacheStoreApi | undefined
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export const parseMcpNotificationPayload = (
  serverUrl: string,
  rawJson: string
): McpSubscriptionEvent | null => {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>
    const method = typeof parsed["method"] === "string" ? parsed["method"] : ""
    if (method.length === 0) return null
    const params =
      parsed["params"] && typeof parsed["params"] === "object"
        ? (parsed["params"] as Record<string, unknown>)
        : {}

    switch (method) {
      case "notifications/tools/list_changed":
        return { _tag: "ToolsListChanged", serverUrl }
      case "notifications/resources/list_changed":
        return { _tag: "ResourcesListChanged", serverUrl }
      case "notifications/prompts/list_changed":
        return { _tag: "PromptsListChanged", serverUrl }
      case "notifications/resources/updated": {
        const uri = typeof params["uri"] === "string" ? params["uri"] : ""
        return uri.length > 0
          ? { _tag: "ResourceUpdated", serverUrl, uri }
          : { _tag: "ResourcesListChanged", serverUrl }
      }
      default:
        return { _tag: "OtherNotification", serverUrl, method, params }
    }
  } catch {
    return null
  }
}

/**
 * Applies MCP `2026-07-28` cache invalidation rules to `McpCacheStore` for an incoming
 * subscription event.
 */
export const applySubscriptionInvalidation = (
  cacheStore: McpCacheStoreApi,
  event: McpSubscriptionEvent
): Effect.Effect<number> => {
  switch (event._tag) {
    case "ToolsListChanged":
      return cacheStore.invalidateMethod(event.serverUrl, "tools/list")
    case "ResourcesListChanged":
      return cacheStore.invalidateMethod(event.serverUrl, "resources/list")
    case "PromptsListChanged":
      return cacheStore.invalidateMethod(event.serverUrl, "prompts/list")
    case "ResourceUpdated":
      return cacheStore.invalidateMethod(event.serverUrl, "resources/read")
    case "OtherNotification":
      return Effect.succeed(0)
  }
}

/**
 * Opens an MCP `2026-07-28` `subscriptions/listen` SSE stream against a remote server.
 * Gracefully terminates empty if the server does not support subscriptions (`404`/`405`/`-32601`).
 */
export const listenMcpSubscriptions = (
  options: SubscribeMcpOptions
): Stream.Stream<McpSubscriptionEvent, Error> =>
  Stream.unwrap(
    Effect.gen(function*() {
      const fetchFn = options.fetchImpl ?? fetch
      const ctrl = new AbortController()
      const onParentAbort = () => ctrl.abort(options.signal?.reason)
      if (options.signal) {
        if (options.signal.aborted) ctrl.abort(options.signal.reason)
        else options.signal.addEventListener("abort", onParentAbort, { once: true })
      }

      const res = yield* Effect.tryPromise({
        try: () =>
          fetchFn(options.serverUrl, {
            method: "POST",
            headers: {
              accept: "text/event-stream, application/json",
              "content-type": "application/json",
              "mcp-protocol-version": "2026-07-28",
              "mcp-method": "subscriptions/listen",
              ...(options.headers ?? {})
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: `sub_${Date.now()}`,
              method: "subscriptions/listen",
              params: {
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                  "io.modelcontextprotocol/clientCapabilities": {},
                  "io.modelcontextprotocol/clientInfo": {
                    name: "openagents-mcp-gateway",
                    version: "2.0.0"
                  }
                }
              }
            }),
            signal: ctrl.signal
          }),
        catch: (err) => (err instanceof Error ? err : new Error(String(err)))
      })

      // Stateless servers that advertise listChanged: false return 404/405/JSON-RPC -32601 -> finish cleanly
      if (res.status === 404 || res.status === 405 || !res.ok || !res.body) {
        return Stream.empty
      }
      const contentType = (res.headers.get("content-type") ?? "").toLowerCase()
      if (!contentType.includes("text/event-stream")) {
        return Stream.empty
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""

      const pullBatch = Effect.tryPromise({
        try: async (): Promise<ReadonlyArray<McpSubscriptionEvent> | null> => {
          while (true) {
            const { done, value } = await reader.read()
            if (done) return null
            buffer += decoder.decode(value, { stream: true })
            const events: Array<McpSubscriptionEvent> = []
            let sepIdx: number
            while ((sepIdx = buffer.indexOf("\n\n")) !== -1) {
              const block = buffer.slice(0, sepIdx)
              buffer = buffer.slice(sepIdx + 2)
              const dataLines = block
                .split("\n")
                .map((l) => l.replace(/\r$/, ""))
                .filter((l) => l.startsWith("data:"))
                .map((l) => l.slice(5).trimStart())
              if (dataLines.length === 0) continue
              const ev = parseMcpNotificationPayload(options.serverUrl, dataLines.join("\n"))
              if (ev) events.push(ev)
            }
            if (events.length > 0) return events
          }
        },
        catch: (err) => (err instanceof Error ? err : new Error(String(err)))
      })

      return Stream.unfold(undefined, () =>
        pullBatch.pipe(
          Effect.map((batch) => (batch === null ? undefined : ([batch, undefined] as const)))
        )
      ).pipe(
        Stream.flatMap((batch) => Stream.fromIterable(batch)),
        Stream.tap((ev) =>
          options.cacheStore ? applySubscriptionInvalidation(options.cacheStore, ev) : Effect.void
        ),
        Stream.ensuring(
          Effect.sync(() => {
            if (options.signal) options.signal.removeEventListener("abort", onParentAbort)
            void reader.cancel().catch(() => undefined)
          })
        )
      )
    })
  )
