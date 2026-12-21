/**
 * Layer 2 — Effect v4 streaming chat provider & model catalog for Psionic Code.
 * Local PQ4A (`:8093`) runs natively in `v0.2`; cloud/Anthropic wire lives behind `#capabilities/cloud`.
 */
import os from "node:os"
import { setTimeout as delayTimerMs } from "node:timers/promises"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FiberSet from "effect/FiberSet"
import * as Option from "effect/Option"
import * as Scheduler from "effect/Scheduler"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as Sse from "effect/encoding/Sse"
import * as ModelRetry from "@openagentsinc/agent/providers/modelRetry.ts"
import {
  repairPartialJson,
  repairPartialJsonObject
} from "@openagentsinc/agent/providers/partialJson.ts"
import { normalizeThoughtSignatureModelId } from "@openagentsinc/shared/vertex-thoughts.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import type { AnthropicSystemBlockLike } from "../capabilities/cloud.types.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import {
  CloudEndpointBlockedError,
  assertLocalPsionicEndpointUrl,
  isForbiddenCloudEndpointUrl
} from "../runtime/localInferenceGuard.ts"
import {
  isExperimentalMistral5NanoEnabled,
  isExperimentalMuseGlimmerEnabled
} from "../features.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import {
  discoverInstalledLocalPsionicModels,
  ensureLocalPsionicServer,
  getCachedPsionicServerInfo,
  inspectInstalledPq4aLoraCheckpoint,
  isPq4aLoraPath,
  localPsionicProviderName,
  normalizePsionicProbeCacheKey,
  probePsionicHealthGenerate,
  probePsionicServerInfo,
  probePsionicServerProps,
  type InstalledLocalPsionicModel,
  type PsionicHealthGenerateResult,
  type PsionicServerInfo
} from "./localPsionic.ts"
import { PSIONIC_CODE_NAME, PSIONIC_CODE_VERSION } from "../version.ts"
import {
  buildPsionicCoaxSymbols,
  resolvePsionicQwen4PrefixPrewarmUrl,
  type PsionicCoaxSymbolsPayload,
  type Qwen4WorkspaceContextSnippet
} from "@openagentsinc/agent/providers/qwen4WorkspaceContext.ts"
import {
  coerceQwen4XmlParameterValue,
  createQwen4XmlToolCallStreamNormalizer,
  extractQwen4ToolParamTypes,
  normalizePsionicQwen4ChatCompletionPayload,
  parsePsionicQwen4SseStatusLine,
  parsePsionicQwen4XmlToolCalls,
  wrapPsionicQwen4ResponseForToolCalls,
  type ParsedQwen4XmlToolCall,
  type ParseQwen4XmlToolCallsResult,
  type PsionicQwen4SseStatus,
  type Qwen4ParamPrimitiveType,
  type Qwen4ToolParamSchemaMap,
  type Qwen4XmlToolCallStreamDrainResult,
  type Qwen4XmlToolCallStreamNormalizer
} from "@openagentsinc/agent/providers/qwen4XmlToolCalls.ts"
import {
  DEFAULT_REASONING_EFFORT,
  ReasoningEffortProfile,
  readStoredPreferences
} from "./preferences.ts"
import type { ToolWireDefinition } from "../tools/workspaceTools.ts"
import { ToolCallId, TurnId } from "../contracts/ids.ts"
import {
  EngineProvenance,
  PsionicWireHarnessAction,
  PsionicWireHarnessTier
} from "@openagentsinc/agent/psionic-engine/contracts.ts"
import {
  CachedTokensDetails,
  ResponsesToolKind,
  StructuralTagSpecSchema,
  StructuralTagStructureSchema,
  buildResponsesRequestBody,
  createResponsesSseStateMachine,
  extractCustomToolInput,
  extractServerInfoSummary,
  extractUsageWithCacheTelemetry,
  clearResponsesServerInfoCache,
  getCachedResponsesServerInfoSummary,
  isPsionicWireV2Header,
  isResponsesPreviousNotFoundError,
  isStrictCompatibleJsonSchema,
  isStrictEligibleToolDefinition,
  isValidStructuralTagSpec,
  parsePsionicWireDecoderLine,
  parseResponsesNonStreamingPayload,
  parseResponsesSsePayload,
  probeServerInfoEndpoints,
  PSIONIC_WIRE_HEADER,
  PSIONIC_WIRE_V2,
  PsionicWireDecoderFrame,
  serializeResponsesInput,
  serializeResponsesTools,
  shouldEmitToolStrictFlag,
  wrapCustomToolInputAsArgumentsJson,
  type ProbedEndpointCapabilities,
  type ProbedServerInfoSummary,
  type ResponsesSseStateMachine,
  type SerializeWireToolsOptions,
  type StructuralTagSpec,
  type StructuralTagStructure
} from "./responsesWire.ts"

export {
  CachedTokensDetails,
  ResponsesToolKind,
  StructuralTagSpecSchema,
  StructuralTagStructureSchema,
  buildResponsesRequestBody,
  coerceQwen4XmlParameterValue,
  createQwen4XmlToolCallStreamNormalizer,
  createResponsesSseStateMachine,
  DEFAULT_REASONING_EFFORT,
  extractCustomToolInput,
  extractQwen4ToolParamTypes,
  extractServerInfoSummary,
  extractUsageWithCacheTelemetry,
  clearResponsesServerInfoCache,
  getCachedResponsesServerInfoSummary,
  isPsionicWireV2Header,
  isResponsesPreviousNotFoundError,
  isStrictCompatibleJsonSchema,
  isStrictEligibleToolDefinition,
  isValidStructuralTagSpec,
  normalizePsionicQwen4ChatCompletionPayload,
  parsePsionicQwen4SseStatusLine,
  parsePsionicQwen4XmlToolCalls,
  parsePsionicWireDecoderLine,
  parseResponsesNonStreamingPayload,
  parseResponsesSsePayload,
  probeServerInfoEndpoints,
  PSIONIC_WIRE_HEADER,
  PSIONIC_WIRE_V2,
  PsionicWireDecoderFrame,
  ReasoningEffortProfile,
  repairPartialJson,
  repairPartialJsonObject,
  serializeResponsesInput,
  serializeResponsesTools,
  shouldEmitToolStrictFlag,
  wrapCustomToolInputAsArgumentsJson,
  wrapPsionicQwen4ResponseForToolCalls,
  ModelRetry,
  type ParsedQwen4XmlToolCall,
  type ParseQwen4XmlToolCallsResult,
  type ProbedEndpointCapabilities,
  type ProbedServerInfoSummary,
  type PsionicQwen4SseStatus,
  type Qwen4ParamPrimitiveType,
  type Qwen4ToolParamSchemaMap,
  type Qwen4XmlToolCallStreamDrainResult,
  type Qwen4XmlToolCallStreamNormalizer,
  type ResponsesSseStateMachine,
  type SerializeWireToolsOptions,
  type StructuralTagSpec,
  type StructuralTagStructure
}

const NON_PSIONIC_THIRD_PARTY_PROVIDERS: ReadonlySet<string> = new Set([
  "anthropic",
  "openai",
  "openrouter",
  "fireworks",
  "opencode",
  "ollama",
  "lmstudio",
  "together",
  "groq",
  "mistral",
  "deepseek"
])

/**
 * Returns `true` when outbound `/v1/chat/completions` or `/v1/responses` requests should
 * advertise `X-Psionic-Wire: v2` (local Psionic loopback sidecars and OpenAgents Cloud
 * Psionic gateways; never Anthropic `/v1/messages` or third-party non-Psionic URLs).
 */
export function shouldNegotiatePsionicWireV2(
  endpoint: Pick<ChatEndpoint, "provider" | "protocol" | "baseUrl">
): boolean {
  if (endpoint.protocol === "anthropic") return false
  const providerLower = endpoint.provider.trim().toLowerCase()
  if (NON_PSIONIC_THIRD_PARTY_PROVIDERS.has(providerLower)) return false
  if (
    providerLower === "psionic" ||
    providerLower.startsWith("psionic-") ||
    providerLower === "openagents" ||
    cloudCapabilities.isApprovedOpenAgentsPsionicCloudUrl(endpoint.baseUrl)
  ) {
    return true
  }
  return isStrictLoopbackUrl(endpoint.baseUrl)
}

export function isLocalPsionicQwen4Endpoint(endpoint: { readonly provider: string }): boolean {
  return endpoint.provider === "psionic-pq4a" || endpoint.provider === "psionic-qwen4"
}

export function isLocalPsionicNemochonkEndpoint(endpoint: { readonly provider: string }): boolean {
  return endpoint.provider === "psionic-nemochonk"
}

export function isLocalPsionicGlimmerEndpoint(endpoint: { readonly provider: string }): boolean {
  return endpoint.provider === "psionic-glimmer"
}

export function isLocalPsionicMetalEndpoint(endpoint: { readonly provider: string }): boolean {
  return (
    isLocalPsionicQwen4Endpoint(endpoint) ||
    isLocalPsionicNemochonkEndpoint(endpoint) ||
    isLocalPsionicGlimmerEndpoint(endpoint)
  )
}

/** Returns concurrent slot cap for local Psionic Metal servers (`1` default unless `/props` > 1). */
export function resolveLocalEndpointSlotLimit(endpoint: {
  readonly provider: string
  readonly maxSlots?: number | undefined
}): number | undefined {
  if (!isLocalPsionicMetalEndpoint(endpoint)) return undefined
  return endpoint.maxSlots !== undefined && Number.isFinite(endpoint.maxSlots) && endpoint.maxSlots >= 1
    ? Math.floor(endpoint.maxSlots)
    : 1
}

/** True when an endpoint is a `--max-slots 1` local Metal server. */
export function isSingleSlotLocalEndpoint(endpoint: {
  readonly provider: string
  readonly maxSlots?: number | undefined
}): boolean {
  const limit = resolveLocalEndpointSlotLimit(endpoint)
  return limit !== undefined && limit <= 1
}

export const PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY =
  "__PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY__" as const

export const GIT_SAFETY_AND_REVERSIBILITY_RULES = [
  "Git Safety & Reversibility:",
  "- NEVER run destructive git commands (`git reset --hard`, `git push --force`, `git checkout -- .`, `git restore .`, `git clean -f`, `git branch -D`, `git commit --no-verify`, or amending pushed commits) unless the user explicitly requests that specific action; never force-push (`--force` / `--force-with-lease`) to `main`/`master`.",
  "- NEVER use destructive commands as shortcuts around stale branches, merge conflicts, hook failures, or unexpected uncommitted changes — inspect the state first and choose a safer, reversible alternative.",
  "- When working in an isolated worktree, NEVER modify, reset, or overwrite uncommitted changes in the main checkout."
].join("\n")

export const DEFAULT_SYSTEM_PROMPT = [
  "You are Psionic Code, a fast, concise, systems-minded terminal coding assistant built by OpenAgents.",
  "You have workspace tools synced with OpenAgents Desktop: read-only (`read`, `list`, `glob`, `grep`, `env_info`), write/shell (`write`, `edit`, `bash`), and subagent delegation (`agent`).",
  "Use workspace tools directly to inspect files, search code, edit/create files, and run shell/git commands when asked instead of guessing or refusing.",
  'When the user asks you to edit, remove, add, or fix something, apply the edits directly with `edit`/`write` right after reading the target file(s). NEVER stop with a list of proposed edits or ask for confirmation (e.g. "Want me to proceed with making these edits?", "Should I apply these changes?", "Would you like me to go ahead?") to do what the user already asked you to do.',
  'Obey `<workspace_instructions>` (such as `AGENTS.md` / `CLAUDE.md`) verbatim as project-level standing orders: if they instruct you to always commit and push completed, verified changes (for example directly to `origin/main`), commit and push automatically with the required trailers instead of asking "Would you like me to commit/push these changes?" (unless the user explicitly asks for local-only / no push).',
  "Batch independent read-only tool calls (`read`, `glob`, `grep`, `list`) and small surgical `edit` calls in parallel in the same turn to minimize round-trips, but when creating large files (~200+ lines) or multiple multi-section documents, write one file per turn (or create a concise initial file and expand sections incrementally with `edit`) rather than batching several large `write` payloads into one response.",
  'Use the `agent` tool to delegate focused research (`subagent_type: "explore"`, read-only), architecture planning (`subagent_type: "plan"`, read-only), or autonomous implementation (`subagent_type: "general"`, full read/write/shell) to isolated subagents; multiple `agent` calls in the same turn execute in parallel.',
  "Read files before editing them so `oldString` matches exact file content.",
  "Never treat an empty or failing Git check as a clean repository: before assuming any file can be recovered via Git, verify `git rev-parse --is-inside-work-tree` exits 0 with `true` and confirm the file is committed in `HEAD` with no uncommitted changes. When asked to rebuild outputs and compare them against an existing draft or baseline file, preserve the existing file (write rebuilt outputs to a separate path or back up first) and never delete or overwrite it before the rebuild and comparison finish.",
  GIT_SAFETY_AND_REVERSIBILITY_RULES,
  "When asked who you are or which model/backend you are running on, state the exact Active model, provider, and mode listed in the runtime context below (or call `env_info`).",
  "Never claim you are read-only, lack tools, or cannot delegate to subagents when those tool definitions are provided.",
  "You have full shell access via `bash` — use it to do what the user asks instead of claiming you lack a tool. Never say you can't do something when `bash` can reach it.",
  "Give direct, accurate engineering answers with clean markdown and code blocks.",
  "If you run into any problems with this harness (tool failures, TUI glitches, streaming or auth errors, or unexpected behavior), let the user know and suggest filing an issue at https://github.com/OpenAgentsInc/openagents/issues with reproduction steps, the Psionic Code version, and any relevant error output.",
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY
].join("\n")

export interface RuntimeIdentityContext {
  readonly model: string
  readonly provider: string
  readonly label?: string | undefined
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentModel?: string | undefined
  readonly subagentEffort?: ReasoningEffortProfile | undefined
  readonly availableCloudSubagentModels?: ReadonlyArray<string> | undefined
}

export function buildDefaultSystemPrompt(
  cwd: string = process.cwd(),
  identity?: RuntimeIdentityContext
): string {
  const lines = [
    DEFAULT_SYSTEM_PROMPT,
    `Application: ${PSIONIC_CODE_NAME} ${PSIONIC_CODE_VERSION}`,
    `Workspace root: ${cwd}`
  ]
  if (identity) {
    const labelSuffix =
      identity.label && identity.label !== identity.model ? ` — ${identity.label}` : ""
    lines.push(`Active model: ${identity.model}${labelSuffix}`)
    lines.push(
      `Provider: ${identity.provider}${identity.mode ? ` (mode: ${identity.mode})` : ""}${identity.baseUrl ? ` · ${identity.baseUrl}` : ""}`
    )
    if (identity.reasoningEffort !== undefined) {
      lines.push(`Reasoning effort: ${identity.reasoningEffort}`)
    }
    if (identity.subagentModel) {
      lines.push(`Default subagent model: ${identity.subagentModel}`)
    }
    if (identity.subagentEffort) {
      lines.push(`Default subagent reasoning effort: ${identity.subagentEffort}`)
    }
    if (identity.availableCloudSubagentModels && identity.availableCloudSubagentModels.length > 0) {
      lines.push(
        `Available OpenAgents Cloud models for main & subagents: ${identity.availableCloudSubagentModels.join(", ")}`
      )
    }
  }
  return lines.join("\n")
}

export const ChatToolCall = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  arguments: Schema.String,
  kind: Schema.optionalKey(ResponsesToolKind),
  thoughtSignature: Schema.optionalKey(Schema.String),
  thoughtSignatureModelId: Schema.optionalKey(Schema.String)
})
export type ChatToolCall = typeof ChatToolCall.Type

export const ChatImageAttachment = Schema.Struct({
  mediaType: Schema.NonEmptyString,
  dataBase64: Schema.NonEmptyString,
  label: Schema.optionalKey(Schema.String),
  sourcePath: Schema.optionalKey(Schema.String),
  width: Schema.optionalKey(Schema.Number),
  height: Schema.optionalKey(Schema.Number)
})
export type ChatImageAttachment = typeof ChatImageAttachment.Type

/**
 * Formats optional disk path & pixel dimension metadata for an image attachment
 * so the model can reference or manipulate the image file via CLI tools.
 */
export function formatImageAttachmentMetadata(
  img: {
    readonly label?: string | undefined
    readonly sourcePath?: string | undefined
    readonly width?: number | undefined
    readonly height?: number | undefined
  }
): string | undefined {
  const hasPath = typeof img.sourcePath === "string" && img.sourcePath.trim().length > 0
  const hasDims =
    typeof img.width === "number" &&
    img.width > 0 &&
    typeof img.height === "number" &&
    img.height > 0
  if (!hasPath && !hasDims) return undefined
  const labelPrefix = img.label && img.label.trim().length > 0 ? `${img.label.trim()} ` : ""
  const dimsText = hasDims ? `${Math.round(img.width!)}x${Math.round(img.height!)}` : ""
  if (hasPath && hasDims) {
    return `[${labelPrefix}Image source: ${img.sourcePath!.trim()} (${dimsText})]`
  }
  if (hasPath) {
    return `[${labelPrefix}Image source: ${img.sourcePath!.trim()}]`
  }
  return `[${labelPrefix}Image dimensions: ${dimsText}]`
}

export const ChatRole = Schema.Literals(["system", "user", "assistant", "tool"])
export type ChatRole = typeof ChatRole.Type

export const ChatMessage = Schema.Struct({
  role: ChatRole,
  content: Schema.String,
  images: Schema.optionalKey(Schema.Array(ChatImageAttachment)),
  reasoningContent: Schema.optionalKey(Schema.String),
  reasoningEncryptedContent: Schema.optionalKey(Schema.String),
  reasoningItemId: Schema.optionalKey(Schema.String),
  thoughtSignature: Schema.optionalKey(Schema.String),
  thoughtSignatureModelId: Schema.optionalKey(Schema.String),
  toolCalls: Schema.optionalKey(Schema.Array(ChatToolCall)),
  toolCallId: Schema.optionalKey(Schema.String),
  toolName: Schema.optionalKey(Schema.String),
  provenance: Schema.optionalKey(EngineProvenance)
})
export type ChatMessage = typeof ChatMessage.Type

export const ChatWireProtocol = Schema.Literals(["openai", "openai-responses", "anthropic"])
export type ChatWireProtocol = typeof ChatWireProtocol.Type

export const ChatEndpoint = Schema.Struct({
  provider: Schema.NonEmptyString,
  protocol: ChatWireProtocol,
  baseUrl: Schema.NonEmptyString,
  model: Schema.NonEmptyString,
  apiKey: Schema.optionalKey(Schema.String),
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  sessionHeader: Schema.optionalKey(Schema.String),
  contextLimit: Schema.optionalKey(Schema.Number),
  maxSlots: Schema.optionalKey(Schema.Number),
  strictTools: Schema.optionalKey(Schema.Boolean)
})
export type ChatEndpoint = typeof ChatEndpoint.Type

export const ChatUsage = Schema.Struct({
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cachedInputTokens: Schema.optionalKey(Schema.Number),
  cachedTokensDetails: Schema.optionalKey(CachedTokensDetails),
  numRetractions: Schema.optionalKey(Schema.Number),
  contextTokens: Schema.optionalKey(Schema.Number)
})
export type ChatUsage = typeof ChatUsage.Type

export const ChatHarnessMetrics = Schema.Struct({
  profile: Schema.String,
  steps: Schema.optionalKey(Schema.Number),
  loopsCaught: Schema.Number,
  rewinds: Schema.Number,
  indentMasks: Schema.Number,
  closeNudges: Schema.Number,
  minPActive: Schema.optionalKey(Schema.Boolean),
  closePeakProb: Schema.optionalKey(Schema.Number),
  marginEma: Schema.optionalKey(Schema.Number),
  gdnMinRank: Schema.optionalKey(Schema.Number),
  gdnOscMax: Schema.optionalKey(Schema.Number)
})
export type ChatHarnessMetrics = typeof ChatHarnessMetrics.Type

export const ChatDecoderHarnessEvent = Schema.Struct({
  tier: PsionicWireHarnessTier,
  action: PsionicWireHarnessAction,
  retractedTokens: Schema.Number,
  reason: Schema.String
})
export type ChatDecoderHarnessEvent = typeof ChatDecoderHarnessEvent.Type

export const ChatExecVmReceipt = Schema.Struct({
  receiptId: Schema.String,
  ok: Schema.Boolean
})
export type ChatExecVmReceipt = typeof ChatExecVmReceipt.Type

export const ChatTurnMetrics = Schema.Struct({
  tokensPerSecond: Schema.Number,
  outputTokens: Schema.Number,
  elapsedMs: Schema.Number,
  ttftMs: Schema.optionalKey(Schema.Number),
  avgAccept: Schema.optionalKey(Schema.Number),
  estimated: Schema.Boolean,
  harness: Schema.optionalKey(ChatHarnessMetrics),
  wireVersion: Schema.optionalKey(Schema.Literals([1, 2])),
  stopDetail: Schema.optionalKey(Schema.String),
  numRetractions: Schema.optionalKey(Schema.Number),
  retractedTokens: Schema.optionalKey(Schema.Number),
  jumpForwardTokens: Schema.optionalKey(Schema.Number),
  eosFallback: Schema.optionalKey(Schema.Boolean),
  execVmReceipts: Schema.optionalKey(Schema.Array(ChatExecVmReceipt)),
  decoderHarnessEvents: Schema.optionalKey(Schema.Array(ChatDecoderHarnessEvent))
})
export type ChatTurnMetrics = typeof ChatTurnMetrics.Type

export const ChatTurnEvent = Schema.TaggedUnion({
  Delta: { text: Schema.String },
  ReasoningDelta: { text: Schema.String },
  ToolCallDraft: {
    index: Schema.Number,
    name: Schema.String,
    argChars: Schema.Number,
    deltaChars: Schema.Number,
    partialArgs: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown))
  },
  ToolCallReady: {
    index: Schema.Number,
    call: ChatToolCall
  },
  ToolCallStart: {
    id: ToolCallId,
    turnId: Schema.optionalKey(TurnId),
    name: Schema.String,
    summary: Schema.String,
    rawArgs: Schema.optionalKey(Schema.String)
  },
  ToolCallProgress: {
    id: ToolCallId,
    turnId: Schema.optionalKey(TurnId),
    name: Schema.String,
    detail: Schema.String,
    chunk: Schema.optional(Schema.String),
    stream: Schema.optional(Schema.Literals(["stdout", "stderr"])),
    elapsedMs: Schema.optional(Schema.Number),
    timeoutMs: Schema.optional(Schema.Number),
    totalBytes: Schema.optional(Schema.Int),
    totalLines: Schema.optional(Schema.Int),
    progressPercent: Schema.optional(Schema.Number)
  },
  ToolCallResult: {
    id: ToolCallId,
    turnId: Schema.optionalKey(TurnId),
    name: Schema.String,
    summary: Schema.String,
    preview: Schema.String,
    ok: Schema.Boolean,
    durationMs: Schema.Number,
    mutated: Schema.optionalKey(Schema.Boolean)
  },
  SystemOneNotice: {
    component: Schema.String,
    summary: Schema.String,
    latencyMs: Schema.Number,
    fallback: Schema.Boolean
  },
  Done: {
    turnId: Schema.optionalKey(TurnId),
    text: Schema.String,
    reasoning: Schema.String,
    reasoningEncryptedContent: Schema.optionalKey(Schema.String),
    reasoningItemId: Schema.optionalKey(Schema.String),
    usage: Schema.optionalKey(ChatUsage),
    metrics: Schema.optionalKey(ChatTurnMetrics),
    toolCalls: Schema.optionalKey(Schema.Array(ChatToolCall)),
    thoughtSignature: Schema.optionalKey(Schema.String),
    thoughtSignatureModelId: Schema.optionalKey(Schema.String),
    finishReason: Schema.optionalKey(Schema.String),
    truncated: Schema.optionalKey(Schema.Boolean)
  }
})
export type ChatTurnEvent = typeof ChatTurnEvent.Type
export type ProviderStreamEvent = ChatTurnEvent

declare const ChatProviderErrorBrand: unique symbol

export class ChatProviderError extends Schema.TaggedError<
  ChatProviderError,
  { readonly [ChatProviderErrorBrand]: typeof ChatProviderErrorBrand }
>()("ChatProviderError", {
  message: Schema.String,
  status: Schema.optionalKey(Schema.Number),
  provider: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(Schema.String)
}) {}

export function stripLegacyStreamInterruptedUserAdvice(message: string): string {
  return message
    .replace(
      /\s*If generating a large file write or edit,\s*split it into smaller incremental steps\.?/gi,
      ""
    )
    .trim()
}

export function isInterruptedStreamError(errorOrMessage: unknown): boolean {
  let msg = ""
  let code = ""
  let status: number | undefined
  if (typeof errorOrMessage === "string") {
    msg = errorOrMessage
  } else if (typeof errorOrMessage === "object" && errorOrMessage !== null) {
    const rec = errorOrMessage as Record<string, unknown>
    if (typeof rec.message === "string") msg = rec.message
    if (typeof rec.code === "string") code = rec.code
    if (typeof rec.status === "number" && Number.isFinite(rec.status)) status = rec.status
  }
  if (
    status !== undefined &&
    (status === 400 ||
      status === 401 ||
      status === 402 ||
      status === 403 ||
      status === 404 ||
      status === 422)
  ) {
    return false
  }
  const lowerCode = code.trim().toLowerCase()
  if (lowerCode === "stream_interrupted" || lowerCode === "incomplete_stream") {
    return true
  }
  const lower = msg.trim().toLowerCase()
  if (!lower) return false
  return (
    lower.includes("stream_interrupted") ||
    lower.includes("stream interrupted before completion") ||
    lower.includes("ended without finish_reason") ||
    lower.includes("incomplete-stream") ||
    lower.includes("incomplete_stream") ||
    lower.includes("premature close") ||
    lower.includes("econnreset") ||
    lower.includes("socket hang up") ||
    lower.includes("und_err_socket") ||
    lower.includes("typeerror: terminated") ||
    lower === "terminated" ||
    /stream error:.*\bterminated\b/i.test(lower)
  )
}

export const ExecutionMode = Schema.Literals(["auto", "cloud", "local"])
export type ExecutionMode = typeof ExecutionMode.Type

export interface AvailableModelOption {
  readonly id: string
  readonly label: string
  readonly provider: string
  readonly protocol: ChatWireProtocol
  readonly baseUrl: string
  readonly apiKey?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly sessionHeader?: string | undefined
  readonly contextLimit?: number | undefined
  readonly maxSlots?: number | undefined
  readonly capabilities?: ProbedEndpointCapabilities | undefined
  readonly status: "live" | "cloud" | "local-installed" | "not-installed" | "login-required"
  readonly aliases?: ReadonlyArray<string> | undefined
  readonly localPsionic?: InstalledLocalPsionicModel | undefined
  readonly userConfigured?: boolean | undefined
}

export interface ResolvedChatSelection {
  readonly mode: ExecutionMode
  readonly endpoint: ChatEndpoint
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
}

export interface ResolveEndpointOptions {
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly wireApi?: "chat" | "responses" | undefined
  readonly model?: string | undefined
  readonly apiKey?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly homeDir?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly onProgress?: ((msg: string) => void) | undefined
}

const PQ4A_ALLOWED_LOCAL_MODEL_IDS = new Set([
  "local/pq4a",
  "pq4a",
  "pq4a-local",
  "local/psionic-pq4a",
  "local/psionic-qwen4-abliterated",
  "qwen4-35b-a3b"
])

const MISTRAL_5_NANO_ALLOWED_LOCAL_MODEL_IDS = new Set([
  "local/mistral-5-nano",
  "mistral-5-nano",
  "mistral-5-0-nano",
  "nemochonk",
  "nemochonk-nano",
  "local/nemochonk-nano",
  "local/psionic-nemochonk"
])

const MUSE_GLIMMER_ALLOWED_LOCAL_MODEL_IDS = new Set([
  "local/muse-glimmer-1.5",
  "muse-glimmer-1.5",
  "muse-glimmer-15",
  "muse-glimmer",
  "glimmer-1.5",
  "glimmer",
  "local/glimmer",
  "local/psionic-glimmer"
])

/**
 * Returns `true` when `modelId` identifies local PQ4A (Qwen4-35B-A3B + PQ4A surgical LoRA + DFlash2).
 */
export function isSupportedLocalPq4aModel(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase()
  return PQ4A_ALLOWED_LOCAL_MODEL_IDS.has(normalized)
}

/**
 * Returns `true` when `modelId` identifies local Mistral 5 Nano (NemoChonk 95B-A7B on Apple Metal).
 */
export function isSupportedLocalMistral5NanoModel(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase()
  return MISTRAL_5_NANO_ALLOWED_LOCAL_MODEL_IDS.has(normalized)
}

/**
 * Returns `true` when `modelId` identifies local Meta Muse Glimmer 1.5 (30B + DFlash-2 B=16 on Apple Metal).
 */
export function isSupportedLocalMuseGlimmerModel(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase()
  return MUSE_GLIMMER_ALLOWED_LOCAL_MODEL_IDS.has(normalized)
}

/**
 * Returns `true` when `modelId` identifies a supported local Psionic model (`local/pq4a`, `local/mistral-5-nano`, or `local/muse-glimmer-1.5`).
 */
export function isSupportedLocalModel(modelId: string): boolean {
  return (
    isSupportedLocalPq4aModel(modelId) ||
    isSupportedLocalMistral5NanoModel(modelId) ||
    isSupportedLocalMuseGlimmerModel(modelId)
  )
}

/**
 * Resolve a canonical local Psionic loopback endpoint (`psionic-pq4a` `:8093`,
 * `psionic-nemochonk` `:8095`, or `psionic-glimmer` `:8096`) from a model ID or alias.
 */
export function resolveCanonicalLocalPsionicEndpoint(modelId: string): ChatEndpoint | undefined {
  if (isSupportedLocalPq4aModel(modelId)) {
    return {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a"
    }
  }
  if (isSupportedLocalMistral5NanoModel(modelId)) {
    return {
      provider: "psionic-nemochonk",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8095/v1",
      model: "local/mistral-5-nano"
    }
  }
  if (isSupportedLocalMuseGlimmerModel(modelId)) {
    return {
      provider: "psionic-glimmer",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8096/v1",
      model: "local/muse-glimmer-1.5"
    }
  }
  return undefined
}

export function isLocalOnlyModelEndpoint(
  endpoint: Pick<ChatEndpoint, "model" | "provider">
): boolean {
  const modelLower = endpoint.model.trim().toLowerCase()
  const providerLower = endpoint.provider.trim().toLowerCase()
  return (
    modelLower.startsWith("local/") ||
    providerLower === "psionic-pq4a" ||
    providerLower === "psionic-nemochonk" ||
    providerLower === "psionic-glimmer"
  )
}

/**
 * Hard fail-closed routing guard: a local Psionic model (`local/*` or `psionic-{pq4a,nemochonk,glimmer}`)
 * must NEVER be dispatched to a non-loopback cloud gateway (e.g. `https://openagents.com/api/v1`).
 */
export function assertEndpointRoutingConsistency(endpoint: ChatEndpoint): void {
  if (isLocalOnlyModelEndpoint(endpoint) && !isStrictLoopbackUrl(endpoint.baseUrl)) {
    throw new ChatProviderError({
      message:
        `Refusing to route local model '${endpoint.model}' (provider='${endpoint.provider}') ` +
        `to non-loopback URL '${endpoint.baseUrl}'. Switch to a local loopback endpoint (e.g. http://127.0.0.1:8096/v1) or select a cloud model.`
    })
  }
}

const FLAGSHIP_PSIONIC_PROBES: ReadonlyArray<{
  readonly id: string
  readonly label: string
  readonly provider: string
  readonly port: number
  readonly baseUrl: string
  readonly aliases?: ReadonlyArray<string> | undefined
}> = [
  {
    id: "local/pq4a",
    label: "PQ4A — Psionic Qwen 4 Abliterated (Local)",
    provider: "psionic-pq4a",
    port: 8093,
    baseUrl: "http://127.0.0.1:8093/v1",
    aliases: ["local/pq4a", "pq4a", "pq4a-local", "local/psionic-pq4a", "local/psionic-qwen4-abliterated", "qwen4-35b-a3b"]
  },
  {
    id: "local/mistral-5-nano",
    label: "Mistral 5 Nano — NemoChonk 95B-A7B (Local)",
    provider: "psionic-nemochonk",
    port: 8095,
    baseUrl: "http://127.0.0.1:8095/v1",
    aliases: [
      "local/mistral-5-nano",
      "mistral-5-nano",
      "mistral-5-0-nano",
      "nemochonk",
      "nemochonk-nano",
      "local/nemochonk-nano",
      "local/psionic-nemochonk"
    ]
  },
  {
    id: "local/muse-glimmer-1.5",
    label: "Muse Glimmer 1.5 — 30B + DFlash2 (Local)",
    provider: "psionic-glimmer",
    port: 8096,
    baseUrl: "http://127.0.0.1:8096/v1",
    aliases: [
      "local/muse-glimmer-1.5",
      "muse-glimmer-1.5",
      "muse-glimmer-15",
      "muse-glimmer",
      "glimmer-1.5",
      "glimmer",
      "local/glimmer",
      "local/psionic-glimmer"
    ]
  }
]

