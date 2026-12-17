/**
 * Layer 2 — Effect v4 streaming chat provider & multi-model catalog for Psionic Code.
 *
 * Discovers and resolves real chat-capable models in priority order:
 * 1. Explicit `--base-url` or Psionic env vars (`PSIONIC_BASE_URL`, `OA_PSIONIC_QWEN4_URL`,
 *    `OA_PSIONIC_ERGO_LOCAL_URL`, `OA_PSIONIC_ERGO_URL`)
 * 2. Running local flagship Psionic Metal servers (`8093` Qwen4, `18794` Inkling, `8091`/`8090`/`8081`)
 * 3. OpenAgents Gateway (`https://openagents.com/api/v1` via `~/.openagents/credentials.json`
 *    or `OPENAGENTS_TOKEN` / `OPENAGENTS_API_KEY`) — defaults to `openagents/pq4a`
 * 4. Cloud BYOK env keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `FIREWORKS_API_KEY`)
 * 5. Running local Pylon Psionic server (`18197`, e.g. `Qwen3.5-0.8B-Q8_0.gguf`)
 * 6. Chat-capable local OpenAI-compatible servers (`11434`, `1234`), strictly excluding non-chat
 *    audio/music/embedding/ASR models (e.g. `clef*`, `bge*`, `nomic*`, `whisper*`, `parakeet*`)
 * 7. Installed local Psionic Metal models in `~/.openagents/models/` (`local/psionic-qwen4-35b-a3b`,
 *    `local/psionic-inkling-2-mini`), auto-bootable on demand via `--model` or `/model`.
 */
import os from "node:os"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import { normalizeThoughtSignatureModelId } from "@openagentsinc/shared/vertex-thoughts.ts"
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import {
  discoverInstalledLocalPsionicModels,
  ensureLocalPsionicServer,
  isPq4aLoraPath,
  localPsionicProviderName,
  probePsionicServerProps,
  type InstalledLocalPsionicModel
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
  DEFAULT_DECODER_HARNESS_PROFILE,
  DEFAULT_REASONING_EFFORT,
  DecoderHarnessProfile,
  ReasoningEffortProfile,
  readStoredPreferences
} from "./preferences.ts"
import type { ToolWireDefinition } from "../tools/workspaceTools.ts"
import { ToolCallId, TurnId } from "../contracts/ids.ts"

export {
  coerceQwen4XmlParameterValue,
  createQwen4XmlToolCallStreamNormalizer,
  DEFAULT_DECODER_HARNESS_PROFILE,
  DEFAULT_REASONING_EFFORT,
  DecoderHarnessProfile,
  extractQwen4ToolParamTypes,
  normalizePsionicQwen4ChatCompletionPayload,
  parsePsionicQwen4SseStatusLine,
  parsePsionicQwen4XmlToolCalls,
  ReasoningEffortProfile,
  wrapPsionicQwen4ResponseForToolCalls,
  type ParsedQwen4XmlToolCall,
  type ParseQwen4XmlToolCallsResult,
  type PsionicQwen4SseStatus,
  type Qwen4ParamPrimitiveType,
  type Qwen4ToolParamSchemaMap,
  type Qwen4XmlToolCallStreamDrainResult,
  type Qwen4XmlToolCallStreamNormalizer
}

export function isLocalPsionicQwen4Endpoint(endpoint: { readonly provider: string }): boolean {
  return endpoint.provider === "psionic-pq4a" || endpoint.provider === "psionic-qwen4"
}

/**
 * Returns the concurrent inference slot cap for a local Psionic Qwen4/PQ4A endpoint
 * (defaulting to `1` for `--max-slots 1` local Metal servers unless server `/props`
 * explicitly reports `maxSlots > 1`), or `undefined` for non-local/non-Qwen4 endpoints.
 */
export function resolveLocalEndpointSlotLimit(endpoint: {
  readonly provider: string
  readonly maxSlots?: number | undefined
}): number | undefined {
  if (!isLocalPsionicQwen4Endpoint(endpoint)) return undefined
  if (
    endpoint.maxSlots !== undefined &&
    Number.isFinite(endpoint.maxSlots) &&
    endpoint.maxSlots >= 1
  ) {
    return Math.floor(endpoint.maxSlots)
  }
  return 1
}

/**
 * True when an endpoint is a single-slot local Psionic Qwen4/PQ4A server (`--max-slots 1`)
 * where concurrent LLM requests contend on the single Metal inference slot and thrash KV cache.
 */
export function isSingleSlotLocalEndpoint(endpoint: {
  readonly provider: string
  readonly maxSlots?: number | undefined
}): boolean {
  const limit = resolveLocalEndpointSlotLimit(endpoint)
  return limit !== undefined && limit <= 1
}

export const PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY =
  "__PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY__" as const

export const DEFAULT_SYSTEM_PROMPT = [
  "You are Psionic Code, a fast, concise, systems-minded terminal coding assistant built by OpenAgents.",
  "You have workspace tools synced with OpenAgents Desktop: read-only (`read`, `list`, `glob`, `grep`, `env_info`), write/shell (`write`, `edit`, `bash`), and subagent delegation (`agent`).",
  "Use workspace tools directly to inspect files, search code, edit/create files, and run shell/git commands when asked instead of guessing or refusing.",
  "Batch independent read-only tool calls (`read`, `glob`, `grep`, `list`) in parallel in the same turn to minimize round-trips.",
  'Use the `agent` tool to delegate focused research (`subagent_type: "explore"`, read-only), architecture planning (`subagent_type: "plan"`, read-only), or autonomous implementation (`subagent_type: "general"`, full read/write/shell) to isolated subagents; multiple `agent` calls in the same turn execute in parallel.',
  "Read files before editing them so `oldString` matches exact file content.",
  "When asked who you are or which model/backend you are running on, state the exact Active model, provider, and mode listed in the runtime context below (or call `env_info`).",
  "Never claim you are read-only, lack tools, or cannot delegate to subagents when those tool definitions are provided.",
  "Give direct, accurate engineering answers with clean markdown and code blocks.",
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY
].join("\n")

export interface RuntimeIdentityContext {
  readonly model: string
  readonly provider: string
  readonly label?: string | undefined
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly decoderHarness?: DecoderHarnessProfile | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentModel?: string | undefined
  readonly subagentEffort?: ReasoningEffortProfile | undefined
  readonly availableCloudSubagentModels?: ReadonlyArray<string> | undefined
  readonly hostShellSandbox?: string | undefined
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
    if (isLocalPsionicQwen4Endpoint(identity) && identity.decoderHarness !== undefined) {
      lines.push(`Decoder harness: ${identity.decoderHarness}`)
    }
    if (identity.subagentModel) {
      lines.push(`Default subagent model: ${identity.subagentModel}`)
    }
    if (identity.subagentEffort) {
      lines.push(`Default subagent reasoning effort: ${identity.subagentEffort}`)
    }
    if (identity.hostShellSandbox !== undefined) {
      lines.push(`Host shell sandbox: ${identity.hostShellSandbox}`)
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
  thoughtSignature: Schema.optionalKey(Schema.String),
  thoughtSignatureModelId: Schema.optionalKey(Schema.String)
})
export type ChatToolCall = typeof ChatToolCall.Type

export const ChatImageAttachment = Schema.Struct({
  mediaType: Schema.NonEmptyString,
  dataBase64: Schema.NonEmptyString,
  label: Schema.optionalKey(Schema.String)
})
export type ChatImageAttachment = typeof ChatImageAttachment.Type

export const ChatRole = Schema.Literals(["system", "user", "assistant", "tool"])
export type ChatRole = typeof ChatRole.Type

export const ChatMessage = Schema.Struct({
  role: ChatRole,
  content: Schema.String,
  images: Schema.optionalKey(Schema.Array(ChatImageAttachment)),
  reasoningContent: Schema.optionalKey(Schema.String),
  thoughtSignature: Schema.optionalKey(Schema.String),
  thoughtSignatureModelId: Schema.optionalKey(Schema.String),
  toolCalls: Schema.optionalKey(Schema.Array(ChatToolCall)),
  toolCallId: Schema.optionalKey(Schema.String),
  toolName: Schema.optionalKey(Schema.String)
})
export type ChatMessage = typeof ChatMessage.Type

export const ChatWireProtocol = Schema.Literals(["openai", "anthropic"])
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
  maxSlots: Schema.optionalKey(Schema.Number)
})
export type ChatEndpoint = typeof ChatEndpoint.Type

