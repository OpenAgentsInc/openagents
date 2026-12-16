/**
 * Layer 1 — Fail-closed Tool contract and prompt-cache-stable tool pool assembly.
 *
 * Built-in tools and dynamic MCP/plugin tools are sorted in two separate partitions so
 * attaching or removing an MCP server never interleaves with built-in tools and breaks
 * the static prompt-cache prefix.
 */
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

export const ToolOrigin = Schema.Literals(["builtin", "mcp", "plugin"])
export type ToolOrigin = typeof ToolOrigin.Type

export const ToolBackgrounding = Schema.Literals(["never", "optional", "default"])
export type ToolBackgrounding = typeof ToolBackgrounding.Type

export interface ToolExecutionContext {
  readonly cwd: string
  readonly sessionId: string
  readonly agentId: string
  readonly model?: string | undefined
  readonly modelLabel?: string | undefined
  readonly provider?: string | undefined
  readonly mode?: string | undefined
  readonly endpointBaseUrl?: string | undefined
  readonly signal?: AbortSignal | undefined
}

export interface ToolContract<
  InputSchema extends Schema.Top = Schema.Top,
  Output = unknown,
  E = never,
  R = never
> {
  readonly name: string
  readonly description: string
  readonly origin: ToolOrigin
  readonly inputSchema: InputSchema
  readonly shouldDefer: boolean
  readonly backgrounding: ToolBackgrounding
  readonly remoteExecution: boolean
  readonly isEnabled: () => boolean
  readonly isConcurrencySafe: (input: InputSchema["Type"]) => boolean
  readonly isReadOnly: (input: InputSchema["Type"]) => boolean
  readonly isDestructive: (input: InputSchema["Type"]) => boolean
  readonly userFacingName: (input?: InputSchema["Type"]) => string
  readonly execute: (
    input: InputSchema["Type"],
    context: ToolExecutionContext
  ) => Effect.Effect<Output, E, R>
}

export interface DefineToolOptions<InputSchema extends Schema.Top, Output, E = never, R = never> {
  readonly name: string
  readonly description: string
  readonly origin?: ToolOrigin
  readonly inputSchema: InputSchema
  readonly shouldDefer?: boolean
  readonly backgrounding?: ToolBackgrounding
  readonly remoteExecution?: boolean
  readonly isEnabled?: () => boolean
  readonly isConcurrencySafe?: (input: InputSchema["Type"]) => boolean
  readonly isReadOnly?: (input: InputSchema["Type"]) => boolean
  readonly isDestructive?: (input: InputSchema["Type"]) => boolean
  readonly userFacingName?: (input?: InputSchema["Type"]) => string
  readonly execute: (
    input: InputSchema["Type"],
    context: ToolExecutionContext
  ) => Effect.Effect<Output, E, R>
}

export const TOOL_CONTRACT_DEFAULTS = {
  origin: "builtin" as const,
  shouldDefer: false,
  backgrounding: "never" as const,
  remoteExecution: false,
  isEnabled: (): boolean => true,
  isConcurrencySafe: (): boolean => false,
  isReadOnly: (): boolean => false,
  isDestructive: (): boolean => false
} as const

/**
 * Construct a ToolContract with fail-closed safety and concurrency defaults.
 * Tools must explicitly opt in to parallel execution (`isConcurrencySafe`) and
 * read-only classification (`isReadOnly`).
 */
export function defineTool<InputSchema extends Schema.Top, Output, E = never, R = never>(
  options: DefineToolOptions<InputSchema, Output, E, R>
): ToolContract<InputSchema, Output, E, R> {
  return {
    name: options.name,
    description: options.description,
    origin: options.origin ?? TOOL_CONTRACT_DEFAULTS.origin,
    inputSchema: options.inputSchema,
    shouldDefer: options.shouldDefer ?? TOOL_CONTRACT_DEFAULTS.shouldDefer,
    backgrounding: options.backgrounding ?? TOOL_CONTRACT_DEFAULTS.backgrounding,
    remoteExecution: options.remoteExecution ?? TOOL_CONTRACT_DEFAULTS.remoteExecution,
    isEnabled: options.isEnabled ?? TOOL_CONTRACT_DEFAULTS.isEnabled,
    isConcurrencySafe: options.isConcurrencySafe ?? TOOL_CONTRACT_DEFAULTS.isConcurrencySafe,
    isReadOnly: options.isReadOnly ?? TOOL_CONTRACT_DEFAULTS.isReadOnly,
    isDestructive: options.isDestructive ?? TOOL_CONTRACT_DEFAULTS.isDestructive,
    userFacingName: options.userFacingName ?? (() => options.name),
    execute: options.execute
  }
}

const compareByName = (a: { readonly name: string }, b: { readonly name: string }): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0

/**
 * Assemble the active tool pool in deterministic, prompt-cache-preserving order:
 * 1. Enabled built-in tools sorted lexicographically by name.
 * 2. Enabled dynamic (MCP/plugin) tools sorted lexicographically by name.
 *
 * Keeping the two partitions disjoint guarantees that dynamic servers never shift
 * built-in tool bytes inside the cached prompt prefix.
 */
export function assembleToolPool<T extends Pick<ToolContract, "name" | "origin" | "isEnabled">>(
  tools: ReadonlyArray<T>,
  deniedToolNames: ReadonlySet<string> = new Set()
): ReadonlyArray<T> {
  const builtins: Array<T> = []
  const dynamic: Array<T> = []

  for (const tool of tools) {
    if (!tool.isEnabled() || deniedToolNames.has(tool.name)) continue
    if (tool.origin === "builtin") {
      builtins.push(tool)
    } else {
      dynamic.push(tool)
    }
  }

  builtins.sort(compareByName)
  dynamic.sort(compareByName)
  return [...builtins, ...dynamic]
}
