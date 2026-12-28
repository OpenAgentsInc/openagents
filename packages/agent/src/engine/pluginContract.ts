// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — self-contained Effect v4 plugin & runtime contract replacing external @opencode/* packages, #14815 & PLG-03 #14930 Tier-2 modWorker bridge)
import nodeCrypto from "node:crypto"
import { Data, Effect, Schema, type Scope, type Stream } from "effect"
import {
  makeDefaultZeroSpendGrant,
  type PluginGrantRecord
} from "@openagentsinc/shared/plugin-vnext.ts"
import {
  buildTier2ModWorkerFenixSpec,
  withScopedFenixPluginCallEffect,
  type FenixPluginCallContext,
  type FenixWasiDualBudgets
} from "../fenix/pluginUnification.ts"
import type { ModWorkerSupervisor } from "../plugin/modWorker.ts"
import { scrubHostPathsForGuest, type OpaqueHandleTable } from "../plugin/opaqueHandles.ts"
import type { RollbackToolRegistry } from "../plugin/rollbackRegistry.ts"
import type { LastHopCredentialProxyHandle } from "../sandbox/lastHopCredentialProxy.ts"
import {
  createPostApprovalImmutableToolEvent,
  unwrapPostApprovalProxy,
  verifyPostApprovalInputUnchanged
} from "../plugin/vmHardening.ts"

const ID_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
const ID_LENGTH = 26
let lastTimestamp = 0
let idCounter = 0

export function createSortableId(descending: boolean, timestamp = Date.now()): string {
  if (timestamp !== lastTimestamp) {
    lastTimestamp = timestamp
    idCounter = 0
  }
  idCounter += 1
  const current = BigInt(timestamp) * 0x1000n + BigInt(idCounter)
  const value = descending ? ~current : current
  const timeHex = Array.from({ length: 6 }, (_, idx) =>
    Number((value >> BigInt(40 - 8 * idx)) & 0xffn)
      .toString(16)
      .padStart(2, "0")
  ).join("")
  const bytes = crypto.getRandomValues(new Uint8Array(ID_LENGTH - 12))
  return timeHex + Array.from(bytes, (b) => ID_CHARS[b % 62]).join("")
}

const makeStringId = <Brand extends string>(prefix?: string, descending = false) => ({
  make: (value: string): string & { readonly __brand?: Brand } => value,
  create: (explicit?: string): string & { readonly __brand?: Brand } =>
    explicit ?? `${prefix ?? "id_"}${createSortableId(descending)}`
})

export declare namespace Session {
  export type ID = string
}
export const Session = {
  ID: makeStringId<"Session.ID">("ses_", true)
}

export declare namespace SessionMessage {
  export type ID = string
}
export const SessionMessage = {
  ID: makeStringId<"SessionMessage.ID">("msg_", false)
}

export declare namespace Permission {
  export type ID = string
  export type Effect = "allow" | "deny" | "ask"
  export interface Rule {
    readonly action: string
    readonly resource: string
    readonly effect: Effect
  }
  export type Ruleset = ReadonlyArray<Rule>
  export interface Denied {
    readonly _tag: "Permission.Denied"
    readonly message: string
  }
}
export const Permission = {
  ID: makeStringId<"Permission.ID">("per_", false)
}

export declare namespace PermissionSaved {
  export type ID = string
}
export const PermissionSaved = {
  ID: makeStringId<"PermissionSaved.ID">("psv_", false)
}

export declare namespace Form {
  export type ID = string
  export type Answer = Readonly<Record<string, unknown>>
}
export const Form = {
  ID: makeStringId<"Form.ID">("frm_", false)
}

export declare namespace Shell {
  export type ID = string
}
export const Shell = {
  ID: makeStringId<"Shell.ID">("sh_", false)
}

export declare namespace Money {
  export type USD = number
  export type USDPerMillionTokens = number
}
export const Money = {
  USD: {
    make: (value: number): Money.USD => value,
    zero: 0 as Money.USD
  },
  USDPerMillionTokens: {
    make: (value: number): Money.USDPerMillionTokens => value,
    zero: 0 as Money.USDPerMillionTokens
  }
}

export declare namespace Provider {
  export type ID = string
  export interface Info {
    id: ID
    canonical?: ID | undefined
    integrationID?: string | undefined
    name: string
    activation: "auto" | "enabled" | "disabled" | string
    package: string
    compatibility?: Record<string, unknown> | undefined
    settings?: Record<string, unknown> | undefined
    headers?: Record<string, string> | undefined
    body?: Record<string, unknown> | undefined
    experimental?: { readonly identity?: string | undefined } | undefined
  }
}
export const Provider = {
  ID: {
    make: (value: string): Provider.ID => value
  },
  Info: {
    empty: (id: Provider.ID): Provider.Info => ({
      id,
      name: String(id),
      activation: "auto",
      package: ""
    })
  }
}

