/**
 * Plugin registries, `Plugin.Context` builder, permission evaluator, WebSearch host,
 * remote Streamable-HTTP MCP tool adapter, and V4A patch helper for `DesktopCloudAndDelegatesLayer` (`#14899`).
 */
import fs from "node:fs"
import path from "node:path"
import {
  Agent,
  Model,
  Permission as PermissionSchema,
  Tool,
  type Plugin,
  type Provider,
  type WebSearch
} from "../../engine/pluginContract.ts"
import * as Data from "effect/Data"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Scope from "effect/Scope"
import type * as Stream from "effect/Stream"
import {
  desktopHostError,
  toDesktopHostError,
  type BackendBusEvent,
  type PendingPermissionSlot,
  type PsionicRuntimeBackend
} from "./desktopPluginTypes.ts"

export type ProviderEditorType = Parameters<
  Parameters<Plugin.Context["provider"]["transform"]>[0]
>[0]
export type ModelEditorType = Parameters<Parameters<Plugin.Context["model"]["transform"]>[0]>[0]
export type AgentEditorType = Parameters<Parameters<Plugin.Context["agent"]["transform"]>[0]>[0]
export type ToolEditorType = Parameters<Parameters<Plugin.Context["tool"]["transform"]>[0]>[0]
export type PermissionEvaluateEvent = Parameters<
  Parameters<Plugin.Context["permission"]["hook"]>[1]
>[0]
export type ShellBeforeCreateEvent = Parameters<Parameters<Plugin.Context["shell"]["hook"]>[1]>[0]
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

export interface StoredProviderEntry {
  readonly info: Provider.Info
  readonly models: ReadonlyArray<Model.Info>
}

export interface RegisteredSessionHook {
  readonly providerID?: string | undefined
  readonly fn: (event: Record<string, unknown>) => Effect.Effect<void, unknown>
}

export interface PluginHostRegistries {
  readonly providers: Map<string, StoredProviderEntry>
  defaultModelRef: { providerID: string; id: string }
  readonly agents: Map<string, Agent.Info>
  defaultAgentId: string
  readonly toolTransforms: Array<(editor: ToolEditorType) => void | Effect.Effect<void, unknown>>
  readonly tools: Map<string, Tool.Info>
  readonly namespaces: Map<
    string,
    { readonly name: string; readonly description?: string | undefined }
  >
  readonly toolHooksBefore: Array<
    (event: Record<string, unknown>) => Effect.Effect<void, Tool.Error>
  >
  readonly toolHooksAfter: Array<
    (event: Record<string, unknown>) => Effect.Effect<void, Tool.Error>
  >
  readonly permissionHooks: Array<(event: PermissionEvaluateEvent) => Effect.Effect<void, unknown>>
  readonly savedPermissions: Map<
    string,
    { readonly id: string; readonly action: string; readonly resource: string }
  >
  readonly shellHooksBefore: Array<(inv: ShellBeforeCreateEvent) => Effect.Effect<void, unknown>>
  readonly sessionHooks: Map<string, Array<RegisteredSessionHook>>
  readonly storage: Map<string, unknown>
  readonly websearch: WebSearchHostState
  readonly mcpHost: McpClientHost
  readonly activePlugins: Array<{
    readonly id: string
    readonly state: { readonly status: "active" | "failed" }
  }>
}

export interface PluginHostBridge {
  readonly cwd: string
  readonly configDir: string
  readonly registries: PluginHostRegistries
  readonly builtInTools: () => ReadonlyArray<Tool.Info>
  readonly getBackend: () => PsionicRuntimeBackend
  readonly getSessionAgent: (sessionID: string) => string
  readonly emitEvent: (ev: BackendBusEvent) => void
  readonly subscribeEvents: (types?: ReadonlyArray<string>) => Stream.Stream<BackendBusEvent>
  readonly pendingPermissions: Map<string, PendingPermissionSlot>
}

export function toolKeyOf(tool: Tool.Info): string {
  const ns = tool.options?.namespace?.trim() ?? ""
  return ns.length > 0
    ? `${ns.replaceAll(".", "_")}_${tool.name.replace(/[^a-zA-Z0-9_-]/g, "_")}`
    : tool.name
}

export function wildcardMatches(pattern: string, value: string): boolean {
  if (pattern === "*" || pattern === value) return true
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")
  return new RegExp(`^${escaped}$`).test(value)
}

