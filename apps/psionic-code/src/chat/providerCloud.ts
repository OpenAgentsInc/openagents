/**
 * Cloud & Anthropic Messages wire serializers, SSE/non-streaming parsers, and
 * OpenAgents Cloud model catalog helpers (`--conditions=psionic-cloud`).
 *
 * Imported ONLY from `src/capabilities/cloud.live.ts` and `src/index.cloud.ts` so
 * Psionic Code v0.2 (`local-psionic`) eliminates 100% of these bytes via Bun DCE.
 */
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  PSIONIC_WIRE_HEADER,
  PSIONIC_WIRE_V2
} from "@openagentsinc/agent/psionic-engine/contracts.ts"
import { normalizeThoughtSignatureModelId } from "@openagentsinc/shared/vertex-thoughts.ts"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import type { ToolWireDefinition } from "../tools/workspaceTools.ts"
import type { ReasoningEffortProfile } from "./preferences.ts"
import {
  ChatProviderError,
  DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES,
  DEFAULT_MAX_ACTIVE_IMAGES,
  formatImageAttachmentMetadata,
  isGeminiThoughtSignatureEndpoint,
  legalizeOpenAiToolCallArgumentsJson,
  optionToEndpoint,
  resolveKnownCloudModel,
  splitSystemPromptAtDynamicBoundary,
  stripImagesOutsideActiveWindow,
  stripSystemPromptDynamicBoundary,
  type AvailableModelOption,
  type ChatEndpoint,
  type ChatImageAttachment,
  type ChatMessage,
  type ChatToolCall,
  type ChatTurnMetrics,
  type ChatUsage,
  type ChatWireProtocol,
  type ExecutionMode,
  type NonStreamingChatTurnResult,
  type OpenAgentsCoreCloudModel,
  type ParsedSseChunk,
  type ResolvedChatSelection,
  type SerializeMultimodalOptions
} from "./provider.ts"

export const CLOUD_NEON_MODEL_ID = "google/gemini-4-neon" as const
export const CLOUD_CARBON_MODEL_ID = "google/gemini-4-carbon" as const
export const CLOUD_HELIUM_MODEL_ID = "google/gemini-helium" as const

export const OPENAGENTS_CLOUD_CORE_MODELS: ReadonlyArray<OpenAgentsCoreCloudModel> = [
  {
    id: CLOUD_HELIUM_MODEL_ID,
    label: "Gemini Helium",
    aliases: ["helium", "gemini-helium", "openagents/helium"]
  },
  {
    id: CLOUD_NEON_MODEL_ID,
    label: "Gemini 4 Neon",
    aliases: ["neon", "gemini-4-neon", "gemini-neon", "openagents/neon"]
  },
  {
    id: CLOUD_CARBON_MODEL_ID,
    label: "Gemini 4 Carbon",
    aliases: ["carbon", "gemini-4-carbon", "gemini-carbon", "openagents/carbon"]
  },
  {
    id: "openagents/pq4a-confidential",
    label: "Confidential PQ4A (TEE)",
    aliases: [
      "pq4a-confidential",
      "confidential/pq4a",
      "confidential/psionic-qwen4",
      "confidential/psionic-qwen4-35b-a3b",
      "pq4a-tee",
      "qwen4-35b-a3b-tee",
      "psionic/qwen4-tee"
    ]
  },
  {
    id: "openagents/pq4a",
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

export const OPENAGENTS_PREFERRED_MODELS: ReadonlyArray<string> = [
  "openagents/pq4a",
  "openagents/pq4a-confidential",
  "openagents/muse-glimmer-1.5",
  "openagents/psionic-deepseek-v41-1214",
  CLOUD_HELIUM_MODEL_ID,
  CLOUD_NEON_MODEL_ID,
  CLOUD_CARBON_MODEL_ID,
  "openagents/inkling-2-mini-64k",
  "openagents"
]

const normalizeBaseUrl = (raw: string): string => raw.trim().replace(/\/+$/, "")

const readEnv = (
  env: Readonly<Record<string, string | undefined>>,
  name: string
): string | undefined => {
  const value = env[name]?.trim()
  return value && value.length > 0 ? value : undefined
}

export function isApprovedOpenAgentsPsionicCloudUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase()
    return host === "openagents.com" || host.endsWith(".openagents.com")
  } catch {
    return false
  }
}

