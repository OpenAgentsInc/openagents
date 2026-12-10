import {
  GEMINI_LIVE_DEFAULT_LANGUAGE,
  GEMINI_LIVE_DEFAULT_MODEL,
  GEMINI_LIVE_DEFAULT_VOICE,
  type VoiceAuthGrant,
  type VoiceFunctionDeclaration,
  type VoiceSessionConfig,
  type VoiceToolCall,
  type VoiceToolScheduling
} from "./contracts.ts"

export const GEMINI_LIVE_WS_HOST = "generativelanguage.googleapis.com"
export const GEMINI_LIVE_DEFAULT_API_VERSION = "v1beta"
export const GEMINI_LIVE_INPUT_SAMPLE_RATE = 16_000
export const GEMINI_LIVE_OUTPUT_SAMPLE_RATE = 24_000

export function normalizeGeminiModelName(model: string): string {
  const trimmed = model.trim()
  if (!trimmed) return `models/${GEMINI_LIVE_DEFAULT_MODEL}`
  return trimmed.startsWith("models/") ? trimmed : `models/${trimmed}`
}

/**
 * Builds the Gemini Live API WebSocket endpoint.
 *
 * Uses `BidiGenerateContentConstrained?access_token=...` for short-lived ephemeral
 * tokens (`auth_tokens/...`) and `BidiGenerateContent?key=...` for direct API keys.
 */
export function buildGeminiLiveWebSocketUrl(grant: VoiceAuthGrant): string {
  const version = (grant.apiVersion ?? GEMINI_LIVE_DEFAULT_API_VERSION).trim() || "v1beta"
  const authToken = grant.authToken?.trim()
  if (authToken) {
    return `wss://${GEMINI_LIVE_WS_HOST}/ws/google.ai.generativelanguage.${version}.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(authToken)}`
  }
  const apiKey = grant.apiKey?.trim()
  if (apiKey) {
    return `wss://${GEMINI_LIVE_WS_HOST}/ws/google.ai.generativelanguage.${version}.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`
  }
  throw new Error("Gemini Live connection requires either an ephemeral authToken or apiKey.")
}

export type BidiToolEntry =
  | { readonly googleSearch: Record<string, never> }
  | { readonly functionDeclarations: ReadonlyArray<VoiceFunctionDeclaration> }

export interface BidiGenerateContentSetupPayload {
  readonly setup: {
    readonly model: string
    readonly generationConfig: {
      readonly responseModalities: ReadonlyArray<"AUDIO" | "TEXT">
      readonly temperature?: number | undefined
      readonly topP?: number | undefined
      readonly topK?: number | undefined
      readonly maxOutputTokens?: number | undefined
      readonly seed?: number | undefined
      readonly presencePenalty?: number | undefined
      readonly frequencyPenalty?: number | undefined
      readonly mediaResolution?: string | undefined
      readonly enableAffectiveDialog?: boolean | undefined
      readonly speechConfig: {
        readonly languageCode?: string | undefined
        readonly voiceConfig: {
          readonly prebuiltVoiceConfig: {
            readonly voiceName: string
          }
        }
      }
      readonly thinkingConfig?: {
        readonly thinkingLevel?: "LOW" | "MEDIUM" | "HIGH" | undefined
        readonly thinkingBudget?: number | undefined
        readonly includeThoughts?: boolean | undefined
      } | undefined
    }
    readonly systemInstruction?: {
      readonly parts: ReadonlyArray<{ readonly text: string }>
    } | undefined
    readonly tools?: ReadonlyArray<BidiToolEntry> | undefined
    readonly realtimeInputConfig?: Record<string, unknown> | undefined
    readonly proactivity?: { readonly proactiveAudio: boolean } | undefined
    readonly sessionResumption?: {
      readonly handle?: string | undefined
    } | undefined
    readonly inputAudioTranscription?: Record<string, never> | undefined
    readonly outputAudioTranscription?: Record<string, never> | undefined
    readonly contextWindowCompression?: {
      readonly slidingWindow: Record<string, never>
    } | undefined
  }
}

