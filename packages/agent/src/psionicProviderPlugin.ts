/**
 * OpenAgents Psionic Local Provider Effect Plugin for OpenCode v2 (`openagents.provider.psionic`).
 *
 * Uses `@opencode/plugin/effect` (`Plugin.define({ id, effect })`) to register the
 * `psionic` local inference provider backed by `psionic-inkling-serve` over loopback HTTP,
 * normalize Inkling 2 Mini sampling/reasoning parameters, strip unsupported multimodal parts,
 * and perform a single bounded restart-and-retry on loopback connection failures.
 */
import { Plugin, Provider } from "@opencode/plugin/effect"
import { Effect } from "effect"
import { stripForeignGoogleThoughtSignatures } from "@openagentsinc/shared/vertex-thoughts.ts"
import {
  detectReasoningRepeatSeverity,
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
  type ProviderTurnTelemetry
} from "./providers/openAiCompatiblePlugin.ts"

export const PSIONIC_PROVIDER_ID = "psionic"
export const DEFAULT_PSIONIC_MODEL_ID = "inkling-2-mini"
export const PSIONIC_ERGO_MODEL_ID = "ergo-1.1t"
export const PSIONIC_ERGO_LOCAL_MODEL_ID = "ergo-e32-maya-s"
export const DEFAULT_ERGO_CONTEXT_TOKENS = 131_072
export const DEFAULT_ERGO_OUTPUT_TOKENS = 16_384
export const DEFAULT_ERGO_BASE_URL = "http://127.0.0.1:8091/v1"
export const DEFAULT_ERGO_LOCAL_CONTEXT_TOKENS = 32_768
export const DEFAULT_ERGO_LOCAL_OUTPUT_TOKENS = 8_192
export const DEFAULT_ERGO_LOCAL_BASE_URL = "http://127.0.0.1:8092/v1"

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
const UNSUPPORTED_MEDIA_PART_TYPES = new Set([
  "image_url",
  "input_image",
  "image",
  "audio",
  "video"
])

export type PsionicTurnTelemetry = ProviderTurnTelemetry
export type PsionicServerMetrics = ProviderServerMetrics
export type PsionicRawUsage = ProviderRawUsage

export const extractPsionicUsageFromPayload = extractProviderUsageFromPayload
export const extractPsionicServerMetricsFromPayload = extractProviderServerMetricsFromPayload
export const computePsionicTurnTelemetry = computeProviderTurnTelemetry
export const wrapPsionicResponseForTelemetry = wrapProviderResponseForTelemetry