export function applyCloudPsionicWireHeaders(
  headers: Headers,
  endpoint: Pick<ChatEndpoint, "provider" | "protocol" | "baseUrl">
): void {
  if (endpoint.protocol === "anthropic") return
  if (
    (endpoint.provider === "openagents" || isApprovedOpenAgentsPsionicCloudUrl(endpoint.baseUrl)) &&
    !headers.has(PSIONIC_WIRE_HEADER)
  ) {
    headers.set(PSIONIC_WIRE_HEADER, PSIONIC_WIRE_V2)
  }
}

export function buildOpenAgentsCloudEndpointImpl(
  cloudAuth: OpenAgentsStoredAuth,
  modelId: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): ChatEndpoint {
  const baseUrl = normalizeBaseUrl(
    readEnv(env, "OPENAGENTS_BASE_URL") ?? `${cloudAuth.origin}/api/v1`
  )
  return {
    provider: "openagents",
    protocol: "openai",
    baseUrl,
    model: modelId,
    apiKey: cloudAuth.accessToken
  }
}

export function selectDefaultCloudCatalogEndpoint(
  catalog: ReadonlyArray<AvailableModelOption>,
  mode: ExecutionMode
): ChatEndpoint | undefined {
  if (mode === "local") return undefined
  for (const preferredId of OPENAGENTS_PREFERRED_MODELS) {
    const hit = catalog.find((m) => m.provider === "openagents" && m.id === preferredId)
    if (hit) return optionToEndpoint(hit)
  }
  const anyOpenAgents = catalog.find((m) => m.provider === "openagents")
  if (anyOpenAgents) return optionToEndpoint(anyOpenAgents)

  const anyCloud = catalog.find((m) => m.status === "cloud")
  if (anyCloud) return optionToEndpoint(anyCloud)

  if (mode === "cloud") {
    throw new ChatProviderError({
      message:
        "Not logged in to OpenAgents Cloud (and no cloud API key set). " +
        "Run `psi login` (or `/login` in chat) to unlock OpenAgents Cloud models."
    })
  }
  return undefined
}

export function resolveExplicitCloudSelectionImpl(input: {
  readonly explicitModel: string
  readonly mode: ExecutionMode
  readonly cloudAuth: OpenAgentsStoredAuth | undefined
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly env: Readonly<Record<string, string | undefined>>
}): ResolvedChatSelection | undefined {
  const knownCloud = resolveKnownCloudModel(input.explicitModel)
  if (!knownCloud) return undefined
  if (input.cloudAuth && input.mode !== "local") {
    return {
      mode: input.mode,
      cloudAuth: input.cloudAuth,
      endpoint: buildOpenAgentsCloudEndpointImpl(input.cloudAuth, knownCloud.id, input.env),
      catalog: input.catalog
    }
  }
  throw new ChatProviderError({
    message:
      input.mode === "local"
        ? `Model '${knownCloud.id}' (${knownCloud.label}) is an OpenAgents Cloud model and unavailable in --local mode. Re-run with --cloud or --mode auto.`
        : `Model '${knownCloud.id}' (${knownCloud.label}) requires OpenAgents Cloud login. Run \`psi login\` (or \`/login\` in chat) or set OPENAGENTS_TOKEN.`
  })
}

export const GEMINI_SKIP_THOUGHT_SIGNATURE_VALIDATOR = "skip_thought_signature_validator" as const

function legalizeCloudToolCallArguments(rawArgs: string): string {
  return legalizeOpenAiToolCallArgumentsJson(rawArgs)
}

export function isVisionCapableEndpointImpl(
  endpoint: Pick<ChatEndpoint, "model"> & {
    readonly provider?: string | undefined
    readonly protocol?: ChatWireProtocol | undefined
    readonly baseUrl?: string | undefined
  }
): boolean {
  if (endpoint.protocol === "anthropic") return true
  const modelLow = endpoint.model.trim().toLowerCase()
  const providerLow = (endpoint.provider ?? "").trim().toLowerCase()
  if (modelLow.length === 0) return false
  if (/(?:^|[-_/:])(?:vl|vision|multimodal)(?:$|[-_/:])/.test(modelLow)) return true
  if (modelLow.includes("glimmer")) return true
  if (
    modelLow.includes("pq4a") ||
    modelLow.includes("psionic-qwen") ||
    modelLow.includes("inkling") ||
    modelLow.includes("nemotron") ||
    modelLow.includes("deepseek")
  ) {
    return false
  }
  return (
    modelLow.includes("gemini") ||
    modelLow.includes("neon") ||
    modelLow.includes("carbon") ||
    modelLow.includes("helium") ||
    modelLow.includes("claude") ||
    providerLow === "anthropic" ||
    /(?:^|\/)(?:gpt-4o|gpt-4\.1|gpt-5|o3|o4)/.test(modelLow)
  )
}

