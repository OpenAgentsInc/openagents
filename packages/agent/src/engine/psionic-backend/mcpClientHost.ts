/**
 * Dynamic MCP client host for `PsionicRuntimeBackend` (`Wave 4B` / `#14810`).
 *
 * Implements `mcp.{list, connect, disconnect}` and `experimental.mcp.{add, remove}`
 * over remote Streamable HTTP JSON-RPC (`initialize` + `tools/list` + `tools/call`),
 * registering discovered MCP tools under `options: { namespace: server }` so
 * `DynamicToolRegistry` and `call_dynamic_tool` discover and invoke them natively.
 */
import { Tool } from "@opencode/plugin/effect"
import * as Effect from "effect/Effect"

export interface ManagedMcpClientEntry {
  readonly name: string
  readonly config: {
    readonly type: string
    readonly url?: string | undefined
    readonly command?: ReadonlyArray<string> | undefined
    readonly headers?: Readonly<Record<string, string>> | undefined
    readonly disabled?: boolean | undefined
  }
  status: "connected" | "disconnected" | { readonly type: "failed"; readonly error: string }
  tools: ReadonlyArray<Tool.Info>
}

export interface McpClientHost {
  readonly servers: Map<string, ManagedMcpClientEntry>
  readonly addServer: (
    name: string,
    config: ManagedMcpClientEntry["config"],
    onReloadTools: () => Effect.Effect<void>
  ) => Effect.Effect<void, Error>
  readonly removeServer: (
    name: string,
    onReloadTools: () => Effect.Effect<void>
  ) => Effect.Effect<void, Error>
  readonly connectServer: (
    name: string,
    onReloadTools: () => Effect.Effect<void>
  ) => Effect.Effect<void, Error>
  readonly disconnectServer: (
    name: string,
    onReloadTools: () => Effect.Effect<void>
  ) => Effect.Effect<void, Error>
  readonly listServerStatuses: () => ReadonlyArray<{
    readonly name: string
    readonly status: string | { readonly type: string; readonly error?: string }
  }>
  readonly listAllMcpTools: () => ReadonlyArray<Tool.Info>
  readonly closeAll: () => void
}

async function rpcPost(
  fetchImpl: typeof fetch,
  url: string,
  headers: Readonly<Record<string, string>> | undefined,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 5_000
): Promise<Record<string, unknown>> {
  const reqHeaders: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...(headers ?? {})
  }
  const resp = await fetchImpl(url, {
    method: "POST",
    headers: reqHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: `${method}-${Date.now()}`,
      method,
      params
    }),
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (!resp.ok) {
    throw new Error(`MCP HTTP ${resp.status} from ${url}`)
  }
  const raw = await resp.text()
  for (const line of raw.split("\n")) {
    const candidate = line.startsWith("data:") ? line.slice(5).trim() : line.trim()
    if (!candidate.startsWith("{")) continue
    const parsed = JSON.parse(candidate) as Record<string, unknown>
    if (parsed["error"]) {
      const errObj = parsed["error"] as Record<string, unknown>
      throw new Error(String(errObj["message"] ?? "MCP RPC error"))
    }
    if (parsed["result"] && typeof parsed["result"] === "object") {
      return parsed["result"] as Record<string, unknown>
    }
  }
  return {}
}