export const ChatUsage = Schema.Struct({
  inputTokens: Schema.Number,
  outputTokens: Schema.Number,
  cachedInputTokens: Schema.optionalKey(Schema.Number)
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

export const ChatTurnMetrics = Schema.Struct({
  tokensPerSecond: Schema.Number,
  outputTokens: Schema.Number,
  elapsedMs: Schema.Number,
  ttftMs: Schema.optionalKey(Schema.Number),
  avgAccept: Schema.optionalKey(Schema.Number),
  estimated: Schema.Boolean,
  harness: Schema.optionalKey(ChatHarnessMetrics)
})
export type ChatTurnMetrics = typeof ChatTurnMetrics.Type

export const ChatTurnEvent = Schema.TaggedUnion({
  Delta: { text: Schema.String },
  ReasoningDelta: { text: Schema.String },
  ToolCallDraft: {
    index: Schema.Number,
    name: Schema.String,
    argChars: Schema.Number,
    deltaChars: Schema.Number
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
    detail: Schema.String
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
  provider: Schema.optionalKey(Schema.String)
}) {}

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
  readonly status: "live" | "cloud" | "local-installed"
  readonly aliases?: ReadonlyArray<string> | undefined
  readonly localPsionic?: InstalledLocalPsionicModel | undefined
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

/**
 * Returns `true` when `modelId` identifies local PQ4A (Qwen4-35B-A3B + PQ4A surgical LoRA + DFlash2),
 * the sole model supported in Psionic Code v0.2.
 */
export function isSupportedLocalPq4aModel(modelId: string): boolean {
  const normalized = modelId.trim().toLowerCase()
  return PQ4A_ALLOWED_LOCAL_MODEL_IDS.has(normalized)
}

const FLAGSHIP_PSIONIC_PROBES: ReadonlyArray<{
  readonly provider: string
  readonly baseUrl: string
  readonly aliases?: ReadonlyArray<string> | undefined
}> = [
  {
    provider: "psionic-pq4a",
    baseUrl: "http://127.0.0.1:8093/v1",
    aliases: ["local/pq4a", "pq4a", "pq4a-local", "local/psionic-pq4a", "local/psionic-qwen4-abliterated", "qwen4-35b-a3b"]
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

export interface OpenAgentsCoreCloudModel {
  readonly id: string
  readonly label: string
  readonly aliases: ReadonlyArray<string>
}

export const OPENAGENTS_CLOUD_CORE_MODELS: ReadonlyArray<OpenAgentsCoreCloudModel> = [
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
    id: "openagents/pq4a",
    label: "PQ4A (TPU & Swarm)",
    aliases: ["openagents/psionic-qwen4", "psionic-qwen4"]
  }
]

export function resolveKnownCloudModel(query: string): OpenAgentsCoreCloudModel | undefined {
  const lower = query.trim().toLowerCase()
  if (lower.length === 0) return undefined
  return OPENAGENTS_CLOUD_CORE_MODELS.find(
    (m) => m.id.toLowerCase() === lower || m.aliases.some((a) => a.toLowerCase() === lower)
  )
}

export function buildOpenAgentsCloudEndpoint(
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

const OPENAGENTS_PREFERRED_MODELS: ReadonlyArray<string> = [
  "openagents/pq4a",
  "openagents/pq4a-confidential",
  "openagents/psionic-deepseek-v41-1214",
  OPENAGENTS_NEON_MODEL_ID,
  OPENAGENTS_CARBON_MODEL_ID,
  "openagents/inkling-2-mini-64k",
  "openagents"
]

const normalizeBaseUrl = (raw: string): string => raw.trim().replace(/\/+$/, "")

const ensureV1BaseUrl = (raw: string): string => {
  const clean = normalizeBaseUrl(raw)
  return clean.endsWith("/v1") ? clean : `${clean}/v1`
}

const readEnv = (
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

const OpenAiSsePayload = Schema.Struct({
  choices: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        finish_reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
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
  usage: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        prompt_tokens: Schema.optionalKey(Schema.Number),
        completion_tokens: Schema.optionalKey(Schema.Number),
        prompt_tokens_details: Schema.optionalKey(
          Schema.NullOr(
            Schema.Struct({
              cached_tokens: Schema.optionalKey(Schema.Number)
            })
          )
        )
      })
    )
  ),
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
    Schema.NullOr(
      Schema.Struct({
        predicted_per_second: Schema.optionalKey(Schema.Number)
      })
    )
  )
})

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
      (ep) => ep.endsWith("/chat/completions") || ep.endsWith("/messages")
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
    const response = await fetchImpl(`${normalizedUrl}/models`, {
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
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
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

/**
 * Discover all chat-capable models across local Psionic servers, OpenAgents Cloud Gateway,
 * installed local Psionic Metal models, BYOK env keys, and other local chat servers.
 */
export interface DiscoveredCatalog {
  readonly models: ReadonlyArray<AvailableModelOption>
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
}

/**
 * Discover chat-capable models across local Psionic servers, OpenAgents Cloud Gateway,
 * installed local Psionic Metal models, BYOK env keys, and other local chat servers.
 */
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

  // 1. Already-running local PQ4A server (127.0.0.1:8093 psionic-qwen4-serve)
  if (includeLocal) {
    const flagshipResults = await Promise.all(
      FLAGSHIP_PSIONIC_PROBES.map(async (probe) => {
        const models = await probeOpenAiModels(probe.baseUrl, undefined, fetchImpl, 900)
        const props =
          models.length > 0 ? await probePsionicServerProps(8093, fetchImpl, 500) : undefined
        return { probe, models, props }
      })
    )
    for (const { probe, models, props } of flagshipResults) {
      for (const m of models) {
        const resolvedContextLimit = props?.contextWindowTokens ?? m.contextLimit
        const pq4aActive = isPq4aLoraPath(props?.activeLoraPath)
        const mergedAliases = [
          ...(m.aliases ?? []),
          ...(probe.aliases ?? []),
          ...(m.id && m.id !== "local/pq4a" ? [m.id] : [])
        ]
        catalog.push({
          id: "local/pq4a",
          label: pq4aActive
            ? "PQ4A — Psionic Qwen 4 Abliterated (Local · v24_L11_24)"
            : "PQ4A — Psionic Qwen 4 Abliterated (Local)",
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: probe.baseUrl,
          status: "live",
          ...(resolvedContextLimit !== undefined
            ? { contextLimit: resolvedContextLimit }
            : {}),
          ...(props?.maxSlots !== undefined ? { maxSlots: props.maxSlots } : {}),
          aliases: Array.from(new Set(mergedAliases))
        })
      }
    }
  }

  // 2. Cloud Gateway, BYOK env keys & persisted custom providers (gated via #capabilities/cloud)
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
    for (const item of cloudDiscovered.models) {
      catalog.push(item)
    }
  }

  // 3. Installed local PQ4A model ready to boot on demand (~/.openagents/bin + models)
  if (includeLocal) {
    const installedLocal = discoverInstalledLocalPsionicModels(homeDir)
    for (const spec of installedLocal) {
      const targetUrl = `http://127.0.0.1:${spec.port}/v1`
      const alreadyLive = catalog.some(
        (c) => c.baseUrl === targetUrl && c.provider === "psionic-pq4a"
      )
      if (alreadyLive) continue
      const specAliases = [
        "pq4a-local",
        "local/psionic-pq4a",
        "local/psionic-qwen4-abliterated",
        "pq4a",
        "qwen4-35b-a3b"
      ]
      catalog.push({
        id: spec.id,
        label: spec.label,
        provider: "psionic-pq4a",
        protocol: "openai",
        baseUrl: targetUrl,
        status: "local-installed",
        aliases: specAliases,
        localPsionic: spec
      })
    }

    // 4. Third-party local servers (Ollama/LM Studio — gated out of Psionic-only v0.2)
    if (cloudCapabilities.cloudEnabled) {
      const otherModels = await cloudCapabilities.probeThirdPartyLocalServers(
        fetchImpl,
        probeOpenAiModels
      )
      for (const item of otherModels) {
        catalog.push(item)
      }
    }
  }

  return { models: catalog, cloudAuth }
}

export async function discoverAvailableModels(
  options: ResolveEndpointOptions = {}
): Promise<ReadonlyArray<AvailableModelOption>> {
  const discovered = await discoverAvailableModelsDetailed(options)
  return discovered.models
}

/**
 * Resolve both the default live endpoint and the full available model catalog for `/model`.
 */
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
          ? (options.apiKey ??
              readEnv(env, "PSIONIC_API_KEY") ??
              readEnv(env, "OA_PSIONIC_ERGO_API_KEY"))
          : undefined
        const probed = await probeOpenAiModels(baseUrl, apiKey, fetchImpl, 2000)
        const model =
          options.model ?? readEnv(env, "PSIONIC_MODEL") ?? probed[0]?.id ?? "psionic-default"
        const endpoint: ChatEndpoint = apiKey
          ? { provider: "psionic", protocol: "openai", baseUrl, model, apiKey }
          : { provider: "psionic", protocol: "openai", baseUrl, model }
        const catalog: ReadonlyArray<AvailableModelOption> =
          probed.length > 0
            ? probed.map((m) => ({
                id: m.id,
                label: m.label,
                provider: "psionic",
                protocol: "openai",
                baseUrl,
                apiKey,
                status: "live",
                aliases: m.aliases
              }))
            : [
                {
                  id: model,
                  label: model,
                  provider: "psionic",
                  protocol: "openai",
                  baseUrl,
                  apiKey,
                  status: "live"
                }
              ]
        return { mode, endpoint, catalog }
      }

      const { models: catalog, cloudAuth } = await discoverAvailableModelsDetailed({
        ...options,
        mode,
        homeDir
      })
      const explicitModel = options.model ?? readEnv(env, "PSIONIC_MODEL")
      const preferredModel = explicitModel ?? savedPrefs?.model

      const bootAndReturn = async (
        matched: AvailableModelOption
      ): Promise<ResolvedChatSelection> => {
        if (matched.localPsionic && matched.status === "local-installed") {
          const baseUrl = await ensureLocalPsionicServer(matched.localPsionic, {
            onProgress: options.onProgress,
            fetchImpl,
            homeDir
          })
          const liveModels = await probeOpenAiModels(baseUrl, undefined, fetchImpl, 2000)
          const liveId =
            matched.localPsionic.kind === "pq4a" ? "local/pq4a" : (liveModels[0]?.id ?? matched.id)
          const provider = localPsionicProviderName(matched.localPsionic.kind)
          const updatedCatalog = catalog.map((item) =>
            item.id === matched.id
              ? {
                  ...item,
                  id: liveId,
                  provider,
                  status: "live" as const,
                  aliases: [...(item.aliases ?? []), matched.id]
                }
              : item
          )
          return {
            mode,
            cloudAuth,
            endpoint: {
              provider,
              protocol: "openai",
              baseUrl,
              model: liveId
            },
            catalog: updatedCatalog
          }
        }
        return { mode, cloudAuth, endpoint: optionToEndpoint(matched), catalog }
      }

      if (preferredModel) {
        if (!cloudCapabilities.cloudEnabled && explicitModel && !isSupportedLocalPq4aModel(explicitModel)) {
          throw new ChatProviderError({
            message: `Model '${explicitModel}' is not supported in Psionic Code v0.2. Only local PQ4A ('local/pq4a') is supported; PQ4A is required in this version.`
          })
        }
        const matched = matchCatalogModel(catalog, preferredModel)
        if (matched) {
          return bootAndReturn(matched)
        }
        if (explicitModel) {
          const knownCloud = resolveKnownCloudModel(explicitModel)
          if (knownCloud) {
            if (!cloudCapabilities.cloudEnabled) {
              throw new ChatProviderError({
                message: `Model '${knownCloud.id}' is not supported in Psionic Code v0.2. Only local PQ4A ('local/pq4a') is supported; PQ4A is required in this version.`
              })
            }
            if (cloudAuth && mode !== "local") {
              return {
                mode,
                cloudAuth,
                endpoint: buildOpenAgentsCloudEndpoint(cloudAuth, knownCloud.id, env),
                catalog
              }
            }
            throw new ChatProviderError({
              message:
                mode === "local"
                  ? `Model '${knownCloud.id}' (${knownCloud.label}) is an OpenAgents Cloud model and unavailable in --local mode. Re-run with --cloud or --mode auto.`
                  : `Model '${knownCloud.id}' (${knownCloud.label}) requires OpenAgents Cloud login. Run \`psi login\` (or \`/login\` in chat) or set OPENAGENTS_TOKEN.`
            })
          }
          const firstLive = catalog.find((c) => c.status !== "local-installed")
          if (firstLive) {
            return {
              mode,
              cloudAuth,
              endpoint: { ...optionToEndpoint(firstLive), model: explicitModel },
              catalog
            }
          }
        }
      }

      // Default selection priority:
      // 1. Already-running flagship local Psionic Metal server (8093 Qwen4, 18794 Inkling, 8091/8090/8081)
      if (mode !== "cloud") {
        const runningFlagship = catalog.find(
          (m) =>
            m.status === "live" &&
            m.provider.startsWith("psionic-") &&
            m.provider !== "psionic-pylon"
        )
        if (runningFlagship) {
          return { mode, cloudAuth, endpoint: optionToEndpoint(runningFlagship), catalog }
        }
      }

      // 2. Authenticated OpenAgents Cloud Gateway (prefer openagents/pq4a, then Gemini 4 Neon, etc.)
      if (mode !== "local") {
        for (const preferredId of OPENAGENTS_PREFERRED_MODELS) {
          const hit = catalog.find((m) => m.provider === "openagents" && m.id === preferredId)
          if (hit) return { mode, cloudAuth, endpoint: optionToEndpoint(hit), catalog }
        }
        const anyOpenAgents = catalog.find((m) => m.provider === "openagents")
        if (anyOpenAgents) {
          return { mode, cloudAuth, endpoint: optionToEndpoint(anyOpenAgents), catalog }
        }

        // 3. Any BYOK cloud provider
        const anyCloud = catalog.find((m) => m.status === "cloud")
        if (anyCloud) return { mode, cloudAuth, endpoint: optionToEndpoint(anyCloud), catalog }

        if (mode === "cloud") {
          throw new ChatProviderError({
            message:
              "Not logged in to OpenAgents Cloud (and no cloud API key set). " +
              "Run `psi login` (or `/login` in chat) to unlock OpenAgents Cloud models."
          })
        }
      }

      // 4. Installed flagship local Psionic Metal models (Qwen4 35B-A3B > Inkling 2 Mini)
      //    auto-booted on demand — preferred over tiny fallback Pylon models (e.g. 0.8B Qwen3.5).
      const firstInstalled = catalog.find((m) => m.localPsionic !== undefined)
      if (firstInstalled) {
        return bootAndReturn(firstInstalled)
      }

      // 5. Fallback to running local Pylon server (18197) or any other chat-capable local server
      const runningPylon = catalog.find(
        (m) => m.status === "live" && m.provider === "psionic-pylon"
      )
      if (runningPylon) {
        return { mode, cloudAuth, endpoint: optionToEndpoint(runningPylon), catalog }
      }

      const anyLive = catalog.find((m) => m.status === "live")
      if (anyLive) return { mode, cloudAuth, endpoint: optionToEndpoint(anyLive), catalog }

      throw new ChatProviderError({
        message: cloudCapabilities.cloudEnabled
          ? "No chat-capable inference endpoint found. Run `psi login` for OpenAgents Cloud, " +
            "start a local Psionic server, pass --base-url <url>, or set ANTHROPIC_API_KEY / OPENAI_API_KEY."
          : "PQ4A is required in Psionic Code v0.2. Run `psionic-code setup` or `psionic-code models install pq4a`, " +
            "or start psionic-qwen4-serve on http://127.0.0.1:8093/v1."
      })
    },
    catch: (error) =>
      error instanceof ChatProviderError
        ? error
        : new ChatProviderError({
            message: error instanceof Error ? error.message : String(error)
          })
  })

