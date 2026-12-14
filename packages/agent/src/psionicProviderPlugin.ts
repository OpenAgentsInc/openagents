/**
 * OpenAgents Psionic Local Provider Effect Plugin for OpenCode v2 (`openagents.provider.psionic`).
 *
 * Uses `@opencode/plugin/effect` (`Plugin.define({ id, effect })`) to register the
 * `psionic` local inference provider backed by `psionic-inkling-serve` over loopback HTTP,
 * normalize Inkling 2 Mini sampling/reasoning parameters, strip unsupported multimodal parts,
 * and perform a single bounded restart-and-retry on loopback connection failures.
 */
import { Plugin, Provider } from "@opencode/plugin/effect"
import { Effect, Option, Redacted } from "effect"
import { loadPsionicProviderEnvConfigEffect } from "./agentEnvConfig.ts"
import { stripForeignGoogleThoughtSignatures } from "@openagentsinc/shared/vertex-thoughts.ts"
import {
  canonicalizeOpenAiToolsForPrefix,
  detectReasoningRepeatSeverity,
  normalizeQwen4MessagesForPrefix,
  PSIONIC_REPEAT_BUMP_FREQUENCY_PENALTY,
  PSIONIC_REPEAT_BUMP_PRESENCE_PENALTY,
  PSIONIC_REPEAT_BUMP_TEMPERATURE,
  PSIONIC_REPEAT_HARD_BUMP_FREQUENCY_PENALTY,
  PSIONIC_REPEAT_HARD_BUMP_PRESENCE_PENALTY,
  PSIONIC_REPEAT_HARD_BUMP_TEMPERATURE
} from "./oaHarnessCore.ts"
import {
  buildOpenAiCompatibleHeaders,
  buildOpenAiCompatibleModelInfo,
  buildOpenAiCompatibleProviderEntry,
  computeProviderTurnTelemetry,
  createOpenAiCompatibleTelemetryTracker,
  ensureStreamIncludeUsage,
  extractProviderServerMetricsFromPayload,
  extractProviderUsageFromPayload,
  readJsonRequestBody,
  wrapProviderResponseForTelemetry,
  type ProviderRawUsage,
  type ProviderServerMetrics,
  type ProviderStreamProgress,
  type ProviderTurnTelemetry
} from "./providers/openAiCompatiblePlugin.ts"
import {
  buildPsionicQwen4WorkspaceContextPayload,
  buildPsionicSpecContextSnippets,
  createQwen4WorkspaceContextTracker,
  deriveLocalPsionicSessionTitle,
  extractQwen4ToolWorkspaceSnippet,
  forwardPsionicQwen4WorkspaceContext,
  MAX_QWEN4_WORKSPACE_CONTEXT_BYTES,
  normalizeOpenAiPredictionField,
  pushQwen4WorkspaceContext,
  resolvePsionicQwen4ChatCompletionsUrl,
  resolvePsionicQwen4PrefixPrewarmUrl,
  resolvePsionicQwen4WorkspaceContextUrl,
  type NormalizedOpenAiPrediction,
  type PsionicSpecContextSnippetItem,
  type Qwen4WorkspaceContextPushResult,
  type Qwen4WorkspaceContextSnippet
} from "./providers/qwen4WorkspaceContext.ts"
import {
  coerceQwen4XmlParameterValue,
  extractQwen4ToolParamTypes,
  normalizePsionicQwen4ChatCompletionPayload,
  parsePsionicQwen4XmlToolCalls,
  wrapPsionicQwen4ResponseForToolCalls,
  type ParsedQwen4XmlToolCall,
  type ParseQwen4XmlToolCallsResult,
  type Qwen4ParamPrimitiveType,
  type Qwen4ToolParamSchemaMap
} from "./providers/qwen4XmlToolCalls.ts"

export {
  buildPsionicQwen4WorkspaceContextPayload,
  buildPsionicSpecContextSnippets,
  coerceQwen4XmlParameterValue,
  createQwen4WorkspaceContextTracker,
  deriveLocalPsionicSessionTitle,
  extractQwen4ToolParamTypes,
  extractQwen4ToolWorkspaceSnippet,
  forwardPsionicQwen4WorkspaceContext,
  MAX_QWEN4_WORKSPACE_CONTEXT_BYTES,
  normalizeOpenAiPredictionField,
  normalizePsionicQwen4ChatCompletionPayload,
  parsePsionicQwen4XmlToolCalls,
  pushQwen4WorkspaceContext,
  resolvePsionicQwen4ChatCompletionsUrl,
  resolvePsionicQwen4PrefixPrewarmUrl,
  resolvePsionicQwen4WorkspaceContextUrl,
  wrapPsionicQwen4ResponseForToolCalls,
  type NormalizedOpenAiPrediction,
  type ParsedQwen4XmlToolCall,
  type ParseQwen4XmlToolCallsResult,
  type PsionicSpecContextSnippetItem,
  type Qwen4ParamPrimitiveType,
  type Qwen4ToolParamSchemaMap,
  type Qwen4WorkspaceContextPushResult,
  type Qwen4WorkspaceContextSnippet
}

export const PSIONIC_PROVIDER_ID = "psionic"
export const DEFAULT_PSIONIC_MODEL_ID = "inkling-2-mini"
export const PSIONIC_ERGO_MODEL_ID = "ergo-1.1t"
export const PSIONIC_ERGO_LOCAL_MODEL_ID = "ergo-e32-maya-s"
export const PSIONIC_QWEN4_MODEL_ID = "qwen4-35b-a3b"
export const DEFAULT_ERGO_CONTEXT_TOKENS = 131_072
export const DEFAULT_ERGO_OUTPUT_TOKENS = 16_384
export const DEFAULT_ERGO_BASE_URL = "http://127.0.0.1:8091/v1"
export const DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS = 32_768
export const DEFAULT_ERGO_LOCAL_OUTPUT_TOKENS = 8_192
export const DEFAULT_ERGO_LOCAL_BASE_URL = "http://127.0.0.1:8092/v1"
export const DEFAULT_QWEN4_CONTEXT_TOKENS = 262_144
export const MAX_QWEN4_CONTEXT_TOKENS = 1_048_576
export const DEFAULT_QWEN4_OUTPUT_TOKENS = 16_384
export const DEFAULT_QWEN4_BASE_URL = "http://127.0.0.1:8093/v1"
export const DEFAULT_QWEN4_TEMPERATURE = 0.0
export const DEFAULT_QWEN4_REPEAT_PENALTY = 1.0
export const DEFAULT_QWEN4_TOP_P = 0.95
export const DEFAULT_QWEN4_TOP_K = 40
export const MAX_QWEN4_GPU_TOP_K = 64

export type PsionicReasoningEffortInput = "off" | "low" | "medium" | "high" | "xhigh"
export type PsionicQwen4ReasoningEffort = "off" | "low" | "high" | "xhigh"

export const isPsionicQwen4ModelId = (rawModelId: string | undefined | null): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  if (clean.length === 0) return false
  let stripped = clean.startsWith(`${PSIONIC_PROVIDER_ID}/`)
    ? clean.slice(PSIONIC_PROVIDER_ID.length + 1)
    : clean
  if (stripped.startsWith("qwen/")) {
    stripped = stripped.slice("qwen/".length)
  }
  return (
    stripped === PSIONIC_QWEN4_MODEL_ID ||
    stripped === "qwen4-35b" ||
    stripped === "qwen4" ||
    clean === "oa:qwen4" ||
    stripped.startsWith("qwen4-35b-") ||
    stripped.startsWith("qwen4-35b_")
  )
}

export const isPsionicErgoLocalModelId = (rawModelId: string | undefined | null): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  const stripped = clean.startsWith(`${PSIONIC_PROVIDER_ID}/`)
    ? clean.slice(PSIONIC_PROVIDER_ID.length + 1)
    : clean
  return (
    stripped === PSIONIC_ERGO_LOCAL_MODEL_ID ||
    stripped === "ergo-32l-e48-maya-s" ||
    stripped === "ergo-e48-maya-s" ||
    stripped === "ergo-small" ||
    stripped === "ergo-local" ||
    stripped.startsWith("ergo-e32") ||
    stripped.startsWith("ergo-32l") ||
    stripped.startsWith("ergo-e48")
  )
}

