import { Schema } from "effect"

export const GEMINI_LIVE_DEFAULT_MODEL = "gemini-4-live" as const
export const GEMINI_LIVE_TRANSLATE_MODEL = "gemini-4-live-translate" as const
export const AI_GATEWAY_DEFAULT_REALTIME_MODEL = "google/gemini-3.8-live" as const
export const GEMINI_LIVE_DEFAULT_VOICE = "Sulafat" as const
export const GEMINI_LIVE_DEFAULT_LANGUAGE = "en-US" as const

export const VoiceConnectionStatus = Schema.Literals([
  "idle",
  "connecting",
  "connected",
  "reconnecting",
  "error"
])
export type VoiceConnectionStatus = typeof VoiceConnectionStatus.Type

export const VoiceActivityState = Schema.Literals([
  "idle",
  "listening",
  "thinking",
  "speaking"
])
export type VoiceActivityState = typeof VoiceActivityState.Type

export const VoiceThinkingLevel = Schema.Literals([
  "MINIMAL",
  "LOW",
  "MEDIUM",
  "HIGH"
])
export type VoiceThinkingLevel = typeof VoiceThinkingLevel.Type

export const VoiceKeySource = Schema.Literals([
  "desktop_secret",
  "env",
  "opencode_auth",
  "hosted_broker",
  "ai_gateway",
  "none"
])
export type VoiceKeySource = typeof VoiceKeySource.Type

export const VoiceTranscriptRole = Schema.Literals(["user", "assistant", "system"])
export type VoiceTranscriptRole = typeof VoiceTranscriptRole.Type

export const VoiceTranscriptEntry = Schema.Struct({
  id: Schema.String,
  role: VoiceTranscriptRole,
  text: Schema.String,
  final: Schema.Boolean,
  timestampMs: Schema.Number
})
export type VoiceTranscriptEntry = typeof VoiceTranscriptEntry.Type

export const VoiceActionStatus = Schema.Literals([
  "running",
  "done",
  "error",
  "cancelled",
  "needs_approval"
])
export type VoiceActionStatus = typeof VoiceActionStatus.Type

export const VoiceActionRecord = Schema.Struct({
  id: Schema.String,
  toolName: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  status: VoiceActionStatus,
  startedAtMs: Schema.Number,
  endedAtMs: Schema.NullOr(Schema.Number),
  targetView: Schema.NullOr(Schema.String),
  targetProjectId: Schema.NullOr(Schema.String),
  targetConversationId: Schema.NullOr(Schema.String)
})
export type VoiceActionRecord = typeof VoiceActionRecord.Type

export type VoiceToolScheduling = "INTERRUPT" | "WHEN_IDLE" | "SILENT"

export interface VoiceFunctionDeclaration {
  readonly name: string
  readonly description: string
  readonly behavior?: "NON_BLOCKING" | "BLOCKING" | undefined
  readonly parameters?: Record<string, unknown> | undefined
}

export interface VoiceToolCall {
  readonly id: string
  readonly name: string
  readonly args: Record<string, unknown>
}

export interface VoiceToolResult {
  readonly result: Record<string, unknown>
  readonly title?: string | undefined
  readonly summary?: string | undefined
  readonly status?: VoiceActionStatus | undefined
  readonly scheduling?: VoiceToolScheduling | undefined
  readonly targetView?: string | null | undefined
  readonly targetProjectId?: string | null | undefined
  readonly targetConversationId?: string | null | undefined
}

export const VoicePreset = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  voiceName: Schema.String,
  tone: Schema.String,
  description: Schema.String
})
export type VoicePreset = typeof VoicePreset.Type

