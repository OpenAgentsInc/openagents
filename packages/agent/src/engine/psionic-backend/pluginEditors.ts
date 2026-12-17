/**
 * Registry editors (`Provider`, `Model`, `Agent`, `Tool`, `Permission`) for
 * `PsionicRuntimeBackend`'s pure Effect v4 `@opencode/plugin/effect` host (`Wave 4B` / `#14810`).
 */
import { Agent, Model, type Plugin, type Provider, type Tool } from "@opencode/plugin/effect"
import * as Effect from "effect/Effect"
import type { McpClientHost } from "./mcpClientHost.ts"
import type { WebSearchHostState } from "./websearchHost.ts"

export type ProviderEditorType = Parameters<Parameters<Plugin.Context["provider"]["transform"]>[0]>[0]
export type ModelEditorType = Parameters<Parameters<Plugin.Context["model"]["transform"]>[0]>[0]
export type AgentEditorType = Parameters<Parameters<Plugin.Context["agent"]["transform"]>[0]>[0]
export type ToolEditorType = Parameters<Parameters<Plugin.Context["tool"]["transform"]>[0]>[0]
export type PermissionEvaluateEvent = Parameters<Parameters<Plugin.Context["permission"]["hook"]>[1]>[0]
export type ShellBeforeCreateEvent = Parameters<Parameters<Plugin.Context["shell"]["hook"]>[1]>[0]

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
  readonly namespaces: Map<string, { readonly name: string; readonly description?: string | undefined }>
  readonly toolHooksBefore: Array<(event: Record<string, unknown>) => Effect.Effect<void, Tool.Error>>
  readonly toolHooksAfter: Array<(event: Record<string, unknown>) => Effect.Effect<void, Tool.Error>>
  readonly permissionHooks: Array<(event: PermissionEvaluateEvent) => Effect.Effect<void, unknown>>
  readonly savedPermissions: Map<string, { readonly id: string; readonly action: string; readonly resource: string }>
  readonly shellHooksBefore: Array<(inv: ShellBeforeCreateEvent) => Effect.Effect<void, unknown>>
  readonly sessionHooks: Map<string, Array<RegisteredSessionHook>>
  readonly storage: Map<string, unknown>
  readonly websearch: WebSearchHostState
  readonly mcpHost: McpClientHost
  readonly activePlugins: Array<{ readonly id: string; readonly state: { readonly status: "active" | "failed" } }>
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
      ? {
          providerID: opts.defaultModel!.slice(0, slash),
          id: opts.defaultModel!.slice(slash + 1)
        }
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
        reg.providers.get(String(providerID))?.models.find((m: Model.Info) => String(m.id) === String(modelID)),
      set: (providerID: string, models: ReadonlyArray<Model.Info>) => {
        const p = reg.providers.get(String(providerID))
        if (p) {
          reg.providers.set(String(providerID), { ...p, models: [...models] })
        }
      },
      add: (providerID: string, model: Model.Info) => {
        const p = reg.providers.get(String(providerID))
        if (p) {
          reg.providers.set(String(providerID), {
            ...p,
            models: [...p.models.filter((m: Model.Info) => String(m.id) !== String(model.id)), model]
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
  const allModels = (): Array<Model.Info> =>
    [...reg.providers.values()].flatMap((p) => p.models)
  return {
    list: () => allModels(),
    get: (providerID: unknown, modelID?: unknown) => {
      if (typeof providerID === "object" && providerID !== null && "providerID" in providerID) {
        const ref = providerID as { providerID: string; id: string }
        return reg.providers.get(String(ref.providerID))?.models.find((m: Model.Info) => String(m.id) === String(ref.id))
      }
      return reg.providers.get(String(providerID))?.models.find((m: Model.Info) => String(m.id) === String(modelID))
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
      let cur = reg.agents.get(key)
      if (!cur) {
        cur = makeSeedAgent(key, key, "all", "allow")
      }
      const draft = {
        ...cur,
        permissions: [...(cur.permissions ?? [])]
      }
      fn(draft)
      reg.agents.set(key, draft)
    },
    remove: (id: string) => {
      reg.agents.delete(String(id))
    }
  } as unknown as AgentEditorType
}

export function toolKeyOf(tool: Tool.Info): string {
  const ns = tool.options?.namespace?.trim() ?? ""
  return ns.length > 0 ? `${ns.replaceAll(".", "_")}_${tool.name.replace(/[^a-zA-Z0-9_-]/g, "_")}` : tool.name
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
        yield* (maybeEff as Effect.Effect<void, unknown>).pipe(Effect.orElseSucceed(() => undefined))
      }
    }
  })
}

export function wildcardMatches(pattern: string, value: string): boolean {
  if (pattern === "*" || pattern === value) return true
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")
  return new RegExp(`^${escaped}$`).test(value)
}