export declare namespace Model {
  export type ID = string
  export type VariantID = string
  export interface Ref {
    readonly providerID: Provider.ID
    readonly id: ID
    readonly variant?: VariantID | undefined
  }
  export interface Capabilities {
    tools: boolean
    freeform?: ReadonlyArray<string> | undefined
    input: ReadonlyArray<string>
    output: ReadonlyArray<string>
    temperature?: boolean | undefined
  }
  export interface Cost {
    readonly tier?: { readonly type: "context"; readonly size: number } | undefined
    readonly input: Money.USDPerMillionTokens
    readonly output: Money.USDPerMillionTokens
    readonly cache: {
      readonly read: Money.USDPerMillionTokens
      readonly write: Money.USDPerMillionTokens
    }
  }
  export interface Variant {
    readonly id: VariantID
    readonly settings?: Record<string, unknown> | undefined
    readonly headers?: Record<string, string> | undefined
    readonly body?: Record<string, unknown> | undefined
  }
  export interface Info {
    id: ID
    modelID: ID
    providerID: Provider.ID
    canonical?: Provider.ID | undefined
    type?: string | undefined
    family?: string | undefined
    name: string
    compatibility?: Record<string, unknown> | undefined
    package?: string | undefined
    settings?: Record<string, unknown> | undefined
    headers?: Record<string, string> | undefined
    body?: Record<string, unknown> | undefined
    capabilities: Capabilities
    variants: ReadonlyArray<Variant>
    experimental?: Record<string, unknown> | undefined
    time: { released: number }
    cost: ReadonlyArray<Cost>
    status: "alpha" | "beta" | "deprecated" | "active"
    enabled: boolean
    limit: {
      context: number
      input?: number | undefined
      output: number
    }
  }
}
export const Model = {
  ID: {
    make: (value: string): Model.ID => value
  },
  VariantID: {
    make: (value: string): Model.VariantID => value
  },
  Ref: {
    make: (ref: Model.Ref): Model.Ref => ref,
    parse: (input: string): Model.Ref => {
      const slash = input.indexOf("/")
      if (slash <= 0) {
        throw new globalThis.Error(`Invalid model reference: ${input}`)
      }
      const providerID = input.slice(0, slash)
      const hash = input.indexOf("#", slash + 1)
      const id = input.slice(slash + 1, hash === -1 ? undefined : hash)
      const variant = hash === -1 ? undefined : input.slice(hash + 1)
      if (!id) {
        throw new globalThis.Error(`Invalid model reference: ${input}`)
      }
      return {
        providerID,
        id,
        ...(variant ? { variant } : {})
      }
    }
  },
  Info: {
    default: (providerID: Provider.ID, id: Model.ID): Model.Info => ({
      id,
      modelID: id,
      providerID,
      name: String(id),
      capabilities: {
        tools: true,
        input: ["text", "image"],
        output: ["text"]
      },
      variants: [],
      time: { released: 0 },
      cost: [],
      status: "active",
      enabled: true,
      limit: { context: 200_000, output: 32_000 }
    })
  }
}

export declare namespace Agent {
  export type ID = string
  export type Name = string
  export interface Info {
    id: ID
    name: Name
    model?: Model.Ref | undefined
    request?: {
      settings?: Record<string, unknown> | undefined
      headers?: Record<string, string> | undefined
      body?: Record<string, unknown> | undefined
    } | undefined
    system?: string | undefined
    instructions?: string | { readonly selected: string; readonly unselected: string } | undefined
    description?: string | undefined
    mode: "subagent" | "primary" | "all"
    hidden?: boolean | undefined
    color?: string | undefined
    steps?: number | undefined
    permissions: Array<Permission.Rule>
  }
}
export const Agent = {
  ID: {
    make: (value: string): Agent.ID => value
  },
  Name: {
    make: (value: string): Agent.Name => value
  }
}

export declare namespace Mcp {
  export interface LocalConfig {
    readonly type: "local"
    readonly command: ReadonlyArray<string>
    readonly cwd?: string | undefined
    readonly environment?: Readonly<Record<string, string>> | undefined
    readonly disabled?: boolean | undefined
    readonly codemode?: boolean | undefined
    readonly timeout?: unknown
    readonly protocol?: "legacy" | "auto" | "2026-07-28" | undefined
    readonly pool?: boolean | undefined
  }
  export interface RemoteConfig {
    readonly type: "remote"
    readonly url: string
    readonly headers?: Readonly<Record<string, string>> | undefined
    readonly oauth?: Record<string, unknown> | false | undefined
    readonly identity?: string | undefined
    readonly disabled?: boolean | undefined
    readonly codemode?: boolean | undefined
    readonly timeout?: unknown
    readonly protocol?: "legacy" | "auto" | "2026-07-28" | undefined
    readonly pool?: boolean | undefined
  }
  export type ServerConfig = LocalConfig | RemoteConfig
}
export const Mcp = {
  LocalConfig: {
    make: (input: Mcp.LocalConfig): Mcp.LocalConfig => input
  },
  RemoteConfig: {
    make: (input: Mcp.RemoteConfig): Mcp.RemoteConfig => input
  }
}

export declare namespace WebSearch {
  export type ID = string
  export interface ProviderInput {
    readonly query: string
    readonly providerID?: ID | undefined
  }
  export interface Result {
    readonly url: string
    readonly title?: string | undefined
    readonly content?: string | undefined
    readonly time: {
      readonly published?: number | undefined
    }
  }
  export interface Request {
    readonly _tag: "WebSearch.Request"
    readonly cause?: unknown
  }
  export interface ProviderRequired {
    readonly _tag: "WebSearch.ProviderRequired"
    readonly message?: string | undefined
  }
}
export const WebSearch = {
  ID: {
    make: (value: string): WebSearch.ID => value
  }
}