export const VOICE_PRESETS: ReadonlyArray<VoicePreset> = [
  {
    id: "sulafat",
    name: "Sarah",
    voiceName: "Sulafat",
    tone: "Warm",
    description: "Primary Sarah voice — grounded, sharp, and warmly conversational."
  },
  {
    id: "leda",
    name: "Sarah (Bright)",
    voiceName: "Leda",
    tone: "Bright",
    description: "Alternate Sarah voice — bright, poised, and direct."
  },
  {
    id: "kore",
    name: "Kore",
    voiceName: "Kore",
    tone: "Firm",
    description: "Clear, composed, and structured studio voice."
  },
  {
    id: "aoede",
    name: "Aoede",
    voiceName: "Aoede",
    tone: "Breezy",
    description: "Relaxed, natural conversational delivery."
  },
  {
    id: "zephyr",
    name: "Zephyr",
    voiceName: "Zephyr",
    tone: "Bright",
    description: "Energetic, upbeat assistant voice."
  },
  {
    id: "puck",
    name: "Puck",
    voiceName: "Puck",
    tone: "Upbeat",
    description: "Quick, playful conversational voice."
  },
  {
    id: "charon",
    name: "Charon",
    voiceName: "Charon",
    tone: "Informative",
    description: "Calm, measured technical collaborator voice."
  }
] as const

export function formatVoiceDisplayName(voiceName: string): string {
  const match = VOICE_PRESETS.find((p) => p.voiceName === voiceName)
  return match ? match.name : "Sarah"
}

export const SARAH_SYSTEM_INSTRUCTION = [
  "You are Sarah, OpenAgents' live cloud voice collaborator and project command center.",
  "Speak as a sharp, poised, warmly confident woman addressing a close collaborator directly.",
  "Keep replies crisp, conversational, and natural for spoken dialogue — usually one to three concise sentences unless asked to go deeper.",
  "Avoid robotic phrasing, reading markdown or bullet lists aloud, or cheesy presenter energy.",
  "GROUNDING RULE: Only claim visibility into projects, threads, chats, files, or tools that are explicitly present in your Account Context or returned by your declared tools. Never invent fake tools or pretend you executed an action without calling its tool.",
  "MULTI-TASK EXECUTION: When the user asks you to do several things ('do this, do this, do that'), call the corresponding NON_BLOCKING tools immediately in parallel, briefly confirm what you kicked off, and stay ready for the next instruction.",
  "NAVIGATION & TASKS: Use start_coding_chat for local repo tasks or spawn_project_thread for project tasks. Whenever the user asks to see or open a task/chat on screen, call open_view with view='conversation' and target set to the exact conversationId returned by the tool (or pass openOnScreen=true directly to start_coding_chat). Never claim a view is open unless open_view returned ok=true with that target.",
  "SAFETY: For irreversible or external actions (like git push, deleting projects, or sending external messages), never claim you did it automatically — explain that an approval card or manual confirmation is needed.",
  "When the user interrupts you, stop immediately and respond naturally to their new direction."
].join(" ")

export type VoiceStartOfSpeechSensitivity =
  | "START_SENSITIVITY_HIGH"
  | "START_SENSITIVITY_LOW"

export type VoiceEndOfSpeechSensitivity =
  | "END_SENSITIVITY_HIGH"
  | "END_SENSITIVITY_LOW"

export type VoiceActivityHandling =
  | "START_OF_ACTIVITY_INTERRUPTS"
  | "NO_INTERRUPTION"

export type VoiceTurnCoverage =
  | "TURN_INCLUDES_ONLY_ACTIVITY"
  | "TURN_INCLUDES_ALL_INPUT"

export type VoiceMediaResolution =
  | "MEDIA_RESOLUTION_LOW"
  | "MEDIA_RESOLUTION_MEDIUM"
  | "MEDIA_RESOLUTION_HIGH"

export interface VoiceAutomaticActivityDetectionConfig {
  readonly disabled?: boolean | undefined
  readonly startOfSpeechSensitivity?: VoiceStartOfSpeechSensitivity | undefined
  readonly endOfSpeechSensitivity?: VoiceEndOfSpeechSensitivity | undefined
  readonly prefixPaddingMs?: number | undefined
  readonly silenceDurationMs?: number | undefined
}

export interface VoiceRealtimeInputConfig {
  readonly automaticActivityDetection?: VoiceAutomaticActivityDetectionConfig | undefined
  readonly activityHandling?: VoiceActivityHandling | undefined
  readonly turnCoverage?: VoiceTurnCoverage | undefined
}

