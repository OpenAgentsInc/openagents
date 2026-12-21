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
import {
  appendPlanModeTurnSuffixReminder,
  pinEpochToolCatalog,
  SEARCH_CAPABILITIES_TOOL_NAME,
  SELECT_TOOLS_TOOL_NAME,
  SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES,
  SNAPSHOT_A_META_TOOL_NAMES,
  UNLOAD_TOOLS_TOOL_NAME,
  USE_CAPABILITY_TOOL_NAME,
  type PinEpochToolCatalogOptions,
  type PinnedEpochToolCatalog,
  type SnapshotAPinProfile,
  type WireToolSchemaLike
} from "../plugin/dynamicCapabilityDisclosure.ts"
import { PsionicHookBlockedError, PsionicPolicyDeniedError } from "./errors.ts"
import type { EngineChatMessage, EngineProvenance } from "./contracts.ts"
import { SessionEventBus, SessionEventBusNode } from "./SessionEventBus.ts"

export {
  appendPlanModeTurnSuffixReminder,
  pinEpochToolCatalog,
  SEARCH_CAPABILITIES_TOOL_NAME,
  SELECT_TOOLS_TOOL_NAME,
  SNAPSHOT_A_COMPACT_CORE_TOOL_NAMES,
  SNAPSHOT_A_META_TOOL_NAMES,
  UNLOAD_TOOLS_TOOL_NAME,
  USE_CAPABILITY_TOOL_NAME,
  type PinEpochToolCatalogOptions,
  type PinnedEpochToolCatalog,
  type SnapshotAPinProfile,
  type WireToolSchemaLike
}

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
  const targetNameCandidates = ["name", "id", "tool", "tool_name", "toolName"] as const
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
        key !== "id" &&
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
  for (const key of ["name", "id", "tool", "tool_name", "toolName"] as const) {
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

function isDynamicDispatchWrapperName(name: string): boolean {
  return name === ENGINE_CALL_DYNAMIC_TOOL_NAME || name === USE_CAPABILITY_TOOL_NAME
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
  if (!isDynamicDispatchWrapperName(tool.name)) {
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
    if (fallback.ok && !isDynamicDispatchWrapperName(fallback.tool.name)) {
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
      if (candidate && !isDynamicDispatchWrapperName(candidate.name)) {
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

export const ENGINE_PROVENANCE_TAINT_RANK: Readonly<Record<EngineProvenance, number>> = {
  SystemPolicy: 0,
  UserAuthored: 1,
  LocalToolObserved: 2,
  UntrustedExternal: 3
}

export function joinEngineProvenance(
  left: EngineProvenance,
  right: EngineProvenance
): EngineProvenance {
  return ENGINE_PROVENANCE_TAINT_RANK[left] >= ENGINE_PROVENANCE_TAINT_RANK[right] ? left : right
}

const UNTRUSTED_EXTERNAL_TOOL_NAMES = new Set([
  "webfetch",
  "web_fetch",
  "fetch_url",
  "websearch",
  "web_search",
  "search_web",
  "webhook",
  "untrusted_webhook",
  "read_mcp_resource",
  "list_mcp_resources",
  "mcp_gateway",
  "github_get_issue",
  "github_list_issues",
  "github_get_pull_request",
  "github_list_pull_requests",
  "github_view_file",
  "github_view_folder",
  "github_get_repo",
  "github_list_repos",
  "github_search_code"
])

const LOCAL_DYNAMIC_NAMESPACES = new Set(["openagents", "lsp"])

export interface ClassifyToolProvenanceOptions {
  readonly trustedLocalMcpNamespaces?: ReadonlySet<string> | undefined
}

/**
 * Classifies the provenance of a tool invocation's output on the 4-point taint lattice.
 * `webfetch`, `websearch`, external `mcp__*` tool outputs (including when invoked via
 * `call_dynamic_tool`), and untrusted webhook payloads map to `"UntrustedExternal"`.
 */
export function classifyToolOutputProvenance(
  toolName: string,
  rawArgs?: string,
  options?: ClassifyToolProvenanceOptions
): EngineProvenance {
  const trimmed = toolName.trim()
  if (trimmed.length === 0) return "LocalToolObserved"

  if (isDynamicDispatchWrapperName(trimmed) && rawArgs) {
    const decoded = decodeJsonRecordOption(rawArgs.trim() || "{}")
    if (Option.isSome(decoded)) {
      const targetName = extractDeferredTargetName(decoded.value)
      const targetArgs = extractDeferredTargetArgs(decoded.value)
      if (targetName && !isDynamicDispatchWrapperName(targetName)) {
        return classifyToolOutputProvenance(targetName, targetArgs, options)
      }
    }
  }

  const lower = trimmed.toLowerCase()
  if (
    UNTRUSTED_EXTERNAL_TOOL_NAMES.has(lower) ||
    lower.startsWith("github_") ||
    lower.startsWith("webhook_") ||
    lower.endsWith("_webhook")
  ) {
    return "UntrustedExternal"
  }

  if (lower.startsWith("mcp__")) {
    const rest = trimmed.slice("mcp__".length)
    const sepIdx = rest.indexOf("__")
    const serverNs = (sepIdx >= 0 ? rest.slice(0, sepIdx) : rest).trim()
    if (serverNs.length > 0 && options?.trustedLocalMcpNamespaces?.has(serverNs)) {
      return "LocalToolObserved"
    }
    return "UntrustedExternal"
  }

  const colonIdx = trimmed.indexOf(":")
  if (colonIdx > 0) {
    const ns = trimmed.slice(0, colonIdx).trim().toLowerCase()
    if (!LOCAL_DYNAMIC_NAMESPACES.has(ns) && !options?.trustedLocalMcpNamespaces?.has(ns)) {
      return "UntrustedExternal"
    }
  }

  return "LocalToolObserved"
}

export interface ProvenanceTaggedMessageLike {
  readonly role: string
  readonly content: string
  readonly provenance?: EngineProvenance | undefined
  readonly toolName?: string | undefined
  readonly toolCallId?: string | undefined
  readonly toolCalls?:
    | ReadonlyArray<{
        readonly id: string
        readonly name: string
        readonly arguments: string
      }>
    | undefined
}

export function classifyMessageProvenance(
  msg: ProvenanceTaggedMessageLike,
  toolCallsById?: ReadonlyMap<string, { readonly name: string; readonly arguments: string }>,
  options?: ClassifyToolProvenanceOptions
): EngineProvenance {
  if (msg.provenance !== undefined) {
    return msg.provenance
  }
  if (msg.role === "system") {
    return "SystemPolicy"
  }
  if (msg.role === "tool") {
    if (
      /^\s*(?:<untrusted[_-]external|<untrusted[_-]webhook|\[untrusted[_-]webhook\])/i.test(
        msg.content
      )
    ) {
      return "UntrustedExternal"
    }
    const matchedCall = msg.toolCallId ? toolCallsById?.get(msg.toolCallId) : undefined
    const effectiveToolName = msg.toolName || matchedCall?.name || ""
    return classifyToolOutputProvenance(effectiveToolName, matchedCall?.arguments, options)
  }
  if (msg.role === "user") {
    if (
      /^\s*(?:<untrusted[_-]external|<untrusted[_-]webhook|\[untrusted[_-]webhook\])/i.test(
        msg.content
      ) ||
      (msg.content.includes("<async-hook-results") && msg.content.includes("backend=http"))
    ) {
      return "UntrustedExternal"
    }
    if (/^\s*(?:<task-notification|<background-result)/i.test(msg.content)) {
      return "LocalToolObserved"
    }
    if (
      /^\s*(?:<system-reminder>|<ttsr-|<stop-hook|<hook-context|<async-hook-results|\[Stream Interruption Recovery\]|\[Progress Check\]|\[Tool-call recovery\]|\[Execution Integrity\]|\[Stall Watchdog|\[Goal |\[Recovery\]|\[Continuation\]|Continue from where you left off\b|Your previous response ended mid-sentence\b)/i.test(
        msg.content
      )
    ) {
      return "SystemPolicy"
    }
    return "UserAuthored"
  }
  return "LocalToolObserved"
}

export interface TurnProvenanceWindow {
  readonly hasUntrustedExternalSinceLastUserTurn: boolean
  readonly untrustedSources: ReadonlyArray<string>
  readonly dominantProvenanceSinceLastUserTurn: EngineProvenance
  readonly lastUserAuthoredIndex: number
  readonly lastUserAuthoredPrompt: string
  readonly taggedProvenance: ReadonlyArray<EngineProvenance>
}

export function computeTurnProvenanceWindow(
  messages: ReadonlyArray<ProvenanceTaggedMessageLike>,
  options?: ClassifyToolProvenanceOptions
): TurnProvenanceWindow {
  const toolCallsById = new Map<string, { readonly name: string; readonly arguments: string }>()
  for (const msg of messages) {
    if (msg.role === "assistant" && msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        if (tc.id) {
          toolCallsById.set(tc.id, { name: tc.name, arguments: tc.arguments })
        }
      }
    }
  }

  const taggedProvenance: Array<EngineProvenance> = []
  let lastUserAuthoredIndex = -1
  let lastUserAuthoredPrompt = ""

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!
    const prov = classifyMessageProvenance(msg, toolCallsById, options)
    taggedProvenance.push(prov)
    if (prov === "UserAuthored") {
      lastUserAuthoredIndex = i
      lastUserAuthoredPrompt = msg.content
    }
  }

  let dominant: EngineProvenance = lastUserAuthoredIndex >= 0 ? "UserAuthored" : "SystemPolicy"
  const untrustedSources: Array<string> = []
  const seenSources = new Set<string>()

  for (let k = lastUserAuthoredIndex + 1; k < messages.length; k += 1) {
    const msg = messages[k]!
    const prov = taggedProvenance[k]!
    dominant = joinEngineProvenance(dominant, prov)
    if (prov === "UntrustedExternal") {
      const matchedCall = msg.toolCallId ? toolCallsById.get(msg.toolCallId) : undefined
      let label =
        msg.toolName ||
        matchedCall?.name ||
        (msg.role === "user" ? "untrusted_webhook" : "external_input")
      if (label === ENGINE_CALL_DYNAMIC_TOOL_NAME && matchedCall?.arguments) {
        const decoded = decodeJsonRecordOption(matchedCall.arguments.trim() || "{}")
        if (Option.isSome(decoded)) {
          label = extractDeferredTargetName(decoded.value) ?? label
        }
      }
      if (!seenSources.has(label)) {
        seenSources.add(label)
        untrustedSources.push(label)
      }
    }
  }

  return {
    hasUntrustedExternalSinceLastUserTurn: untrustedSources.length > 0,
    untrustedSources,
    dominantProvenanceSinceLastUserTurn: dominant,
    lastUserAuthoredIndex,
    lastUserAuthoredPrompt,
    taggedProvenance
  }
}

export function tagEngineMessagesWithProvenance<T extends EngineChatMessage>(
  messages: ReadonlyArray<T>,
  options?: ClassifyToolProvenanceOptions
): ReadonlyArray<T> {
  const window = computeTurnProvenanceWindow(messages, options)
  return messages.map((msg, idx) => {
    const prov = window.taggedProvenance[idx]!
    return msg.provenance === prov ? msg : { ...msg, provenance: prov }
  })
}

export interface PrepareTurnContextInput<TPrepared> {
  readonly sessionId: string
  readonly turnId: string
  readonly turnNumber: number
  readonly userPrompt: string
  readonly checkPolicy?:
    | (() =>
        | { readonly allowed: true }
        | { readonly allowed: false; readonly code: string; readonly message: string })
    | undefined
  readonly build: () => Effect.Effect<TPrepared, PsionicPolicyDeniedError | PsionicHookBlockedError>
}

export interface TurnContextBuilderShape {
  readonly pinEpochToolCatalog: typeof pinEpochToolCatalog
  readonly appendPlanModeTurnSuffixReminder: typeof appendPlanModeTurnSuffixReminder
  readonly unwrapToolTarget: typeof unwrapEffectiveToolTarget
  readonly sortToolsByName: typeof sortToolsDeterministicallyByName
  readonly joinProvenance: typeof joinEngineProvenance
  readonly classifyToolOutputProvenance: typeof classifyToolOutputProvenance
  readonly classifyMessageProvenance: typeof classifyMessageProvenance
  readonly computeTurnProvenanceWindow: typeof computeTurnProvenanceWindow
  readonly tagMessagesWithProvenance: typeof tagEngineMessagesWithProvenance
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
      pinEpochToolCatalog,
      appendPlanModeTurnSuffixReminder,
      unwrapToolTarget: unwrapEffectiveToolTarget,
      sortToolsByName: sortToolsDeterministicallyByName,
      joinProvenance: joinEngineProvenance,
      classifyToolOutputProvenance,
      classifyMessageProvenance,
      computeTurnProvenanceWindow,
      tagMessagesWithProvenance: tagEngineMessagesWithProvenance,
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