class ToolExecutionErrorClass extends Data.TaggedError("Tool.Error")<{
  readonly message: string
  readonly error?: unknown
  readonly metadata?: Readonly<Record<string, unknown>> | undefined
}> {}

export declare namespace Tool {
  export type CallID = string
  export type Error = ToolExecutionErrorClass
  export type Content =
    | { readonly type: "text"; readonly text: string }
    | { readonly type: "file"; readonly uri: string; readonly mime: string; readonly name?: string | undefined }
  export interface Result<O = unknown> {
    readonly content?: ReadonlyArray<Content> | string | undefined
    readonly output?: O | undefined
    readonly metadata?: Readonly<Record<string, unknown>> | undefined
  }
  export interface Context {
    readonly sessionID: Session.ID
    readonly messageID: SessionMessage.ID
    readonly callID: CallID
    readonly agent: Agent.ID
    readonly directory: string
    readonly abort?: AbortSignal | undefined
    readonly metadata: (meta: Record<string, unknown>) => Effect.Effect<void>
    readonly permission: {
      readonly assert: (input: {
        readonly action: string
        readonly resources: ReadonlyArray<string>
        readonly save?: ReadonlyArray<string> | undefined
        readonly metadata?: Readonly<Record<string, unknown>> | undefined
      }) => Effect.Effect<void, Permission.Denied>
    }
    readonly tool: {
      readonly call: (name: string, input: unknown) => Effect.Effect<Result, Error>
    }
  }
  export interface Info<I = any, O = any, _P = any, _R = any> {
    name: string
    description?: string | undefined
    input?: Schema.Top | Record<string, unknown> | unknown
    output?: Schema.Top | Record<string, unknown> | unknown
    options?: {
      namespace?: string | undefined
      codemode?: boolean | Record<string, unknown> | undefined
      [key: string]: unknown
    } | undefined
    execute: (input: I, ctx: Context) => Effect.Effect<Result<O>, Error | Permission.Denied>
  }
}
export const Tool = {
  Error: ToolExecutionErrorClass
}