export const isPsionicErgoModelId = (rawModelId: string | undefined | null): boolean => {
  const clean = (rawModelId ?? "").trim().toLowerCase()
  return (
    clean === PSIONIC_ERGO_MODEL_ID ||
    clean === `${PSIONIC_PROVIDER_ID}/${PSIONIC_ERGO_MODEL_ID}` ||
    clean === "amazon-fmr/ergo"
  )
}

const PSIONIC_PLACEHOLDER_BASE_URL = "http://127.0.0.1:18794/v1"
const PSIONIC_ATTACHMENT_OMITTED_TEXT = "[Attachment omitted: local Inkling 2 Mini is text-only]"
const PSIONIC_ERGO_ATTACHMENT_OMITTED_TEXT = "[Attachment omitted: Amazon Ergo 1.1T is text-only]"
const PSIONIC_ERGO_LOCAL_ATTACHMENT_OMITTED_TEXT =
  "[Attachment omitted: local Ergo E32 Maya-S is text-only]"
export const PSIONIC_QWEN4_VISION_OMITTED_TEXT =
  "[Attachment omitted: install the Qwen4 Vision companion (0.9 GB) in Local Models settings to enable image input]"
const PSIONIC_QWEN4_AUDIO_OMITTED_TEXT =
  "[Attachment omitted: local Qwen4 35B-A3B does not support audio/video input]"
const UNSUPPORTED_MEDIA_PART_TYPES = new Set([
  "image_url",
  "input_image",
  "image",
  "audio",
  "input_audio",
  "video"
])
const IMAGE_MEDIA_PART_TYPES = new Set(["image_url", "input_image", "image"])

export type PsionicTurnTelemetry = ProviderTurnTelemetry
export type PsionicStreamProgress = ProviderStreamProgress
export type PsionicServerMetrics = ProviderServerMetrics
export type PsionicRawUsage = ProviderRawUsage

export const extractPsionicUsageFromPayload = extractProviderUsageFromPayload
export const extractPsionicServerMetricsFromPayload = extractProviderServerMetricsFromPayload
export const computePsionicTurnTelemetry = computeProviderTurnTelemetry
export const wrapPsionicResponseForTelemetry = wrapProviderResponseForTelemetry

export interface PsionicTurnStatusUpdate {
  readonly sessionId?: string | undefined
  readonly phase: string
  readonly detail?: string | undefined
  readonly promptTokens?: number | undefined
  readonly cachedTokens?: number | undefined
  readonly prefillDone?: number | undefined
  readonly prefillTotal?: number | undefined
  readonly prefillTps?: number | undefined
}

export interface PsionicProviderPluginOptions {
  readonly ensureServerBaseUrl: () => Promise<string>
  readonly restartServer?: (() => Promise<string>) | undefined
  readonly getContextLimit: () => number
  readonly getReasoningEffort?: (() => PsionicReasoningEffortInput) | undefined
  readonly getModelDisplayName?: (() => string) | undefined
  readonly isDsparkActive?: (() => boolean) | undefined
  /** Optional resolver for remote/tunneled Psionic Ergo 1.1T server URL (e.g. http://127.0.0.1:8091/v1). */
  readonly resolveErgoServerBaseUrl?: (() => Promise<string> | string) | undefined
  /** Optional Bearer API key for authenticated remote Psionic Ergo 1.1T endpoints. */
  readonly getErgoApiKey?: (() => string | null | undefined) | undefined
  readonly getErgoContextLimit?: (() => number) | undefined
  /** Optional supervisor resolvers for local macOS Metal 4 `psionic-ergo-metal --serve` (`#14245`). */
  readonly ensureErgoLocalServerBaseUrl?: (() => Promise<string>) | undefined
  readonly restartErgoLocalServer?: (() => Promise<string>) | undefined
  readonly getErgoLocalContextLimit?: (() => number) | undefined
  /** Optional supervisor & capability resolvers for local `psionic-qwen4-serve` (`#14338`). */
  readonly ensureQwen4ServerBaseUrl?: (() => Promise<string>) | undefined
  readonly restartQwen4Server?: (() => Promise<string>) | undefined
  readonly getQwen4ContextLimit?: (() => number) | undefined
  readonly getQwen4ModelDisplayName?: (() => string) | undefined
  readonly getQwen4StartupStatus?:
    | (() => { readonly phase: string; readonly detail?: string | undefined } | null)
    | undefined
  readonly isQwen4MtpActive?: (() => boolean) | undefined
  readonly isQwen4VisionReady?: (() => boolean) | undefined
  /** Invoked synchronously before a primary Qwen4 user request so any idle prewarm aborts immediately (`#14357`). */
  readonly onBeforeQwen4Request?: (() => void) | undefined
  /** Optional fetch override for non-blocking Qwen4 workspace-context requests (`#14357`). */
  readonly workspaceContextFetchImpl?: typeof fetch | undefined
  readonly onTelemetry?: ((telemetry: PsionicTurnTelemetry) => void) | undefined
  readonly onQwen4StreamProgress?: ((progress: PsionicStreamProgress) => void) | undefined
  readonly onTurnStatus?: ((status: PsionicTurnStatusUpdate) => void) | undefined
  /** Tracks current stream output phase for mid-turn user steer preemption. */
  readonly onStreamPhaseChange?:
    | ((sessionId: string | undefined, phase: "no_output" | "thinking" | "tool_call" | "streaming") => void)
    | undefined
  /** Registers/clears per-session active HTTP stream canceller for instant mid-turn user steer preemption. */
  readonly registerActiveStreamCanceller?:
    | ((sessionId: string, cancel: (() => void) | null) => void)
    | undefined
  /** Optional predicate signaling that the harness detected a repeat/loop on this session (`#14226`). Returns boolean or severity level `0 | 1 | 2`. */
  readonly shouldBumpSampling?: ((sessionID?: string) => boolean | 0 | 1 | 2) | undefined
}

/**
 * Validates that a resolved Psionic server base URL targets loopback (`127.0.0.1` or `localhost`)
 * over plain HTTP, and returns the `/chat/completions` endpoint URL.
 */
export const resolvePsionicChatCompletionsUrl = (rawBaseUrl: string): string => {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, "")
  if (trimmed.length === 0) {
    throw new Error("Psionic provider requires a non-empty loopback base URL.")
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid Psionic loopback base URL: ${rawBaseUrl}`)
  }
  if (parsed.protocol !== "http:") {
    throw new Error(`Psionic provider only allows http:// loopback URLs (got ${parsed.protocol}).`)
  }
  const hostname = parsed.hostname.toLowerCase()
  if (hostname !== "127.0.0.1" && hostname !== "localhost") {
    throw new Error(
      `Psionic provider only allows loopback hosts (127.0.0.1 or localhost), got "${parsed.hostname}".`
    )
  }
  return trimmed.endsWith("/chat/completions") ? trimmed : `${trimmed}/chat/completions`
}

/**
 * Validates and resolves a Psionic Ergo 1.1T server URL (loopback SSH tunnel, LAN/Tailscale HTTP,
 * or remote HTTPS) into a `/v1/chat/completions` endpoint URL.
 */
export const resolvePsionicErgoChatCompletionsUrl = (rawBaseUrl: string): string => {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/, "")
  if (trimmed.length === 0) {
    throw new Error(
      "Psionic Ergo 1.1T requires a configured server URL (e.g. http://127.0.0.1:8091/v1)."
    )
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid Psionic Ergo server URL: ${rawBaseUrl}`)
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Psionic Ergo server URL must use http:// or https:// (got ${parsed.protocol}).`
    )
  }
  const pathClean = parsed.pathname.replace(/\/+$/, "")
  if (pathClean.endsWith("/chat/completions")) {
    return `${parsed.origin}${pathClean}`
  }
  if (pathClean.endsWith("/v1")) {
    return `${parsed.origin}${pathClean}/chat/completions`
  }
  if (pathClean.length === 0) {
    return `${parsed.origin}/v1/chat/completions`
  }
  return `${parsed.origin}${pathClean}/chat/completions`
}