function shouldReplayVisionThoughtSignature(
  signature: string | undefined,
  signatureModelId: string | undefined,
  isGeminiTarget: boolean,
  targetModelId: string
): signature is string {
  if (!isGeminiTarget || !signature || signature === GEMINI_SKIP_THOUGHT_SIGNATURE_VALIDATOR) {
    return false
  }
  if (!signatureModelId) return true
  const normalizedSigModel = normalizeThoughtSignatureModelId(signatureModelId)
  return !normalizedSigModel || !targetModelId || normalizedSigModel === targetModelId
}

function hasForeignModelLineage(message: ChatMessage, targetModelId: string): boolean {
  if (!targetModelId) return false
  const rawSourceModel =
    message.thoughtSignatureModelId ??
    message.toolCalls?.find((tc) => Boolean(tc.thoughtSignatureModelId))?.thoughtSignatureModelId
  if (!rawSourceModel) return false
  const normalizedSource = normalizeThoughtSignatureModelId(rawSourceModel)
  return normalizedSource.length > 0 && normalizedSource !== targetModelId
}

export function serializeVisionOpenAiMessagesImpl(
  messages: ReadonlyArray<ChatMessage>,
  preserveReasoning: boolean,
  targetEndpoint?: Pick<ChatEndpoint, "model" | "baseUrl"> & {
    readonly provider?: string | undefined
    readonly protocol?: ChatWireProtocol | undefined
  },
  multimodalOptions?: SerializeMultimodalOptions
): ReadonlyArray<object> {
  const canonicalEndpointModel = targetEndpoint
    ? (resolveKnownCloudModel(targetEndpoint.model)?.id ?? targetEndpoint.model)
    : ""
  const isGeminiTarget =
    targetEndpoint !== undefined &&
    isGeminiThoughtSignatureEndpoint({
      model: canonicalEndpointModel,
      baseUrl: targetEndpoint.baseUrl
    })
  const targetModelId = canonicalEndpointModel
    ? normalizeThoughtSignatureModelId(canonicalEndpointModel)
    : ""
  const preparedMessages = stripImagesOutsideActiveWindow(messages, {
    maxRecentMessages:
      multimodalOptions?.maxActiveImageMessages ?? DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES,
    maxActiveImages: multimodalOptions?.maxActiveImages ?? DEFAULT_MAX_ACTIVE_IMAGES,
    reason: "stale_window"
  })

  const out: Array<object> = []
  let pendingToolImages: Array<{ readonly toolName: string; readonly image: ChatImageAttachment }> =
    []
  const buildPendingToolImageParts = (): Array<object> => {
    const parts: Array<object> = []
    for (const entry of pendingToolImages) {
      const label = entry.image.label?.trim() || entry.toolName
      parts.push({ type: "text", text: `[Attached image from ${entry.toolName}: ${label}]` })
      parts.push({
        type: "image_url",
        image_url: { url: `data:${entry.image.mediaType};base64,${entry.image.dataBase64}` }
      })
    }
    return parts
  }
  const flushPendingToolImages = (): void => {
    if (pendingToolImages.length === 0) return
    out.push({ role: "user", content: buildPendingToolImageParts() })
    pendingToolImages = []
  }

  for (const m of preparedMessages) {
    if (m.role !== "tool" && m.role !== "user" && pendingToolImages.length > 0) {
      flushPendingToolImages()
    }
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      const hasMatchingMsgSig = shouldReplayVisionThoughtSignature(
        m.thoughtSignature,
        m.thoughtSignatureModelId,
        isGeminiTarget,
        targetModelId
      )
      const isForeignRoute = hasForeignModelLineage(m, targetModelId)
      const allowReasoningReplay =
        preserveReasoning && !isGeminiTarget && !isForeignRoute && Boolean(m.reasoningContent)

      const wireToolCalls = m.toolCalls.map((tc, idx) => {
        const hasMatchingTcSig = shouldReplayVisionThoughtSignature(
          tc.thoughtSignature,
          tc.thoughtSignatureModelId,
          isGeminiTarget,
          targetModelId
        )
        const resolvedTcSignature = hasMatchingTcSig
          ? tc.thoughtSignature
          : idx === 0 && isGeminiTarget
            ? hasMatchingMsgSig
              ? m.thoughtSignature
              : GEMINI_SKIP_THOUGHT_SIGNATURE_VALIDATOR
            : undefined
        return {
          id: tc.id,
          type: "function" as const,
          function: {
            name: tc.name,
            arguments: legalizeCloudToolCallArguments(tc.arguments)
          },
          ...(resolvedTcSignature !== undefined
            ? { extra_content: { google: { thought_signature: resolvedTcSignature } } }
            : {})
        }
      })
      out.push({
        role: "assistant",
        content: m.content.length > 0 ? m.content : null,
        ...(allowReasoningReplay && m.reasoningContent
          ? { reasoning_content: m.reasoningContent }
          : {}),
        ...(hasMatchingMsgSig
          ? { extra_content: { google: { thought_signature: m.thoughtSignature } } }
          : {}),
        tool_calls: wireToolCalls
      })
      continue
    }
    if (m.role === "assistant") {
      const isForeignRoute = hasForeignModelLineage(m, targetModelId)
      const hasReasoning =
        preserveReasoning && !isGeminiTarget && !isForeignRoute && Boolean(m.reasoningContent)
      const hasSig = shouldReplayVisionThoughtSignature(
        m.thoughtSignature,
        m.thoughtSignatureModelId,
        isGeminiTarget,
        targetModelId
      )
      out.push({
        role: "assistant",
        content: m.content,
        ...(hasReasoning && m.reasoningContent ? { reasoning_content: m.reasoningContent } : {}),
        ...(hasSig ? { extra_content: { google: { thought_signature: m.thoughtSignature } } } : {})
      })
      continue
    }
    if (m.role === "tool") {
      out.push({ role: "tool", tool_call_id: m.toolCallId ?? "call_0", content: m.content })
      for (const image of m.images ?? []) {
        pendingToolImages.push({ toolName: m.toolName ?? "read_image", image })
      }
      continue
    }
    if (m.role === "system") {
      const cleanedSys = stripSystemPromptDynamicBoundary(m.content)
      if (cleanedSys.trim().length > 0) out.push({ role: "system", content: cleanedSys })
      continue
    }
    if (m.role === "user") {
      const hasToolImgs = pendingToolImages.length > 0
      const hasUserImgs = Boolean(m.images && m.images.length > 0)
      if (hasToolImgs || hasUserImgs) {
        const parts: Array<object> = []
        if (hasToolImgs) {
          parts.push(...buildPendingToolImageParts())
          pendingToolImages = []
        }
        if (m.content.length > 0 || !hasToolImgs) {
          parts.push({ type: "text", text: m.content })
        }
        for (const img of m.images ?? []) {
          const meta = formatImageAttachmentMetadata(img)
          if (meta) {
            parts.push({ type: "text", text: meta })
          }
          parts.push({
            type: "image_url",
            image_url: { url: `data:${img.mediaType};base64,${img.dataBase64}` }
          })
        }
        out.push({ role: "user", content: parts })
        continue
      }
    }
    out.push({ role: m.role, content: m.content })
  }

  flushPendingToolImages()
  return out
}