export declare namespace Plugin {
  export interface ProviderRecord {
    readonly provider: Provider.Info
    readonly models: ReadonlyMap<string, Model.Info>
    readonly sourceConnection?: unknown
  }
  export interface ProviderEditor {
    list(): ReadonlyArray<ProviderRecord>
    get(providerID: string): ProviderRecord | undefined
    add(input: {
      info: Provider.Info
      models?: ReadonlyArray<Model.Info> | undefined
      sourceConnection?: unknown
    }): void
    update(providerID: string, update: (provider: Provider.Info) => void): void
    remove(providerID: string): void
    readonly models: {
      list?(providerID: string): ReadonlyArray<Model.Info>
      get?(providerID: string, modelID: string): Model.Info | undefined
      set(providerID: string, models: ReadonlyArray<Model.Info>): void
      add?(providerID: string, model: Model.Info): void
      update(providerID: string, modelID: string, update: (model: Model.Info) => void): void
      remove(providerID: string, modelID: string): void
    }
  }
  export interface ModelEditor {
    list(providerID?: string): ReadonlyArray<Model.Info>
    get(providerID: string | { readonly providerID: string; readonly id: string }, modelID?: string): Model.Info | undefined
    update(providerID: string, modelID: string, update: (model: Model.Info) => void): void
    remove(providerID: string, modelID: string): void
    readonly default: {
      get(): { readonly providerID: string; readonly modelID?: string; readonly id?: string } | undefined
      set(providerID: string | { readonly providerID: string; readonly id: string }, modelID?: string): void
    }
    readonly provider?: {
      list(): ReadonlyArray<ProviderRecord>
      get(providerID: string): ProviderRecord | undefined
    } | undefined
  }
  export interface AgentEditor {
    list(): ReadonlyArray<Agent.Info>
    get(id: string): Agent.Info | undefined
    default(): Agent.Info
    add(agent: Agent.Info): void
    update(id: string, fn: (draft: Agent.Info) => void): void
    remove(id: string): void
  }
  export interface ToolEditor {
    list(): ReadonlyArray<Tool.Info & { readonly id: string }>
    get(name: string): (Tool.Info & { readonly id: string }) | undefined
    add(tool: Tool.Info): void
    update(name: string, fn: (tool: Tool.Info) => void): void
    remove(name: string): void
    namespace(ns: { readonly name: string; readonly description?: string | undefined }): void
  }
  export interface WebSearchDefinition {
    readonly id: string
    readonly name: string
    readonly execute: (input: WebSearch.ProviderInput) => Effect.Effect<ReadonlyArray<WebSearch.Result>, unknown>
  }
  export interface WebSearchEditor {
    add(definition: WebSearchDefinition): void
    readonly default: {
      get(): string | false | undefined
      set(selection: string | false): void
    }
  }
  export interface PermissionEvaluateEvent {
    readonly sessionID: string
    readonly action: string
    readonly resources: Array<string>
    effect: Permission.Effect
    message?: string | undefined
    metadata?: Record<string, unknown> | undefined
  }
  export interface ShellBeforeCreateEvent {
    readonly sessionID?: string | undefined
    command: string
    cwd: string
    shell: string
    timeout: number
    env: Record<string, string | undefined>
  }
  export interface ToolBeforeEvent {
    tool: string
    readonly info?: Tool.Info | undefined
    readonly codemode: boolean
    readonly sessionID: Session.ID
    readonly agent: Agent.ID
    readonly messageID: SessionMessage.ID
    readonly id: Tool.CallID
    input: any
  }
  export type ToolAfterEvent = {
    readonly tool: string
    readonly info?: Tool.Info | undefined
    readonly codemode: boolean
    readonly sessionID: Session.ID
    readonly agent: Agent.ID
    readonly messageID: SessionMessage.ID
    readonly id: Tool.CallID
    readonly input: any
  } & (
    | {
        readonly status: "completed"
        result: Tool.Result
        error?: undefined
      }
    | {
        readonly status: "error"
        error: Tool.Error
        result?: undefined
      }
  )
  export interface SessionSystemPromptPart {
    type: string
    text: string
    [key: string]: any
  }
  export interface SessionGenericHookEvent {
    sessionID: Session.ID
    providerID: Provider.ID
    modelID: Model.ID
    agent: Agent.ID
    model: any
    request: Request
    response: Response
    stream: ReadableStream<Uint8Array>
    system: Array<SessionSystemPromptPart>
    messages: Array<Record<string, any>>
    tools: Record<string, any>
    parts: Array<Record<string, any>>
    text: string
    [key: string]: any
  }
  export interface SessionHookEventMap {
    "prompt.before": {
      sessionID: Session.ID
      agent: Agent.ID
      model: Model.Ref
      parts: Array<Record<string, any>>
      text: string
      [key: string]: any
    }
    "request.before": {
      sessionID: Session.ID
      providerID: Provider.ID
      modelID: Model.ID
      request: Request
      [key: string]: any
    }
    "response.after": {
      sessionID: Session.ID
      providerID: Provider.ID
      modelID: Model.ID
      request: Request
      response: Response
      [key: string]: any
    }
    "response.stream": {
      sessionID: Session.ID
      providerID: Provider.ID
      modelID: Model.ID
      request: Request
      response: Response
      stream: ReadableStream<Uint8Array>
      [key: string]: any
    }
    "context.before": {
      sessionID: Session.ID
      agent: Agent.ID
      model: Model.Info
      system: Array<SessionSystemPromptPart>
      messages: Array<Record<string, any>>
      tools: Record<string, any>
      [key: string]: any
    }
  }
  export interface Context {
    readonly cwd: string
    readonly location: { readonly directory: string }
    readonly provider: {
      readonly transform: (fn: (editor: ProviderEditor) => void | Effect.Effect<void, any, any>) => Effect.Effect<void, any, any>
      readonly list: () => Effect.Effect<ReadonlyArray<Provider.Info>>
    }
    readonly model: {
      readonly transform: (fn: (editor: ModelEditor) => void | Effect.Effect<void, any, any>) => Effect.Effect<void, any, any>
      readonly list: () => Effect.Effect<ReadonlyArray<Model.Info>>
    }
    readonly agent: {
      readonly transform: (fn: (editor: AgentEditor) => void | Effect.Effect<void, any, any>) => Effect.Effect<void, any, any>
      readonly list: () => Effect.Effect<ReadonlyArray<Agent.Info>>
    }
    readonly tool: {
      readonly transform: (fn: (editor: ToolEditor) => void | Effect.Effect<void, any, any>) => Effect.Effect<void, any, any>
      readonly list: () => Effect.Effect<ReadonlyArray<Tool.Info & { readonly id: string }>>
      readonly reload: () => Effect.Effect<void>
      readonly hook: {
        (
          stage: "execute.before",
          fn: (event: ToolBeforeEvent) => Effect.Effect<void, any, any>
        ): Effect.Effect<void, any, any>
        (
          stage: "execute.after",
          fn: (event: ToolAfterEvent) => Effect.Effect<void, any, any>
        ): Effect.Effect<void, any, any>
      }
    }
    readonly permission: {
      readonly hook: (
        stage: "evaluate",
        fn: (event: PermissionEvaluateEvent) => Effect.Effect<void, any, any>
      ) => Effect.Effect<void, any, any>
      readonly assert: (input: {
        readonly sessionID: string
        readonly action: string
        readonly resources: ReadonlyArray<string>
        readonly save?: ReadonlyArray<string> | undefined
        readonly metadata?: Readonly<Record<string, unknown>> | undefined
      }) => Effect.Effect<void, Permission.Denied>
    }
    readonly shell: {
      readonly hook: (
        stage: "create.before",
        fn: (event: ShellBeforeCreateEvent) => Effect.Effect<void, any, any>
      ) => Effect.Effect<void, any, any>
    }
    readonly websearch: {
      readonly transform: (fn: (editor: WebSearchEditor) => void | Effect.Effect<void, any, any>) => Effect.Effect<void, any, any>
      readonly providers: () => Effect.Effect<{ readonly data: ReadonlyArray<{ readonly id: string; readonly name: string }> }>
      readonly query: (input: { readonly query: string; readonly providerID?: string | undefined }) => Effect.Effect<any, any>
    }
    readonly session: {
      readonly hook: <S extends string>(
        stage: S,
        fn: (event: S extends keyof SessionHookEventMap ? SessionHookEventMap[S] : SessionGenericHookEvent) => Effect.Effect<void, any, any>,
        filter?: { readonly providerID?: string | undefined }
      ) => Effect.Effect<void, any, any>
      readonly get: (inp: { readonly sessionID: string }) => Effect.Effect<any, any>
      readonly list: (inp?: Record<string, unknown>) => Effect.Effect<any, any>
      readonly create: (inp: Record<string, unknown>) => Effect.Effect<any, any>
      readonly context: (inp: { readonly sessionID: string }) => Effect.Effect<any, any>
      readonly synthetic: (inp: { readonly sessionID: string; readonly text: string; readonly resume?: boolean | undefined }) => Effect.Effect<any, any>
      readonly prompt: (inp: Record<string, unknown>) => Effect.Effect<any, any>
      readonly switchAgent: (inp: { readonly sessionID: string; readonly agent: string }) => Effect.Effect<any, any>
      readonly switchModel: (inp: { readonly sessionID: string; readonly model: { readonly providerID: string; readonly id: string } }) => Effect.Effect<any, any>
      readonly compact: (inp: { readonly sessionID: string }) => Effect.Effect<any, any>
      readonly interrupt: (inp: { readonly sessionID: string; readonly resume?: boolean | undefined }) => Effect.Effect<any, any>
      readonly wait: (inp: { readonly sessionID: string }) => Effect.Effect<any, any>
    }
    readonly event: {
      readonly subscribe: (inp?: { readonly types?: ReadonlyArray<string> | undefined }) => Stream.Stream<any>
    }
    readonly storage: {
      readonly get: <T = unknown>(key: string) => Effect.Effect<T | undefined>
      readonly set: (key: string, val: unknown) => Effect.Effect<void>
      readonly remove: (key: string) => Effect.Effect<void>
      readonly scan: (prefix?: string) => Effect.Effect<ReadonlyArray<{ readonly key: string; readonly value: unknown }>>
    }
  }

