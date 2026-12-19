/**
 * Layer 1 — Fail-closed Tool contract and prompt-cache-stable tool pool assembly.
 *
 * Built-in tools and dynamic MCP/plugin tools are sorted in two separate partitions so
 * attaching or removing an MCP server never interleaves with built-in tools and breaks
 * the static prompt-cache prefix.
 */
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import type { FileStateCache } from "@openagentsinc/agent/tools/fileStateCache.ts"
import { inlineNonRecursiveJsonSchemaDefs } from "@openagentsinc/agent/tools/inlineJsonSchema.ts"
import {
  isRepairableWorkspaceTool,
  repairToolInput,
  withToolInputRepair,
  type JsonSchemaLike
} from "@openagentsinc/agent/tools/toolInputRepair.ts"
import {
  validateToolParameters,
  type BackgroundBashLaunchResult,
  type BackgroundBashRequest,
  type ForegroundBashHandle,
  type WorkspaceToolParameters,
  type WorkspaceToolSandboxOptions
} from "@openagentsinc/agent/tools/workspaceTools.ts"
import type { AgentId, SessionId } from "./ids.ts"

export const ToolOrigin = Schema.Literals(["builtin", "mcp", "plugin"])
export type ToolOrigin = typeof ToolOrigin.Type

export const ToolBackgrounding = Schema.Literals(["never", "optional", "default"])
export type ToolBackgrounding = typeof ToolBackgrounding.Type

export const ToolReplayPolicy = Schema.Literals(["never", "safe"])
export type ToolReplayPolicy = typeof ToolReplayPolicy.Type

export type ToolModelOutput =
  | string
  | {
      readonly content: string
      readonly preview?: string | undefined
    }

export type ToolValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string }

export interface ToolExecutionContext {
  readonly cwd: string
  readonly sessionId: SessionId
  readonly agentId: AgentId
  readonly model?: string | undefined
  readonly modelLabel?: string | undefined
  readonly provider?: string | undefined
  readonly mode?: string | undefined
  readonly endpointBaseUrl?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly sandbox?: WorkspaceToolSandboxOptions | undefined
  readonly fileStateCache?: FileStateCache | undefined
  readonly scrubEnv?: boolean | undefined
  readonly envAllowlist?: ReadonlyArray<string> | undefined
  readonly backgroundBash?:
    | ((request: BackgroundBashRequest) => Promise<BackgroundBashLaunchResult>)
    | undefined
  readonly registerForegroundBash?: ((handle: ForegroundBashHandle) => () => void) | undefined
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
  readonly replay: ToolReplayPolicy
  readonly inputExamples?: ReadonlyArray<InputSchema["Type"]> | undefined
  readonly getJsonSchema: () => JsonSchemaLike
  readonly isEnabled: () => boolean
  readonly isConcurrencySafe: (input?: InputSchema["Type"]) => boolean
  readonly isReadOnly: (input?: InputSchema["Type"]) => boolean
  readonly isDestructive: (input?: InputSchema["Type"]) => boolean
  readonly validateInput?: (
    input: unknown,
    context: ToolExecutionContext
  ) => ToolValidationResult
  readonly userFacingName: (input?: InputSchema["Type"]) => string
  readonly toModelOutput?:
    | ((
        output: Output,
        input: InputSchema["Type"],
        context: ToolExecutionContext
      ) => ToolModelOutput)
    | undefined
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
  readonly replay?: ToolReplayPolicy
  readonly inputExamples?: ReadonlyArray<NoInfer<InputSchema["Type"]>>
  readonly isEnabled?: () => boolean
  readonly isConcurrencySafe?: (input?: InputSchema["Type"]) => boolean
  readonly isReadOnly?: (input?: InputSchema["Type"]) => boolean
  readonly isDestructive?: (input?: InputSchema["Type"]) => boolean
  readonly validateInput?: (
    input: unknown,
    context: ToolExecutionContext
  ) => ToolValidationResult
  readonly userFacingName?: (input?: NoInfer<InputSchema["Type"]>) => string
  readonly toModelOutput?: (
    output: NoInfer<Output>,
    input: NoInfer<InputSchema["Type"]>,
    context: ToolExecutionContext
  ) => ToolModelOutput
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
  replay: "never" as const,
  isEnabled: (): boolean => true,
  isConcurrencySafe: (): boolean => false,
  isReadOnly: (): boolean => false,
  isDestructive: (): boolean => false
} as const

export function compileContractJsonSchema(inputSchema: Schema.Top): JsonSchemaLike {
  try {
    const doc = Schema.toJsonSchemaDocument(inputSchema, {
      onExcessProperty: "error"
    })
    if (Object.keys(doc.definitions).length === 0) {
      return doc.schema as unknown as JsonSchemaLike
    }
    const rawWithDefs: Record<string, unknown> = {
      ...(doc.schema as unknown as Record<string, unknown>),
      $defs: doc.definitions
    }
    return inlineNonRecursiveJsonSchemaDefs(rawWithDefs) as unknown as JsonSchemaLike
  } catch {
    return { type: "object", additionalProperties: true }
  }
}