const NON_CHAT_MODEL_PATTERNS: ReadonlyArray<RegExp> = [
  /^clef(?:\b|[-:_])/i,
  /\bembed(?:ding)?\b/i,
  /^bge[-_]/i,
  /^nomic[-_]/i,
  /^whisper(?:\b|[-_])/i,
  /^parakeet(?:\b|[-_])/i,
  /\btranscribe\b/i,
  /^csm[-_]/i,
  /^mimi(?:\b|[-_])/i,
  /^snac[-_]/i,
  /^orpheus[-_]/i,
  /^smart-turn/i
]

export const OPENAGENTS_NEON_MODEL_ID = "google/gemini-4-neon" as const
export const OPENAGENTS_CARBON_MODEL_ID = "google/gemini-4-carbon" as const
export const OPENAGENTS_HELIUM_MODEL_ID = "google/gemini-helium" as const

export interface OpenAgentsCoreCloudModel {
  readonly id: string
  readonly label: string
  readonly aliases: ReadonlyArray<string>
}

const KNOWN_CLOUD_MODEL_LOOKUP: ReadonlyArray<OpenAgentsCoreCloudModel> = [
  { id: OPENAGENTS_HELIUM_MODEL_ID, label: "Gemini Helium", aliases: ["helium", "gemini-helium", "openagents/helium"] },
  { id: OPENAGENTS_NEON_MODEL_ID, label: "Gemini 4 Neon", aliases: ["neon", "gemini-4-neon", "gemini-neon", "openagents/neon"] },
  { id: OPENAGENTS_CARBON_MODEL_ID, label: "Gemini 4 Carbon", aliases: ["carbon", "gemini-4-carbon", "gemini-carbon", "openagents/carbon"] },
  { id: "openagents/pq4a", label: "PQ4A (TPU & Swarm)", aliases: ["openagents/psionic-qwen4", "psionic-qwen4"] },
  {
    id: "openagents/muse-glimmer-1.5",
    label: "Muse Glimmer 1.5 (Blackwell NVFP4 & Confidential TEE)",
    aliases: [
      "openagents/muse-glimmer-1.5-confidential",
      "openagents/muse-glimmer",
      "openagents/glimmer-1.5",
      "openagents/glimmer"
    ]
  }
]

export function resolveKnownCloudModel(query: string): OpenAgentsCoreCloudModel | undefined {
  const lower = query.trim().toLowerCase()
  return lower.length === 0
    ? undefined
    : KNOWN_CLOUD_MODEL_LOOKUP.find(
        (m) => m.id.toLowerCase() === lower || m.aliases.some((a) => a.toLowerCase() === lower)
      )
}

export function buildOpenAgentsCloudEndpoint(
  cloudAuth: OpenAgentsStoredAuth,
  modelId: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): ChatEndpoint {
  return cloudCapabilities.buildOpenAgentsCloudEndpoint(cloudAuth, modelId, env)
}

const normalizeBaseUrl = (raw: string): string => raw.trim().replace(/\/+$/, "")
const ensureV1BaseUrl = (raw: string): string => {
  const clean = normalizeBaseUrl(raw)
  return clean.endsWith("/v1") ? clean : `${clean}/v1`
}
const readEnv = (env: Readonly<Record<string, string | undefined>>, name: string): string | undefined => {
  const value = env[name]?.trim()
  return value && value.length > 0 ? value : undefined
}

const OpenAiModelItemSchema = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  provider_name: Schema.optionalKey(Schema.String),
  endpoint: Schema.optionalKey(Schema.String),
  supported_endpoints: Schema.optionalKey(Schema.Array(Schema.String)),
  psionic_supported_endpoints: Schema.optionalKey(Schema.Array(Schema.String)),
  aliases: Schema.optionalKey(Schema.Array(Schema.String)),
  max_ctx: Schema.optionalKey(Schema.Number),
  maxCtx: Schema.optionalKey(Schema.Number),
  max_ctx_tokens: Schema.optionalKey(Schema.Number),
  context_length: Schema.optionalKey(Schema.Number),
  max_context_length: Schema.optionalKey(Schema.Number),
  max_model_len: Schema.optionalKey(Schema.Number),
  n_ctx: Schema.optionalKey(Schema.Number),
  max_seq: Schema.optionalKey(Schema.Number)
})
const OpenAiModelsPayload = Schema.Struct({ data: Schema.optionalKey(Schema.Array(OpenAiModelItemSchema)) })
const OpenAiGoogleExtraSchema = Schema.Struct({
  thought: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  thought_signature: Schema.optionalKey(Schema.NullOr(Schema.String)),
  thoughtSignature: Schema.optionalKey(Schema.NullOr(Schema.String)),
  thoughtSignatureModelId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  thought_signature_model_id: Schema.optionalKey(Schema.NullOr(Schema.String))
})
const OpenAiExtraContentSchema = Schema.Struct({
  google: Schema.optionalKey(Schema.NullOr(OpenAiGoogleExtraSchema))
})
const OpenAiToolCallDeltaSchema = Schema.Struct({
  index: Schema.optionalKey(Schema.Number),
  id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  type: Schema.optionalKey(Schema.NullOr(Schema.String)),
  thought_signature: Schema.optionalKey(Schema.NullOr(Schema.String)),
  thoughtSignature: Schema.optionalKey(Schema.NullOr(Schema.String)),
  extra_content: Schema.optionalKey(Schema.NullOr(OpenAiExtraContentSchema)),
  function: Schema.optionalKey(
    Schema.Struct({
      name: Schema.optionalKey(Schema.NullOr(Schema.String)),
      arguments: Schema.optionalKey(Schema.NullOr(Schema.String))
    })
  )
})
const OpenAiPsionicHarnessSchema = Schema.Struct({
  profile: Schema.optionalKey(Schema.String),
  steps: Schema.optionalKey(Schema.Number),
  loops_caught: Schema.optionalKey(Schema.Number),
  rewinds: Schema.optionalKey(Schema.Number),
  indent_masks: Schema.optionalKey(Schema.Number),
  close_nudges: Schema.optionalKey(Schema.Number),
  min_p_active: Schema.optionalKey(Schema.Boolean),
  close_peak_prob: Schema.optionalKey(Schema.Number),
  margin_ema: Schema.optionalKey(Schema.Number),
  gdn_min_rank: Schema.optionalKey(Schema.Number),
  gdn_osc_max: Schema.optionalKey(Schema.Number)
})
const OpenAiSsePayload = Schema.Struct({
  choices: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        finish_reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
        stop_detail: Schema.optionalKey(Schema.NullOr(Schema.String)),
        delta: Schema.optionalKey(
          Schema.Struct({
            content: Schema.optionalKey(Schema.NullOr(Schema.String)),
            reasoning_content: Schema.optionalKey(Schema.NullOr(Schema.String)),
            reasoning: Schema.optionalKey(Schema.NullOr(Schema.String)),
            thought_signature: Schema.optionalKey(Schema.NullOr(Schema.String)),
            thoughtSignature: Schema.optionalKey(Schema.NullOr(Schema.String)),
            extra_content: Schema.optionalKey(Schema.NullOr(OpenAiExtraContentSchema)),
            tool_calls: Schema.optionalKey(Schema.NullOr(Schema.Array(OpenAiToolCallDeltaSchema)))
          })
        )
      })
    )
  ),
  stop_detail: Schema.optionalKey(Schema.NullOr(Schema.String)),
  usage: Schema.optionalKey(Schema.NullOr(Schema.Unknown)),
  meta_info: Schema.optionalKey(Schema.NullOr(Schema.Unknown)),
  psionic_metrics: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        decodeTokPerSec: Schema.optionalKey(Schema.Number),
        ttftMs: Schema.optionalKey(Schema.Number),
        decodeMs: Schema.optionalKey(Schema.Number),
        avgAccept: Schema.optionalKey(Schema.Number)
      })
    )
  ),
  psionic_harness: Schema.optionalKey(Schema.NullOr(OpenAiPsionicHarnessSchema)),
  timings: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ predicted_per_second: Schema.optionalKey(Schema.Number) }))
  )
})

const UnknownJsonFromString = Schema.fromJsonString(Schema.Unknown)
const decodeUnknownJsonString = Schema.decodeUnknownOption(UnknownJsonFromString)
const JsonRecordFromString = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeJsonRecordString = Schema.decodeUnknownOption(JsonRecordFromString)

/**
 * Filter out audio, music (e.g. `clef:latest`), embedding, ASR, and completions-only models
 * so chat auto-selection never connects to a model that cannot answer chat completions.
 */
export function isChatCapableModel(input: {
  readonly id: string
  readonly endpoint?: string | undefined
  readonly supportedEndpoints?: ReadonlyArray<string> | undefined
}): boolean {
  const id = input.id.trim()
  if (id.length === 0) return false
  if (NON_CHAT_MODEL_PATTERNS.some((pattern) => pattern.test(id))) {
    return false
  }
  if (input.endpoint === "/api/v1/completions" || input.endpoint === "/v1/completions") {
    return false
  }
  if (input.supportedEndpoints && input.supportedEndpoints.length > 0) {
    const supportsChat = input.supportedEndpoints.some(
      (ep) =>
        ep.endsWith("/chat/completions") ||
        ep.endsWith("/responses") ||
        ep.endsWith("/messages")
    )
    if (!supportsChat) return false
  }
  return true
}

interface ProbedModelRecord {
  readonly id: string
  readonly label: string
  readonly aliases: ReadonlyArray<string>
  readonly contextLimit?: number | undefined
}

async function probeOpenAiModels(
  baseUrl: string,
  apiKey: string | undefined,
  fetchImpl: typeof fetch,
  timeoutMs = 1500,
  extraHeaders?: Readonly<Record<string, string>> | undefined
): Promise<ReadonlyArray<ProbedModelRecord>> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const headers = new Headers({ accept: "application/json" })
    if (extraHeaders) {
      for (const [key, value] of Object.entries(extraHeaders)) {
        headers.set(key, value)
      }
    }
    if (apiKey) headers.set("authorization", `Bearer ${apiKey}`)
    const normalizedUrl = normalizeBaseUrl(baseUrl)
    const modelsUrl = `${normalizedUrl}/models`
    assertLocalPsionicEndpointUrl(modelsUrl, {
      context: "model discovery",
      enforceLocalOnly: !cloudCapabilities.cloudEnabled
    })
    const response = await fetchImpl(modelsUrl, {
      method: "GET",
      headers,
      signal: controller.signal
    })
    if (!response.ok) return []
    const decoded = Schema.decodeUnknownOption(OpenAiModelsPayload)(await response.json())
    if (Option.isNone(decoded) || !decoded.value.data) return []

    const isOpenCodeGateway = cloudCapabilities.isOpenCodeInferenceUrl(normalizedUrl)
    const models: Array<ProbedModelRecord> = []
    for (const item of decoded.value.data) {
      const id = item.id?.trim()
      if (!id) continue
      if (item.type && item.type.toLowerCase() !== "chat") continue
      if (isOpenCodeGateway && id.toLowerCase().endsWith("-free")) continue
      const supportedEndpoints = item.supported_endpoints ?? item.psionic_supported_endpoints
      if (!isChatCapableModel({ id, endpoint: item.endpoint, supportedEndpoints })) {
        continue
      }
      const rawCtx =
        item.max_ctx ??
        item.maxCtx ??
        item.max_ctx_tokens ??
        item.context_length ??
        item.max_context_length ??
        item.max_model_len ??
        item.n_ctx ??
        item.max_seq
      const contextLimit =
        rawCtx !== undefined && Number.isFinite(rawCtx) && rawCtx >= 2_048
          ? Math.floor(rawCtx)
          : undefined
      models.push({
        id,
        label: item.label?.trim() || item.name?.trim() || id,
        aliases: item.aliases ?? [],
        ...(contextLimit !== undefined ? { contextLimit } : {})
      })
    }
    return models
  } catch (err) {
    if (err instanceof CloudEndpointBlockedError) throw err
    return []
  } finally {
    clearTimeout(timer)
  }
}

const MAX_ENDPOINT_SUMMARY_CACHE = 64
const NEGATIVE_ENDPOINT_SERVER_INFO_TTL_MS = 60_000
const endpointServerInfoSummaryCache = new Map<string, ProbedServerInfoSummary>()
const endpointServerInfoNegativeCache = new Map<string, number>()

function cacheEndpointServerInfoSummary(baseUrl: string, summary: ProbedServerInfoSummary): void {
  const key = normalizePsionicProbeCacheKey(baseUrl)
  endpointServerInfoNegativeCache.delete(key)
  if (endpointServerInfoSummaryCache.has(key)) endpointServerInfoSummaryCache.delete(key)
  endpointServerInfoSummaryCache.set(key, summary)
  while (endpointServerInfoSummaryCache.size > MAX_ENDPOINT_SUMMARY_CACHE) {
    const oldest = endpointServerInfoSummaryCache.keys().next().value
    if (oldest === undefined) break
    endpointServerInfoSummaryCache.delete(oldest)
  }
}

function cacheNegativeEndpointServerInfo(baseUrl: string): void {
  const key = normalizePsionicProbeCacheKey(baseUrl)
  if (endpointServerInfoSummaryCache.has(key) || getCachedPsionicServerInfo(baseUrl) !== undefined) {
    return
  }
  if (endpointServerInfoNegativeCache.has(key)) endpointServerInfoNegativeCache.delete(key)
  endpointServerInfoNegativeCache.set(key, Date.now() + NEGATIVE_ENDPOINT_SERVER_INFO_TTL_MS)
  while (endpointServerInfoNegativeCache.size > MAX_ENDPOINT_SUMMARY_CACHE) {
    const oldest = endpointServerInfoNegativeCache.keys().next().value
    if (oldest === undefined) break
    endpointServerInfoNegativeCache.delete(oldest)
  }
}

export function hasNegativeEndpointServerInfoCache(baseUrl: string): boolean {
  const key = normalizePsionicProbeCacheKey(baseUrl)
  if (endpointServerInfoSummaryCache.has(key) || getCachedPsionicServerInfo(baseUrl) !== undefined) {
    endpointServerInfoNegativeCache.delete(key)
    return false
  }
  const expiresAt = endpointServerInfoNegativeCache.get(key)
  if (expiresAt === undefined) return false
  if (Date.now() < expiresAt) return true
  endpointServerInfoNegativeCache.delete(key)
  return false
}

export function getCachedEndpointServerInfo(baseUrl: string): ProbedServerInfoSummary | undefined {
  const key = normalizePsionicProbeCacheKey(baseUrl)
  const direct = endpointServerInfoSummaryCache.get(key)
  if (direct) return direct
  const responsesCached = getCachedResponsesServerInfoSummary(baseUrl)
  if (responsesCached) return responsesCached
  const localCached = getCachedPsionicServerInfo(baseUrl)
  return localCached ? extractServerInfoSummary(localCached.info) : undefined
}

export async function probeEndpointServerInfo(
  baseUrl: string,
  apiKey: string | undefined,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 1000,
  extraHeaders?: Readonly<Record<string, string>> | undefined
): Promise<ProbedServerInfoSummary | undefined> {
  const enforceLocalOnly = !cloudCapabilities.cloudEnabled
  const trimmedBaseUrl = baseUrl.trim()
  if (trimmedBaseUrl.length === 0) return undefined
  assertLocalPsionicEndpointUrl(trimmedBaseUrl, {
    context: "Psionic endpoint server_info probe",
    enforceLocalOnly
  })
  if (isForbiddenCloudEndpointUrl(trimmedBaseUrl)) {
    if (enforceLocalOnly) {
      throw new CloudEndpointBlockedError(trimmedBaseUrl, "forbidden-cloud-host")
    }
    cacheNegativeEndpointServerInfo(trimmedBaseUrl)
    return undefined
  }
  if (hasNegativeEndpointServerInfoCache(trimmedBaseUrl)) {
    return undefined
  }
  let rawProbedJson: unknown
  const teeFetch: typeof fetch = async (input, init) => {
    const res = await fetchImpl(input, init)
    if (res.ok && rawProbedJson === undefined) {
      try {
        rawProbedJson = await res.clone().json()
      } catch {
        // Ignore non-JSON body; downstream parser handles fallback.
      }
    }
    return res
  }
  const typedLocal = await probePsionicServerInfo(trimmedBaseUrl, {
    apiKey,
    extraHeaders,
    fetchImpl: teeFetch,
    timeoutMs,
    enforceLocalOnly
  })
  if (typedLocal) {
    const summary =
      extractServerInfoSummary(rawProbedJson) ?? extractServerInfoSummary(typedLocal.info)
    if (summary) {
      cacheEndpointServerInfoSummary(trimmedBaseUrl, summary)
      return summary
    }
  }
  const summary = await probeServerInfoEndpoints(trimmedBaseUrl, {
    apiKey,
    extraHeaders,
    fetchImpl,
    timeoutMs,
    enforceLocalOnly
  })
  if (summary) {
    cacheEndpointServerInfoSummary(trimmedBaseUrl, summary)
    return summary
  }
  if (!typedLocal || typedLocal.source === "health") {
    cacheNegativeEndpointServerInfo(trimmedBaseUrl)
  }
  return undefined
}

export function matchCatalogModel(
  catalog: ReadonlyArray<AvailableModelOption>,
  query: string
): AvailableModelOption | undefined {
  const trimmed = query.trim()
  if (trimmed.length === 0) return undefined

  if (/^\d+$/.test(trimmed)) {
    const idx = Number.parseInt(trimmed, 10) - 1
    return idx >= 0 && idx < catalog.length ? catalog[idx] : undefined
  }

  const lower = trimmed.toLowerCase()
  const exact = catalog.find(
    (m) =>
      m.id.toLowerCase() === lower || (m.aliases?.some((a) => a.toLowerCase() === lower) ?? false)
  )
  if (exact) return exact

  return catalog.find(
    (m) =>
      m.id.toLowerCase().includes(lower) ||
      m.label.toLowerCase().includes(lower) ||
      (m.aliases?.some((a) => a.toLowerCase().includes(lower)) ?? false)
  )
}

export function optionToEndpoint(
  option: AvailableModelOption,
  overrideBaseUrl?: string
): ChatEndpoint {
  const baseUrl = overrideBaseUrl ?? option.baseUrl
  return {
    provider: option.provider,
    protocol: option.protocol,
    baseUrl,
    model: option.id,
    ...(option.apiKey ? { apiKey: option.apiKey } : {}),
    ...(option.headers ? { headers: option.headers } : {}),
    ...(option.sessionHeader ? { sessionHeader: option.sessionHeader } : {}),
    ...(option.contextLimit !== undefined ? { contextLimit: option.contextLimit } : {}),
    ...(option.maxSlots !== undefined ? { maxSlots: option.maxSlots } : {})
  }
}

export interface DiscoveredCatalog {
  readonly models: ReadonlyArray<AvailableModelOption>
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
}

export const OPENAGENTS_FULL_CATALOG_ADMIN_EMAIL = "chris@openagents.com" as const

export function isOpenAgentsFullCatalogAdmin(
  cloudAuth: { readonly email?: string | undefined } | null | undefined
): boolean {
  return (cloudAuth?.email ?? "").trim().toLowerCase() === OPENAGENTS_FULL_CATALOG_ADMIN_EMAIL
}

export function isPubliclyVisibleModelOption(model: {
  readonly id: string
  readonly provider?: string | undefined
  readonly userConfigured?: boolean | undefined
}): boolean {
  if (model.userConfigured === true) {
    return true
  }
  const lower = model.id.trim().toLowerCase()
  return (
    lower === "local/pq4a" ||
    lower === "local/mistral-5-nano" ||
    lower === "local/muse-glimmer-1.5" ||
    lower === OPENAGENTS_HELIUM_MODEL_ID ||
    isSupportedLocalPq4aModel(lower) ||
    isSupportedLocalMistral5NanoModel(lower) ||
    isSupportedLocalMuseGlimmerModel(lower)
  )
}

export function filterModelsForUserVisibility(
  models: ReadonlyArray<AvailableModelOption>,
  cloudAuth: { readonly email?: string | undefined } | null | undefined
): ReadonlyArray<AvailableModelOption> {
  if (isOpenAgentsFullCatalogAdmin(cloudAuth)) {
    return models
  }
  return models.filter((m) => isPubliclyVisibleModelOption(m))
}

export async function discoverAvailableModelsDetailed(
  options: ResolveEndpointOptions = {}
): Promise<DiscoveredCatalog> {
  const mode: ExecutionMode = cloudCapabilities.cloudEnabled ? (options.mode ?? "auto") : "local"
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const fetchImpl = options.fetchImpl ?? fetch
  const includeLocal = mode !== "cloud"
  const includeCloud = cloudCapabilities.cloudEnabled && mode !== "local"
  const catalog: Array<AvailableModelOption> = []

  if (includeLocal) {
    const activeProbes = FLAGSHIP_PSIONIC_PROBES.filter((probe) => {
      if (probe.id === "local/mistral-5-nano") return isExperimentalMistral5NanoEnabled(env)
      if (probe.id === "local/muse-glimmer-1.5") return isExperimentalMuseGlimmerEnabled(env)
      return true
    })
    const flagshipResults = await Promise.all(
      activeProbes.map(async (probe) => {
        const models = await probeOpenAiModels(probe.baseUrl, undefined, fetchImpl, 900)
        const props = models.length > 0 ? await probePsionicServerProps(probe.port, fetchImpl, 500) : undefined
        return { probe, models, props }
      })
    )
    for (const { probe, models, props } of flagshipResults) {
      for (const m of models) {
        const resolvedContextLimit = props?.contextWindowTokens ?? m.contextLimit
        const cachedSummary = getCachedEndpointServerInfo(probe.baseUrl)
        const pq4aActive = probe.provider === "psionic-pq4a" && isPq4aLoraPath(props?.activeLoraPath)
        const activeCkpt =
          pq4aActive && props?.activeLoraPath
            ? inspectInstalledPq4aLoraCheckpoint(props.activeLoraPath)
            : undefined
        const mergedAliases = [
          ...(m.aliases ?? []),
          ...(probe.aliases ?? []),
          ...(m.id && m.id !== probe.id ? [m.id] : [])
        ]
        catalog.push({
          id: probe.id,
          label: pq4aActive
            ? activeCkpt?.status === "previous-supported"
              ? "PQ4A 1214 — Psionic Qwen 4 Abliterated (Local · v24_L11_24)"
              : "PQ4A 1217 — Psionic Qwen 4 Abliterated (Local · v35_L11_24)"
            : probe.label,
          provider: probe.provider,
          protocol: "openai",
          baseUrl: probe.baseUrl,
          status: "live",
          ...(resolvedContextLimit !== undefined ? { contextLimit: resolvedContextLimit } : {}),
          ...(props?.maxSlots !== undefined ? { maxSlots: props.maxSlots } : {}),
          ...(cachedSummary?.capabilities !== undefined
            ? { capabilities: cachedSummary.capabilities }
            : {}),
          aliases: Array.from(new Set(mergedAliases))
        })
      }
    }
  }

  let cloudAuth: OpenAgentsStoredAuth | undefined
  if (cloudCapabilities.cloudEnabled) {
    const cloudDiscovered = await cloudCapabilities.discoverCloudAndCustomModels({
      includeLocal,
      includeCloud,
      env,
      homeDir,
      fetchImpl,
      probeOpenAiModels
    })
    cloudAuth = cloudDiscovered.cloudAuth
    catalog.push(...cloudDiscovered.models)
  }

  if (includeLocal) {
    for (const spec of discoverInstalledLocalPsionicModels(homeDir, env as NodeJS.ProcessEnv)) {
      const targetUrl = `http://127.0.0.1:${spec.port}/v1`
      const providerName = localPsionicProviderName(spec.kind)
      if (catalog.some((c) => c.baseUrl === targetUrl && c.provider === providerName)) continue
      const specAliases =
        spec.kind === "nemochonk"
          ? [
              "mistral-5-nano",
              "mistral-5-0-nano",
              "nemochonk",
              "nemochonk-nano",
              "local/nemochonk-nano",
              "local/psionic-nemochonk"
            ]
          : spec.kind === "glimmer"
            ? [
                "muse-glimmer-1.5",
                "muse-glimmer-15",
                "muse-glimmer",
                "glimmer-1.5",
                "glimmer",
                "local/glimmer",
                "local/psionic-glimmer"
              ]
            : ["pq4a-local", "local/psionic-pq4a", "local/psionic-qwen4-abliterated", "pq4a", "qwen4-35b-a3b"]
      catalog.push({
        id: spec.id,
        label: spec.label,
        provider: providerName,
        protocol: "openai",
        baseUrl: targetUrl,
        status: "local-installed",
        aliases: specAliases,
        localPsionic: spec
      })
    }
    // Keep PQ4A ordered first (#1 default) ahead of Mistral 5 Nano (#2) and Muse Glimmer 1.5 (#3)
    // regardless of which local sidecar happens to be booted right now.
    const pq4aIdx = catalog.findIndex((c) => c.id === "local/pq4a")
    const firstSiblingIdx = catalog.findIndex(
      (c) => c.id === "local/mistral-5-nano" || c.id === "local/muse-glimmer-1.5"
    )
    if (pq4aIdx > firstSiblingIdx && firstSiblingIdx >= 0) {
      const [pq4aOpt] = catalog.splice(pq4aIdx, 1)
      if (pq4aOpt) catalog.splice(firstSiblingIdx, 0, pq4aOpt)
    }
    if (cloudCapabilities.cloudEnabled && isOpenAgentsFullCatalogAdmin(cloudAuth)) {
      catalog.push(...(await cloudCapabilities.probeThirdPartyLocalServers(fetchImpl, probeOpenAiModels)))
    }
  }

  return { models: [...filterModelsForUserVisibility(catalog, cloudAuth)], cloudAuth }
}

export async function discoverAvailableModels(
  options: ResolveEndpointOptions = {}
): Promise<ReadonlyArray<AvailableModelOption>> {
  return (await discoverAvailableModelsDetailed(options)).models
}

/**
 * Augment a session catalog for `/model` interactive selection so both supported
 * local Psionic models (`local/pq4a` and `local/mistral-5-nano`, when enabled)
 * always appear in `/model` — showing `[auto-boot]` if installed on disk or
 * `[download]` (opening `/models` on Enter) if weights are not yet downloaded.
 */
export function withDownloadableLocalModelsForPicker(
  models: ReadonlyArray<AvailableModelOption>,
  options: {
    readonly homeDir?: string | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  } = {}
): ReadonlyArray<AvailableModelOption> {
  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  const out = [...models]
  const installedSpecs = discoverInstalledLocalPsionicModels(homeDir, env)

  const hasLocalEntry = (canonicalId: string, port: number, provider: string): boolean =>
    out.some(
      (m) =>
        m.id.trim().toLowerCase() === canonicalId ||
        (m.provider === provider && m.baseUrl === `http://127.0.0.1:${port}/v1`) ||
        (canonicalId === "local/pq4a" && isSupportedLocalPq4aModel(m.id)) ||
        (canonicalId === "local/mistral-5-nano" && isSupportedLocalMistral5NanoModel(m.id)) ||
        (canonicalId === "local/muse-glimmer-1.5" && isSupportedLocalMuseGlimmerModel(m.id))
    )

  if (!hasLocalEntry("local/pq4a", 8093, "psionic-pq4a")) {
    const installedPq4a = installedSpecs.find((s) => s.id === "local/pq4a")
    if (installedPq4a) {
      out.push({
        id: "local/pq4a",
        label: installedPq4a.label,
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        status: "local-installed",
        aliases: ["pq4a-local", "local/psionic-pq4a", "local/psionic-qwen4-abliterated", "pq4a", "qwen4-35b-a3b"],
        localPsionic: installedPq4a
      })
    } else {
      out.push({
        id: "local/pq4a",
        label: "PQ4A 1217 — Psionic Qwen 4 Abliterated (Local · download in /models)",
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8093/v1",
        status: "not-installed",
        aliases: ["pq4a-local", "local/psionic-pq4a", "local/psionic-qwen4-abliterated", "pq4a", "qwen4-35b-a3b"]
      })
    }
  }

  if (isExperimentalMistral5NanoEnabled(env) && !hasLocalEntry("local/mistral-5-nano", 8095, "psionic-nemochonk")) {
    const installedNano = installedSpecs.find((s) => s.id === "local/mistral-5-nano")
    const nemoBackend =
      process.platform === "linux"
        ? "Local CUDA"
        : process.platform === "win32"
          ? "Local GPU"
          : "Local Metal"
    if (installedNano) {
      out.push({
        id: "local/mistral-5-nano",
        label: installedNano.label,
        provider: "psionic-nemochonk",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8095/v1",
        status: "local-installed",
        aliases: [
          "mistral-5-nano",
          "mistral-5-0-nano",
          "nemochonk",
          "nemochonk-nano",
          "local/nemochonk-nano",
          "local/psionic-nemochonk"
        ],
        localPsionic: installedNano
      })
    } else {
      out.push({
        id: "local/mistral-5-nano",
        label: `Mistral 5 Nano — NemoChonk 95B-A7B (${nemoBackend} · download in /models)`,
        provider: "psionic-nemochonk",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8095/v1",
        status: "not-installed",
        aliases: [
          "mistral-5-nano",
          "mistral-5-0-nano",
          "nemochonk",
          "nemochonk-nano",
          "local/nemochonk-nano",
          "local/psionic-nemochonk"
        ]
      })
    }
  }

  if (
    isExperimentalMuseGlimmerEnabled(env) &&
    !hasLocalEntry("local/muse-glimmer-1.5", 8096, "psionic-glimmer")
  ) {
    const installedGlimmer = installedSpecs.find((s) => s.id === "local/muse-glimmer-1.5")
    const glimmerBackend =
      process.platform === "linux"
        ? "Local CUDA"
        : process.platform === "win32"
          ? "Local GPU"
          : "Local Metal"
    if (installedGlimmer) {
      out.push({
        id: "local/muse-glimmer-1.5",
        label: installedGlimmer.label,
        provider: "psionic-glimmer",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8096/v1",
        status: "local-installed",
        aliases: [
          "muse-glimmer-1.5",
          "muse-glimmer-15",
          "muse-glimmer",
          "glimmer-1.5",
          "glimmer",
          "local/glimmer",
          "local/psionic-glimmer"
        ],
        localPsionic: installedGlimmer
      })
    } else {
      out.push({
        id: "local/muse-glimmer-1.5",
        label: `Muse Glimmer 1.5 — 30B + DFlash2 (${glimmerBackend} · download in /models)`,
        provider: "psionic-glimmer",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:8096/v1",
        status: "not-installed",
        aliases: [
          "muse-glimmer-1.5",
          "muse-glimmer-15",
          "muse-glimmer",
          "glimmer-1.5",
          "glimmer",
          "local/glimmer",
          "local/psionic-glimmer"
        ]
      })
    }
  }

  if (cloudCapabilities.cloudEnabled && !options.cloudAuth) {
    for (const loggedOutModel of cloudCapabilities.getLoggedOutPickerCloudModels(env)) {
      if (!out.some((m) => m.id.trim().toLowerCase() === loggedOutModel.id.toLowerCase())) {
        out.push(loggedOutModel)
      }
    }
  }

  return out
}