const makeSeedAgent = (
  id: string,
  name: string,
  mode: "primary" | "subagent" | "all",
  defaultEffect: "allow" | "ask" | "deny" = "allow"
): Agent.Info =>
  ({
    id: Agent.ID.make(id),
    name: Agent.Name.make(name),
    description: `${name} agent`,
    mode,
    system: "",
    permissions: [{ action: "*", resource: "*", effect: defaultEffect }]
  }) as unknown as Agent.Info

export function createPluginHostRegistries(opts: {
  readonly defaultModel?: string | undefined
  readonly websearch: WebSearchHostState
  readonly mcpHost: McpClientHost
}): PluginHostRegistries {
  const slash = (opts.defaultModel ?? "openagents/gemini-4-neon").indexOf("/")
  const defaultModelRef =
    slash > 0
      ? { providerID: opts.defaultModel!.slice(0, slash), id: opts.defaultModel!.slice(slash + 1) }
      : { providerID: "openagents", id: opts.defaultModel || "gemini-4-neon" }

  const agents = new Map<string, Agent.Info>()
  for (const [id, name, mode] of [
    ["build", "Build", "primary"],
    ["general", "General", "all"],
    ["plan", "Plan", "primary"],
    ["explore", "Explore", "subagent"],
    ["past_chat", "Past Chat Explorer", "subagent"],
    ["verify", "Clean-Room Verifier", "subagent"],
    ["worker", "Implementation Worker", "subagent"],
    ["coordinator", "Coordinator", "all"],
    ["title", "Title", "subagent"],
    ["compaction", "Compaction", "subagent"],
    ["summary", "Summary", "subagent"]
  ] as const) {
    agents.set(id, makeSeedAgent(id, name, mode, "allow"))
  }

  return {
    providers: new Map(),
    defaultModelRef,
    agents,
    defaultAgentId: "build",
    toolTransforms: [],
    tools: new Map(),
    namespaces: new Map(),
    toolHooksBefore: [],
    toolHooksAfter: [],
    permissionHooks: [],
    savedPermissions: new Map(),
    shellHooksBefore: [],
    sessionHooks: new Map(),
    storage: new Map(),
    websearch: opts.websearch,
    mcpHost: opts.mcpHost,
    activePlugins: []
  }
}

export function createProviderEditor(reg: PluginHostRegistries): ProviderEditorType {
  return {
    list: () =>
      [...reg.providers.values()].map((e) => ({
        provider: e.info,
        models: new Map(e.models.map((m) => [String(m.id), m]))
      })),
    get: (id: string) => {
      const e = reg.providers.get(String(id))
      return e
        ? { provider: e.info, models: new Map(e.models.map((m) => [String(m.id), m])) }
        : undefined
    },
    add: (entry: { info: Provider.Info; models?: ReadonlyArray<Model.Info> | undefined }) => {
      reg.providers.set(String(entry.info.id), {
        info: entry.info,
        models: [...(entry.models ?? [])]
      })
    },
    update: (id: string, fn: (draft: Provider.Info) => void) => {
      const existing = reg.providers.get(String(id))
      if (existing) {
        const draft = { ...existing.info }
        fn(draft)
        reg.providers.set(String(id), { ...existing, info: draft })
      }
    },
    remove: (id: string) => {
      reg.providers.delete(String(id))
    },
    models: {
      list: (providerID: string) => reg.providers.get(String(providerID))?.models ?? [],
      get: (providerID: string, modelID: string) =>
        reg.providers
          .get(String(providerID))
          ?.models.find((m: Model.Info) => String(m.id) === String(modelID)),
      set: (providerID: string, models: ReadonlyArray<Model.Info>) => {
        const p = reg.providers.get(String(providerID))
        if (p) reg.providers.set(String(providerID), { ...p, models: [...models] })
      },
      add: (providerID: string, model: Model.Info) => {
        const p = reg.providers.get(String(providerID))
        if (p) {
          reg.providers.set(String(providerID), {
            ...p,
            models: [
              ...p.models.filter((m: Model.Info) => String(m.id) !== String(model.id)),
              model
            ]
          })
        }
      },
      update: (providerID: string, modelID: string, fn: (draft: Model.Info) => void) => {
        const p = reg.providers.get(String(providerID))
        if (p) {
          reg.providers.set(String(providerID), {
            ...p,
            models: p.models.map((m: Model.Info) => {
              if (String(m.id) !== String(modelID)) return m
              const draft = { ...m }
              fn(draft)
              return draft
            })
          })
        }
      },
      remove: (providerID: string, modelID: string) => {
        const p = reg.providers.get(String(providerID))
        if (p) {
          reg.providers.set(String(providerID), {
            ...p,
            models: p.models.filter((m: Model.Info) => String(m.id) !== String(modelID))
          })
        }
      }
    }
  } as unknown as ProviderEditorType
}