/**
 * Resolve a single live chat endpoint (fast-paths directly to local 127.0.0.1:8093 when
 * local PQ4A/Qwen4 is requested and already warm, skipping unrelated port/cloud probes).
 */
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
    const wantsPq4a =
      requestedModel === undefined || isSupportedLocalPq4aModel(requestedModel)
    const canFastPath = !explicitUrl && (options.mode === "local" || wantsPq4a) && wantsPq4a

    if (!canFastPath) {
      return resolveChatSelection(options).pipe(Effect.map((selection) => selection.endpoint))
    }

    const fetchImpl = options.fetchImpl ?? fetch
    return Effect.tryPromise({
      try: async (): Promise<ChatEndpoint | undefined> => {
        const props = await probePsionicServerProps(8093, fetchImpl, 250)
        if (!props) return undefined
        return {
          provider: "psionic-pq4a",
          protocol: "openai",
          baseUrl: "http://127.0.0.1:8093/v1",
          model: "local/pq4a",
          ...(props.contextWindowTokens !== undefined
            ? { contextLimit: props.contextWindowTokens }
            : {}),
          ...(props.maxSlots !== undefined ? { maxSlots: props.maxSlots } : {})
        }
      },
      catch: () => undefined
    }).pipe(
      Effect.catch(() => Effect.succeed(undefined)),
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
  readonly argumentsDelta?: string | undefined
  readonly thoughtSignature?: string | undefined
  readonly thoughtSignatureModelId?: string | undefined
}

export interface ParsedSseStreamError {
  readonly type?: string | undefined
  readonly message: string
  readonly status?: number | undefined
  readonly overloaded: boolean
}

export interface ParsedSseChunk {
  readonly delta?: string | undefined
  readonly reasoningDelta?: string | undefined
  readonly thoughtSignature?: string | undefined
  readonly thoughtSignatureModelId?: string | undefined
  readonly toolCallDeltas?: ReadonlyArray<ParsedToolCallDelta> | undefined
  readonly toolCallBlockStoppedIndex?: number | undefined
  readonly usage?: ChatUsage | undefined
  readonly serverTokPerSec?: number | undefined
  readonly serverTtftMs?: number | undefined
  readonly serverAvgAccept?: number | undefined
  readonly harness?: ChatHarnessMetrics | undefined
  readonly finishReason?: string | undefined
  readonly done?: boolean | undefined
  readonly streamError?: ParsedSseStreamError | undefined
}

function nonEmptyString(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") return undefined
  return value.length > 0 ? value : undefined
}

export function isGeminiThoughtSignatureEndpoint(
  endpoint: Pick<ChatEndpoint, "model" | "baseUrl">
): boolean {
  const normalizedModel = normalizeThoughtSignatureModelId(endpoint.model)
  if (normalizedModel.startsWith("google/gemini-") || normalizedModel.includes("gemini")) {
    return true
  }
  const lowerUrl = endpoint.baseUrl.toLowerCase()
  return lowerUrl.includes("googleapis.com")
}

/**
 * Parse a single SSE `data:` payload line for OpenAI-compatible or Anthropic streams.
 */
export function parseSseDataPayload(
  protocol: ChatWireProtocol,
  rawData: string
): ParsedSseChunk | undefined {
  const trimmed = rawData.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed === "[DONE]") return { done: true }

  let rawJson: unknown
  try {
    rawJson = JSON.parse(trimmed)
  } catch {
    return undefined
  }

  // Detect mid-stream SSE error frames (e.g. Anthropic `overloaded_error` / HTTP 529 or OpenAI/Psionic error JSON)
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
      const errMessage =
        typeof errObj?.message === "string" && errObj.message.trim().length > 0
          ? errObj.message.trim()
          : typeof rec.message === "string" && rec.message.trim().length > 0
            ? rec.message.trim()
            : errType ?? "Stream error"
      const overloaded =
        numericStatus === 529 ||
        numericStatus === 503 ||
        numericStatus === 429 ||
        errType === "overloaded_error" ||
        /overload|529|temporarily unavailable|server busy|capacity/i.test(errMessage)
      return {
        streamError: {
          ...(errType !== undefined ? { type: errType } : {}),
          message: errMessage,
          ...(numericStatus !== undefined ? { status: numericStatus } : {}),
          overloaded
        }
      }
    }
  }

  if (protocol === "anthropic") {
    const decoded = Schema.decodeUnknownOption(AnthropicSsePayload)(rawJson)
    if (Option.isNone(decoded)) return undefined
    const payload = decoded.value
    if (payload.type === "message_start" && payload.message?.usage) {
      const u = payload.message.usage
      const cached = u.cache_read_input_tokens ?? 0
      const created = u.cache_creation_input_tokens ?? 0
      const totalInput = (u.input_tokens ?? 0) + cached + created
      const outUsage: ChatUsage =
        cached > 0
          ? {
              inputTokens: totalInput,
              outputTokens: u.output_tokens ?? 0,
              cachedInputTokens: cached
            }
          : {
              inputTokens: totalInput,
              outputTokens: u.output_tokens ?? 0
            }
      return { usage: outUsage }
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
      return {
        toolCallBlockStoppedIndex: payload.index ?? 0
      }
    }
    if (payload.type === "message_delta") {
      const finishReason = nonEmptyString(payload.delta?.stop_reason)
      const u = payload.usage
      const out: {
        usage?: ChatUsage
        finishReason?: string
      } = {}
      if (u && (u.output_tokens !== undefined || u.input_tokens !== undefined)) {
        const cached = u.cache_read_input_tokens ?? 0
        const created = u.cache_creation_input_tokens ?? 0
        const totalInput = (u.input_tokens ?? 0) + cached + created
        out.usage =
          cached > 0
            ? {
                inputTokens: totalInput,
                outputTokens: u.output_tokens ?? 0,
                cachedInputTokens: cached
              }
            : {
                inputTokens: totalInput,
                outputTokens: u.output_tokens ?? 0
              }
      }
      if (finishReason !== undefined) {
        out.finishReason = finishReason
      }
      return out.usage !== undefined || out.finishReason !== undefined ? out : undefined
    }
    if (payload.type === "message_stop") return { done: true }
    return undefined
  }

  const decoded = Schema.decodeUnknownOption(OpenAiSsePayload)(rawJson)
  if (Option.isNone(decoded)) return undefined
  const payload = decoded.value
  const choice0 = payload.choices?.[0]
  const finishReason = nonEmptyString(choice0?.finish_reason)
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
            id: typeof tc.id === "string" && tc.id.length > 0 ? tc.id : undefined,
            name:
              typeof tc.function?.name === "string" && tc.function.name.length > 0
                ? tc.function.name
                : undefined,
            argumentsDelta:
              typeof tc.function?.arguments === "string" ? tc.function.arguments : undefined,
            thoughtSignature: tcSignature,
            thoughtSignatureModelId: tcSignatureModelId
          }
        })
      : undefined
  const rawUsage = payload.usage
  let usage: ChatUsage | undefined
  if (
    rawUsage &&
    rawUsage.prompt_tokens !== undefined &&
    rawUsage.completion_tokens !== undefined
  ) {
    const cachedTokens = rawUsage.prompt_tokens_details?.cached_tokens
    usage =
      cachedTokens !== undefined
        ? {
            inputTokens: rawUsage.prompt_tokens,
            outputTokens: rawUsage.completion_tokens,
            cachedInputTokens: cachedTokens
          }
        : {
            inputTokens: rawUsage.prompt_tokens,
            outputTokens: rawUsage.completion_tokens
          }
  }

  const serverTokPerSec =
    payload.psionic_metrics?.decodeTokPerSec ?? payload.timings?.predicted_per_second
  const serverTtftMs = payload.psionic_metrics?.ttftMs
  const serverAvgAccept = payload.psionic_metrics?.avgAccept
  const rawHarness = payload.psionic_harness
  let harness: ChatHarnessMetrics | undefined
  if (rawHarness && typeof rawHarness.profile === "string" && rawHarness.profile.length > 0) {
    interface MutableHarnessMetrics {
      profile: string
      steps?: number
      loopsCaught: number
      rewinds: number
      indentMasks: number
      closeNudges: number
      minPActive?: boolean
      closePeakProb?: number
      marginEma?: number
      gdnMinRank?: number
      gdnOscMax?: number
    }
    const parsedHarness: MutableHarnessMetrics = {
      profile: rawHarness.profile,
      loopsCaught: rawHarness.loops_caught ?? 0,
      rewinds: rawHarness.rewinds ?? 0,
      indentMasks: rawHarness.indent_masks ?? 0,
      closeNudges: rawHarness.close_nudges ?? 0
    }
    if (rawHarness.steps !== undefined) parsedHarness.steps = rawHarness.steps
    if (rawHarness.min_p_active !== undefined) parsedHarness.minPActive = rawHarness.min_p_active
    if (rawHarness.close_peak_prob !== undefined) {
      parsedHarness.closePeakProb = rawHarness.close_peak_prob
    }
    if (rawHarness.margin_ema !== undefined) parsedHarness.marginEma = rawHarness.margin_ema
    if (rawHarness.gdn_min_rank !== undefined) parsedHarness.gdnMinRank = rawHarness.gdn_min_rank
    if (rawHarness.gdn_osc_max !== undefined) parsedHarness.gdnOscMax = rawHarness.gdn_osc_max
    harness = parsedHarness
  }

  if (
    text === undefined &&
    reasoning === undefined &&
    deltaThoughtSignature === undefined &&
    toolCallDeltas === undefined &&
    usage === undefined &&
    finishReason === undefined &&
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
    serverTokPerSec,
    serverTtftMs,
    serverAvgAccept,
    harness
  } satisfies ParsedSseChunk
}

const OPEN_THINK_TAG = "<think>"
const CLOSE_THINK_TAG = "</think>"

function trailingTagPrefixLength(text: string, tag: string): number {
  const maxCheck = Math.min(text.length, tag.length - 1)
  for (let len = maxCheck; len > 0; len -= 1) {
    if (text.endsWith(tag.slice(0, len))) return len
  }
  return 0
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
 * Stateful streaming splitter that extracts inline `<think>...</think>` spans
 * from `delta.content` chunks even when tags are split across SSE boundaries.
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
          const openIdx = pending.indexOf(OPEN_THINK_TAG)
          if (openIdx !== -1) {
            if (openIdx > 0) {
              out.push({ kind: "delta", text: pending.slice(0, openIdx) })
            }
            pending = pending.slice(openIdx + OPEN_THINK_TAG.length)
            inThink = true
            continue
          }
          const keep = trailingTagPrefixLength(pending, OPEN_THINK_TAG)
          const safeLen = pending.length - keep
          if (safeLen > 0) {
            out.push({ kind: "delta", text: pending.slice(0, safeLen) })
            pending = pending.slice(safeLen)
          }
          break
        }

        const closeIdx = pending.indexOf(CLOSE_THINK_TAG)
        if (closeIdx !== -1) {
          if (closeIdx > 0) {
            out.push({ kind: "reasoning", text: pending.slice(0, closeIdx) })
          }
          pending = pending.slice(closeIdx + CLOSE_THINK_TAG.length)
          inThink = false
          continue
        }
        const keep = trailingTagPrefixLength(pending, CLOSE_THINK_TAG)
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
  if (!isGeminiTarget || !signature || signature.length === 0) return false
  if (!signatureModelId || signatureModelId.length === 0) return true
  const normalizedSigModel = normalizeThoughtSignatureModelId(signatureModelId)
  if (!normalizedSigModel || !targetModelId) return true
  return normalizedSigModel === targetModelId
}