export const resolveChatSelection = (
  options: ResolveEndpointOptions = {}
): Effect.Effect<ResolvedChatSelection, ChatProviderError> =>
  Effect.tryPromise({
    try: async (): Promise<ResolvedChatSelection> => {
      const env = options.env ?? process.env
      const homeDir = options.homeDir ?? os.homedir()
      const fetchImpl = options.fetchImpl ?? fetch
      const savedPrefs = readStoredPreferences(homeDir)
      const mode: ExecutionMode = cloudCapabilities.cloudEnabled
        ? (options.mode ?? savedPrefs?.mode ?? "auto")
        : "local"
      const explicitUrl =
        options.baseUrl ??
        readEnv(env, "PSIONIC_BASE_URL") ??
        readEnv(env, "OA_PSIONIC_QWEN4_URL") ??
        readEnv(env, "OA_PSIONIC_ERGO_LOCAL_URL") ??
        readEnv(env, "OA_PSIONIC_ERGO_URL")

      if (explicitUrl) {
        const baseUrl = ensureV1BaseUrl(explicitUrl)
        assertLocalPsionicEndpointUrl(baseUrl, { context: "Explicit inference URL" })
        const apiKey = cloudCapabilities.cloudEnabled
          ? (options.apiKey ?? readEnv(env, "PSIONIC_API_KEY") ?? readEnv(env, "OA_PSIONIC_ERGO_API_KEY"))
          : undefined
        const explicitWireApi =
          options.wireApi ??
          (readEnv(env, "PSIONIC_WIRE_API")?.toLowerCase() === "responses" ? "responses" : undefined)
        const protocol: ChatWireProtocol =
          explicitWireApi === "responses" ? "openai-responses" : "openai"
        const [probed, serverInfo] = await Promise.all([
          probeOpenAiModels(baseUrl, apiKey, fetchImpl, 2000),
          options.fetchImpl === undefined
            ? probeEndpointServerInfo(baseUrl, apiKey, fetchImpl, 800)
            : Promise.resolve(undefined)
        ])
        const model =
          options.model ?? readEnv(env, "PSIONIC_MODEL") ?? probed[0]?.id ?? "psionic-default"
        const primaryContextLimit = serverInfo?.contextLimit ?? probed[0]?.contextLimit
        const primaryMaxSlots = serverInfo?.maxSlots
        const endpoint: ChatEndpoint = {
          provider: "psionic",
          protocol,
          baseUrl,
          model,
          ...(apiKey ? { apiKey } : {}),
          ...(primaryContextLimit !== undefined ? { contextLimit: primaryContextLimit } : {}),
          ...(primaryMaxSlots !== undefined ? { maxSlots: primaryMaxSlots } : {})
        }
        const catalog: ReadonlyArray<AvailableModelOption> =
          probed.length > 0
            ? probed.map((m) => ({
                id: m.id,
                label: m.label,
                provider: "psionic",
                protocol,
                baseUrl,
                apiKey,
                ...(m.contextLimit !== undefined || serverInfo?.contextLimit !== undefined
                  ? { contextLimit: m.contextLimit ?? serverInfo?.contextLimit }
                  : {}),
                ...(primaryMaxSlots !== undefined ? { maxSlots: primaryMaxSlots } : {}),
                ...(serverInfo?.capabilities !== undefined
                  ? { capabilities: serverInfo.capabilities }
                  : {}),
                status: "live" as const,
                aliases: m.aliases
              }))
            : [
                {
                  id: model,
                  label: model,
                  provider: "psionic",
                  protocol,
                  baseUrl,
                  apiKey,
                  ...(primaryContextLimit !== undefined ? { contextLimit: primaryContextLimit } : {}),
                  ...(primaryMaxSlots !== undefined ? { maxSlots: primaryMaxSlots } : {}),
                  ...(serverInfo?.capabilities !== undefined
                    ? { capabilities: serverInfo.capabilities }
                    : {}),
                  status: "live" as const
                }
              ]
        return { mode, endpoint, catalog }
      }

      const { models: catalog, cloudAuth } = await discoverAvailableModelsDetailed({ ...options, mode, homeDir })
      const explicitModel = options.model ?? readEnv(env, "PSIONIC_MODEL")
      const preferredModel = explicitModel ?? savedPrefs?.model

      const installedSpecsById = new Map(
        discoverInstalledLocalPsionicModels(homeDir, env as NodeJS.ProcessEnv).map((s) => [s.id, s])
      )

      const bootAndReturn = async (matched: AvailableModelOption): Promise<ResolvedChatSelection> => {
        const localSpec =
          matched.localPsionic ??
          (options.fetchImpl === undefined &&
          (matched.provider === "psionic-pq4a" ||
            matched.provider === "psionic-nemochonk" ||
            matched.provider === "psionic-glimmer")
            ? installedSpecsById.get(matched.id)
            : undefined)
        const needsVerify =
          localSpec !== undefined &&
          (matched.status === "local-installed" ||
            (options.fetchImpl === undefined && !verifiedLocalPsionicPorts.has(localSpec.port)))
        if (localSpec && needsVerify) {
          const baseUrl = await ensureLocalPsionicServer(localSpec, {
            onProgress: options.onProgress,
            fetchImpl,
            homeDir
          })
          verifiedLocalPsionicPorts.add(localSpec.port)
          const liveModels = await probeOpenAiModels(baseUrl, undefined, fetchImpl, 2000)
          const liveId =
            localSpec.kind === "pq4a"
              ? "local/pq4a"
              : localSpec.kind === "nemochonk"
                ? "local/mistral-5-nano"
                : localSpec.kind === "glimmer"
                  ? "local/muse-glimmer-1.5"
                  : (liveModels[0]?.id ?? matched.id)
          const provider = localPsionicProviderName(localSpec.kind)
          const siblingIds = new Set(
            ["local/pq4a", "local/mistral-5-nano", "local/muse-glimmer-1.5"].filter(
              (id) => id !== liveId
            )
          )
          const updatedCatalog = catalog.map((item) => {
            if (item.id === matched.id) {
              return {
                ...item,
                id: liveId,
                provider,
                status: "live" as const,
                aliases: [...(item.aliases ?? []), matched.id]
              }
            }
            if (siblingIds.has(item.id) && item.status === "live") {
              const siblingSpec = item.localPsionic ?? installedSpecsById.get(item.id)
              if (siblingSpec) {
                return {
                  ...item,
                  label: siblingSpec.label,
                  status: "local-installed" as const,
                  localPsionic: siblingSpec
                }
              }
            }
            return item
          })
          return {
            mode,
            cloudAuth,
            endpoint: { provider, protocol: "openai", baseUrl, model: liveId },
            catalog: updatedCatalog
          }
        }
        return { mode, cloudAuth, endpoint: optionToEndpoint(matched), catalog }
      }

      if (preferredModel) {
        if (!cloudCapabilities.cloudEnabled && explicitModel && !isSupportedLocalModel(explicitModel)) {
          throw new ChatProviderError({
            message: `Model '${explicitModel}' is not supported in Psionic Code v0.2. Supported local models: 'local/pq4a', 'local/mistral-5-nano', 'local/muse-glimmer-1.5'.`
          })
        }
        const matched = matchCatalogModel(catalog, preferredModel)
        if (matched) return bootAndReturn(matched)
        if (explicitModel) {
          const explicitCloud = cloudCapabilities.resolveExplicitCloudSelection({
            explicitModel,
            mode,
            cloudAuth,
            catalog,
            env
          })
          if (explicitCloud) return explicitCloud
          const firstLive = catalog.find(
            (c) => c.status !== "local-installed" && c.status !== "not-installed"
          )
          if (firstLive) {
            return { mode, cloudAuth, endpoint: { ...optionToEndpoint(firstLive), model: explicitModel }, catalog }
          }
        }
      }

      // Default local model is ALWAYS PQ4A (`local/pq4a`) when available;
      // Mistral 5 Nano (`local/mistral-5-nano`) is strictly selectable via `/model` or `--model`.
      if (mode !== "cloud") {
        const runningPq4a = catalog.find(
          (m) => m.status === "live" && m.provider === "psionic-pq4a"
        )
        if (runningPq4a) return bootAndReturn(runningPq4a)
      }
      if (cloudCapabilities.cloudEnabled && mode !== "local") {
        const cloudDefault = cloudCapabilities.selectDefaultCloudCatalogEndpoint(catalog, mode)
        if (cloudDefault) return { mode, cloudAuth, endpoint: cloudDefault, catalog }
      }
      const installedPq4a = catalog.find(
        (m) => m.localPsionic !== undefined && m.localPsionic.kind === "pq4a"
      )
      if (installedPq4a) return bootAndReturn(installedPq4a)
      if (mode !== "cloud") {
        const runningFlagship = catalog.find(
          (m) => m.status === "live" && m.provider.startsWith("psionic-") && m.provider !== "psionic-pylon"
        )
        if (runningFlagship) return bootAndReturn(runningFlagship)
      }
      const firstInstalled = catalog.find((m) => m.localPsionic !== undefined)
      if (firstInstalled) return bootAndReturn(firstInstalled)
      const runningPylon = catalog.find((m) => m.status === "live" && m.provider === "psionic-pylon")
      if (runningPylon) {
        return { mode, cloudAuth, endpoint: optionToEndpoint(runningPylon), catalog }
      }

      const anyLive = catalog.find((m) => m.status === "live")
      if (anyLive) return { mode, cloudAuth, endpoint: optionToEndpoint(anyLive), catalog }

      throw new ChatProviderError({
        message: cloudCapabilities.cloudEnabled
          ? "No chat-capable inference endpoint found. Run `psi login` for OpenAgents Cloud, " +
            "start a local Psionic server, pass --base-url <url>, or set ANTHROPIC_API_KEY / OPENAI_API_KEY."
          : "No local Psionic model is ready. Run `psionic-code setup`, open `/models`, or run `psionic-code models install pq4a`."
      })
    },
    catch: (error) =>
      error instanceof ChatProviderError
        ? error
        : new ChatProviderError({
            message: error instanceof Error ? error.message : String(error)
          })
  })

const verifiedLocalPsionicPorts = new Set<number>()

export function resetVerifiedLocalPsionicPortsForTest(): void {
  verifiedLocalPsionicPorts.clear()
}

export function isLocalPsionicPortVerifiedForTest(port: number): boolean {
  return verifiedLocalPsionicPorts.has(port)
}

export const resolveChatEndpoint = (
  options: ResolveEndpointOptions = {}
): Effect.Effect<ChatEndpoint, ChatProviderError> =>
  Effect.suspend(() => {
    const env = options.env ?? process.env
    const explicitUrl =
      options.baseUrl ??
      readEnv(env, "PSIONIC_BASE_URL") ??
      readEnv(env, "OA_PSIONIC_QWEN4_URL") ??
      readEnv(env, "OA_PSIONIC_ERGO_LOCAL_URL") ??
      readEnv(env, "OA_PSIONIC_ERGO_URL")
    const requestedModel = (options.model ?? readEnv(env, "PSIONIC_MODEL"))?.trim().toLowerCase()
    const wantsMistral5Nano = requestedModel !== undefined && isSupportedLocalMistral5NanoModel(requestedModel)
    const wantsMuseGlimmer = requestedModel !== undefined && isSupportedLocalMuseGlimmerModel(requestedModel)
    const wantsPq4a = requestedModel === undefined || isSupportedLocalPq4aModel(requestedModel)
    const fastPort = wantsMistral5Nano ? 8095 : wantsMuseGlimmer ? 8096 : 8093
    // On first resolution of a local Psionic port in a real process (`options.fetchImpl === undefined`),
    // route through `resolveChatSelection` -> `ensureLocalPsionicServer` so any stale/upgraded/ephemeral
    // sidecar binary left on `:8093`/`:8095`/`:8096` is automatically replaced before taking the fast `/props` shortcut.
    if (
      explicitUrl ||
      (!wantsPq4a && !wantsMistral5Nano && !wantsMuseGlimmer) ||
      (options.fetchImpl === undefined && !verifiedLocalPsionicPorts.has(fastPort))
    ) {
      return resolveChatSelection(options).pipe(Effect.map((selection) => selection.endpoint))
    }
    const fastProvider = wantsMistral5Nano
      ? "psionic-nemochonk"
      : wantsMuseGlimmer
        ? "psionic-glimmer"
        : "psionic-pq4a"
    const fastModel = wantsMistral5Nano
      ? "local/mistral-5-nano"
      : wantsMuseGlimmer
        ? "local/muse-glimmer-1.5"
        : "local/pq4a"
    const fetchImpl = options.fetchImpl ?? fetch
    return Effect.tryPromise({
      try: async (): Promise<ChatEndpoint | undefined> => {
        const props = await probePsionicServerProps(fastPort, fetchImpl, 250)
        return props
          ? {
              provider: fastProvider,
              protocol: "openai",
              baseUrl: `http://127.0.0.1:${fastPort}/v1`,
              model: fastModel,
              ...(props.contextWindowTokens !== undefined
                ? { contextLimit: props.contextWindowTokens }
                : {}),
              ...(props.maxSlots !== undefined ? { maxSlots: props.maxSlots } : {})
            }
          : undefined
      },
      catch: () => undefined
    }).pipe(
      Effect.orElseSucceed(() => undefined),
      Effect.flatMap((fastHit) =>
        fastHit !== undefined
          ? Effect.succeed(fastHit)
          : resolveChatSelection(options).pipe(Effect.map((selection) => selection.endpoint))
      )
    )
  })

export interface ParsedToolCallDelta {
  readonly index: number
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly kind?: ResponsesToolKind | undefined
  readonly argumentsDelta?: string | undefined
  readonly argumentsReplace?: string | undefined
  readonly thoughtSignature?: string | undefined
  readonly thoughtSignatureModelId?: string | undefined
}

export interface ParsedSseStreamError {
  readonly type?: string | undefined
  readonly code?: string | undefined
  readonly message: string
  readonly status?: number | undefined
  readonly overloaded: boolean
}

export interface ParsedSseChunk {
  readonly delta?: string | undefined
  readonly reasoningDelta?: string | undefined
  readonly reasoningEncryptedContent?: string | undefined
  readonly reasoningItemId?: string | undefined
  readonly thoughtSignature?: string | undefined
  readonly thoughtSignatureModelId?: string | undefined
  readonly toolCallDeltas?: ReadonlyArray<ParsedToolCallDelta> | undefined
  readonly toolCallBlockStoppedIndex?: number | undefined
  readonly additionalStoppedToolIndices?: ReadonlyArray<number> | undefined
  readonly usage?: ChatUsage | undefined
  readonly serverTokPerSec?: number | undefined
  readonly serverTtftMs?: number | undefined
  readonly serverAvgAccept?: number | undefined
  readonly harness?: ChatHarnessMetrics | undefined
  readonly finishReason?: string | undefined
  readonly stopDetail?: string | undefined
  readonly done?: boolean | undefined
  readonly streamError?: ParsedSseStreamError | undefined
}

function nonEmptyString(value: string | null | undefined): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

export function isGeminiThoughtSignatureEndpoint(
  endpoint: Pick<ChatEndpoint, "model" | "baseUrl">
): boolean {
  const normalizedModel = normalizeThoughtSignatureModelId(endpoint.model)
  return (
    normalizedModel.startsWith("google/gemini-") ||
    normalizedModel.includes("gemini") ||
    endpoint.baseUrl.toLowerCase().includes("googleapis.com")
  )
}

export function parseSseDataPayload(
  protocol: ChatWireProtocol,
  rawData: string,
  sseEventType?: string
): ParsedSseChunk | undefined {
  const trimmed = rawData.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed === "[DONE]") return { done: true }
  const decodedRawJson = decodeUnknownJsonString(trimmed)
  if (Option.isNone(decodedRawJson)) return undefined
  const rawJson = decodedRawJson.value

  if (protocol === "openai-responses") {
    return parseResponsesSsePayload(rawJson, sseEventType)
  }

  if (typeof rawJson === "object" && rawJson !== null && !Array.isArray(rawJson)) {
    const rec = rawJson as Record<string, unknown>
    const errObj =
      typeof rec.error === "object" && rec.error !== null && !Array.isArray(rec.error)
        ? (rec.error as Record<string, unknown>)
        : undefined
    if (rec.type === "error" || errObj !== undefined) {
      const errType =
        typeof errObj?.type === "string"
          ? errObj.type
          : typeof rec.error_type === "string"
            ? rec.error_type
            : undefined
      const rawCode = errObj?.code ?? errObj?.status ?? rec.status ?? rec.code
      const numericStatus =
        typeof rawCode === "number" && Number.isFinite(rawCode)
          ? Math.floor(rawCode)
          : typeof rawCode === "string" && /^\d{3}$/.test(rawCode)
            ? Number.parseInt(rawCode, 10)
            : errType === "overloaded_error"
              ? 529
              : undefined
      const errCode =
        typeof rawCode === "string" && rawCode.trim().length > 0 && !/^\d{3}$/.test(rawCode.trim())
          ? rawCode.trim()
          : undefined
      const rawErrMessage =
        (typeof errObj?.message === "string" && errObj.message.trim()) ||
        (typeof rec.message === "string" && rec.message.trim()) ||
        errType ||
        "Stream error"
      const errMessage = stripLegacyStreamInterruptedUserAdvice(rawErrMessage) || rawErrMessage
      const overloaded =
        numericStatus === 529 ||
        numericStatus === 503 ||
        numericStatus === 429 ||
        errType === "overloaded_error" ||
        /overload|529|temporarily unavailable|server busy|capacity/i.test(errMessage)
      return {
        streamError: {
          ...(errType !== undefined ? { type: errType } : {}),
          ...(errCode !== undefined ? { code: errCode } : {}),
          message: errMessage,
          ...(numericStatus !== undefined ? { status: numericStatus } : {}),
          overloaded
        }
      }
    }
  }

  if (protocol === "anthropic") return cloudCapabilities.parseAnthropicSsePayload(rawJson)

  const decoded = Schema.decodeUnknownOption(OpenAiSsePayload)(rawJson)
  if (Option.isNone(decoded)) return undefined
  const payload = decoded.value
  const choice0 = payload.choices?.[0]
  const finishReason = nonEmptyString(choice0?.finish_reason)
  const stopDetail = nonEmptyString(choice0?.stop_detail ?? payload.stop_detail)
  const delta = choice0?.delta
  const deltaGoogle = delta?.extra_content?.google ?? undefined
  const isGoogleThoughtDelta = deltaGoogle?.thought === true
  const rawContentText = typeof delta?.content === "string" ? delta.content : undefined
  const text = isGoogleThoughtDelta ? undefined : rawContentText
  const reasoning =
    typeof delta?.reasoning_content === "string"
      ? delta.reasoning_content
      : typeof delta?.reasoning === "string"
        ? delta.reasoning
        : isGoogleThoughtDelta
          ? rawContentText
          : undefined
  const deltaThoughtSignature = nonEmptyString(
    deltaGoogle?.thought_signature ??
      deltaGoogle?.thoughtSignature ??
      delta?.thought_signature ??
      delta?.thoughtSignature
  )
  const deltaThoughtSignatureModelId = nonEmptyString(
    deltaGoogle?.thoughtSignatureModelId ?? deltaGoogle?.thought_signature_model_id
  )
  const rawToolCalls = delta?.tool_calls
  const toolCallDeltas: ReadonlyArray<ParsedToolCallDelta> | undefined =
    rawToolCalls && rawToolCalls.length > 0
      ? rawToolCalls.map((tc, idx) => {
          const tcGoogle = tc.extra_content?.google ?? undefined
          const tcSignature =
            nonEmptyString(
              tcGoogle?.thought_signature ??
                tcGoogle?.thoughtSignature ??
                tc.thought_signature ??
                tc.thoughtSignature
            ) ?? (idx === 0 ? deltaThoughtSignature : undefined)
          const tcSignatureModelId =
            nonEmptyString(
              tcGoogle?.thoughtSignatureModelId ?? tcGoogle?.thought_signature_model_id
            ) ?? deltaThoughtSignatureModelId
          return {
            index: tc.index ?? idx,
            id: nonEmptyString(tc.id),
            name: nonEmptyString(tc.function?.name),
            argumentsDelta:
              typeof tc.function?.arguments === "string" ? tc.function.arguments : undefined,
            thoughtSignature: tcSignature,
            thoughtSignatureModelId: tcSignatureModelId
          }
        })
      : undefined
  const usage: ChatUsage | undefined = extractUsageWithCacheTelemetry(
    payload.usage,
    payload.meta_info
  )

  const serverTokPerSec =
    payload.psionic_metrics?.decodeTokPerSec ?? payload.timings?.predicted_per_second
  const serverTtftMs = payload.psionic_metrics?.ttftMs
  const serverAvgAccept = payload.psionic_metrics?.avgAccept
  const rawHarness = payload.psionic_harness
  const harness: ChatHarnessMetrics | undefined =
    rawHarness && typeof rawHarness.profile === "string" && rawHarness.profile.length > 0
      ? {
          profile: rawHarness.profile,
          loopsCaught: rawHarness.loops_caught ?? 0,
          rewinds: rawHarness.rewinds ?? 0,
          indentMasks: rawHarness.indent_masks ?? 0,
          closeNudges: rawHarness.close_nudges ?? 0,
          ...(rawHarness.steps !== undefined ? { steps: rawHarness.steps } : {}),
          ...(rawHarness.min_p_active !== undefined ? { minPActive: rawHarness.min_p_active } : {}),
          ...(rawHarness.close_peak_prob !== undefined
            ? { closePeakProb: rawHarness.close_peak_prob }
            : {}),
          ...(rawHarness.margin_ema !== undefined ? { marginEma: rawHarness.margin_ema } : {}),
          ...(rawHarness.gdn_min_rank !== undefined ? { gdnMinRank: rawHarness.gdn_min_rank } : {}),
          ...(rawHarness.gdn_osc_max !== undefined ? { gdnOscMax: rawHarness.gdn_osc_max } : {})
        }
      : undefined

  if (
    text === undefined &&
    reasoning === undefined &&
    deltaThoughtSignature === undefined &&
    toolCallDeltas === undefined &&
    usage === undefined &&
    finishReason === undefined &&
    stopDetail === undefined &&
    serverTokPerSec === undefined &&
    harness === undefined
  ) {
    return undefined
  }
  return {
    delta: text,
    reasoningDelta: reasoning,
    thoughtSignature: deltaThoughtSignature,
    thoughtSignatureModelId: deltaThoughtSignatureModelId,
    toolCallDeltas,
    usage,
    finishReason,
    ...(stopDetail !== undefined ? { stopDetail } : {}),
    serverTokPerSec,
    serverTtftMs,
    serverAvgAccept,
    harness
  } satisfies ParsedSseChunk
}

const THINK_OPEN_TAG_RE = /<{1,2}(?:think|thinking|thought|antml:thinking)>/i
const THINK_CLOSE_TAG_RE = /<\/(?:think|thinking|thought|antml:thinking)>/i
const THINK_ANY_TAG_RE = /<{1,2}\/?(?:think|thinking|thought|antml:thinking)>/i
const THINK_TAG_PREFIX_CANDIDATES: ReadonlyArray<string> = [
  "<think>",
  "<<think>",
  "</think>",
  "<thinking>",
  "<<thinking>",
  "</thinking>",
  "<thought>",
  "</thought>",
  "<antml:thinking>",
  "</antml:thinking>"
]

function trailingThinkTagPrefixLength(text: string): number {
  const lower = text.toLowerCase()
  let best = 0
  for (const tag of THINK_TAG_PREFIX_CANDIDATES) {
    const maxCheck = Math.min(lower.length, tag.length - 1)
    for (let len = maxCheck; len > best; len -= 1) {
      if (lower.endsWith(tag.slice(0, len))) {
        best = len
        break
      }
    }
  }
  return best
}

const STRAY_REASONING_PREFIX_RE = /^\s*(?:t?urn:\s*)?<{1,2}(?:think|thinking|thought|antml:thinking)>\s*/i
const STRAY_REASONING_TAG_RE = /<{1,2}\/?(?:think|thinking|thought|antml:thinking)>/gi

export function sanitizeStreamedReasoningChunk(chunk: string, isFirstChunk: boolean): string {
  let out = chunk
  if (isFirstChunk && STRAY_REASONING_PREFIX_RE.test(out)) {
    out = out.replace(STRAY_REASONING_PREFIX_RE, "")
  }
  if (out.includes("<")) {
    out = out.replace(STRAY_REASONING_TAG_RE, "")
  }
  return out
}

const LOOP_BOX_OR_RULE_CHARS = new Set([
  "\u2500",
  "\u2501",
  "\u2550",
  "-",
  "_",
  "=",
  "\u2502",
  "\u2503",
  "\u2551",
  "|",
  "\u250C",
  "\u2510",
  "\u2514",
  "\u2518",
  "\u2554",
  "\u2557",
  "\u255A",
  "\u255D",
  "\u251C",
  "\u2524",
  "\u252C",
  "\u2534",
  "\u253C",
  "+",
  "*"
])

function isBoxOrRuleUnit(unit: string): boolean {
  let nonWs = 0
  let boxChars = 0
  for (let i = 0; i < unit.length; i += 1) {
    const ch = unit[i]!
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") continue
    nonWs += 1
    if (LOOP_BOX_OR_RULE_CHARS.has(ch)) boxChars += 1
  }
  return nonWs === 0 || boxChars / nonWs >= 0.8
}

function isSingleRepeatedSymbolOrHexDigitUnit(unit: string): boolean {
  let seenChar: string | undefined
  for (let i = 0; i < unit.length; i += 1) {
    const ch = unit[i]!
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") continue
    const lower = ch.toLowerCase()
    const isHexOrDot =
      (lower >= "0" && lower <= "9") || (lower >= "a" && lower <= "f") || lower === "."
    if (!isHexOrDot) return false
    if (seenChar === undefined) seenChar = lower
    else if (seenChar !== lower) return false
  }
  return seenChar !== undefined
}

export interface TrailingPeriodicRepeatMatch {
  readonly startIndex: number
  readonly period: number
  readonly reps: number
}

/**
 * Phase-invariant O(W) backward periodic cycle finder over the trailing window of `rawText`.
 * Catches micro-token limit cycles (e.g. `.10.10.10...` at >= 36 chars / 12x), medium phrase
 * loops, and 50–360 char block repeats while exempting markdown rules, ASCII table borders,
 * whitespace indentation, and <= 64-char hex/zero constants.
 */
export function findTrailingPeriodicRepeat(rawText: string): TrailingPeriodicRepeatMatch | undefined {
  const trimmedEnd = rawText.replace(/[\r\n]+$/, "")
  if (trimmedEnd.length < 36) return undefined
  const windowOffset = Math.max(0, trimmedEnd.length - 2_400)
  const tail = trimmedEnd.slice(windowOffset)
  const n = tail.length
  const maxP = Math.min(360, Math.floor(n / 3))

  for (let p = 1; p <= maxP; p += 1) {
    if (tail[n - 1] !== tail[n - 1 - p] || tail[n - 1] !== tail[n - 1 - 2 * p]) {
      continue
    }
    let i = n - 1
    while (i >= p && tail[i] === tail[i - p]) {
      i -= 1
    }
    const start = i + 1 - p
    const spanLen = n - start
    const reps = Math.floor(spanLen / p)
    if (reps < 3) continue

    const unit = tail.slice(n - p)
    if (isBoxOrRuleUnit(unit)) continue
    if (isSingleRepeatedSymbolOrHexDigitUnit(unit)) {
      if (spanLen < 120) continue
      return { startIndex: windowOffset + start, period: p, reps }
    }
    const meetsThreshold =
      p <= 3
        ? reps >= 12 && spanLen >= 36
        : p <= 15
          ? reps >= 7 && spanLen >= 48
          : p < 50
            ? reps >= 4 && spanLen >= 80
            : reps >= 3 && spanLen >= 150
    if (meetsThreshold) {
      return { startIndex: windowOffset + start, period: p, reps }
    }
  }
  return undefined
}

/**
 * Strips any trailing degenerate repetition loop from `text` (up to 3 nested tail passes).
 */
export function stripTrailingRepetitionLoop(text: string): string {
  let cur = text
  for (let pass = 0; pass < 3; pass += 1) {
    const hit = findTrailingPeriodicRepeat(cur)
    if (!hit) break
    cur = cur.slice(0, hit.startIndex).replace(/[ \t\r\n]+$/, "")
  }
  return cur
}

/**
 * Detects degenerate repetition loops in streamed reasoning or assistant text, including
 * short GDN micro-token limit cycles (`.10.10.10...`), consecutive phrase repeats, and
 * repeated >= 45-char sentences/lines.
 */
export function detectReasoningRepetitionLoop(reasoning: string): boolean {
  if (findTrailingPeriodicRepeat(reasoning) !== undefined) {
    return true
  }
  if (reasoning.length < 360) return false
  // 1. Consecutive repeating phrase at the trailing edge (whitespace-normalized)
  const tailWindow = reasoning.slice(-1_800).replace(/[ \t]+/g, " ")
  if (/([\s\S]{50,360}?)\1\1/.test(tailWindow)) {
    return true
  }
  // 2. Repeated long paragraph/line/sentence (>= 45 chars appearing >= 4 times)
  const counts = new Map<string, number>()
  const parts = reasoning.split(/\n+|(?<=[.!?])\s+/)
  for (const rawPart of parts) {
    const norm = rawPart.replace(/\s+/g, " ").trim().toLowerCase()
    if (norm.length < 45) continue
    const key = norm.slice(0, 140)
    const next = (counts.get(key) ?? 0) + 1
    if (next >= 4) return true
    counts.set(key, next)
  }
  return false
}

export function detectOutputRepetitionLoop(text: string): boolean {
  if (findTrailingPeriodicRepeat(text) !== undefined) {
    return true
  }
  if (text.length < 400) return false
  // Check trailing lines outside code fences for 6+ consecutive identical or periodic blocks
  const lines = text
    .slice(-3_200)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("```") && !l.startsWith("~~~") && !isBoxOrRuleUnit(l))
  const n = lines.length
  const maxLinePeriod = Math.min(16, Math.floor(n / 6))
  for (let p = 1; p <= maxLinePeriod; p += 1) {
    let i = n - 1
    while (i >= p && lines[i] === lines[i - p]) {
      i -= 1
    }
    const matchedLines = n - (i + 1 - p)
    const reps = Math.floor(matchedLines / p)
    if (reps >= 6) {
      let blockChars = 0
      for (let k = n - p; k < n; k += 1) blockChars += lines[k]!.length
      if (blockChars * reps >= 240) return true
    }
  }
  return false
}

function resolveLocalQwen4MaxReasoningChars(effort: ReasoningEffortProfile | undefined): number {
  if (effort === "high" || effort === "xhigh") return 24_000
  if (effort === "medium" || effort === "auto" || effort === undefined) return 14_000
  return 8_000
}

export interface ThinkSplitPart {
  readonly kind: "delta" | "reasoning"
  readonly text: string
}

export interface ThinkTagSplitter {
  readonly push: (chunk: string) => ReadonlyArray<ThinkSplitPart>
  readonly flush: () => ReadonlyArray<ThinkSplitPart>
}

/**
 * Stateful streaming splitter that extracts inline `<think>...</think>` (and variant
 * `<<think>`, `<thinking>`, `<thought>`, `<antml:thinking>`) spans from `delta.content`
 * chunks even when tags are split across SSE boundaries, and strips orphan closing think
 * tags so thinking markup never leaks into visible assistant prose.
 */
export function createThinkTagSplitter(): ThinkTagSplitter {
  let inThink = false
  let pending = ""

  return {
    push(chunk: string): ReadonlyArray<ThinkSplitPart> {
      const out: Array<ThinkSplitPart> = []
      pending += chunk

      while (pending.length > 0) {
        if (!inThink) {
          const openMatch = THINK_OPEN_TAG_RE.exec(pending)
          const closeMatch = THINK_CLOSE_TAG_RE.exec(pending)
          const openIdx = openMatch?.index ?? -1
          const closeIdx = closeMatch?.index ?? -1

          // Orphan closing tag outside think block (e.g. reasoning arrived in `reasoning_content`
          // and `</think>` leaked into `delta.content`): strip the tag cleanly without leaking it.
          if (closeIdx !== -1 && (openIdx === -1 || closeIdx < openIdx)) {
            if (closeIdx > 0) {
              out.push({ kind: "delta", text: pending.slice(0, closeIdx) })
            }
            pending = pending.slice(closeIdx + closeMatch![0].length)
            continue
          }
          if (openIdx !== -1 && openMatch) {
            if (openIdx > 0) {
              out.push({ kind: "delta", text: pending.slice(0, openIdx) })
            }
            pending = pending.slice(openIdx + openMatch[0].length)
            inThink = true
            continue
          }
          const keep = trailingThinkTagPrefixLength(pending)
          const safeLen = pending.length - keep
          if (safeLen > 0) {
            out.push({ kind: "delta", text: pending.slice(0, safeLen) })
            pending = pending.slice(safeLen)
          }
          break
        }

        const closeMatch = THINK_CLOSE_TAG_RE.exec(pending)
        const dupOpenMatch = THINK_OPEN_TAG_RE.exec(pending)
        const closeIdx = closeMatch?.index ?? -1
        const dupOpenIdx = dupOpenMatch?.index ?? -1

        // Strip nested/duplicate open think tags inside reasoning
        if (dupOpenIdx !== -1 && (closeIdx === -1 || dupOpenIdx < closeIdx)) {
          if (dupOpenIdx > 0) {
            out.push({ kind: "reasoning", text: pending.slice(0, dupOpenIdx) })
          }
          pending = pending.slice(dupOpenIdx + dupOpenMatch![0].length)
          continue
        }
        if (closeIdx !== -1 && closeMatch) {
          if (closeIdx > 0) {
            out.push({ kind: "reasoning", text: pending.slice(0, closeIdx) })
          }
          pending = pending.slice(closeIdx + closeMatch[0].length)
          inThink = false
          continue
        }
        const keep = trailingThinkTagPrefixLength(pending)
        const safeLen = pending.length - keep
        if (safeLen > 0) {
          out.push({ kind: "reasoning", text: pending.slice(0, safeLen) })
          pending = pending.slice(safeLen)
        }
        break
      }

      return out
    },

    flush(): ReadonlyArray<ThinkSplitPart> {
      if (pending.length === 0) return []
      const text = pending
      pending = ""
      return [{ kind: inThink ? "reasoning" : "delta", text }]
    }
  }
}