export function createModelEditor(reg: PluginHostRegistries): ModelEditorType {
  const allModels = (): Array<Model.Info> => [...reg.providers.values()].flatMap((p) => p.models)
  return {
    list: () => allModels(),
    get: (providerID: unknown, modelID?: unknown) => {
      if (typeof providerID === "object" && providerID !== null && "providerID" in providerID) {
        const ref = providerID as { providerID: string; id: string }
        return reg.providers
          .get(String(ref.providerID))
          ?.models.find((m: Model.Info) => String(m.id) === String(ref.id))
      }
      return reg.providers
        .get(String(providerID))
        ?.models.find((m: Model.Info) => String(m.id) === String(modelID))
    },
    default: {
      get: () =>
        Model.Ref.make({
          providerID: reg.defaultModelRef.providerID as Provider.ID,
          id: Model.ID.make(reg.defaultModelRef.id)
        }),
      set: (providerID: unknown, modelID?: unknown) => {
        if (typeof providerID === "object" && providerID !== null && "providerID" in providerID) {
          const ref = providerID as { providerID: string; id: string }
          reg.defaultModelRef = { providerID: String(ref.providerID), id: String(ref.id) }
        } else if (typeof providerID === "string" && typeof modelID === "string") {
          reg.defaultModelRef = { providerID, id: modelID }
        }
      }
    }
  } as unknown as ModelEditorType
}

export function createAgentEditor(reg: PluginHostRegistries): AgentEditorType {
  return {
    list: () => [...reg.agents.values()],
    get: (id: string) => reg.agents.get(String(id)),
    default: () => reg.agents.get(reg.defaultAgentId) ?? [...reg.agents.values()][0]!,
    add: (agent: Agent.Info) => {
      reg.agents.set(String(agent.id), agent)
    },
    update: (id: string, fn: (draft: Agent.Info) => void) => {
      const key = String(id)
      const cur = reg.agents.get(key) ?? makeSeedAgent(key, key, "all", "allow")
      const draft = { ...cur, permissions: [...(cur.permissions ?? [])] }
      fn(draft)
      reg.agents.set(key, draft)
    },
    remove: (id: string) => {
      reg.agents.delete(String(id))
    }
  } as unknown as AgentEditorType
}

export function createToolEditor(reg: PluginHostRegistries): ToolEditorType {
  return {
    list: () => [...reg.tools.entries()].map(([id, t]) => ({ ...t, id })),
    get: (name: string) => {
      const found = reg.tools.get(name)
      return found ? { ...found, id: name } : undefined
    },
    add: (tool: Tool.Info) => {
      reg.tools.set(toolKeyOf(tool), tool)
    },
    update: (name: string, fn: (tool: Tool.Info) => void) => {
      const existing = reg.tools.get(name)
      if (existing) {
        const draft = { ...existing }
        fn(draft)
        reg.tools.set(name, draft)
      }
    },
    remove: (name: string) => {
      reg.tools.delete(name)
    },
    namespace: (ns: { readonly name: string; readonly description?: string | undefined }) => {
      reg.namespaces.set(ns.name, ns)
    }
  } as unknown as ToolEditorType
}

export function rebuildToolRegistryEffect(
  reg: PluginHostRegistries,
  builtInTools: ReadonlyArray<Tool.Info>
): Effect.Effect<void> {
  return Effect.gen(function* () {
    reg.tools.clear()
    for (const t of builtInTools) {
      reg.tools.set(toolKeyOf(t), t)
    }
    for (const mcpTool of reg.mcpHost.listAllMcpTools()) {
      reg.tools.set(toolKeyOf(mcpTool), mcpTool)
    }
    const editor = createToolEditor(reg)
    for (const transform of reg.toolTransforms) {
      const maybeEff = transform(editor)
      if (Effect.isEffect(maybeEff)) {
        yield* (maybeEff as Effect.Effect<void, unknown>).pipe(
          Effect.orElseSucceed(() => undefined)
        )
      }
    }
  })
}