export function resolveCloudOpenAiReasoningEffort(
  normalizedBaseUrl: string,
  isDeepSeek: boolean,
  effort: ReasoningEffortProfile | undefined
): ReasoningEffortProfile | "max" | undefined {
  if (effort === undefined || effort === "auto") return undefined
  const isOpenCodeDeepSeek =
    isDeepSeek && normalizedBaseUrl.toLowerCase().includes("opencode.ai/inference")
  if (!isOpenCodeDeepSeek) return effort
  if (effort === "xhigh") return "max"
  if (effort === "medium") return "high"
  return effort
}

const AnthropicUsageSchema = Schema.Struct({
  input_tokens: Schema.optionalKey(Schema.Number),
  output_tokens: Schema.optionalKey(Schema.Number),
  cache_read_input_tokens: Schema.optionalKey(Schema.Number),
  cache_creation_input_tokens: Schema.optionalKey(Schema.Number)
})

const AnthropicSsePayload = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  index: Schema.optionalKey(Schema.Number),
  message: Schema.optionalKey(
    Schema.Struct({
      id: Schema.optionalKey(Schema.String),
      model: Schema.optionalKey(Schema.String),
      usage: Schema.optionalKey(AnthropicUsageSchema)
    })
  ),
  content_block: Schema.optionalKey(
    Schema.Struct({
      type: Schema.optionalKey(Schema.String),
      id: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.String)
    })
  ),
  delta: Schema.optionalKey(
    Schema.Struct({
      type: Schema.optionalKey(Schema.String),
      text: Schema.optionalKey(Schema.String),
      thinking: Schema.optionalKey(Schema.String),
      signature: Schema.optionalKey(Schema.String),
      partial_json: Schema.optionalKey(Schema.String),
      stop_reason: Schema.optionalKey(Schema.NullOr(Schema.String))
    })
  ),
  usage: Schema.optionalKey(AnthropicUsageSchema)
})