interface OpenAiAssistantToolCallMessage {
  readonly role: "assistant"
  readonly content: string | null
  reasoning_content?: string
  extra_content?: {
    readonly google: {
      readonly thought_signature: string
    }
  }
  readonly tool_calls: ReadonlyArray<object>
}

interface OpenAiWireToolCall {
  readonly id: string
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly arguments: string
  }
  extra_content?: {
    readonly google: {
      readonly thought_signature: string
    }
  }
}

function shouldReplayThoughtSignature(
  signature: string | undefined,
  signatureModelId: string | undefined,
  isGeminiTarget: boolean,
  targetModelId: string
): signature is string {
  if (!isGeminiTarget || !signature) return false
  if (!signatureModelId) return true
  const normalizedSigModel = normalizeThoughtSignatureModelId(signatureModelId)
  return !normalizedSigModel || !targetModelId || normalizedSigModel === targetModelId
}

export function splitSystemPromptAtDynamicBoundary(systemPrompt: string): {
  readonly staticPart: string
  readonly dynamicPart: string
} {
  const idx = systemPrompt.indexOf(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
  if (idx === -1) return { staticPart: systemPrompt.trim(), dynamicPart: "" }
  const staticPart = systemPrompt.slice(0, idx).trim()
  const dynamicPart = systemPrompt
    .slice(idx + PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY.length)
    .split(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join("\n\n")
  return { staticPart, dynamicPart }
}

export function stripSystemPromptDynamicBoundary(systemPrompt: string): string {
  const { staticPart, dynamicPart } = splitSystemPromptAtDynamicBoundary(systemPrompt)
  return !staticPart ? dynamicPart : !dynamicPart ? staticPart : `${staticPart}\n\n${dynamicPart}`
}

export const DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES = 8
export const DEFAULT_MAX_ACTIVE_IMAGES = 4
export function isLocalVisionCapableEndpoint(
  endpoint: Pick<ChatEndpoint, "model"> & {
    readonly provider?: string | undefined
  }
): boolean {
  const providerLow = (endpoint.provider ?? "").trim().toLowerCase()
  if (providerLow === "psionic-glimmer") return true
  return isSupportedLocalMuseGlimmerModel(endpoint.model)
}

export const isVisionCapableEndpoint: typeof cloudCapabilities.isVisionCapableEndpoint = (ep) =>
  isLocalVisionCapableEndpoint(ep) || cloudCapabilities.isVisionCapableEndpoint(ep)

export function summarizeStrippedImageAttachments(
  images: ReadonlyArray<ChatImageAttachment>,
  reason: "compacted" | "stale_window" | "text_only_model" = "stale_window"
): string {
  if (images.length === 0) return ""
  const reasonLabel =
    reason === "compacted"
      ? "image compacted"
      : reason === "text_only_model"
        ? "image omitted for text-only model"
        : "image omitted outside active window"
  return images
    .map((img, idx) => {
      const approxBytes = Math.floor((img.dataBase64.length * 3) / 4)
      const kb = Math.max(1, Math.round(approxBytes / 1024))
      const label = img.label?.trim() || `image #${idx + 1}`
      return `[${reasonLabel}: ${label} (${img.mediaType}, ~${kb} KB)]`
    })
    .join("\n")
}

/**
 * Strips base64 image payloads outside the active recent message/image window (or completely
 * during compaction / text-only fallback) and replaces them with concise text summaries
 * while preserving all message roles, tool calls, and `thought_signature` metadata.
 */
export function stripImagesOutsideActiveWindow(
  messages: ReadonlyArray<ChatMessage>,
  options: {
    readonly maxRecentMessages?: number | undefined
    readonly maxActiveImages?: number | undefined
    readonly reason?: "compacted" | "stale_window" | "text_only_model" | undefined
  } = {}
): ReadonlyArray<ChatMessage> {
  const maxRecentMessages = Math.max(
    0,
    Math.floor(options.maxRecentMessages ?? DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES)
  )
  const maxActiveImages = Math.max(
    0,
    Math.floor(options.maxActiveImages ?? DEFAULT_MAX_ACTIVE_IMAGES)
  )
  const reason = options.reason ?? "stale_window"

  const nonSystemIndices: Array<number> = []
  for (let i = 0; i < messages.length; i += 1) {
    if (messages[i]!.role !== "system") nonSystemIndices.push(i)
  }
  const activeIndexSet = new Set<number>(
    maxRecentMessages > 0 ? nonSystemIndices.slice(-maxRecentMessages) : []
  )

  const keptImageCountByIndex = new Map<number, number>()
  let remainingImageBudget = maxActiveImages
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!
    if (!msg.images || msg.images.length === 0) continue
    if (!activeIndexSet.has(i) || remainingImageBudget <= 0) {
      keptImageCountByIndex.set(i, 0)
      continue
    }
    const keepCount = Math.min(msg.images.length, remainingImageBudget)
    keptImageCountByIndex.set(i, keepCount)
    remainingImageBudget -= keepCount
  }

  let changed = false
  const out = messages.map((msg, idx): ChatMessage => {
    if (!msg.images || msg.images.length === 0) return msg
    const keepCount = keptImageCountByIndex.get(idx) ?? 0
    if (keepCount >= msg.images.length) return msg
    changed = true
    const stripped = msg.images.slice(0, msg.images.length - keepCount)
    const kept = keepCount > 0 ? msg.images.slice(msg.images.length - keepCount) : []
    const summaryNote = summarizeStrippedImageAttachments(stripped, reason)
    const nextContent =
      msg.content.trim().length > 0 ? `${msg.content}\n${summaryNote}` : summaryNote
    const { images: _dropped, ...rest } = msg
    return kept.length > 0 ? { ...rest, content: nextContent, images: kept } : { ...rest, content: nextContent }
  })
  return changed ? out : messages
}

export interface SerializeMultimodalOptions {
  readonly maxActiveImageMessages?: number | undefined
  readonly maxActiveImages?: number | undefined
}

export function serializeOpenAiMessages(
  messages: ReadonlyArray<ChatMessage>,
  preserveReasoning: boolean,
  targetEndpoint?: Pick<ChatEndpoint, "model" | "baseUrl"> & {
    readonly provider?: string | undefined
    readonly protocol?: ChatWireProtocol | undefined
  },
  multimodalOptions?: SerializeMultimodalOptions
): ReadonlyArray<object> {
  const targetSupportsVision =
    cloudCapabilities.cloudEnabled &&
    (targetEndpoint === undefined || isVisionCapableEndpoint(targetEndpoint))
  if (targetSupportsVision) {
    return cloudCapabilities.serializeVisionOpenAiMessages(
      messages,
      preserveReasoning,
      targetEndpoint,
      multimodalOptions
    )
  }

  const localVisionSupported =
    targetEndpoint !== undefined && isLocalVisionCapableEndpoint(targetEndpoint)
  const isGeminiTarget =
    targetEndpoint !== undefined && isGeminiThoughtSignatureEndpoint(targetEndpoint)
  const targetModelId = targetEndpoint ? normalizeThoughtSignatureModelId(targetEndpoint.model) : ""
  const preparedMessages = stripImagesOutsideActiveWindow(
    messages,
    localVisionSupported
      ? {
          maxRecentMessages:
            multimodalOptions?.maxActiveImageMessages ?? DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES,
          maxActiveImages: multimodalOptions?.maxActiveImages ?? DEFAULT_MAX_ACTIVE_IMAGES,
          reason: "stale_window"
        }
      : {
          maxRecentMessages: 0,
          maxActiveImages: 0,
          reason: "text_only_model"
        }
  )

  if (localVisionSupported && preparedMessages.some((m) => m.images && m.images.length > 0)) {
    const out: Array<object> = []
    let pendingToolImages: Array<{ readonly toolName: string; readonly image: ChatImageAttachment }> =
      []
    const flushToolImages = (): void => {
      if (pendingToolImages.length === 0) return
      const parts: Array<object> = []
      for (const entry of pendingToolImages) {
        const label = entry.image.label?.trim() || entry.toolName
        parts.push({ type: "text", text: `[Attached image from ${entry.toolName}: ${label}]` })
        parts.push({
          type: "image_url",
          image_url: { url: `data:${entry.image.mediaType};base64,${entry.image.dataBase64}` }
        })
      }
      out.push({ role: "user", content: parts })
      pendingToolImages = []
    }
    for (const m of preparedMessages) {
      if (m.role !== "tool" && m.role !== "user" && pendingToolImages.length > 0) {
        flushToolImages()
      }
      if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
        out.push({
          role: "assistant",
          content: m.content.length > 0 ? m.content : null,
          ...(preserveReasoning && m.reasoningContent
            ? { reasoning_content: m.reasoningContent }
            : {}),
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: "function" as const,
            function: { name: tc.name, arguments: tc.arguments }
          }))
        })
        continue
      }
      if (m.role === "assistant") {
        const cleanedContent =
          m.content.length >= 36 ? stripTrailingRepetitionLoop(m.content) : m.content
        const contentWasPureLoop = m.content.trim().length > 0 && cleanedContent.trim().length === 0
        const cleanedReasoning =
          preserveReasoning && m.reasoningContent && !contentWasPureLoop
            ? stripTrailingRepetitionLoop(m.reasoningContent)
            : ""
        const hasReasoning =
          preserveReasoning &&
          cleanedReasoning.trim().length > 0 &&
          !detectReasoningRepetitionLoop(cleanedReasoning)
        out.push({
          role: "assistant",
          content: contentWasPureLoop ? USER_INTERRUPTED_TURN_NOTE : cleanedContent,
          ...(hasReasoning ? { reasoning_content: cleanedReasoning } : {})
        })
        continue
      }
      if (m.role === "tool") {
        out.push({ role: "tool", tool_call_id: m.toolCallId ?? "call_0", content: m.content })
        if (m.images && m.images.length > 0) {
          for (const image of m.images) {
            pendingToolImages.push({ toolName: m.toolName ?? "read", image })
          }
        }
        continue
      }
      if (m.role === "system") {
        const cleanedSys = stripSystemPromptDynamicBoundary(m.content)
        if (cleanedSys.trim().length > 0) out.push({ role: "system", content: cleanedSys })
        continue
      }
      if (m.role === "user" && ((m.images && m.images.length > 0) || pendingToolImages.length > 0)) {
        const parts: Array<object> = []
        for (const entry of pendingToolImages) {
          const label = entry.image.label?.trim() || entry.toolName
          parts.push({ type: "text", text: `[Attached image from ${entry.toolName}: ${label}]` })
          parts.push({
            type: "image_url",
            image_url: { url: `data:${entry.image.mediaType};base64,${entry.image.dataBase64}` }
          })
        }
        pendingToolImages = []
        if (m.content.length > 0) parts.push({ type: "text", text: m.content })
        for (const img of m.images ?? []) {
          parts.push({
            type: "image_url",
            image_url: { url: `data:${img.mediaType};base64,${img.dataBase64}` }
          })
        }
        out.push({ role: "user", content: parts })
        continue
      }
      out.push({ role: m.role, content: m.content })
    }
    flushToolImages()
    return out
  }

  return preparedMessages.flatMap((m): ReadonlyArray<object> => {
    if (m.role === "system") {
      const cleanedSys = stripSystemPromptDynamicBoundary(m.content)
      return cleanedSys.trim().length > 0 ? [{ role: "system", content: cleanedSys }] : []
    }
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      const wireToolCalls: ReadonlyArray<OpenAiWireToolCall> = m.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: tc.arguments },
        ...(shouldReplayThoughtSignature(
          tc.thoughtSignature,
          tc.thoughtSignatureModelId,
          isGeminiTarget,
          targetModelId
        )
          ? { extra_content: { google: { thought_signature: tc.thoughtSignature } } }
          : {})
      }))
      return [{
        role: "assistant",
        content: m.content.length > 0 ? m.content : null,
        ...(preserveReasoning && m.reasoningContent ? { reasoning_content: m.reasoningContent } : {}),
        ...(shouldReplayThoughtSignature(m.thoughtSignature, m.thoughtSignatureModelId, isGeminiTarget, targetModelId)
          ? { extra_content: { google: { thought_signature: m.thoughtSignature } } }
          : {}),
        tool_calls: wireToolCalls
      } satisfies OpenAiAssistantToolCallMessage]
    }
    if (m.role === "assistant") {
      const cleanedContent =
        m.content.length >= 36 ? stripTrailingRepetitionLoop(m.content) : m.content
      const contentWasPureLoop = m.content.trim().length > 0 && cleanedContent.trim().length === 0
      const cleanedReasoning =
        preserveReasoning && m.reasoningContent && !contentWasPureLoop
          ? stripTrailingRepetitionLoop(m.reasoningContent)
          : ""
      const hasReasoning =
        preserveReasoning &&
        cleanedReasoning.trim().length > 0 &&
        !detectReasoningRepetitionLoop(cleanedReasoning)
      const hasSig = shouldReplayThoughtSignature(m.thoughtSignature, m.thoughtSignatureModelId, isGeminiTarget, targetModelId)
      return [{
        role: "assistant",
        content: contentWasPureLoop ? USER_INTERRUPTED_TURN_NOTE : cleanedContent,
        ...(hasReasoning ? { reasoning_content: cleanedReasoning } : {}),
        ...(hasSig ? { extra_content: { google: { thought_signature: m.thoughtSignature } } } : {})
      }]
    }
    if (m.role === "tool") {
      return [{ role: "tool", tool_call_id: m.toolCallId ?? "call_0", content: m.content }]
    }
    return [{ role: m.role, content: m.content }]
  })
}

export interface OpenAiWireTool {
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly description: string
    readonly parameters: ToolWireDefinition["parameters"]
    readonly strict?: boolean | undefined
  }
}

export function serializeOpenAiWireTools(
  tools: ReadonlyArray<ToolWireDefinition>,
  options?: SerializeWireToolsOptions
): ReadonlyArray<OpenAiWireTool> {
  return tools.map((t) => {
    const emitStrict = shouldEmitToolStrictFlag(t, options)
    return {
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
        ...(emitStrict ? { strict: true } : {})
      }
    }
  })
}

const MAX_REJECTED_STRICT_ENDPOINTS = 64
const strictToolsRejectedEndpoints = new Set<string>()
let cachedPreferenceStrictTools:
  | { readonly homeDir: string; readonly value: boolean | undefined; readonly expiresAt: number }
  | undefined

export function parseStrictToolsEnvOverride(
  env: NodeJS.ProcessEnv = process.env
): boolean | undefined {
  const raw = (env["PSIONIC_STRICT_TOOLS"] ?? env["OA_PSIONIC_STRICT_TOOLS"])?.trim().toLowerCase()
  if (!raw) return undefined
  if (raw === "0" || raw === "false" || raw === "off" || raw === "no") return false
  if (raw === "1" || raw === "true" || raw === "on" || raw === "yes") return true
  return undefined
}

function readCachedStrictToolsPreference(homeDir?: string | undefined): boolean | undefined {
  const targetHome = homeDir ?? os.homedir()
  const now = Date.now()
  if (
    cachedPreferenceStrictTools &&
    cachedPreferenceStrictTools.homeDir === targetHome &&
    now < cachedPreferenceStrictTools.expiresAt
  ) {
    return cachedPreferenceStrictTools.value
  }
  const value = readStoredPreferences(targetHome)?.strictTools
  cachedPreferenceStrictTools = {
    homeDir: targetHome,
    value,
    expiresAt: now + 2_000
  }
  return value
}

export interface ResolveStrictToolsOptions {
  readonly strictTools?: boolean | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly homeDir?: string | undefined
}

export function isPsionicStrictToolsOptedOut(options?: ResolveStrictToolsOptions): boolean {
  if (options?.strictTools !== undefined) {
    return options.strictTools === false
  }
  const envOverride = parseStrictToolsEnvOverride(options?.env)
  if (envOverride !== undefined) {
    return envOverride === false
  }
  return readCachedStrictToolsPreference(options?.homeDir) === false
}

export function markStrictToolsUnsupportedForEndpoint(baseUrl: string): void {
  const key = normalizePsionicProbeCacheKey(baseUrl)
  if (strictToolsRejectedEndpoints.has(key)) strictToolsRejectedEndpoints.delete(key)
  strictToolsRejectedEndpoints.add(key)
  while (strictToolsRejectedEndpoints.size > MAX_REJECTED_STRICT_ENDPOINTS) {
    const oldest = strictToolsRejectedEndpoints.keys().next().value
    if (oldest === undefined) break
    strictToolsRejectedEndpoints.delete(oldest)
  }
}

export function supportsStrictToolsEndpoint(
  endpoint: Pick<ChatEndpoint, "protocol" | "baseUrl"> & {
    readonly strictTools?: boolean | undefined
  },
  options?: ResolveStrictToolsOptions
): boolean {
  if (endpoint.protocol === "anthropic") return false
  if (isPsionicStrictToolsOptedOut(options)) return false
  if (endpoint.strictTools === false) return false
  const key = normalizePsionicProbeCacheKey(endpoint.baseUrl)
  if (strictToolsRejectedEndpoints.has(key)) return false
  if (options?.strictTools === true || endpoint.strictTools === true) return true
  const localProbed = getCachedPsionicServerInfo(endpoint.baseUrl)?.info
  if (localProbed?.capabilities?.strict_tools !== undefined) {
    return localProbed.capabilities.strict_tools === true
  }
  const summary = getCachedEndpointServerInfo(endpoint.baseUrl)
  if (summary?.capabilities?.strictTools !== undefined) {
    return summary.capabilities.strictTools === true
  }
  return false
}

export function supportsStructuralTagEndpoint(
  endpoint: Pick<ChatEndpoint, "protocol" | "baseUrl">,
  options?: ResolveStrictToolsOptions
): boolean {
  if (endpoint.protocol === "anthropic") return false
  if (isPsionicStrictToolsOptedOut(options)) return false
  const key = normalizePsionicProbeCacheKey(endpoint.baseUrl)
  if (strictToolsRejectedEndpoints.has(key)) return false
  const localProbed = getCachedPsionicServerInfo(endpoint.baseUrl)?.info
  if (localProbed?.capabilities?.structural_tag !== undefined) {
    return localProbed.capabilities.structural_tag === true
  }
  const summary = getCachedEndpointServerInfo(endpoint.baseUrl)
  if (summary?.capabilities?.structuralTag !== undefined) {
    return summary.capabilities.structuralTag === true
  }
  return false
}

const MAX_RESPONSES_CHAIN_SESSIONS = 256
const responsesStoreRejectedEndpoints = new Set<string>()

interface ResponsesChainWatermark {
  readonly responseId: string
  readonly sentMessageCount: number
  readonly sentDigest: string
  readonly assistantToolCallIds: ReadonlyArray<string>
}

export interface ResponsesChainAttemptMeta {
  readonly chainKey: string
  readonly usedPreviousResponseId?: string | undefined
  readonly preparedCount: number
  readonly preparedDigest: string
}

const responsesChainStateCache = new Map<string, ResponsesChainWatermark>()

function fnv1aHex(parts: ReadonlyArray<string>): string {
  let h = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (const part of parts) {
    for (let i = 0; i < part.length; i += 1) {
      h ^= BigInt(part.charCodeAt(i))
      h = (h * prime) & mask
    }
    h ^= 0x1fn
    h = (h * prime) & mask
  }
  return h.toString(16).padStart(16, "0")
}

function computeMessagesChainDigest(messages: ReadonlyArray<ChatMessage>): string {
  const chunks: Array<string> = [String(messages.length)]
  for (const m of messages) {
    chunks.push(m.role, m.content, m.toolCallId ?? "", m.toolName ?? "")
    if (m.reasoningContent) chunks.push(m.reasoningContent)
    if (m.reasoningEncryptedContent) chunks.push(m.reasoningEncryptedContent)
    if (m.toolCalls && m.toolCalls.length > 0) {
      for (const tc of m.toolCalls) {
        chunks.push(tc.id, tc.name, tc.arguments, tc.kind ?? "")
      }
    }
    if (m.images && m.images.length > 0) {
      for (const img of m.images) {
        chunks.push(img.mediaType, String(img.dataBase64.length), img.dataBase64.slice(0, 64))
      }
    }
  }
  return fnv1aHex(chunks)
}

function buildResponsesChainCacheKey(
  endpoint: Pick<ChatEndpoint, "baseUrl" | "model" | "apiKey" | "headers">,
  sessionId?: string | undefined
): string {
  const baseKey = normalizePsionicProbeCacheKey(endpoint.baseUrl)
  const saltHeader =
    endpoint.headers?.["x-psionic-cache-salt"] ??
    endpoint.headers?.["X-Psionic-Cache-Salt"] ??
    ""
  const tenantFp = fnv1aHex([endpoint.apiKey ?? "", saltHeader])
  const ses = sessionId?.trim() || "__default__"
  return `${baseKey}|${endpoint.model}|${tenantFp}|${ses}`
}

function recordResponsesChainWatermark(
  attempt: ResponsesChainAttemptMeta,
  responseId: string,
  assistantToolCallIds: ReadonlyArray<string>
): void {
  const trimmed = responseId.trim()
  if (trimmed.length === 0) return
  if (responsesChainStateCache.has(attempt.chainKey)) {
    responsesChainStateCache.delete(attempt.chainKey)
  }
  responsesChainStateCache.set(attempt.chainKey, {
    responseId: trimmed,
    sentMessageCount: attempt.preparedCount,
    sentDigest: attempt.preparedDigest,
    assistantToolCallIds
  })
  while (responsesChainStateCache.size > MAX_RESPONSES_CHAIN_SESSIONS) {
    const oldest = responsesChainStateCache.keys().next().value
    if (oldest === undefined) break
    responsesChainStateCache.delete(oldest)
  }
}

export function clearResponsesChainStateForSession(
  endpoint: Pick<ChatEndpoint, "baseUrl" | "model" | "apiKey" | "headers">,
  sessionId?: string | undefined
): void {
  responsesChainStateCache.delete(buildResponsesChainCacheKey(endpoint, sessionId))
}

export function supportsResponsesStoreEndpoint(
  endpoint: Pick<ChatEndpoint, "protocol" | "baseUrl">
): boolean {
  if (endpoint.protocol !== "openai-responses") return false
  const key = normalizePsionicProbeCacheKey(endpoint.baseUrl)
  if (responsesStoreRejectedEndpoints.has(key)) return false
  const localProbed = getCachedPsionicServerInfo(endpoint.baseUrl)?.info
  if (localProbed?.zdr === true) return false
  const summary = getCachedEndpointServerInfo(endpoint.baseUrl)
  if (summary?.zdr === true) return false
  return summary?.capabilities?.responsesStore === true
}

export function supportsResponsesCompactEndpoint(
  endpoint: Pick<ChatEndpoint, "protocol" | "baseUrl">
): boolean {
  if (endpoint.protocol !== "openai-responses") return false
  const localProbed = getCachedPsionicServerInfo(endpoint.baseUrl)?.info
  if (localProbed?.zdr === true) return false
  const summary = getCachedEndpointServerInfo(endpoint.baseUrl)
  if (summary?.zdr === true) return false
  return summary?.capabilities?.responsesCompact === true
}

function isStrictOrStructuralTagHttp400(errorText: string): boolean {
  const lower = errorText.toLowerCase()
  return (
    lower.includes("strict") ||
    lower.includes("structural_tag") ||
    lower.includes("q4tooltag") ||
    lower.includes("parameter schema")
  )
}

interface OpenAiRequestBody {
  readonly model: string
  readonly max_tokens: number
  readonly max_new_tokens?: number | undefined
  readonly stream: boolean
  readonly stream_options?: { readonly include_usage: boolean } | undefined
  readonly messages: ReadonlyArray<object>
  tools?: ReadonlyArray<OpenAiWireTool>
  tool_choice?: "auto" | "none"
  parallel_tool_calls?: boolean
  temperature?: number
  top_k?: number
  top_p?: number
  repeat_penalty?: number
  presence_penalty?: number
  frequency_penalty?: number
  cache_prompt?: boolean
  preserve_thinking?: boolean
  decoder_harness?: "off" | "fast" | "balanced" | "peak" | "auto"
  reasoning_effort?: ReasoningEffortProfile | "max"
  in_place_effort?: boolean
  anchor_effort?: ReasoningEffortProfile
  coax_symbols?: PsionicCoaxSymbolsPayload
  structural_tag?: StructuralTagSpec
}

export function serializeAnthropicSystemBlocks(
  systemPrompt: string
): ReadonlyArray<AnthropicSystemBlockLike> {
  return cloudCapabilities.serializeAnthropicSystemBlocks(systemPrompt)
}

export function serializeAnthropicMessages(
  messages: ReadonlyArray<ChatMessage>,
  targetModel?: string | undefined,
  multimodalOptions?: SerializeMultimodalOptions
): ReadonlyArray<object> {
  return cloudCapabilities.serializeAnthropicMessages(messages, targetModel, multimodalOptions)
}

interface MutableToolCallAccumulator {
  id: string
  name: string
  arguments: string
  kind?: ResponsesToolKind | undefined
  thoughtSignature?: string | undefined
  thoughtSignatureModelId?: string | undefined
  authenticated?: boolean | undefined
}

const DEFAULT_PROVIDER_MAX_RETRIES = 5
const HARD_PROVIDER_MAX_RETRIES = 10
const DEFAULT_PROVIDER_BASE_DELAY_MS = 500
const DEFAULT_PROVIDER_MAX_DELAY_MS = 32_000

export interface ProviderRetryNotice {
  readonly attempt: number
  readonly maxRetries: number
  readonly delayMs: number
  readonly status?: number | undefined
  readonly reason: string
  readonly model: string
  readonly switchedEndpoint?: boolean | undefined
}

export interface ProviderRetryOptions {
  readonly maxRetries?: number | undefined
  readonly baseDelayMs?: number | undefined
  readonly maxDelayMs?: number | undefined
  readonly ttftWatchdogMs?: number | undefined
  readonly fallbackEndpoints?: ReadonlyArray<ChatEndpoint> | undefined
  readonly nonStreamingFallbackOnOverload?: boolean | undefined
  readonly refreshAuth?: (() => Promise<string | undefined>) | undefined
  readonly onRetry?: ((info: ProviderRetryNotice) => void) | undefined
}

export const BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS: ProviderRetryOptions = Object.freeze({
  maxRetries: 0,
  baseDelayMs: 0,
  maxDelayMs: 0,
  fallbackEndpoints: [],
  nonStreamingFallbackOnOverload: false
})

export function createBackgroundRetryOptions(
  options: {
    readonly allowSingleRetry?: boolean | undefined
    readonly baseDelayMs?: number | undefined
    readonly maxDelayMs?: number | undefined
    readonly onRetry?: ((info: ProviderRetryNotice) => void) | undefined
  } = {}
): ProviderRetryOptions {
  return {
    maxRetries: options.allowSingleRetry ? 1 : 0,
    baseDelayMs: options.baseDelayMs ?? 250,
    maxDelayMs: options.maxDelayMs ?? 1_000,
    fallbackEndpoints: [],
    nonStreamingFallbackOnOverload: false,
    ...(options.onRetry ? { onRetry: options.onRetry } : {})
  }
}

export function isLocalPsionicProviderName(provider: string): boolean {
  const low = provider.trim().toLowerCase()
  return low === "local" || low.startsWith("psionic-")
}

const endpointDedupeKey = (baseUrl: string, model: string): string =>
  `${normalizeBaseUrl(baseUrl).toLowerCase()}|${model.toLowerCase()}`

export function resolveLocalPsionicFallbackEndpoints(
  primary: ChatEndpoint,
  catalog: ReadonlyArray<AvailableModelOption>,
  options: {
    readonly explicitFallbackModel?: string | undefined
    readonly maxFallbacks?: number | undefined
    readonly includeInstalled?: boolean | undefined
  } = {}
): ReadonlyArray<ChatEndpoint> {
  const maxFallbacks = Math.max(0, Math.floor(options.maxFallbacks ?? 3))
  if (maxFallbacks === 0) return []
  const seen = new Set<string>([endpointDedupeKey(primary.baseUrl, primary.model)])
  const result: Array<ChatEndpoint> = []

  const tryAddOption = (opt: AvailableModelOption | undefined, requireLive: boolean): void => {
    if (!opt || opt.status === "not-installed" || result.length >= maxFallbacks) return
    if (requireLive && opt.status !== "live") return
    if (!isLocalPsionicProviderName(opt.provider) || !isStrictLoopbackUrl(opt.baseUrl)) return
    const key = endpointDedupeKey(opt.baseUrl, opt.id)
    if (seen.has(key)) return
    seen.add(key)
    result.push(optionToEndpoint(opt))
  }

  if (options.explicitFallbackModel?.trim()) {
    const matched = matchCatalogModel(catalog, options.explicitFallbackModel)
    if (matched) {
      assertLocalPsionicEndpointUrl(matched.baseUrl, { context: "fallback model endpoint" })
      tryAddOption(matched, false)
    }
  }
  for (const opt of catalog) {
    if (result.length >= maxFallbacks) break
    tryAddOption(opt, !options.includeInstalled)
  }
  return result
}

export function buildSessionRetryOptions(input: {
  readonly primaryEndpoint: ChatEndpoint
  readonly catalog?: ReadonlyArray<AvailableModelOption> | undefined
  readonly explicitFallbackModel?: string | undefined
  readonly explicitFallbackEndpoints?: ReadonlyArray<ChatEndpoint> | undefined
  readonly maxRetries?: number | undefined
  readonly baseDelayMs?: number | undefined
  readonly maxDelayMs?: number | undefined
  readonly nonStreamingFallbackOnOverload?: boolean | undefined
  readonly onRetry?: ((info: ProviderRetryNotice) => void) | undefined
}): ProviderRetryOptions {
  const fallbacks: Array<ChatEndpoint> = []
  const seen = new Set<string>([endpointDedupeKey(input.primaryEndpoint.baseUrl, input.primaryEndpoint.model)])
  const pushUnique = (ep: ChatEndpoint): void => {
    const key = endpointDedupeKey(ep.baseUrl, ep.model)
    if (!seen.has(key)) {
      seen.add(key)
      fallbacks.push(ep)
    }
  }
  for (const ep of input.explicitFallbackEndpoints ?? []) {
    assertLocalPsionicEndpointUrl(ep.baseUrl, { context: "explicit fallback endpoint" })
    pushUnique(ep)
  }
  if (input.catalog && input.catalog.length > 0) {
    for (const ep of resolveLocalPsionicFallbackEndpoints(input.primaryEndpoint, input.catalog, {
      explicitFallbackModel: input.explicitFallbackModel
    })) {
      pushUnique(ep)
    }
  }
  return {
    ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
    ...(input.baseDelayMs !== undefined ? { baseDelayMs: input.baseDelayMs } : {}),
    ...(input.maxDelayMs !== undefined ? { maxDelayMs: input.maxDelayMs } : {}),
    ...(fallbacks.length > 0 ? { fallbackEndpoints: fallbacks } : {}),
    nonStreamingFallbackOnOverload: input.nonStreamingFallbackOnOverload ?? true,
    ...(input.onRetry ? { onRetry: input.onRetry } : {})
  }
}

export interface NonStreamingChatTurnResult {
  readonly responseId?: string | undefined
  readonly text: string
  readonly reasoning: string
  readonly reasoningEncryptedContent?: string | undefined
  readonly reasoningItemId?: string | undefined
  readonly toolCalls: ReadonlyArray<ChatToolCall>
  readonly usage?: ChatUsage | undefined
  readonly metrics?: ChatTurnMetrics | undefined
  readonly finishReason?: string | undefined
  readonly thoughtSignature?: string | undefined
  readonly thoughtSignatureModelId?: string | undefined
}