export function createWebSearchHostState(
  fetchImpl: typeof fetch = globalThis.fetch
): WebSearchHostState {
  const makeFallback = (id: string, name: string): WebSearchDefinitionEntry => ({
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
              throw {
                _tag: "WebSearch.Request",
                cause: { response: { status: resp.status, headers: {} } }
              }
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
            if (process.env["EXA_API_KEY"]?.trim())
              headers["x-api-key"] = process.env["EXA_API_KEY"]!.trim()
            const resp = await fetchImpl("https://mcp.exa.ai/mcp", {
              method: "POST",
              headers,
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: { name: "web_search_exa", arguments: { query: input.query, numResults: 5 } }
              }),
              signal: AbortSignal.timeout(7_000)
            })
            if (!resp.ok) {
              throw {
                _tag: "WebSearch.Request",
                cause: { response: { status: resp.status, headers: {} } }
              }
            }
            const text = await resp.text()
            for (const line of text.split("\n")) {
              const payload = line.startsWith("data:") ? line.slice(5).trim() : line.trim()
              if (!payload.startsWith("{")) continue
              const parsed = JSON.parse(payload) as Record<string, unknown>
              const resObj = parsed["result"] as Record<string, unknown> | undefined
              const contentArr = Array.isArray(resObj?.["content"]) ? resObj!["content"] : []
              const combined = contentArr
                .map((c) =>
                  typeof (c as Record<string, unknown>)["text"] === "string"
                    ? String((c as Record<string, unknown>)["text"])
                    : ""
                )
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
            throw {
              _tag: "WebSearch.Request",
              cause: { response: { status: resp.status, headers: {} } }
            }
          }
          const html = await resp.text()
          const matches = [
            ...html.matchAll(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)
          ]
          return matches.slice(0, 5).map((m) => ({
            url: m[1] ?? "",
            title: (m[2] ?? "").replace(/<[^>]+>/g, "").trim(),
            time: {}
          }))
        },
        catch: (err): WebSearch.Request =>
          typeof err === "object" &&
          err !== null &&
          (err as { _tag?: unknown })._tag === "WebSearch.Request"
            ? (err as WebSearch.Request)
            : { _tag: "WebSearch.Request", cause: err }
      })
  })
  const providers = new Map<string, WebSearchDefinitionEntry>()
  for (const [id, name] of [
    ["exa", "Exa"],
    ["parallel", "Parallel"],
    ["tavily", "Tavily"],
    ["tinyfish", "TinyFish"],
    ["firecrawl", "Firecrawl"]
  ] as const) {
    providers.set(id, makeFallback(id, name))
  }
  return { providers, defaultProviderId: undefined, disabled: false }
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
    // Ignore malformed user config
  }
}

export function executeWebSearchQuery(
  state: WebSearchHostState,
  query: string,
  explicitProviderId?: string | undefined
): Effect.Effect<
  {
    readonly data: {
      readonly providerID: string
      readonly results: ReadonlyArray<WebSearch.Result>
    }
  },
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
    if (!providerId)
      return yield* Effect.fail(desktopHostError("No web search provider is registered."))
    const provider = state.providers.get(providerId)
    if (!provider)
      return yield* Effect.fail(desktopHostError(`Web search provider "${providerId}" not found.`))
    const results = yield* provider.execute({ query } as WebSearch.ProviderInput).pipe(
      Effect.mapError(toDesktopHostError),
      Effect.timeoutOrElse({
        duration: Duration.seconds(20),
        orElse: () =>
          Effect.fail(desktopHostError(`Web search provider "${providerId}" timed out.`))
      })
    )
    return { data: { providerID: providerId, results } }
  })
}