export function buildSetupMessage(
  config: Partial<VoiceSessionConfig> = {}
): BidiGenerateContentSetupPayload {
  const model = normalizeGeminiModelName(config.model ?? GEMINI_LIVE_DEFAULT_MODEL)
  const voiceName = (config.voiceName ?? GEMINI_LIVE_DEFAULT_VOICE).trim() || GEMINI_LIVE_DEFAULT_VOICE
  const languageCode = (config.languageCode ?? GEMINI_LIVE_DEFAULT_LANGUAGE).trim()
  const thinkingLevel = config.thinkingLevel ?? "MINIMAL"
  const systemInstruction = config.systemInstruction?.trim()

  const speechConfig: {
    languageCode?: string
    voiceConfig: { prebuiltVoiceConfig: { voiceName: string } }
  } = {
    voiceConfig: {
      prebuiltVoiceConfig: { voiceName }
    }
  }
  if (languageCode) {
    speechConfig.languageCode = languageCode
  }

  const thinkingConfig: {
    thinkingLevel?: "LOW" | "MEDIUM" | "HIGH"
    thinkingBudget?: number
    includeThoughts?: boolean
  } = {}
  if (thinkingLevel === "LOW" || thinkingLevel === "MEDIUM" || thinkingLevel === "HIGH") {
    thinkingConfig.thinkingLevel = thinkingLevel
  }
  if (typeof config.thinkingBudget === "number" && Number.isFinite(config.thinkingBudget)) {
    thinkingConfig.thinkingBudget = Math.max(0, Math.round(config.thinkingBudget))
  }
  if (config.includeThoughts === true) {
    thinkingConfig.includeThoughts = true
  }

  const generationConfig: {
    responseModalities: ReadonlyArray<"AUDIO" | "TEXT">
    speechConfig: typeof speechConfig
    temperature?: number
    topP?: number
    topK?: number
    maxOutputTokens?: number
    seed?: number
    presencePenalty?: number
    frequencyPenalty?: number
    mediaResolution?: string
    enableAffectiveDialog?: boolean
    thinkingConfig?: typeof thinkingConfig
  } = {
    responseModalities: ["AUDIO"],
    speechConfig
  }
  if (typeof config.temperature === "number" && Number.isFinite(config.temperature)) {
    generationConfig.temperature = config.temperature
  }
  if (typeof config.topP === "number" && Number.isFinite(config.topP)) {
    generationConfig.topP = config.topP
  }
  if (typeof config.topK === "number" && Number.isFinite(config.topK)) {
    generationConfig.topK = Math.max(1, Math.round(config.topK))
  }
  if (typeof config.maxOutputTokens === "number" && Number.isFinite(config.maxOutputTokens)) {
    generationConfig.maxOutputTokens = Math.max(1, Math.round(config.maxOutputTokens))
  }
  if (typeof config.seed === "number" && Number.isFinite(config.seed)) {
    generationConfig.seed = Math.round(config.seed)
  }
  if (typeof config.presencePenalty === "number" && Number.isFinite(config.presencePenalty)) {
    generationConfig.presencePenalty = config.presencePenalty
  }
  if (typeof config.frequencyPenalty === "number" && Number.isFinite(config.frequencyPenalty)) {
    generationConfig.frequencyPenalty = config.frequencyPenalty
  }
  if (config.mediaResolution) {
    generationConfig.mediaResolution = config.mediaResolution
  }
  if (config.enableAffectiveDialog === true) {
    generationConfig.enableAffectiveDialog = true
  }
  if (Object.keys(thinkingConfig).length > 0) {
    generationConfig.thinkingConfig = thinkingConfig
  }

  const realtimeInputConfig: Record<string, unknown> = {}
  if (config.realtimeInputConfig) {
    const rt = config.realtimeInputConfig
    if (rt.automaticActivityDetection) {
      const aad: Record<string, unknown> = {}
      if (typeof rt.automaticActivityDetection.disabled === "boolean") {
        aad["disabled"] = rt.automaticActivityDetection.disabled
      }
      if (rt.automaticActivityDetection.startOfSpeechSensitivity) {
        aad["startOfSpeechSensitivity"] = rt.automaticActivityDetection.startOfSpeechSensitivity
      }
      if (rt.automaticActivityDetection.endOfSpeechSensitivity) {
        aad["endOfSpeechSensitivity"] = rt.automaticActivityDetection.endOfSpeechSensitivity
      }
      if (
        typeof rt.automaticActivityDetection.prefixPaddingMs === "number" &&
        Number.isFinite(rt.automaticActivityDetection.prefixPaddingMs)
      ) {
        aad["prefixPaddingMs"] = Math.max(0, Math.round(rt.automaticActivityDetection.prefixPaddingMs))
      }
      if (
        typeof rt.automaticActivityDetection.silenceDurationMs === "number" &&
        Number.isFinite(rt.automaticActivityDetection.silenceDurationMs)
      ) {
        aad["silenceDurationMs"] = Math.max(
          50,
          Math.round(rt.automaticActivityDetection.silenceDurationMs)
        )
      }
      if (Object.keys(aad).length > 0) {
        realtimeInputConfig["automaticActivityDetection"] = aad
      }
    }
    if (rt.activityHandling) {
      realtimeInputConfig["activityHandling"] = rt.activityHandling
    }
    if (rt.turnCoverage) {
      realtimeInputConfig["turnCoverage"] = rt.turnCoverage
    }
  }

  const tools: Array<BidiToolEntry> = []
  if (config.enableGoogleSearch) {
    tools.push({ googleSearch: {} })
  }
  if (config.tools && config.tools.length > 0) {
    // Deeper thinking modes (LOW/MEDIUM/HIGH) require NON_BLOCKING declarations.
    const declarations = config.tools.map((fn) => ({
      name: fn.name,
      description: fn.description,
      behavior: fn.behavior ?? "NON_BLOCKING",
      ...(fn.parameters ? { parameters: fn.parameters } : {})
    }))
    tools.push({ functionDeclarations: declarations })
  }

  const resumptionHandle = config.resumptionHandle?.trim()

  return {
    setup: {
      model,
      generationConfig,
      ...(systemInstruction
        ? { systemInstruction: { parts: [{ text: systemInstruction }] } }
        : {}),
      ...(tools.length > 0 ? { tools } : {}),
      ...(Object.keys(realtimeInputConfig).length > 0 ? { realtimeInputConfig } : {}),
      ...(config.proactiveAudio === true ? { proactivity: { proactiveAudio: true } } : {}),
      ...(config.enableSessionResumption !== false
        ? { sessionResumption: resumptionHandle ? { handle: resumptionHandle } : {} }
        : {}),
      ...(config.enableInputTranscription !== false ? { inputAudioTranscription: {} } : {}),
      ...(config.enableOutputTranscription !== false ? { outputAudioTranscription: {} } : {}),
      ...(config.enableContextCompression !== false
        ? { contextWindowCompression: { slidingWindow: {} } }
        : {})
    }
  }
}

