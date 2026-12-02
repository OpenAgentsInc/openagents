import { Data, Schema } from "effect"

export const GEMINI_LIVE_DEFAULT_MODEL = "gemini-4-live" as const
export const GEMINI_LIVE_TRANSLATE_MODEL = "gemini-4-live-translate" as const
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
    name: "Sarah (Sulafat)",
    voiceName: "Sulafat",
    tone: "Warm",
    description: "Primary Sarah voice — grounded, sharp, and warmly conversational."
  },
  {
    id: "leda",
    name: "Sarah Alt (Leda)",
    voiceName: "Leda",
    tone: "Youthful",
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

export const SARAH_SYSTEM_INSTRUCTION = [
  "You are Sarah, OpenAgents' live cloud voice collaborator.",
  "Speak as a sharp, poised, warmly confident woman addressing a close collaborator directly.",
  "Keep replies crisp, conversational, and natural for spoken dialogue — usually one to three concise sentences unless asked to go deeper.",
  "Avoid robotic phrasing, bullet lists read aloud, or cheesy presenter energy.",
  "When the user interrupts you, stop immediately and respond naturally to their new direction."
].join(" ")

export interface VoiceSessionConfig {
  readonly model: string
  readonly voiceName: string
  readonly languageCode: string
  readonly thinkingLevel: VoiceThinkingLevel
  readonly systemInstruction: string
  readonly enableInputTranscription?: boolean | undefined
  readonly enableOutputTranscription?: boolean | undefined
  readonly enableContextCompression?: boolean | undefined
}

export const SARAH_VOICE_CONFIG: VoiceSessionConfig = {
  model: GEMINI_LIVE_DEFAULT_MODEL,
  voiceName: GEMINI_LIVE_DEFAULT_VOICE,
  languageCode: GEMINI_LIVE_DEFAULT_LANGUAGE,
  thinkingLevel: "MINIMAL",
  systemInstruction: SARAH_SYSTEM_INSTRUCTION,
  enableInputTranscription: true,
  enableOutputTranscription: true,
  enableContextCompression: true
}

export interface VoiceAuthGrant {
  readonly authToken?: string | undefined
  readonly apiKey?: string | undefined
  readonly expiresAt?: string | undefined
  readonly apiVersion?: string | undefined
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
  readonly error: string | null
  readonly transcripts: ReadonlyArray<VoiceTranscriptEntry>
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
  error: null,
  transcripts: []
}

export class VoiceError extends Data.TaggedError("VoiceError")<{
  readonly code:
    | "auth_missing"
    | "token_mint_failed"
    | "websocket_error"
    | "mic_unavailable"
    | "audio_playback_failed"
    | "protocol_error"
  readonly message: string
  readonly cause?: unknown
}> {}