export const resolvePsionicQwen4ContextLimit = (rawLimit?: number | undefined): number =>
  typeof rawLimit === "number" && Number.isFinite(rawLimit) && rawLimit >= 4096
    ? Math.min(MAX_QWEN4_CONTEXT_TOKENS, Math.floor(rawLimit))
    : DEFAULT_QWEN4_CONTEXT_TOKENS

export interface PsionicQwen4CapabilitiesSummary {
  readonly reasoning: true
  readonly toolcall: true
  readonly attachment: boolean
  readonly inputModalities: ReadonlyArray<"text" | "image">
  readonly contextLimit: number
  readonly outputLimit: number
  readonly costUsd: 0
}

export const buildPsionicQwen4ModelCapabilities = (
  options?: Pick<PsionicProviderPluginOptions, "getQwen4ContextLimit" | "isQwen4VisionReady">
): PsionicQwen4CapabilitiesSummary => {
  const contextLimit = resolvePsionicQwen4ContextLimit(options?.getQwen4ContextLimit?.())
  const visionReady = options?.isQwen4VisionReady?.() === true
  return {
    reasoning: true,
    toolcall: true,
    attachment: visionReady,
    inputModalities: visionReady ? ["text", "image"] : ["text"],
    contextLimit,
    outputLimit: Math.min(DEFAULT_QWEN4_OUTPUT_TOKENS, Math.floor(contextLimit / 4)),
    costUsd: 0
  }
}

export const mapPsionicQwen4ReasoningEffort = (
  rawEffort: unknown,
  fallbackEffort: PsionicReasoningEffortInput = "medium"
): PsionicQwen4ReasoningEffort => {
  const candidate =
    typeof rawEffort === "string" && rawEffort.trim().length > 0 ? rawEffort : fallbackEffort
  const norm = candidate.trim().toLowerCase()
  if (norm === "off" || norm === "none" || norm === "disabled" || norm === "false") {
    return "off"
  }
  if (norm === "low" || norm === "minimal") {
    return "low"
  }
  if (norm === "xhigh" || norm === "max") {
    return "xhigh"
  }
  return "high"
}

/**
 * Resolves the `/health` probe URL for a configured Psionic Ergo 1.1T server URL.
 */
export const resolvePsionicErgoHealthUrl = (rawBaseUrl: string): string => {
  const chatUrl = resolvePsionicErgoChatCompletionsUrl(rawBaseUrl)
  const parsed = new URL(chatUrl)
  const stripped = parsed.pathname
    .replace(/\/v1\/chat\/completions$/, "")
    .replace(/\/chat\/completions$/, "")
    .replace(/\/+$/, "")
  return `${parsed.origin}${stripped}/health`
}

const hasErgoIntraTurnToolContinuation = (messages: ReadonlyArray<unknown>): boolean => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const raw = messages[i]
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue
    const msg = raw as Record<string, unknown>
    const role = typeof msg["role"] === "string" ? msg["role"].trim().toLowerCase() : ""
    if (role === "tool" || role === "function") return true
    if (role === "assistant") {
      return Array.isArray(msg["tool_calls"]) && msg["tool_calls"].length > 0
    }
    if (role === "user") {
      const content = msg["content"]
      const text =
        typeof content === "string"
          ? content.trim()
          : Array.isArray(content)
            ? content
                .map((p) =>
                  typeof p === "object" && p !== null && typeof (p as Record<string, unknown>)["text"] === "string"
                    ? ((p as Record<string, unknown>)["text"] as string)
                    : ""
                )
                .join("")
                .trim()
            : ""
      if (text.startsWith("<system-reminder>") || text.startsWith("<context_delta")) {
        continue
      }
      return false
    }
  }
  return false
}

const sanitizeUnsupportedMediaInMessages = (
  rawMessages: ReadonlyArray<unknown>,
  omittedText: string,
  options?: { readonly allowImages?: boolean | undefined }
): { readonly messages: ReadonlyArray<unknown>; readonly changed: boolean } => {
  const sigStripped = stripForeignGoogleThoughtSignatures(rawMessages)
  let messagesChanged = sigStripped.mutated
  const allowImages = options?.allowImages === true
  const sanitizedMessages = sigStripped.messages.map((entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      return entry
    }
    const msg = entry as Record<string, unknown>
    if (!Array.isArray(msg["content"])) {
      return msg
    }
    let contentChanged = false
    const sanitizedContent = msg["content"].map((part) => {
      if (isUnsupportedMediaPart(part, allowImages)) {
        contentChanged = true
        return {
          type: "text",
          text: omittedText
        }
      }
      return part
    })
    if (!contentChanged) return msg
    messagesChanged = true
    return { ...msg, content: sanitizedContent }
  })
  return { messages: sanitizedMessages, changed: messagesChanged }
}

export const normalizePsionicErgoRequestBody = (
  bodyObj: Record<string, unknown>,
  targetModelId: string = PSIONIC_ERGO_MODEL_ID,
  options?: {
    readonly deterministic?: boolean | undefined
    readonly repeatSamplingBump?: boolean | 0 | 1 | 2 | undefined
  }
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...bodyObj }
  next["model"] = targetModelId
  ensureStreamIncludeUsage(next)

  const signalLevel: 0 | 1 | 2 =
    options?.repeatSamplingBump === true
      ? 1
      : options?.repeatSamplingBump === 2
        ? 2
        : options?.repeatSamplingBump === 1
          ? 1
          : 0
  const reasoningSeverity: 0 | 1 | 2 = Array.isArray(next["messages"])
    ? detectReasoningRepeatSeverity(next["messages"])
    : 0
  const postToolCont =
    !options?.deterministic &&
    Array.isArray(next["messages"]) &&
    hasErgoIntraTurnToolContinuation(next["messages"])
  const repeatLevel: 0 | 1 | 2 =
    signalLevel >= 2 || reasoningSeverity >= 2
      ? 2
      : signalLevel >= 1 || reasoningSeverity >= 1 || postToolCont
        ? 1
        : 0
  if (!options?.deterministic && repeatLevel > 0) {
    const targetPres =
      repeatLevel >= 2
        ? PSIONIC_REPEAT_HARD_BUMP_PRESENCE_PENALTY
        : postToolCont && signalLevel === 0 && reasoningSeverity === 0
          ? 0.65
          : PSIONIC_REPEAT_BUMP_PRESENCE_PENALTY
    const targetFreq =
      repeatLevel >= 2
        ? PSIONIC_REPEAT_HARD_BUMP_FREQUENCY_PENALTY
        : postToolCont && signalLevel === 0 && reasoningSeverity === 0
          ? 0.45
          : PSIONIC_REPEAT_BUMP_FREQUENCY_PENALTY
    const curPres =
      typeof next["presence_penalty"] === "number" && Number.isFinite(next["presence_penalty"])
        ? next["presence_penalty"]
        : 0
    next["presence_penalty"] = Math.max(curPres, targetPres)
    const curFreq =
      typeof next["frequency_penalty"] === "number" && Number.isFinite(next["frequency_penalty"])
        ? next["frequency_penalty"]
        : 0
    next["frequency_penalty"] = Math.max(curFreq, targetFreq)
    const curRep =
      typeof next["repetition_penalty"] === "number" && Number.isFinite(next["repetition_penalty"])
        ? next["repetition_penalty"]
        : 1.0
    next["repetition_penalty"] = Math.max(curRep, repeatLevel >= 2 ? 1.12 : 1.08)
  }
  if (Array.isArray(next["messages"])) {
    const omittedText = isPsionicErgoLocalModelId(targetModelId)
      ? PSIONIC_ERGO_LOCAL_ATTACHMENT_OMITTED_TEXT
      : PSIONIC_ERGO_ATTACHMENT_OMITTED_TEXT
    const sanitized = sanitizeUnsupportedMediaInMessages(next["messages"], omittedText)
    if (sanitized.changed) {
      next["messages"] = sanitized.messages
    }
  }
  return next
}

const OPENCODE_UNSUPPORTED_IMAGE_ERROR_RE =
  /ERROR: Cannot read "[^"]*" \(this model does not support image input\)\. Inform the user\./g

