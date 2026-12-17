/**
 * Prompt, instruction, and tool-surface assembly (`TurnContextBuilder`) for `PsionicEngine`.
 *
 * Preserves the deterministic 12-tool local PQ4A static KV-cache prefix (+ `get_dynamic_tools`
 * and `call_dynamic_tool` deferred meta-tools = 14 wire tools in lean non-plan mode) and
 * unwraps `call_dynamic_tool` targets (`permTarget.effectiveTool`) so permissions, hooks,
 * `FileStateCache`, and turn snapshots inspect the real underlying tool.
 *
 * Pure local core — zero cloud, remote, or third-party provider imports.
 */
import { makeLocationNode } from "@openagentsinc/shared/effect"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { PsionicHookBlockedError, PsionicPolicyDeniedError } from "./errors.ts"
import { SessionEventBus, SessionEventBusNode } from "./SessionEventBus.ts"

export const ENGINE_GET_DYNAMIC_TOOLS_NAME = "get_dynamic_tools" as const
export const ENGINE_CALL_DYNAMIC_TOOL_NAME = "call_dynamic_tool" as const

/**
 * Deterministic 12-tool local PQ4A static core tool surface (sorted alphabetically on wire).
 * When deferred dynamic tools are present in `lean` mode (`depth === 0`), `call_dynamic_tool`
 * and `get_dynamic_tools` join this sorted set (`14` wire tools total).
 */
export const LOCAL_PQ4A_STATIC_CORE_TOOL_NAMES = [
  "agent",
  "bash",
  "edit",
  "glob",
  "grep",
  "list",
  "read",
  "todoread",
  "todowrite",
  "webfetch",
  "websearch",
  "write"
] as const

const JsonRecordFromString = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeJsonRecordOption = Schema.decodeUnknownOption(JsonRecordFromString)

export interface EngineToolCallLike {
  readonly id: string
  readonly name: string
  readonly arguments: string
}

export interface EngineSummarizableTool {
  readonly name: string
  readonly summarizeArgs: (rawArgs: string) => string
}

export interface ResolvedEffectiveToolTarget<TTool extends EngineSummarizableTool> {
  readonly effectiveTool: TTool
  readonly effectiveName: string
  readonly effectiveSummary: string
  readonly effectiveRawArgs: string
  readonly unwrappedFromDynamic: boolean
}

function extractDeferredTargetArgs(parsedOuter: Record<string, unknown>): string | undefined {
  const targetNameCandidates = ["name", "tool", "tool_name", "toolName"] as const
  let targetName = ""
  for (const key of targetNameCandidates) {
    const val = parsedOuter[key]
    if (typeof val === "string" && val.trim().length > 0) {
      targetName = val.trim()
      break
    }
  }
  if (targetName.length === 0) return undefined

  const rawPayload =
    parsedOuter["arguments"] ?? parsedOuter["input"] ?? parsedOuter["args"] ?? parsedOuter["params"]
  if (rawPayload === undefined) {
    const flattened: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(parsedOuter)) {
      if (
        key !== "name" &&
        key !== "tool" &&
        key !== "tool_name" &&
        key !== "toolName" &&
        key !== "namespace"
      ) {
        flattened[key] = value
      }
    }
    return JSON.stringify(flattened)
  }
  if (typeof rawPayload === "string") {
    return rawPayload.trim().length > 0 ? rawPayload : "{}"
  }
  if (typeof rawPayload === "object" && rawPayload !== null && !Array.isArray(rawPayload)) {
    return JSON.stringify(rawPayload)
  }
  return undefined
}

function extractDeferredTargetName(parsedOuter: Record<string, unknown>): string | undefined {
  for (const key of ["name", "tool", "tool_name", "toolName"] as const) {
    const val = parsedOuter[key]
    if (typeof val === "string" && val.trim().length > 0) {
      const cleanName = val.trim()
      const ns = parsedOuter["namespace"]
      if (
        typeof ns === "string" &&
        ns.trim().length > 0 &&
        ns.trim() !== "openagents" &&
        !cleanName.startsWith("mcp__") &&
        !cleanName.includes(":")
      ) {
        return `mcp__${ns.trim()}__${cleanName}`
      }
      return cleanName
    }
  }
  return undefined
}

/**
 * Unwraps `call_dynamic_tool` into its underlying `effectiveTool` from `deferredCandidatePool`
 * (or `toolMap` fallback) so permission rules, `PreToolUse`/`PostToolUse` hooks, `FileStateCache`,
 * and pre-edit `turnSnapshots` operate on the real target tool rather than the wrapper.
 */