const validateRepairableSchema = (
  schema: JsonSchemaLike,
  input: unknown
): ToolValidationResult =>
  validateToolParameters(schema as unknown as WorkspaceToolParameters, input)

/**
 * Construct a ToolContract with fail-closed safety and concurrency defaults.
 * Tools must explicitly opt in to parallel execution (`isConcurrencySafe`) and
 * read-only classification (`isReadOnly`).
 */
export function defineTool<InputSchema extends Schema.Top, Output, E = never, R = never>(
  options: DefineToolOptions<InputSchema, Output, E, R>
): ToolContract<InputSchema, Output, E, R> {
  let cachedSchema: JsonSchemaLike | undefined
  const getJsonSchema = (): JsonSchemaLike => {
    if (!cachedSchema) {
      cachedSchema = compileContractJsonSchema(options.inputSchema)
    }
    return cachedSchema
  }

  return {
    name: options.name,
    description: options.description,
    origin: options.origin ?? TOOL_CONTRACT_DEFAULTS.origin,
    inputSchema: options.inputSchema,
    shouldDefer: options.shouldDefer ?? TOOL_CONTRACT_DEFAULTS.shouldDefer,
    backgrounding: options.backgrounding ?? TOOL_CONTRACT_DEFAULTS.backgrounding,
    remoteExecution: options.remoteExecution ?? TOOL_CONTRACT_DEFAULTS.remoteExecution,
    replay: options.replay ?? TOOL_CONTRACT_DEFAULTS.replay,
    ...(options.inputExamples !== undefined ? { inputExamples: options.inputExamples } : {}),
    getJsonSchema,
    isEnabled: options.isEnabled ?? TOOL_CONTRACT_DEFAULTS.isEnabled,
    isConcurrencySafe: options.isConcurrencySafe ?? TOOL_CONTRACT_DEFAULTS.isConcurrencySafe,
    isReadOnly: options.isReadOnly ?? TOOL_CONTRACT_DEFAULTS.isReadOnly,
    isDestructive: options.isDestructive ?? TOOL_CONTRACT_DEFAULTS.isDestructive,
    ...(options.validateInput !== undefined
      ? {
          validateInput: (input: unknown, context: ToolExecutionContext): ToolValidationResult => {
            const repaired = repairToolInput(input, getJsonSchema(), { toolName: options.name }).value
            return options.validateInput!(repaired, context)
          }
        }
      : {}),
    userFacingName: options.userFacingName ?? (() => options.name),
    ...(options.toModelOutput !== undefined ? { toModelOutput: options.toModelOutput } : {}),
    execute: (input, context) => {
      const repaired = repairToolInput<InputSchema["Type"]>(input, getJsonSchema(), {
        toolName: options.name
      }).value
      return options.execute(repaired, context)
    }
  }
}

const compareByName = (a: { readonly name: string }, b: { readonly name: string }): number =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0

/**
 * Assemble the active tool pool in deterministic, prompt-cache-preserving order with
 * `uniqBy("name")` collision protection and idempotent `ToolInputRepair` wrapping:
 * 1. Enabled built-in tools sorted lexicographically by name (built-ins ALWAYS win on collision).
 * 2. Enabled dynamic (MCP/plugin) tools sorted lexicographically by name (deduplicated against
 *    built-ins and earlier dynamic entries).
 *
 * Keeping the two partitions disjoint guarantees that dynamic servers never shift
 * built-in tool bytes inside the cached prompt prefix and can never shadow a built-in tool.
 */
export function assembleToolPool<T extends Pick<ToolContract, "name" | "origin" | "isEnabled">>(
  tools: ReadonlyArray<T>,
  deniedToolNames: ReadonlySet<string> = new Set()
): ReadonlyArray<T> {
  const builtins: Array<T> = []
  const dynamic: Array<T> = []
  const seenNames = new Set<string>()

  const wrapIfRepairable = (tool: T): T =>
    isRepairableWorkspaceTool(tool)
      ? withToolInputRepair(tool, validateRepairableSchema)
      : tool

  // Pass 1: built-ins always claim their names first so MCP/plugin tools can never shadow them.
  for (const tool of tools) {
    if (tool.origin !== "builtin") continue
    if (!tool.isEnabled() || deniedToolNames.has(tool.name) || seenNames.has(tool.name)) continue
    seenNames.add(tool.name)
    builtins.push(wrapIfRepairable(tool))
  }

  // Pass 2: dynamic (MCP/plugin) tools deduplicated by name.
  for (const tool of tools) {
    if (tool.origin === "builtin") continue
    if (!tool.isEnabled() || deniedToolNames.has(tool.name) || seenNames.has(tool.name)) continue
    seenNames.add(tool.name)
    dynamic.push(wrapIfRepairable(tool))
  }

  builtins.sort(compareByName)
  dynamic.sort(compareByName)
  return [...builtins, ...dynamic]
}