function mcpRpcPostEffect(
  fetchImpl: typeof fetch,
  url: string,
  headers: Readonly<Record<string, string>> | undefined,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 5_000
): Effect.Effect<Record<string, unknown>, Error> {
  return Effect.tryPromise({
    try: async () => {
      const resp = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(headers ?? {})
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: `${method}-${Date.now()}`, method, params }),
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (!resp.ok) throw desktopHostError(`MCP HTTP ${resp.status} from ${url}`)
      const raw = await resp.text()
      for (const line of raw.split("\n")) {
        const candidate = line.startsWith("data:") ? line.slice(5).trim() : line.trim()
        if (!candidate.startsWith("{")) continue
        const parsed = JSON.parse(candidate) as Record<string, unknown>
        if (parsed["error"]) {
          const errObj = parsed["error"] as Record<string, unknown>
          throw desktopHostError(String(errObj["message"] ?? "MCP RPC error"))
        }
        if (parsed["result"] && typeof parsed["result"] === "object") {
          return parsed["result"] as Record<string, unknown>
        }
      }
      return {}
    },
    catch: toDesktopHostError
  })
}

export function createMcpClientHost(fetchImpl: typeof fetch = globalThis.fetch): McpClientHost {
  const servers = new Map<string, ManagedMcpClientEntry>()

  const discoverRemoteToolsEffect = (
    serverName: string,
    url: string,
    headers: Readonly<Record<string, string>> | undefined
  ): Effect.Effect<ReadonlyArray<Tool.Info>> =>
    Effect.gen(function* () {
      yield* mcpRpcPostEffect(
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
      ).pipe(Effect.ignore)
      const listed = yield* mcpRpcPostEffect(fetchImpl, url, headers, "tools/list", {}, 4_000).pipe(
        Effect.orElseSucceed(() => ({}) as Record<string, unknown>)
      )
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
        built.push({
          name: toolName,
          description,
          options: { namespace: serverName, permission: `mcp.${serverName}.${toolName}` },
          input: inputSchema as unknown as Tool.Info["input"],
          execute: (args: unknown) =>
            mcpRpcPostEffect(
              fetchImpl,
              url,
              headers,
              "tools/call",
              {
                name: toolName,
                arguments:
                  typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {}
              },
              30_000
            ).pipe(
              Effect.flatMap((callRes) => {
                const rawContent = Array.isArray(callRes["content"]) ? callRes["content"] : []
                const texts = rawContent
                  .map((c) =>
                    typeof c === "object" &&
                    c !== null &&
                    typeof (c as Record<string, unknown>)["text"] === "string"
                      ? String((c as Record<string, unknown>)["text"])
                      : ""
                  )
                  .filter((s) => s.length > 0)
                if (callRes["isError"] === true) {
                  return Effect.fail(
                    new Tool.Error({
                      message: texts.join("\n") || `MCP tool ${serverName}.${toolName} failed`
                    })
                  )
                }
                return Effect.succeed({
                  content: [
                    {
                      type: "text" as const,
                      text: texts.length > 0 ? texts.join("\n") : JSON.stringify(callRes)
                    }
                  ]
                })
              }),
              Effect.mapError((err) =>
                err instanceof Tool.Error ? err : new Tool.Error({ message: err.message })
              )
            )
        })
      }
      return built
    })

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
        entry.tools = yield* discoverRemoteToolsEffect(
          entry.name,
          entry.config.url,
          entry.config.headers
        )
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
        if (!entry) return yield* Effect.fail(desktopHostError(`MCP server "${name}" not found.`))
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
      [...servers.values()].map((s) => ({ name: s.name, status: s.status })),
    listAllMcpTools: () => [...servers.values()].flatMap((s) => s.tools),
    closeAll: () => {
      servers.clear()
    }
  }
}