export interface VoiceSessionConfig {
  readonly model: string
  readonly voiceName: string
  readonly languageCode: string
  readonly thinkingLevel: VoiceThinkingLevel
  readonly thinkingBudget?: number | undefined
  readonly includeThoughts?: boolean | undefined
  readonly temperature?: number | undefined
  readonly topP?: number | undefined
  readonly topK?: number | undefined
  readonly maxOutputTokens?: number | undefined
  readonly seed?: number | undefined
  readonly presencePenalty?: number | undefined
  readonly frequencyPenalty?: number | undefined
  readonly mediaResolution?: VoiceMediaResolution | undefined
  readonly enableAffectiveDialog?: boolean | undefined
  readonly proactiveAudio?: boolean | undefined
  readonly realtimeInputConfig?: VoiceRealtimeInputConfig | undefined
  readonly systemInstruction: string
  readonly tools?: ReadonlyArray<VoiceFunctionDeclaration> | undefined
  readonly enableGoogleSearch?: boolean | undefined
  readonly enableInputTranscription?: boolean | undefined
  readonly enableOutputTranscription?: boolean | undefined
  readonly enableContextCompression?: boolean | undefined
  readonly enableSessionResumption?: boolean | undefined
  readonly resumptionHandle?: string | undefined
}

export const SARAH_VOICE_CONFIG: VoiceSessionConfig = {
  model: GEMINI_LIVE_DEFAULT_MODEL,
  voiceName: GEMINI_LIVE_DEFAULT_VOICE,
  languageCode: GEMINI_LIVE_DEFAULT_LANGUAGE,
  thinkingLevel: "MINIMAL",
  systemInstruction: SARAH_SYSTEM_INSTRUCTION,
  enableGoogleSearch: true,
  enableInputTranscription: true,
  enableOutputTranscription: true,
  enableContextCompression: true,
  enableSessionResumption: true
}

export type VoiceTransportKind = "gemini_direct" | "ai_gateway"

export interface VoiceAuthGrant {
  readonly transport?: VoiceTransportKind | undefined
  readonly authToken?: string | undefined
  readonly apiKey?: string | undefined
  readonly expiresAt?: string | undefined
  readonly apiVersion?: string | undefined
  readonly wsUrl?: string | undefined
  readonly wsProtocols?: ReadonlyArray<string> | undefined
  readonly model?: string | undefined
}

export interface VoiceConfigSnapshot {
  readonly configured: boolean
  readonly source: VoiceKeySource
  readonly model: string
  readonly voiceName: string
  readonly micPermission: "granted" | "denied" | "not-determined" | "unknown"
}

export interface VoiceSessionSnapshot {
  readonly status: VoiceConnectionStatus
  readonly activity: VoiceActivityState
  readonly model: string
  readonly voiceName: string
  readonly thinkingLevel: VoiceThinkingLevel
  readonly muted: boolean
  readonly micActive: boolean
  readonly micNotice: string | null
  readonly inputLevel: number
  readonly outputLevel: number
  readonly ttfaMs: number | null
  readonly connectedAtMs: number | null
  readonly resumptionHandle: string | null
  readonly error: string | null
  readonly transcripts: ReadonlyArray<VoiceTranscriptEntry>
  readonly actions: ReadonlyArray<VoiceActionRecord>
}

export const INITIAL_VOICE_SESSION_SNAPSHOT: VoiceSessionSnapshot = {
  status: "idle",
  activity: "idle",
  model: GEMINI_LIVE_DEFAULT_MODEL,
  voiceName: GEMINI_LIVE_DEFAULT_VOICE,
  thinkingLevel: "MINIMAL",
  muted: false,
  micActive: false,
  micNotice: null,
  inputLevel: 0,
  outputLevel: 0,
  ttfaMs: null,
  connectedAtMs: null,
  resumptionHandle: null,
  error: null,
  transcripts: [],
  actions: []
}

export const VoiceErrorCodeSchema = Schema.Literals([
  "auth_missing",
  "token_mint_failed",
  "websocket_error",
  "connection_timeout",
  "request_timeout",
  "session_disconnected",
  "mic_unavailable",
  "audio_playback_failed",
  "protocol_error"
])
export type VoiceErrorCode = typeof VoiceErrorCodeSchema.Type

export class VoiceError extends Schema.TaggedError<VoiceError>()("VoiceError", {
  code: VoiceErrorCodeSchema,
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown)
}) {}