const rewriteOpenCodeUnsupportedImageNoticeInMessages = (
  rawMessages: ReadonlyArray<unknown>,
  replacementText: string
): { readonly messages: ReadonlyArray<unknown>; readonly changed: boolean } => {
  let changed = false
  const nextMessages = rawMessages.map((entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return entry
    const msg = entry as Record<string, unknown>
    if (msg["role"] !== "user") return entry
    if (typeof msg["content"] === "string" && msg["content"].includes("this model does not support image input")) {
      const nextContent = msg["content"].replace(
        OPENCODE_UNSUPPORTED_IMAGE_ERROR_RE,
        `\n${replacementText}`
      )
      if (nextContent !== msg["content"]) {
        changed = true
        return { ...msg, content: nextContent }
      }
    }
    if (Array.isArray(msg["content"])) {
      let partChanged = false
      const nextParts = msg["content"].map((part) => {
        if (typeof part !== "object" || part === null || Array.isArray(part)) return part
        const rec = part as Record<string, unknown>
        if (
          rec["type"] === "text" &&
          typeof rec["text"] === "string" &&
          rec["text"].includes("this model does not support image input")
        ) {
          const nextText = rec["text"].replace(
            OPENCODE_UNSUPPORTED_IMAGE_ERROR_RE,
            `\n${replacementText}`
          )
          if (nextText !== rec["text"]) {
            partChanged = true
            return { ...rec, text: nextText }
          }
        }
        return part
      })
      if (partChanged) {
        changed = true
        return { ...msg, content: nextParts }
      }
    }
    return entry
  })
  return { messages: nextMessages, changed }
}

const isUnsupportedMediaPart = (part: unknown, allowImages = false): boolean => {
  if (typeof part !== "object" || part === null || Array.isArray(part)) return false
  const record = part as Record<string, unknown>
  const type = typeof record["type"] === "string" ? record["type"].trim().toLowerCase() : ""
  if (allowImages) {
    if (IMAGE_MEDIA_PART_TYPES.has(type)) return false
    if ("image_url" in record && record["image_url"] !== undefined) return false
    return type === "audio" || type === "input_audio" || type === "video"
  }
  if (UNSUPPORTED_MEDIA_PART_TYPES.has(type)) return true
  if ("image_url" in record && record["image_url"] !== undefined) return true
  return false
}

/**
 * Normalizes an OpenAI-compatible `/v1/chat/completions` JSON payload for local Qwen4-35B-A3B (`#14338`, `#14357`):
 * - Normalizes `model` to `"qwen4-35b-a3b"` and injects `stream_options.include_usage = true`.
 * - Maps `reasoning_effort` (`"low"`, `"high"` for medium/high, `"xhigh"` when explicitly set, `"off"` when disabled)
 *   and sets `preserve_thinking: true` across tool turns.
 * - Defaults local Qwen4 coding/agentic turns to greedy `temperature: 0.0`, `repeat_penalty: 1.0`,
 *   `presence_penalty: 0`, `frequency_penalty: 0` so Psionic's `40.9K` `dvocab` draft head and lossless Top-2
 *   tree verification run 100% on GPU without `248K` CPU scans/`qsort`s.
 * - Escalates sampling/penalties ONLY on severe degeneration loop level `>= 2` (`#14226`), and whenever
 *   `temperature > 0` (explicit creative request or severe loop bump), caps `top_k` to `<= 40` (`<= 64` GPU fast-path)
 *   so Psionic's 2-stage GPU `top_k` + sparse penalty-mask kernel keeps `dvocab` active.
 * - Conditionally passes `"image_url"` / `"input_image"` / `"image"` content parts straight through when
 *   `visionReady === true`, or replaces unsupported media with the Qwen4 Vision companion prompt when `false`.
 */
export const normalizePsionicQwen4RequestBody = (
  bodyObj: Record<string, unknown>,
  options?: {
    readonly reasoningEffort?: PsionicReasoningEffortInput | undefined
    readonly deterministic?: boolean | undefined
    readonly visionReady?: boolean | undefined
    readonly repeatSamplingBump?: boolean | 0 | 1 | 2 | undefined
  }
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...bodyObj }
  next["model"] = PSIONIC_QWEN4_MODEL_ID
  ensureStreamIncludeUsage(next)

  const deterministic = options?.deterministic === true
  const rawTemp = next["temperature"]
  const hasExplicitPositiveTemp =
    !deterministic && typeof rawTemp === "number" && Number.isFinite(rawTemp) && rawTemp > 0

  const signalLevel: 0 | 1 | 2 =
    options?.repeatSamplingBump === true
      ? 1
      : options?.repeatSamplingBump === 2
        ? 2
        : options?.repeatSamplingBump === 1
          ? 1
          : 0
  const reasoningSeverity: 0 | 1 | 2 = Array.isArray(next["messages"])
    ? detectReasoningRepeatSeverity(next["messages"])
    : 0
  const repeatLevel: 0 | 1 | 2 =
    signalLevel >= 2 || reasoningSeverity >= 2
      ? 2
      : signalLevel >= 1 || reasoningSeverity >= 1
        ? 1
        : 0

  delete next["repetition_penalty"]
  if (deterministic) {
    next["temperature"] = 0
    next["repeat_penalty"] = DEFAULT_QWEN4_REPEAT_PENALTY
    next["presence_penalty"] = 0
    next["frequency_penalty"] = 0
  } else if (repeatLevel >= 2) {
    const curTemp =
      typeof next["temperature"] === "number" && Number.isFinite(next["temperature"])
        ? next["temperature"]
        : 0
    next["temperature"] = Math.max(curTemp, PSIONIC_REPEAT_HARD_BUMP_TEMPERATURE)
    const curPres =
      typeof next["presence_penalty"] === "number" && Number.isFinite(next["presence_penalty"])
        ? next["presence_penalty"]
        : 0
    next["presence_penalty"] = Math.max(curPres, PSIONIC_REPEAT_HARD_BUMP_PRESENCE_PENALTY)
    const curFreq =
      typeof next["frequency_penalty"] === "number" && Number.isFinite(next["frequency_penalty"])
        ? next["frequency_penalty"]
        : 0
    next["frequency_penalty"] = Math.max(curFreq, PSIONIC_REPEAT_HARD_BUMP_FREQUENCY_PENALTY)
    next["repeat_penalty"] = DEFAULT_QWEN4_REPEAT_PENALTY
  } else if (!hasExplicitPositiveTemp) {
    next["temperature"] = DEFAULT_QWEN4_TEMPERATURE
    next["repeat_penalty"] = DEFAULT_QWEN4_REPEAT_PENALTY
    if (next["presence_penalty"] === undefined) {
      next["presence_penalty"] = 0
    }
    if (next["frequency_penalty"] === undefined) {
      next["frequency_penalty"] = 0
    }
  } else {
    next["repeat_penalty"] = DEFAULT_QWEN4_REPEAT_PENALTY
    if (next["presence_penalty"] === undefined) {
      next["presence_penalty"] = 0
    }
    if (next["frequency_penalty"] === undefined) {
      next["frequency_penalty"] = 0
    }
  }

  if (typeof next["cache_prompt"] !== "boolean") {
    next["cache_prompt"] = true
  }

  if (next["top_p"] === undefined) {
    next["top_p"] = DEFAULT_QWEN4_TOP_P
  }
  const rawTopK = next["top_k"]
  if (typeof rawTopK === "number" && Number.isFinite(rawTopK) && rawTopK >= 1) {
    next["top_k"] = Math.min(DEFAULT_QWEN4_TOP_K, Math.min(MAX_QWEN4_GPU_TOP_K, Math.floor(rawTopK)))
  } else {
    next["top_k"] = DEFAULT_QWEN4_TOP_K
  }

  const reasoningObj =
    typeof next["reasoning"] === "object" && next["reasoning"] !== null && !Array.isArray(next["reasoning"])
      ? (next["reasoning"] as Record<string, unknown>)
      : null
  const explicitlyDisabled =
    next["enable_thinking"] === false ||
    reasoningObj?.["enabled"] === false
  const rawBodyEffort = explicitlyDisabled
    ? "off"
    : (next["reasoning_effort"] ?? reasoningObj?.["effort"])
  next["reasoning_effort"] = mapPsionicQwen4ReasoningEffort(
    rawBodyEffort,
    options?.reasoningEffort ?? "medium"
  )

  if (typeof next["preserve_thinking"] !== "boolean") {
    next["preserve_thinking"] = true
  }

  if (Array.isArray(next["tools"]) && next["tools"].length > 0) {
    next["tools"] = canonicalizeOpenAiToolsForPrefix(next["tools"])
  }

  if (Array.isArray(next["messages"])) {
    const visionReady = options?.visionReady === true
    const sanitized = sanitizeUnsupportedMediaInMessages(
      next["messages"],
      visionReady ? PSIONIC_QWEN4_AUDIO_OMITTED_TEXT : PSIONIC_QWEN4_VISION_OMITTED_TEXT,
      { allowImages: visionReady }
    )
    let curMessages = sanitized.changed ? sanitized.messages : next["messages"]
    let curChanged = sanitized.changed
    if (!visionReady) {
      const rewritten = rewriteOpenCodeUnsupportedImageNoticeInMessages(
        curMessages,
        PSIONIC_QWEN4_VISION_OMITTED_TEXT
      )
      if (rewritten.changed) {
        curMessages = rewritten.messages
        curChanged = true
      }
    }
    const prefixNorm = normalizeQwen4MessagesForPrefix(curMessages)
    if (prefixNorm.changed) {
      curMessages = prefixNorm.messages
      curChanged = true
    }
    if (curChanged) {
      next["messages"] = curMessages
    }
  }

  return next
}