export function evaluateAndAssertPermissionEffect(
  bridge: PluginHostBridge,
  input: {
    readonly sessionID: string
    readonly action: string
    readonly resources: ReadonlyArray<string>
    readonly save?: ReadonlyArray<string> | undefined
    readonly metadata?: Readonly<Record<string, unknown>> | undefined
    readonly forceAsk?: boolean | undefined
  }
): Effect.Effect<void, Error> {
  return Effect.gen(function* () {
    const { registries } = bridge
    const resources = input.resources.length > 0 ? input.resources : ["*"]
    const savedHit =
      !input.forceAsk &&
      [...registries.savedPermissions.values()].some(
        (s) =>
          wildcardMatches(s.action, input.action) &&
          resources.every((r) => wildcardMatches(s.resource, r))
      )
    const agentId = bridge.getSessionAgent(input.sessionID)
    const agentInfo =
      registries.agents.get(agentId) ?? registries.agents.get(registries.defaultAgentId)
    let effect: "allow" | "ask" | "deny" = input.forceAsk ? "ask" : savedHit ? "allow" : "allow"
    if (!input.forceAsk && !savedHit && agentInfo && Array.isArray(agentInfo.permissions)) {
      for (const rule of agentInfo.permissions) {
        if (
          wildcardMatches(String(rule.action), input.action) &&
          resources.some((r) => wildcardMatches(String(rule.resource), r))
        ) {
          effect = rule.effect
        }
      }
    }
    const evaluation = {
      sessionID: input.sessionID,
      action: input.action,
      resources: [...resources],
      effect,
      message: "",
      metadata: input.metadata ?? {}
    } as unknown as PermissionEvaluateEvent

    for (const hook of registries.permissionHooks) {
      yield* hook(evaluation).pipe(Effect.orElseSucceed(() => undefined))
    }

    const rawFinalEffect = (evaluation as unknown as { effect: "allow" | "ask" | "deny" }).effect
    const finalEffect: "allow" | "ask" | "deny" = input.forceAsk
      ? rawFinalEffect === "deny"
        ? "deny"
        : "ask"
      : rawFinalEffect
    const finalMsg = (evaluation as unknown as { message?: string }).message ?? ""
    if (finalEffect === "allow") return
    if (finalEffect === "deny") {
      return yield* Effect.fail(
        desktopHostError(finalMsg || `Permission denied for action "${input.action}".`)
      )
    }

    const reqId = String(PermissionSchema.ID.create())
    const deferred = yield* Deferred.make<{
      readonly decision: "once" | "always" | "reject"
      readonly message?: string | undefined
    }>()
    bridge.pendingPermissions.set(reqId, {
      id: reqId,
      sessionID: input.sessionID,
      action: input.action,
      resources,
      save: input.save ?? resources,
      message: finalMsg || `${input.action}: ${resources.join(", ")}`,
      deferred
    })
    bridge.emitEvent({
      type: "permission.asked",
      data: {
        id: reqId,
        sessionID: input.sessionID,
        action: input.action,
        resources,
        message: finalMsg || `${input.action}: ${resources.join(", ")}`
      }
    })
    const reply = yield* Deferred.await(deferred)
    if (reply.decision === "reject") {
      return yield* Effect.fail(
        desktopHostError(reply.message?.trim() || `User rejected permission for "${input.action}".`)
      )
    }
  })
}