export interface PsionicProviderPluginOptions {
  readonly ensureServerBaseUrl: () => Promise<string>
  readonly restartServer?: (() => Promise<string>) | undefined
  readonly getContextLimit: () => number
  readonly getReasoningEffort?: (() => "low" | "medium" | "high") | undefined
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
  readonly onTelemetry?: ((telemetry: PsionicTurnTelemetry) => void) | undefined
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
  omittedText: string
): { readonly messages: ReadonlyArray<unknown>; readonly changed: boolean } => {
  const sigStripped = stripForeignGoogleThoughtSignatures(rawMessages)
  let messagesChanged = sigStripped.mutated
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
      if (isUnsupportedMediaPart(part)) {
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

const isUnsupportedMediaPart = (part: unknown): boolean => {
  if (typeof part !== "object" || part === null || Array.isArray(part)) return false
  const record = part as Record<string, unknown>
  const type = typeof record["type"] === "string" ? record["type"].trim().toLowerCase() : ""
  if (UNSUPPORTED_MEDIA_PART_TYPES.has(type)) return true
  if ("image_url" in record && record["image_url"] !== undefined) return true
  return false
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
  }
): Record<string, unknown> => {
  const next: Record<string, unknown> = { ...bodyObj }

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
  readonly isErgo: boolean
  readonly isErgoLocal: boolean
  readonly modelId: string
  readonly sessionId?: string | undefined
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
        const lastRequestWasErgoBySession = new Map<string, boolean>()
        const lastRequestWasErgoLocalBySession = new Map<string, boolean>()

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

          editor.add(
            buildOpenAiCompatibleProviderEntry({
              providerID,
              name: "Psionic",
              baseURL: PSIONIC_PLACEHOLDER_BASE_URL,
              apiKey: "psionic-local",
              models: [model, ergoModel, ergoLocalModel]
            })
          )
        })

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
              const isErgoLocal = isPsionicErgoLocalModelId(requestedModelRaw)
              const isErgo = !isErgoLocal && isPsionicErgoModelId(requestedModelRaw)
              if (event.sessionID) {
                lastRequestWasErgoBySession.set(event.sessionID, isErgo)
                lastRequestWasErgoLocalBySession.set(event.sessionID, isErgoLocal)
              }

              let targetUrl: string
              let ergoApiKey: string | undefined

              if (isErgoLocal) {
                const rawErgoLocalBase = options.ensureErgoLocalServerBaseUrl
                  ? yield* Effect.promise(() => options.ensureErgoLocalServerBaseUrl!())
                  : (process.env["OA_PSIONIC_ERGO_LOCAL_URL"] ?? DEFAULT_ERGO_LOCAL_BASE_URL)
                targetUrl = resolvePsionicErgoChatCompletionsUrl(rawErgoLocalBase)
                if (parsedBody !== null) {
                  const rawBump = options.shouldBumpSampling?.(event.sessionID)
                  const repeatBump: boolean | 0 | 1 | 2 =
                    rawBump === true || rawBump === 1 || rawBump === 2 ? rawBump : 0
                  bodyText = JSON.stringify(
                    normalizePsionicErgoRequestBody(parsedBody, PSIONIC_ERGO_LOCAL_MODEL_ID, {
                      deterministic: process.env["OA_PSIONIC_DETERMINISTIC"] === "1",
                      repeatSamplingBump: repeatBump
                    })
                  )
                }
              } else if (isErgo) {
                const rawErgoBase = options.resolveErgoServerBaseUrl
                  ? yield* Effect.promise(() =>
                      Promise.resolve(options.resolveErgoServerBaseUrl!())
                    )
                  : (process.env["OA_PSIONIC_ERGO_URL"] ?? "")
                targetUrl = resolvePsionicErgoChatCompletionsUrl(rawErgoBase)
                const apiKey = (
                  options.getErgoApiKey?.() ??
                  process.env["OA_PSIONIC_ERGO_API_KEY"] ??
                  ""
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
                      deterministic: process.env["OA_PSIONIC_DETERMINISTIC"] === "1",
                      repeatSamplingBump: repeatBump
                    })
                  )
                }
              } else {
                const liveBaseUrl = yield* Effect.promise(() => options.ensureServerBaseUrl())
                targetUrl = resolvePsionicChatCompletionsUrl(liveBaseUrl)
                if (parsedBody !== null) {
                  const rawBump = options.shouldBumpSampling?.(event.sessionID)
                  const repeatBump: boolean | 0 | 1 | 2 =
                    rawBump === true || rawBump === 1 || rawBump === 2 ? rawBump : 0
                  const normalized = normalizePsionicRequestBody(parsedBody, {
                    reasoningEffort: options.getReasoningEffort?.() ?? "medium",
                    deterministic: process.env["OA_PSIONIC_DETERMINISTIC"] === "1",
                    repeatSamplingBump: repeatBump
                  })
                  bodyText = JSON.stringify(normalized)
                }
              }

              const headers = buildOpenAiCompatibleHeaders(event.request.headers, {
                stripAuthorization: true,
                apiKey: ergoApiKey,
                clientHeader: "opencode-v2-effect"
              })

              event.request = telemetryTracker.buildTrackedRequest({
                targetUrl,
                method: event.request.method,
                headers,
                bodyText,
                meta: {
                  isErgo,
                  isErgoLocal,
                  modelId: isErgoLocal
                    ? `${PSIONIC_PROVIDER_ID}/${PSIONIC_ERGO_LOCAL_MODEL_ID}`
                    : isErgo
                      ? `${PSIONIC_PROVIDER_ID}/${PSIONIC_ERGO_MODEL_ID}`
                      : `${PSIONIC_PROVIDER_ID}/${DEFAULT_PSIONIC_MODEL_ID}`,
                  ...(event.sessionID ? { sessionId: event.sessionID } : {})
                }
              })
            }),
          { providerID: PSIONIC_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "http.response",
          (event) =>
            Effect.sync(() => {
              event.response = telemetryTracker.wrapResponse(event.request, event.response, {
                onTelemetry: options.onTelemetry,
                isDsparkActive: (meta) =>
                  meta?.isErgo === true || meta?.isErgoLocal === true
                    ? true
                    : options.isDsparkActive?.() === true,
                emitFallbackWithoutUsage: (meta) =>
                  meta?.isErgo === true || meta?.isErgoLocal === true
              })
            }),
          { providerID: PSIONIC_PROVIDER_ID }
        )

        yield* ctx.session.hook(
          "retry",
          (event) =>
            Effect.gen(function* () {
              const status = event.error.status
              // Never retry HTTP 400 client/schema errors.
              if (status === 400) {
                event.decision = { retry: false }
                return
              }
              const sessionWasErgoLocal = event.sessionID
                ? lastRequestWasErgoLocalBySession.get(event.sessionID) === true
                : false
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
