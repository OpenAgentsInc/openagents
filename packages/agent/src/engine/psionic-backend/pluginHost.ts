/**
 * `@opencode/plugin/effect` `Plugin.Context` builder & permission evaluator for
 * `PsionicRuntimeBackend` (`Wave 4B` / `#14810`).
 */
import type { Plugin, Tool } from "../pluginContract.ts"
import { Permission as PermissionSchema } from "../pluginContract.ts"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Scope from "effect/Scope"
import type * as Stream from "effect/Stream"
import {
  createAgentEditor,
  createModelEditor,
  createProviderEditor,
  createToolEditor,
  rebuildToolRegistryEffect,
  wildcardMatches,
  type PermissionEvaluateEvent,
  type PluginHostRegistries
} from "./pluginEditors.ts"
import type { BackendBusEvent, PendingPermissionSlot, PsionicRuntimeBackend } from "./types.ts"
import { applyConfigWebSearchOverrides, createWebSearchEditor, executeWebSearchQuery } from "./websearchHost.ts"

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

export function evaluateAndAssertPermissionEffect(
  bridge: PluginHostBridge,
  input: {
    readonly sessionID: string
    readonly action: string
    readonly resources: ReadonlyArray<string>
    readonly save?: ReadonlyArray<string> | undefined
    readonly metadata?: Readonly<Record<string, unknown>> | undefined
  }
): Effect.Effect<void, Error> {
  return Effect.gen(function* () {
    const { registries } = bridge
    const resources = input.resources.length > 0 ? input.resources : ["*"]

    // 1. Saved "always" grants take immediate allow precedence unless explicitly denied by hook.
    const savedHit = [...registries.savedPermissions.values()].some(
      (s) =>
        wildcardMatches(s.action, input.action) &&
        resources.every((r) => wildcardMatches(s.resource, r))
    )

    // 2. Agent rule evaluation (last matching rule wins, matching OpenCode semantics).
    const agentId = bridge.getSessionAgent(input.sessionID)
    const agentInfo = registries.agents.get(agentId) ?? registries.agents.get(registries.defaultAgentId)
    let effect: "allow" | "ask" | "deny" = savedHit ? "allow" : "allow"
    if (!savedHit && agentInfo && Array.isArray(agentInfo.permissions)) {
      for (const rule of agentInfo.permissions) {
        const actionMatch = wildcardMatches(String(rule.action), input.action)
        const resMatch = resources.some((r) => wildcardMatches(String(rule.resource), r))
        if (actionMatch && resMatch) {
          effect = rule.effect
        }
      }
    }

    // 3. Plugin `permission.hook("evaluate")` overrides.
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

    const finalEffect = (evaluation as unknown as { effect: "allow" | "ask" | "deny" }).effect
    const finalMsg = (evaluation as unknown as { message?: string }).message ?? ""
    if (finalEffect === "allow") {
      return
    }
    if (finalEffect === "deny") {
      return yield* Effect.fail(
        new Error(finalMsg || `Permission denied for action "${input.action}".`)
      )
    }

    // Interactive "ask" gate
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
        new Error(reply.message?.trim() || `User rejected permission for "${input.action}".`)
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
      transform: (fn: (editor: ReturnType<typeof createProviderEditor>) => void | Effect.Effect<void, unknown>) =>
        Effect.gen(function* () {
          const res = fn(createProviderEditor(registries))
          if (Effect.isEffect(res)) {
            yield* (res as Effect.Effect<void, unknown>).pipe(Effect.orElseSucceed(() => undefined))
          }
        }),
      list: () => Effect.sync(() => [...registries.providers.values()].map((p) => p.info))
    },
    model: {
      transform: (fn: (editor: ReturnType<typeof createModelEditor>) => void | Effect.Effect<void, unknown>) =>
        Effect.gen(function* () {
          const res = fn(createModelEditor(registries))
          if (Effect.isEffect(res)) {
            yield* (res as Effect.Effect<void, unknown>).pipe(Effect.orElseSucceed(() => undefined))
          }
        }),
      list: () => Effect.sync(() => [...registries.providers.values()].flatMap((p) => p.models))
    },
    agent: {
      transform: (fn: (editor: ReturnType<typeof createAgentEditor>) => void | Effect.Effect<void, unknown>) =>
        Effect.gen(function* () {
          const res = fn(createAgentEditor(registries))
          if (Effect.isEffect(res)) {
            yield* (res as Effect.Effect<void, unknown>).pipe(Effect.orElseSucceed(() => undefined))
          }
        }),
      list: () => Effect.sync(() => [...registries.agents.values()])
    },
    tool: {
      transform: (fn: (editor: ReturnType<typeof createToolEditor>) => void | Effect.Effect<void, unknown>) =>
        Effect.gen(function* () {
          registries.toolTransforms.push(fn)
          const res = fn(createToolEditor(registries))
          if (Effect.isEffect(res)) {
            yield* (res as Effect.Effect<void, unknown>).pipe(Effect.orElseSucceed(() => undefined))
          }
        }),
      list: () =>
        Effect.sync(() => [...registries.tools.entries()].map(([id, t]) => ({ ...t, id }))),
      reload: () => rebuildToolRegistryEffect(registries, bridge.builtInTools()),
      hook: (stage: "execute.before" | "execute.after", fn: any) =>
        Effect.sync(() => {
          if (stage === "execute.before") {
            registries.toolHooksBefore.push(fn)
          } else {
            registries.toolHooksAfter.push(fn)
          }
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
      transform: (fn: (editor: ReturnType<typeof createWebSearchEditor>) => void | Effect.Effect<void, unknown>) =>
        Effect.gen(function* () {
          const res = fn(createWebSearchEditor(registries.websearch))
          if (Effect.isEffect(res)) {
            yield* (res as Effect.Effect<void, unknown>).pipe(Effect.orElseSucceed(() => undefined))
          }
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
      synthetic: (inp: { readonly sessionID: string; readonly text: string; readonly resume?: boolean | undefined }) =>
        bridge.getBackend().sessions.synthetic(inp),
      prompt: (inp: Record<string, unknown>) => bridge.getBackend().sessions.prompt(inp as any),
      switchAgent: (inp: { readonly sessionID: string; readonly agent: string }) =>
        bridge.getBackend().sessions.switchAgent(inp),
      switchModel: (inp: { readonly sessionID: string; readonly model: { readonly providerID: string; readonly id: string } }) =>
        bridge.getBackend().sessions.switchModel(inp),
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
            if (!prefix || k.startsWith(prefix)) {
              out.push({ key: k, value: v })
            }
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

    // Apply post-plugin `opencode.config.websearch` overrides (`websearch: false` / `{ provider }`)
    applyConfigWebSearchOverrides(bridge.configDir, registries.websearch)
    registries.activePlugins.push({
      id: "opencode.config.websearch",
      state: { status: "active" }
    })
  })
}