export function buildAudioInputMessage(
  pcm16Base64: string,
  sampleRate = GEMINI_LIVE_INPUT_SAMPLE_RATE
): Record<string, unknown> {
  return {
    realtimeInput: {
      audio: {
        data: pcm16Base64,
        mimeType: `audio/pcm;rate=${sampleRate}`
      }
    }
  }
}

export function buildTextInputMessage(text: string): Record<string, unknown> {
  return {
    realtimeInput: {
      text
    }
  }
}

export function buildVideoFrameMessage(
  imageBase64: string,
  mimeType: "image/jpeg" | "image/png" = "image/jpeg"
): Record<string, unknown> {
  return {
    realtimeInput: {
      video: {
        data: imageBase64,
        mimeType
      }
    }
  }
}

export function buildAudioStreamEndMessage(): Record<string, unknown> {
  return {
    realtimeInput: {
      audioStreamEnd: true
    }
  }
}

export interface ToolResponsePayloadItem {
  readonly id: string
  readonly name: string
  readonly response: Record<string, unknown>
  readonly scheduling?: VoiceToolScheduling | undefined
}

/**
 * Builds a `BidiGenerateContentToolResponse` message matching incoming `toolCall` IDs.
 *
 * When `allowScheduling` is true (`MINIMAL` thinking mode), attaches `scheduling`
 * (`INTERRUPT`, `WHEN_IDLE`, or `SILENT`); omits it in deeper thinking modes where
 * Gemini Live disallows explicit function response scheduling.
 */
export function buildToolResponseMessage(
  responses: ReadonlyArray<ToolResponsePayloadItem>,
  allowScheduling = true
): Record<string, unknown> {
  return {
    toolResponse: {
      functionResponses: responses.map((item) => ({
        id: item.id,
        name: item.name,
        response: item.response,
        ...(allowScheduling && item.scheduling ? { scheduling: item.scheduling } : {})
      }))
    }
  }
}

/**
 * Pushes a live non-interrupting context update into the active Gemini Live session
 * (`turnComplete: false`) so Sarah learns about completed background tasks, active
 * project switches, or newly created threads without triggering a spurious turn.
 */
export function buildContextUpdateMessage(text: string): Record<string, unknown> {
  return {
    clientContent: {
      turns: [
        {
          role: "user",
          parts: [{ text }]
        }
      ],
      turnComplete: false
    }
  }
}

export type ParsedGeminiLiveEvent =
  | { readonly kind: "setup_complete" }
  | { readonly kind: "audio_chunk"; readonly base64: string; readonly mimeType: string; readonly sampleRate: number }
  | { readonly kind: "model_text"; readonly text: string }
  | { readonly kind: "input_transcription"; readonly text: string; readonly interim: boolean }
  | { readonly kind: "output_transcription"; readonly text: string }
  | { readonly kind: "interrupted" }
  | { readonly kind: "generation_complete" }
  | { readonly kind: "turn_complete" }
  | { readonly kind: "interaction_status"; readonly status: string }
  | { readonly kind: "tool_call"; readonly calls: ReadonlyArray<VoiceToolCall> }
  | { readonly kind: "tool_call_cancellation"; readonly ids: ReadonlyArray<string> }
  | { readonly kind: "session_resumption"; readonly newHandle: string | null; readonly resumable: boolean }
  | { readonly kind: "go_away"; readonly timeLeft: string | null }