/**
 * Normalizes an OpenAI-compatible `/chat/completions` JSON payload for Inkling 2 Mini:
 * - Injects recommended sampling defaults (`temperature: 0.6`, `top_p: 0.95`, `top_k: 40`)
 *   unless `OA_PSIONIC_DETERMINISTIC=1` or the caller set a positive temperature.
 * - Injects `reasoning_effort` when unset.
 * - Replaces unsupported multimodal content parts with a text placeholder while preserving
 *   canonical message ordering, `reasoning_content`, and `is_error: true` on tool messages.
 */
export const normalizePsionicRequestBody = (
  bodyObj: Record<string, unknown>,
  options: {
    readonly reasoningEffort: "low" | "medium" | "high"
    readonly deterministic: boolean
    readonly repeatSamplingBump?: boolean | 0 | 1 | 2 | undefined
    readonly workspaceSnippets?: ReadonlyArray<Qwen4WorkspaceContextSnippet> | undefined
    readonly predictedOutput?: string | undefined
  }
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...bodyObj }

  if ("prediction" in next || options.predictedOutput !== undefined) {
    const normPred = normalizeOpenAiPredictionField(next["prediction"] ?? options.predictedOutput)
    if (normPred !== undefined) {
      next["prediction"] = normPred
    } else {
      delete next["prediction"]
    }
  }

  if (
    next["spec_context_snippets"] === undefined &&
    next["speculation_corpus_hints"] === undefined &&
    options.workspaceSnippets &&
    options.workspaceSnippets.length > 0
  ) {
    const packed = buildPsionicSpecContextSnippets(options.workspaceSnippets)
    if (packed.length > 0) {
      next["spec_context_snippets"] = packed
    }
  }

  const rawTemp = next["temperature"]
  const hasExplicitPositiveTemp =
    typeof rawTemp === "number" && Number.isFinite(rawTemp) && rawTemp > 0

  if (!options.deterministic && !hasExplicitPositiveTemp) {
    next["temperature"] = 0.6
    if (next["top_p"] === undefined) {
      next["top_p"] = 0.95
    }
    if (next["top_k"] === undefined) {
      next["top_k"] = 40
    }
  }

  // Break cross-turn induction-head verbatim copying (#14226) by escalating temperature,
  // presence_penalty, and frequency_penalty whenever recent assistant reasoning repeats or
  // the harness signals tool/loop repetition (level 1 = warn/carry-over, level 2 = hard-block/consecutive repeat).
  const signalLevel: 0 | 1 | 2 =
    options.repeatSamplingBump === true
      ? 1
      : options.repeatSamplingBump === 2
        ? 2
        : options.repeatSamplingBump === 1
          ? 1
          : 0
  const reasoningSeverity: 0 | 1 | 2 = Array.isArray(next["messages"])
    ? detectReasoningRepeatSeverity(next["messages"])
    : 0
  const repeatLevel: 0 | 1 | 2 =
    signalLevel >= 2 || reasoningSeverity >= 2
      ? 2
      : signalLevel >= 1 || reasoningSeverity >= 1
        ? 1
        : 0
  if (!options.deterministic && repeatLevel > 0) {
    const targetTemp =
      repeatLevel >= 2 ? PSIONIC_REPEAT_HARD_BUMP_TEMPERATURE : PSIONIC_REPEAT_BUMP_TEMPERATURE
    const targetPres =
      repeatLevel >= 2
        ? PSIONIC_REPEAT_HARD_BUMP_PRESENCE_PENALTY
        : PSIONIC_REPEAT_BUMP_PRESENCE_PENALTY
    const targetFreq =
      repeatLevel >= 2
        ? PSIONIC_REPEAT_HARD_BUMP_FREQUENCY_PENALTY
        : PSIONIC_REPEAT_BUMP_FREQUENCY_PENALTY
    const curTemp = typeof next["temperature"] === "number" && Number.isFinite(next["temperature"])
      ? next["temperature"]
      : 0
    next["temperature"] = Math.max(curTemp, targetTemp)
    const curPres =
      typeof next["presence_penalty"] === "number" && Number.isFinite(next["presence_penalty"])
        ? next["presence_penalty"]
        : 0
    next["presence_penalty"] = Math.max(curPres, targetPres)
    const curFreq =
      typeof next["frequency_penalty"] === "number" && Number.isFinite(next["frequency_penalty"])
        ? next["frequency_penalty"]
        : 0
    next["frequency_penalty"] = Math.max(curFreq, targetFreq)
    if (next["top_p"] === undefined) next["top_p"] = 0.95
    if (next["top_k"] === undefined) next["top_k"] = 40
  }

  if (next["reasoning_effort"] === undefined) {
    next["reasoning_effort"] = options.reasoningEffort
  }

  if (Array.isArray(next["messages"])) {
    const sanitized = sanitizeUnsupportedMediaInMessages(
      next["messages"],
      PSIONIC_ATTACHMENT_OMITTED_TEXT
    )
    if (sanitized.changed) {
      next["messages"] = sanitized.messages
    }
  }

  return next
}

interface PsionicRequestMeta {
  readonly isQwen4: boolean
  readonly isErgo: boolean
  readonly isErgoLocal: boolean
  readonly modelId: string
  readonly sessionId?: string | undefined
  readonly toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
}

const toInklingReasoningEffort = (
  rawEffort: PsionicReasoningEffortInput | undefined
): "low" | "medium" | "high" => {
  if (rawEffort === "low" || rawEffort === "off") return "low"
  if (rawEffort === "high" || rawEffort === "xhigh") return "high"
  return "medium"
}