export interface AnthropicCacheControl {
  readonly type: "ephemeral"
}

export interface AnthropicSystemBlock {
  readonly type: "text"
  readonly text: string
  readonly cache_control?: AnthropicCacheControl | undefined
}

interface AnthropicWireTool {
  readonly name: string
  readonly description: string
  readonly input_schema: ToolWireDefinition["parameters"]
  readonly cache_control?: AnthropicCacheControl | undefined
}

interface AnthropicRequestBody {
  readonly model: string
  readonly max_tokens: number
  readonly stream: boolean
  readonly messages: ReadonlyArray<object>
  system?: ReadonlyArray<AnthropicSystemBlock>
  tools?: ReadonlyArray<AnthropicWireTool>
  tool_choice?:
    | { readonly type: "none" | "auto" | "any" }
    | { readonly type: "tool"; readonly name: string }
  thinking?: { readonly type: "enabled"; readonly budget_tokens: number }
}

interface AnthropicContentBlock {
  readonly type: string
  [key: string]: unknown
}

interface AnthropicWireMessage {
  readonly role: "user" | "assistant"
  readonly content: Array<AnthropicContentBlock>
}

const ToolInputRecordJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))

function parseToolInputRecord(raw: string): Readonly<Record<string, Schema.Json>> {
  const decoded = Schema.decodeOption(ToolInputRecordJson)(raw)
  return Option.isSome(decoded) ? decoded.value : {}
}

function nonEmptyString(value: string | null | undefined): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

export function parseAnthropicSsePayloadImpl(rawJson: unknown): ParsedSseChunk | undefined {
  const decoded = Schema.decodeUnknownOption(AnthropicSsePayload)(rawJson)
  if (Option.isNone(decoded)) return undefined
  const payload = decoded.value

  if (payload.type === "message_start" && payload.message?.usage) {
    const u = payload.message.usage
    const cached = u.cache_read_input_tokens ?? 0
    const created = u.cache_creation_input_tokens ?? 0
    const totalInput = (u.input_tokens ?? 0) + cached + created
    const usage: ChatUsage =
      cached > 0
        ? { inputTokens: totalInput, outputTokens: u.output_tokens ?? 0, cachedInputTokens: cached }
        : { inputTokens: totalInput, outputTokens: u.output_tokens ?? 0 }
    return { usage }
  }

  if (
    payload.type === "content_block_start" &&
    payload.content_block?.type === "tool_use" &&
    payload.content_block.id &&
    payload.content_block.name
  ) {
    return {
      toolCallDeltas: [
        {
          index: payload.index ?? 0,
          id: payload.content_block.id,
          name: payload.content_block.name
        }
      ]
    }
  }

  if (payload.type === "content_block_delta") {
    if (payload.delta?.type === "text_delta" && payload.delta.text !== undefined) {
      return { delta: payload.delta.text }
    }
    if (payload.delta?.type === "thinking_delta" && payload.delta.thinking !== undefined) {
      return { reasoningDelta: payload.delta.thinking }
    }
    if (payload.delta?.type === "signature_delta" && payload.delta.signature !== undefined) {
      return { thoughtSignature: payload.delta.signature }
    }
    if (payload.delta?.type === "input_json_delta" && payload.delta.partial_json !== undefined) {
      return {
        toolCallDeltas: [
          {
            index: payload.index ?? 0,
            argumentsDelta: payload.delta.partial_json
          }
        ]
      }
    }
  }

  if (payload.type === "content_block_stop") {
    return { toolCallBlockStoppedIndex: payload.index ?? 0 }
  }

  if (payload.type === "message_delta") {
    const finishReason = nonEmptyString(payload.delta?.stop_reason)
    const u = payload.usage
    let usage: ChatUsage | undefined
    if (u && (u.output_tokens !== undefined || u.input_tokens !== undefined)) {
      const cached = u.cache_read_input_tokens ?? 0
      const created = u.cache_creation_input_tokens ?? 0
      const totalInput = (u.input_tokens ?? 0) + cached + created
      usage =
        cached > 0
          ? {
              inputTokens: totalInput,
              outputTokens: u.output_tokens ?? 0,
              cachedInputTokens: cached
            }
          : { inputTokens: totalInput, outputTokens: u.output_tokens ?? 0 }
    }
    if (usage === undefined && finishReason === undefined) return undefined
    return {
      ...(usage !== undefined ? { usage } : {}),
      ...(finishReason !== undefined ? { finishReason } : {})
    }
  }

  if (payload.type === "message_stop") return { done: true }
  return undefined
}