function parseSampleRateFromMime(mimeType: string): number {
  const match = /rate=(\d+)/i.exec(mimeType)
  if (!match?.[1]) return GEMINI_LIVE_OUTPUT_SAMPLE_RATE
  const parsed = Number.parseInt(match[1], 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : GEMINI_LIVE_OUTPUT_SAMPLE_RATE
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * Decodes a raw `BidiGenerateContentServerMessage` JSON object into ordered
 * strongly-typed events.
 */
export function parseServerMessage(raw: unknown): ReadonlyArray<ParsedGeminiLiveEvent> {
  const msg = asRecord(raw)
  if (!msg) return []
  const events: Array<ParsedGeminiLiveEvent> = []

  if (msg["setupComplete"] !== undefined) {
    events.push({ kind: "setup_complete" })
  }

  const resumption = asRecord(msg["sessionResumptionUpdate"])
  if (resumption) {
    const handle =
      typeof resumption["newHandle"] === "string" && resumption["newHandle"].trim().length > 0
        ? resumption["newHandle"].trim()
        : null
    events.push({
      kind: "session_resumption",
      newHandle: handle,
      resumable: resumption["resumable"] === true
    })
  }

  const goAway = asRecord(msg["goAway"])
  if (goAway) {
    events.push({
      kind: "go_away",
      timeLeft: typeof goAway["timeLeft"] === "string" ? goAway["timeLeft"] : null
    })
  }

  const toolCall = asRecord(msg["toolCall"])
  if (toolCall && Array.isArray(toolCall["functionCalls"])) {
    const calls: Array<VoiceToolCall> = []
    for (const rawCall of toolCall["functionCalls"]) {
      const rec = asRecord(rawCall)
      if (!rec) continue
      const id = typeof rec["id"] === "string" ? rec["id"] : ""
      const name = typeof rec["name"] === "string" ? rec["name"] : ""
      if (!id || !name) continue
      const args = asRecord(rec["args"]) ?? {}
      calls.push({ id, name, args })
    }
    if (calls.length > 0) {
      events.push({ kind: "tool_call", calls })
    }
  }

  const toolCancel = asRecord(msg["toolCallCancellation"])
  if (toolCancel && Array.isArray(toolCancel["ids"])) {
    const ids = toolCancel["ids"].filter((v): v is string => typeof v === "string" && v.length > 0)
    if (ids.length > 0) {
      events.push({ kind: "tool_call_cancellation", ids })
    }
  }

  const sc = asRecord(msg["serverContent"])
  if (sc) {
    if (sc["interrupted"] === true) {
      events.push({ kind: "interrupted" })
    }

    const interimInput = asRecord(sc["interimInputTranscription"])
    if (interimInput && typeof interimInput["text"] === "string" && interimInput["text"].length > 0) {
      events.push({ kind: "input_transcription", text: interimInput["text"], interim: true })
    }

    const inputTx = asRecord(sc["inputTranscription"])
    if (inputTx && typeof inputTx["text"] === "string" && inputTx["text"].length > 0) {
      events.push({ kind: "input_transcription", text: inputTx["text"], interim: false })
    }

    const outputTx = asRecord(sc["outputTranscription"])
    if (outputTx && typeof outputTx["text"] === "string" && outputTx["text"].length > 0) {
      events.push({ kind: "output_transcription", text: outputTx["text"] })
    }

    const modelTurn = asRecord(sc["modelTurn"])
    if (modelTurn && Array.isArray(modelTurn["parts"])) {
      for (const rawPart of modelTurn["parts"]) {
        const part = asRecord(rawPart)
        if (!part) continue
        const inlineData = asRecord(part["inlineData"])
        if (
          inlineData &&
          typeof inlineData["data"] === "string" &&
          inlineData["data"].length > 0
        ) {
          const mimeType =
            typeof inlineData["mimeType"] === "string"
              ? inlineData["mimeType"]
              : `audio/pcm;rate=${GEMINI_LIVE_OUTPUT_SAMPLE_RATE}`
          if (mimeType.toLowerCase().startsWith("audio/")) {
            events.push({
              kind: "audio_chunk",
              base64: inlineData["data"],
              mimeType,
              sampleRate: parseSampleRateFromMime(mimeType)
            })
          }
        }
        if (typeof part["text"] === "string" && part["text"].length > 0 && part["thought"] !== true) {
          events.push({ kind: "model_text", text: part["text"] })
        }
      }
    }

    if (typeof sc["interactionStatus"] === "string" && sc["interactionStatus"].length > 0) {
      events.push({ kind: "interaction_status", status: sc["interactionStatus"] })
    }

    if (sc["generationComplete"] === true) {
      events.push({ kind: "generation_complete" })
    }

    if (sc["turnComplete"] === true) {
      events.push({ kind: "turn_complete" })
    }
  }

  return events
}