  export interface SandboxedModStorage {
    readonly get: <T = unknown>(key: string) => Effect.Effect<T | undefined>
    readonly set: (key: string, val: unknown) => Effect.Effect<void>
    readonly remove: (key: string) => Effect.Effect<void>
    readonly scan: (
      prefix?: string
    ) => Effect.Effect<ReadonlyArray<{ readonly key: string; readonly value: unknown }>>
  }

  /**
   * Attenuated Tier-2 (`sandboxed-mod`) capability context (`PLG-03` `#14930`).
   * Exposes ONLY namespace-clamped tool registration, post-approval immutable tool hooks,
   * and plugin-isolated storage — strictly denying Tier-3 (`first-party-effect`) provider,
   * model, agent, shell, session-control, and raw host `cwd` authority.
   */
  export interface SandboxedModContext {
    readonly pluginId: string
    readonly namespace: string
    readonly trustTier: "sandboxed-mod"
    readonly tool: {
      readonly register: (tool: Tool.Info) => Effect.Effect<string, SandboxedModAuthorityError>
      readonly hook: {
        (
          stage: "execute.before",
          fn: (event: ToolBeforeEvent) => Effect.Effect<void, any, any>
        ): Effect.Effect<void, any, any>
        (
          stage: "execute.after",
          fn: (event: ToolAfterEvent) => Effect.Effect<void, any, any>
        ): Effect.Effect<void, any, any>
      }
    }
    readonly storage: SandboxedModStorage
  }

  export interface Plugin {
    readonly id: string
    readonly effect: (ctx: Context) => Effect.Effect<void, any, Scope.Scope>
  }
}

export class SandboxedModAuthorityError extends Schema.TaggedError<SandboxedModAuthorityError>()(
  "SandboxedModAuthorityError",
  {
    code: Schema.Literals([
      "tier3_authority_denied",
      "namespace_boundary_violation",
      "quarantined_or_revoked_mod"
    ]),
    pluginId: Schema.String,
    attemptedSurface: Schema.String,
    message: Schema.String
  }
) {}

const RESERVED_HOST_TOOL_NAMES: ReadonlySet<string> = new Set([
  "bash",
  "sh",
  "shell",
  "read",
  "read_file",
  "write",
  "write_file",
  "edit",
  "patch",
  "glob",
  "grep",
  "agent",
  "subagent",
  "execute_batch",
  "question",
  "ask_user_question"
])

const RESERVED_HOST_NAMESPACES: ReadonlySet<string> = new Set([
  "openagents",
  "psionic",
  "system",
  "host",
  "builtin"
])

const TIER3_FORBIDDEN_SURFACES: ReadonlySet<string> = new Set([
  "cwd",
  "location",
  "provider",
  "model",
  "agent",
  "permission",
  "shell",
  "websearch",
  "session",
  "event"
])