export function serializeAnthropicSystemBlocksImpl(
  systemPrompt: string
): ReadonlyArray<AnthropicSystemBlock> {
  const { staticPart, dynamicPart } = splitSystemPromptAtDynamicBoundary(systemPrompt)
  const blocks: Array<AnthropicSystemBlock> = []
  if (staticPart.length > 0) {
    blocks.push({
      type: "text",
      text: staticPart,
      cache_control: { type: "ephemeral" }
    })
  }
  if (dynamicPart.length > 0) {
    blocks.push({
      type: "text",
      text: dynamicPart
    })
  }
  return blocks
}

export function serializeAnthropicMessagesImpl(
  messages: ReadonlyArray<ChatMessage>,
  targetModel?: string | undefined,
  multimodalOptions?: SerializeMultimodalOptions
): ReadonlyArray<object> {
  const normalizedTargetModel = targetModel ? normalizeThoughtSignatureModelId(targetModel) : ""
  const preparedMessages = stripImagesOutsideActiveWindow(messages, {
    maxRecentMessages:
      multimodalOptions?.maxActiveImageMessages ?? DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES,
    maxActiveImages: multimodalOptions?.maxActiveImages ?? DEFAULT_MAX_ACTIVE_IMAGES,
    reason: "stale_window"
  })
  const out: Array<AnthropicWireMessage> = []

  const pushUserBlocks = (blocks: ReadonlyArray<AnthropicContentBlock>): void => {
    if (blocks.length === 0) return
    const prev = out[out.length - 1]
    if (prev && prev.role === "user") {
      const isToolResult = (b: AnthropicContentBlock): boolean => b.type === "tool_result"
      const merged = [...prev.content, ...blocks]
      prev.content.length = 0
      prev.content.push(...merged.filter(isToolResult), ...merged.filter((b) => !isToolResult(b)))
      return
    }
    out.push({ role: "user", content: [...blocks] })
  }

  for (const m of preparedMessages) {
    if (m.role === "system") continue
    if (m.role === "assistant") {
      const blocks: Array<AnthropicContentBlock> = []
      const sigMatchesModel =
        m.thoughtSignature !== undefined &&
        m.thoughtSignature.length > 0 &&
        normalizedTargetModel.length > 0 &&
        normalizeThoughtSignatureModelId(m.thoughtSignatureModelId ?? "") === normalizedTargetModel
      if (sigMatchesModel && m.reasoningContent && m.reasoningContent.length > 0) {
        blocks.push({
          type: "thinking",
          thinking: m.reasoningContent,
          signature: m.thoughtSignature
        })
      }
      if (m.content.length > 0) {
        blocks.push({ type: "text", text: m.content })
      }
      if (m.toolCalls && m.toolCalls.length > 0) {
        for (const tc of m.toolCalls) {
          blocks.push({
            type: "tool_use",
            id: tc.id,
            name: tc.name,
            input: parseToolInputRecord(tc.arguments)
          })
        }
      }
      if (blocks.length === 0) {
        blocks.push({ type: "text", text: " " })
      }
      const prev = out[out.length - 1]
      if (prev && prev.role === "assistant") {
        prev.content.push(...blocks)
      } else {
        out.push({ role: "assistant", content: blocks })
      }
      continue
    }
    if (m.role === "tool") {
      if (m.images && m.images.length > 0) {
        pushUserBlocks([
          {
            type: "tool_result",
            tool_use_id: m.toolCallId ?? "call_0",
            content: [
              { type: "text", text: m.content.length > 0 ? m.content : " " },
              ...m.images.map((img) => ({
                type: "image",
                source: { type: "base64", media_type: img.mediaType, data: img.dataBase64 }
              }))
            ]
          }
        ])
      } else {
        pushUserBlocks([
          {
            type: "tool_result",
            tool_use_id: m.toolCallId ?? "call_0",
            content: m.content
          }
        ])
      }
      continue
    }
    const userBlocks: Array<AnthropicContentBlock> = []
    if (m.images && m.images.length > 0) {
      for (const img of m.images) {
        const meta = formatImageAttachmentMetadata(img)
        if (meta) {
          userBlocks.push({ type: "text", text: meta })
        }
        userBlocks.push({
          type: "image",
          source: { type: "base64", media_type: img.mediaType, data: img.dataBase64 }
        })
      }
    }
    userBlocks.push({ type: "text", text: m.content.length > 0 ? m.content : " " })
    pushUserBlocks(userBlocks)
  }

  for (let i = out.length - 1; i >= 0; i -= 1) {
    const msg = out[i]
    if (msg && msg.role === "user" && msg.content.length > 0) {
      const lastBlock = msg.content[msg.content.length - 1]!
      msg.content[msg.content.length - 1] = {
        ...lastBlock,
        cache_control: { type: "ephemeral" }
      }
      break
    }
  }

  return out
}

