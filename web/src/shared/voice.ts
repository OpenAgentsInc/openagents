/**
 * Shared Voice & Bi-Directional Duplex primitives (zero external dependencies).
 *
 * Mirrors OpenAgents Desktop's `coax/lib/agent/desktop/voice-duplex.coax` and
 * `CoderSpeechSynthesizer` sanitization + streaming sentence chunking so Web,
 * macOS/Linux Desktop, and iOS behave identically.
 */

export type VoiceModeState =
  | "off"
  | "dictating"
  | "listening"
  | "thinking"
  | "speaking"
  | "error"

export type VoiceHostKind = "desktop" | "mobile" | "web"

export interface VoiceSettings {
  readonly autoSpeak: boolean
  readonly speechRate: number
  readonly vadSilenceCommitMs: number
  readonly bargeInSensitivity: "low" | "normal" | "high"
  readonly microphoneDeviceId: string
  readonly silenceFiltering: boolean
  readonly removeFillerWords: boolean
  readonly customDictionary: ReadonlyArray<string>
}

export interface VoiceSnapshot {
  readonly state: VoiceModeState
  readonly duplexActive: boolean
  readonly level: number
  readonly partial: string
  readonly error: string | null
  readonly speakingMessageId: string | null
  readonly host: VoiceHostKind
  readonly supported: boolean
  readonly settings: VoiceSettings
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  autoSpeak: false,
  speechRate: 1.0,
  vadSilenceCommitMs: 1200,
  bargeInSensitivity: "normal",
  microphoneDeviceId: "default",
  silenceFiltering: true,
  removeFillerWords: false,
  customDictionary: []
}

export const MAX_VOICE_DICTIONARY_TERMS = 100
export const MAX_VOICE_DICTIONARY_TERM_LENGTH = 50

export const clampSpeechRate = (rate: number): number => {
  if (!Number.isFinite(rate)) return 1.0
  return Math.round(Math.min(1.8, Math.max(0.65, rate)) * 100) / 100
}

export const clampVadSilenceMs = (ms: number): number => {
  if (!Number.isFinite(ms)) return 1200
  return Math.round(Math.min(3500, Math.max(400, ms)))
}

export const normalizeMicrophoneDeviceId = (raw: unknown): string => {
  if (typeof raw !== "string") return DEFAULT_VOICE_SETTINGS.microphoneDeviceId
  const trimmed = raw.trim()
  return trimmed.length > 0 && trimmed.length <= 256
    ? trimmed
    : DEFAULT_VOICE_SETTINGS.microphoneDeviceId
}

export const normalizeCustomDictionary = (raw: unknown): ReadonlyArray<string> => {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: Array<string> = []
  for (const item of raw) {
    if (typeof item !== "string") continue
    const clean = item.replace(/\s+/g, " ").trim()
    if (clean.length === 0 || clean.length > MAX_VOICE_DICTIONARY_TERM_LENGTH) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length >= MAX_VOICE_DICTIONARY_TERMS) break
  }
  return out
}

export const parseCustomDictionaryInput = (
  draft: string,
  existing: ReadonlyArray<string>
): ReadonlyArray<string> => {
  const parts = draft.split(/[,\n]/)
  return normalizeCustomDictionary([...existing, ...parts])
}

const FILLER_WORD_RE = /\b(?:um+|uh+|uhm+|erm+|hmm+)\b[,;:]?\s*/gi

const escapeRegex = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * Applies optional hesitation-filler removal and custom technical dictionary
 * spelling normalization to a transcribed user utterance.
 */
export const cleanVoiceTranscript = (
  raw: string,
  settings: Pick<VoiceSettings, "removeFillerWords" | "customDictionary">
): string => {
  let text = raw.replace(/\s+/g, " ").trim()
  if (text.length === 0) return ""
  if (settings.removeFillerWords) {
    text = text
      .replace(FILLER_WORD_RE, " ")
      .replace(/\s+([.,!?;:])/g, "$1")
      .replace(/\s+/g, " ")
      .trim()
  }
  for (const term of settings.customDictionary) {
    const cleanTerm = term.trim()
    if (cleanTerm.length === 0) continue
    const re = new RegExp(`(?<![\\w-])${escapeRegex(cleanTerm)}(?![\\w-])`, "gi")
    text = text.replace(re, cleanTerm)
  }
  return text
}