export function createMcpClientHost(fetchImpl: typeof fetch = globalThis.fetch): McpClientHost {
  const servers = new Map<string, ManagedMcpClientEntry>()

  const discoverRemoteTools = async (
    serverName: string,
    url: string,
    headers: Readonly<Record<string, string>> | undefined
  ): Promise<ReadonlyArray<Tool.Info>> => {
    await rpcPost(
      fetchImpl,
      url,
      headers,
      "initialize",
      {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "openagents-psionic-engine", version: "1.0.0" }
      },
      4_000
    ).catch(() => ({}))

    const listed = await rpcPost(fetchImpl, url, headers, "tools/list", {}, 4_000)
    const rawTools = Array.isArray(listed["tools"]) ? listed["tools"] : []
    const built: Array<Tool.Info> = []
    for (const item of rawTools) {
      if (typeof item !== "object" || item === null) continue
      const rec = item as Record<string, unknown>
      const toolName = typeof rec["name"] === "string" ? rec["name"].trim() : ""
      if (!toolName) continue
      const description = typeof rec["description"] === "string" ? rec["description"] : ""
      const inputSchema =
        typeof rec["inputSchema"] === "object" && rec["inputSchema"] !== null
          ? rec["inputSchema"]
          : { type: "object", properties: {}, additionalProperties: true }
      const permAction = `mcp.${serverName}.${toolName}`
      built.push({
        name: toolName,
        description,
        options: {
          namespace: serverName,
          permission: permAction
        },
        input: inputSchema as unknown as Tool.Info["input"],
        execute: (args: unknown) =>
          Effect.tryPromise({
            try: async () => {
              const callRes = await rpcPost(
                fetchImpl,
                url,
                headers,
                "tools/call",
                {
                  name: toolName,
                  arguments:
                    typeof args === "object" && args !== null
                      ? (args as Record<string, unknown>)
                      : {}
                },
                30_000
              )
              const rawContent = Array.isArray(callRes["content"]) ? callRes["content"] : []
              const texts = rawContent
                .map((c) =>
                  typeof c === "object" && c !== null && typeof (c as Record<string, unknown>)["text"] === "string"
                    ? String((c as Record<string, unknown>)["text"])
                    : ""
                )
                .filter((s) => s.length > 0)
              if (callRes["isError"] === true) {
                throw new Error(texts.join("\n") || `MCP tool ${serverName}.${toolName} failed`)
              }
              return {
                content: [
                  {
                    type: "text" as const,
                    text: texts.length > 0 ? texts.join("\n") : JSON.stringify(callRes)
                  }
                ]
              }
            },
            catch: (err) =>
              new Tool.Error({
                message: err instanceof Error ? err.message : String(err)
              })
          })
      })
    }
    return built
  }

  const connectEntry = (
    entry: ManagedMcpClientEntry,
    onReloadTools: () => Effect.Effect<void>
  ): Effect.Effect<void, Error> =>
    Effect.gen(function* () {
      if (entry.config.disabled === true) {
        entry.status = "disconnected"
        entry.tools = []
        yield* onReloadTools()
        return
      }
      if (entry.config.type === "remote" && entry.config.url) {
        const discovered = yield* Effect.tryPromise({
          try: () => discoverRemoteTools(entry.name, entry.config.url!, entry.config.headers),
          catch: (err) => (err instanceof Error ? err : new Error(String(err)))
        }).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Tool.Info>))
        entry.tools = discovered
        entry.status = "connected"
        yield* onReloadTools()
        return
      }
      entry.status = "connected"
      entry.tools = []
      yield* onReloadTools()
    })

  return {
    servers,
    addServer: (name, config, onReloadTools) =>
      Effect.gen(function* () {
        const clean = name.trim()
        if (!clean) return
        const entry: ManagedMcpClientEntry = {
          name: clean,
          config,
          status: "disconnected",
          tools: []
        }
        servers.set(clean, entry)
        yield* connectEntry(entry, onReloadTools)
      }),
    removeServer: (name, onReloadTools) =>
      Effect.gen(function* () {
        servers.delete(name.trim())
        yield* onReloadTools()
      }),
    connectServer: (name, onReloadTools) =>
      Effect.gen(function* () {
        const entry = servers.get(name.trim())
        if (!entry) {
          return yield* Effect.fail(new Error(`MCP server "${name}" not found.`))
        }
        yield* connectEntry(entry, onReloadTools)
      }),
    disconnectServer: (name, onReloadTools) =>
      Effect.gen(function* () {
        const entry = servers.get(name.trim())
        if (!entry) return
        entry.status = "disconnected"
        entry.tools = []
        yield* onReloadTools()
      }),
    listServerStatuses: () =>
      [...servers.values()].map((s) => ({
        name: s.name,
        status: s.status
      })),
    listAllMcpTools: () => [...servers.values()].flatMap((s) => s.tools),
    closeAll: () => {
      servers.clear()
    }
  }
}