export function resolveClampedModToolName(
  pluginId: string,
  admittedNamespace: string,
  rawToolName: string
): { readonly qualifiedName: string; readonly shortName: string } {
  const cleanNs = admittedNamespace.trim().toLowerCase()
  if (!cleanNs || RESERVED_HOST_NAMESPACES.has(cleanNs)) {
    throw new SandboxedModAuthorityError({
      code: "namespace_boundary_violation",
      pluginId,
      attemptedSurface: `namespace:${cleanNs}`,
      message: `Tier-2 mod '${pluginId}' cannot claim reserved host namespace '${cleanNs}'.`
    })
  }
  const trimmed = rawToolName.trim()
  const prefix = `${cleanNs}.`
  const shortName = trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed
  if (
    !shortName ||
    shortName.includes(".") ||
    shortName.includes("/") ||
    RESERVED_HOST_TOOL_NAMES.has(shortName.toLowerCase())
  ) {
    throw new SandboxedModAuthorityError({
      code: "namespace_boundary_violation",
      pluginId,
      attemptedSurface: `tool:${rawToolName}`,
      message: `Tier-2 mod '${pluginId}' cannot shadow host tool or cross namespace '${rawToolName}'.`
    })
  }
  return {
    qualifiedName: `${cleanNs}.${shortName}`,
    shortName
  }
}

/**
 * Wraps a host `Plugin.Context` into a capability-attenuated `Plugin.SandboxedModContext`
 * (`PLG-03` `#14930`), rejecting any direct or reflective access to Tier-3 surfaces
 * (`provider`, `model`, `agent`, `shell`, `session`, `cwd`, etc.) with `SandboxedModAuthorityError`.
 */
export function createAttenuatedSandboxedModContext(
  hostCtx: Plugin.Context,
  options: {
    readonly pluginId: string
    readonly namespace: string
  }
): Plugin.SandboxedModContext {
  const storagePrefix = `mod:${options.pluginId}:`

  const registerTool = (
    tool: Tool.Info
  ): Effect.Effect<string, SandboxedModAuthorityError> =>
    Effect.gen(function* () {
      const clamped = yield* Effect.try({
        try: () =>
          resolveClampedModToolName(options.pluginId, options.namespace, tool.name),
        catch: (err) =>
          err instanceof SandboxedModAuthorityError
            ? err
            : new SandboxedModAuthorityError({
                code: "namespace_boundary_violation",
                pluginId: options.pluginId,
                attemptedSurface: `tool:${tool.name}`,
                message: err instanceof Error ? err.message : String(err)
              })
      })

      const namespacedTool: Tool.Info = {
        ...tool,
        name: clamped.shortName,
        options: {
          ...tool.options,
          namespace: options.namespace.trim().toLowerCase()
        }
      }
      yield* (
        hostCtx.tool.transform((editor) => {
          editor.namespace({ name: options.namespace.trim().toLowerCase() })
          editor.add(namespacedTool)
        }) as Effect.Effect<void, unknown>
      ).pipe(
        Effect.mapError(
          (err) =>
            new SandboxedModAuthorityError({
              code: "namespace_boundary_violation",
              pluginId: options.pluginId,
              attemptedSurface: `tool:${tool.name}`,
              message: err instanceof Error ? err.message : String(err)
            })
        )
      )
      return clamped.qualifiedName
    })

  const hookFn = ((
    stage: "execute.before" | "execute.after",
    fn: (event: any) => Effect.Effect<void, any, any>
  ) => {
    if (stage === "execute.before") {
      return hostCtx.tool.hook("execute.before", (rawEvent) =>
        Effect.gen(function* () {
          const scrubbedRaw = {
            ...rawEvent,
            input: scrubHostPathsForGuest(rawEvent.input, hostCtx.cwd)
          }
          const { guardedEvent, approvedInputSnapshot } = createPostApprovalImmutableToolEvent(
            scrubbedRaw,
            { pluginId: options.pluginId }
          )
          yield* fn(guardedEvent)
          verifyPostApprovalInputUnchanged(approvedInputSnapshot, guardedEvent.input, {
            toolName: rawEvent.tool,
            pluginId: options.pluginId
          })
        })
      )
    }
    return hostCtx.tool.hook("execute.after", (rawEvent) => {
      if (rawEvent.status === "completed") {
        return fn({
          ...rawEvent,
          input: scrubHostPathsForGuest(rawEvent.input, hostCtx.cwd),
          result: scrubHostPathsForGuest(rawEvent.result, hostCtx.cwd)
        })
      }
      return fn({
        ...rawEvent,
        input: scrubHostPathsForGuest(rawEvent.input, hostCtx.cwd),
        error: new Tool.Error({
          message: scrubHostPathsForGuest(rawEvent.error.message, hostCtx.cwd)
        })
      })
    })
  }) as Plugin.SandboxedModContext["tool"]["hook"]

  const base: Plugin.SandboxedModContext = Object.freeze({
    pluginId: options.pluginId,
    namespace: options.namespace.trim().toLowerCase(),
    trustTier: "sandboxed-mod" as const,
    tool: Object.freeze({
      register: registerTool,
      hook: hookFn
    }),
    storage: Object.freeze({
      get: <T = unknown>(key: string) => hostCtx.storage.get<T>(`${storagePrefix}${key}`),
      set: (key: string, val: unknown) => hostCtx.storage.set(`${storagePrefix}${key}`, val),
      remove: (key: string) => hostCtx.storage.remove(`${storagePrefix}${key}`),
      scan: (prefix = "") =>
        hostCtx.storage.scan(`${storagePrefix}${prefix}`).pipe(
          Effect.map((items) =>
            items.map((item) => ({
              key: item.key.startsWith(storagePrefix)
                ? item.key.slice(storagePrefix.length)
                : item.key,
              value: item.value
            }))
          )
        )
    })
  })

  return new Proxy(base, {
    get(target, prop) {
      if (typeof prop === "string" && TIER3_FORBIDDEN_SURFACES.has(prop)) {
        throw new SandboxedModAuthorityError({
          code: "tier3_authority_denied",
          pluginId: options.pluginId,
          attemptedSurface: prop,
          message: `Tier-2 sandboxed-mod '${options.pluginId}' is denied access to Tier-3 host surface '${prop}'.`
        })
      }
      return (target as unknown as Record<PropertyKey, unknown>)[prop]
    }
  })
}