export const normalizeVoiceSettings = (
  raw: Partial<VoiceSettings> | null | undefined
): VoiceSettings => ({
  autoSpeak: typeof raw?.autoSpeak === "boolean" ? raw.autoSpeak : DEFAULT_VOICE_SETTINGS.autoSpeak,
  speechRate:
    typeof raw?.speechRate === "number"
      ? clampSpeechRate(raw.speechRate)
      : DEFAULT_VOICE_SETTINGS.speechRate,
  vadSilenceCommitMs:
    typeof raw?.vadSilenceCommitMs === "number"
      ? clampVadSilenceMs(raw.vadSilenceCommitMs)
      : DEFAULT_VOICE_SETTINGS.vadSilenceCommitMs,
  bargeInSensitivity:
    raw?.bargeInSensitivity === "low" ||
    raw?.bargeInSensitivity === "normal" ||
    raw?.bargeInSensitivity === "high"
      ? raw.bargeInSensitivity
      : DEFAULT_VOICE_SETTINGS.bargeInSensitivity,
  microphoneDeviceId: normalizeMicrophoneDeviceId(raw?.microphoneDeviceId),
  silenceFiltering:
    typeof raw?.silenceFiltering === "boolean"
      ? raw.silenceFiltering
      : DEFAULT_VOICE_SETTINGS.silenceFiltering,
  removeFillerWords:
    typeof raw?.removeFillerWords === "boolean"
      ? raw.removeFillerWords
      : DEFAULT_VOICE_SETTINGS.removeFillerWords,
  customDictionary: normalizeCustomDictionary(raw?.customDictionary)
})

export const normalizeVoiceState = (raw: unknown): VoiceModeState => {
  if (
    raw === "off" ||
    raw === "dictating" ||
    raw === "listening" ||
    raw === "thinking" ||
    raw === "speaking" ||
    raw === "error"
  ) {
    return raw
  }
  return "off"
}

/**
 * Strips Markdown formatting, URLs, and fenced code blocks so TTS reads clean
 * natural prose without vocalizing code syntax or punctuation noise.
 */
export const sanitizeTextForSpeech = (raw: string): string => {
  if (!raw || raw.trim().length === 0) return ""
  let text = raw
  // Replace closed fenced code blocks with a brief spoken cue.
  text = text.replace(/```[\s\S]*?```/g, " Code block omitted. ")
  // Drop any trailing unclosed code fence if called on final text.
  const openFenceIdx = text.indexOf("```")
  if (openFenceIdx >= 0) {
    text = text.slice(0, openFenceIdx)
  }
  // Markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
  // Bare URLs -> omitted/short word
  text = text.replace(/https?:\/\/[^\s)]+/g, "link")
  // Headings, blockquotes, list bullets
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "")
  text = text.replace(/^\s*>\s?/gm, "")
  text = text.replace(/^\s*[-*•]\s+/gm, "")
  text = text.replace(/^\s*\d+\.\s+/gm, "")
  // Inline code backticks and emphasis markers
  text = text.replace(/`([^`]+)`/g, "$1")
  text = text.replace(/\*\*([^*]+)\*\*/g, "$1")
  text = text.replace(/__([^_]+)__/g, "$1")
  text = text.replace(/\*([^*]+)\*/g, "$1")
  text = text.replace(/~~([^~]+)~~/g, "$1")
  // Horizontal rules / table pipes
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, " ")
  text = text.replace(/\|/g, " ")
  // Collapse whitespace
  text = text.replace(/\s+/g, " ").trim()
  return text
}

const ABBREVIATIONS = /(?:^|\s)(?:e\.g|i\.e|vs|Mr|Mrs|Ms|Dr|Prof|Jr|Sr|St|No|Fig|Eq|v\d+)\.$/i

/**
 * Extracts speakable complete sentences from a streaming prose buffer.
 * Leaves any trailing incomplete clause in `remainder` unless `flush` is true.
 */
export const extractCompleteSentences = (
  buffer: string,
  flush: boolean
): { readonly sentences: ReadonlyArray<string>; readonly remainder: string } => {
  const sentences: Array<string> = []
  let start = 0
  const len = buffer.length

  for (let i = 0; i < len; i += 1) {
    const ch = buffer[i]!
    const next = i + 1 < len ? buffer[i + 1] : ""

    // Paragraph break
    if (ch === "\n" && next === "\n") {
      const piece = sanitizeTextForSpeech(buffer.slice(start, i))
      if (piece.length > 0) sentences.push(piece)
      while (i + 1 < len && (buffer[i + 1] === "\n" || buffer[i + 1] === " ")) {
        i += 1
      }
      start = i + 1
      continue
    }

    // Sentence-ending punctuation followed by whitespace or end-of-buffer (when flushing)
    if (ch === "." || ch === "!" || ch === "?") {
      const followedBySpace = next === " " || next === "\n" || next === "\t"
      if (!followedBySpace) continue
      const candidateRaw = buffer.slice(start, i + 1)
      // Avoid splitting decimal numbers (3.14) or short abbreviations (e.g., Dr., v1.)
      if (ch === "." && ABBREVIATIONS.test(candidateRaw.trim())) {
        continue
      }
      const cleaned = sanitizeTextForSpeech(candidateRaw)
      if (cleaned.length >= 12 || (ch !== "." && cleaned.length >= 4)) {
        sentences.push(cleaned)
        start = i + 2
        i += 1
      }
    }
  }

  const tailRaw = buffer.slice(start)
  if (flush) {
    const tail = sanitizeTextForSpeech(tailRaw)
    if (tail.length > 0) sentences.push(tail)
    return { sentences, remainder: "" }
  }

  return { sentences, remainder: tailRaw }
}

/**
 * Stateful streaming chunker for assistant replies:
 * - Tracks `itemId` + `consumedLength` so repeated full-text snapshots never repeat speech
 * - Holds back unclosed ``` fenced code blocks until the closing fence arrives
 * - Emits clean, sanitized sentences incrementally as tokens arrive
 */