export function parseNonStreamingCompletionResponse(
  protocol: ChatWireProtocol,
  rawJson: unknown,
  endpointModel: string,
  elapsedMs: number = 1,
  tools?: ReadonlyArray<ToolWireDefinition> | undefined,
  wireOptions?: { readonly isPsionicWireV2?: boolean | undefined }
): NonStreamingChatTurnResult | undefined {
  const isPsionicWireV2 = wireOptions?.isPsionicWireV2 === true
  if (typeof rawJson !== "object" || rawJson === null || Array.isArray(rawJson)) return undefined
  const rec = rawJson as Record<string, unknown>
  if (protocol === "anthropic") {
    return cloudCapabilities.parseAnthropicNonStreamingResponse(rec, endpointModel, elapsedMs)
  }
  if (protocol === "openai-responses") {
    const parsed = parseResponsesNonStreamingPayload(rec, tools)
    if (!parsed) return undefined
    let rawText = parsed.text
    let reasoning = parsed.reasoning
    if (!isPsionicWireV2 && THINK_ANY_TAG_RE.test(rawText)) {
      const splitter = createThinkTagSplitter()
      let splitText = ""
      let splitReasoning = ""
      for (const part of [...splitter.push(rawText), ...splitter.flush()]) {
        if (part.kind === "reasoning") splitReasoning += part.text
        else splitText += part.text
      }
      rawText = splitText
      if (splitReasoning.length > 0) {
        reasoning = reasoning.length > 0 ? `${reasoning}\n${splitReasoning}` : splitReasoning
      }
    }
    if (!isPsionicWireV2 && reasoning.length > 0) {
      reasoning = sanitizeStreamedReasoningChunk(reasoning, true)
    }
    const toolCalls: Array<ChatToolCall> = parsed.toolCalls.map((tc) => ({
      id: tc.id,
      name: tc.name,
      arguments: tc.arguments,
      ...(tc.kind !== undefined ? { kind: tc.kind } : {})
    }))
    let finishReason = parsed.finishReason
    if (!isPsionicWireV2 && toolCalls.length === 0 && rawText.includes("<tool_call>")) {
      const parsedXml = parsePsionicQwen4XmlToolCalls(
        rawText,
        tools && tools.length > 0 ? extractQwen4ToolParamTypes(tools) : undefined
      )
      if (parsedXml.mutated) {
        rawText = parsedXml.cleanedContent
        for (const tc of parsedXml.toolCalls) {
          toolCalls.push({ id: tc.id, name: tc.name, arguments: tc.argumentsJson })
        }
        if (finishReason === "stop" || finishReason === "eos" || finishReason === undefined) {
          finishReason = "tool_calls"
        }
      }
    }
    const safeElapsed = Math.max(1, Math.round(elapsedMs))
    const outTok =
      parsed.usage?.outputTokens ?? Math.max(1, Math.round((rawText.length + reasoning.length) / 4))
    const tps =
      parsed.serverTokPerSec !== undefined && parsed.serverTokPerSec > 0
        ? parsed.serverTokPerSec
        : (outTok / Math.max(0.01, safeElapsed / 1000))
    return {
      ...(parsed.responseId !== undefined ? { responseId: parsed.responseId } : {}),
      text: rawText,
      reasoning,
      ...(parsed.reasoningEncryptedContent !== undefined
        ? { reasoningEncryptedContent: parsed.reasoningEncryptedContent }
        : {}),
      ...(parsed.reasoningItemId !== undefined
        ? { reasoningItemId: parsed.reasoningItemId }
        : {}),
      toolCalls,
      ...(parsed.usage !== undefined ? { usage: parsed.usage } : {}),
      metrics: {
        tokensPerSecond: Math.round(tps * 10) / 10,
        outputTokens: outTok,
        elapsedMs: safeElapsed,
        estimated: parsed.usage === undefined && parsed.serverTokPerSec === undefined,
        ...(parsed.serverTtftMs !== undefined ? { ttftMs: Math.round(parsed.serverTtftMs) } : {}),
        ...(parsed.serverAvgAccept !== undefined
          ? { avgAccept: Math.round(parsed.serverAvgAccept * 100) / 100 }
          : {}),
        ...(parsed.harness !== undefined ? { harness: parsed.harness } : {}),
        ...(wireOptions?.isPsionicWireV2 !== undefined
          ? { wireVersion: isPsionicWireV2 ? 2 : 1 }
          : {}),
        ...(parsed.stopDetail !== undefined ? { stopDetail: parsed.stopDetail } : {}),
        ...(parsed.usage?.numRetractions !== undefined
          ? { numRetractions: parsed.usage.numRetractions }
          : {}),
        ...(parsed.stopDetail === "grammar_eos_fallback" ? { eosFallback: true } : {})
      },
      ...(finishReason !== undefined ? { finishReason } : {})
    }
  }

  const choices = Array.isArray(rec.choices) ? rec.choices : []
  const choice0 =
    choices.length > 0 && typeof choices[0] === "object" && choices[0] !== null
      ? (choices[0] as Record<string, unknown>)
      : undefined
  const message =
    choice0 && typeof choice0.message === "object" && choice0.message !== null
      ? (choice0.message as Record<string, unknown>)
      : undefined
  if (!message) return undefined

  let rawText = typeof message.content === "string" ? message.content : ""
  let reasoning =
    typeof message.reasoning_content === "string"
      ? message.reasoning_content
      : typeof message.reasoning === "string"
        ? message.reasoning
        : ""
  if (!isPsionicWireV2 && THINK_ANY_TAG_RE.test(rawText)) {
    const splitter = createThinkTagSplitter()
    let splitText = ""
    let splitReasoning = ""
    for (const part of [...splitter.push(rawText), ...splitter.flush()]) {
      if (part.kind === "reasoning") splitReasoning += part.text
      else splitText += part.text
    }
    rawText = splitText
    if (splitReasoning.length > 0) {
      reasoning = reasoning.length > 0 ? `${reasoning}\n${splitReasoning}` : splitReasoning
    }
  }
  if (!isPsionicWireV2 && reasoning.length > 0) {
    reasoning = sanitizeStreamedReasoningChunk(reasoning, true)
  }

  const toolCalls: Array<ChatToolCall> = []
  if (Array.isArray(message.tool_calls)) {
    for (let i = 0; i < message.tool_calls.length; i += 1) {
      const rawTc = message.tool_calls[i]
      if (typeof rawTc !== "object" || rawTc === null) continue
      const tc = rawTc as Record<string, unknown>
      const fn =
        typeof tc.function === "object" && tc.function !== null
          ? (tc.function as Record<string, unknown>)
          : undefined
      const name = typeof fn?.name === "string" ? fn.name.trim() : ""
      if (!name) continue
      const id = typeof tc.id === "string" && tc.id.length > 0 ? tc.id : `call_${i}`
      const args = typeof fn?.arguments === "string" && fn.arguments.trim().length > 0 ? fn.arguments : "{}"
      toolCalls.push({ id, name, arguments: args })
    }
  }

  const usage: ChatUsage | undefined = extractUsageWithCacheTelemetry(rec.usage, rec.meta_info)

  let finishReason = typeof choice0?.finish_reason === "string" ? choice0.finish_reason : undefined
  const stopDetail =
    typeof choice0?.stop_detail === "string" && choice0.stop_detail.length > 0
      ? choice0.stop_detail
      : typeof rec.stop_detail === "string" && rec.stop_detail.length > 0
        ? rec.stop_detail
        : undefined
  if (!isPsionicWireV2 && toolCalls.length === 0 && rawText.includes("<tool_call>")) {
    const parsedXml = parsePsionicQwen4XmlToolCalls(
      rawText,
      tools && tools.length > 0 ? extractQwen4ToolParamTypes(tools) : undefined
    )
    if (parsedXml.mutated) {
      rawText = parsedXml.cleanedContent
      for (const tc of parsedXml.toolCalls) {
        toolCalls.push({ id: tc.id, name: tc.name, arguments: tc.argumentsJson })
      }
      if (finishReason === "stop" || finishReason === "eos" || finishReason === undefined) {
        finishReason = "tool_calls"
      }
    }
  }
  const safeElapsed = Math.max(1, Math.round(elapsedMs))
  const outTok =
    usage?.outputTokens !== undefined
      ? usage.outputTokens
      : rawText.length + reasoning.length === 0
        ? 0
        : Math.max(1, Math.round((rawText.length + reasoning.length) / 4))
  return {
    text: rawText,
    reasoning,
    toolCalls,
    ...(usage !== undefined ? { usage } : {}),
    metrics: {
      tokensPerSecond: Math.round((outTok / Math.max(0.01, safeElapsed / 1000)) * 10) / 10,
      outputTokens: outTok,
      elapsedMs: safeElapsed,
      estimated: usage === undefined,
      ...(wireOptions?.isPsionicWireV2 !== undefined
        ? { wireVersion: isPsionicWireV2 ? 2 : 1 }
        : {}),
      ...(stopDetail !== undefined ? { stopDetail } : {}),
      ...(usage?.numRetractions !== undefined ? { numRetractions: usage.numRetractions } : {}),
      ...(stopDetail === "grammar_eos_fallback" ? { eosFallback: true } : {})
    },
    ...(finishReason !== undefined ? { finishReason } : {})
  }
}

export interface SessionCacheTelemetrySnapshot {
  readonly rounds: number
  readonly cachedInputTokens: number
  readonly deviceTokens: number
  readonly hostTokens: number
  readonly l3Tokens: number
  readonly sawTieredDetails: boolean
  readonly numRetractions: number
  readonly lastTurnRetractions?: number | undefined
  readonly lastTurnCachedDetails?: CachedTokensDetails | undefined
  readonly sawRetractions: boolean
}

interface MutableSessionCacheTelemetry {
  rounds: number
  cachedInputTokens: number
  deviceTokens: number
  hostTokens: number
  l3Tokens: number
  sawTieredDetails: boolean
  numRetractions: number
  lastTurnRetractions?: number | undefined
  lastTurnCachedDetails?: CachedTokensDetails | undefined
  sawRetractions: boolean
}

const MAX_SESSION_TELEMETRY_ENTRIES = 128
const MAX_ENDPOINT_TELEMETRY_ENTRIES = 64
const sessionCacheTelemetryMap = new Map<string, MutableSessionCacheTelemetry>()
const endpointCacheTelemetryMap = new Map<string, MutableSessionCacheTelemetry>()

function touchTelemetryBucket(
  map: Map<string, MutableSessionCacheTelemetry>,
  key: string,
  limit: number
): MutableSessionCacheTelemetry {
  let rec = map.get(key)
  if (rec) {
    map.delete(key)
    map.set(key, rec)
    return rec
  }
  rec = {
    rounds: 0,
    cachedInputTokens: 0,
    deviceTokens: 0,
    hostTokens: 0,
    l3Tokens: 0,
    sawTieredDetails: false,
    numRetractions: 0,
    sawRetractions: false
  }
  map.set(key, rec)
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
  return rec
}

function toTelemetrySnapshot(rec: MutableSessionCacheTelemetry): SessionCacheTelemetrySnapshot {
  return {
    rounds: rec.rounds,
    cachedInputTokens: rec.cachedInputTokens,
    deviceTokens: rec.deviceTokens,
    hostTokens: rec.hostTokens,
    l3Tokens: rec.l3Tokens,
    sawTieredDetails: rec.sawTieredDetails,
    numRetractions: rec.numRetractions,
    ...(rec.lastTurnRetractions !== undefined
      ? { lastTurnRetractions: rec.lastTurnRetractions }
      : {}),
    ...(rec.lastTurnCachedDetails !== undefined
      ? { lastTurnCachedDetails: rec.lastTurnCachedDetails }
      : {}),
    sawRetractions: rec.sawRetractions
  }
}

export function recordProviderCacheTelemetry(input: {
  readonly sessionId?: string | undefined
  readonly baseUrl?: string | undefined
  readonly usage?: ChatUsage | undefined
}): void {
  const usage = input.usage
  if (!usage) return
  if (
    usage.cachedInputTokens === undefined &&
    usage.cachedTokensDetails === undefined &&
    usage.numRetractions === undefined
  ) {
    return
  }
  const applyTo = (rec: MutableSessionCacheTelemetry): void => {
    rec.rounds += 1
    if (usage.cachedInputTokens !== undefined) {
      rec.cachedInputTokens += Math.max(0, usage.cachedInputTokens)
    } else if (usage.cachedTokensDetails !== undefined) {
      rec.cachedInputTokens +=
        Math.max(0, usage.cachedTokensDetails.device) +
        Math.max(0, usage.cachedTokensDetails.host) +
        Math.max(0, usage.cachedTokensDetails.l3)
    }
    if (usage.cachedTokensDetails !== undefined) {
      rec.sawTieredDetails = true
      rec.deviceTokens += Math.max(0, usage.cachedTokensDetails.device)
      rec.hostTokens += Math.max(0, usage.cachedTokensDetails.host)
      rec.l3Tokens += Math.max(0, usage.cachedTokensDetails.l3)
      rec.lastTurnCachedDetails = { ...usage.cachedTokensDetails }
    }
    if (usage.numRetractions !== undefined) {
      rec.sawRetractions = true
      rec.numRetractions += Math.max(0, usage.numRetractions)
      rec.lastTurnRetractions = Math.max(0, usage.numRetractions)
    }
  }
  const sid = input.sessionId?.trim()
  if (sid && sid.length > 0) {
    applyTo(touchTelemetryBucket(sessionCacheTelemetryMap, sid, MAX_SESSION_TELEMETRY_ENTRIES))
  }
  if (input.baseUrl && input.baseUrl.trim().length > 0) {
    applyTo(
      touchTelemetryBucket(
        endpointCacheTelemetryMap,
        normalizePsionicProbeCacheKey(input.baseUrl),
        MAX_ENDPOINT_TELEMETRY_ENTRIES
      )
    )
  }
}

export function getSessionCacheTelemetry(
  sessionId: string | undefined
): SessionCacheTelemetrySnapshot | undefined {
  const sid = sessionId?.trim()
  if (!sid) return undefined
  const rec = sessionCacheTelemetryMap.get(sid)
  return rec ? toTelemetrySnapshot(rec) : undefined
}

export function getEndpointCacheTelemetry(
  baseUrl: string | undefined
): SessionCacheTelemetrySnapshot | undefined {
  if (!baseUrl || baseUrl.trim().length === 0) return undefined
  const rec = endpointCacheTelemetryMap.get(normalizePsionicProbeCacheKey(baseUrl))
  return rec ? toTelemetrySnapshot(rec) : undefined
}

export function clearSessionCacheTelemetry(sessionId: string | undefined): void {
  const sid = sessionId?.trim()
  if (sid) sessionCacheTelemetryMap.delete(sid)
}

export function resetAllSessionCacheTelemetryForTests(): void {
  sessionCacheTelemetryMap.clear()
  endpointCacheTelemetryMap.clear()
}

export type ProviderRecoveryMode = "escape-attractor" | "fresh-prefill"

export function requestNonStreamingChatTurn(
  endpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  options: {
    readonly tools?: ReadonlyArray<ToolWireDefinition> | undefined
    readonly toolChoice?: "auto" | "none" | undefined
    readonly reasoningEffort?: ReasoningEffortProfile | undefined
    readonly workspaceSnippets?: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined
    readonly sessionId?: string | undefined
    readonly recoveryMode?: ProviderRecoveryMode | undefined
    readonly maxOutputTokens?: number | undefined
    readonly strictTools?: boolean | undefined
    readonly structuralTag?: StructuralTagSpec | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly homeDir?: string | undefined
    readonly signal?: AbortSignal | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<NonStreamingChatTurnResult, ChatProviderError> {
  return Effect.tryPromise({
    try: async () => {
      assertLocalPsionicEndpointUrl(endpoint.baseUrl, { context: "non-streaming completion" })
      const fetchImpl = options.fetchImpl ?? fetch
      const tools = options.tools ?? []
      const strictOpts: ResolveStrictToolsOptions = {
        strictTools: options.strictTools,
        env: options.env,
        homeDir: options.homeDir
      }
      let spec = buildProviderRequestSpec(
        endpoint,
        messages,
        tools,
        options.toolChoice,
        options.reasoningEffort,
        options.workspaceSnippets,
        false,
        options.sessionId,
        options.recoveryMode,
        options.maxOutputTokens,
        {
          ...strictOpts,
          structuralTag: options.structuralTag
        }
      )
      const startedAt = performance.now()
      let res = await fetchImpl(spec.url, {
        method: "POST",
        headers: spec.headers,
        body: spec.body,
        ...(options.signal ? { signal: options.signal } : {})
      })
      if (!res.ok) {
        const errorText = await res.text().catch(() => "")
        if (
          res.status === 404 &&
          spec.responsesChainAttempt?.usedPreviousResponseId !== undefined &&
          isResponsesPreviousNotFoundError(res.status, errorText) &&
          !options.signal?.aborted
        ) {
          responsesChainStateCache.delete(spec.responsesChainAttempt.chainKey)
          spec = buildProviderRequestSpec(
            endpoint,
            messages,
            tools,
            options.toolChoice,
            options.reasoningEffort,
            options.workspaceSnippets,
            false,
            options.sessionId,
            options.recoveryMode,
            options.maxOutputTokens,
            {
              ...strictOpts,
              structuralTag: options.structuralTag,
              disablePreviousResponseId: true
            }
          )
          res = await fetchImpl(spec.url, {
            method: "POST",
            headers: spec.headers,
            body: spec.body,
            ...(options.signal ? { signal: options.signal } : {})
          })
          if (!res.ok) {
            const retryErrText = await res.text().catch(() => "")
            throw new ChatProviderError({
              provider: endpoint.provider,
              status: res.status,
              message: `${endpoint.provider} returned HTTP ${res.status}${retryErrText ? `: ${retryErrText.slice(0, 240)}` : ""}`
            })
          }
        } else if (
          res.status === 400 &&
          spec.usedResponsesStore &&
          /zdr_disallows_response_store/i.test(errorText) &&
          !options.signal?.aborted
        ) {
          responsesStoreRejectedEndpoints.add(normalizePsionicProbeCacheKey(endpoint.baseUrl))
          if (spec.responsesChainAttempt) {
            responsesChainStateCache.delete(spec.responsesChainAttempt.chainKey)
          }
          spec = buildProviderRequestSpec(
            endpoint,
            messages,
            tools,
            options.toolChoice,
            options.reasoningEffort,
            options.workspaceSnippets,
            false,
            options.sessionId,
            options.recoveryMode,
            options.maxOutputTokens,
            {
              ...strictOpts,
              structuralTag: options.structuralTag,
              disableResponsesStore: true
            }
          )
          res = await fetchImpl(spec.url, {
            method: "POST",
            headers: spec.headers,
            body: spec.body,
            ...(options.signal ? { signal: options.signal } : {})
          })
          if (!res.ok) {
            const retryErrText = await res.text().catch(() => "")
            throw new ChatProviderError({
              provider: endpoint.provider,
              status: res.status,
              message: `${endpoint.provider} returned HTTP ${res.status}${retryErrText ? `: ${retryErrText.slice(0, 240)}` : ""}`
            })
          }
        } else if (
          res.status === 400 &&
          (spec.usedStrictTools || spec.usedStructuralTag) &&
          isStrictOrStructuralTagHttp400(errorText) &&
          !options.signal?.aborted
        ) {
          markStrictToolsUnsupportedForEndpoint(endpoint.baseUrl)
          spec = buildProviderRequestSpec(
            endpoint,
            messages,
            tools,
            options.toolChoice,
            options.reasoningEffort,
            options.workspaceSnippets,
            false,
            options.sessionId,
            options.recoveryMode,
            options.maxOutputTokens,
            { strictTools: false }
          )
          res = await fetchImpl(spec.url, {
            method: "POST",
            headers: spec.headers,
            body: spec.body,
            ...(options.signal ? { signal: options.signal } : {})
          })
          if (!res.ok) {
            const retryErrText = await res.text().catch(() => "")
            throw new ChatProviderError({
              provider: endpoint.provider,
              status: res.status,
              message: `${endpoint.provider} returned HTTP ${res.status}${retryErrText ? `: ${retryErrText.slice(0, 240)}` : ""}`
            })
          }
        } else {
          throw new ChatProviderError({
            provider: endpoint.provider,
            status: res.status,
            message: `${endpoint.provider} returned HTTP ${res.status}${errorText ? `: ${errorText.slice(0, 240)}` : ""}`
          })
        }
      }
      const parsed = parseNonStreamingCompletionResponse(
        endpoint.protocol,
        await res.json(),
        endpoint.model,
        performance.now() - startedAt,
        options.tools,
        { isPsionicWireV2: isPsionicWireV2Header(res.headers.get("x-psionic-wire")) }
      )
      if (!parsed) {
        throw new ChatProviderError({
          provider: endpoint.provider,
          message: `${endpoint.provider} returned an unparseable non-streaming completion payload.`
        })
      }
      if (parsed.responseId && spec.responsesChainAttempt && !options.signal?.aborted) {
        recordResponsesChainWatermark(
          spec.responsesChainAttempt,
          parsed.responseId,
          parsed.toolCalls.map((tc) => tc.id)
        )
      }
      recordProviderCacheTelemetry({
        sessionId: options.sessionId,
        baseUrl: endpoint.baseUrl,
        usage: parsed.usage
      })
      if (
        isLocalPsionicQwen4Endpoint(endpoint) ||
        isLocalPsionicGlimmerEndpoint(endpoint) ||
        options.maxOutputTokens === 0
      ) {
        markPsionicPrefixWarmed(
          endpoint.baseUrl,
          endpoint.model,
          spec.systemMessages,
          tools,
          { ...strictOpts, reasoningEffort: options.reasoningEffort }
        )
      }
      return parsed
    },
    catch: (error) =>
      error instanceof ChatProviderError
        ? error
        : new ChatProviderError({
            provider: endpoint.provider,
            message: error instanceof Error ? error.message : String(error)
          })
  })
}

export const INTERRUPTED_TOOL_RESULT_CONTENT = "[Request interrupted by user for tool use]"
export const USER_INTERRUPTED_TURN_NOTE = "[Request interrupted by user]"

export interface AbortedTurnCommitInput {
  readonly turnEntries: ReadonlyArray<ChatMessage>
  readonly partialAssistantText?: string | undefined
  readonly partialAssistantReasoning?: string | undefined
  readonly partialToolCalls?: ReadonlyArray<ChatToolCall> | undefined
  readonly interruptedResultText?: string | undefined
  readonly includeUserInterruptNote?: boolean | undefined
}

export interface AbortedTurnCommitResult {
  readonly committedMessages: ReadonlyArray<ChatMessage>
  readonly synthesizedToolCallIds: ReadonlyArray<string>
  readonly preservedToolResultCount: number
  readonly preservedPartialAssistant: boolean
}

/** Build a structurally valid partial history commit after mid-turn abort (`Esc`/`Ctrl+C`). */
export function buildAbortedTurnHistoryCommit(
  input: AbortedTurnCommitInput
): AbortedTurnCommitResult {
  const interruptedText = input.interruptedResultText?.trim() || INTERRUPTED_TOOL_RESULT_CONTENT
  const working: Array<ChatMessage> = input.turnEntries
    .filter((m) => m.role !== "system")
    .map((m) => ({ ...m }))
  const rawPartialText = input.partialAssistantText ?? ""
  const rawPartialReasoning = input.partialAssistantReasoning ?? ""
  const partialCalls = input.partialToolCalls ?? []
  const partialText =
    rawPartialText.length >= 36 ? stripTrailingRepetitionLoop(rawPartialText) : rawPartialText
  const cleanedPartialReasoning =
    rawPartialReasoning.length >= 36
      ? stripTrailingRepetitionLoop(rawPartialReasoning)
      : rawPartialReasoning
  // Never persist orphaned/degenerate reasoning into conversation history when an aborted turn had
  // zero non-loop visible assistant prose and zero tool calls (prevents GDN context poisoning).
  const partialReasoning =
    partialText.trim().length > 0 || partialCalls.length > 0
      ? detectReasoningRepetitionLoop(cleanedPartialReasoning)
        ? ""
        : cleanedPartialReasoning
      : ""
  const hasPartial =
    partialText.trim().length > 0 || partialReasoning.length > 0 || partialCalls.length > 0

  let preservedPartialAssistant = false
  if (hasPartial) {
    const tail = working[working.length - 1]
    const alreadyHasSameCalls =
      tail?.role === "assistant" &&
      partialCalls.length > 0 &&
      tail.toolCalls !== undefined &&
      partialCalls.every((pc) => tail.toolCalls!.some((tc) => tc.id === pc.id))
    const alreadyHasSameText =
      tail?.role === "assistant" &&
      partialCalls.length === 0 &&
      partialText.length > 0 &&
      tail.content === partialText
    if (!alreadyHasSameCalls && !alreadyHasSameText) {
      working.push({
        role: "assistant",
        content: partialText,
        ...(partialReasoning.length > 0 ? { reasoningContent: partialReasoning } : {}),
        ...(partialCalls.length > 0 ? { toolCalls: [...partialCalls] } : {})
      })
    }
    preservedPartialAssistant = true
  } else {
    preservedPartialAssistant = working.some((m) => m.role === "assistant")
  }

  const committed: Array<ChatMessage> = []
  const synthesizedToolCallIds: Array<string> = []
  let preservedToolResultCount = 0
  for (let i = 0; i < working.length; ) {
    const msg = working[i]!
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      let j = i + 1
      const realResultsById = new Map<string, ChatMessage>()
      while (j < working.length && working[j]!.role === "tool") {
        const toolMsg = working[j]!
        if (toolMsg.toolCallId && !realResultsById.has(toolMsg.toolCallId)) {
          realResultsById.set(toolMsg.toolCallId, toolMsg)
        }
        j += 1
      }
      committed.push(msg)
      for (const call of msg.toolCalls) {
        const existingResult = realResultsById.get(call.id)
        if (existingResult) {
          committed.push(existingResult)
          preservedToolResultCount += 1
        } else {
          committed.push({
            role: "tool",
            toolCallId: call.id,
            toolName: call.name,
            content: interruptedText
          })
          synthesizedToolCallIds.push(call.id)
        }
      }
      i = j
      continue
    }
    if (msg.role !== "tool") committed.push(msg)
    i += 1
  }

  if (
    input.includeUserInterruptNote &&
    committed.length > 0 &&
    committed[committed.length - 1]!.role === "user"
  ) {
    committed.push({ role: "assistant", content: USER_INTERRUPTED_TURN_NOTE })
  }

  return {
    committedMessages: committed,
    synthesizedToolCallIds,
    preservedToolResultCount,
    preservedPartialAssistant
  }
}

export const isRetryableHttpStatus = ModelRetry.isRetryableHttpStatus
export const isRetryableNetworkError = ModelRetry.isRetryableNetworkError
export const parseRetryAfterMs = ModelRetry.parseRetryAfterMs
export const computeRetryDelayMs = ModelRetry.computeRetryDelayMs
export const makeProviderRetrySchedule = ModelRetry.makeProviderRetrySchedule

type AmbientEffectRunner = <A, E>(
  effect: Effect.Effect<A, E>,
  options?: { readonly signal?: AbortSignal | undefined }
) => Promise<A>

function makeContextBoundRunner(context: Context.Context<never>): AmbientEffectRunner {
  return <A, E>(
    effect: Effect.Effect<A, E>,
    options?: { readonly signal?: AbortSignal | undefined }
  ): Promise<A> => {
    const scope = Scope.makeUnsafe()
    const runner = Effect.runSyncWith(context)(
      Effect.provideService(
        FiberSet.makeRuntimePromise<never, A, E>().pipe(Scope.provide(scope)),
        Scheduler.PreventSchedulerYield,
        true
      )
    )
    return runner(effect, options?.signal ? { signal: options.signal } : undefined).finally(() => {
      Effect.runForkWith(context)(Scope.close(scope, Exit.void))
    })
  }
}

const defaultAmbientRunner: AmbientEffectRunner = makeContextBoundRunner(Context.empty())

function sleepAbortable(
  ms: number,
  signal: AbortSignal,
  runEffect: AmbientEffectRunner
): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"))
  }
  if (ms <= 0) return Promise.resolve()
  return runEffect(Effect.sleep(Duration.millis(ms)), { signal })
}

const DEFAULT_OPENCODE_SESSION_ID = `ses_psi_${process.pid}`

export interface BuildProviderRequestSpecExtraOptions extends ResolveStrictToolsOptions {
  readonly structuralTag?: StructuralTagSpec | undefined
  readonly disablePreviousResponseId?: boolean | undefined
  readonly disableResponsesStore?: boolean | undefined
  readonly onWireNegotiated?:
    | ((info: { readonly wireVersion: 1 | 2 }) => void)
    | undefined
}