export function splitSystemPromptAtDynamicBoundary(systemPrompt: string): {
  readonly staticPart: string
  readonly dynamicPart: string
} {
  const idx = systemPrompt.indexOf(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
  if (idx === -1) {
    return { staticPart: systemPrompt.trim(), dynamicPart: "" }
  }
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
  if (staticPart.length === 0) return dynamicPart
  if (dynamicPart.length === 0) return staticPart
  return `${staticPart}\n\n${dynamicPart}`
}

export const DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES = 8
export const DEFAULT_MAX_ACTIVE_IMAGES = 4

/**
 * Returns `true` when the target endpoint/model supports native multimodal image input
 * (`image_url` on OpenAI-compatible gateways or `image` blocks on Anthropic).
 */
export function isVisionCapableEndpoint(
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
  const hasExplicitVisionTag = /(?:^|[-_/:])(?:vl|vision|multimodal)(?:$|[-_/:])/.test(modelLow)
  if (hasExplicitVisionTag) return true
  if (
    modelLow.includes("pq4a") ||
    modelLow.includes("psionic-qwen") ||
    modelLow.includes("inkling") ||
    modelLow.includes("nemotron") ||
    modelLow.includes("deepseek")
  ) {
    return false
  }
  if (
    modelLow.includes("gemini") ||
    modelLow.includes("neon") ||
    modelLow.includes("carbon") ||
    modelLow.includes("claude") ||
    providerLow === "anthropic" ||
    /(?:^|\/)(?:gpt-4o|gpt-4\.1|gpt-5|o3|o4)/.test(modelLow)
  ) {
    return true
  }
  return false
}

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
  const isGeminiTarget =
    targetEndpoint !== undefined && isGeminiThoughtSignatureEndpoint(targetEndpoint)
  const targetModelId = targetEndpoint
    ? normalizeThoughtSignatureModelId(targetEndpoint.model)
    : ""
  const targetSupportsVision =
    targetEndpoint === undefined ? true : isVisionCapableEndpoint(targetEndpoint)

  const preparedMessages = !targetSupportsVision
    ? stripImagesOutsideActiveWindow(messages, {
        maxRecentMessages: 0,
        maxActiveImages: 0,
        reason: "text_only_model"
      })
    : stripImagesOutsideActiveWindow(messages, {
        maxRecentMessages:
          multimodalOptions?.maxActiveImageMessages ?? DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES,
        maxActiveImages: multimodalOptions?.maxActiveImages ?? DEFAULT_MAX_ACTIVE_IMAGES,
        reason: "stale_window"
      })

  const out: Array<object> = []
  let pendingToolImages: Array<{
    readonly toolName: string
    readonly image: ChatImageAttachment
  }> = []

  const buildPendingToolImageParts = (): Array<object> => {
    const parts: Array<object> = []
    for (const entry of pendingToolImages) {
      const label = entry.image.label?.trim() || entry.toolName
      parts.push({
        type: "text",
        text: `[Attached image from ${entry.toolName}: ${label}]`
      })
      parts.push({
        type: "image_url",
        image_url: {
          url: `data:${entry.image.mediaType};base64,${entry.image.dataBase64}`
        }
      })
    }
    return parts
  }

  const flushPendingToolImages = (): void => {
    if (pendingToolImages.length === 0) return
    out.push({
      role: "user",
      content: buildPendingToolImageParts()
    })
    pendingToolImages = []
  }

  for (const m of preparedMessages) {
    if (m.role !== "tool" && m.role !== "user" && pendingToolImages.length > 0) {
      flushPendingToolImages()
    }
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      const wireToolCalls: ReadonlyArray<OpenAiWireToolCall> = m.toolCalls.map((tc) => {
        const wireCall: OpenAiWireToolCall = {
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: tc.arguments }
        }
        if (
          shouldReplayThoughtSignature(
            tc.thoughtSignature,
            tc.thoughtSignatureModelId,
            isGeminiTarget,
            targetModelId
          )
        ) {
          wireCall.extra_content = {
            google: {
              thought_signature: tc.thoughtSignature
            }
          }
        }
        return wireCall
      })
      const base: OpenAiAssistantToolCallMessage = {
        role: "assistant",
        content: m.content.length > 0 ? m.content : null,
        tool_calls: wireToolCalls
      }
      if (preserveReasoning && m.reasoningContent && m.reasoningContent.length > 0) {
        base.reasoning_content = m.reasoningContent
      }
      if (
        shouldReplayThoughtSignature(
          m.thoughtSignature,
          m.thoughtSignatureModelId,
          isGeminiTarget,
          targetModelId
        )
      ) {
        base.extra_content = {
          google: {
            thought_signature: m.thoughtSignature
          }
        }
      }
      out.push(base)
      continue
    }
    if (m.role === "assistant") {
      const hasReasoning =
        preserveReasoning && m.reasoningContent !== undefined && m.reasoningContent.length > 0
      const hasSig = shouldReplayThoughtSignature(
        m.thoughtSignature,
        m.thoughtSignatureModelId,
        isGeminiTarget,
        targetModelId
      )
      if (hasReasoning || hasSig) {
        const msg: {
          readonly role: "assistant"
          readonly content: string
          reasoning_content?: string
          extra_content?: { readonly google: { readonly thought_signature: string } }
        } = {
          role: "assistant",
          content: m.content
        }
        if (hasReasoning && m.reasoningContent) {
          msg.reasoning_content = m.reasoningContent
        }
        if (hasSig) {
          msg.extra_content = {
            google: {
              thought_signature: m.thoughtSignature
            }
          }
        }
        out.push(msg)
        continue
      }
    }
    if (m.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: m.toolCallId ?? "call_0",
        content: m.content
      })
      if (m.images && m.images.length > 0) {
        for (const image of m.images) {
          pendingToolImages.push({
            toolName: m.toolName ?? "read_image",
            image
          })
        }
      }
      continue
    }
    if (m.role === "system") {
      out.push({ role: "system", content: stripSystemPromptDynamicBoundary(m.content) })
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
        if (m.images && m.images.length > 0) {
          for (const img of m.images) {
            parts.push({
              type: "image_url",
              image_url: { url: `data:${img.mediaType};base64,${img.dataBase64}` }
            })
          }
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

const ToolInputRecordJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))

function parseToolInputRecord(raw: string): Readonly<Record<string, Schema.Json>> {
  const decoded = Schema.decodeOption(ToolInputRecordJson)(raw)
  return Option.isSome(decoded) ? decoded.value : {}
}

interface AnthropicCacheControl {
  readonly type: "ephemeral"
}

interface AnthropicSystemBlock {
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
  tool_choice?: { readonly type: "none" | "auto" }
  thinking?: { readonly type: "enabled"; readonly budget_tokens: number }
}

interface OpenAiWireTool {
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly description: string
    readonly parameters: ToolWireDefinition["parameters"]
  }
}

interface OpenAiRequestBody {
  readonly model: string
  readonly max_tokens: number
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
  reasoning_effort?: ReasoningEffortProfile | "max"
  in_place_effort?: boolean
  anchor_effort?: ReasoningEffortProfile
  coax_symbols?: PsionicCoaxSymbolsPayload
  decoder_harness?: DecoderHarnessProfile
}