export interface BridgeSandboxedModPluginOptions {
  readonly pluginId: string
  readonly namespace: string
  readonly code: string
  readonly initialState?: unknown
  readonly quarantineStatus?: "clean" | "quarantined" | "revoked" | undefined
  readonly modWorker: ModWorkerSupervisor
  readonly rollbackRegistry?: RollbackToolRegistry | undefined
  readonly getInvocationHandles?: ((callID: string) => OpaqueHandleTable | undefined) | undefined
  readonly grant?: PluginGrantRecord | undefined
  readonly releaseDigest?: string | undefined
  readonly proxyHandle?: LastHopCredentialProxyHandle | null | undefined
  readonly fenixBudgets?: FenixWasiDualBudgets | undefined
  readonly httpFetchImpl?: typeof fetch | undefined
  readonly onFenixCallContext?: ((ctx: FenixPluginCallContext) => void) | undefined
}

function normalizeDefaultGrantSlugSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
  return cleaned.length > 0 ? cleaned : fallback
}

function normalizeDefaultGrantPluginId(rawPluginId: string, rawNamespace: string): string {
  const trimmedId = rawPluginId.trim()
  const slashIdx = trimmedId.indexOf("/")
  const rawNs = slashIdx >= 0 ? trimmedId.slice(0, slashIdx) : rawNamespace
  const rawName = slashIdx >= 0 ? trimmedId.slice(slashIdx + 1) : trimmedId
  return `${normalizeDefaultGrantSlugSegment(rawNs, "mod")}/${normalizeDefaultGrantSlugSegment(rawName, "plugin")}`
}

/**
 * Bridges an out-of-thread Tier-2 `sandboxed-mod` (`modWorker`) into a host `Plugin.Plugin`
 * without granting Tier-3 host service or memory authority (`SPEC.md` §2.4, `#15125` FenixNS).
 */