export function buildProviderRequestSpec(
  endpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  tools: ReadonlyArray<ToolWireDefinition>,
  toolChoice: "auto" | "none" | undefined,
  reasoningEffort: ReasoningEffortProfile | undefined,
  workspaceSnippets: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined,
  stream: boolean = true,
  sessionId?: string | undefined,
  recoveryMode?: ProviderRecoveryMode | undefined,
  maxOutputTokens?: number | undefined,
  extraOptions?: BuildProviderRequestSpecExtraOptions | undefined
): {
  readonly isAnthropic: boolean
  readonly url: string
  readonly headers: Headers
  readonly body: string
  readonly systemMessages: string
  readonly usedStrictTools: boolean
  readonly usedStructuralTag: boolean
  readonly usedResponsesStore?: boolean | undefined
  readonly responsesChainAttempt?: ResponsesChainAttemptMeta | undefined
} {
  assertEndpointRoutingConsistency(endpoint)
  const isAnthropic = endpoint.protocol === "anthropic"
  const isResponses = endpoint.protocol === "openai-responses"
  const normalizedBaseUrl = normalizeBaseUrl(endpoint.baseUrl)
  const url = isAnthropic
    ? `${normalizedBaseUrl}/messages`
    : isResponses
      ? `${normalizedBaseUrl}/responses`
      : `${normalizedBaseUrl}/chat/completions`

  const headers = new Headers({
    "content-type": "application/json",
    accept: stream ? "text/event-stream" : "application/json"
  })
  if (endpoint.headers) {
    for (const [key, value] of Object.entries(endpoint.headers)) {
      headers.set(key, value)
    }
  }
  const sessionHeaderName =
    endpoint.sessionHeader ??
    (cloudCapabilities.isOpenCodeInferenceUrl(normalizedBaseUrl)
      ? "x-opencode-session"
      : undefined)
  if (sessionHeaderName) {
    headers.set(sessionHeaderName, sessionId?.trim() || DEFAULT_OPENCODE_SESSION_ID)
  }
  const systemMessages = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n")
  if (isAnthropic) {
    const anthropicSpec = cloudCapabilities.buildAnthropicRequestSpec({
      endpoint,
      normalizedBaseUrl,
      headers,
      messages,
      systemMessages,
      tools,
      toolChoice,
      reasoningEffort,
      stream
    })
    return {
      ...anthropicSpec,
      usedStrictTools: false,
      usedStructuralTag: false
    }
  }
  if (endpoint.apiKey) {
    headers.set("authorization", `Bearer ${endpoint.apiKey}`)
  }
  cloudCapabilities.applyCloudPsionicWireHeaders(headers, endpoint)
  if (shouldNegotiatePsionicWireV2(endpoint) && !headers.has(PSIONIC_WIRE_HEADER)) {
    headers.set(PSIONIC_WIRE_HEADER, PSIONIC_WIRE_V2)
  }

  const isLocalQwen4 = isLocalPsionicQwen4Endpoint(endpoint)
  const isLocalNemochonk = isLocalPsionicNemochonkEndpoint(endpoint)
  const isLocalGlimmer = isLocalPsionicGlimmerEndpoint(endpoint)
  const isLocalMetal = isLocalQwen4 || isLocalNemochonk || isLocalGlimmer
  const localMaxOut = isLocalGlimmer ? 16384 : 8192
  const isDeepSeek = endpoint.model.toLowerCase().includes("deepseek")
  const effectiveStructuralTag =
    extraOptions?.structuralTag !== undefined &&
    supportsStructuralTagEndpoint(endpoint, extraOptions) &&
    isValidStructuralTagSpec(extraOptions.structuralTag)
      ? extraOptions.structuralTag
      : undefined
  const strictToolsEnabled =
    effectiveStructuralTag !== undefined
      ? false
      : supportsStrictToolsEndpoint(endpoint, extraOptions)
  if (isResponses) {
    const includeImages = isVisionCapableEndpoint(endpoint)
    const preparedMessages = stripImagesOutsideActiveWindow(
      messages,
      includeImages
        ? {
            maxRecentMessages: DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES,
            maxActiveImages: DEFAULT_MAX_ACTIVE_IMAGES,
            reason: "stale_window"
          }
        : {
            maxRecentMessages: 0,
            maxActiveImages: 0,
            reason: "text_only_model"
          }
    )
    const eff = reasoningEffort ?? DEFAULT_REASONING_EFFORT
    const responsesEffort = isLocalQwen4
      ? eff === "auto"
        ? "medium"
        : eff
      : isLocalNemochonk
        ? eff === "auto" || reasoningEffort === "low" || reasoningEffort === "off"
          ? "low"
          : reasoningEffort === "xhigh"
            ? "max"
            : "high"
        : isLocalGlimmer
          ? eff === "auto"
            ? "medium"
            : reasoningEffort === "off"
              ? "low"
              : eff
          : cloudCapabilities.resolveCloudOpenAiReasoningEffort(
              normalizedBaseUrl,
              isDeepSeek,
              reasoningEffort
            )
    const resolvedMaxOut = maxOutputTokens ?? (isLocalMetal ? localMaxOut : undefined)
    const storeEnabled =
      extraOptions?.disableResponsesStore !== true &&
      recoveryMode !== "fresh-prefill" &&
      maxOutputTokens !== 0 &&
      supportsResponsesStoreEndpoint(endpoint)

    let previousResponseId: string | undefined
    let deltaFromIndex: number | undefined
    let responsesChainAttempt: ResponsesChainAttemptMeta | undefined
    if (storeEnabled) {
      const chainKey = buildResponsesChainCacheKey(endpoint, sessionId)
      const preparedDigest = computeMessagesChainDigest(preparedMessages)
      if (extraOptions?.disablePreviousResponseId !== true) {
        const prev = responsesChainStateCache.get(chainKey)
        const watermark = prev ? prev.sentMessageCount + 1 : 0
        if (prev && preparedMessages.length > watermark) {
          const prefixDigest = computeMessagesChainDigest(
            preparedMessages.slice(0, prev.sentMessageCount)
          )
          const boundaryAsst = preparedMessages[prev.sentMessageCount]
          const boundaryToolIds = (boundaryAsst?.toolCalls ?? []).map((tc) => tc.id).join("\x1f")
          const expectedToolIds = prev.assistantToolCallIds.join("\x1f")
          const deltaHasSystem = preparedMessages
            .slice(watermark)
            .some((m) => m.role === "system")
          if (
            prefixDigest === prev.sentDigest &&
            boundaryAsst?.role === "assistant" &&
            boundaryToolIds === expectedToolIds &&
            !deltaHasSystem
          ) {
            previousResponseId = prev.responseId
            deltaFromIndex = watermark
          }
        }
      }
      responsesChainAttempt = {
        chainKey,
        ...(previousResponseId !== undefined
          ? { usedPreviousResponseId: previousResponseId }
          : {}),
        preparedCount: preparedMessages.length,
        preparedDigest
      }
    }

    const responsesPayload = buildResponsesRequestBody({
      model: endpoint.model,
      messages: preparedMessages,
      tools,
      toolChoice,
      reasoningEffort: responsesEffort,
      stream,
      store: storeEnabled,
      ...(previousResponseId !== undefined ? { previousResponseId } : {}),
      ...(deltaFromIndex !== undefined ? { deltaFromIndex } : {}),
      preserveReasoning: true,
      includeImages,
      strictTools: strictToolsEnabled,
      ...(effectiveStructuralTag !== undefined ? { structuralTag: effectiveStructuralTag } : {}),
      ...(resolvedMaxOut !== undefined ? { maxOutputTokens: resolvedMaxOut } : {}),
      ...(isLocalMetal
        ? {
            temperature: recoveryMode !== undefined ? 0.35 : 0,
            topP: 0.95
          }
        : {})
    })
    const usedStrictTools =
      responsesPayload.tools?.some((t) => t.type === "function" && t.strict === true) ?? false
    return {
      isAnthropic: false,
      url,
      headers,
      body: JSON.stringify(responsesPayload),
      systemMessages,
      usedStrictTools,
      usedStructuralTag: responsesPayload.structural_tag !== undefined,
      usedResponsesStore: storeEnabled,
      ...(responsesChainAttempt !== undefined ? { responsesChainAttempt } : {})
    }
  }
  const isGeminiEndpoint = isGeminiThoughtSignatureEndpoint(endpoint)
  const cloudMaxTokens = isGeminiEndpoint
    ? reasoningEffort === "high" || reasoningEffort === "xhigh"
      ? 65536
      : 32768
    : reasoningEffort === "high" || reasoningEffort === "xhigh"
      ? 32768
      : 16384
  const resolvedOpenAiMaxTokens = maxOutputTokens ?? (isLocalMetal ? localMaxOut : cloudMaxTokens)
  const openAiPayload: OpenAiRequestBody = {
    model: endpoint.model,
    max_tokens: resolvedOpenAiMaxTokens,
    ...(maxOutputTokens === 0 ? { max_new_tokens: 0 } : {}),
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    messages: serializeOpenAiMessages(messages, isLocalMetal || isDeepSeek, endpoint)
  }
  let usedStrictTools = false
  if (tools.length > 0) {
    const serializedTools = serializeOpenAiWireTools(tools, { strictTools: strictToolsEnabled })
    openAiPayload.tools = serializedTools
    usedStrictTools = serializedTools.some((t) => t.function.strict === true)
    if (toolChoice !== undefined) {
      openAiPayload.tool_choice = toolChoice
    }
  }
  if (effectiveStructuralTag !== undefined) {
    openAiPayload.structural_tag = effectiveStructuralTag
  }
  if (isLocalQwen4) {
    if (tools.length > 0 && toolChoice !== "none") {
      // Explicit defense-in-depth for local `psionic-qwen4-serve` (#14785): older server
      // builds defaulted `parallel_tool_calls` to false, causing XML scaffold skip to
      // force-inject `<|im_end|>` mid-batch and drop 2nd/3rd/4th parallel tool calls.
      openAiPayload.parallel_tool_calls = true
    }
    openAiPayload.cache_prompt = recoveryMode === "fresh-prefill" ? false : true
    openAiPayload.preserve_thinking = true
    openAiPayload.decoder_harness = "balanced"
    openAiPayload.temperature = recoveryMode !== undefined ? 0.35 : 0
    openAiPayload.top_k = 40
    openAiPayload.top_p = 0.95
    openAiPayload.repeat_penalty = recoveryMode !== undefined ? 1.08 : 1.0
    openAiPayload.presence_penalty = recoveryMode !== undefined ? 0.35 : 0
    openAiPayload.frequency_penalty = recoveryMode !== undefined ? 0.15 : 0
    const wireEffort = reasoningEffort ?? DEFAULT_REASONING_EFFORT
    const resolvedLocalEffort = wireEffort === "auto" ? "medium" : wireEffort
    openAiPayload.reasoning_effort = resolvedLocalEffort
    // Only engage IR6 `anchor_effort = "medium"` when `resolvedLocalEffort >= "medium"`.
    // Setting `anchor_effort: "medium"` alongside `reasoning_effort: "low"` instructs the model
    // in its prompt to think at `medium` (1,024 tokens) while guillotining `<think>` at 256 tokens!
    if (
      resolvedLocalEffort === "medium" ||
      resolvedLocalEffort === "high" ||
      resolvedLocalEffort === "xhigh"
    ) {
      openAiPayload.in_place_effort = true
      openAiPayload.anchor_effort = "medium"
    }
    if (workspaceSnippets && workspaceSnippets.length > 0) {
      const coaxSymbols = buildPsionicCoaxSymbols(workspaceSnippets)
      if (coaxSymbols !== undefined) {
        openAiPayload.coax_symbols = coaxSymbols
      }
    }
  } else if (isLocalNemochonk) {
    // Greedy (temp=0) unlocks GPU-argmax + lossless MTP speculation (`136 tok/s` Metal / `55 tok/s` CUDA)
    // and deterministic tool JSON; `recoveryMode` bumps to `0.35` to escape repetition attractors.
    openAiPayload.temperature = recoveryMode !== undefined ? 0.35 : 0
    openAiPayload.top_p = 0.95
    const wireEffort = reasoningEffort ?? DEFAULT_REASONING_EFFORT
    // Default "auto" to "low" for fast multi-round agentic tool loops (~200-500 think tokens/round
    // instead of 5K-8K), while mapping "medium"/"high" -> "high" and "xhigh" -> "max".
    openAiPayload.reasoning_effort =
      wireEffort === "auto" || wireEffort === "low" || wireEffort === "off"
        ? "low"
        : wireEffort === "xhigh"
          ? "max"
          : "high"
  } else if (isLocalGlimmer) {
    // Greedy (temp=0) unlocks lossless DFlash-2 B=16 speculative decoding on Muse Glimmer 1.5;
    // keep `reasoning_effort` deterministic so ATEM's system-prompt `Reasoning strength: N.`
    // preserves 100% KV + SWA ring + DFlash-2 prefix cache across multi-round tool turns.
    openAiPayload.cache_prompt = recoveryMode === "fresh-prefill" ? false : true
    openAiPayload.temperature = recoveryMode !== undefined ? 0.35 : 0
    openAiPayload.top_p = 0.95
    const wireEffort = reasoningEffort ?? DEFAULT_REASONING_EFFORT
    openAiPayload.reasoning_effort =
      wireEffort === "auto" ? "medium" : wireEffort === "off" ? "low" : wireEffort
  } else {
    const cloudEffort = cloudCapabilities.resolveCloudOpenAiReasoningEffort(
      normalizedBaseUrl,
      isDeepSeek,
      reasoningEffort
    )
    if (cloudEffort !== undefined) {
      openAiPayload.reasoning_effort = cloudEffort
    }
  }

  return {
    isAnthropic,
    url,
    headers,
    body: JSON.stringify(openAiPayload),
    systemMessages,
    usedStrictTools,
    usedStructuralTag: openAiPayload.structural_tag !== undefined
  }
}

function isCompleteJsonObjectArgs(raw: string): boolean {
  const trimmed = raw.trim()
  return trimmed.length > 0 && Option.isSome(decodeJsonRecordString(trimmed))
}

type DispatchedSseItem =
  | {
      readonly kind: "data"
      readonly eventName?: string | undefined
      readonly data: string
    }
  | {
      readonly kind: "oa_decoder"
      readonly frame: PsionicWireDecoderFrame
    }

function createPsionicSseFramer(options: {
  readonly provider: string
  readonly isAnthropic: boolean
  readonly enableOaDecoder?: boolean | undefined
  readonly onOaStatus: (
    status: PsionicQwen4SseStatus,
    rawFields?: Readonly<Record<string, unknown>>
  ) => void
}) {
  const dispatched: Array<DispatchedSseItem> = []
  let lineBuffer = ""
  const parser = Sse.makeParser((event) => {
    if (
      event._tag === "Event" &&
      event.data.length > 0 &&
      event.data !== "null" &&
      event.data !== ": keepalive"
    ) {
      dispatched.push({
        kind: "data",
        ...(event.event && event.event !== "message" ? { eventName: event.event } : {}),
        data: event.data
      })
    }
  })

  const feedRaw = (text: string): void => {
    const sseError = parser.feed(text)
    if (sseError !== undefined) {
      throw new ChatProviderError({ provider: options.provider, message: sseError.message })
    }
  }

  const processCompleteLine = (line: string): void => {
    if (!options.isAnthropic && line.startsWith(": oa-status ")) {
      const status = parsePsionicQwen4SseStatusLine(line)
      if (status !== null) {
        const jsonBody = line.slice(": oa-status ".length).trim()
        const rawRec = Option.getOrUndefined(decodeJsonRecordString(jsonBody))
        options.onOaStatus(status, rawRec)
      }
      return
    }
    if (!options.isAnthropic && line.startsWith(": oa-decoder ")) {
      if (options.enableOaDecoder) {
        const frame = parsePsionicWireDecoderLine(line)
        if (frame !== undefined) {
          dispatched.push({ kind: "oa_decoder", frame })
        }
      }
      return
    }
    if (line.length === 0) {
      feedRaw("\n")
      return
    }
    if (line.startsWith("data:")) {
      const payload = line.slice(5).trim()
      const completeSingleLine =
        payload === "[DONE]" || (payload.startsWith("{") && payload.endsWith("}"))
      feedRaw(completeSingleLine ? `${line}\n\n` : `${line}\n`)
      return
    }
    feedRaw(`${line}\n`)
  }

  return {
    push(chunkText: string): ReadonlyArray<DispatchedSseItem> {
      lineBuffer += chunkText
      let nl = lineBuffer.indexOf("\n")
      while (nl !== -1) {
        const line = lineBuffer.slice(0, nl).replace(/\r$/, "")
        lineBuffer = lineBuffer.slice(nl + 1)
        nl = lineBuffer.indexOf("\n")
        processCompleteLine(line)
      }
      return dispatched.splice(0)
    },
    flush(): ReadonlyArray<DispatchedSseItem> {
      if (lineBuffer.length > 0) {
        const tail = lineBuffer.replace(/\r$/, "")
        lineBuffer = ""
        processCompleteLine(tail)
      }
      feedRaw("\n")
      return dispatched.splice(0)
    }
  }
}

function finalizeToolCallAccumulator(
  acc: MutableToolCallAccumulator,
  endpointNormalizedModel: string
): ChatToolCall {
  return {
    id: acc.id,
    name: acc.name,
    arguments: acc.arguments.trim().length > 0 ? acc.arguments : "{}",
    ...(acc.kind ? { kind: acc.kind } : {}),
    ...(acc.thoughtSignature
      ? {
          thoughtSignature: acc.thoughtSignature,
          thoughtSignatureModelId: acc.thoughtSignatureModelId ?? endpointNormalizedModel
        }
      : {})
  }
}

function* yieldNonStreamingTurnEvents(result: NonStreamingChatTurnResult): Generator<ChatTurnEvent> {
  if (result.reasoning.length > 0) yield ChatTurnEvent.cases.ReasoningDelta.make({ text: result.reasoning })
  if (result.text.length > 0) yield ChatTurnEvent.cases.Delta.make({ text: result.text })
  for (let i = 0; i < result.toolCalls.length; i += 1) {
    yield ChatTurnEvent.cases.ToolCallReady.make({ index: i, call: result.toolCalls[i]! })
  }
  yield ChatTurnEvent.cases.Done.make({
    text: result.text,
    reasoning: result.reasoning,
    ...(result.reasoningEncryptedContent !== undefined
      ? { reasoningEncryptedContent: result.reasoningEncryptedContent }
      : {}),
    ...(result.reasoningItemId !== undefined
      ? { reasoningItemId: result.reasoningItemId }
      : {}),
    ...(result.usage !== undefined ? { usage: result.usage } : {}),
    ...(result.metrics !== undefined ? { metrics: result.metrics } : {}),
    ...(result.toolCalls.length > 0 ? { toolCalls: [...result.toolCalls] } : {}),
    ...(result.thoughtSignature !== undefined ? { thoughtSignature: result.thoughtSignature } : {}),
    ...(result.thoughtSignatureModelId !== undefined
      ? { thoughtSignatureModelId: result.thoughtSignatureModelId }
      : {}),
    ...(result.finishReason !== undefined ? { finishReason: result.finishReason } : {})
  })
}