function resolveAnthropicThinkingBudget(
  effort: ReasoningEffortProfile | undefined
): number | undefined {
  switch (effort) {
    case "low":
      return 4096
    case "medium":
      return 10000
    case "high":
      return 16000
    case "xhigh":
      return 24000
    default:
      return undefined
  }
}

export function buildAnthropicRequestSpecImpl(input: {
  readonly endpoint: ChatEndpoint
  readonly normalizedBaseUrl: string
  readonly headers: Headers
  readonly messages: ReadonlyArray<ChatMessage>
  readonly systemMessages: string
  readonly tools: ReadonlyArray<ToolWireDefinition>
  readonly toolChoice:
    | "auto"
    | "none"
    | "required"
    | { readonly type: "function"; readonly function: { readonly name: string } }
    | undefined
  readonly reasoningEffort: ReasoningEffortProfile | undefined
  readonly stream: boolean
}): {
  readonly isAnthropic: true
  readonly url: string
  readonly headers: Headers
  readonly body: string
  readonly systemMessages: string
} {
  if (input.endpoint.apiKey) input.headers.set("x-api-key", input.endpoint.apiKey)
  input.headers.set("anthropic-version", "2023-06-01")

  const anthropicMessages = serializeAnthropicMessagesImpl(input.messages, input.endpoint.model)
  const anthropicSystemBlocks = serializeAnthropicSystemBlocksImpl(input.systemMessages)
  const anthropicTools: ReadonlyArray<AnthropicWireTool> = input.tools.map((t, idx) =>
    idx === input.tools.length - 1
      ? {
          name: t.name,
          description: t.description,
          input_schema: t.parameters,
          cache_control: { type: "ephemeral" }
        }
      : {
          name: t.name,
          description: t.description,
          input_schema: t.parameters
        }
  )
  const thinkingBudget = resolveAnthropicThinkingBudget(input.reasoningEffort)
  const maxTokens = thinkingBudget !== undefined ? Math.max(16384, thinkingBudget + 4096) : 16384
  const payload: AnthropicRequestBody = {
    model: input.endpoint.model,
    max_tokens: maxTokens,
    stream: input.stream,
    messages: anthropicMessages
  }
  if (anthropicSystemBlocks.length > 0) payload.system = anthropicSystemBlocks
  if (thinkingBudget !== undefined) {
    payload.thinking = { type: "enabled", budget_tokens: thinkingBudget }
  }
  if (anthropicTools.length > 0) {
    payload.tools = anthropicTools
    if (input.toolChoice === "none") {
      payload.tool_choice = { type: "none" }
    } else if (input.toolChoice === "required") {
      payload.tool_choice = { type: "any" }
    } else if (
      typeof input.toolChoice === "object" &&
      input.toolChoice !== null &&
      input.toolChoice.type === "function" &&
      input.toolChoice.function.name.trim().length > 0
    ) {
      payload.tool_choice = { type: "tool", name: input.toolChoice.function.name.trim() }
    }
  }
  return {
    isAnthropic: true,
    url: `${input.normalizedBaseUrl}/messages`,
    headers: input.headers,
    body: JSON.stringify(payload),
    systemMessages: input.systemMessages
  }
}