export const createPsionicProviderPlugin = (
  options: PsionicProviderPluginOptions
): Plugin.Plugin =>
  Plugin.define({
    id: "openagents.provider.psionic",
    effect: (ctx) =>
      Effect.gen(function* () {
        const providerID = Provider.ID.make(PSIONIC_PROVIDER_ID)
        const telemetryTracker = createOpenAiCompatibleTelemetryTracker<PsionicRequestMeta>()
        const qwen4ResponseMetaByRequest = new WeakMap<Request, PsionicRequestMeta>()
        const abortControllerByRequest = new WeakMap<Request, AbortController>()
        const lastRequestWasQwen4BySession = new Map<string, boolean>()
        const lastRequestWasErgoBySession = new Map<string, boolean>()
        const lastRequestWasErgoLocalBySession = new Map<string, boolean>()
        const primaryKindBySession = new Map<
          string,
          "qwen4" | "ergo_local" | "ergo" | "inkling"
        >()
        const workspaceTracker = createQwen4WorkspaceContextTracker({
          fetchImpl: options.workspaceContextFetchImpl
        })
        let lastGlobalRequestKind: "qwen4" | "ergo_local" | "ergo" | "inkling" = "inkling"
        let lastAttemptedQwen4BaseUrl = ""
        let pendingRestartedQwen4BaseUrl: string | null = null

        yield* ctx.provider.transform((editor) => {
          const contextLimit = Math.max(1024, Math.floor(options.getContextLimit()))
          const outputLimit = Math.min(8192, Math.floor(contextLimit / 4))
          const model = buildOpenAiCompatibleModelInfo({
            providerID,
            modelId: DEFAULT_PSIONIC_MODEL_ID,
            name: options.getModelDisplayName?.() ?? "Inkling 2 Mini (Local)",
            contextLimit,
            outputLimit,
            supportsTools: true,
            supportsTemperature: true,
            supportsImages: false,
            compatibility: { reasoningField: "reasoning_content" }
          })

          const rawErgoCtx = options.getErgoContextLimit?.()
          const ergoContextLimit =
            typeof rawErgoCtx === "number" && Number.isFinite(rawErgoCtx) && rawErgoCtx >= 4096
              ? Math.floor(rawErgoCtx)
              : DEFAULT_ERGO_CONTEXT_TOKENS
          const ergoModel = buildOpenAiCompatibleModelInfo({
            providerID,
            modelId: PSIONIC_ERGO_MODEL_ID,
            name: "Amazon Ergo 1.1T (Psionic)",
            contextLimit: ergoContextLimit,
            outputLimit: Math.min(DEFAULT_ERGO_OUTPUT_TOKENS, Math.floor(ergoContextLimit / 2)),
            supportsTools: true,
            supportsTemperature: true,
            supportsImages: false,
            compatibility: { reasoningField: "reasoning_content" }
          })

          const rawErgoLocalCtx = options.getErgoLocalContextLimit?.()
          const ergoLocalContextLimit =
            typeof rawErgoLocalCtx === "number" &&
            Number.isFinite(rawErgoLocalCtx) &&
            rawErgoLocalCtx >= 4096
              ? Math.floor(rawErgoLocalCtx)
              : DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS
          const ergoLocalModel = buildOpenAiCompatibleModelInfo({
            providerID,
            modelId: PSIONIC_ERGO_LOCAL_MODEL_ID,
            name: "Ergo E32 Maya-S (Local · $0)",
            contextLimit: ergoLocalContextLimit,
            outputLimit: Math.min(
              DEFAULT_ERGO_LOCAL_OUTPUT_TOKENS,
              Math.floor(ergoLocalContextLimit / 4)
            ),
            supportsTools: true,
            supportsTemperature: true,
            supportsImages: false,
            compatibility: { reasoningField: "reasoning_content" }
          })

          const qwen4Caps = buildPsionicQwen4ModelCapabilities(options)
          const qwen4Model = buildOpenAiCompatibleModelInfo({
            providerID,
            modelId: PSIONIC_QWEN4_MODEL_ID,
            name: options.getQwen4ModelDisplayName?.() ?? "Qwen4 35B-A3B",
            contextLimit: qwen4Caps.contextLimit,
            outputLimit: qwen4Caps.outputLimit,
            supportsTools: qwen4Caps.toolcall,
            supportsTemperature: true,
            supportsImages: qwen4Caps.attachment,
            compatibility: {
              reasoningField: "reasoning_content",
              supportsEffortUpdates: true
            }
          })

          editor.add(
            buildOpenAiCompatibleProviderEntry({
              providerID,
              name: "Psionic",
              baseURL: PSIONIC_PLACEHOLDER_BASE_URL,
              apiKey: "psionic-local",
              models: [model, ergoModel, ergoLocalModel, qwen4Model]
            })
          )
        })

        yield* ctx.session.hook(
          "title",
          (event) =>
            Effect.sync(() => {
              if (event.result !== undefined) return
              event.result = deriveLocalPsionicSessionTitle(event.messages)
            }),
          { providerID: PSIONIC_PROVIDER_ID }
        )

        yield* ctx.tool.hook("execute.after", (event) =>
          Effect.sync(() => {
            if (event.status !== "completed" || !event.sessionID) return
            const sid = String(event.sessionID)
            if (!workspaceTracker.recordToolCompletion(sid, event)) return
            if (
              (primaryKindBySession.get(sid) === "qwen4" ||
                lastRequestWasQwen4BySession.get(sid) === true) &&
              lastAttemptedQwen4BaseUrl.length > 0
            ) {
              workspaceTracker.schedulePush(lastAttemptedQwen4BaseUrl, sid)
            }
          })
        )

        yield* ctx.session.hook(
          "http.request",
          (event) =>
            Effect.gen(function* () {
              const { bodyText: initialBodyText, parsedBody } = yield* readJsonRequestBody(
                event.request
              )
              let bodyText = initialBodyText

              const requestedModelRaw =
                typeof parsedBody?.["model"] === "string" ? parsedBody["model"] : ""
              const isAuxiliaryKind = event.kind !== undefined && event.kind !== "primary"
              const sessionPrimaryKind = event.sessionID
                ? primaryKindBySession.get(event.sessionID)
                : undefined

              let isQwen4 = isPsionicQwen4ModelId(requestedModelRaw)
              let isErgoLocal = !isQwen4 && isPsionicErgoLocalModelId(requestedModelRaw)
              let isErgo = !isQwen4 && !isErgoLocal && isPsionicErgoModelId(requestedModelRaw)

              // Never let OpenCode's auxiliary `model.small("psionic")` (`inkling-2-mini`) cross-spawn
              // `psionic-inkling-serve` (and kill an active Qwen4/Ergo sidecar via mutual exclusion)
              // when the session's primary model is Qwen4 or Ergo.
              if (
                isAuxiliaryKind &&
                !isQwen4 &&
                !isErgoLocal &&
                !isErgo &&
                (sessionPrimaryKind === "qwen4" ||
                  sessionPrimaryKind === "ergo_local" ||
                  sessionPrimaryKind === "ergo")
              ) {
                isQwen4 = sessionPrimaryKind === "qwen4"
                isErgoLocal = sessionPrimaryKind === "ergo_local"
                isErgo = sessionPrimaryKind === "ergo"
              }

              const resolvedKind: "qwen4" | "ergo_local" | "ergo" | "inkling" = isQwen4
                ? "qwen4"
                : isErgoLocal
                  ? "ergo_local"
                  : isErgo
                    ? "ergo"
                    : "inkling"
              if (!isAuxiliaryKind) {
                lastGlobalRequestKind = resolvedKind
                if (event.sessionID) {
                  primaryKindBySession.set(event.sessionID, resolvedKind)
                  lastRequestWasQwen4BySession.set(event.sessionID, isQwen4)
                  lastRequestWasErgoBySession.set(event.sessionID, isErgo)
                  lastRequestWasErgoLocalBySession.set(event.sessionID, isErgoLocal)
                }
              } else if (event.sessionID && !primaryKindBySession.has(event.sessionID)) {
                lastRequestWasQwen4BySession.set(event.sessionID, isQwen4)
                lastRequestWasErgoBySession.set(event.sessionID, isErgo)
                lastRequestWasErgoLocalBySession.set(event.sessionID, isErgoLocal)
              }

              let targetUrl: string
              let ergoApiKey: string | undefined
              let toolParamTypes: Qwen4ToolParamSchemaMap | undefined

              const emitStatus = (phase: string, detail?: string | undefined) => {
                if (isAuxiliaryKind || !options.onTurnStatus) return
                try {
                  options.onTurnStatus({
                    ...(event.sessionID ? { sessionId: event.sessionID } : {}),
                    phase,
                    ...(detail ? { detail } : {})
                  })
                } catch {
                  // Never let UI status hooks interrupt requests.
                }
              }

              const psionicEnv = yield* loadPsionicProviderEnvConfigEffect()

              if (isQwen4) {
                if (!isAuxiliaryKind) {
                  try {
                    options.onBeforeQwen4Request?.()
                  } catch {
                    // Ignore prewarm cancellation hook errors.
                  }
                }
                let lastStartupSig = ""
                const emitStartupIfChanged = () => {
                  const startup = options.getQwen4StartupStatus?.()
                  if (!startup) return false
                  const sig = `${startup.phase}::${startup.detail ?? ""}`
                  if (sig !== lastStartupSig) {
                    lastStartupSig = sig
                    emitStatus(startup.phase, startup.detail)
                  }
                  return true
                }
                if (!emitStartupIfChanged()) {
                  emitStatus("Preparing Qwen4 35B-A3B…", "Checking local Psionic server")
                }
                const startupPoll = options.getQwen4StartupStatus
                  ? setInterval(() => {
                      emitStartupIfChanged()
                    }, 120)
                  : null
                let resolvedFromCallback: string
                try {
                  resolvedFromCallback = options.ensureQwen4ServerBaseUrl
                    ? yield* Effect.promise(() => options.ensureQwen4ServerBaseUrl!())
                    : Option.getOrElse(psionicEnv.qwen4Url, () => DEFAULT_QWEN4_BASE_URL)
                } finally {
                  if (startupPoll !== null) {
                    clearInterval(startupPoll)
                  }
                }
                let rawQwen4Base = resolvedFromCallback
                if (
                  pendingRestartedQwen4BaseUrl !== null &&
                  resolvedFromCallback === lastAttemptedQwen4BaseUrl
                ) {
                  rawQwen4Base = pendingRestartedQwen4BaseUrl
                }
                pendingRestartedQwen4BaseUrl = null
                lastAttemptedQwen4BaseUrl = rawQwen4Base
                targetUrl = resolvePsionicQwen4ChatCompletionsUrl(rawQwen4Base)
                if (!isAuxiliaryKind && event.sessionID) {
                  workspaceTracker.schedulePush(rawQwen4Base, event.sessionID)
                }
                if (parsedBody !== null) {
                  toolParamTypes = extractQwen4ToolParamTypes(parsedBody["tools"])
                  const rawBump = options.shouldBumpSampling?.(event.sessionID)
                  const repeatBump: boolean | 0 | 1 | 2 =
                    rawBump === true || rawBump === 1 || rawBump === 2 ? rawBump : 0
                  bodyText = JSON.stringify(
                    normalizePsionicQwen4RequestBody(parsedBody, {
                      reasoningEffort: options.getReasoningEffort?.() ?? "medium",
                      deterministic: psionicEnv.deterministic,
                      visionReady: options.isQwen4VisionReady?.() === true,
                      repeatSamplingBump: repeatBump
                    })
                  )
                }
                const approxKb = Math.max(1, Math.round((bodyText?.length ?? 0) / 1024))
                emitStatus("Sending prompt…", `Qwen4 35B-A3B · Local (~${approxKb} KB)`)
              } else if (isErgoLocal) {
                emitStatus("Starting Ergo 1.1T…", "Local Metal 4 runtime")
                const rawErgoLocalBase = options.ensureErgoLocalServerBaseUrl
                  ? yield* Effect.promise(() => options.ensureErgoLocalServerBaseUrl!())
                  : Option.getOrElse(psionicEnv.ergoLocalUrl, () => DEFAULT_ERGO_LOCAL_BASE_URL)
                targetUrl = resolvePsionicErgoChatCompletionsUrl(rawErgoLocalBase)
                if (parsedBody !== null) {
                  const rawBump = options.shouldBumpSampling?.(event.sessionID)
                  const repeatBump: boolean | 0 | 1 | 2 =
                    rawBump === true || rawBump === 1 || rawBump === 2 ? rawBump : 0
                  bodyText = JSON.stringify(
                    normalizePsionicErgoRequestBody(parsedBody, PSIONIC_ERGO_LOCAL_MODEL_ID, {
                      deterministic: psionicEnv.deterministic,
                      repeatSamplingBump: repeatBump
                    })
                  )
                }
                emitStatus("Prefilling prompt…", "Ergo 1.1T · Local Metal 4")
              } else if (isErgo) {
                emitStatus("Connecting to Ergo 1.1T…", "Remote inference endpoint")
                const rawErgoBase = options.resolveErgoServerBaseUrl
                  ? yield* Effect.promise(() =>
                      Promise.resolve(options.resolveErgoServerBaseUrl!())
                    )
                  : Option.getOrElse(psionicEnv.ergoUrl, () => "")
                targetUrl = resolvePsionicErgoChatCompletionsUrl(rawErgoBase)
                const apiKey = (
                  options.getErgoApiKey?.() ??
                  Option.getOrElse(Option.map(psionicEnv.ergoApiKey, Redacted.value), () => "")
                ).trim()
                if (apiKey.length > 0) {
                  ergoApiKey = apiKey
                }
                if (parsedBody !== null) {
                  const rawBump = options.shouldBumpSampling?.(event.sessionID)
                  const repeatBump: boolean | 0 | 1 | 2 =
                    rawBump === true || rawBump === 1 || rawBump === 2 ? rawBump : 0
                  bodyText = JSON.stringify(
                    normalizePsionicErgoRequestBody(parsedBody, PSIONIC_ERGO_MODEL_ID, {
                      deterministic: psionicEnv.deterministic,
                      repeatSamplingBump: repeatBump
                    })
                  )
                }
                emitStatus("Waiting for response…", "Ergo 1.1T")
              } else {
                emitStatus("Starting Inkling 2 Mini…", "Checking local Psionic server")
                const liveBaseUrl = yield* Effect.promise(() => options.ensureServerBaseUrl())
                targetUrl = resolvePsionicChatCompletionsUrl(liveBaseUrl)
                if (parsedBody !== null) {
                  const rawBump = options.shouldBumpSampling?.(event.sessionID)
                  const repeatBump: boolean | 0 | 1 | 2 =
                    rawBump === true || rawBump === 1 || rawBump === 2 ? rawBump : 0
                  const normalized = normalizePsionicRequestBody(parsedBody, {
                    reasoningEffort: toInklingReasoningEffort(options.getReasoningEffort?.()),
                    deterministic: psionicEnv.deterministic,
                    repeatSamplingBump: repeatBump,
                    workspaceSnippets:
                      !isAuxiliaryKind && event.sessionID
                        ? workspaceTracker.getSnippets(event.sessionID)
                        : undefined
                  })
                  bodyText = JSON.stringify(normalized)
                }
                emitStatus("Prefilling prompt…", "Inkling 2 Mini · Local")
              }

              const headers = buildOpenAiCompatibleHeaders(event.request.headers, {
                stripAuthorization: true,
                apiKey: ergoApiKey,
                clientHeader: "opencode-v2-effect"
              })

              const reqAbort = new AbortController()
              const mergedSignal = event.request.signal
                ? AbortSignal.any([event.request.signal, reqAbort.signal])
                : reqAbort.signal
              if (!isAuxiliaryKind && event.sessionID) {
                const sid = event.sessionID
                options.onStreamPhaseChange?.(sid, "no_output")
                options.registerActiveStreamCanceller?.(sid, () => {
                  reqAbort.abort(new Error("steer_preempted_idle_sample"))
                })
                mergedSignal.addEventListener(
                  "abort",
                  () => {
                    options.registerActiveStreamCanceller?.(sid, null)
                  },
                  { once: true }
                )
              }

              const meta: PsionicRequestMeta = {
                isQwen4,
                isErgo,
                isErgoLocal,
                modelId: isQwen4
                  ? PSIONIC_QWEN4_MODEL_ID
                  : isErgoLocal
                    ? `${PSIONIC_PROVIDER_ID}/${PSIONIC_ERGO_LOCAL_MODEL_ID}`
                    : isErgo
                      ? `${PSIONIC_PROVIDER_ID}/${PSIONIC_ERGO_MODEL_ID}`
                      : `${PSIONIC_PROVIDER_ID}/${DEFAULT_PSIONIC_MODEL_ID}`,
                ...(event.sessionID ? { sessionId: event.sessionID } : {}),
                ...(toolParamTypes !== undefined ? { toolParamTypes } : {})
              }
              const trackedReq = telemetryTracker.buildTrackedRequest({
                targetUrl,
                method: event.request.method,
                headers,
                bodyText,
                signal: mergedSignal,
                meta
              })
              if (isQwen4) {
                qwen4ResponseMetaByRequest.set(trackedReq, meta)
              }
              abortControllerByRequest.set(trackedReq, reqAbort)
              event.request = trackedReq
            }),
          { providerID: PSIONIC_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "http.response",
          (event) =>
            Effect.sync(() => {
              const qwen4Meta = qwen4ResponseMetaByRequest.get(event.request)
              const reqAbort = abortControllerByRequest.get(event.request)
              const suppressAuxiliaryTelemetry = event.kind === "title"
              const sid = event.sessionID ?? qwen4Meta?.sessionId
              let rawResponse = event.response
              if (
                !suppressAuxiliaryTelemetry &&
                sid &&
                rawResponse.body &&
                options.registerActiveStreamCanceller
              ) {
                const upstreamReader = rawResponse.body.getReader()
                let cancelledUpstream = false
                let sourceClosed = false
                let resolveEarlyClose: (() => void) | null = null
                const earlyClosePromise = new Promise<{
                  readonly done: true
                  readonly value: undefined
                }>((resolve) => {
                  resolveEarlyClose = () => resolve({ done: true, value: undefined })
                })
                const clearCanceller = () => {
                  options.registerActiveStreamCanceller?.(sid, null)
                }
                const cancelUpstream = () => {
                  resolveEarlyClose?.()
                  if (cancelledUpstream) return
                  cancelledUpstream = true
                  void upstreamReader.cancel().catch(() => undefined)
                }
                options.registerActiveStreamCanceller(sid, () => {
                  cancelUpstream()
                  reqAbort?.abort(new Error("steer_preempted_idle_sample"))
                })
                if (reqAbort?.signal) {
                  reqAbort.signal.addEventListener("abort", () => cancelUpstream(), { once: true })
                }
                const guardedStream = new ReadableStream<Uint8Array>({
                  async pull(controller) {
                    if (sourceClosed) {
                      clearCanceller()
                      cancelUpstream()
                      return
                    }
                    if (reqAbort?.signal.aborted) {
                      clearCanceller()
                      cancelUpstream()
                      sourceClosed = true
                      controller.error(new Error("steer_preempted_idle_sample"))
                      return
                    }
                    try {
                      const { value, done } = await Promise.race([
                        upstreamReader.read(),
                        earlyClosePromise
                      ])
                      if (reqAbort?.signal.aborted) {
                        clearCanceller()
                        cancelUpstream()
                        sourceClosed = true
                        controller.error(new Error("steer_preempted_idle_sample"))
                        return
                      }
                      if (done) {
                        clearCanceller()
                        sourceClosed = true
                        controller.close()
                        return
                      }
                      options.onStreamPhaseChange?.(sid, "streaming")
                      if (value) {
                        controller.enqueue(value)
                      }
                    } catch (err) {
                      clearCanceller()
                      sourceClosed = true
                      controller.error(err)
                    }
                  },
                  cancel() {
                    clearCanceller()
                    sourceClosed = true
                    cancelUpstream()
                  }
                })
                rawResponse = new Response(guardedStream, {
                  status: rawResponse.status,
                  statusText: rawResponse.statusText,
                  headers: rawResponse.headers
                })
              } else if (sid && !suppressAuxiliaryTelemetry) {
                options.registerActiveStreamCanceller?.(sid, null)
              }

              const normalizedResponse = qwen4Meta
                ? wrapPsionicQwen4ResponseForToolCalls(rawResponse, {
                    toolParamTypes: qwen4Meta.toolParamTypes,
                    onStatus:
                      suppressAuxiliaryTelemetry || !options.onTurnStatus
                        ? undefined
                        : (status) => {
                            options.onTurnStatus?.({
                              ...(qwen4Meta.sessionId ? { sessionId: qwen4Meta.sessionId } : {}),
                              ...status
                            })
                          }
                  })
                : rawResponse
              event.response = telemetryTracker.wrapResponse(event.request, normalizedResponse, {
                onTelemetry: suppressAuxiliaryTelemetry ? undefined : options.onTelemetry,
                onStreamProgress:
                  suppressAuxiliaryTelemetry || !qwen4Meta
                    ? undefined
                    : options.onQwen4StreamProgress,
                isDsparkActive: (meta) =>
                  meta?.isQwen4 === true
                    ? options.isQwen4MtpActive?.() === true
                    : meta?.isErgo === true || meta?.isErgoLocal === true
                      ? true
                      : options.isDsparkActive?.() === true,
                emitFallbackWithoutUsage: (meta) =>
                  meta?.isQwen4 === true || meta?.isErgo === true || meta?.isErgoLocal === true
              })
            }),
          { providerID: PSIONIC_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "retry",
          (event) =>
            Effect.gen(function* () {
              const status = event.error.status
              const errMsg = String(event.error.message ?? "")
              // Never retry intentional steer preemption or user aborts (and never restart sidecar on abort).
              if (
                errMsg.includes("steer_preempted_idle_sample") ||
                errMsg.includes("AbortError")
              ) {
                event.decision = { retry: false }
                return
              }
              // Never retry HTTP 400 client/schema errors.
              if (status === 400) {
                event.decision = { retry: false }
                return
              }
              const eventModelId = String(event.model?.id ?? "")
              const sessionWasQwen4 =
                isPsionicQwen4ModelId(eventModelId) ||
                (eventModelId.length === 0 &&
                  (event.sessionID
                    ? lastRequestWasQwen4BySession.get(event.sessionID) === true
                    : lastGlobalRequestKind === "qwen4"))
              if (sessionWasQwen4) {
                if (event.attempt > 2) {
                  event.decision = { retry: false }
                  return
                }
                if (status === undefined || status === 502 || status === 503) {
                  if (options.restartQwen4Server) {
                    const restartedUrl = yield* Effect.promise(() =>
                      options
                        .restartQwen4Server!()
                        .then((url) => (typeof url === "string" ? url : ""))
                        .catch(() => null)
                    )
                    if (restartedUrl === null) {
                      event.decision = { retry: false }
                      return
                    }
                    if (restartedUrl.trim().length > 0) {
                      pendingRestartedQwen4BaseUrl = restartedUrl.trim()
                    }
                  }
                  event.decision = { retry: true, delay: 250 }
                  return
                }
                event.decision = { retry: false }
                return
              }
              const sessionWasErgoLocal = event.sessionID
                ? lastRequestWasErgoLocalBySession.get(event.sessionID) === true
                : lastGlobalRequestKind === "ergo_local"
              if (sessionWasErgoLocal) {
                if (event.attempt > 2) {
                  event.decision = { retry: false }
                  return
                }
                if (status === undefined || status === 502 || status === 503) {
                  if (options.restartErgoLocalServer) {
                    const restarted = yield* Effect.promise(() =>
                      options
                        .restartErgoLocalServer!()
                        .then(() => true)
                        .catch(() => false)
                    )
                    if (!restarted) {
                      event.decision = { retry: false }
                      return
                    }
                  }
                  event.decision = { retry: true, delay: 300 }
                  return
                }
                event.decision = { retry: false }
                return
              }
              // Do not restart local Inkling sidecar when a remote Psionic Ergo request fails.
              const sessionWasErgo = event.sessionID
                ? lastRequestWasErgoBySession.get(event.sessionID) === true
                : false
              if (sessionWasErgo) {
                if (event.attempt <= 2 && (status === 502 || status === 503)) {
                  event.decision = { retry: true, delay: 400 }
                  return
                }
                event.decision = { retry: false }
                return
              }
              // OpenCode increments `attempt` before invoking the retry hook (initial try = 1,
              // first retry = 2, second retry = 3). Allow at most one restart-and-retry.
              if (event.attempt > 2) {
                event.decision = { retry: false }
                return
              }
              if (status === undefined || status === 502 || status === 503) {
                if (options.restartServer) {
                  const restarted = yield* Effect.promise(() =>
                    options
                      .restartServer!()
                      .then(() => true)
                      .catch(() => false)
                  )
                  if (!restarted) {
                    event.decision = { retry: false }
                    return
                  }
                }
                event.decision = { retry: true, delay: 250 }
                return
              }
              event.decision = { retry: false }
            }),
          { providerID: PSIONIC_PROVIDER_ID }
        )
      })
  })