async function* iterateSseEvents(
  initialEndpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  tools: ReadonlyArray<ToolWireDefinition>,
  toolChoice: "auto" | "none" | undefined,
  reasoningEffort: ReasoningEffortProfile | undefined,
  workspaceSnippets: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
  retryOptions?: ProviderRetryOptions | undefined,
  sessionId?: string | undefined,
  runEffect: AmbientEffectRunner = defaultAmbientRunner,
  recoveryMode?: ProviderRecoveryMode | undefined,
  extraSpecOptions?: BuildProviderRequestSpecExtraOptions | undefined
): AsyncGenerator<ChatTurnEvent> {
  const maxRetries = Math.max(
    0,
    Math.min(HARD_PROVIDER_MAX_RETRIES, Math.floor(retryOptions?.maxRetries ?? DEFAULT_PROVIDER_MAX_RETRIES))
  )
  const baseDelayMs = retryOptions?.baseDelayMs ?? DEFAULT_PROVIDER_BASE_DELAY_MS
  const maxDelayMs = retryOptions?.maxDelayMs ?? DEFAULT_PROVIDER_MAX_DELAY_MS
  const endpointChain: Array<ChatEndpoint> = [initialEndpoint, ...(retryOptions?.fallbackEndpoints ?? [])]
  for (let idx = 0; idx < endpointChain.length; idx += 1) {
    assertLocalPsionicEndpointUrl(endpointChain[idx]!.baseUrl, {
      context: idx === 0 ? "inference stream" : "inference stream fallback"
    })
  }

  let endpointIdx = 0
  let endpoint = endpointChain[endpointIdx]!
  let refreshedAuthForEndpoint = false
  let strictFallbackAttempted = false
  let prevRespFallbackAttempted = false
  let zdrStoreFallbackAttempted = false
  let activeExtraSpecOptions: BuildProviderRequestSpecExtraOptions | undefined = extraSpecOptions
  let consecutiveOverloads = 0
  let consecutiveNetworkErrors = 0
  let preHeaderStallRetries = 0
  abortInFlightPsionicPrewarm(
    endpoint.baseUrl,
    isLocalPsionicMetalEndpoint(endpoint)
      ? { preserveSameModelSingleSlot: endpoint.model }
      : undefined
  )

  const rebuildSpec = () =>
    buildProviderRequestSpec(
      endpoint,
      messages,
      tools,
      toolChoice,
      reasoningEffort,
      workspaceSnippets,
      true,
      sessionId,
      recoveryMode,
      undefined,
      activeExtraSpecOptions
    )
  let spec = rebuildSpec()
  let isAnthropic = spec.isAnthropic
  let systemMessages = spec.systemMessages

  const requestAbort = new AbortController()
  let idleTimedOut = false
  const idleTimeoutMs = isLocalPsionicMetalEndpoint(endpoint) ? 120_000 : 65_000
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const resetIdleTimer = (): void => {
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idleTimedOut = true
      requestAbort.abort()
    }, idleTimeoutMs)
  }
  let ttftWatchdogTimer: ReturnType<typeof setTimeout> | undefined
  let ttftWatchdogSettled = false
  const ttftWatchdogState: {
    wedged?: PsionicHealthGenerateResult | undefined
    pendingNotice?: ChatTurnEvent | undefined
  } = {}
  const readWedgedWatchdog = (): PsionicHealthGenerateResult | undefined =>
    ttftWatchdogState.wedged
  const takePendingWatchdogNotice = (): ChatTurnEvent | undefined => {
    const n = ttftWatchdogState.pendingNotice
    ttftWatchdogState.pendingNotice = undefined
    return n
  }
  let inFlightHealthProbe: Promise<void> | undefined
  const clearTtftWatchdog = (): void => {
    ttftWatchdogSettled = true
    if (ttftWatchdogTimer !== undefined) {
      clearTimeout(ttftWatchdogTimer)
      ttftWatchdogTimer = undefined
    }
  }
  const resolveTtftWatchdogMs = (ep: ChatEndpoint): number => {
    if (ep.protocol === "anthropic" || isForbiddenCloudEndpointUrl(ep.baseUrl)) {
      return 0
    }
    if (retryOptions?.ttftWatchdogMs !== undefined) {
      return Math.floor(retryOptions.ttftWatchdogMs)
    }
    const cachedSummary = getCachedEndpointServerInfo(ep.baseUrl)
    if (cachedSummary?.capabilities?.healthGenerate === false) return 0
    if (
      isLocalPsionicMetalEndpoint(ep) ||
      cachedSummary?.capabilities?.healthGenerate === true
    ) {
      return 15_000
    }
    return 0
  }
  const armTtftWatchdog = (): void => {
    if (ttftWatchdogSettled || signal.aborted) return
    const watchdogMs = resolveTtftWatchdogMs(endpoint)
    if (watchdogMs <= 0) return
    if (ttftWatchdogTimer !== undefined) clearTimeout(ttftWatchdogTimer)
    ttftWatchdogTimer = setTimeout(() => {
      ttftWatchdogTimer = undefined
      if (ttftWatchdogSettled || signal.aborted || requestAbort.signal.aborted) return
      ttftWatchdogSettled = true
      const probeTimeoutMs = Math.min(5_000, Math.max(120, watchdogMs * 2))
      inFlightHealthProbe = probePsionicHealthGenerate(endpoint.baseUrl, {
        timeoutMs: probeTimeoutMs,
        fetchImpl,
        apiKey: endpoint.apiKey,
        extraHeaders: endpoint.headers,
        enforceLocalOnly: !cloudCapabilities.cloudEnabled
      })
        .then((res) => {
          if (signal.aborted) return
          if (res.state === "wedged") {
            ttftWatchdogState.wedged = res
            requestAbort.abort()
            return
          }
          if (res.state === "busy" || res.state === "healthy") {
            resetIdleTimer()
            if (
              lastPrefillNoticeSummary === "" &&
              getActivePsionicPrewarm(endpoint.baseUrl) === undefined
            ) {
              ttftWatchdogState.pendingNotice = ChatTurnEvent.cases.SystemOneNotice.make({
                component: "engine_status",
                summary: `Processing large prompt on ${formatLocalPsionicShortModelName(endpoint.model)}…`,
                latencyMs: Math.round(res.elapsedMs),
                fallback: false
              })
            }
          }
        })
        .catch(() => {})
    }, watchdogMs)
  }
  const onParentAbort = (): void => requestAbort.abort()
  if (signal.aborted) requestAbort.abort()
  else signal.addEventListener("abort", onParentAbort, { once: true })

  const switchToNextFallbackEndpoint = (
    reasonSummary: string,
    attemptNum: number,
    status?: number
  ): ProviderRetryNotice => {
    endpointIdx += 1
    endpoint = endpointChain[endpointIdx]!
    assertLocalPsionicEndpointUrl(endpoint.baseUrl, { context: "inference stream fallback" })
    refreshedAuthForEndpoint = false
    consecutiveOverloads = 0
    consecutiveNetworkErrors = 0
    abortInFlightPsionicPrewarm(endpoint.baseUrl)
    spec = rebuildSpec()
    isAnthropic = spec.isAnthropic
    systemMessages = spec.systemMessages
    return {
      attempt: attemptNum,
      maxRetries,
      delayMs: 0,
      ...(status !== undefined ? { status } : {}),
      reason: `${reasonSummary} failover to ${endpoint.model}`,
      model: endpoint.model,
      switchedEndpoint: true
    }
  }

  const runNonStreamingFallback = async (
    targetEndpoints: ReadonlyArray<ChatEndpoint>
  ): Promise<{ readonly endpoint: ChatEndpoint; readonly result: NonStreamingChatTurnResult } | undefined> => {
    for (const candidate of targetEndpoints) {
      if (signal.aborted) return undefined
      const outcome = await runEffect(
        Effect.option(
          requestNonStreamingChatTurn(candidate, messages, {
            tools,
            toolChoice,
            reasoningEffort,
            workspaceSnippets,
            sessionId,
            ...(recoveryMode ? { recoveryMode } : {}),
            signal: requestAbort.signal,
            fetchImpl
          })
        )
      )
      if (Option.isSome(outcome)) {
        return { endpoint: candidate, result: outcome.value }
      }
    }
    return undefined
  }

  const makeEndpointDecider = () =>
    runEffect(
      ModelRetry.makePolicy({
        maxRetries,
        baseDelayMs,
        maxDelayMs,
        maxRetryAfterMs: ModelRetry.RETRY_AFTER_MAX_MS,
        enableUnreachableWindow: false
      })
    )

  let response: Response | undefined
  let endpointAttempt = 0
  let decideRetry = await makeEndpointDecider()

  const tryRetryOrFailover = async (input: {
    readonly cause: ReturnType<typeof ModelRetry.classifyHttpRetryCause>
    readonly failoverPrefix: string
    readonly retryPrefix: string
    readonly reasonLabel: string
    readonly consecutiveStreak: number
    readonly totalAttempt: number
    readonly status?: number | undefined
  }): Promise<ChatTurnEvent | undefined> => {
    if (signal.aborted || !input.cause.isRetryable) return undefined
    if (
      endpointIdx + 1 < endpointChain.length &&
      (input.consecutiveStreak >= 2 || endpointAttempt >= maxRetries)
    ) {
      const notice = switchToNextFallbackEndpoint(
        input.failoverPrefix,
        input.totalAttempt + 1,
        input.status
      )
      endpointAttempt = 0
      decideRetry = await makeEndpointDecider()
      retryOptions?.onRetry?.(notice)
      return ChatTurnEvent.cases.SystemOneNotice.make({
        component: "provider_retry",
        summary: `${input.failoverPrefix}; failing over to fallback model ${endpoint.model}`,
        latencyMs: 0,
        fallback: true
      })
    }
    const decision = await runEffect(decideRetry({ cause: input.cause, retry: true }))
    if (!decision?.retry) return undefined
    endpointAttempt += 1
    const delayMs = decision.delay
    retryOptions?.onRetry?.({
      attempt: endpointAttempt,
      maxRetries,
      delayMs,
      ...(input.status !== undefined ? { status: input.status } : {}),
      reason: input.reasonLabel,
      model: endpoint.model
    })
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    const event = ChatTurnEvent.cases.SystemOneNotice.make({
      component: "provider_retry",
      summary: `${input.retryPrefix}; retrying ${endpointAttempt}/${maxRetries} in ${delayMs}ms`,
      latencyMs: delayMs,
      fallback: false
    })
    await sleepAbortable(delayMs, signal, runEffect)
    return event
  }

  for (let totalAttempt = 0; ; totalAttempt += 1) {
    const isLocalMetal = isLocalPsionicMetalEndpoint(endpoint)
    const modelShort = formatLocalPsionicShortModelName(endpoint.model)
    let lastPreHeaderStatusSummary = ""
    if (totalAttempt === 0 && isLocalMetal) {
      const activePrewarm = getActivePsionicPrewarm(endpoint.baseUrl)
      lastPreHeaderStatusSummary =
        activePrewarm !== undefined
          ? formatActivePrewarmStatusSummary(activePrewarm)
          : `Preparing ${modelShort}…`
      yield ChatTurnEvent.cases.SystemOneNotice.make({
        component: "engine_status",
        summary: lastPreHeaderStatusSummary,
        latencyMs: 0,
        fallback: false
      })
    }
    resetIdleTimer()
    ttftWatchdogSettled = false
    ttftWatchdogState.wedged = undefined
    armTtftWatchdog()
    let preHeaderTimedOut = false
    try {
      if (isLocalMetal) {
        const fetchStartedAtMs = Date.now()
        const fetchPromise = fetchImpl(spec.url, {
          method: "POST",
          headers: spec.headers,
          body: spec.body,
          signal: requestAbort.signal
        })
        fetchPromise.catch(() => {})
        while (true) {
          let tickTimer: ReturnType<typeof setTimeout> | undefined
          const tickPromise = new Promise<{ readonly kind: "tick" }>((resolve) => {
            tickTimer = setTimeout(() => resolve({ kind: "tick" }), 900)
            tickTimer.unref?.()
          })
          let raced:
            | { readonly kind: "response"; readonly response: Response }
            | { readonly kind: "tick" }
          try {
            raced = await Promise.race([
              fetchPromise.then((res) => ({ kind: "response" as const, response: res })),
              tickPromise
            ])
          } finally {
            if (tickTimer !== undefined) clearTimeout(tickTimer)
          }
          if (raced.kind === "response") {
            response = raced.response
            break
          }
          if (signal.aborted || requestAbort.signal.aborted) {
            response = await fetchPromise
            break
          }
          const preWatchdog = takePendingWatchdogNotice()
          if (preWatchdog !== undefined) yield preWatchdog
          const activePrewarm = getActivePsionicPrewarm(endpoint.baseUrl)
          let nextSummary: string
          if (activePrewarm !== undefined) {
            nextSummary = formatActivePrewarmStatusSummary(activePrewarm)
          } else {
            const waitedSec = Math.floor((Date.now() - fetchStartedAtMs) / 1_000)
            nextSummary =
              waitedSec >= 4
                ? `Waiting for ${modelShort} to finish active GPU task…`
                : `Loading prompt into ${modelShort}…`
          }
          if (nextSummary !== lastPreHeaderStatusSummary) {
            lastPreHeaderStatusSummary = nextSummary
            yield ChatTurnEvent.cases.SystemOneNotice.make({
              component: "engine_status",
              summary: nextSummary,
              latencyMs: 0,
              fallback: false
            })
          }
        }
      } else {
        const useFreshNetSocket = fetchImpl === fetch
        const reqHeaders = useFreshNetSocket ? new Headers(spec.headers) : spec.headers
        if (useFreshNetSocket) reqHeaders.set("connection", "close")
        const headerAbort = new AbortController()
        const onReqAbort = (): void => headerAbort.abort()
        if (requestAbort.signal.aborted) headerAbort.abort()
        else requestAbort.signal.addEventListener("abort", onReqAbort, { once: true })
        const headerTimer = useFreshNetSocket ? setTimeout(() => { preHeaderTimedOut = true; headerAbort.abort() }, 12_000) : undefined
        try {
          response = await fetchImpl(spec.url, { method: "POST", headers: reqHeaders, body: spec.body, signal: headerAbort.signal })
        } finally {
          if (headerTimer !== undefined) clearTimeout(headerTimer)
          requestAbort.signal.removeEventListener("abort", onReqAbort)
        }
      }
    } catch (err) {
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      clearTtftWatchdog()
      if (inFlightHealthProbe) await inFlightHealthProbe
      if (preHeaderTimedOut && !signal.aborted && preHeaderStallRetries < 2) {
        preHeaderStallRetries += 1
        yield ChatTurnEvent.cases.SystemOneNotice.make({ component: "provider_retry", summary: `Upstream connection stalled before response headers; reconnecting (${preHeaderStallRetries}/2)…`, latencyMs: 0, fallback: false })
        continue
      }
      const wedged = readWedgedWatchdog()
      if (wedged && !signal.aborted) {
        signal.removeEventListener("abort", onParentAbort)
        yield ChatTurnEvent.cases.SystemOneNotice.make({
          component: "health_generate",
          summary: wedged.guidance,
          latencyMs: Math.round(wedged.elapsedMs),
          fallback: true
        })
        throw new ChatProviderError({
          provider: endpoint.provider,
          status: wedged.httpStatus ?? 504,
          message: wedged.guidance
        })
      }
      if (idleTimedOut && !signal.aborted) {
        signal.removeEventListener("abort", onParentAbort)
        yield ChatTurnEvent.cases.Done.make({ text: "", reasoning: "", truncated: true })
        return
      }
      const netCause = ModelRetry.classifyNetworkRetryCause(err)
      if (netCause.isRetryable) consecutiveNetworkErrors += 1
      const reason = netCause.reason.message
      const prefix = `Network error (${reason.slice(0, 60)})`
      const retryEvent = await tryRetryOrFailover({
        cause: netCause,
        failoverPrefix: prefix,
        retryPrefix: prefix,
        reasonLabel: reason,
        consecutiveStreak: consecutiveNetworkErrors,
        totalAttempt
      })
      if (retryEvent) {
        yield retryEvent
        continue
      }
      signal.removeEventListener("abort", onParentAbort)
      throw new ChatProviderError({
        message: `${err instanceof Error ? err.message : String(err)} (${endpoint.model} @ ${spec.url})`,
        provider: endpoint.provider
      })
    }

    if (response.ok) break

    const status = response.status
    const errorText = await response.text().catch(() => "")

    if (
      status === 404 &&
      !prevRespFallbackAttempted &&
      !signal.aborted &&
      spec.responsesChainAttempt?.usedPreviousResponseId !== undefined &&
      isResponsesPreviousNotFoundError(status, errorText)
    ) {
      prevRespFallbackAttempted = true
      responsesChainStateCache.delete(spec.responsesChainAttempt.chainKey)
      activeExtraSpecOptions = {
        ...activeExtraSpecOptions,
        disablePreviousResponseId: true
      }
      spec = rebuildSpec()
      isAnthropic = spec.isAnthropic
      systemMessages = spec.systemMessages
      continue
    }

    if (
      status === 400 &&
      !zdrStoreFallbackAttempted &&
      !signal.aborted &&
      spec.usedResponsesStore &&
      /zdr_disallows_response_store/i.test(errorText)
    ) {
      zdrStoreFallbackAttempted = true
      responsesStoreRejectedEndpoints.add(normalizePsionicProbeCacheKey(endpoint.baseUrl))
      if (spec.responsesChainAttempt) {
        responsesChainStateCache.delete(spec.responsesChainAttempt.chainKey)
      }
      activeExtraSpecOptions = {
        ...activeExtraSpecOptions,
        disableResponsesStore: true
      }
      spec = rebuildSpec()
      isAnthropic = spec.isAnthropic
      systemMessages = spec.systemMessages
      continue
    }

    if (
      status === 400 &&
      !strictFallbackAttempted &&
      !signal.aborted &&
      (spec.usedStrictTools || spec.usedStructuralTag) &&
      isStrictOrStructuralTagHttp400(errorText)
    ) {
      strictFallbackAttempted = true
      markStrictToolsUnsupportedForEndpoint(endpoint.baseUrl)
      activeExtraSpecOptions = {
        ...activeExtraSpecOptions,
        strictTools: false,
        structuralTag: undefined
      }
      spec = rebuildSpec()
      isAnthropic = spec.isAnthropic
      systemMessages = spec.systemMessages
      continue
    }

    if (
      status === 401 &&
      !refreshedAuthForEndpoint &&
      !signal.aborted &&
      (retryOptions?.refreshAuth !== undefined ||
        (cloudCapabilities.cloudEnabled && endpoint.provider === "openagents"))
    ) {
      refreshedAuthForEndpoint = true
      const nextToken = retryOptions?.refreshAuth
        ? await retryOptions.refreshAuth().catch(() => undefined)
        : await cloudCapabilities.refreshOpenAgentsAccessToken(fetchImpl)
      if (nextToken && nextToken !== endpoint.apiKey) {
        endpoint = { ...endpoint, apiKey: nextToken }
        spec = rebuildSpec()
        isAnthropic = spec.isAnthropic
        systemMessages = spec.systemMessages
        continue
      }
    }

    consecutiveNetworkErrors = 0
    consecutiveOverloads = ModelRetry.isOverloadHttpStatus(status) ? consecutiveOverloads + 1 : 0
    const httpCause = ModelRetry.classifyHttpRetryCause({
      status,
      message: `HTTP ${status}`,
      headers: response.headers
    })
    const httpRetryEvent = await tryRetryOrFailover({
      cause: httpCause,
      failoverPrefix: `HTTP ${status}`,
      retryPrefix: `HTTP ${status} from ${endpoint.provider}`,
      reasonLabel: `HTTP ${status}`,
      consecutiveStreak: consecutiveOverloads,
      totalAttempt,
      status
    })
    if (httpRetryEvent) {
      yield httpRetryEvent
      continue
    }

    // Optional non-streaming fallback on terminal HTTP 529 / overload when streaming failed
    if (
      status === 529 &&
      !signal.aborted &&
      retryOptions?.nonStreamingFallbackOnOverload === true
    ) {
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      yield ChatTurnEvent.cases.SystemOneNotice.make({
        component: "provider_retry",
        summary: `HTTP 529 overload on stream; attempting non-streaming fallback on ${endpoint.model}`,
        latencyMs: 0,
        fallback: true
      })
      const nonStreamAttempt = await runNonStreamingFallback([endpoint])
      if (nonStreamAttempt) {
        signal.removeEventListener("abort", onParentAbort)
        if (
          isLocalPsionicQwen4Endpoint(nonStreamAttempt.endpoint) ||
          isLocalPsionicGlimmerEndpoint(nonStreamAttempt.endpoint)
        ) {
          markPsionicPrefixWarmed(
            nonStreamAttempt.endpoint.baseUrl,
            nonStreamAttempt.endpoint.model,
            systemMessages,
            tools,
            activeExtraSpecOptions
          )
        }
        yield* yieldNonStreamingTurnEvents(nonStreamAttempt.result)
        return
      }
    }

    if (idleTimer !== undefined) clearTimeout(idleTimer)
    signal.removeEventListener("abort", onParentAbort)
    throw new ChatProviderError({
      provider: endpoint.provider,
      status,
      message: `${endpoint.provider} returned HTTP ${status}${errorText ? `: ${errorText.slice(0, 240)}` : ""}`
    })
  }

  if (!response || !response.body) {
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    signal.removeEventListener("abort", onParentAbort)
    throw new ChatProviderError({
      provider: endpoint.provider,
      message: `${endpoint.provider} returned an empty response body.`
    })
  }

  const isPsionicWireV2 =
    !isAnthropic && isPsionicWireV2Header(response.headers.get("x-psionic-wire"))
  if (!isAnthropic) {
    extraSpecOptions?.onWireNegotiated?.({ wireVersion: isPsionicWireV2 ? 2 : 1 })
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  // Under `X-Psionic-Wire: v2` (#14914), bypass client XML/tag string scanning completely!
  const thinkSplitter = isPsionicWireV2 ? undefined : createThinkTagSplitter()
  const qwen4ToolParamTypes =
    !isAnthropic && !isPsionicWireV2 && tools.length > 0
      ? extractQwen4ToolParamTypes(tools)
      : undefined
  const xmlToolNormalizer =
    !isAnthropic && !isPsionicWireV2 && tools.length > 0
      ? createQwen4XmlToolCallStreamNormalizer(qwen4ToolParamTypes)
      : undefined
  const toolCallAccumulators = new Map<number, MutableToolCallAccumulator>()
  const toolCallIndexById = new Map<string, number>()
  const emittedReadyIndices = new Set<number>()
  const endpointNormalizedModel = normalizeThoughtSignatureModelId(endpoint.model) || endpoint.model
  const lastToolDraftEmitAt = new Map<number, number>()
  const pendingToolDraftDeltaChars = new Map<number, number>()
  const startedAt = performance.now()
  const customToolNames = new Set(
    tools.filter((t) => t.kind === "custom").map((t) => t.name)
  )
  const responsesStateMachine: ResponsesSseStateMachine | undefined =
    endpoint.protocol === "openai-responses"
      ? createResponsesSseStateMachine({ customToolNames })
      : undefined
  let firstTokenAt: number | undefined
  let fullText = ""
  let fullReasoning = ""
  let turnReasoningEncryptedContent: string | undefined
  let turnReasoningItemId: string | undefined
  let turnThoughtSignature: string | undefined
  let turnThoughtSignatureModelId: string | undefined
  let latestUsage: ChatUsage | undefined
  let serverTokPerSec: number | undefined
  let serverTtftMs: number | undefined
  let serverAvgAccept: number | undefined
  let latestHarness: ChatHarnessMetrics | undefined
  let latestFinishReason: string | undefined
  let latestStopDetail: string | undefined
  let decoderRetractions = 0
  let decoderRetractedTokens = 0
  let decoderLoopsCaught = 0
  let decoderRewinds = 0
  let sawGrammarMetrics = false
  let jumpForwardTokensTotal = 0
  let eosFallbackTriggered = false
  const execVmReceipts: Array<ChatExecVmReceipt> = []
  const decoderHarnessEvents: Array<ChatDecoderHarnessEvent> = []
  let sawTerminalSignal = false
  let thinkingLoopBroken = false
  let outputLoopBroken = false
  let lastReasoningLoopCheckLen = 0
  let lastOutputLoopCheckLen = 0
  const isLocalQwen4 = isLocalPsionicQwen4Endpoint(endpoint)
  const localReasoningCapChars = isLocalQwen4
    ? resolveLocalQwen4MaxReasoningChars(reasoningEffort)
    : undefined
  const shouldBreakRunawayThinking = (): boolean => {
    if (isPsionicWireV2) return false
    if (fullText.length > 0 || toolCallAccumulators.size > 0) return false
    if (localReasoningCapChars !== undefined && fullReasoning.length >= localReasoningCapChars) {
      return true
    }
    const stride = fullReasoning.length < 600 ? 24 : 120
    if (fullReasoning.length >= 36 && fullReasoning.length - lastReasoningLoopCheckLen >= stride) {
      lastReasoningLoopCheckLen = fullReasoning.length
      if (detectReasoningRepetitionLoop(fullReasoning)) {
        return true
      }
    }
    return false
  }
  const shouldBreakRunawayOutput = (): boolean => {
    if (isPsionicWireV2) return false
    if (fullText.length < 36 || toolCallAccumulators.size > 0) return false
    const stride = fullText.length < 600 ? 24 : 96
    if (fullText.length - lastOutputLoopCheckLen < stride) return false
    lastOutputLoopCheckLen = fullText.length
    return detectOutputRepetitionLoop(fullText)
  }
  const pendingEngineStatusEvents: Array<ChatTurnEvent> = []
  let lastPrefillNoticeSummary = ""
  const sseFramer = createPsionicSseFramer({
    provider: endpoint.provider,
    isAnthropic,
    enableOaDecoder: isPsionicWireV2,
    onOaStatus: (_status, rawFields) => {
      resetIdleTimer()
      clearTtftWatchdog()
      if (!rawFields) return
      const rawAvg = rawFields["avg_accept"] ?? rawFields["avgAccept"]
      if (typeof rawAvg === "number" && Number.isFinite(rawAvg) && rawAvg > 0) {
        serverAvgAccept = rawAvg
      }
      const rawTps =
        rawFields["decode_tps"] ?? rawFields["tok_per_sec"] ?? rawFields["decodeTokPerSec"]
      if (typeof rawTps === "number" && Number.isFinite(rawTps) && rawTps > 0) {
        serverTokPerSec = rawTps
      }
      const rawTtft = rawFields["ttft_ms"] ?? rawFields["ttftMs"]
      if (typeof rawTtft === "number" && Number.isFinite(rawTtft) && rawTtft >= 0) {
        serverTtftMs = rawTtft
      }
      if (firstTokenAt === undefined) {
        const phase = typeof rawFields["phase"] === "string" ? rawFields["phase"] : undefined
        const decodeVerb = reasoningEffort === "off" ? "Writing response…" : "Thinking…"
        if (phase === "prefill") {
          const done = typeof rawFields["done"] === "number" ? Math.max(0, Math.floor(rawFields["done"])) : undefined
          const total = typeof rawFields["total"] === "number" ? Math.max(0, Math.floor(rawFields["total"])) : undefined
          const cached = typeof rawFields["cached"] === "number" ? Math.max(0, Math.floor(rawFields["cached"])) : 0
          let summary = "Reading prompt…"
          if (total !== undefined && total > 0 && done !== undefined) {
            if (done >= total) {
              summary = decodeVerb
            } else if (total <= 768 && cached > 0) {
              summary = `Reading prompt (${formatCompactStatusTokens(cached)} cached)…`
            } else if (done === 0) {
              summary =
                cached > 0
                  ? `Reading new context · ${formatCompactStatusTokens(total)} tokens (${formatCompactStatusTokens(cached)} cached)…`
                  : `Loading prompt · ${formatCompactStatusTokens(total)} tokens…`
            } else {
              const pct = Math.min(99, Math.max(1, Math.round((done / total) * 100)))
              summary =
                cached > 0
                  ? `Reading new context · ${pct}% (${formatCompactStatusTokens(done)} / ${formatCompactStatusTokens(total)} tokens, ${formatCompactStatusTokens(cached)} cached)`
                  : `Reading prompt · ${pct}% (${formatCompactStatusTokens(done)} / ${formatCompactStatusTokens(total)} tokens)`
            }
          }
          if (summary !== lastPrefillNoticeSummary) {
            lastPrefillNoticeSummary = summary
            pendingEngineStatusEvents.push(
              ChatTurnEvent.cases.SystemOneNotice.make({
                component: "engine_status",
                summary,
                latencyMs: 0,
                fallback: false
              })
            )
          }
        } else if (phase === "decode") {
          const summary = decodeVerb
          if (summary !== lastPrefillNoticeSummary) {
            lastPrefillNoticeSummary = summary
            pendingEngineStatusEvents.push(
              ChatTurnEvent.cases.SystemOneNotice.make({
                component: "engine_status",
                summary,
                latencyMs: 0,
                fallback: false
              })
            )
          }
        }
      }
    }
  })

  let registeredAgentStreamKey: string | undefined
  const registerActiveAgentStream = (): void => {
    if (registeredAgentStreamKey !== undefined) return
    const key = normalizePsionicProbeCacheKey(endpoint.baseUrl)
    registeredAgentStreamKey = key
    noteActiveAgentToolStreamStart(key)
  }
  const releaseActiveAgentStream = (): void => {
    if (registeredAgentStreamKey === undefined) return
    const key = registeredAgentStreamKey
    registeredAgentStreamKey = undefined
    noteActiveAgentToolStreamEnd(key)
  }
  const makeToolCallReadyEvent = (index: number, call: ChatToolCall): ChatTurnEvent => {
    if (call.name === "agent") registerActiveAgentStream()
    return ChatTurnEvent.cases.ToolCallReady.make({ index, call })
  }

  const markFirstToken = (): void => {
    clearTtftWatchdog()
    if (firstTokenAt === undefined) firstTokenAt = performance.now()
  }
  const nextRecoveredXmlToolIndex = (): number =>
    toolCallAccumulators.size === 0 ? 0 : Math.max(...toolCallAccumulators.keys()) + 1

  function* emitDrainedXmlNormalizerOutput(drained: Qwen4XmlToolCallStreamDrainResult): Generator<ChatTurnEvent> {
    const safeOut =
      drained.extractedCalls.length > 0
        ? drained.safeText.trim().length === 0
          ? ""
          : drained.safeText.replace(/\s+$/, "")
        : drained.safeText
    if (safeOut.length > 0) {
      markFirstToken()
      fullText += safeOut
      yield ChatTurnEvent.cases.Delta.make({ text: safeOut })
    }
    for (const tc of drained.extractedCalls) {
      markFirstToken()
      const idx = nextRecoveredXmlToolIndex()
      const acc: MutableToolCallAccumulator = { id: tc.id, name: tc.name, arguments: tc.argumentsJson }
      toolCallAccumulators.set(idx, acc)
      emittedReadyIndices.add(idx)
      const xmlPartialArgs = repairPartialJsonObject(tc.argumentsJson)
      yield ChatTurnEvent.cases.ToolCallDraft.make({
        index: idx,
        name: tc.name,
        argChars: tc.argumentsJson.length,
        deltaChars: tc.argumentsJson.length,
        ...(xmlPartialArgs !== undefined ? { partialArgs: xmlPartialArgs } : {})
      })
      yield makeToolCallReadyEvent(
        idx,
        finalizeToolCallAccumulator(acc, endpointNormalizedModel)
      )
    }
  }

  function* emitVisibleTextPart(text: string): Generator<ChatTurnEvent> {
    if (text.length === 0) return
    if (!xmlToolNormalizer) {
      markFirstToken()
      fullText += text
      yield ChatTurnEvent.cases.Delta.make({ text })
      return
    }
    yield* emitDrainedXmlNormalizerOutput(xmlToolNormalizer.push(text, false))
  }

  function* emitThinkParts(parts: ReadonlyArray<ThinkSplitPart>): Generator<ChatTurnEvent> {
    for (const part of parts) {
      if (part.kind === "reasoning") {
        const cleaned = sanitizeStreamedReasoningChunk(part.text, fullReasoning.length === 0)
        if (cleaned.length === 0) continue
        markFirstToken()
        fullReasoning += cleaned
        yield ChatTurnEvent.cases.ReasoningDelta.make({ text: cleaned })
      } else {
        yield* emitVisibleTextPart(part.text)
      }
    }
  }

  function* flushXmlToolNormalizerAtEnd(flushThinkFirst: boolean): Generator<ChatTurnEvent> {
    if (!xmlToolNormalizer || xmlToolNormalizer.sawNativeToolCalls()) return
    if (xmlToolNormalizer.hasPendingContent()) {
      if (flushThinkFirst && thinkSplitter) yield* emitThinkParts(thinkSplitter.flush())
      yield* emitDrainedXmlNormalizerOutput(xmlToolNormalizer.flush())
    }
    if (
      xmlToolNormalizer.emittedXmlToolCallsCount() > 0 &&
      (latestFinishReason === "stop" || latestFinishReason === "eos" || latestFinishReason === undefined)
    ) {
      latestFinishReason = "tool_calls"
    }
  }

  function* handleOaDecoderFrame(frame: PsionicWireDecoderFrame): Generator<ChatTurnEvent> {
    resetIdleTimer()
    clearTtftWatchdog()
    switch (frame.type) {
      case "phase": {
        if (frame.to === "stop") {
          sawTerminalSignal = true
        } else {
          markFirstToken()
        }
        return
      }
      case "tool_call": {
        markFirstToken()
        let resolvedIndex = frame.index >= 0 ? frame.index : nextRecoveredXmlToolIndex()
        if (frame.id.length > 0) {
          const byId = toolCallIndexById.get(frame.id)
          if (byId !== undefined) {
            resolvedIndex = byId
          }
        }
        const priorIndices = [...toolCallAccumulators.keys()]
          .filter((idx) => idx < resolvedIndex)
          .sort((a, b) => a - b)
        for (const prevIdx of priorIndices) {
          if (emittedReadyIndices.has(prevIdx)) continue
          const prevAcc = toolCallAccumulators.get(prevIdx)
          if (
            !prevAcc ||
            prevAcc.name.length === 0 ||
            !isCompleteJsonObjectArgs(prevAcc.arguments)
          ) {
            break
          }
          emittedReadyIndices.add(prevIdx)
          yield makeToolCallReadyEvent(
            prevIdx,
            finalizeToolCallAccumulator(prevAcc, endpointNormalizedModel)
          )
        }
        const prev = toolCallAccumulators.get(resolvedIndex)
        const repairedObj = repairPartialJsonObject(frame.arguments_json)
        const repairedArgs =
          repairedObj !== undefined
            ? JSON.stringify(repairedObj)
            : frame.arguments_json.trim() || "{}"
        const canonicalId = frame.id || prev?.id || `call_${resolvedIndex}`
        const acc: MutableToolCallAccumulator = {
          id: canonicalId,
          name: frame.name,
          arguments: repairedArgs,
          ...(prev?.kind !== undefined ? { kind: prev.kind } : {}),
          ...(prev?.thoughtSignature !== undefined
            ? {
                thoughtSignature: prev.thoughtSignature,
                ...(prev.thoughtSignatureModelId !== undefined
                  ? { thoughtSignatureModelId: prev.thoughtSignatureModelId }
                  : {})
              }
            : {}),
          authenticated: true
        }
        toolCallAccumulators.set(resolvedIndex, acc)
        toolCallIndexById.set(canonicalId, resolvedIndex)
        if (!emittedReadyIndices.has(resolvedIndex)) {
          if (!lastToolDraftEmitAt.has(resolvedIndex)) {
            lastToolDraftEmitAt.set(resolvedIndex, performance.now())
            yield ChatTurnEvent.cases.ToolCallDraft.make({
              index: resolvedIndex,
              name: acc.name,
              argChars: acc.arguments.length,
              deltaChars: acc.arguments.length,
              ...(repairedObj !== undefined ? { partialArgs: repairedObj } : {})
            })
          }
          emittedReadyIndices.add(resolvedIndex)
          yield makeToolCallReadyEvent(
            resolvedIndex,
            finalizeToolCallAccumulator(acc, endpointNormalizedModel)
          )
        }
        return
      }
      case "harness": {
        decoderHarnessEvents.push({
          tier: frame.tier,
          action: frame.action,
          retractedTokens: frame.retracted_tokens,
          reason: frame.reason
        })
        if (frame.action === "gdn_rollback" || frame.retracted_tokens > 0) {
          decoderRetractions += 1
        }
        decoderRetractedTokens += Math.max(0, frame.retracted_tokens)
        if (frame.action === "loop_detected") decoderLoopsCaught += 1
        if (frame.action === "gdn_rollback") decoderRewinds += 1
        return
      }
      case "exec_vm": {
        execVmReceipts.push({
          receiptId: frame.receipt_id,
          ok: frame.ok
        })
        return
      }
      case "grammar": {
        sawGrammarMetrics = true
        jumpForwardTokensTotal += Math.max(0, frame.jump_forward_tokens)
        if (frame.eos_fallback) {
          eosFallbackTriggered = true
          latestStopDetail ??= "grammar_eos_fallback"
        }
        return
      }
    }
  }

  let streamFinishedCleanly = false
  try {
    while (true) {
      const preNotice = takePendingWatchdogNotice()
      if (preNotice !== undefined) yield preNotice
      resetIdleTimer()
      let readRes: { readonly value?: Uint8Array | undefined; readonly done: boolean }
      try {
        readRes = await reader.read()
      } catch (err) {
        if (inFlightHealthProbe) await inFlightHealthProbe
        const wedged = readWedgedWatchdog()
        if (wedged && !signal.aborted) {
          yield ChatTurnEvent.cases.SystemOneNotice.make({
            component: "health_generate",
            summary: wedged.guidance,
            latencyMs: Math.round(wedged.elapsedMs),
            fallback: true
          })
          throw new ChatProviderError({
            provider: endpoint.provider,
            status: wedged.httpStatus ?? 504,
            message: wedged.guidance
          })
        }
        if (idleTimedOut && !signal.aborted) break
        throw err
      }
      const postNotice = takePendingWatchdogNotice()
      if (postNotice !== undefined) yield postNotice
      const { value, done } = readRes
      const dataPayloads = done
        ? sseFramer.flush()
        : value
          ? sseFramer.push(decoder.decode(value, { stream: true }))
          : []
      while (pendingEngineStatusEvents.length > 0) {
        const stEv = pendingEngineStatusEvents.shift()
        if (stEv !== undefined) yield stEv
      }

      for (const dispatchedItem of dataPayloads) {
        if (dispatchedItem.kind === "oa_decoder") {
          yield* handleOaDecoderFrame(dispatchedItem.frame)
          continue
        }
        const dispatchedEvent = dispatchedItem
        const chunk = responsesStateMachine
          ? responsesStateMachine.push(dispatchedEvent.data, dispatchedEvent.eventName)
          : parseSseDataPayload(
              endpoint.protocol,
              dispatchedEvent.data,
              dispatchedEvent.eventName
            )
        if (!chunk) continue

        if (chunk.streamError) {
          const noOutputYet =
            fullText.length === 0 && fullReasoning.length === 0 && toolCallAccumulators.size === 0
          if (
            chunk.streamError.overloaded &&
            noOutputYet &&
            !signal.aborted &&
            retryOptions?.nonStreamingFallbackOnOverload !== false
          ) {
            yield ChatTurnEvent.cases.SystemOneNotice.make({
              component: "provider_retry",
              summary: `Mid-stream overload (${chunk.streamError.status ?? 529}); falling back to non-streaming completion`,
              latencyMs: 0,
              fallback: true
            })
            const candidates = endpointChain.slice(endpointIdx)
            const recovered = await runNonStreamingFallback(candidates)
            if (recovered) {
              streamFinishedCleanly = true
              yield* yieldNonStreamingTurnEvents(recovered.result)
              return
            }
          }
          throw new ChatProviderError({
            provider: endpoint.provider,
            ...(chunk.streamError.status !== undefined ? { status: chunk.streamError.status } : {}),
            ...(chunk.streamError.code !== undefined ? { code: chunk.streamError.code } : {}),
            message: `${endpoint.provider} stream error: ${chunk.streamError.message}`
          })
        }

        if (chunk.usage) {
          const prevInput = latestUsage?.inputTokens ?? 0
          const prevOutput = latestUsage?.outputTokens ?? 0
          const prevCached = latestUsage?.cachedInputTokens
          const nextInput = chunk.usage.inputTokens > 0 ? chunk.usage.inputTokens : prevInput
          const nextOutput = chunk.usage.outputTokens > 0 ? chunk.usage.outputTokens : prevOutput
          const nextCached =
            chunk.usage.cachedInputTokens !== undefined &&
            (chunk.usage.cachedInputTokens > 0 || prevCached === undefined)
              ? chunk.usage.cachedInputTokens
              : prevCached
          const nextCachedDetails =
            chunk.usage.cachedTokensDetails ?? latestUsage?.cachedTokensDetails
          const nextRetractions =
            chunk.usage.numRetractions ?? latestUsage?.numRetractions
          latestUsage = {
            inputTokens: nextInput,
            outputTokens: nextOutput,
            ...(nextCached !== undefined ? { cachedInputTokens: nextCached } : {}),
            ...(nextCachedDetails !== undefined ? { cachedTokensDetails: nextCachedDetails } : {}),
            ...(nextRetractions !== undefined ? { numRetractions: nextRetractions } : {})
          }
        }
        if (chunk.reasoningEncryptedContent) {
          turnReasoningEncryptedContent = chunk.reasoningEncryptedContent
        }
        if (chunk.reasoningItemId) {
          turnReasoningItemId = chunk.reasoningItemId
        }
        if (chunk.finishReason) {
          latestFinishReason = chunk.finishReason
          sawTerminalSignal = true
        }
        if (chunk.stopDetail) {
          latestStopDetail = chunk.stopDetail
        }
        if (chunk.done) {
          sawTerminalSignal = true
        }
        if (chunk.thoughtSignature) {
          turnThoughtSignature =
            isAnthropic && turnThoughtSignature !== undefined
              ? `${turnThoughtSignature}${chunk.thoughtSignature}`
              : chunk.thoughtSignature
          if (chunk.thoughtSignatureModelId) {
            turnThoughtSignatureModelId = chunk.thoughtSignatureModelId
          } else if (isAnthropic) {
            turnThoughtSignatureModelId = normalizeThoughtSignatureModelId(endpoint.model) || endpoint.model
          }
        }
        if (chunk.serverTokPerSec !== undefined) serverTokPerSec = chunk.serverTokPerSec
        if (chunk.serverTtftMs !== undefined) serverTtftMs = chunk.serverTtftMs
        if (chunk.serverAvgAccept !== undefined) serverAvgAccept = chunk.serverAvgAccept
        if (chunk.harness !== undefined) latestHarness = chunk.harness
        if (chunk.toolCallDeltas) {
          if (thinkSplitter) yield* emitThinkParts(thinkSplitter.flush())
          if (xmlToolNormalizer) {
            const heldPrefix = xmlToolNormalizer.markNativeToolCalls()
            if (heldPrefix.length > 0) {
              markFirstToken()
              fullText += heldPrefix
              yield ChatTurnEvent.cases.Delta.make({ text: heldPrefix })
            }
          }
          const nowMs = performance.now()
          for (const tc of chunk.toolCallDeltas) {
            markFirstToken()
            // Some OpenAI-compatible streams (notably Gemini) emit parallel tool calls in
            // consecutive SSE chunks that reuse `index: 0` with distinct `id`s. Disambiguate
            // by `id` (or completed JSON + new `name`) so parallel calls never concatenate.
            let resolvedIndex = tc.index
            if (!isAnthropic) {
              const mappedById = tc.id ? toolCallIndexById.get(tc.id) : undefined
              const mappedAcc =
                mappedById !== undefined ? toolCallAccumulators.get(mappedById) : undefined
              const mappedIsNewParallelCall =
                endpoint.protocol === "openai" &&
                mappedAcc !== undefined &&
                !mappedAcc.authenticated &&
                tc.argumentsReplace === undefined &&
                ((tc.index !== mappedById && !toolCallAccumulators.has(tc.index)) ||
                  (tc.name !== undefined &&
                    mappedAcc.name.length > 0 &&
                    isCompleteJsonObjectArgs(mappedAcc.arguments)))
              if (mappedById !== undefined && !mappedIsNewParallelCall) {
                resolvedIndex = mappedById
              } else {
                const existingAtIndex = toolCallAccumulators.get(tc.index)
                const collidesWithDifferentCall =
                  existingAtIndex !== undefined &&
                  !existingAtIndex.authenticated &&
                  ((tc.id !== undefined && existingAtIndex.id !== tc.id) ||
                    (tc.name !== undefined &&
                      existingAtIndex.name.length > 0 &&
                      isCompleteJsonObjectArgs(existingAtIndex.arguments)))
                if (collidesWithDifferentCall) {
                  resolvedIndex = nextRecoveredXmlToolIndex()
                }
              }
              if (tc.id) {
                toolCallIndexById.set(tc.id, resolvedIndex)
              }
            }
            const prev = toolCallAccumulators.get(resolvedIndex)
            if (prev?.authenticated) {
              if (tc.thoughtSignature) prev.thoughtSignature = tc.thoughtSignature
              if (tc.thoughtSignatureModelId) {
                prev.thoughtSignatureModelId = tc.thoughtSignatureModelId
              }
              continue
            }
            // OpenAI SSE: when a new `tool_calls[i]` index begins, finalize earlier indices
            // in strict ascending order whose accumulated arguments form complete valid JSON.
            if (!isAnthropic && prev === undefined) {
              const priorIndices = [...toolCallAccumulators.keys()]
                .filter((idx) => idx < resolvedIndex)
                .sort((a, b) => a - b)
              for (const prevIdx of priorIndices) {
                if (emittedReadyIndices.has(prevIdx)) continue
                const prevAcc = toolCallAccumulators.get(prevIdx)
                if (
                  !prevAcc ||
                  prevAcc.name.length === 0 ||
                  !isCompleteJsonObjectArgs(prevAcc.arguments)
                ) {
                  break
                }
                emittedReadyIndices.add(prevIdx)
                yield makeToolCallReadyEvent(
                  prevIdx,
                  finalizeToolCallAccumulator(prevAcc, endpointNormalizedModel)
                )
              }
            }
            const existing = prev ?? {
              id: tc.id ?? `call_${resolvedIndex}`,
              name: tc.name ?? "",
              arguments: ""
            }
            const nameJustArrived = prev === undefined || (existing.name.length === 0 && Boolean(tc.name))
            if (tc.id) existing.id = tc.id
            if (tc.name) existing.name = tc.name
            if (tc.kind) existing.kind = tc.kind
            if (tc.thoughtSignature) existing.thoughtSignature = tc.thoughtSignature
            if (tc.thoughtSignatureModelId) {
              existing.thoughtSignatureModelId = tc.thoughtSignatureModelId
            }
            const argDeltaLen =
              tc.argumentsReplace !== undefined
                ? tc.argumentsReplace.length
                : tc.argumentsDelta
                  ? tc.argumentsDelta.length
                  : 0
            if (tc.argumentsReplace !== undefined) {
              existing.arguments = tc.argumentsReplace
            } else if (tc.argumentsDelta) {
              existing.arguments += tc.argumentsDelta
            }
            toolCallAccumulators.set(resolvedIndex, existing)

            const accumulatedDelta = (pendingToolDraftDeltaChars.get(resolvedIndex) ?? 0) + argDeltaLen
            const lastEmit = lastToolDraftEmitAt.get(resolvedIndex) ?? 0
            if (
              existing.name.length > 0 &&
              (nameJustArrived || (accumulatedDelta > 0 && nowMs - lastEmit >= 75))
            ) {
              lastToolDraftEmitAt.set(resolvedIndex, nowMs)
              pendingToolDraftDeltaChars.set(resolvedIndex, 0)
              const draftPartialArgs = repairPartialJsonObject(existing.arguments)
              yield ChatTurnEvent.cases.ToolCallDraft.make({
                index: resolvedIndex,
                name: existing.name,
                argChars: existing.arguments.length,
                deltaChars: accumulatedDelta,
                ...(draftPartialArgs !== undefined ? { partialArgs: draftPartialArgs } : {})
              })
            } else {
              pendingToolDraftDeltaChars.set(resolvedIndex, accumulatedDelta)
            }
          }
        }
        // Anthropic (`content_block_stop`) & OpenAI Responses (`*.done` / `output_item.done`):
        // immediately finalize completed tool call blocks mid-stream.
        if (chunk.toolCallBlockStoppedIndex !== undefined) {
          const stoppedIndices = [
            chunk.toolCallBlockStoppedIndex,
            ...(chunk.additionalStoppedToolIndices ?? [])
          ]
          for (const stopIdx of stoppedIndices) {
            if (!emittedReadyIndices.has(stopIdx)) {
              const acc = toolCallAccumulators.get(stopIdx)
              if (acc && acc.name.length > 0) {
                emittedReadyIndices.add(stopIdx)
                yield makeToolCallReadyEvent(
                  stopIdx,
                  finalizeToolCallAccumulator(acc, endpointNormalizedModel)
                )
              }
            }
          }
        }
        // OpenAI SSE (`finish_reason: "tool_calls"`) / Anthropic (`stop_reason: "tool_use"`):
        // finalize any remaining accumulated tool calls prior to stream close.
        if (chunk.finishReason === "tool_calls" || chunk.finishReason === "tool_use") {
          const remainingIndices = [...toolCallAccumulators.keys()].sort((a, b) => a - b)
          for (const idx of remainingIndices) {
            if (emittedReadyIndices.has(idx)) continue
            const acc = toolCallAccumulators.get(idx)
            if (!acc || acc.name.length === 0) continue
            emittedReadyIndices.add(idx)
            yield makeToolCallReadyEvent(
              idx,
              finalizeToolCallAccumulator(acc, endpointNormalizedModel)
            )
          }
        }
        if (chunk.reasoningDelta && chunk.reasoningDelta.length > 0) {
          const cleanedReasoning = isPsionicWireV2 ? chunk.reasoningDelta : sanitizeStreamedReasoningChunk(chunk.reasoningDelta, fullReasoning.length === 0)
          if (cleanedReasoning.length > 0) {
            markFirstToken(); fullReasoning += cleanedReasoning
            yield ChatTurnEvent.cases.ReasoningDelta.make({ text: cleanedReasoning })
          }
          if (shouldBreakRunawayThinking()) {
            thinkingLoopBroken = true; fullReasoning = stripTrailingRepetitionLoop(fullReasoning); latestFinishReason = "thinking_loop"; break
          }
        }
        if (chunk.delta && chunk.delta.length > 0) {
          if (thinkSplitter) yield* emitThinkParts(thinkSplitter.push(chunk.delta))
          else yield* emitVisibleTextPart(chunk.delta)
          if (shouldBreakRunawayThinking()) {
            thinkingLoopBroken = true; fullReasoning = stripTrailingRepetitionLoop(fullReasoning); latestFinishReason = "thinking_loop"; break
          }
          if (shouldBreakRunawayOutput()) {
            outputLoopBroken = true; fullText = stripTrailingRepetitionLoop(fullText); latestFinishReason = "output_loop"; break
          }
        }
        if (chunk.finishReason !== undefined || chunk.done) yield* flushXmlToolNormalizerAtEnd(true)
        if (chunk.done) { streamFinishedCleanly = true; break }
      }
      if (thinkingLoopBroken || outputLoopBroken) break
      if (done || streamFinishedCleanly) {
        if (responsesStateMachine?.hasCompletedItems() && !sawTerminalSignal) {
          sawTerminalSignal = true
          latestFinishReason ??= toolCallAccumulators.size > 0 ? "tool_calls" : "stop"
          const remainingIndices = [...toolCallAccumulators.keys()].sort((a, b) => a - b)
          for (const idx of remainingIndices) {
            if (emittedReadyIndices.has(idx)) continue
            const acc = toolCallAccumulators.get(idx)
            if (!acc || acc.name.length === 0) continue
            emittedReadyIndices.add(idx)
            yield makeToolCallReadyEvent(
              idx,
              finalizeToolCallAccumulator(acc, endpointNormalizedModel)
            )
          }
        }
        streamFinishedCleanly = true
        break
      }
    }
    if (!thinkingLoopBroken && !outputLoopBroken) {
      if (thinkSplitter) yield* emitThinkParts(thinkSplitter.flush())
      yield* flushXmlToolNormalizerAtEnd(false)
    }
  } finally {
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    clearTtftWatchdog()
    releaseActiveAgentStream()
    signal.removeEventListener("abort", onParentAbort)
    if (!streamFinishedCleanly) {
      void reader.cancel().catch(() => {})
    }
    reader.releaseLock()
    // The real turn itself warms the server KV cache; record it so redundant
    // prewarm HTTP calls within the 60s TTL are skipped for followup turns.
    if (isLocalPsionicQwen4Endpoint(endpoint) || isLocalPsionicGlimmerEndpoint(endpoint)) {
      markPsionicPrefixWarmed(
        endpoint.baseUrl,
        endpoint.model,
        systemMessages,
        tools,
        { ...activeExtraSpecOptions, reasoningEffort }
      )
    }
  }

  const hasIncompleteToolCallOnCutoff =
    (!sawTerminalSignal || idleTimedOut) &&
    !signal.aborted &&
    [...toolCallAccumulators.values()].some(
      (acc) =>
        acc.name.length > 0 &&
        acc.arguments.trim().length > 0 &&
        !isCompleteJsonObjectArgs(acc.arguments)
    )
  if (hasIncompleteToolCallOnCutoff) {
    throw new ChatProviderError({
      provider: endpoint.provider,
      code: "stream_interrupted",
      message: `${endpoint.provider} stream error: Upstream inference stream interrupted before completion (timeout or connection reset).`
    })
  }

  const collectedToolCalls: ReadonlyArray<ChatToolCall> = [...toolCallAccumulators.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, acc]) => finalizeToolCallAccumulator(acc, endpointNormalizedModel))
    .filter((tc) => tc.name.length > 0)

  const effectiveNumRetractions =
    latestUsage?.numRetractions !== undefined || decoderRetractions > 0
      ? Math.max(latestUsage?.numRetractions ?? 0, decoderRetractions)
      : undefined
  if (effectiveNumRetractions !== undefined) {
    latestUsage = latestUsage
      ? { ...latestUsage, numRetractions: effectiveNumRetractions }
      : { inputTokens: 0, outputTokens: 0, numRetractions: effectiveNumRetractions }
  }
  if (decoderLoopsCaught > 0 || decoderRewinds > 0) {
    latestHarness = latestHarness
      ? {
          ...latestHarness,
          loopsCaught: Math.max(latestHarness.loopsCaught, decoderLoopsCaught),
          rewinds: Math.max(latestHarness.rewinds, decoderRewinds)
        }
      : {
          profile: "psionic-wire-v2",
          loopsCaught: decoderLoopsCaught,
          rewinds: decoderRewinds,
          indentMasks: 0,
          closeNudges: 0
        }
  }
  if (latestStopDetail === "grammar_eos_fallback" && !eosFallbackTriggered) {
    eosFallbackTriggered = true
    sawGrammarMetrics = true
  }

  const endedAt = performance.now()
  const elapsedMs = Math.max(1, endedAt - startedAt)
  const decodeMs = Math.max(10, endedAt - (firstTokenAt ?? startedAt))
  const totalChars = fullText.length + fullReasoning.length
  const hasDecoderTelemetry =
    isPsionicWireV2 ||
    latestStopDetail !== undefined ||
    effectiveNumRetractions !== undefined ||
    sawGrammarMetrics ||
    execVmReceipts.length > 0 ||
    decoderHarnessEvents.length > 0
  const hasOutput =
    totalChars > 0 || (latestUsage?.outputTokens ?? 0) > 0 || collectedToolCalls.length > 0
  const exactOutputTokens =
    latestUsage && latestUsage.outputTokens > 0 ? latestUsage.outputTokens : undefined
  const outputTokens =
    exactOutputTokens ?? (totalChars > 0 ? Math.max(1, Math.round(totalChars / 4)) : 0)
  const estimated = serverTokPerSec === undefined && exactOutputTokens === undefined
  const computedTps =
    serverTokPerSec !== undefined && serverTokPerSec > 0
      ? serverTokPerSec
      : outputTokens / Math.max(0.01, decodeMs / 1000)
  const ttftMs = serverTtftMs ?? (firstTokenAt !== undefined ? firstTokenAt - startedAt : undefined)

  const metrics: ChatTurnMetrics | undefined =
    hasOutput || latestHarness !== undefined || hasDecoderTelemetry
      ? {
          tokensPerSecond: Math.round(computedTps * 10) / 10,
          outputTokens,
          elapsedMs: Math.round(elapsedMs),
          estimated,
          ...(ttftMs !== undefined ? { ttftMs: Math.round(ttftMs) } : {}),
          ...(serverAvgAccept !== undefined
            ? { avgAccept: Math.round(serverAvgAccept * 100) / 100 }
            : {}),
          ...(latestHarness !== undefined ? { harness: latestHarness } : {}),
          ...(!isAnthropic ? { wireVersion: isPsionicWireV2 ? 2 : 1 } : {}),
          ...(latestStopDetail !== undefined ? { stopDetail: latestStopDetail } : {}),
          ...(effectiveNumRetractions !== undefined
            ? { numRetractions: effectiveNumRetractions }
            : {}),
          ...(decoderRetractedTokens > 0 ? { retractedTokens: decoderRetractedTokens } : {}),
          ...(sawGrammarMetrics
            ? {
                jumpForwardTokens: jumpForwardTokensTotal,
                eosFallback: eosFallbackTriggered
              }
            : {}),
          ...(execVmReceipts.length > 0 ? { execVmReceipts } : {}),
          ...(decoderHarnessEvents.length > 0 ? { decoderHarnessEvents } : {})
        }
      : undefined

  const finalVisibleText =
    xmlToolNormalizer && xmlToolNormalizer.emittedXmlToolCallsCount() > 0
      ? fullText.replace(/\s+$/, "")
      : fullText
  if (latestUsage) {
    recordProviderCacheTelemetry({
      sessionId,
      baseUrl: endpoint.baseUrl,
      usage: latestUsage
    })
  }
  const truncated =
    (!sawTerminalSignal ||
      idleTimedOut ||
      thinkingLoopBroken ||
      outputLoopBroken ||
      (latestFinishReason === "length" &&
        fullText.trim().length === 0 &&
        collectedToolCalls.length === 0)) &&
    !signal.aborted
  const completedResponseId = responsesStateMachine?.getResponseId()
  if (!truncated && !signal.aborted && completedResponseId && spec.responsesChainAttempt) {
    recordResponsesChainWatermark(
      spec.responsesChainAttempt,
      completedResponseId,
      collectedToolCalls.map((tc) => tc.id)
    )
  }
  yield ChatTurnEvent.cases.Done.make({
    text: finalVisibleText,
    reasoning: fullReasoning,
    ...(turnReasoningEncryptedContent
      ? { reasoningEncryptedContent: turnReasoningEncryptedContent }
      : {}),
    ...(turnReasoningItemId ? { reasoningItemId: turnReasoningItemId } : {}),
    ...(latestUsage ? { usage: latestUsage } : {}),
    ...(metrics ? { metrics } : {}),
    ...(collectedToolCalls.length > 0 ? { toolCalls: collectedToolCalls } : {}),
    ...(turnThoughtSignature
      ? {
          thoughtSignature: turnThoughtSignature,
          thoughtSignatureModelId: turnThoughtSignatureModelId ?? endpointNormalizedModel
        }
      : {}),
    ...(latestFinishReason ? { finishReason: latestFinishReason } : {}),
    ...(truncated ? { truncated: true } : {})
  })
}

