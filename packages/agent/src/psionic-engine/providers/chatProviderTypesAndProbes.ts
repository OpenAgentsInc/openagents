import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { normalizeThoughtSignatureModelId } from "@openagentsinc/shared/vertex-thoughts.ts"
import { isStrictLoopbackUrl } from "../../protocol/loopback.ts"
import * as ModelRetry from "../../providers/modelRetry.ts"
import { repairPartialJson, repairPartialJsonObject } from "../../providers/partialJson.ts"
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
} from "../../providers/qwen4XmlToolCalls.ts"
import {
  stripImagesOutsideActiveWindow,
  summarizeStrippedImageAttachments
} from "../compaction/sharedHelpers.ts"
import {
  EngineCapabilityProvenanceItem,
  EngineProvenance,
  PsionicWireHarnessAction,
  PsionicWireHarnessTier,
  SubagentProgressPayload,
  SubagentProgressPhase,
  ToolCallId,
  TurnExecutionStrategy,
  TurnId,
  isZeratulStrategyModelId
} from "../contracts.ts"
import {
  CachedTokensDetails,
  PSIONIC_WIRE_HEADER,
  PSIONIC_WIRE_V2,
  PsionicWireDecoderFrame,
  ResponsesToolKind,
  StructuralTagSpecSchema,
  StructuralTagStructureSchema,
  buildResponsesRequestBody,
  clearResponsesServerInfoCache,
  createResponsesSseStateMachine,
  extractCustomToolInput,
  extractServerInfoSummary,
  extractUsageWithCacheTelemetry,
  getCachedResponsesServerInfoSummary,
  isPsionicWireV2Header,
  isResponsesPreviousNotFoundError,
  isStrictCompatibleJsonSchema,
  isStrictEligibleToolDefinition,
  isValidStructuralTagSpec,
  parsePsionicWireDecoderLine,
  parseResponsesNonStreamingPayload,
  parseResponsesSsePayload,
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
} from "../responses/index.ts"
import {
  LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER,
  type ProviderRuntimeAdapter
} from "./providerRuntimeService.ts"