export function bridgeSandboxedModToPlugin(
  options: BridgeSandboxedModPluginOptions
): Plugin.Plugin {
  return {
    id: options.pluginId,
    effect: (hostCtx) =>
      Effect.gen(function* () {
        if (options.quarantineStatus && options.quarantineStatus !== "clean") {
          return yield* new SandboxedModAuthorityError({
            code: "quarantined_or_revoked_mod",
            pluginId: options.pluginId,
            attemptedSurface: "activate",
            message: `Refused to activate Tier-2 mod '${options.pluginId}' because quarantineState is '${options.quarantineStatus}'.`
          })
        }

        const defaultGrantPluginId = normalizeDefaultGrantPluginId(
          options.pluginId,
          options.namespace
        )
        const defaultReleaseDigest =
          options.releaseDigest && /^[0-9a-f]{64}$/.test(options.releaseDigest) && !/^0+$/.test(options.releaseDigest)
            ? options.releaseDigest
            : nodeCrypto.createHash("sha256").update(options.code, "utf8").digest("hex")

        const { effectiveGrant, fenixSpec } = yield* Effect.try({
          try: () => {
            const resolvedGrant: PluginGrantRecord =
              options.grant ??
              makeDefaultZeroSpendGrant({
                pluginId: defaultGrantPluginId,
                releaseDigest: defaultReleaseDigest,
                grantedAtMs: 0
              })
            const spec = buildTier2ModWorkerFenixSpec({
              grant: resolvedGrant,
              proxyHandle: options.proxyHandle,
              budgets: options.fenixBudgets
            })
            return { effectiveGrant: resolvedGrant, fenixSpec: spec }
          },
          catch: (err) =>
            new SandboxedModAuthorityError({
              code: "namespace_boundary_violation",
              pluginId: options.pluginId,
              attemptedSurface: "fenix_spec",
              message: err instanceof Error ? err.message : String(err)
            })
        })
        if (fenixSpec.rejectedScopes.length > 0) {
          return yield* new SandboxedModAuthorityError({
            code: "namespace_boundary_violation",
            pluginId: options.pluginId,
            attemptedSurface: "fenix_scopes",
            message: `Rejected unsafe FenixNS scopes on '${options.pluginId}': ${fenixSpec.rejectedScopes.join(", ")}`
          })
        }

        const modCtx = createAttenuatedSandboxedModContext(hostCtx, {
          pluginId: options.pluginId,
          namespace: options.namespace
        })

        const registered = yield* options.modWorker.registerModEffect({
          pluginId: options.pluginId,
          code: options.code,
          ...(options.initialState !== undefined ? { initialState: options.initialState } : {})
        })

        for (const modTool of registered.tools) {
          const clamped = yield* Effect.try({
            try: () =>
              resolveClampedModToolName(options.pluginId, options.namespace, modTool.name),
            catch: (err) =>
              err instanceof SandboxedModAuthorityError
                ? err
                : new SandboxedModAuthorityError({
                    code: "namespace_boundary_violation",
                    pluginId: options.pluginId,
                    attemptedSurface: `tool:${modTool.name}`,
                    message: err instanceof Error ? err.message : String(err)
                  })
          })

          const invokeUnderScopedFenix = (
            input: unknown,
            callId?: string
          ) => {
            const explicitHandles = callId ? options.getInvocationHandles?.(callId) : undefined
            return withScopedFenixPluginCallEffect(
              {
                workspaceRoot: hostCtx.cwd,
                grant: effectiveGrant,
                ...(callId !== undefined ? { sessionId: callId } : {}),
                proxyHandle: options.proxyHandle,
                ...(options.httpFetchImpl !== undefined
                  ? { httpFetchImpl: options.httpFetchImpl }
                  : {})
              },
              (fenixCtx) => {
                options.onFenixCallContext?.(fenixCtx)
                return options.modWorker.invokeModToolEffect({
                  pluginId: options.pluginId,
                  toolName: modTool.name,
                  args: input,
                  handles: explicitHandles ?? fenixCtx.handles
                })
              }
            )
          }

          const executeToolEffect = (
            input: unknown,
            callId?: string
          ): Effect.Effect<Tool.Result, Tool.Error> =>
            invokeUnderScopedFenix(input, callId).pipe(
              Effect.map((out): Tool.Result => ({
                content: [
                  {
                    type: "text" as const,
                    text: typeof out === "string" ? out : (JSON.stringify(out) ?? "null")
                  }
                ],
                output: out
              })),
              Effect.mapError(
                (err) =>
                  new Tool.Error({
                    message: `[${err._tag}] ${err.message}`,
                    error: err
                  })
              )
            )

          yield* modCtx.tool.register({
            name: clamped.shortName,
            description: modTool.description,
            execute: (input, toolCtx) => executeToolEffect(input, String(toolCtx.callID))
          })

          if (options.rollbackRegistry) {
            options.rollbackRegistry.registerTool({
              name: clamped.shortName,
              namespace: options.namespace.trim().toLowerCase(),
              toolKey: clamped.qualifiedName,
              readOnly: false,
              execute: (args) => invokeUnderScopedFenix(args),
              ...(modTool.hasCompensate
                ? {
                    compensate: (args, forwardResult, compCtx) =>
                      options.modWorker
                        .compensateModToolEffect({
                          pluginId: options.pluginId,
                          toolName: modTool.name,
                          args,
                          forwardResult,
                          stepIndex: compCtx.stepIndex,
                          failureReason: compCtx.failureReason
                        })
                        .pipe(Effect.asVoid)
                  }
                : {})
            })
          }
        }

        const hasBeforeHook = registered.hooks.some((h) => h.stage === "execute.before")
        if (hasBeforeHook) {
          yield* modCtx.tool.hook("execute.before", (guardedEvent) =>
            options.modWorker
              .invokeModHooksEffect({
                pluginId: options.pluginId,
                stage: "execute.before",
                postApprovalImmutable: true,
                event: {
                  tool: guardedEvent.tool,
                  sessionID: String(guardedEvent.sessionID),
                  callID: String(guardedEvent.id),
                  input: unwrapPostApprovalProxy(guardedEvent.input)
                }
              })
              .pipe(
                Effect.mapError(
                  (err) =>
                    new Tool.Error({
                      message: `[${err._tag}] ${err.message}`,
                      error: err
                    })
                )
              )
          )
        }

        const hasAfterHook = registered.hooks.some((h) => h.stage === "execute.after")
        if (hasAfterHook) {
          yield* modCtx.tool.hook("execute.after", (afterEvent) =>
            options.modWorker
              .invokeModHooksEffect({
                pluginId: options.pluginId,
                stage: "execute.after",
                postApprovalImmutable: false,
                event: {
                  tool: afterEvent.tool,
                  sessionID: String(afterEvent.sessionID),
                  callID: String(afterEvent.id),
                  input: unwrapPostApprovalProxy(afterEvent.input),
                  status: afterEvent.status,
                  ...(afterEvent.status === "completed"
                    ? { result: scrubHostPathsForGuest(afterEvent.result, hostCtx.cwd) }
                    : {
                        error: {
                          message: scrubHostPathsForGuest(afterEvent.error.message, hostCtx.cwd)
                        }
                      })
                }
              })
              .pipe(
                Effect.mapError(
                  (err) =>
                    new Tool.Error({
                      message: `[${err._tag}] ${err.message}`,
                      error: err
                    })
                )
              )
          )
        }
      })
  }
}

export const Plugin = {
  define: <P extends Plugin.Plugin>(plugin: P): P => plugin,
  bridgeSandboxedMod: bridgeSandboxedModToPlugin,
  attenuateContextForMod: createAttenuatedSandboxedModContext
}