export function unwrapEffectiveToolTarget<TTool extends EngineSummarizableTool>(input: {
  readonly call: EngineToolCallLike
  readonly tool: TTool
  readonly deferredCandidatePool: ReadonlyArray<TTool>
  readonly toolMap: ReadonlyMap<string, TTool>
  readonly customResolver?:
    | ((
        rawArgs: string,
        candidates: ReadonlyArray<TTool>
      ) =>
        | { readonly ok: true; readonly tool: TTool; readonly targetRawArgs: string }
        | { readonly ok: false })
    | undefined
}): ResolvedEffectiveToolTarget<TTool> {
  const { call, tool, deferredCandidatePool, toolMap, customResolver } = input
  if (tool.name !== ENGINE_CALL_DYNAMIC_TOOL_NAME) {
    return {
      effectiveTool: tool,
      effectiveName: tool.name,
      effectiveSummary: tool.summarizeArgs(call.arguments),
      effectiveRawArgs: call.arguments,
      unwrappedFromDynamic: false
    }
  }

  if (customResolver) {
    const primary = customResolver(call.arguments, deferredCandidatePool)
    if (primary.ok) {
      return {
        effectiveTool: primary.tool,
        effectiveName: primary.tool.name,
        effectiveSummary: primary.tool.summarizeArgs(primary.targetRawArgs),
        effectiveRawArgs: primary.targetRawArgs,
        unwrappedFromDynamic: true
      }
    }
    const fallback = customResolver(call.arguments, [...toolMap.values()])
    if (fallback.ok && fallback.tool.name !== ENGINE_CALL_DYNAMIC_TOOL_NAME) {
      return {
        effectiveTool: fallback.tool,
        effectiveName: fallback.tool.name,
        effectiveSummary: fallback.tool.summarizeArgs(fallback.targetRawArgs),
        effectiveRawArgs: fallback.targetRawArgs,
        unwrappedFromDynamic: true
      }
    }
  }

  const decoded = decodeJsonRecordOption(call.arguments.trim() || "{}")
  if (Option.isSome(decoded)) {
    const targetName = extractDeferredTargetName(decoded.value)
    const targetRawArgs = extractDeferredTargetArgs(decoded.value)
    if (targetName && targetRawArgs !== undefined) {
      const candidate =
        deferredCandidatePool.find((c) => c.name === targetName) ?? toolMap.get(targetName)
      if (candidate && candidate.name !== ENGINE_CALL_DYNAMIC_TOOL_NAME) {
        return {
          effectiveTool: candidate,
          effectiveName: candidate.name,
          effectiveSummary: candidate.summarizeArgs(targetRawArgs),
          effectiveRawArgs: targetRawArgs,
          unwrappedFromDynamic: true
        }
      }
    }
  }

  return {
    effectiveTool: tool,
    effectiveName: tool.name,
    effectiveSummary: tool.summarizeArgs(call.arguments),
    effectiveRawArgs: call.arguments,
    unwrappedFromDynamic: false
  }
}

/**
 * Canonically sort wire tool definitions by `name` (ASCII codepoint order) so MCP attach/detach
 * or registration order flaps never perturb the cached `/v1/chat/completions` `tools` prefix.
 */
export function sortToolsDeterministicallyByName<T extends { readonly name: string }>(
  tools: ReadonlyArray<T>
): ReadonlyArray<T> {
  return [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

export interface PrepareTurnContextInput<TPrepared> {
  readonly sessionId: string
  readonly turnId: string
  readonly turnNumber: number
  readonly userPrompt: string
  readonly checkPolicy?:
    | (() => { readonly allowed: true } | { readonly allowed: false; readonly code: string; readonly message: string })
    | undefined
  readonly build: () => Effect.Effect<TPrepared, PsionicPolicyDeniedError | PsionicHookBlockedError>
}

export interface TurnContextBuilderShape {
  readonly unwrapToolTarget: typeof unwrapEffectiveToolTarget
  readonly sortToolsByName: typeof sortToolsDeterministicallyByName
  readonly prepareTurnContext: <TPrepared>(
    input: PrepareTurnContextInput<TPrepared>
  ) => Effect.Effect<TPrepared, PsionicPolicyDeniedError | PsionicHookBlockedError>
}

export class TurnContextBuilder extends Context.Service<
  TurnContextBuilder,
  TurnContextBuilderShape
>()("@openagentsinc/agent/psionic-engine/TurnContextBuilder") {}

export const makeTurnContextBuilder = Effect.fn("PsionicEngine.TurnContextBuilder.make")(
  function* () {
    const bus = yield* SessionEventBus

    const prepareTurnContext = Effect.fn("PsionicEngine.TurnContextBuilder.prepareTurnContext")(
      function* <TPrepared>(input: PrepareTurnContextInput<TPrepared>) {
        if (input.checkPolicy) {
          const policyVerdict = input.checkPolicy()
          if (!policyVerdict.allowed) {
            return yield* new PsionicPolicyDeniedError({
              code: policyVerdict.code,
              message: policyVerdict.message
            })
          }
        }

        const prepared = yield* input.build()

        yield* bus.updateState((prev) => ({
          ...prev,
          sessionId: input.sessionId,
          status: "running",
          activeTurnId: input.turnId
        }))

        yield* bus.publish({
          sessionId: input.sessionId,
          kind: "turn.started",
          turnId: input.turnId,
          payload: {
            turnNumber: input.turnNumber,
            promptLength: input.userPrompt.length
          }
        })

        return prepared
      }
    )

    return TurnContextBuilder.of({
      unwrapToolTarget: unwrapEffectiveToolTarget,
      sortToolsByName: sortToolsDeterministicallyByName,
      prepareTurnContext
    })
  }
)

export const TurnContextBuilderLayer = Layer.effect(TurnContextBuilder, makeTurnContextBuilder())

export const TurnContextBuilderNode = makeLocationNode({
  service: TurnContextBuilder,
  layer: TurnContextBuilderLayer,
  deps: [SessionEventBusNode]
})