export function serializeAnthropicSystemBlocks(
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

interface AnthropicContentBlock {
  readonly type: string
  [key: string]: unknown
}

interface AnthropicWireMessage {
  readonly role: "user" | "assistant"
  readonly content: Array<AnthropicContentBlock>
}

export function serializeAnthropicMessages(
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
      // Keep tool_result blocks ahead of trailing text blocks when merging adjacent user turns
      const isToolResult = (b: AnthropicContentBlock): boolean => b.type === "tool_result"
      const merged = [...prev.content, ...blocks]
      const toolResults = merged.filter(isToolResult)
      const nonToolResults = merged.filter((b) => !isToolResult(b))
      prev.content.length = 0
      prev.content.push(...toolResults, ...nonToolResults)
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
        const resultBlocks: Array<AnthropicContentBlock> = [
          { type: "text", text: m.content.length > 0 ? m.content : " " },
          ...m.images.map((img) => ({
            type: "image",
            source: {
              type: "base64",
              media_type: img.mediaType,
              data: img.dataBase64
            }
          }))
        ]
        pushUserBlocks([
          {
            type: "tool_result",
            tool_use_id: m.toolCallId ?? "call_0",
            content: resultBlocks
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
        userBlocks.push({
          type: "image",
          source: {
            type: "base64",
            media_type: img.mediaType,
            data: img.dataBase64
          }
        })
      }
    }
    userBlocks.push({ type: "text", text: m.content.length > 0 ? m.content : " " })
    pushUserBlocks(userBlocks)
  }

  // Attach an ephemeral prompt-cache breakpoint on the final user message block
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

interface MutableToolCallAccumulator {
  id: string
  name: string
  arguments: string
  thoughtSignature?: string | undefined
  thoughtSignatureModelId?: string | undefined
}

const RETRYABLE_HTTP_STATUSES = new Set([408, 409, 429, 500, 502, 503, 504, 529])
const OVERLOAD_HTTP_STATUSES = new Set([429, 503, 529])
const DEFAULT_PROVIDER_MAX_RETRIES = 5
const HARD_PROVIDER_MAX_RETRIES = 10
const DEFAULT_PROVIDER_BASE_DELAY_MS = 500
const DEFAULT_PROVIDER_MAX_DELAY_MS = 32_000
const MAX_RETRY_AFTER_MS = 60_000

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
  readonly fallbackEndpoints?: ReadonlyArray<ChatEndpoint> | undefined
  /**
   * When enabled (`true` by default for mid-stream SSE 529/overload frames; opt-in `true` for
   * terminal HTTP 529), falls back to a single non-streaming (`stream: false`) JSON completion
   * request when streaming hits an overload / 529 error before emitting output.
   */
  readonly nonStreamingFallbackOnOverload?: boolean | undefined
  readonly refreshAuth?: (() => Promise<string | undefined>) | undefined
  readonly onRetry?: ((info: ProviderRetryNotice) => void) | undefined
}

/**
 * Zero-retry preset for background side-inference calls (compaction summaries, subagent
 * summaries, prompt hooks, memory extraction, ghost suggestions) to prevent 529 retry
 * amplification against local Psionic servers.
 */
export const BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS: ProviderRetryOptions = Object.freeze({
  maxRetries: 0,
  baseDelayMs: 0,
  maxDelayMs: 0,
  fallbackEndpoints: [],
  nonStreamingFallbackOnOverload: false
})

/**
 * Construct capped retry options for background side-inference calls (`maxRetries: 0` by
 * default, or at most `1` when `allowSingleRetry: true` is explicitly opted in).
 */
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

/**
 * Returns `true` for native local Psionic provider names (strictly excluding cloud, BYOK,
 * Ollama, and LM Studio providers).
 */
export function isLocalPsionicProviderName(provider: string): boolean {
  const low = provider.trim().toLowerCase()
  return low === "local" || low.startsWith("psionic-")
}

/**
 * Resolve validated secondary local Psionic fallback endpoints (e.g. `:8093` PQ4A -> `:18794`
 * Inkling -> `:8091` Ergo -> `:18197` Pylon) from a discovered model catalog.
 *
 * Enforces strict loopback URL validation (`isStrictLoopbackUrl`) and Psionic-only provider
 * checks so local failover can never accidentally route to cloud, BYOK, Ollama, or LM Studio.
 */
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

  const primaryKey = `${normalizeBaseUrl(primary.baseUrl).toLowerCase()}|${primary.model.toLowerCase()}`
  const seen = new Set<string>([primaryKey])
  const result: Array<ChatEndpoint> = []

  const tryAddOption = (opt: AvailableModelOption | undefined, requireLive: boolean): void => {
    if (!opt || result.length >= maxFallbacks) return
    if (requireLive && opt.status !== "live") return
    if (!isLocalPsionicProviderName(opt.provider)) return
    if (!isStrictLoopbackUrl(opt.baseUrl)) return
    const key = `${normalizeBaseUrl(opt.baseUrl).toLowerCase()}|${opt.id.toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    result.push(optionToEndpoint(opt))
  }

  if (options.explicitFallbackModel && options.explicitFallbackModel.trim().length > 0) {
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

/**
 * Build foreground `ProviderRetryOptions` for `ChatSession`, automatically wiring validated
 * local Psionic `fallbackEndpoints` and non-streaming overload fallback.
 */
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
  const seen = new Set<string>([
    `${normalizeBaseUrl(input.primaryEndpoint.baseUrl).toLowerCase()}|${input.primaryEndpoint.model.toLowerCase()}`
  ])

  for (const ep of input.explicitFallbackEndpoints ?? []) {
    assertLocalPsionicEndpointUrl(ep.baseUrl, { context: "explicit fallback endpoint" })
    const key = `${normalizeBaseUrl(ep.baseUrl).toLowerCase()}|${ep.model.toLowerCase()}`
    if (!seen.has(key)) {
      seen.add(key)
      fallbacks.push(ep)
    }
  }

  if (input.catalog && input.catalog.length > 0) {
    const discovered = resolveLocalPsionicFallbackEndpoints(input.primaryEndpoint, input.catalog, {
      explicitFallbackModel: input.explicitFallbackModel
    })
    for (const ep of discovered) {
      const key = `${normalizeBaseUrl(ep.baseUrl).toLowerCase()}|${ep.model.toLowerCase()}`
      if (!seen.has(key)) {
        seen.add(key)
        fallbacks.push(ep)
      }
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
  readonly text: string
  readonly reasoning: string
  readonly toolCalls: ReadonlyArray<ChatToolCall>
  readonly usage?: ChatUsage | undefined
  readonly metrics?: ChatTurnMetrics | undefined
  readonly finishReason?: string | undefined
  readonly thoughtSignature?: string | undefined
  readonly thoughtSignatureModelId?: string | undefined
}

/**
 * Parse a non-streaming (`stream: false`) OpenAI-compatible or Anthropic JSON completion
 * response into normalized text, reasoning, tool calls, usage, and finish metadata.
 */
export function parseNonStreamingCompletionResponse(
  protocol: ChatWireProtocol,
  rawJson: unknown,
  endpointModel: string,
  elapsedMs: number = 1,
  tools?: ReadonlyArray<ToolWireDefinition> | undefined
): NonStreamingChatTurnResult | undefined {
  if (typeof rawJson !== "object" || rawJson === null || Array.isArray(rawJson)) {
    return undefined
  }
  const rec = rawJson as Record<string, unknown>
  const normalizedModel = normalizeThoughtSignatureModelId(endpointModel) || endpointModel

  if (protocol === "anthropic") {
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
      } else if (block.type === "tool_use" && typeof block.name === "string" && block.name.length > 0) {
        const id = typeof block.id === "string" && block.id.length > 0 ? block.id : `call_${toolCalls.length}`
        const argsStr =
          typeof block.input === "string"
            ? block.input
            : JSON.stringify(block.input ?? {})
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
    const outTok = usage?.outputTokens ?? Math.max(1, Math.round((text.length + reasoning.length) / 4))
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

  // OpenAI-compatible / Local Psionic response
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

  if (rawText.includes("<think>")) {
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
      if (name.length === 0) continue
      const id = typeof tc.id === "string" && tc.id.length > 0 ? tc.id : `call_${i}`
      const args =
        typeof fn?.arguments === "string" && fn.arguments.trim().length > 0
          ? fn.arguments
          : "{}"
      toolCalls.push({ id, name, arguments: args })
    }
  }

  const rawUsage =
    typeof rec.usage === "object" && rec.usage !== null
      ? (rec.usage as Record<string, unknown>)
      : undefined
  let usage: ChatUsage | undefined
  if (
    rawUsage &&
    typeof rawUsage.prompt_tokens === "number" &&
    typeof rawUsage.completion_tokens === "number"
  ) {
    const details =
      typeof rawUsage.prompt_tokens_details === "object" && rawUsage.prompt_tokens_details !== null
        ? (rawUsage.prompt_tokens_details as Record<string, unknown>)
        : undefined
    const cached =
      typeof details?.cached_tokens === "number" ? details.cached_tokens : undefined
    usage =
      cached !== undefined
        ? {
            inputTokens: rawUsage.prompt_tokens,
            outputTokens: rawUsage.completion_tokens,
            cachedInputTokens: cached
          }
        : {
            inputTokens: rawUsage.prompt_tokens,
            outputTokens: rawUsage.completion_tokens
          }
  }

  let finishReason = typeof choice0?.finish_reason === "string" ? choice0.finish_reason : undefined
  if (toolCalls.length === 0 && rawText.includes("<tool_call>")) {
    const toolParamTypes =
      tools && tools.length > 0 ? extractQwen4ToolParamTypes(tools) : undefined
    const parsedXml = parsePsionicQwen4XmlToolCalls(rawText, toolParamTypes)
    if (parsedXml.mutated) {
      rawText = parsedXml.cleanedContent
      for (const tc of parsedXml.toolCalls) {
        toolCalls.push({
          id: tc.id,
          name: tc.name,
          arguments: tc.argumentsJson
        })
      }
      if (finishReason === "stop" || finishReason === "eos" || finishReason === undefined) {
        finishReason = "tool_calls"
      }
    }
  }
  const safeElapsed = Math.max(1, Math.round(elapsedMs))
  const outTok =
    usage?.outputTokens ?? Math.max(1, Math.round((rawText.length + reasoning.length) / 4))
  const metrics: ChatTurnMetrics = {
    tokensPerSecond: Math.round((outTok / Math.max(0.01, safeElapsed / 1000)) * 10) / 10,
    outputTokens: outTok,
    elapsedMs: safeElapsed,
    estimated: usage === undefined
  }

  return {
    text: rawText,
    reasoning,
    toolCalls,
    ...(usage !== undefined ? { usage } : {}),
    metrics,
    ...(finishReason !== undefined ? { finishReason } : {})
  }
}

/**
 * Execute a non-streaming (`stream: false`) completion request as a direct helper or as a
 * fallback when SSE streaming fails with HTTP 529 / mid-stream overload.
 */
export function requestNonStreamingChatTurn(
  endpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  options: {
    readonly tools?: ReadonlyArray<ToolWireDefinition> | undefined
    readonly toolChoice?: "auto" | "none" | undefined
    readonly decoderHarness?: DecoderHarnessProfile | undefined
    readonly reasoningEffort?: ReasoningEffortProfile | undefined
    readonly workspaceSnippets?: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined
    readonly sessionId?: string | undefined
    readonly signal?: AbortSignal | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<NonStreamingChatTurnResult, ChatProviderError> {
  return Effect.tryPromise({
    try: async () => {
      assertLocalPsionicEndpointUrl(endpoint.baseUrl, { context: "non-streaming completion" })
      const fetchImpl = options.fetchImpl ?? fetch
      const spec = buildProviderRequestSpec(
        endpoint,
        messages,
        options.tools ?? [],
        options.toolChoice,
        options.decoderHarness,
        options.reasoningEffort,
        options.workspaceSnippets,
        false,
        options.sessionId
      )
      const startedAt = performance.now()
      const res = await fetchImpl(spec.url, {
        method: "POST",
        headers: spec.headers,
        body: spec.body,
        ...(options.signal ? { signal: options.signal } : {})
      })
      if (!res.ok) {
        const errorText = await res.text().catch(() => "")
        throw new ChatProviderError({
          provider: endpoint.provider,
          status: res.status,
          message: `${endpoint.provider} returned HTTP ${res.status}${errorText ? `: ${errorText.slice(0, 240)}` : ""}`
        })
      }
      const json: unknown = await res.json()
      const parsed = parseNonStreamingCompletionResponse(
        endpoint.protocol,
        json,
        endpoint.model,
        performance.now() - startedAt,
        options.tools
      )
      if (!parsed) {
        throw new ChatProviderError({
          provider: endpoint.provider,
          message: `${endpoint.provider} returned an unparseable non-streaming completion payload.`
        })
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
  /**
   * Non-system messages collected during the aborted turn so far (typically starting with the
   * user's prompt message, followed by any completed assistant/tool rounds and optional partial
   * assistant message).
   */
  readonly turnEntries: ReadonlyArray<ChatMessage>
  /** Partial assistant text streamed before abort (if not already present at tail of `turnEntries`). */
  readonly partialAssistantText?: string | undefined
  /** Partial reasoning streamed before abort. */
  readonly partialAssistantReasoning?: string | undefined
  /** Dangling assistant tool calls emitted before abort (if not already present at tail of `turnEntries`). */
  readonly partialToolCalls?: ReadonlyArray<ChatToolCall> | undefined
  /** Optional custom interrupted tool result content (defaults to `INTERRUPTED_TOOL_RESULT_CONTENT`). */
  readonly interruptedResultText?: string | undefined
  /** Append a short `[Request interrupted by user]` assistant notice if no assistant output existed yet. */
  readonly includeUserInterruptNote?: boolean | undefined
}

export interface AbortedTurnCommitResult {
  /** Structurally valid non-system messages ready to commit to `session.history`. */
  readonly committedMessages: ReadonlyArray<ChatMessage>
  /** Tool call IDs for which synthetic interrupted `role: "tool"` results were generated. */
  readonly synthesizedToolCallIds: ReadonlyArray<string>
  /** Count of tool calls that already had completed `role: "tool"` results. */
  readonly preservedToolResultCount: number
  /** Whether partial assistant content (text, reasoning, or tool calls) was preserved. */
  readonly preservedPartialAssistant: boolean
}

/**
 * Build a structurally valid partial history commit after a mid-turn user abort (`Esc`/`Ctrl+C`)
 * (`R2-01` / `S6-36`).
 *
 * Guarantees strict OpenAI & Anthropic `tool_use` / `tool_result` pairing invariants:
 * - Preserves completed tool rounds and partial streamed assistant output.
 * - Synthesizes `[Request interrupted by user for tool use]` `role: "tool"` blocks for EVERY
 *   dangling `tool_use` call lacking a real tool result.
 * - Strips accidental `system` entries and orphaned `role: "tool"` messages.
 */
export function buildAbortedTurnHistoryCommit(
  input: AbortedTurnCommitInput
): AbortedTurnCommitResult {
  const interruptedText = input.interruptedResultText?.trim() || INTERRUPTED_TOOL_RESULT_CONTENT
  const working: Array<ChatMessage> = input.turnEntries
    .filter((m) => m.role !== "system")
    .map((m) => ({ ...m }))

  const partialText = input.partialAssistantText ?? ""
  const partialReasoning = input.partialAssistantReasoning ?? ""
  const partialCalls = input.partialToolCalls ?? []
  const hasPartial =
    partialText.length > 0 || partialReasoning.length > 0 || partialCalls.length > 0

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
      const partialMsg: {
        role: "assistant"
        content: string
        reasoningContent?: string
        toolCalls?: ReadonlyArray<ChatToolCall>
      } = {
        role: "assistant",
        content: partialText
      }
      if (partialReasoning.length > 0) {
        partialMsg.reasoningContent = partialReasoning
      }
      if (partialCalls.length > 0) {
        partialMsg.toolCalls = [...partialCalls]
      }
      working.push(partialMsg)
    }
    preservedPartialAssistant = true
  } else {
    preservedPartialAssistant = working.some((m) => m.role === "assistant")
  }

  const committed: Array<ChatMessage> = []
  const synthesizedToolCallIds: Array<string> = []
  let preservedToolResultCount = 0

  let i = 0
  while (i < working.length) {
    const msg = working[i]!
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const followingTools: Array<ChatMessage> = []
      let j = i + 1
      while (j < working.length && working[j]!.role === "tool") {
        followingTools.push(working[j]!)
        j += 1
      }
      const realResultsById = new Map<string, ChatMessage>()
      for (const toolMsg of followingTools) {
        if (toolMsg.toolCallId && !realResultsById.has(toolMsg.toolCallId)) {
          realResultsById.set(toolMsg.toolCallId, toolMsg)
        }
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
    if (msg.role === "tool") {
      // Orphaned tool result without preceding matching assistant tool_use — drop
      i += 1
      continue
    }
    committed.push(msg)
    i += 1
  }

  if (
    input.includeUserInterruptNote &&
    committed.length > 0 &&
    committed[committed.length - 1]!.role === "user"
  ) {
    committed.push({
      role: "assistant",
      content: USER_INTERRUPTED_TURN_NOTE
    })
  }

  return {
    committedMessages: committed,
    synthesizedToolCallIds,
    preservedToolResultCount,
    preservedPartialAssistant
  }
}

export function isRetryableHttpStatus(status: number | undefined): boolean {
  return status !== undefined && RETRYABLE_HTTP_STATUSES.has(status)
}

export function isRetryableNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  if (err.name === "AbortError") return false
  const text = `${err.name} ${err.message} ${String((err as { code?: unknown }).code ?? "")}`
  return /ECONNRESET|ETIMEDOUT|EPIPE|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|UND_ERR_SOCKET|fetch failed|network|socket hang up/i.test(
    text
  )
}

export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs: number = Date.now()
): number | undefined {
  if (!headerValue) return undefined
  const trimmed = headerValue.trim()
  if (trimmed.length === 0) return undefined
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number.parseFloat(trimmed)
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.round(secs * 1000))
    }
    return undefined
  }
  const dateMs = Date.parse(trimmed)
  if (Number.isFinite(dateMs)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, dateMs - nowMs))
  }
  return undefined
}

export function computeRetryDelayMs(
  attempt: number,
  options: {
    readonly retryAfterMs?: number | undefined
    readonly baseDelayMs?: number | undefined
    readonly maxDelayMs?: number | undefined
    readonly jitterFactor?: number | undefined
  } = {}
): number {
  const base = Math.max(0, options.baseDelayMs ?? DEFAULT_PROVIDER_BASE_DELAY_MS)
  const cap = Math.max(base, options.maxDelayMs ?? DEFAULT_PROVIDER_MAX_DELAY_MS)
  const exp = Math.min(cap, base * 2 ** Math.max(0, attempt))
  const jitter = options.jitterFactor ?? 0.75 + Math.random() * 0.5
  const jittered = Math.min(cap, Math.round(exp * jitter))
  if (options.retryAfterMs !== undefined && Number.isFinite(options.retryAfterMs)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(jittered, Math.round(options.retryAfterMs)))
  }
  return jittered
}

export function makeProviderRetrySchedule(
  maxRetries: number = DEFAULT_PROVIDER_MAX_RETRIES,
  baseDelayMs: number = DEFAULT_PROVIDER_BASE_DELAY_MS,
  maxDelayMs: number = DEFAULT_PROVIDER_MAX_DELAY_MS
) {
  const bounded = Math.max(0, Math.min(HARD_PROVIDER_MAX_RETRIES, Math.floor(maxRetries)))
  const base = Math.max(1, baseDelayMs)
  const cap = Math.max(base, maxDelayMs)
  return Schedule.recurs(bounded).pipe(
    Schedule.modifyDelay(({ attempt }) =>
      Effect.succeed(Duration.millis(Math.min(cap, base * 2 ** Math.max(0, attempt - 1))))
    ),
    Schedule.jittered
  )
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"))
  }
  if (ms <= 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new DOMException("Aborted", "AbortError"))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

const DEFAULT_OPENCODE_SESSION_ID = `ses_psi_${process.pid}`

function buildProviderRequestSpec(
  endpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  tools: ReadonlyArray<ToolWireDefinition>,
  toolChoice: "auto" | "none" | undefined,
  decoderHarness: DecoderHarnessProfile | undefined,
  reasoningEffort: ReasoningEffortProfile | undefined,
  workspaceSnippets: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined,
  stream: boolean = true,
  sessionId?: string | undefined
): {
  readonly isAnthropic: boolean
  readonly url: string
  readonly headers: Headers
  readonly body: string
  readonly systemMessages: string
} {
  const isAnthropic = endpoint.protocol === "anthropic"
  const normalizedBaseUrl = normalizeBaseUrl(endpoint.baseUrl)
  const url = isAnthropic
    ? `${normalizedBaseUrl}/messages`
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
  if (isAnthropic) {
    if (endpoint.apiKey) headers.set("x-api-key", endpoint.apiKey)
    headers.set("anthropic-version", "2023-06-01")
  } else if (endpoint.apiKey) {
    headers.set("authorization", `Bearer ${endpoint.apiKey}`)
  }

  const systemParts: Array<string> = []
  for (const m of messages) {
    if (m.role === "system") {
      systemParts.push(m.content)
    }
  }
  const systemMessages = systemParts.join("\n\n")

  let body: string
  if (isAnthropic) {
    const anthropicMessages = serializeAnthropicMessages(messages, endpoint.model)
    const anthropicSystemBlocks = serializeAnthropicSystemBlocks(systemMessages)
    const anthropicTools: ReadonlyArray<AnthropicWireTool> = tools.map((t, idx) =>
      idx === tools.length - 1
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
    const thinkingBudget = resolveAnthropicThinkingBudget(reasoningEffort)
    const maxTokens =
      thinkingBudget !== undefined ? Math.max(16384, thinkingBudget + 4096) : 16384
    const payload: AnthropicRequestBody = {
      model: endpoint.model,
      max_tokens: maxTokens,
      stream,
      messages: anthropicMessages
    }
    if (anthropicSystemBlocks.length > 0) payload.system = anthropicSystemBlocks
    if (thinkingBudget !== undefined) {
      payload.thinking = { type: "enabled", budget_tokens: thinkingBudget }
    }
    if (anthropicTools.length > 0) {
      payload.tools = anthropicTools
      if (toolChoice === "none") payload.tool_choice = { type: "none" }
    }
    body = JSON.stringify(payload)
  } else {
    const isLocalQwen4 = isLocalPsionicQwen4Endpoint(endpoint)
    const isDeepSeek = endpoint.model.toLowerCase().includes("deepseek")
    const openAiPayload: OpenAiRequestBody = {
      model: endpoint.model,
      max_tokens: isLocalQwen4 ? 8192 : 16384,
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
      messages: serializeOpenAiMessages(messages, isLocalQwen4 || isDeepSeek, endpoint)
    }
    if (tools.length > 0) {
      openAiPayload.tools = tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters
        }
      }))
      if (toolChoice !== undefined) {
        openAiPayload.tool_choice = toolChoice
      }
    }
    if (isLocalQwen4) {
      if (tools.length > 0 && toolChoice !== "none") {
        // Explicit defense-in-depth for local `psionic-qwen4-serve` (#14785): older server
        // builds defaulted `parallel_tool_calls` to false, causing XML scaffold skip to
        // force-inject `<|im_end|>` mid-batch and drop 2nd/3rd/4th parallel tool calls.
        openAiPayload.parallel_tool_calls = true
      }
      openAiPayload.cache_prompt = true
      openAiPayload.preserve_thinking = true
      openAiPayload.temperature = 0
      openAiPayload.top_k = 40
      openAiPayload.top_p = 0.95
      openAiPayload.repeat_penalty = 1.0
      openAiPayload.presence_penalty = 0
      openAiPayload.frequency_penalty = 0
      const wireEffort = reasoningEffort ?? DEFAULT_REASONING_EFFORT
      openAiPayload.reasoning_effort = wireEffort === "auto" ? "low" : wireEffort
      openAiPayload.in_place_effort = true
      openAiPayload.anchor_effort = "medium"
      if (decoderHarness !== undefined) {
        openAiPayload.decoder_harness = decoderHarness
      }
      if (workspaceSnippets && workspaceSnippets.length > 0) {
        const coaxSymbols = buildPsionicCoaxSymbols(workspaceSnippets)
        if (coaxSymbols !== undefined) {
          openAiPayload.coax_symbols = coaxSymbols
        }
      }
    } else if (reasoningEffort !== undefined && reasoningEffort !== "auto") {
      const isOpenCodeDeepSeek =
        isDeepSeek && cloudCapabilities.isOpenCodeInferenceUrl(normalizedBaseUrl)
      if (isOpenCodeDeepSeek) {
        if (reasoningEffort === "xhigh") {
          openAiPayload.reasoning_effort = "max"
        } else if (reasoningEffort === "low" || reasoningEffort === "high") {
          openAiPayload.reasoning_effort = reasoningEffort
        } else if (reasoningEffort === "medium") {
          openAiPayload.reasoning_effort = "high"
        }
      } else {
        openAiPayload.reasoning_effort = reasoningEffort
      }
    }
    body = JSON.stringify(openAiPayload)
  }

  return { isAnthropic, url, headers, body, systemMessages }
}

function isCompleteJsonObjectArgs(raw: string): boolean {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return false
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
  } catch {
    return false
  }
}

function finalizeToolCallAccumulator(
  acc: MutableToolCallAccumulator,
  endpointNormalizedModel: string
): ChatToolCall {
  const baseCall: {
    id: string
    name: string
    arguments: string
    thoughtSignature?: string
    thoughtSignatureModelId?: string
  } = {
    id: acc.id,
    name: acc.name,
    arguments: acc.arguments.trim().length > 0 ? acc.arguments : "{}"
  }
  if (acc.thoughtSignature) {
    baseCall.thoughtSignature = acc.thoughtSignature
    baseCall.thoughtSignatureModelId = acc.thoughtSignatureModelId ?? endpointNormalizedModel
  }
  return baseCall
}

function* yieldNonStreamingTurnEvents(
  result: NonStreamingChatTurnResult
): Generator<ChatTurnEvent> {
  if (result.reasoning.length > 0) {
    yield ChatTurnEvent.cases.ReasoningDelta.make({ text: result.reasoning })
  }
  if (result.text.length > 0) {
    yield ChatTurnEvent.cases.Delta.make({ text: result.text })
  }
  for (let i = 0; i < result.toolCalls.length; i += 1) {
    yield ChatTurnEvent.cases.ToolCallReady.make({
      index: i,
      call: result.toolCalls[i]!
    })
  }
  yield ChatTurnEvent.cases.Done.make({
    text: result.text,
    reasoning: result.reasoning,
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
  decoderHarness: DecoderHarnessProfile | undefined,
  reasoningEffort: ReasoningEffortProfile | undefined,
  workspaceSnippets: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
  retryOptions?: ProviderRetryOptions | undefined,
  sessionId?: string | undefined
): AsyncGenerator<ChatTurnEvent> {
  const maxRetries = Math.max(
    0,
    Math.min(HARD_PROVIDER_MAX_RETRIES, Math.floor(retryOptions?.maxRetries ?? DEFAULT_PROVIDER_MAX_RETRIES))
  )
  const baseDelayMs = retryOptions?.baseDelayMs ?? DEFAULT_PROVIDER_BASE_DELAY_MS
  const maxDelayMs = retryOptions?.maxDelayMs ?? DEFAULT_PROVIDER_MAX_DELAY_MS
  const endpointChain: Array<ChatEndpoint> = [
    initialEndpoint,
    ...(retryOptions?.fallbackEndpoints ?? [])
  ]
  // Enforce strict local-Psionic loopback on primary AND all fallback endpoints upfront in v0.2
  for (let idx = 0; idx < endpointChain.length; idx += 1) {
    assertLocalPsionicEndpointUrl(endpointChain[idx]!.baseUrl, {
      context: idx === 0 ? "inference stream" : "inference stream fallback"
    })
  }

  let endpointIdx = 0
  let endpoint = endpointChain[endpointIdx]!
  let refreshedAuthForEndpoint = false
  let consecutiveOverloads = 0
  let consecutiveNetworkErrors = 0

  // Synchronously cancel any pending/in-flight prefix prewarm so the real turn
  // never competes with it for the single-slot Metal server.
  abortInFlightPsionicPrewarm(endpoint.baseUrl)

  let spec = buildProviderRequestSpec(
    endpoint,
    messages,
    tools,
    toolChoice,
    decoderHarness,
    reasoningEffort,
    workspaceSnippets,
    true,
    sessionId
  )
  let isAnthropic = spec.isAnthropic
  let systemMessages = spec.systemMessages

  const requestAbort = new AbortController()
  let idleTimedOut = false
  const idleTimeoutMs = isLocalPsionicQwen4Endpoint(endpoint) ? 120_000 : 65_000
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const resetIdleTimer = (): void => {
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idleTimedOut = true
      requestAbort.abort()
    }, idleTimeoutMs)
  }
  const onParentAbort = (): void => {
    requestAbort.abort()
  }
  if (signal.aborted) {
    requestAbort.abort()
  } else {
    signal.addEventListener("abort", onParentAbort, { once: true })
  }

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
    spec = buildProviderRequestSpec(
      endpoint,
      messages,
      tools,
      toolChoice,
      decoderHarness,
      reasoningEffort,
      workspaceSnippets,
      true,
      sessionId
    )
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
      const outcome = await Effect.runPromise(
        Effect.option(
          requestNonStreamingChatTurn(candidate, messages, {
            tools,
            toolChoice,
            decoderHarness,
            reasoningEffort,
            workspaceSnippets,
            sessionId,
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

  let response: Response | undefined
  let endpointAttempt = 0
  for (let totalAttempt = 0; ; totalAttempt += 1) {
    resetIdleTimer()
    try {
      response = await fetchImpl(spec.url, {
        method: "POST",
        headers: spec.headers,
        body: spec.body,
        signal: requestAbort.signal
      })
    } catch (err) {
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      if (idleTimedOut && !signal.aborted) {
        signal.removeEventListener("abort", onParentAbort)
        yield ChatTurnEvent.cases.Done.make({
          text: "",
          reasoning: "",
          truncated: true
        })
        return
      }
      if (!signal.aborted && isRetryableNetworkError(err)) {
        consecutiveNetworkErrors += 1
        const reason = err instanceof Error ? err.message : String(err)
        if (
          endpointIdx + 1 < endpointChain.length &&
          (consecutiveNetworkErrors >= 2 || endpointAttempt >= maxRetries)
        ) {
          const notice = switchToNextFallbackEndpoint(`Network error (${reason.slice(0, 60)})`, totalAttempt + 1)
          endpointAttempt = 0
          retryOptions?.onRetry?.(notice)
          yield ChatTurnEvent.cases.SystemOneNotice.make({
            component: "provider_retry",
            summary: `Network error (${reason.slice(0, 60)}); failing over to fallback model ${endpoint.model}`,
            latencyMs: 0,
            fallback: true
          })
          continue
        }
        if (endpointAttempt < maxRetries) {
          const delayMs = computeRetryDelayMs(endpointAttempt, { baseDelayMs, maxDelayMs })
          endpointAttempt += 1
          const notice: ProviderRetryNotice = {
            attempt: endpointAttempt,
            maxRetries,
            delayMs,
            reason,
            model: endpoint.model
          }
          retryOptions?.onRetry?.(notice)
          yield ChatTurnEvent.cases.SystemOneNotice.make({
            component: "provider_retry",
            summary: `Network error (${reason.slice(0, 60)}); retrying ${endpointAttempt}/${maxRetries} in ${delayMs}ms`,
            latencyMs: delayMs,
            fallback: false
          })
          await sleepAbortable(delayMs, signal)
          continue
        }
      }
      signal.removeEventListener("abort", onParentAbort)
      const reason = err instanceof Error ? err.message : String(err)
      throw new ChatProviderError({
        message: `${reason} (${endpoint.model} @ ${spec.url})`,
        provider: endpoint.provider
      })
    }

    if (response.ok) {
      break
    }

    const status = response.status
    const retryAfterHeader = response.headers.get("retry-after")
    const errorText = await response.text().catch(() => "")

    // Single-shot 401 token refresh for OpenAgents Cloud endpoints or custom refresh hooks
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
        spec = buildProviderRequestSpec(
          endpoint,
          messages,
          tools,
          toolChoice,
          decoderHarness,
          reasoningEffort,
          workspaceSnippets,
          true,
          sessionId
        )
        isAnthropic = spec.isAnthropic
        systemMessages = spec.systemMessages
        continue
      }
    }

    consecutiveNetworkErrors = 0
    if (OVERLOAD_HTTP_STATUSES.has(status)) {
      consecutiveOverloads += 1
    } else {
      consecutiveOverloads = 0
    }

    // Fail over to next configured fallback endpoint after repeated overload or exhausted retries
    if (
      isRetryableHttpStatus(status) &&
      !signal.aborted &&
      endpointIdx + 1 < endpointChain.length &&
      (consecutiveOverloads >= 2 || endpointAttempt >= maxRetries)
    ) {
      const notice = switchToNextFallbackEndpoint(`HTTP ${status}`, totalAttempt + 1, status)
      endpointAttempt = 0
      retryOptions?.onRetry?.(notice)
      yield ChatTurnEvent.cases.SystemOneNotice.make({
        component: "provider_retry",
        summary: `HTTP ${status}; failing over to fallback model ${endpoint.model}`,
        latencyMs: 0,
        fallback: true
      })
      continue
    }

    if (isRetryableHttpStatus(status) && !signal.aborted && endpointAttempt < maxRetries) {
      const retryAfterMs = parseRetryAfterMs(retryAfterHeader)
      const delayMs = computeRetryDelayMs(endpointAttempt, { retryAfterMs, baseDelayMs, maxDelayMs })
      endpointAttempt += 1
      const notice: ProviderRetryNotice = {
        attempt: endpointAttempt,
        maxRetries,
        delayMs,
        status,
        reason: `HTTP ${status}`,
        model: endpoint.model
      }
      retryOptions?.onRetry?.(notice)
      yield ChatTurnEvent.cases.SystemOneNotice.make({
        component: "provider_retry",
        summary: `HTTP ${status} from ${endpoint.provider}; retrying ${endpointAttempt}/${maxRetries} in ${delayMs}ms`,
        latencyMs: delayMs,
        fallback: false
      })
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      await sleepAbortable(delayMs, signal)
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
        if (isLocalPsionicQwen4Endpoint(nonStreamAttempt.endpoint)) {
          markPsionicPrefixWarmed(
            nonStreamAttempt.endpoint.baseUrl,
            nonStreamAttempt.endpoint.model,
            systemMessages,
            tools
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

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const thinkSplitter = createThinkTagSplitter()
  const qwen4ToolParamTypes =
    !isAnthropic && tools.length > 0 ? extractQwen4ToolParamTypes(tools) : undefined
  const xmlToolNormalizer = !isAnthropic
    ? createQwen4XmlToolCallStreamNormalizer(qwen4ToolParamTypes)
    : undefined
  const toolCallAccumulators = new Map<number, MutableToolCallAccumulator>()
  const emittedReadyIndices = new Set<number>()
  const endpointNormalizedModel = normalizeThoughtSignatureModelId(endpoint.model) || endpoint.model
  const lastToolDraftEmitAt = new Map<number, number>()
  const pendingToolDraftDeltaChars = new Map<number, number>()
  const startedAt = performance.now()
  let firstTokenAt: number | undefined
  let buffer = ""
  let fullText = ""
  let fullReasoning = ""
  let turnThoughtSignature: string | undefined
  let turnThoughtSignatureModelId: string | undefined
  let latestUsage: ChatUsage | undefined
  let serverTokPerSec: number | undefined
  let serverTtftMs: number | undefined
  let serverAvgAccept: number | undefined
  let latestHarness: ChatHarnessMetrics | undefined
  let latestFinishReason: string | undefined
  let sawTerminalSignal = false

  const markFirstToken = (): void => {
    if (firstTokenAt === undefined) {
      firstTokenAt = performance.now()
    }
  }

  const nextRecoveredXmlToolIndex = (): number => {
    if (toolCallAccumulators.size === 0) return 0
    return Math.max(...toolCallAccumulators.keys()) + 1
  }

  function* emitDrainedXmlNormalizerOutput(
    drained: Qwen4XmlToolCallStreamDrainResult
  ): Generator<ChatTurnEvent> {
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
      const acc: MutableToolCallAccumulator = {
        id: tc.id,
        name: tc.name,
        arguments: tc.argumentsJson
      }
      toolCallAccumulators.set(idx, acc)
      emittedReadyIndices.add(idx)
      yield ChatTurnEvent.cases.ToolCallDraft.make({
        index: idx,
        name: tc.name,
        argChars: tc.argumentsJson.length,
        deltaChars: tc.argumentsJson.length
      })
      yield ChatTurnEvent.cases.ToolCallReady.make({
        index: idx,
        call: finalizeToolCallAccumulator(acc, endpointNormalizedModel)
      })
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

  let streamFinishedCleanly = false
  try {
    while (true) {
      resetIdleTimer()
      let readRes: { readonly value?: Uint8Array | undefined; readonly done: boolean }
      try {
        readRes = await reader.read()
      } catch (err) {
        if (idleTimedOut && !signal.aborted) {
          break
        }
        throw err
      }
      const { value, done } = readRes
      if (done) {
        streamFinishedCleanly = true
        break
      }
      if (!value) continue
      buffer += decoder.decode(value, { stream: true })

      let newlineIndex = buffer.indexOf("\n")
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, "")
        buffer = buffer.slice(newlineIndex + 1)
        newlineIndex = buffer.indexOf("\n")

        if (!isAnthropic && line.startsWith(": oa-status ")) {
          if (parsePsionicQwen4SseStatusLine(line) !== null) {
            resetIdleTimer()
          }
          continue
        }
        if (!line.startsWith("data:")) continue
        const chunk = parseSseDataPayload(endpoint.protocol, line.slice(5))
        if (!chunk) continue

        if (chunk.streamError) {
          const noOutputYet =
            fullText.length === 0 &&
            fullReasoning.length === 0 &&
            toolCallAccumulators.size === 0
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
            chunk.usage.cachedInputTokens !== undefined && chunk.usage.cachedInputTokens > 0
              ? chunk.usage.cachedInputTokens
              : prevCached
          latestUsage =
            nextCached !== undefined
              ? { inputTokens: nextInput, outputTokens: nextOutput, cachedInputTokens: nextCached }
              : { inputTokens: nextInput, outputTokens: nextOutput }
        }
        if (chunk.finishReason) {
          latestFinishReason = chunk.finishReason
          sawTerminalSignal = true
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
          // Immediately flush any trailing text held by the `<think>` suffix guard before
          // tool-call JSON begins streaming, so the last few words never stall behind tool args.
          for (const part of thinkSplitter.flush()) {
            if (part.kind === "reasoning") {
              markFirstToken()
              fullReasoning += part.text
              yield ChatTurnEvent.cases.ReasoningDelta.make({ text: part.text })
            } else {
              yield* emitVisibleTextPart(part.text)
            }
          }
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
            const prev = toolCallAccumulators.get(tc.index)
            // OpenAI SSE: when a new `tool_calls[i]` index begins, finalize earlier indices
            // in strict ascending order whose accumulated arguments form complete valid JSON.
            if (!isAnthropic && prev === undefined) {
              const priorIndices = [...toolCallAccumulators.keys()]
                .filter((idx) => idx < tc.index)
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
                yield ChatTurnEvent.cases.ToolCallReady.make({
                  index: prevIdx,
                  call: finalizeToolCallAccumulator(prevAcc, endpointNormalizedModel)
                })
              }
            }
            const existing = prev ?? {
              id: tc.id ?? `call_${tc.index}`,
              name: tc.name ?? "",
              arguments: ""
            }
            const nameJustArrived = prev === undefined || (existing.name.length === 0 && Boolean(tc.name))
            if (tc.id) existing.id = tc.id
            if (tc.name) existing.name = tc.name
            if (tc.thoughtSignature) existing.thoughtSignature = tc.thoughtSignature
            if (tc.thoughtSignatureModelId) {
              existing.thoughtSignatureModelId = tc.thoughtSignatureModelId
            }
            const argDeltaLen = tc.argumentsDelta ? tc.argumentsDelta.length : 0
            if (tc.argumentsDelta) existing.arguments += tc.argumentsDelta
            toolCallAccumulators.set(tc.index, existing)

            const accumulatedDelta = (pendingToolDraftDeltaChars.get(tc.index) ?? 0) + argDeltaLen
            const lastEmit = lastToolDraftEmitAt.get(tc.index) ?? 0
            if (
              existing.name.length > 0 &&
              (nameJustArrived || (accumulatedDelta > 0 && nowMs - lastEmit >= 75))
            ) {
              lastToolDraftEmitAt.set(tc.index, nowMs)
              pendingToolDraftDeltaChars.set(tc.index, 0)
              yield ChatTurnEvent.cases.ToolCallDraft.make({
                index: tc.index,
                name: existing.name,
                argChars: existing.arguments.length,
                deltaChars: accumulatedDelta
              })
            } else {
              pendingToolDraftDeltaChars.set(tc.index, accumulatedDelta)
            }
          }
        }
        // Anthropic SSE: `content_block_stop` immediately finalizes a `tool_use` block mid-stream.
        if (chunk.toolCallBlockStoppedIndex !== undefined) {
          const stopIdx = chunk.toolCallBlockStoppedIndex
          if (!emittedReadyIndices.has(stopIdx)) {
            const acc = toolCallAccumulators.get(stopIdx)
            if (acc && acc.name.length > 0) {
              emittedReadyIndices.add(stopIdx)
              yield ChatTurnEvent.cases.ToolCallReady.make({
                index: stopIdx,
                call: finalizeToolCallAccumulator(acc, endpointNormalizedModel)
              })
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
            yield ChatTurnEvent.cases.ToolCallReady.make({
              index: idx,
              call: finalizeToolCallAccumulator(acc, endpointNormalizedModel)
            })
          }
        }
        if (chunk.reasoningDelta && chunk.reasoningDelta.length > 0) {
          markFirstToken()
          fullReasoning += chunk.reasoningDelta
          yield ChatTurnEvent.cases.ReasoningDelta.make({ text: chunk.reasoningDelta })
        }
        if (chunk.delta && chunk.delta.length > 0) {
          for (const part of thinkSplitter.push(chunk.delta)) {
            if (part.kind === "reasoning") {
              markFirstToken()
              fullReasoning += part.text
              yield ChatTurnEvent.cases.ReasoningDelta.make({ text: part.text })
            } else {
              yield* emitVisibleTextPart(part.text)
            }
          }
        }
        if (
          (chunk.finishReason !== undefined || chunk.done) &&
          xmlToolNormalizer &&
          !xmlToolNormalizer.sawNativeToolCalls()
        ) {
          if (xmlToolNormalizer.hasPendingContent()) {
            for (const part of thinkSplitter.flush()) {
              if (part.kind === "reasoning") {
                markFirstToken()
                fullReasoning += part.text
                yield ChatTurnEvent.cases.ReasoningDelta.make({ text: part.text })
              } else {
                yield* emitVisibleTextPart(part.text)
              }
            }
            yield* emitDrainedXmlNormalizerOutput(xmlToolNormalizer.flush())
          }
          if (
            xmlToolNormalizer.emittedXmlToolCallsCount() > 0 &&
            (latestFinishReason === "stop" ||
              latestFinishReason === "eos" ||
              latestFinishReason === undefined)
          ) {
            latestFinishReason = "tool_calls"
          }
        }
        if (chunk.done) {
          streamFinishedCleanly = true
          break
        }
      }
    }
    for (const part of thinkSplitter.flush()) {
      if (part.kind === "reasoning") {
        markFirstToken()
        fullReasoning += part.text
        yield ChatTurnEvent.cases.ReasoningDelta.make({ text: part.text })
      } else {
        yield* emitVisibleTextPart(part.text)
      }
    }
    if (xmlToolNormalizer && !xmlToolNormalizer.sawNativeToolCalls()) {
      if (xmlToolNormalizer.hasPendingContent()) {
        yield* emitDrainedXmlNormalizerOutput(xmlToolNormalizer.flush())
      }
      if (
        xmlToolNormalizer.emittedXmlToolCallsCount() > 0 &&
        (latestFinishReason === "stop" ||
          latestFinishReason === "eos" ||
          latestFinishReason === undefined)
      ) {
        latestFinishReason = "tool_calls"
      }
    }
  } finally {
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    signal.removeEventListener("abort", onParentAbort)
    if (!streamFinishedCleanly) {
      void reader.cancel().catch(() => {})
    }
    reader.releaseLock()
    // The real turn itself warms the server KV cache; record it so redundant
    // prewarm HTTP calls within the 60s TTL are skipped for followup turns.
    if (isLocalPsionicQwen4Endpoint(endpoint)) {
      markPsionicPrefixWarmed(endpoint.baseUrl, endpoint.model, systemMessages, tools)
    }
  }

  const collectedToolCalls: ReadonlyArray<ChatToolCall> = [...toolCallAccumulators.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, acc]) => finalizeToolCallAccumulator(acc, endpointNormalizedModel))
    .filter((tc) => tc.name.length > 0)

  const endedAt = performance.now()
  const elapsedMs = Math.max(1, endedAt - startedAt)
  const decodeMs = Math.max(10, endedAt - (firstTokenAt ?? startedAt))
  const totalChars = fullText.length + fullReasoning.length
  const hasOutput =
    totalChars > 0 || (latestUsage?.outputTokens ?? 0) > 0 || collectedToolCalls.length > 0
  const exactOutputTokens =
    latestUsage && latestUsage.outputTokens > 0 ? latestUsage.outputTokens : undefined
  const outputTokens = exactOutputTokens ?? Math.max(1, Math.round(totalChars / 4))
  const estimated = serverTokPerSec === undefined && exactOutputTokens === undefined
  const computedTps =
    serverTokPerSec !== undefined && serverTokPerSec > 0
      ? serverTokPerSec
      : outputTokens / Math.max(0.01, decodeMs / 1000)
  const ttftMs = serverTtftMs ?? (firstTokenAt !== undefined ? firstTokenAt - startedAt : undefined)

  let metrics: ChatTurnMetrics | undefined
  if (hasOutput || latestHarness !== undefined) {
    interface MutableTurnMetrics {
      tokensPerSecond: number
      outputTokens: number
      elapsedMs: number
      ttftMs?: number
      avgAccept?: number
      estimated: boolean
      harness?: ChatHarnessMetrics
    }
    const baseMetrics: MutableTurnMetrics = {
      tokensPerSecond: Math.round(computedTps * 10) / 10,
      outputTokens,
      elapsedMs: Math.round(elapsedMs),
      estimated
    }
    if (ttftMs !== undefined) baseMetrics.ttftMs = Math.round(ttftMs)
    if (serverAvgAccept !== undefined) {
      baseMetrics.avgAccept = Math.round(serverAvgAccept * 100) / 100
    }
    if (latestHarness !== undefined) baseMetrics.harness = latestHarness
    metrics = baseMetrics
  }

  interface MutableDoneFields {
    text: string
    reasoning: string
    usage?: ChatUsage
    metrics?: ChatTurnMetrics
    toolCalls?: ReadonlyArray<ChatToolCall>
    thoughtSignature?: string
    thoughtSignatureModelId?: string
    finishReason?: string
    truncated?: boolean
  }
  const finalVisibleText =
    xmlToolNormalizer && xmlToolNormalizer.emittedXmlToolCallsCount() > 0
      ? fullText.replace(/\s+$/, "")
      : fullText
  const doneFields: MutableDoneFields = {
    text: finalVisibleText,
    reasoning: fullReasoning
  }
  if (latestUsage) doneFields.usage = latestUsage
  if (metrics) doneFields.metrics = metrics
  if (collectedToolCalls.length > 0) doneFields.toolCalls = collectedToolCalls
  if (turnThoughtSignature) {
    doneFields.thoughtSignature = turnThoughtSignature
    doneFields.thoughtSignatureModelId =
      turnThoughtSignatureModelId ?? endpointNormalizedModel
  }
  if (latestFinishReason) {
    doneFields.finishReason = latestFinishReason
  }
  if (
    (!sawTerminalSignal ||
      idleTimedOut ||
      (latestFinishReason === "length" &&
        fullText.trim().length === 0 &&
        collectedToolCalls.length === 0)) &&
    !signal.aborted
  ) {
    doneFields.truncated = true
  }
  yield ChatTurnEvent.cases.Done.make(doneFields)
}

/**
 * Stream a single chat turn as an Effect `Stream<ChatTurnEvent, ChatProviderError>`.
 */
export function streamChatTurn(
  endpoint: ChatEndpoint,
  messages: ReadonlyArray<ChatMessage>,
  options: {
    readonly tools?: ReadonlyArray<ToolWireDefinition> | undefined
    readonly toolChoice?: "auto" | "none" | undefined
    readonly decoderHarness?: DecoderHarnessProfile | undefined
    readonly reasoningEffort?: ReasoningEffortProfile | undefined
    readonly workspaceSnippets?: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined
    readonly sessionId?: string | undefined
    readonly signal?: AbortSignal | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly retry?: ProviderRetryOptions | undefined
  } = {}
): Stream.Stream<ChatTurnEvent, ChatProviderError> {
  const fetchImpl = options.fetchImpl ?? fetch
  const tools = options.tools ?? []
  const controller = new AbortController()

  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort()
    } else {
      options.signal.addEventListener("abort", () => controller.abort(), { once: true })
    }
  }

  return Stream.fromAsyncIterable(
    iterateSseEvents(
      endpoint,
      messages,
      tools,
      options.toolChoice,
      options.decoderHarness,
      options.reasoningEffort,
      options.workspaceSnippets,
      controller.signal,
      fetchImpl,
      options.retry,
      options.sessionId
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
}

/**
 * Per-baseUrl debounce state for PQ4A prefix prewarm.
 *
 * - `prewarmTimers`: pending 350ms debounce timers (cancelled when a real turn
 *   starts via `abortInFlightPsionicPrewarm`, so single-slot Metal never stalls
 *   2-4.5s on fast Turn 1).
 * - `prewarmControllers`: in-flight prewarm AbortControllers (aborted synchronously
 *   at the top of `iterateSseEvents` so the real request owns the server slot).
 * - `completedPrewarmTtl`: 60s-TTL dedupe of completed prewarms keyed by
 *   `baseUrl|model|systemPrompt|JSON.stringify(wireTools)` so repeated
 *   `prewarmPrefix()` calls within 60s skip the redundant HTTP round-trip.
 */
interface PendingPrewarmDebounce {
  readonly timer: ReturnType<typeof setTimeout>
  readonly cancel: () => void
}

const prewarmTimers = new Map<string, PendingPrewarmDebounce>()
const prewarmControllers = new Map<string, AbortController>()
const completedPrewarmTtl = new Map<string, number>()
const PREWARM_DEBOUNCE_MS = 350
const PREWARM_COMPLETED_TTL_MS = 60_000

function buildPsionicPrewarmKey(
  baseUrl: string,
  model: string,
  systemPrompt: string,
  tools: ReadonlyArray<ToolWireDefinition>
): string {
  const normalizedSystemPrompt = stripSystemPromptDynamicBoundary(systemPrompt)
  return `${normalizeBaseUrl(baseUrl)}|${model}|${normalizedSystemPrompt}|${JSON.stringify(tools)}`
}

/**
 * Synchronously abort any in-flight (or pending-debounce) PQ4A prefix prewarm for
 * `baseUrl`. Called at the top of `iterateSseEvents()` so a real turn never
 * competes with a prewarm for the single-slot Metal server.
 */
export function abortInFlightPsionicPrewarm(baseUrl: string): void {
  const key = normalizeBaseUrl(baseUrl)
  const pending = prewarmTimers.get(key)
  if (pending !== undefined) {
    prewarmTimers.delete(key)
    pending.cancel()
  }
  const controller = prewarmControllers.get(key)
  if (controller !== undefined && !controller.signal.aborted) {
    controller.abort()
    prewarmControllers.delete(key)
  }
}

/**
 * Record that a prefix (system + tools) for `baseUrl` is now warm in the server's
 * KV cache, suppressing redundant prewarm HTTP calls for `PREWARM_COMPLETED_TTL_MS`.
 * Called both on prewarm completion AND in the `iterateSseEvents()` finally block
 * for local Qwen4 turns (the real turn itself warms the cache).
 */
export function markPsionicPrefixWarmed(
  baseUrl: string,
  model: string,
  systemPrompt: string,
  wireTools: ReadonlyArray<ToolWireDefinition>
): void {
  const key = buildPsionicPrewarmKey(baseUrl, model, systemPrompt, wireTools)
  completedPrewarmTtl.set(key, Date.now() + PREWARM_COMPLETED_TTL_MS)
}

/**
 * Best-effort non-blocking Snapshot A prewarm (`POST /v1/prefix-prewarm`) for local
 * Psionic Qwen4/PQ4A servers so Turn-1 TTFT drops from ~1-2s to <150ms.
 *
 * Debounced 350ms per baseUrl: on fast Turn 1 the timer is cancelled before HTTP
 * send (via `abortInFlightPsionicPrewarm`), while interactive users who pause get
 * a full-prefix cache (`system_only: false` caches 99.8% of the prompt incl. tools).
 */
export async function prewarmPsionicQwen4Prefix(
  endpoint: ChatEndpoint,
  systemPrompt: string,
  tools: ReadonlyArray<ToolWireDefinition>,
  fetchImpl: typeof fetch = fetch,
  debounceMs: number = PREWARM_DEBOUNCE_MS
): Promise<void> {
  if (!isLocalPsionicQwen4Endpoint(endpoint)) return
  let url: string
  try {
    url = resolvePsionicQwen4PrefixPrewarmUrl(endpoint.baseUrl)
  } catch {
    return
  }
  const normalizedSystemPrompt = stripSystemPromptDynamicBoundary(systemPrompt)
  const baseKey = normalizeBaseUrl(endpoint.baseUrl)
  const key = buildPsionicPrewarmKey(endpoint.baseUrl, endpoint.model, normalizedSystemPrompt, tools)
  const now = Date.now()
  const expiresAt = completedPrewarmTtl.get(key)
  if (expiresAt !== undefined) {
    if (now < expiresAt) return // Dedupe: prefix already warm within 60s TTL.
    completedPrewarmTtl.delete(key)
  }
  for (const [k, exp] of completedPrewarmTtl) {
    if (now >= exp) completedPrewarmTtl.delete(k)
  }

  // Debounce: cancel any pending timer for this baseUrl, then schedule a new one.
  const existing = prewarmTimers.get(baseKey)
  if (existing !== undefined) {
    prewarmTimers.delete(baseKey)
    existing.cancel()
  }
  if (debounceMs > 0) {
    const cancelled = await new Promise<boolean>((resolve) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        if (prewarmTimers.get(baseKey)?.timer === timer) {
          prewarmTimers.delete(baseKey)
        }
        resolve(false)
      }, debounceMs)
      prewarmTimers.set(baseKey, {
        timer,
        cancel: () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(true)
        }
      })
    })
    if (cancelled) return
  }

  const wireTools = tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters
    }
  }))
  const controller = new AbortController()
  prewarmControllers.set(baseKey, controller)
  const timer = setTimeout(() => controller.abort(), 15_000)
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: endpoint.model,
        system_only: false,
        reasoning_effort: "medium",
        messages: [{ role: "system", content: normalizedSystemPrompt }],
        tools: wireTools
      }),
      signal: controller.signal
    })
    if (res.ok) {
      markPsionicPrefixWarmed(endpoint.baseUrl, endpoint.model, normalizedSystemPrompt, tools)
    }
  } catch {
    // Best-effort prewarm only; never surface startup noise.
  } finally {
    clearTimeout(timer)
    if (prewarmControllers.get(baseKey) === controller) {
      prewarmControllers.delete(baseKey)
    }
  }
}