export class StreamingSpeechChunker {
  private itemId: string | null = null
  private consumedLength = 0
  private pending = ""
  private inCodeFence = false
  private emittedCodeNotice = false

  reset(itemId: string | null = null): void {
    this.itemId = itemId
    this.consumedLength = 0
    this.pending = ""
    this.inCodeFence = false
    this.emittedCodeNotice = false
  }

  feedFullText(itemId: string, fullText: string, complete: boolean): ReadonlyArray<string> {
    if (this.itemId !== itemId || fullText.length < this.consumedLength) {
      this.reset(itemId)
    }

    const delta = fullText.slice(this.consumedLength)
    this.consumedLength = fullText.length

    if (delta.length > 0) {
      this.pending += delta
    }

    const ready: Array<string> = []

    // Process code fence transitions cleanly so we never speak partial code lines.
    while (this.pending.length > 0) {
      const fenceIdx = this.pending.indexOf("```")
      if (!this.inCodeFence) {
        if (fenceIdx < 0) {
          // Hold back trailing backticks that might start a ``` fence.
          const safeLen = this.pending.endsWith("``")
            ? this.pending.length - 2
            : this.pending.endsWith("`")
              ? this.pending.length - 1
              : this.pending.length
          const chunk = this.pending.slice(0, safeLen)
          const held = this.pending.slice(safeLen)
          const { sentences, remainder } = extractCompleteSentences(chunk, complete)
          ready.push(...sentences)
          this.pending = complete ? "" : remainder + held
          break
        }
        // Flush prose before the opening fence
        const before = this.pending.slice(0, fenceIdx)
        const { sentences } = extractCompleteSentences(before, true)
        ready.push(...sentences)
        this.pending = this.pending.slice(fenceIdx + 3)
        this.inCodeFence = true
        this.emittedCodeNotice = false
      } else {
        if (fenceIdx < 0) {
          // Still inside an open code fence — keep waiting unless turn ended.
          if (complete) {
            if (!this.emittedCodeNotice) {
              ready.push("Code block omitted.")
              this.emittedCodeNotice = true
            }
            this.pending = ""
            this.inCodeFence = false
          }
          break
        }
        // Closing fence found
        if (!this.emittedCodeNotice) {
          ready.push("Code block omitted.")
          this.emittedCodeNotice = true
        }
        this.pending = this.pending.slice(fenceIdx + 3)
        this.inCodeFence = false
      }
    }

    return ready
  }
}

export const formatVoiceStateLabel = (
  state: VoiceModeState,
  duplexActive: boolean
): string => {
  switch (state) {
    case "dictating":
      return "Dictating…"
    case "listening":
      return duplexActive ? "Live Voice · Listening…" : "Listening…"
    case "thinking":
      return duplexActive ? "Live Voice · Thinking…" : "Thinking…"
    case "speaking":
      return duplexActive ? "Live Voice · Speaking…" : "Speaking…"
    case "error":
      return "Voice unavailable"
    case "off":
      return "Voice off"
  }
}