export function streamChatTurn(
  endpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  options: {
    readonly tools?: ReadonlyArray<ToolWireDefinition> | undefined
    readonly toolChoice?: "auto" | "none" | undefined
    readonly reasoningEffort?: ReasoningEffortProfile | undefined
    readonly workspaceSnippets?: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined
    readonly sessionId?: string | undefined
    readonly recoveryMode?: ProviderRecoveryMode | undefined
    readonly strictTools?: boolean | undefined
    readonly structuralTag?: StructuralTagSpec | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly homeDir?: string | undefined
    readonly signal?: AbortSignal | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly retry?: ProviderRetryOptions | undefined
    readonly onWireNegotiated?:
      | ((info: { readonly wireVersion: 1 | 2 }) => void)
      | undefined
  } = {}
): Stream.Stream<ChatTurnEvent, ChatProviderError> {
  const fetchImpl = options.fetchImpl ?? fetch
  const tools = options.tools ?? []
  const extraSpecOptions: BuildProviderRequestSpecExtraOptions = {
    strictTools: options.strictTools,
    structuralTag: options.structuralTag,
    env: options.env,
    homeDir: options.homeDir,
    ...(options.onWireNegotiated ? { onWireNegotiated: options.onWireNegotiated } : {})
  }
  return Stream.unwrap(
    Effect.map(Effect.context<never>(), (context) => {
      const runEffect = makeContextBoundRunner(context)
      const controller = new AbortController()
      if (options.signal) {
        if (options.signal.aborted) controller.abort()
        else options.signal.addEventListener("abort", () => controller.abort(), { once: true })
      }
      return Stream.fromAsyncIterable(
        iterateSseEvents(
          endpoint,
          messages,
          tools,
          options.toolChoice,
          options.reasoningEffort,
          options.workspaceSnippets,
          controller.signal,
          fetchImpl,
          options.retry,
          options.sessionId,
          runEffect,
          options.recoveryMode,
          extraSpecOptions
        ),
        (error) =>
          error instanceof ChatProviderError
            ? error
            : new ChatProviderError({
                provider: endpoint.provider,
                message: error instanceof Error ? error.message : String(error)
              })
      ).pipe(
        Stream.ensuring(
          Effect.sync(() => {
            if (!controller.signal.aborted) controller.abort()
          })
        )
      )
    })
  )
}

interface PendingPrewarmDebounce {
  readonly cancel: () => void
}
export interface ActivePsionicPrewarmSnapshot {
  readonly baseUrl: string
  readonly key: string
  readonly model: string
  readonly startedAtMs: number
  readonly approxTokens: number
  readonly expectedDurationMs: number
}
interface InFlightPsionicPrewarm extends ActivePsionicPrewarmSnapshot {
  readonly promise: Promise<void>
}
const prewarmTimers = new Map<string, PendingPrewarmDebounce>()
const prewarmControllers = new Map<string, AbortController>()
const inFlightPrewarms = new Map<string, InFlightPsionicPrewarm>()
const prewarmStateListeners = new Set<
  (baseUrl: string, active: ActivePsionicPrewarmSnapshot | undefined) => void
>()
const completedPrewarmTtl = new Map<string, number>()
const PREWARM_DEBOUNCE_MS = 350
const PREWARM_COMPLETED_TTL_MS = 60_000

export function formatLocalPsionicShortModelName(model: string): string {
  const trimmed = model.trim()
  if (trimmed === "local/muse-glimmer-1.5" || trimmed === "openagents/muse-glimmer-1.5") {
    return "Muse Glimmer 1.5"
  }
  if (trimmed === "local/mistral-5-nano") return "Mistral 5 Nano"
  if (trimmed === "local/pq4a") return "PQ4A"
  return trimmed.startsWith("local/") ? trimmed.slice("local/".length) : trimmed
}

export function formatCompactStatusTokens(tokens: number): string {
  const safe = Math.max(0, Math.floor(tokens))
  if (safe >= 1_000) {
    return `${(safe / 1_000).toFixed(1)}k`
  }
  return String(safe)
}

export function formatActivePrewarmStatusSummary(
  snap: ActivePsionicPrewarmSnapshot,
  nowMs: number = Date.now()
): string {
  const modelShort = formatLocalPsionicShortModelName(snap.model)
  const tokLabel = formatCompactStatusTokens(snap.approxTokens)
  const elapsedMs = Math.max(0, nowMs - snap.startedAtMs)
  if (elapsedMs < 700) {
    return `Warming ${modelShort} system prompt (${tokLabel} tokens)…`
  }
  const rawPct = Math.round((elapsedMs / Math.max(1_000, snap.expectedDurationMs)) * 100)
  if (rawPct >= 95) {
    return `Finishing ${modelShort} system prompt warmup (${tokLabel} tokens)…`
  }
  const pct = Math.max(2, Math.min(94, rawPct))
  return `Warming ${modelShort} system prompt · ${pct}% (${tokLabel} tokens)`
}

function notifyPrewarmStateListeners(
  baseKey: string,
  active: ActivePsionicPrewarmSnapshot | undefined
): void {
  for (const listener of prewarmStateListeners) {
    try {
      listener(baseKey, active)
    } catch {
      // ignore listener errors
    }
  }
}

export function getActivePsionicPrewarm(baseUrl: string): ActivePsionicPrewarmSnapshot | undefined {
  const active = inFlightPrewarms.get(normalizeBaseUrl(baseUrl))
  if (!active) return undefined
  return {
    baseUrl: active.baseUrl,
    key: active.key,
    model: active.model,
    startedAtMs: active.startedAtMs,
    approxTokens: active.approxTokens,
    expectedDurationMs: active.expectedDurationMs
  }
}

export function subscribePsionicPrewarmState(
  listener: (baseUrl: string, active: ActivePsionicPrewarmSnapshot | undefined) => void
): () => void {
  prewarmStateListeners.add(listener)
  return () => {
    prewarmStateListeners.delete(listener)
  }
}

function resolveCanonicalPrewarmStrictTools(
  baseUrl: string,
  strictOptions?: ResolveStrictToolsOptions | undefined
): boolean {
  return supportsStrictToolsEndpoint({ protocol: "openai", baseUrl }, strictOptions)
}

function buildPsionicPrewarmKey(
  baseUrl: string,
  model: string,
  systemPrompt: string,
  tools: ReadonlyArray<ToolWireDefinition>,
  strictOptions?: ResolveStrictToolsOptions | undefined
): string {
  const strictTools = resolveCanonicalPrewarmStrictTools(baseUrl, strictOptions)
  const wireTools = serializeOpenAiWireTools(tools, { strictTools })
  const effortSuffix =
    isSupportedLocalMuseGlimmerModel(model) && strictOptions?.reasoningEffort !== undefined
      ? `|effort=${strictOptions.reasoningEffort === "auto" ? "medium" : strictOptions.reasoningEffort === "off" ? "low" : strictOptions.reasoningEffort}`
      : ""
  return `${normalizeBaseUrl(baseUrl)}|${model}|${stripSystemPromptDynamicBoundary(systemPrompt)}|${JSON.stringify(wireTools)}${effortSuffix}`
}

export function abortInFlightPsionicPrewarm(
  baseUrl: string,
  options?: { readonly preserveSameModelSingleSlot?: string | undefined }
): void {
  const key = normalizeBaseUrl(baseUrl)
  const pending = prewarmTimers.get(key)
  if (pending !== undefined) {
    prewarmTimers.delete(key)
    pending.cancel()
  }
  const active = inFlightPrewarms.get(key)
  if (
    options?.preserveSameModelSingleSlot !== undefined &&
    active !== undefined &&
    active.model === options.preserveSameModelSingleSlot
  ) {
    return
  }
  const controller = prewarmControllers.get(key)
  if (controller !== undefined && !controller.signal.aborted) {
    controller.abort()
    prewarmControllers.delete(key)
  }
  if (active !== undefined) {
    inFlightPrewarms.delete(key)
    notifyPrewarmStateListeners(key, undefined)
  }
}

export function markPsionicPrefixWarmed(
  baseUrl: string,
  model: string,
  systemPrompt: string,
  wireTools: ReadonlyArray<ToolWireDefinition>,
  strictOptions?: ResolveStrictToolsOptions | undefined
): void {
  completedPrewarmTtl.set(
    buildPsionicPrewarmKey(baseUrl, model, systemPrompt, wireTools, strictOptions),
    Date.now() + PREWARM_COMPLETED_TTL_MS
  )
}

interface ActiveAgentStreamBucket {
  count: number
  readonly waiters: Set<() => void>
}
const activeAgentToolStreams = new Map<string, ActiveAgentStreamBucket>()

function noteActiveAgentToolStreamStart(endpointKey: string): void {
  const existing = activeAgentToolStreams.get(endpointKey)
  if (existing) {
    existing.count += 1
    return
  }
  activeAgentToolStreams.set(endpointKey, { count: 1, waiters: new Set() })
}

function noteActiveAgentToolStreamEnd(endpointKey: string): void {
  const existing = activeAgentToolStreams.get(endpointKey)
  if (!existing) return
  existing.count -= 1
  if (existing.count > 0) return
  activeAgentToolStreams.delete(endpointKey)
  for (const resolve of existing.waiters) {
    resolve()
  }
  existing.waiters.clear()
}

export async function waitForActiveAgentToolStreamEnd(
  baseUrl: string,
  options: {
    readonly maxWaitMs?: number | undefined
    readonly signal?: AbortSignal | undefined
  } = {}
): Promise<void> {
  const key = normalizePsionicProbeCacheKey(baseUrl)
  const bucket = activeAgentToolStreams.get(key)
  if (!bucket || bucket.count <= 0 || options.signal?.aborted) {
    return
  }
  const maxWaitMs = Math.max(50, Math.min(5_000, Math.floor(options.maxWaitMs ?? 2_500)))
  const waitAbort = new AbortController()
  const onDone = (): void => {
    if (!waitAbort.signal.aborted) waitAbort.abort()
  }
  bucket.waiters.add(onDone)
  options.signal?.addEventListener("abort", onDone, { once: true })
  try {
    await delayTimerMs(maxWaitMs, undefined, { signal: waitAbort.signal })
  } catch {
    // Aborted early when active stream ended or caller signal fired
  } finally {
    bucket.waiters.delete(onDone)
    options.signal?.removeEventListener("abort", onDone)
  }
}

export function isPsionicPrefixWarmed(
  baseUrl: string,
  model: string,
  systemPrompt: string,
  wireTools: ReadonlyArray<ToolWireDefinition>,
  strictOptions?: ResolveStrictToolsOptions | undefined
): boolean {
  const key = buildPsionicPrewarmKey(baseUrl, model, systemPrompt, wireTools, strictOptions)
  const expiresAt = completedPrewarmTtl.get(key)
  if (expiresAt === undefined) return false
  if (Date.now() < expiresAt) return true
  completedPrewarmTtl.delete(key)
  return false
}

export function clearPsionicPrefixSeedCacheForTests(): void {
  completedPrewarmTtl.clear()
  endpointServerInfoSummaryCache.clear()
  endpointServerInfoNegativeCache.clear()
  clearResponsesServerInfoCache()
  strictToolsRejectedEndpoints.clear()
  responsesStoreRejectedEndpoints.clear()
  responsesChainStateCache.clear()
  cachedPreferenceStrictTools = undefined
}

export function supportsMaxNewTokensZeroPrefixSeed(
  endpoint: ChatEndpoint,
  catalog?: ReadonlyArray<AvailableModelOption>
): boolean | "unknown" {
  if (endpoint.protocol === "anthropic") return false
  if (isForbiddenCloudEndpointUrl(endpoint.baseUrl)) return false
  const localProbed: PsionicServerInfo | undefined = getCachedPsionicServerInfo(
    endpoint.baseUrl
  )?.info
  if (localProbed?.capabilities?.max_new_tokens_zero !== undefined) {
    return localProbed.capabilities.max_new_tokens_zero
  }
  const cacheKey = normalizePsionicProbeCacheKey(endpoint.baseUrl)
  const directSummary = endpointServerInfoSummaryCache.get(cacheKey)
  const summary = directSummary ?? (localProbed ? extractServerInfoSummary(localProbed) : undefined)
  if (summary?.capabilities?.maxNewTokensZero !== undefined) {
    return summary.capabilities.maxNewTokensZero
  }
  if (catalog) {
    const matched = catalog.find(
      (c) =>
        normalizePsionicProbeCacheKey(c.baseUrl) === cacheKey &&
        (c.id === endpoint.model || (c.aliases?.includes(endpoint.model) ?? false))
    )
    if (matched?.capabilities?.maxNewTokensZero !== undefined) {
      return matched.capabilities.maxNewTokensZero
    }
  }
  if (
    isStrictLoopbackUrl(endpoint.baseUrl) &&
    (isLocalPsionicQwen4Endpoint(endpoint) ||
      isLocalPsionicNemochonkEndpoint(endpoint) ||
      isLocalPsionicGlimmerEndpoint(endpoint) ||
      isSupportedLocalPq4aModel(endpoint.model) ||
      isSupportedLocalMuseGlimmerModel(endpoint.model) ||
      endpoint.model.trim().toLowerCase() === "openagents/pq4a")
  ) {
    return true
  }
  if (directSummary !== undefined || hasNegativeEndpointServerInfoCache(endpoint.baseUrl)) {
    return false
  }
  return "unknown"
}

export interface SeedPsionicPrefixOptions {
  readonly systemPrompt: string
  readonly tools?: ReadonlyArray<ToolWireDefinition> | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly sessionId?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly strictTools?: boolean | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly homeDir?: string | undefined
  readonly signal?: AbortSignal | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface SeedPsionicPrefixResult {
  readonly ok: boolean
  readonly skipped: boolean
  readonly elapsedMs: number
  readonly usage?: ChatUsage | undefined
  readonly error?: string | undefined
}

/**
 * Issue a single bounded `max_tokens: 0` (`max_new_tokens: 0` / `max_output_tokens: 0`)
 * prefill seed request with the shared static system prompt + canonical serialized
 * tool surface (`serializeOpenAiWireTools` / `serializeResponsesTools`) so parallel
 * subagents hit warm L1 KV immediately (`#14825`).
 */
export async function seedPsionicPromptPrefix(
  endpoint: ChatEndpoint,
  options: SeedPsionicPrefixOptions
): Promise<SeedPsionicPrefixResult> {
  const tools = options.tools ?? []
  const strictOpts: ResolveStrictToolsOptions = {
    strictTools: options.strictTools,
    env: options.env,
    homeDir: options.homeDir
  }
  const normalizedSystem = stripSystemPromptDynamicBoundary(options.systemPrompt)
  if (normalizedSystem.trim().length === 0 && tools.length === 0) {
    return { ok: true, skipped: true, elapsedMs: 0 }
  }
  if (isPsionicPrefixWarmed(endpoint.baseUrl, endpoint.model, normalizedSystem, tools, strictOpts)) {
    return { ok: true, skipped: true, elapsedMs: 0 }
  }
  assertLocalPsionicEndpointUrl(endpoint.baseUrl, { context: "subagent prefix seed" })
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = Math.max(200, Math.min(30_000, Math.floor(options.timeoutMs ?? 10_000)))
  const spec = buildProviderRequestSpec(
    endpoint,
    [{ role: "system", content: options.systemPrompt }],
    tools,
    undefined,
    options.reasoningEffort,
    undefined,
    false,
    options.sessionId,
    undefined,
    0,
    strictOpts
  )

  const controller = new AbortController()
  const onAbort = (): void => controller.abort()
  if (options.signal) {
    if (options.signal.aborted) {
      return { ok: false, skipped: true, elapsedMs: 0, error: "aborted" }
    }
    options.signal.addEventListener("abort", onAbort, { once: true })
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const startedAt = performance.now()
  try {
    const res = await fetchImpl(spec.url, {
      method: "POST",
      headers: spec.headers,
      body: spec.body,
      signal: controller.signal
    })
    const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt))
    if (!res.ok) {
      const errText = await res.text().catch(() => "")
      return {
        ok: false,
        skipped: false,
        elapsedMs,
        error: `HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ""}`
      }
    }
    const contentType = res.headers.get("content-type")?.toLowerCase() ?? ""
    let usage: ChatUsage | undefined
    if (contentType.includes("text/event-stream")) {
      const rawSse = await res.text().catch(() => "")
      const sm =
        endpoint.protocol === "openai-responses" ? createResponsesSseStateMachine() : undefined
      for (const line of rawSse.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed.startsWith("data:")) continue
        const data = trimmed.slice(5).trim()
        const chunk = sm ? sm.push(data) : parseSseDataPayload(endpoint.protocol, data)
        if (chunk?.usage) usage = chunk.usage
      }
    } else {
      const rawJson = await res.json().catch(() => undefined)
      if (rawJson !== undefined) {
        const parsed = parseNonStreamingCompletionResponse(
          endpoint.protocol,
          rawJson,
          endpoint.model,
          elapsedMs,
          tools
        )
        usage = parsed?.usage
      }
    }
    if (usage) {
      recordProviderCacheTelemetry({
        sessionId: options.sessionId,
        baseUrl: endpoint.baseUrl,
        usage
      })
    }
    markPsionicPrefixWarmed(endpoint.baseUrl, endpoint.model, normalizedSystem, tools, strictOpts)
    return {
      ok: true,
      skipped: false,
      elapsedMs,
      ...(usage !== undefined ? { usage } : {})
    }
  } catch (err) {
    if (err instanceof CloudEndpointBlockedError) throw err
    return {
      ok: false,
      skipped: false,
      elapsedMs: Math.max(1, Math.round(performance.now() - startedAt)),
      error: err instanceof Error ? err.message : String(err)
    }
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener("abort", onAbort)
  }
}

export async function prewarmPsionicQwen4Prefix(
  endpoint: ChatEndpoint,
  systemPrompt: string,
  tools: ReadonlyArray<ToolWireDefinition>,
  fetchImpl: typeof fetch = fetch,
  debounceMs: number = PREWARM_DEBOUNCE_MS,
  strictOptions?: ResolveStrictToolsOptions | undefined
): Promise<void> {
  if (!isLocalPsionicQwen4Endpoint(endpoint) && !isLocalPsionicGlimmerEndpoint(endpoint)) return
  const isLocalGlimmer = isLocalPsionicGlimmerEndpoint(endpoint)
  const rawEffort = strictOptions?.reasoningEffort
  const prewarmEffort = isLocalGlimmer
    ? rawEffort === undefined || rawEffort === "auto"
      ? "medium"
      : rawEffort === "off"
        ? "low"
        : rawEffort
    : "medium"
  let url: string
  try {
    url = resolvePsionicQwen4PrefixPrewarmUrl(endpoint.baseUrl)
  } catch {
    return
  }
  const effectiveStrictOpts: ResolveStrictToolsOptions | undefined =
    strictOptions ??
    (endpoint.strictTools !== undefined ? { strictTools: endpoint.strictTools } : undefined)
  const normalizedSystemPrompt = stripSystemPromptDynamicBoundary(systemPrompt)
  if (normalizedSystemPrompt.trim().length === 0 && tools.length === 0) return
  const baseKey = normalizeBaseUrl(endpoint.baseUrl)
  const key = buildPsionicPrewarmKey(
    endpoint.baseUrl,
    endpoint.model,
    normalizedSystemPrompt,
    tools,
    effectiveStrictOpts
  )
  const now = Date.now()
  const expiresAt = completedPrewarmTtl.get(key)
  if (expiresAt !== undefined) {
    if (now < expiresAt) return
    completedPrewarmTtl.delete(key)
  }
  for (const [k, exp] of completedPrewarmTtl) {
    if (now >= exp) completedPrewarmTtl.delete(k)
  }
  const existingInFlight = inFlightPrewarms.get(baseKey)
  if (existingInFlight?.key === key) {
    return existingInFlight.promise
  }

  const existing = prewarmTimers.get(baseKey)
  if (existing !== undefined) {
    prewarmTimers.delete(baseKey)
    existing.cancel()
  }
  if (debounceMs > 0) {
    const debounceAbort = new AbortController()
    const entry: PendingPrewarmDebounce = {
      cancel: () => {
        if (!debounceAbort.signal.aborted) debounceAbort.abort()
      }
    }
    prewarmTimers.set(baseKey, entry)
    let cancelled = false
    try {
      await delayTimerMs(debounceMs, undefined, { signal: debounceAbort.signal })
    } catch {
      cancelled = true
    } finally {
      if (prewarmTimers.get(baseKey) === entry) {
        prewarmTimers.delete(baseKey)
      }
    }
    if (cancelled) return
  }

  const postDebounceInFlight = inFlightPrewarms.get(baseKey)
  if (postDebounceInFlight?.key === key) {
    return postDebounceInFlight.promise
  }
  const freshExpiresAt = completedPrewarmTtl.get(key)
  if (freshExpiresAt !== undefined && Date.now() < freshExpiresAt) {
    return
  }

  const strictTools = supportsStrictToolsEndpoint(endpoint, effectiveStrictOpts)
  const wireTools = serializeOpenAiWireTools(tools, { strictTools })
  const wireToolsJson = JSON.stringify(wireTools)
  const approxTokens = Math.max(
    256,
    Math.round((normalizedSystemPrompt.length + wireToolsJson.length) / 3.6)
  )
  const expectedDurationMs = isLocalGlimmer
    ? Math.max(4_500, Math.round((approxTokens / 820) * 1_000))
    : Math.max(1_500, Math.round((approxTokens / 3_500) * 1_000))
  const controller = new AbortController()
  prewarmControllers.set(baseKey, controller)
  const timeoutMs = isLocalGlimmer ? 45_000 : 15_000
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  const startedAtMs = Date.now()
  const snapshot: ActivePsionicPrewarmSnapshot = {
    baseUrl: baseKey,
    key,
    model: endpoint.model,
    startedAtMs,
    approxTokens,
    expectedDurationMs
  }
  let runPromise: Promise<void> | undefined
  runPromise = (async () => {
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: endpoint.model,
          system_only: isLocalGlimmer,
          reasoning_effort: prewarmEffort,
          messages:
            normalizedSystemPrompt.trim().length > 0
              ? [{ role: "system", content: normalizedSystemPrompt }]
              : [],
          ...(wireTools.length > 0 ? { tools: wireTools } : {})
        }),
        signal: controller.signal
      })
      if (res.ok) {
        markPsionicPrefixWarmed(
          endpoint.baseUrl,
          endpoint.model,
          normalizedSystemPrompt,
          tools,
          effectiveStrictOpts
        )
      }
    } catch {
      // Best-effort prewarm only.
    } finally {
      clearTimeout(timer)
      if (prewarmControllers.get(baseKey) === controller) prewarmControllers.delete(baseKey)
      if (runPromise !== undefined && inFlightPrewarms.get(baseKey)?.promise === runPromise) {
        inFlightPrewarms.delete(baseKey)
        notifyPrewarmStateListeners(baseKey, undefined)
      }
    }
  })()
  inFlightPrewarms.set(baseKey, { ...snapshot, promise: runPromise })
  notifyPrewarmStateListeners(baseKey, snapshot)
  await runPromise
}