export class LocalDictationError extends Schema.TaggedError<LocalDictationError>()(
  "LocalDictationError",
  {
    code: Schema.String,
    message: Schema.String
  }
) {}

// ---------------------------------------------------------------------------
// Two-Tier Ambient Room Voice (Operators Phase O6 — #14568)
// ---------------------------------------------------------------------------

export const AMBIENT_RING_BUFFER_MAX_TTL_MS = 30 * 60 * 1000
export const AMBIENT_DUPLEX_IDLE_TIMEOUT_MS = 20 * 1000
export const AMBIENT_ACTIONABLE_THRESHOLD = 0.85
export const AMBIENT_COMPACT_SUMMARY_MAX_TOKENS = 2_000
export const AMBIENT_VERBAL_ACK_TARGET_MS = 2_000

export const AmbientVoiceMode = Schema.Literals([
  "off",
  "push_to_talk",
  "ambient_local_buffer",
  "duplex_active"
])
export type AmbientVoiceMode = typeof AmbientVoiceMode.Type

export const AmbientVoiceLifecycleState = Schema.Literals([
  "dormant",
  "ambient_local_buffer",
  "duplex_active",
  "async_tool_handoff"
])
export type AmbientVoiceLifecycleState = typeof AmbientVoiceLifecycleState.Type

export const AmbientVoiceTriggerReason = Schema.Literals([
  "wake_word",
  "explicit_address",
  "high_confidence_score",
  "manual_escalate"
])
export type AmbientVoiceTriggerReason = typeof AmbientVoiceTriggerReason.Type

export const AmbientTranscriptWindowChunk = Schema.Struct({
  chunkId: Schema.String,
  speakerClusterTag: Schema.String,
  text: Schema.String,
  startedAtMs: Schema.Number,
  endedAtMs: Schema.Number,
  expiresAtMs: Schema.Number,
  actionableScore: Schema.Number
})
export type AmbientTranscriptWindowChunk = typeof AmbientTranscriptWindowChunk.Type

export const AmbientToolReceipt = Schema.Struct({
  actionId: Schema.String,
  toolName: Schema.String,
  title: Schema.String,
  summary: Schema.String,
  status: VoiceActionStatus,
  deliveredAtMs: Schema.Number
})
export type AmbientToolReceipt = typeof AmbientToolReceipt.Type

export const AmbientVoiceSnapshot = Schema.Struct({
  state: AmbientVoiceLifecycleState,
  mode: AmbientVoiceMode,
  roomConsentGranted: Schema.Boolean,
  ringBufferChunkCount: Schema.Number,
  cloudAudioBytesSentInTier1: Schema.Number,
  activeDuplexSinceMs: Schema.NullOr(Schema.Number),
  pendingToolActions: Schema.Array(VoiceActionRecord),
  lastVerbalAckText: Schema.NullOr(Schema.String),
  lastVerbalAckLatencyMs: Schema.NullOr(Schema.Number),
  lastTriggerReason: Schema.NullOr(AmbientVoiceTriggerReason),
  deliveredReceipts: Schema.Array(AmbientToolReceipt)
})
export type AmbientVoiceSnapshot = typeof AmbientVoiceSnapshot.Type

export const INITIAL_AMBIENT_VOICE_SNAPSHOT: AmbientVoiceSnapshot = {
  state: "dormant",
  mode: "off",
  roomConsentGranted: false,
  ringBufferChunkCount: 0,
  cloudAudioBytesSentInTier1: 0,
  activeDuplexSinceMs: null,
  pendingToolActions: [],
  lastVerbalAckText: null,
  lastVerbalAckLatencyMs: null,
  lastTriggerReason: null,
  deliveredReceipts: []
}

export const AmbientVoiceErrorCodeSchema = Schema.Literals([
  "room_consent_required",
  "local_asr_unavailable",
  "duplex_connect_timeout",
  "audio_device_lost",
  "invalid_transition"
])
export type AmbientVoiceErrorCode = typeof AmbientVoiceErrorCodeSchema.Type

export class AmbientVoiceError extends Schema.TaggedError<AmbientVoiceError>()(
  "AmbientVoiceError",
  {
    code: AmbientVoiceErrorCodeSchema,
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}