export function parseAnthropicNonStreamingResponseImpl(
  rec: Record<string, unknown>,
  endpointModel: string,
  elapsedMs: number
): NonStreamingChatTurnResult {
  const normalizedModel = normalizeThoughtSignatureModelId(endpointModel) || endpointModel
  const contentBlocks = Array.isArray(rec.content) ? rec.content : []
  const textParts: Array<string> = []
  const reasoningParts: Array<string> = []
  const toolCalls: Array<ChatToolCall> = []
  let thoughtSignature: string | undefined

  for (const rawBlock of contentBlocks) {
    if (typeof rawBlock !== "object" || rawBlock === null) continue
    const block = rawBlock as Record<string, unknown>
    if (block.type === "text" && typeof block.text === "string") {
      textParts.push(block.text)
    } else if (block.type === "thinking" && typeof block.thinking === "string") {
      reasoningParts.push(block.thinking)
      if (typeof block.signature === "string" && block.signature.length > 0) {
        thoughtSignature = block.signature
      }
    } else if (
      block.type === "tool_use" &&
      typeof block.name === "string" &&
      block.name.length > 0
    ) {
      const id =
        typeof block.id === "string" && block.id.length > 0 ? block.id : `call_${toolCalls.length}`
      const argsStr =
        typeof block.input === "string" ? block.input : JSON.stringify(block.input ?? {})
      toolCalls.push({ id, name: block.name, arguments: argsStr })
    }
  }

  const rawUsage =
    typeof rec.usage === "object" && rec.usage !== null
      ? (rec.usage as Record<string, unknown>)
      : undefined
  let usage: ChatUsage | undefined
  if (rawUsage) {
    const inTok = typeof rawUsage.input_tokens === "number" ? rawUsage.input_tokens : 0
    const outTok = typeof rawUsage.output_tokens === "number" ? rawUsage.output_tokens : 0
    const cached =
      typeof rawUsage.cache_read_input_tokens === "number" ? rawUsage.cache_read_input_tokens : 0
    const created =
      typeof rawUsage.cache_creation_input_tokens === "number"
        ? rawUsage.cache_creation_input_tokens
        : 0
    const totalInput = inTok + cached + created
    usage =
      cached > 0
        ? { inputTokens: totalInput, outputTokens: outTok, cachedInputTokens: cached }
        : { inputTokens: totalInput, outputTokens: outTok }
  }

  const finishReason = typeof rec.stop_reason === "string" ? rec.stop_reason : undefined
  const text = textParts.join("")
  const reasoning = reasoningParts.join("")
  const safeElapsed = Math.max(1, Math.round(elapsedMs))
  const outTok =
    usage?.outputTokens ?? Math.max(1, Math.round((text.length + reasoning.length) / 4))
  const metrics: ChatTurnMetrics = {
    tokensPerSecond: Math.round((outTok / Math.max(0.01, safeElapsed / 1000)) * 10) / 10,
    outputTokens: outTok,
    elapsedMs: safeElapsed,
    estimated: usage === undefined
  }
  return {
    text,
    reasoning,
    toolCalls,
    ...(usage !== undefined ? { usage } : {}),
    metrics,
    ...(finishReason !== undefined ? { finishReason } : {}),
    ...(thoughtSignature !== undefined
      ? { thoughtSignature, thoughtSignatureModelId: normalizedModel }
      : {})
  }
}