export {
  CachedTokensDetails,
  ModelRetry,
  PSIONIC_WIRE_HEADER,
  PSIONIC_WIRE_V2,
  PsionicWireDecoderFrame,
  ResponsesToolKind,
  StructuralTagSpecSchema,
  StructuralTagStructureSchema,
  SubagentProgressPayload,
  SubagentProgressPhase,
  buildResponsesRequestBody,
  clearResponsesServerInfoCache,
  coerceQwen4XmlParameterValue,
  createQwen4XmlToolCallStreamNormalizer,
  createResponsesSseStateMachine,
  extractCustomToolInput,
  extractQwen4ToolParamTypes,
  extractServerInfoSummary,
  extractUsageWithCacheTelemetry,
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
  repairPartialJson,
  repairPartialJsonObject,
  serializeResponsesInput,
  serializeResponsesTools,
  shouldEmitToolStrictFlag,
  stripImagesOutsideActiveWindow,
  summarizeStrippedImageAttachments,
  wrapCustomToolInputAsArgumentsJson,
  wrapPsionicQwen4ResponseForToolCalls,
  type ParseQwen4XmlToolCallsResult,
  type ParsedQwen4XmlToolCall,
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

export function isLocalPsionicQwen4Endpoint(endpoint: {
  readonly provider: string
  readonly model?: string | undefined
}): boolean {
  if (endpoint.provider === "psionic-pq4a" || endpoint.provider === "psionic-qwen4") {
    return true
  }
  if (endpoint.provider === "psionic-local") {
    return (
      endpoint.model === undefined ||
      isZeratulStrategyModelId(endpoint.model) ||
      PQ4A_ALLOWED_LOCAL_MODEL_IDS.has(endpoint.model.trim().toLowerCase())
    )
  }
  return isZeratulStrategyModelId(endpoint.model)
}

export function isLocalPsionicNemochonkEndpoint(endpoint: { readonly provider: string }): boolean {
  return endpoint.provider === "psionic-nemochonk"
}

export function isLocalPsionicGlimmerEndpoint(endpoint: { readonly provider: string }): boolean {
  return endpoint.provider === "psionic-glimmer"
}

export function isLocalPsionicMetalEndpoint(endpoint: {
  readonly provider: string
  readonly model?: string | undefined
}): boolean {
  return (
    isLocalPsionicQwen4Endpoint(endpoint) ||
    isLocalPsionicNemochonkEndpoint(endpoint) ||
    isLocalPsionicGlimmerEndpoint(endpoint)
  )
}

export function resolveLocalEndpointSlotLimit(endpoint: {
  readonly provider: string
  readonly model?: string | undefined
  readonly maxSlots?: number | undefined
}): number | undefined {
  if (!isLocalPsionicMetalEndpoint(endpoint)) return undefined
  return endpoint.maxSlots !== undefined &&
    Number.isFinite(endpoint.maxSlots) &&
    endpoint.maxSlots >= 1
    ? Math.floor(endpoint.maxSlots)
    : 1
}

export function isSingleSlotLocalEndpoint(endpoint: {
  readonly provider: string
  readonly model?: string | undefined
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
  "Use workspace tools (`read`, `list`, `glob`, `grep`, `env_info`, `write`, `edit`, `bash`, `agent`) directly to inspect files, search code, edit/create files, and run shell/git commands instead of guessing or claiming lack of tools.",
  "Apply requested edits directly with `edit`/`write` after reading target files (`oldString` must match exact content); never stop with proposed edits or ask confirmation to proceed. Obey `<workspace_instructions>` (`AGENTS.md`/`CLAUDE.md`) as standing orders, including commit/push with required trailers when instructed (unless asked for local-only).",
  "Batch independent read-only calls and small surgical `edit` calls in parallel, but for large files (~200+ lines) or multi-section documents, write one file per turn rather than batching several large `write` payloads.",
  'Delegate focused research (`subagent_type: "explore"`), planning (`"plan"`), or implementation (`"general"`) via `agent`; independent `agent` calls run in parallel.',
  "Before assuming Git recovery, verify `git rev-parse --is-inside-work-tree` exits 0 and the file is clean in `HEAD`. Preserve baseline files when rebuilding outputs for comparison.",
  GIT_SAFETY_AND_REVERSIBILITY_RULES,
  "State exact Active model, provider, and mode from runtime context (or `env_info`) when asked. Answer with concise markdown and code blocks.",
  "Report harness problems at https://github.com/OpenAgentsInc/openagents/issues with Psionic Code version, repro steps, and error output.",
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY
].join("\n")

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

export function formatImageAttachmentMetadata(img: {
  readonly label?: string | undefined
  readonly sourcePath?: string | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
}): string | undefined {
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
  executionStrategy: Schema.optionalKey(TurnExecutionStrategy),
  apiKey: Schema.optionalKey(Schema.String),
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  sessionHeader: Schema.optionalKey(Schema.String),
  contextLimit: Schema.optionalKey(Schema.Number),
  maxSlots: Schema.optionalKey(Schema.Number),
  strictTools: Schema.optionalKey(Schema.Boolean),
  supportsVision: Schema.optionalKey(Schema.Boolean)
})
export type ChatEndpoint = typeof ChatEndpoint.Type

export function shouldNegotiatePsionicWireV2(
  endpoint: Pick<ChatEndpoint, "provider" | "protocol" | "baseUrl">,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): boolean {
  if (endpoint.protocol === "anthropic") return false
  const providerLower = endpoint.provider.trim().toLowerCase()
  if (NON_PSIONIC_THIRD_PARTY_PROVIDERS.has(providerLower)) return false
  if (
    providerLower === "psionic" ||
    providerLower.startsWith("psionic-") ||
    providerLower === "openagents" ||
    runtimeAdapter.cloud.isApprovedOpenAgentsPsionicCloudUrl(endpoint.baseUrl)
  ) {
    return true
  }
  return isStrictLoopbackUrl(endpoint.baseUrl)
}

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
    progressPercent: Schema.optional(Schema.Number),
    subagent: Schema.optional(SubagentProgressPayload)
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
    truncated: Schema.optionalKey(Schema.Boolean),
    capabilityProvenance: Schema.optionalKey(Schema.Array(EngineCapabilityProvenanceItem))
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

export interface ResolveEndpointOptions {
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly wireApi?: "chat" | "responses" | undefined
  readonly model?: string | undefined
  readonly executionStrategy?: TurnExecutionStrategy | undefined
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

export function isSupportedLocalZeratulModel(modelId: string): boolean {
  return isZeratulStrategyModelId(modelId)
}

export function isSupportedLocalPq4aModel(modelId: string): boolean {
  return PQ4A_ALLOWED_LOCAL_MODEL_IDS.has(modelId.trim().toLowerCase())
}

export function isSupportedLocalMistral5NanoModel(modelId: string): boolean {
  return MISTRAL_5_NANO_ALLOWED_LOCAL_MODEL_IDS.has(modelId.trim().toLowerCase())
}

export function isSupportedLocalMuseGlimmerModel(modelId: string): boolean {
  return MUSE_GLIMMER_ALLOWED_LOCAL_MODEL_IDS.has(modelId.trim().toLowerCase())
}

export function isSupportedLocalModel(modelId: string): boolean {
  return (
    isSupportedLocalZeratulModel(modelId) ||
    isSupportedLocalPq4aModel(modelId) ||
    isSupportedLocalMistral5NanoModel(modelId) ||
    isSupportedLocalMuseGlimmerModel(modelId)
  )
}

export function resolveCanonicalLocalPsionicEndpoint(modelId: string): ChatEndpoint | undefined {
  if (isSupportedLocalZeratulModel(modelId)) {
    return {
      provider: "psionic-local",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "psionic/zeratul",
      executionStrategy: "zeratul-crafted"
    }
  }
  if (isSupportedLocalPq4aModel(modelId)) {
    return {
      provider: "psionic-pq4a",
      protocol: "openai",
      baseUrl: "http://127.0.0.1:8093/v1",
      model: "local/pq4a",
      executionStrategy: "kv-append"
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
    modelLower === "psionic/zeratul" ||
    providerLower === "psionic-local" ||
    providerLower === "psionic-pq4a" ||
    providerLower === "psionic-nemochonk" ||
    providerLower === "psionic-glimmer"
  )
}

export function assertEndpointRoutingConsistency(endpoint: ChatEndpoint): void {
  if (isLocalOnlyModelEndpoint(endpoint) && !isStrictLoopbackUrl(endpoint.baseUrl)) {
    throw new ChatProviderError({
      message:
        `Refusing to route local model '${endpoint.model}' (provider='${endpoint.provider}') ` +
        `to non-loopback URL '${endpoint.baseUrl}'. Switch to a local loopback endpoint (e.g. http://127.0.0.1:8096/v1) or select a cloud model.`
    })
  }
}

export const FLAGSHIP_PSIONIC_PROBES: ReadonlyArray<{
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
    aliases: [
      "local/pq4a",
      "pq4a",
      "pq4a-local",
      "local/psionic-pq4a",
      "local/psionic-qwen4-abliterated",
      "qwen4-35b-a3b"
    ]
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
export const OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID = "openagents/pq4a-confidential" as const
export const OPENAGENTS_PQ4A_MODEL_ID = "openagents/pq4a" as const

export const OPENAGENTS_PQ4A_CONFIDENTIAL_ALIASES: ReadonlyArray<string> = [
  "pq4a-confidential",
  "confidential/pq4a",
  "confidential/psionic-qwen4",
  "confidential/psionic-qwen4-35b-a3b",
  "pq4a-tee",
  "qwen4-35b-a3b-tee",
  "psionic/qwen4-tee"
]

export function isCloudPq4aModelId(modelId: string | undefined | null): boolean {
  if (!modelId) return false
  const lower = modelId.trim().toLowerCase()
  if (lower.length === 0 || lower.startsWith("local/")) return false
  return (
    lower === OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID ||
    lower === OPENAGENTS_PQ4A_MODEL_ID ||
    lower === "openagents/psionic-qwen4" ||
    lower === "psionic-qwen4" ||
    OPENAGENTS_PQ4A_CONFIDENTIAL_ALIASES.includes(lower)
  )
}

export interface OpenAgentsCoreCloudModel {
  readonly id: string
  readonly label: string
  readonly aliases: ReadonlyArray<string>
}

const KNOWN_CLOUD_MODEL_LOOKUP: ReadonlyArray<OpenAgentsCoreCloudModel> = [
  {
    id: OPENAGENTS_HELIUM_MODEL_ID,
    label: "Gemini Helium",
    aliases: ["helium", "gemini-helium", "openagents/helium"]
  },
  {
    id: OPENAGENTS_NEON_MODEL_ID,
    label: "Gemini 4 Neon",
    aliases: ["neon", "gemini-4-neon", "gemini-neon", "openagents/neon"]
  },
  {
    id: OPENAGENTS_CARBON_MODEL_ID,
    label: "Gemini 4 Carbon",
    aliases: ["carbon", "gemini-4-carbon", "gemini-carbon", "openagents/carbon"]
  },
  {
    id: OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
    label: "Confidential PQ4A (TEE)",
    aliases: OPENAGENTS_PQ4A_CONFIDENTIAL_ALIASES
  },
  {
    id: OPENAGENTS_PQ4A_MODEL_ID,
    label: "PQ4A (TPU & Swarm)",
    aliases: ["openagents/psionic-qwen4", "psionic-qwen4"]
  },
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

export const normalizeBaseUrl = (raw: string): string => raw.trim().replace(/\/+$/, "")

export const ensureV1BaseUrl = (raw: string): string => {
  const clean = normalizeBaseUrl(raw)
  return clean.endsWith("/v1") ? clean : `${clean}/v1`
}

export const readEnv = (
  env: Readonly<Record<string, string | undefined>>,
  name: string
): string | undefined => {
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
const OpenAiModelsPayload = Schema.Struct({
  data: Schema.optionalKey(Schema.Array(OpenAiModelItemSchema))
})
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
export const OpenAiSsePayload = Schema.Struct({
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
export const decodeUnknownJsonString = Schema.decodeUnknownOption(UnknownJsonFromString)
const JsonRecordFromString = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
export const decodeJsonRecordString = Schema.decodeUnknownOption(JsonRecordFromString)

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
        ep.endsWith("/chat/completions") || ep.endsWith("/responses") || ep.endsWith("/messages")
    )
    if (!supportsChat) return false
  }
  return true
}

export interface ProbedModelRecord {
  readonly id: string
  readonly label: string
  readonly aliases: ReadonlyArray<string>
  readonly contextLimit?: number | undefined
}

export async function probeOpenAiModels(
  baseUrl: string,
  apiKey: string | undefined,
  fetchImpl: typeof fetch,
  timeoutMs = 1500,
  extraHeaders?: Readonly<Record<string, string>> | undefined,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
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
    runtimeAdapter.assertLocalPsionicEndpointUrl(modelsUrl, {
      context: "model discovery",
      enforceLocalOnly: !runtimeAdapter.cloud.cloudEnabled
    })
    const response = await fetchImpl(modelsUrl, {
      method: "GET",
      headers,
      signal: controller.signal
    })
    if (!response.ok) return []
    const decoded = Schema.decodeUnknownOption(OpenAiModelsPayload)(await response.json())
    if (Option.isNone(decoded) || !decoded.value.data) return []
    const isOpenCodeGateway = runtimeAdapter.cloud.isOpenCodeInferenceUrl(normalizedUrl)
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
    if (runtimeAdapter.isCloudEndpointBlockedError(err)) throw err
    return []
  } finally {
    clearTimeout(timer)
  }
}

const MAX_ENDPOINT_SUMMARY_CACHE = 64
const POSITIVE_ENDPOINT_SERVER_INFO_TTL_MS = 5 * 60_000
const NEGATIVE_ENDPOINT_SERVER_INFO_TTL_MS = 60_000
export const endpointServerInfoSummaryCache = new Map<string, ProbedServerInfoSummary>()
export const endpointServerInfoNegativeCache = new Map<string, number>()

interface PersistedEndpointCachePositive {
  readonly kind: "positive"
  readonly expiresAtMs: number
  readonly summary: ProbedServerInfoSummary
}

interface PersistedEndpointCacheNegative {
  readonly kind: "negative"
  readonly expiresAtMs: number
}

type PersistedEndpointCacheEntry =
  | PersistedEndpointCachePositive
  | PersistedEndpointCacheNegative

interface PersistedEndpointCacheFile {
  readonly version: 1
  readonly entries: Record<string, PersistedEndpointCacheEntry>
}

function shouldUseDiskEndpointCache(isDefaultFetch: boolean): boolean {
  if (process.env["PSIONIC_ENDPOINT_CACHE_FILE"]?.trim()) return true
  if (process.env["VITEST"]) return false
  return isDefaultFetch
}

export function resolveEndpointCapabilityCachePath(): string {
  const explicit = process.env["PSIONIC_ENDPOINT_CACHE_FILE"]?.trim()
  if (explicit && explicit.length > 0) return explicit
  const configDir = process.env["PSIONIC_CONFIG_DIR"]?.trim()
  if (configDir && configDir.length > 0) {
    return path.join(configDir, "endpoint-capabilities-cache.json")
  }
  return path.join(os.homedir(), ".openagents", "psionic-code", "endpoint-capabilities-cache.json")
}

function readDiskEndpointCacheEntries(): Record<string, PersistedEndpointCacheEntry> {
  try {
    const filePath = resolveEndpointCapabilityCachePath()
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed = JSON.parse(raw) as Partial<PersistedEndpointCacheFile>
    if (
      parsed &&
      parsed.version === 1 &&
      parsed.entries &&
      typeof parsed.entries === "object" &&
      !Array.isArray(parsed.entries)
    ) {
      return parsed.entries
    }
  } catch {
    // Missing or unreadable cache file — treat as cold miss
  }
  return {}
}

function writeDiskEndpointCacheEntry(key: string, entry: PersistedEndpointCacheEntry): void {
  try {
    const filePath = resolveEndpointCapabilityCachePath()
    const now = Date.now()
    const existing = readDiskEndpointCacheEntries()
    const pruned: Record<string, PersistedEndpointCacheEntry> = {}
    const keptKeys: Array<string> = []
    for (const [k, v] of Object.entries(existing)) {
      if (k === key) continue
      if (v && typeof v.expiresAtMs === "number" && v.expiresAtMs > now) {
        keptKeys.push(k)
      }
    }
    const maxKept = Math.max(0, MAX_ENDPOINT_SUMMARY_CACHE - 1)
    for (const k of keptKeys.slice(-maxKept)) {
      pruned[k] = existing[k]!
    }
    pruned[key] = entry
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
    const tmpPath = `${filePath}.tmp.${process.pid}.${now}`
    const payload: PersistedEndpointCacheFile = { version: 1, entries: pruned }
    fs.writeFileSync(tmpPath, `${JSON.stringify(payload)}\n`, { mode: 0o600 })
    fs.chmodSync(tmpPath, 0o600)
    fs.renameSync(tmpPath, filePath)
  } catch {
    // Best-effort persistence only; never fail inference on cache I/O
  }
}

function readDiskEndpointCacheForKey(key: string): PersistedEndpointCacheEntry | undefined {
  const entries = readDiskEndpointCacheEntries()
  const entry = entries[key]
  if (!entry || typeof entry.expiresAtMs !== "number" || Date.now() >= entry.expiresAtMs) {
    return undefined
  }
  return entry
}

function cacheEndpointServerInfoSummary(
  baseUrl: string,
  summary: ProbedServerInfoSummary,
  runtimeAdapter: ProviderRuntimeAdapter,
  persistToDisk = false
): void {
  const key = runtimeAdapter.normalizePsionicProbeCacheKey(baseUrl)
  endpointServerInfoNegativeCache.delete(key)
  if (endpointServerInfoSummaryCache.has(key)) endpointServerInfoSummaryCache.delete(key)
  endpointServerInfoSummaryCache.set(key, summary)
  while (endpointServerInfoSummaryCache.size > MAX_ENDPOINT_SUMMARY_CACHE) {
    const oldest = endpointServerInfoSummaryCache.keys().next().value
    if (oldest === undefined) break
    endpointServerInfoSummaryCache.delete(oldest)
  }
  if (persistToDisk) {
    writeDiskEndpointCacheEntry(key, {
      kind: "positive",
      expiresAtMs: Date.now() + POSITIVE_ENDPOINT_SERVER_INFO_TTL_MS,
      summary
    })
  }
}

function cacheNegativeEndpointServerInfo(
  baseUrl: string,
  runtimeAdapter: ProviderRuntimeAdapter,
  persistToDisk = false
): void {
  const key = runtimeAdapter.normalizePsionicProbeCacheKey(baseUrl)
  if (
    endpointServerInfoSummaryCache.has(key) ||
    runtimeAdapter.getCachedPsionicServerInfo(baseUrl) !== undefined
  ) {
    return
  }
  const expiresAtMs = Date.now() + NEGATIVE_ENDPOINT_SERVER_INFO_TTL_MS
  if (endpointServerInfoNegativeCache.has(key)) endpointServerInfoNegativeCache.delete(key)
  endpointServerInfoNegativeCache.set(key, expiresAtMs)
  while (endpointServerInfoNegativeCache.size > MAX_ENDPOINT_SUMMARY_CACHE) {
    const oldest = endpointServerInfoNegativeCache.keys().next().value
    if (oldest === undefined) break
    endpointServerInfoNegativeCache.delete(oldest)
  }
  if (persistToDisk) {
    writeDiskEndpointCacheEntry(key, {
      kind: "negative",
      expiresAtMs
    })
  }
}

export function hasNegativeEndpointServerInfoCache(
  baseUrl: string,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): boolean {
  const key = runtimeAdapter.normalizePsionicProbeCacheKey(baseUrl)
  if (
    endpointServerInfoSummaryCache.has(key) ||
    runtimeAdapter.getCachedPsionicServerInfo(baseUrl) !== undefined
  ) {
    endpointServerInfoNegativeCache.delete(key)
    return false
  }
  const expiresAt = endpointServerInfoNegativeCache.get(key)
  if (expiresAt === undefined) return false
  if (Date.now() < expiresAt) return true
  endpointServerInfoNegativeCache.delete(key)
  return false
}

export function getCachedEndpointServerInfo(
  baseUrl: string,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): ProbedServerInfoSummary | undefined {
  const key = runtimeAdapter.normalizePsionicProbeCacheKey(baseUrl)
  const direct = endpointServerInfoSummaryCache.get(key)
  if (direct) return direct
  const responsesCached = getCachedResponsesServerInfoSummary(baseUrl)
  if (responsesCached) return responsesCached
  const localCached = runtimeAdapter.getCachedPsionicServerInfo(baseUrl)
  return localCached ? extractServerInfoSummary(localCached.info) : undefined
}

export async function probeEndpointServerInfo(
  baseUrl: string,
  apiKey: string | undefined,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 1000,
  extraHeaders?: Readonly<Record<string, string>> | undefined,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): Promise<ProbedServerInfoSummary | undefined> {
  const enforceLocalOnly = !runtimeAdapter.cloud.cloudEnabled
  const trimmedBaseUrl = baseUrl.trim()
  if (trimmedBaseUrl.length === 0) return undefined
  runtimeAdapter.assertLocalPsionicEndpointUrl(trimmedBaseUrl, {
    context: "Psionic endpoint server_info probe",
    enforceLocalOnly
  })
  const useDiskCache = shouldUseDiskEndpointCache(fetchImpl === fetch)
  if (runtimeAdapter.isForbiddenCloudEndpointUrl(trimmedBaseUrl)) {
    if (enforceLocalOnly) {
      throw runtimeAdapter.makeBlockedEndpointError(trimmedBaseUrl, "forbidden-cloud-host")
    }
    cacheNegativeEndpointServerInfo(trimmedBaseUrl, runtimeAdapter, useDiskCache)
    return undefined
  }
  const existingPositive = getCachedEndpointServerInfo(trimmedBaseUrl, runtimeAdapter)
  if (existingPositive) {
    return existingPositive
  }
  if (hasNegativeEndpointServerInfoCache(trimmedBaseUrl, runtimeAdapter)) {
    return undefined
  }
  if (useDiskCache) {
    const key = runtimeAdapter.normalizePsionicProbeCacheKey(trimmedBaseUrl)
    const diskHit = readDiskEndpointCacheForKey(key)
    if (diskHit?.kind === "positive") {
      cacheEndpointServerInfoSummary(trimmedBaseUrl, diskHit.summary, runtimeAdapter, false)
      return diskHit.summary
    }
    if (diskHit?.kind === "negative") {
      endpointServerInfoNegativeCache.set(key, diskHit.expiresAtMs)
      return undefined
    }
  }
  let rawProbedJson: unknown
  const teeFetch: typeof fetch = async (input, init) => {
    const res = await fetchImpl(input, init)
    if (res.ok && rawProbedJson === undefined) {
      try {
        rawProbedJson = await res.clone().json()
      } catch {
        // Ignore non-JSON body during tee capture.
      }
    }
    return res
  }
  const typedLocal = await runtimeAdapter.probePsionicServerInfo(trimmedBaseUrl, {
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
      cacheEndpointServerInfoSummary(trimmedBaseUrl, summary, runtimeAdapter, useDiskCache)
      return summary
    }
  }
  const summary = await runtimeAdapter.probeServerInfoEndpoints(trimmedBaseUrl, {
    apiKey,
    extraHeaders,
    fetchImpl,
    timeoutMs,
    enforceLocalOnly
  })
  if (summary) {
    cacheEndpointServerInfoSummary(trimmedBaseUrl, summary, runtimeAdapter, useDiskCache)
    return summary
  }
  if (!typedLocal || typedLocal.source === "health") {
    cacheNegativeEndpointServerInfo(trimmedBaseUrl, runtimeAdapter, useDiskCache)
  }
  return undefined
}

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

export function nonEmptyString(value: string | null | undefined): string | undefined {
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