export function buildPluginContext(bridge: PluginHostBridge): Plugin.Context {
  const { registries } = bridge
  const ctx = {
    cwd: bridge.cwd,
    location: { directory: bridge.cwd },
    provider: {
      transform: (fn: (editor: ProviderEditorType) => void | Effect.Effect<void, unknown>) =>
        Effect.gen(function* () {
          const res = fn(createProviderEditor(registries))
          if (Effect.isEffect(res))
            yield* (res as Effect.Effect<void, unknown>).pipe(Effect.orElseSucceed(() => undefined))
        }),
      list: () => Effect.sync(() => [...registries.providers.values()].map((p) => p.info))
    },
    model: {
      transform: (fn: (editor: ModelEditorType) => void | Effect.Effect<void, unknown>) =>
        Effect.gen(function* () {
          const res = fn(createModelEditor(registries))
          if (Effect.isEffect(res))
            yield* (res as Effect.Effect<void, unknown>).pipe(Effect.orElseSucceed(() => undefined))
        }),
      list: () => Effect.sync(() => [...registries.providers.values()].flatMap((p) => p.models))
    },
    agent: {
      transform: (fn: (editor: AgentEditorType) => void | Effect.Effect<void, unknown>) =>
        Effect.gen(function* () {
          const res = fn(createAgentEditor(registries))
          if (Effect.isEffect(res))
            yield* (res as Effect.Effect<void, unknown>).pipe(Effect.orElseSucceed(() => undefined))
        }),
      list: () => Effect.sync(() => [...registries.agents.values()])
    },
    tool: {
      transform: (fn: (editor: ToolEditorType) => void | Effect.Effect<void, unknown>) =>
        Effect.gen(function* () {
          registries.toolTransforms.push(fn)
          const res = fn(createToolEditor(registries))
          if (Effect.isEffect(res))
            yield* (res as Effect.Effect<void, unknown>).pipe(Effect.orElseSucceed(() => undefined))
        }),
      list: () =>
        Effect.sync(() => [...registries.tools.entries()].map(([id, t]) => ({ ...t, id }))),
      reload: () => rebuildToolRegistryEffect(registries, bridge.builtInTools()),
      hook: (stage: "execute.before" | "execute.after", fn: any) =>
        Effect.sync(() => {
          if (stage === "execute.before") registries.toolHooksBefore.push(fn)
          else registries.toolHooksAfter.push(fn)
        })
    },
    permission: {
      hook: (_stage: "evaluate", fn: any) =>
        Effect.sync(() => {
          registries.permissionHooks.push(fn)
        }),
      assert: (input: {
        readonly sessionID: string
        readonly action: string
        readonly resources: ReadonlyArray<string>
        readonly save?: ReadonlyArray<string> | undefined
        readonly metadata?: Readonly<Record<string, unknown>> | undefined
      }) =>
        evaluateAndAssertPermissionEffect(bridge, input).pipe(
          Effect.mapError((e) => ({ _tag: "Permission.Denied", message: e.message }))
        )
    },
    shell: {
      hook: (_stage: "create.before", fn: any) =>
        Effect.sync(() => {
          registries.shellHooksBefore.push(fn)
        })
    },
    websearch: {
      transform: (fn: (editor: WebSearchEditorType) => void | Effect.Effect<void, unknown>) =>
        Effect.gen(function* () {
          const res = fn(createWebSearchEditor(registries.websearch))
          if (Effect.isEffect(res))
            yield* (res as Effect.Effect<void, unknown>).pipe(Effect.orElseSucceed(() => undefined))
        }),
      providers: () => Effect.sync(() => ({ data: [...registries.websearch.providers.values()] })),
      query: (input: { readonly query: string; readonly providerID?: string | undefined }) =>
        executeWebSearchQuery(
          registries.websearch,
          input.query,
          input.providerID ? String(input.providerID) : undefined
        )
    },
    session: {
      hook: (
        stage: string,
        fn: (event: Record<string, unknown>) => Effect.Effect<void, unknown>,
        filter?: { readonly providerID?: string | undefined }
      ) =>
        Effect.sync(() => {
          let list = registries.sessionHooks.get(stage)
          if (!list) {
            list = []
            registries.sessionHooks.set(stage, list)
          }
          list.push({ providerID: filter?.providerID, fn })
        }),
      get: (inp: { readonly sessionID: string }) => bridge.getBackend().sessions.get(inp),
      list: (inp?: Record<string, unknown>) => bridge.getBackend().sessions.list(inp as any),
      create: (inp: Record<string, unknown>) => bridge.getBackend().sessions.create(inp as any),
      context: (inp: { readonly sessionID: string }) => bridge.getBackend().sessions.context(inp),
      synthetic: (inp: {
        readonly sessionID: string
        readonly text: string
        readonly resume?: boolean | undefined
      }) => bridge.getBackend().sessions.synthetic(inp),
      prompt: (inp: Record<string, unknown>) => bridge.getBackend().sessions.prompt(inp as any),
      switchAgent: (inp: { readonly sessionID: string; readonly agent: string }) =>
        bridge.getBackend().sessions.switchAgent(inp),
      switchModel: (inp: {
        readonly sessionID: string
        readonly model: { readonly providerID: string; readonly id: string }
      }) => bridge.getBackend().sessions.switchModel(inp),
      compact: (inp: { readonly sessionID: string }) => bridge.getBackend().sessions.compact(inp),
      interrupt: (inp: { readonly sessionID: string; readonly resume?: boolean | undefined }) =>
        bridge.getBackend().sessions.interrupt(inp),
      wait: (inp: { readonly sessionID: string }) => bridge.getBackend().sessions.wait(inp)
    },
    event: {
      subscribe: (inp?: { readonly types?: ReadonlyArray<string> | undefined }) =>
        bridge.subscribeEvents(inp?.types)
    },
    storage: {
      get: (key: string) => Effect.sync(() => registries.storage.get(key)),
      set: (key: string, val: unknown) =>
        Effect.sync(() => {
          registries.storage.set(key, val)
        }),
      remove: (key: string) =>
        Effect.sync(() => {
          registries.storage.delete(key)
        }),
      scan: (prefix?: string) =>
        Effect.sync(() => {
          const out: Array<{ readonly key: string; readonly value: unknown }> = []
          for (const [k, v] of registries.storage.entries()) {
            if (!prefix || k.startsWith(prefix)) out.push({ key: k, value: v })
          }
          return out
        })
    }
  }
  return ctx as unknown as Plugin.Context
}

export function initializePluginsInScope(
  bridge: PluginHostBridge,
  plugins: ReadonlyArray<Plugin.Plugin>,
  scope: Scope.Scope
): Effect.Effect<void> {
  return Effect.gen(function* () {
    const { registries } = bridge
    yield* rebuildToolRegistryEffect(registries, bridge.builtInTools())
    const pluginCtx = buildPluginContext(bridge)
    for (const plugin of plugins) {
      const pRec = plugin as unknown as {
        readonly id?: string
        readonly effect?: (ctx: Plugin.Context) => Effect.Effect<void, unknown, Scope.Scope>
      }
      const pid = pRec.id ?? `plugin_${registries.activePlugins.length + 1}`
      if (typeof pRec.effect === "function") {
        yield* pRec.effect(pluginCtx).pipe(
          Scope.provide(scope),
          Effect.orElseSucceed(() => undefined)
        )
      }
      registries.activePlugins.push({ id: pid, state: { status: "active" } })
    }
    applyConfigWebSearchOverrides(bridge.configDir, registries.websearch)
    registries.activePlugins.push({ id: "opencode.config.websearch", state: { status: "active" } })
  })
}

export function extractPatchTargetPaths(patchText: string): ReadonlyArray<string> {
  const paths: Array<string> = []
  for (const line of patchText.split("\n")) {
    const m = line.match(/^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/)
    if (m?.[1]?.trim()) paths.push(m[1].trim())
  }
  return paths
}

export function applySimpleV4aPatch(cwd: string, patchText: string): string {
  const lines = patchText.replace(/\r\n/g, "\n").split("\n")
  const touched: Array<string> = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const addMatch = line.match(/^\*\*\*\s+Add File:\s+(.+)$/)
    if (addMatch?.[1]) {
      const rel = addMatch[1].trim()
      const abs = path.isAbsolute(rel) ? rel : path.resolve(cwd, rel)
      i += 1
      const body: Array<string> = []
      while (i < lines.length && !lines[i]!.startsWith("*** ")) {
        const l = lines[i]!
        body.push(l.startsWith("+") ? l.slice(1) : l)
        i += 1
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, body.join("\n"), "utf8")
      touched.push(`A ${rel}`)
      continue
    }
    const delMatch = line.match(/^\*\*\*\s+Delete File:\s+(.+)$/)
    if (delMatch?.[1]) {
      const rel = delMatch[1].trim()
      const abs = path.isAbsolute(rel) ? rel : path.resolve(cwd, rel)
      fs.rmSync(abs, { force: true })
      touched.push(`D ${rel}`)
      i += 1
      continue
    }
    const updMatch = line.match(/^\*\*\*\s+Update File:\s+(.+)$/)
    if (updMatch?.[1]) {
      const rel = updMatch[1].trim()
      const abs = path.isAbsolute(rel) ? rel : path.resolve(cwd, rel)
      let content = fs.readFileSync(abs, "utf8").replace(/\r\n/g, "\n")
      i += 1
      while (i < lines.length && !lines[i]!.startsWith("*** ")) {
        if (lines[i]!.startsWith("@@")) {
          i += 1
          const oldLines: Array<string> = []
          const newLines: Array<string> = []
          while (i < lines.length && !lines[i]!.startsWith("@@") && !lines[i]!.startsWith("*** ")) {
            const hl = lines[i]!
            if (hl.startsWith("-")) oldLines.push(hl.slice(1))
            else if (hl.startsWith("+")) newLines.push(hl.slice(1))
            else if (hl.startsWith(" ")) {
              oldLines.push(hl.slice(1))
              newLines.push(hl.slice(1))
            }
            i += 1
          }
          const needle = oldLines.join("\n")
          const replacement = newLines.join("\n")
          if (needle.length > 0 && content.includes(needle)) {
            content = content.replace(needle, replacement)
          }
          continue
        }
        i += 1
      }
      fs.writeFileSync(abs, content, "utf8")
      touched.push(`M ${rel}`)
      continue
    }
    i += 1
  }
  if (touched.length === 0) {
    throw new Error("No valid *** Add/Update/Delete File hunks found in patch.")
  }
  return `Applied patch:\n${touched.join("\n")}`
}
