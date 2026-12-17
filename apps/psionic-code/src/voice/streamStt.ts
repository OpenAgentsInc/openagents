/**
 * Layer 2 — 100% Local Metal Streaming STT client (Whisper / Parakeet / Psionic Transcribe)
 * + 23-Language BCP-47 Normalization + Code/Punctuation Normalization & Clean Draft Joining.
 *
 * Implements the STT & language normalization portion of R2-24 (S2-42, S2-44):
 * - Strictly local-only: every HTTP endpoint MUST pass `isStrictLoopbackUrl()` and
 *   `assertLocalPsionicEndpointUrl()` (zero cloud STT APIs).
 * - Dual local transport support:
 *   1. Loopback HTTP (`psionic-transcribe-serve` / local Metal Whisper & Parakeet servers on
 *      `127.0.0.1` / `localhost` / `[::1]`) with JSON, plain text, and SSE/NDJSON streaming
 *      partial + final transcript events.
 *   2. Local CLI subprocess (`psionic-transcribe-serve --transcribe <wav>`, `psionic-transcribe`,
 *      or `openagents-dictate`) discovered from env / `~/.openagents/bin/` / repo build paths.
 * - 23-language normalization & BCP-47 locale mapping (`en-US`, `ja-JP`, `zh-CN`, `nb-NO`, etc.).
 * - Code-aware punctuation/symbol/casing normalization (aligned with `runtime/dictation/dictation-text.coax`)
 *   and boundary-aware draft joining (aligned with `runtime/dictation/dictation-join.coax`).
 */
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import { isStrictLoopbackUrl } from "../runtime/loopback.ts"
import {
  VOICE_SAMPLE_RATE,
  encodeWavFromPcm16,
  type AudioCaptureChunk,
  type CapturedAudioClip
} from "./audioCapture.ts"

// ---------------------------------------------------------------------------
// 23-Language BCP-47 Table & Normalizer
// ---------------------------------------------------------------------------

export interface VoiceLanguageSpec {
  readonly code: string
  readonly bcp47: string
  readonly name: string
  readonly nativeName: string
  readonly isCjk: boolean
  readonly aliases: ReadonlyArray<string>
}

export const SUPPORTED_VOICE_LANGUAGES: ReadonlyArray<VoiceLanguageSpec> = [
  { code: "en", bcp47: "en-US", name: "English", nativeName: "English", isCjk: false, aliases: ["en-us", "en-gb", "en-au", "en-ca", "en-nz", "en-in", "eng", "english"] },
  { code: "es", bcp47: "es-ES", name: "Spanish", nativeName: "Español", isCjk: false, aliases: ["es-es", "es-mx", "es-419", "es-ar", "spa", "spanish", "espanol", "español"] },
  { code: "fr", bcp47: "fr-FR", name: "French", nativeName: "Français", isCjk: false, aliases: ["fr-fr", "fr-ca", "fr-ch", "fr-be", "fra", "fre", "french", "francais", "français"] },
  { code: "de", bcp47: "de-DE", name: "German", nativeName: "Deutsch", isCjk: false, aliases: ["de-de", "de-at", "de-ch", "deu", "ger", "german", "deutsch"] },
  { code: "it", bcp47: "it-IT", name: "Italian", nativeName: "Italiano", isCjk: false, aliases: ["it-it", "it-ch", "ita", "italian", "italiano"] },
  { code: "pt", bcp47: "pt-BR", name: "Portuguese", nativeName: "Português", isCjk: false, aliases: ["pt-br", "pt-pt", "por", "portuguese", "portugues", "português"] },
  { code: "nl", bcp47: "nl-NL", name: "Dutch", nativeName: "Nederlands", isCjk: false, aliases: ["nl-nl", "nl-be", "nld", "dut", "dutch", "nederlands"] },
  { code: "pl", bcp47: "pl-PL", name: "Polish", nativeName: "Polski", isCjk: false, aliases: ["pl-pl", "pol", "polish", "polski"] },
  { code: "ru", bcp47: "ru-RU", name: "Russian", nativeName: "Русский", isCjk: false, aliases: ["ru-ru", "rus", "russian", "русский"] },
  { code: "uk", bcp47: "uk-UA", name: "Ukrainian", nativeName: "Українська", isCjk: false, aliases: ["uk-ua", "ukr", "ukrainian", "українська"] },
  { code: "ja", bcp47: "ja-JP", name: "Japanese", nativeName: "日本語", isCjk: true, aliases: ["ja-jp", "jp", "jpn", "japanese", "日本語"] },
  { code: "ko", bcp47: "ko-KR", name: "Korean", nativeName: "한국어", isCjk: true, aliases: ["ko-kr", "kor", "korean", "한국어"] },
  { code: "zh", bcp47: "zh-CN", name: "Chinese", nativeName: "中文", isCjk: true, aliases: ["zh-cn", "zh-tw", "zh-hk", "zh-sg", "zh-hans", "zh-hant", "zho", "chi", "cmn", "chinese", "mandarin", "中文"] },
  { code: "ar", bcp47: "ar-SA", name: "Arabic", nativeName: "العربية", isCjk: false, aliases: ["ar-sa", "ar-eg", "ar-ae", "ara", "arabic", "العربية"] },
  { code: "hi", bcp47: "hi-IN", name: "Hindi", nativeName: "हिन्दी", isCjk: false, aliases: ["hi-in", "hin", "hindi", "हिन्दी"] },
  { code: "tr", bcp47: "tr-TR", name: "Turkish", nativeName: "Türkçe", isCjk: false, aliases: ["tr-tr", "tur", "turkish", "turkce", "türkçe"] },
  { code: "vi", bcp47: "vi-VN", name: "Vietnamese", nativeName: "Tiếng Việt", isCjk: false, aliases: ["vi-vn", "vie", "vietnamese", "tieng viet", "tiếng việt"] },
  { code: "id", bcp47: "id-ID", name: "Indonesian", nativeName: "Bahasa Indonesia", isCjk: false, aliases: ["id-id", "ind", "indonesian", "bahasa", "bahasa indonesia"] },
  { code: "sv", bcp47: "sv-SE", name: "Swedish", nativeName: "Svenska", isCjk: false, aliases: ["sv-se", "swe", "swedish", "svenska"] },
  { code: "da", bcp47: "da-DK", name: "Danish", nativeName: "Dansk", isCjk: false, aliases: ["da-dk", "dan", "danish", "dansk"] },
  { code: "no", bcp47: "nb-NO", name: "Norwegian", nativeName: "Norsk", isCjk: false, aliases: ["nb", "nb-no", "nn", "nn-no", "no-no", "nor", "norwegian", "norsk"] },
  { code: "fi", bcp47: "fi-FI", name: "Finnish", nativeName: "Suomi", isCjk: false, aliases: ["fi-fi", "fin", "finnish", "suomi"] },
  { code: "el", bcp47: "el-GR", name: "Greek", nativeName: "Ελληνικά", isCjk: false, aliases: ["el-gr", "ell", "gre", "greek", "ελληνικά"] }
] as const

export interface NormalizedVoiceLanguage {
  readonly code: string
  readonly bcp47: string
  readonly name: string
  readonly nativeName: string
  readonly isAuto: boolean
  readonly isCjk: boolean
  readonly supported: boolean
}

const LANGUAGE_LOOKUP = new Map<string, VoiceLanguageSpec>()
for (const spec of SUPPORTED_VOICE_LANGUAGES) {
  LANGUAGE_LOOKUP.set(spec.code.toLowerCase(), spec)
  LANGUAGE_LOOKUP.set(spec.bcp47.toLowerCase(), spec)
  LANGUAGE_LOOKUP.set(spec.name.toLowerCase(), spec)
  LANGUAGE_LOOKUP.set(spec.nativeName.toLowerCase(), spec)
  for (const alias of spec.aliases) {
    LANGUAGE_LOOKUP.set(alias.toLowerCase(), spec)
  }
}

function canonicalizeRegionalBcp47(
  rawTag: string,
  spec: VoiceLanguageSpec
): string {
  const parts = rawTag.replaceAll("_", "-").split("-").filter(Boolean)
  if (parts.length < 2) return spec.bcp47
  const lang = spec.code === "no" && (parts[0]?.toLowerCase() === "nb" || parts[0]?.toLowerCase() === "nn")
    ? parts[0]!.toLowerCase()
    : spec.code
  const rest = parts.slice(1).map((seg) => {
    if (seg.length === 4 && /^[a-zA-Z]{4}$/.test(seg)) {
      return `${seg[0]!.toUpperCase()}${seg.slice(1).toLowerCase()}`
    }
    if (seg.length === 2 && /^[a-zA-Z]{2}$/.test(seg)) {
      return seg.toUpperCase()
    }
    return seg
  })
  return `${lang}-${rest.join("-")}`
}

/**
 * Normalizes any language code, BCP-47 tag (e.g. `en_GB`, `zh-Hant-TW`, `pt-BR`, `nb-NO`),
 * or language name onto one of the 23 supported voice languages (or `"auto"`).
 */
export function normalizeVoiceLanguage(input?: string | undefined): NormalizedVoiceLanguage {
  const trimmed = (input ?? "").trim()
  if (!trimmed || trimmed.toLowerCase() === "auto" || trimmed.toLowerCase() === "detect") {
    return {
      code: "auto",
      bcp47: "auto",
      name: "Auto-detect",
      nativeName: "Auto",
      isAuto: true,
      isCjk: false,
      supported: true
    }
  }

  // Strip POSIX encoding suffix like `en_US.UTF-8`
  const withoutEncoding = trimmed.split(".")[0] ?? trimmed
  const hyphenated = withoutEncoding.replaceAll("_", "-").trim()
  const lower = hyphenated.toLowerCase()

  const direct = LANGUAGE_LOOKUP.get(lower)
  if (direct) {
    const bcp47 = hyphenated.includes("-")
      ? canonicalizeRegionalBcp47(hyphenated, direct)
      : direct.bcp47
    return {
      code: direct.code,
      bcp47,
      name: direct.name,
      nativeName: direct.nativeName,
      isAuto: false,
      isCjk: direct.isCjk,
      supported: true
    }
  }

  // Fallback to primary subtag (e.g., `fr-LU` -> `fr`, `zh-Hans-CN` -> `zh`)
  const primary = lower.split("-")[0] ?? ""
  const byPrimary = LANGUAGE_LOOKUP.get(primary)
  if (byPrimary) {
    return {
      code: byPrimary.code,
      bcp47: canonicalizeRegionalBcp47(hyphenated, byPrimary),
      name: byPrimary.name,
      nativeName: byPrimary.nativeName,
      isAuto: false,
      isCjk: byPrimary.isCjk,
      supported: true
    }
  }

  return {
    code: "auto",
    bcp47: "auto",
    name: "Auto-detect",
    nativeName: "Auto",
    isAuto: true,
    isCjk: false,
    supported: false
  }
}

export function listSupportedVoiceLanguages(): ReadonlyArray<VoiceLanguageSpec> {
  return SUPPORTED_VOICE_LANGUAGES
}

// ---------------------------------------------------------------------------
// Code/Punctuation Normalization & Clean Whitespace Draft Joining
// ---------------------------------------------------------------------------

export interface NormalizeTranscriptOptions {
  readonly language?: string | undefined
  /** Enables opt-in code-aware spoken symbol & casing rules (aligned with `dictation-text.coax`). */
  readonly codeAware?: boolean | undefined
  /** Strips common English hesitation fillers (`um`, `uh`, `erm`, `hmm`). Default: `false`. */
  readonly stripFillers?: boolean | undefined
}

const FILLER_WORDS = new Set(["um", "uh", "erm", "hmm", "hm"])

function isDigitBearing(word: string): boolean {
  return /\d/.test(word)
}

function applyCasingPhrase(
  style: "snake" | "camel" | "pascal" | "kebab" | "upper",
  words: ReadonlyArray<string>
): string {
  const lowerWords = words.map((w) => w.toLowerCase())
  switch (style) {
    case "snake":
      return lowerWords.join("_")
    case "kebab":
      return lowerWords.join("-")
    case "upper":
      return lowerWords.join("_").toUpperCase()
    case "pascal":
      return lowerWords.map((w) => (w ? `${w[0]!.toUpperCase()}${w.slice(1)}` : "")).join("")
    case "camel":
      return lowerWords
        .map((w, idx) =>
          idx === 0 ? w : w ? `${w[0]!.toUpperCase()}${w.slice(1)}` : ""
        )
        .join("")
  }
}

function applyCodeAwareRules(text: string): string {
  // Spoken newline -> literal LF (never submits)
  let out = text.replace(/\bnew\s+line\b/gi, "\n")

  // Spoken brackets / parens
  out = out
    .replace(/\bopen\s+paren(?:thesis)?\b/gi, "(")
    .replace(/\bclose\s+paren(?:thesis)?\b/gi, ")")
    .replace(/\bopen\s+bracket\b/gi, "[")
    .replace(/\bclose\s+bracket\b/gi, "]")
    .replace(/\bopen\s+brace\b/gi, "{")
    .replace(/\bclose\s+brace\b/gi, "}")

  // Casing phrases for 2..6 pure alphabetic words (skip digits & punctuation-interrupted phrases)
  const casingPatterns: ReadonlyArray<{
    readonly re: RegExp
    readonly style: "snake" | "camel" | "pascal" | "kebab" | "upper"
  }> = [
    { re: /\bsnake\s+case\s+([a-zA-Z]+(?:\s+[a-zA-Z]+){1,5})\b/gi, style: "snake" },
    { re: /\bcamel\s+case\s+([a-zA-Z]+(?:\s+[a-zA-Z]+){1,5})\b/gi, style: "camel" },
    { re: /\bpascal\s+case\s+([a-zA-Z]+(?:\s+[a-zA-Z]+){1,5})\b/gi, style: "pascal" },
    { re: /\bkebab\s+case\s+([a-zA-Z]+(?:\s+[a-zA-Z]+){1,5})\b/gi, style: "kebab" },
    { re: /\ball\s+caps\s+([a-zA-Z]+(?:\s+[a-zA-Z]+){1,5})\b/gi, style: "upper" }
  ]

  // Stop casing phrases before common English stop words so "snake case user id in the struct" -> "user_id in the struct"
  const stopWords = new Set([
    "in",
    "on",
    "at",
    "to",
    "for",
    "of",
    "is",
    "are",
    "was",
    "the",
    "and",
    "or",
    "with",
    "from",
    "that",
    "this",
    "it",
    "as",
    "by"
  ])

  for (const { re, style } of casingPatterns) {
    out = out.replace(re, (fullMatch, captured: string) => {
      const tokens = captured.split(/\s+/).filter(Boolean)
      const identWords: Array<string> = []
      const trailing: Array<string> = []
      let stopped = false
      for (const tok of tokens) {
        if (!stopped && !isDigitBearing(tok) && !stopWords.has(tok.toLowerCase())) {
          identWords.push(tok)
        } else {
          stopped = true
          trailing.push(tok)
        }
      }
      if (identWords.length < 2) return fullMatch
      const formatted = applyCasingPhrase(style, identWords)
      return trailing.length > 0 ? `${formatted} ${trailing.join(" ")}` : formatted
    })
  }

  // Spoken joining symbols between pure alphabetic identifier tokens (protects digits)
  out = out
    .replace(/\b([a-zA-Z_][a-zA-Z_-]*)\s+dot\s+([a-zA-Z][a-zA-Z_-]*)\b/gi, "$1.$2")
    .replace(/\b([a-zA-Z_][a-zA-Z0-9._-]*)\s+slash\s+([a-zA-Z_][a-zA-Z0-9._-]*)\b/gi, (m, a: string, b: string) =>
      isDigitBearing(a) || isDigitBearing(b) ? m : `${a}/${b}`
    )
    .replace(/\b([a-zA-Z]+)\s+underscore\s+([a-zA-Z]+)\b/gi, "$1_$2")
    .replace(/\b([a-zA-Z]+)\s+(?:dash|hyphen)\s+([a-zA-Z]+)\b/gi, "$1-$2")
    .replace(/\b([a-zA-Z]+)\s+colon\s+([a-zA-Z0-9_]+)\b/gi, "$1: $2")

  return out
}

function stripHesitationFillers(text: string): string {
  const tokens = text.split(/(\s+)/)
  const out: Array<string> = []
  let transferCapital = false

  for (const part of tokens) {
    if (/^\s+$/.test(part)) {
      out.push(part)
      continue
    }
    const stripped = part.replace(/^[,;:]+|[,;:]+$/g, "")
    const lower = stripped.toLowerCase()
    if (FILLER_WORDS.has(lower)) {
      if (stripped.length > 0 && stripped[0] === stripped[0]!.toUpperCase() && stripped[0] !== stripped[0]!.toLowerCase()) {
        transferCapital = true
      }
      // Remove preceding whitespace if this filler was trailing
      if (out.length > 0 && /^\s+$/.test(out[out.length - 1] ?? "")) {
        out.pop()
      }
      continue
    }
    if (transferCapital && part.length > 0) {
      out.push(`${part[0]!.toUpperCase()}${part.slice(1)}`)
      transferCapital = false
    } else {
      out.push(part)
    }
  }
  return out.join("")
}

/**
 * Normalizes raw STT output:
 * - Strips non-LF ASCII control characters
 * - Collapses spaces/tabs per line and normalizes punctuation spacing
 * - Optionally applies code-aware symbol/casing rules and hesitation-filler stripping
 */
export function normalizeTranscriptText(
  rawText: string,
  options: NormalizeTranscriptOptions = {}
): string {
  if (!rawText) return ""
  const lang = normalizeVoiceLanguage(options.language)

  // Strip control characters other than LF (`\n`), normalizing CRLF/CR to LF.
  let text = rawText
    .replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x09\x0B-\x1F\x7F]/g, " ")

  if (options.stripFillers && (lang.isAuto || lang.code === "en")) {
    text = stripHesitationFillers(text)
  }

  if (options.codeAware) {
    text = applyCodeAwareRules(text)
  }

  const lines = text.split("\n").map((line) => {
    let cleaned = line.replace(/[ \t]+/g, " ").trim()
    // Remove space before closing punctuation and after opening brackets
    cleaned = cleaned
      .replace(/ +([.,;:?!)\]}])/g, "$1")
      .replace(/([(\[{]) +/g, "$1")
    // Normalize fullwidth CJK spacing when language is CJK
    if (lang.isCjk) {
      cleaned = cleaned.replace(/([\u3000-\u9FFF\uAC00-\uD7AF]) +([\u3000-\u9FFF\uAC00-\uD7AF])/g, "$1$2")
    }
    return cleaned
  })

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()
}

function isJoinSpace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r"
}

function isJoinOpenBracket(ch: string): boolean {
  return ch === "(" || ch === "[" || ch === "{"
}

function isJoinClosingPunctuation(ch: string): boolean {
  return (
    ch === "." ||
    ch === "," ||
    ch === ";" ||
    ch === ":" ||
    ch === "?" ||
    ch === "!" ||
    ch === ")" ||
    ch === "]" ||
    ch === "}"
  )
}

/**
 * Exact boundary spacing predicate from `runtime/dictation/dictation-join.coax` (`dj_gap`):
 * inserts a single space between `left` and `right` when neither is whitespace, `left` is not
 * an opening bracket, and `right` is not closing punctuation.
 */
export function needsDictationSpaceBetween(leftChar: string, rightChar: string): boolean {
  if (!leftChar || !rightChar) return false
  return (
    !isJoinSpace(leftChar) &&
    !isJoinSpace(rightChar) &&
    !isJoinOpenBracket(leftChar) &&
    !isJoinClosingPunctuation(rightChar)
  )
}

export interface JoinedDraftResult {
  readonly text: string
  readonly cursorOffset: number
  readonly insertedStart: number
  readonly insertedEnd: number
  readonly insertedText: string
}

/**
 * Joins a dictated transcript cleanly into an existing draft around a cursor split
 * (`before` + cursor + `after`), preserving natural spacing without double spaces
 * or unwanted gaps around brackets and punctuation.
 */
export function joinDictatedTranscript(
  before: string,
  transcript: string,
  after = ""
): JoinedDraftResult {
  const clean = transcript.trim()
  if (clean.length === 0) {
    return {
      text: `${before}${after}`,
      cursorOffset: before.length,
      insertedStart: before.length,
      insertedEnd: before.length,
      insertedText: ""
    }
  }

  const lastBefore = before.length > 0 ? before[before.length - 1]! : ""
  const firstTranscript = clean[0]!
  const lastTranscript = clean[clean.length - 1]!
  const firstAfter = after.length > 0 ? after[0]! : ""

  const leadSpace = needsDictationSpaceBetween(lastBefore, firstTranscript) ? " " : ""
  const trailSpace = needsDictationSpaceBetween(lastTranscript, firstAfter) ? " " : ""

  const insertedStart = before.length
  const insertedText = `${leadSpace}${clean}${trailSpace}`
  const insertedEnd = insertedStart + insertedText.length
  // Place cursor right after the dictated text (before any trailing separator space when `after` exists).
  const cursorOffset = insertedStart + leadSpace.length + clean.length

  return {
    text: `${before}${insertedText}${after}`,
    cursorOffset,
    insertedStart,
    insertedEnd,
    insertedText
  }
}

// ---------------------------------------------------------------------------
// Local Metal STT Backend Discovery, HTTP & CLI Clients
// ---------------------------------------------------------------------------

export type LocalSttEngineKind = "psionic-transcribe" | "whisper" | "parakeet" | "mock"

export type LocalSttTransportKind = "loopback-http" | "local-cli" | "mock"

export interface LocalSttBackendInfo {
  readonly available: boolean
  readonly transport: LocalSttTransportKind | undefined
  readonly engine: LocalSttEngineKind
  readonly label: string
  readonly endpointUrl?: string | undefined
  readonly binaryPath?: string | undefined
  readonly modelDir?: string | undefined
  readonly diagnostic: string
}

export interface SttPartialEvent {
  readonly type: "partial"
  readonly ticket: number
  readonly seq: number
  readonly text: string
  readonly normalizedText: string
  readonly language: string
  readonly isFinal: false
}

export interface SttFinalEvent {
  readonly type: "final"
  readonly ticket: number
  readonly rawText: string
  readonly text: string
  readonly normalizedText: string
  readonly language: string
  readonly engine: LocalSttEngineKind
  readonly durationMs: number
  readonly isFinal: true
}

export interface SttErrorEvent {
  readonly type: "error"
  readonly ticket: number
  readonly code:
    | "NON_LOOPBACK_ENDPOINT"
    | "BACKEND_UNAVAILABLE"
    | "HTTP_ERROR"
    | "CLI_ERROR"
    | "TIMEOUT"
    | "ABORTED"
    | "EMPTY_AUDIO"
  readonly message: string
  readonly recoverable: boolean
}

export type SttStreamEvent = SttPartialEvent | SttFinalEvent | SttErrorEvent

export class LocalSttError extends Error {
  readonly code: SttErrorEvent["code"]

  constructor(code: SttErrorEvent["code"], message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined)
    this.name = "LocalSttError"
    this.code = code
  }
}

export interface LocalSttTranscribeRequest {
  readonly audioBytes: Uint8Array
  readonly contentType: "audio/wav" | "audio/pcm"
  readonly language?: string | undefined
  readonly mode?: "clean" | "verbatim" | undefined
  readonly codeAware?: boolean | undefined
  readonly stripFillers?: boolean | undefined
  readonly signal?: AbortSignal | undefined
  readonly onPartial?: ((partial: { readonly text: string; readonly seq: number }) => void) | undefined
}

export interface LocalSttTranscribeResult {
  readonly rawText: string
  readonly normalizedText: string
  readonly language: string
  readonly engine: LocalSttEngineKind
  readonly durationMs: number
}

export interface LocalSttStreamHandlers {
  readonly onEvent?: ((event: SttStreamEvent) => void) | undefined
  readonly onPartial?: ((event: SttPartialEvent) => void) | undefined
  readonly onFinal?: ((event: SttFinalEvent) => void) | undefined
  readonly onError?: ((event: SttErrorEvent) => void) | undefined
}

export interface LocalSttStreamSession {
  readonly ticket: number
  readonly pushAudioChunk: (chunk: AudioCaptureChunk) => void
  readonly finalize: (clip?: CapturedAudioClip | undefined) => Promise<SttFinalEvent | undefined>
  readonly cancel: () => void
  readonly isCancelled: () => boolean
  readonly dispose: () => void
}

export interface LocalMetalSttClientOptions {
  /** Loopback HTTP endpoint (MUST satisfy `isStrictLoopbackUrl`, e.g. `http://127.0.0.1:8095`). */
  readonly endpointUrl?: string | undefined
  /** Local HTTP transcription path. Defaults to `/v1/audio/transcriptions`. */
  readonly endpointPath?: string | undefined
  /** Optional local bearer token for `psionic-transcribe-serve`. */
  readonly authToken?: string | undefined
  /** Optional local CLI binary path (e.g. `psionic-transcribe-serve`, `psionic-transcribe`, `openagents-dictate`). */
  readonly binaryPath?: string | undefined
  /** Optional model directory for local Metal Whisper / Parakeet / Cohere Transcribe 2 weights. */
  readonly modelDir?: string | undefined
  /** Engine hint (`"psionic-transcribe" | "whisper" | "parakeet"`). */
  readonly engine?: LocalSttEngineKind | undefined
  /** Default language code or BCP-47 tag (default: `"auto"`). */
  readonly language?: string | undefined
  readonly mode?: "clean" | "verbatim" | undefined
  readonly codeAware?: boolean | undefined
  readonly stripFillers?: boolean | undefined
  /** Request timeout in ms (default: 45_000). */
  readonly timeoutMs?: number | undefined
  /** Enable throttled interim partial requests on loopback HTTP while recording (default: `false`). */
  readonly enableInterimPartials?: boolean | undefined
  /** Minimum ms between interim partial requests (default: `850`). */
  readonly interimIntervalMs?: number | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly execCli?:
    | ((
        command: string,
        args: readonly string[],
        options: { readonly timeoutMs: number; readonly signal?: AbortSignal | undefined }
      ) => Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number }>)
    | undefined
  readonly existsSync?: ((p: string) => boolean) | undefined
  readonly now?: (() => number) | undefined
}

export const DEFAULT_LOCAL_STT_PROBE_TIMEOUT_MS = 300

export const DEFAULT_LOCAL_STT_URLS: ReadonlyArray<string> = [
  "http://127.0.0.1:18795/v1/audio/transcriptions",
  "http://127.0.0.1:8095/v1/audio/transcriptions",
  "http://127.0.0.1:8096/v1/audio/transcriptions"
]

function extractLoopbackOrigin(rawUrl: string): string {
  const validated = assertLocalSttLoopbackUrl(rawUrl)
  return new URL(validated).origin
}

function buildTranscriptionEndpointUrl(
  baseOrFullUrl: string,
  endpointPath = "/v1/audio/transcriptions"
): string {
  const trimmed = baseOrFullUrl.trim().replace(/\/+$/, "")
  const normalizedPath = endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`
  if (trimmed.endsWith(normalizedPath)) {
    return trimmed
  }
  if (trimmed.endsWith("/v1") && normalizedPath.startsWith("/v1/")) {
    return `${trimmed}${normalizedPath.slice(3)}`
  }
  return `${trimmed}${normalizedPath}`
}

async function probeDefaultLocalSttEndpoint(options?: {
  readonly candidates?: ReadonlyArray<string> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly probeTimeoutMs?: number | undefined
}): Promise<string | undefined> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch
  if (typeof fetchFn !== "function") return undefined
  const candidates = options?.candidates ?? DEFAULT_LOCAL_STT_URLS
  const timeoutMs = Math.max(50, Math.floor(options?.probeTimeoutMs ?? DEFAULT_LOCAL_STT_PROBE_TIMEOUT_MS))

  for (const candidate of candidates) {
    if (!isStrictLoopbackUrl(candidate)) continue
    let origin: string
    try {
      origin = extractLoopbackOrigin(candidate)
    } catch {
      continue
    }
    try {
      const res = await fetchFn(`${origin}/health`, {
        method: "GET",
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (res.ok) {
        return origin
      }
    } catch {
      // try next loopback port
    }
  }
  return undefined
}

/**
 * Strictly validates that an STT HTTP URL is a local loopback `http://` endpoint.
 * Throws `LocalSttError("NON_LOOPBACK_ENDPOINT", ...)` on any remote, cloud, or obfuscated URL.
 */
export function assertLocalSttLoopbackUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!isStrictLoopbackUrl(trimmed)) {
    throw new LocalSttError(
      "NON_LOOPBACK_ENDPOINT",
      `Blocked non-loopback STT endpoint '${trimmed}'. Local Metal /voice only permits strict loopback http:// URLs (127.0.0.1, localhost, [::1]).`
    )
  }
  // Defense-in-depth through the shared v0.2 local inference guard.
  return assertLocalPsionicEndpointUrl(trimmed, {
    context: "voice/streamStt",
    enforceLocalOnly: true
  })
}

export function resolveLocalTranscribeBinaryPath(options?: {
  readonly explicitPath?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly existsSync?: ((p: string) => boolean) | undefined
  readonly platform?: NodeJS.Platform | undefined
}): string | undefined {
  const env = options?.env ?? process.env
  const exists = options?.existsSync ?? ((p: string) => fs.existsSync(p))
  const platform = options?.platform ?? process.platform
  const exeSuffix = platform === "win32" ? ".exe" : ""

  const candidates: Array<string> = []
  if (options?.explicitPath?.trim()) candidates.push(options.explicitPath.trim())

  for (const key of [
    "PSIONIC_TRANSCRIBE_BIN",
    "OPENAGENTS_TRANSCRIBE_CLI",
    "OA_TRANSCRIBE_BIN"
  ]) {
    const val = env[key]?.trim()
    if (val) candidates.push(val)
  }

  const binDir = path.join(os.homedir(), ".openagents", "bin")
  const binaryNames = [
    `psionic-transcribe-serve${exeSuffix}`,
    `psionic-transcribe${exeSuffix}`,
    `openagents-dictate${exeSuffix}`
  ]
  for (const name of binaryNames) {
    candidates.push(path.join(binDir, name))
  }

  const pathDirs = (env["PATH"] ?? "").split(path.delimiter).filter(Boolean)
  for (const dir of pathDirs) {
    for (const name of binaryNames) {
      candidates.push(path.join(dir, name))
    }
  }

  for (const candidate of candidates) {
    if (exists(candidate)) return candidate
  }
  return undefined
}

export function resolveLocalTranscribeModelDir(options?: {
  readonly explicitDir?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly existsSync?: ((p: string) => boolean) | undefined
}): string | undefined {
  const env = options?.env ?? process.env
  const exists = options?.existsSync ?? ((p: string) => fs.existsSync(p))
  const candidates: Array<string> = []
  if (options?.explicitDir?.trim()) candidates.push(options.explicitDir.trim())
  for (const key of ["PSIONIC_TRANSCRIBE_MODEL_DIR", "OPENAGENTS_COHERE_MODEL"]) {
    const val = env[key]?.trim()
    if (val) candidates.push(val)
  }
  const modelsRoot =
    env["OPENAGENTS_MODEL_CACHE"]?.trim() || path.join(os.homedir(), ".openagents", "models")
  candidates.push(
    path.join(modelsRoot, "cohere-transcribe-2", "nano"),
    path.join(modelsRoot, "parakeet"),
    path.join(modelsRoot, "whisper")
  )
  for (const c of candidates) {
    if (exists(c)) return c
  }
  return undefined
}

/**
 * Discovers whether a local Metal STT backend (loopback HTTP server or local binary) is ready.
 */
export async function discoverLocalSttBackend(options?: {
  readonly endpointUrl?: string | undefined
  readonly binaryPath?: string | undefined
  readonly modelDir?: string | undefined
  readonly engine?: LocalSttEngineKind | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly existsSync?: ((p: string) => boolean) | undefined
  readonly probeTimeoutMs?: number | undefined
  readonly candidates?: ReadonlyArray<string> | undefined
}): Promise<LocalSttBackendInfo> {
  const env = options?.env ?? process.env
  const engine = options?.engine ?? "psionic-transcribe"
  const rawEndpoint =
    options?.endpointUrl ??
    env["PSIONIC_TRANSCRIBE_URL"] ??
    env["OA_PSIONIC_TRANSCRIBE_URL"]

  if (rawEndpoint && rawEndpoint.trim().length > 0) {
    const validated = assertLocalSttLoopbackUrl(rawEndpoint)
    return {
      available: true,
      transport: "loopback-http",
      engine,
      label: `local ${engine}`,
      endpointUrl: validated.replace(/\/+$/, ""),
      diagnostic: `Local Metal STT loopback endpoint configured at ${validated}.`
    }
  }

  // If caller explicitly pinned a CLI binary without providing a custom HTTP fetch probe,
  // honor the explicit binary immediately without probing live loopback sockets.
  const hasExplicitBinary = Boolean(options?.binaryPath?.trim())
  if (!hasExplicitBinary || options?.fetchImpl !== undefined) {
    const detectedOrigin = await probeDefaultLocalSttEndpoint({
      candidates: options?.candidates,
      fetchImpl: options?.fetchImpl,
      probeTimeoutMs: options?.probeTimeoutMs
    })
    if (detectedOrigin) {
      return {
        available: true,
        transport: "loopback-http",
        engine,
        label: `local ${engine}`,
        endpointUrl: detectedOrigin,
        diagnostic: `Detected running local Metal STT server at ${detectedOrigin}.`
      }
    }
  }

  const binPath = resolveLocalTranscribeBinaryPath({
    explicitPath: options?.binaryPath,
    env,
    existsSync: options?.existsSync
  })
  const modelDir = resolveLocalTranscribeModelDir({
    explicitDir: options?.modelDir,
    env,
    existsSync: options?.existsSync
  })

  if (binPath) {
    return {
      available: true,
      transport: "local-cli",
      engine,
      label: `local ${engine}`,
      binaryPath: binPath,
      modelDir,
      diagnostic: `Local Metal STT binary ready: ${binPath}.`
    }
  }

  return {
    available: false,
    transport: undefined,
    engine,
    label: "local stt unavailable",
    diagnostic:
      "No local Metal STT server or binary found. Start `psionic-transcribe-serve` on 127.0.0.1 or set `PSIONIC_TRANSCRIBE_URL` / `PSIONIC_TRANSCRIBE_BIN`."
  }
}

function parseTranscriptPayload(raw: string): {
  readonly text: string
  readonly language?: string | undefined
  readonly partials?: ReadonlyArray<string> | undefined
} {
  const trimmed = raw.trim()
  if (!trimmed) return { text: "" }

  // SSE or NDJSON streaming lines
  if (trimmed.includes("\n") && (trimmed.startsWith("data:") || trimmed.startsWith("{"))) {
    const partials: Array<string> = []
    let finalText = ""
    let detectedLang: string | undefined
    for (const rawLine of trimmed.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line || line === "data: [DONE]") continue
      const payload = line.startsWith("data:") ? line.slice(5).trim() : line
      if (!payload || payload === "[DONE]") continue
      try {
        const obj = JSON.parse(payload) as Record<string, unknown>
        const chunkText =
          typeof obj["text"] === "string"
            ? obj["text"]
            : typeof obj["delta"] === "string"
              ? obj["delta"]
              : typeof obj["transcript"] === "string"
                ? obj["transcript"]
                : ""
        if (typeof obj["language"] === "string") {
          detectedLang = obj["language"]
        }
        const isFinal = obj["final"] === true || obj["is_final"] === true || obj["type"] === "final"
        if (chunkText) {
          if (isFinal) {
            finalText = chunkText
          } else {
            partials.push(chunkText)
          }
        }
      } catch {
        // non-JSON line ignored
      }
    }
    const text = finalText || partials[partials.length - 1] || ""
    return { text, language: detectedLang, partials }
  }

  // Single JSON response (`{ text, language, ... }`)
  if (trimmed.startsWith("{")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      const text =
        typeof obj["text"] === "string"
          ? obj["text"]
          : typeof obj["transcript"] === "string"
            ? obj["transcript"]
            : ""
      const language = typeof obj["language"] === "string" ? obj["language"] : undefined
      return { text, language }
    } catch {
      return { text: trimmed }
    }
  }

  return { text: trimmed }
}

function defaultExecCli(
  command: string,
  args: readonly string[],
  options: { readonly timeoutMs: number; readonly signal?: AbortSignal | undefined }
): Promise<{ readonly stdout: string; readonly stderr: string; readonly exitCode: number }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      [...args],
      {
        encoding: "utf8",
        timeout: options.timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        signal: options.signal
      },
      (err, stdout, stderr) => {
        if (err) {
          if ((err as NodeJS.ErrnoException).name === "AbortError") {
            reject(new LocalSttError("ABORTED", "Local STT transcription was cancelled.", err))
            return
          }
          const code = typeof (err as { readonly code?: unknown }).code === "number"
            ? ((err as { readonly code: number }).code)
            : 1
          resolve({ stdout: stdout ?? "", stderr: stderr ?? err.message, exitCode: code })
          return
        }
        resolve({ stdout: stdout ?? "", stderr: stderr ?? "", exitCode: 0 })
      }
    )
    child.stdin?.end()
  })
}

export class LocalMetalSttClient {
  private readonly options: LocalMetalSttClientOptions
  private readonly now: () => number
  private nextTicket = 0
  private activeTicket = 0
  private disposed = false

  constructor(options: LocalMetalSttClientOptions = {}) {
    if (options.endpointUrl !== undefined && options.endpointUrl.trim().length > 0) {
      assertLocalSttLoopbackUrl(options.endpointUrl)
    }
    this.options = options
    this.now = options.now ?? (() => Date.now())
  }

  getEngine(): LocalSttEngineKind {
    return this.options.engine ?? "psionic-transcribe"
  }

  getDefaultLanguage(): NormalizedVoiceLanguage {
    return normalizeVoiceLanguage(this.options.language)
  }

  async discoverBackend(): Promise<LocalSttBackendInfo> {
    return discoverLocalSttBackend({
      endpointUrl: this.options.endpointUrl,
      binaryPath: this.options.binaryPath,
      modelDir: this.options.modelDir,
      engine: this.options.engine,
      env: this.options.env,
      fetchImpl: this.options.fetchImpl,
      existsSync: this.options.existsSync
    })
  }

  /**
   * Performs a single local Metal transcription against either a validated loopback HTTP
   * endpoint or a local Metal CLI binary (`psionic-transcribe-serve` / `psionic-transcribe`).
   */
  async transcribe(request: LocalSttTranscribeRequest): Promise<LocalSttTranscribeResult> {
    if (request.audioBytes.byteLength === 0) {
      throw new LocalSttError("EMPTY_AUDIO", "Cannot transcribe empty audio clip.")
    }

    const startedAt = this.now()
    const normalizedLang = normalizeVoiceLanguage(request.language ?? this.options.language)
    const mode = request.mode ?? this.options.mode ?? "clean"
    const codeAware = request.codeAware ?? this.options.codeAware ?? false
    const stripFillers = request.stripFillers ?? this.options.stripFillers ?? false
    const timeoutMs = Math.max(1_000, Math.floor(this.options.timeoutMs ?? 45_000))

    const env = this.options.env ?? process.env
    const rawEndpoint =
      this.options.endpointUrl ??
      env["PSIONIC_TRANSCRIBE_URL"] ??
      env["OA_PSIONIC_TRANSCRIBE_URL"]

    if (rawEndpoint && rawEndpoint.trim().length > 0) {
      const baseUrl = assertLocalSttLoopbackUrl(rawEndpoint).replace(/\/+$/, "")
      return this.transcribeViaLoopbackHttp({
        baseUrl,
        audioBytes: request.audioBytes,
        contentType: request.contentType,
        language: normalizedLang,
        mode,
        codeAware,
        stripFillers,
        timeoutMs,
        startedAt,
        signal: request.signal,
        onPartial: request.onPartial
      })
    }

    const hasExplicitBinary = Boolean(this.options.binaryPath?.trim())
    if (!hasExplicitBinary || this.options.fetchImpl !== undefined) {
      const detectedOrigin = await probeDefaultLocalSttEndpoint({
        fetchImpl: this.options.fetchImpl
      })
      if (detectedOrigin) {
        return this.transcribeViaLoopbackHttp({
          baseUrl: detectedOrigin,
          audioBytes: request.audioBytes,
          contentType: request.contentType,
          language: normalizedLang,
          mode,
          codeAware,
          stripFillers,
          timeoutMs,
          startedAt,
          signal: request.signal,
          onPartial: request.onPartial
        })
      }
    }

    const binaryPath = resolveLocalTranscribeBinaryPath({
      explicitPath: this.options.binaryPath,
      env,
      existsSync: this.options.existsSync
    })
    if (binaryPath) {
      return this.transcribeViaLocalCli({
        binaryPath,
        audioBytes: request.audioBytes,
        contentType: request.contentType,
        language: normalizedLang,
        mode,
        codeAware,
        stripFillers,
        timeoutMs,
        startedAt,
        signal: request.signal
      })
    }

    throw new LocalSttError(
      "BACKEND_UNAVAILABLE",
      "No local Metal STT endpoint or binary available. Configure `PSIONIC_TRANSCRIBE_URL` (127.0.0.1) or `PSIONIC_TRANSCRIBE_BIN`."
    )
  }

  private async transcribeViaLoopbackHttp(params: {
    readonly baseUrl: string
    readonly audioBytes: Uint8Array
    readonly contentType: "audio/wav" | "audio/pcm"
    readonly language: NormalizedVoiceLanguage
    readonly mode: "clean" | "verbatim"
    readonly codeAware: boolean
    readonly stripFillers: boolean
    readonly timeoutMs: number
    readonly startedAt: number
    readonly signal?: AbortSignal | undefined
    readonly onPartial?: ((partial: { readonly text: string; readonly seq: number }) => void) | undefined
  }): Promise<LocalSttTranscribeResult> {
    const endpointUrl = buildTranscriptionEndpointUrl(params.baseUrl, this.options.endpointPath)
    const query = new URLSearchParams()
    query.set("mode", params.mode)
    query.set("language", params.language.isAuto ? "auto" : params.language.code)
    query.set("response_format", "verbose_json")
    const fullUrl = `${endpointUrl}?${query.toString()}`

    // Re-validate full URL before sending any bytes.
    assertLocalSttLoopbackUrl(fullUrl)

    const headers: Record<string, string> = {
      "Content-Type": params.contentType
    }
    if (this.options.authToken) {
      headers["Authorization"] = `Bearer ${this.options.authToken}`
    }

    const fetchFn = this.options.fetchImpl ?? globalThis.fetch
    const timeoutController = new AbortController()
    const timer = setTimeout(() => timeoutController.abort(), params.timeoutMs)
    timer.unref?.()

    const combinedSignal = params.signal
      ? AbortSignal.any([params.signal, timeoutController.signal])
      : timeoutController.signal

    try {
      const bodyBytes = new Uint8Array(params.audioBytes.byteLength)
      bodyBytes.set(params.audioBytes)
      const res = await fetchFn(fullUrl, {
        method: "POST",
        headers,
        body: bodyBytes,
        signal: combinedSignal
      })
      const bodyText = await res.text()
      if (!res.ok) {
        throw new LocalSttError(
          "HTTP_ERROR",
          `Local Metal STT server returned HTTP ${res.status}: ${bodyText.slice(0, 200)}`
        )
      }
      const parsed = parseTranscriptPayload(bodyText)
      if (parsed.partials && params.onPartial) {
        let seq = 0
        for (const p of parsed.partials) {
          seq += 1
          params.onPartial({ text: p, seq })
        }
      }
      const detectedLang = parsed.language
        ? normalizeVoiceLanguage(parsed.language).code
        : params.language.code
      const normalizedText = normalizeTranscriptText(parsed.text, {
        language: detectedLang,
        codeAware: params.codeAware,
        stripFillers: params.stripFillers
      })
      return {
        rawText: parsed.text,
        normalizedText,
        language: detectedLang,
        engine: this.getEngine(),
        durationMs: Math.max(0, this.now() - params.startedAt)
      }
    } catch (err) {
      if (err instanceof LocalSttError) throw err
      if (params.signal?.aborted) {
        throw new LocalSttError("ABORTED", "Local Metal STT request was cancelled.", err)
      }
      if (timeoutController.signal.aborted) {
        throw new LocalSttError("TIMEOUT", `Local Metal STT timed out after ${params.timeoutMs}ms.`, err)
      }
      throw new LocalSttError(
        "HTTP_ERROR",
        err instanceof Error ? err.message : String(err),
        err
      )
    } finally {
      clearTimeout(timer)
    }
  }

  private async transcribeViaLocalCli(params: {
    readonly binaryPath: string
    readonly audioBytes: Uint8Array
    readonly contentType: "audio/wav" | "audio/pcm"
    readonly language: NormalizedVoiceLanguage
    readonly mode: "clean" | "verbatim"
    readonly codeAware: boolean
    readonly stripFillers: boolean
    readonly timeoutMs: number
    readonly startedAt: number
    readonly signal?: AbortSignal | undefined
  }): Promise<LocalSttTranscribeResult> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "psionic-voice-"))
    const wavPath = path.join(tmpDir, "clip.wav")
    try {
      const wavBuffer =
        params.contentType === "audio/wav"
          ? Buffer.from(params.audioBytes)
          : encodeWavFromPcm16(params.audioBytes, { sampleRate: VOICE_SAMPLE_RATE, channels: 1 })
      fs.writeFileSync(wavPath, wavBuffer)

      const modelDir = resolveLocalTranscribeModelDir({
        explicitDir: this.options.modelDir,
        env: this.options.env,
        existsSync: this.options.existsSync
      })
      const args: Array<string> = []
      if (modelDir) {
        args.push("--model-dir", modelDir)
      }
      args.push(
        "--transcribe",
        wavPath,
        "--mode",
        params.mode,
        "--language",
        params.language.isAuto ? "auto" : params.language.code,
        "--json"
      )

      const execFn = this.options.execCli ?? defaultExecCli
      const result = await execFn(params.binaryPath, args, {
        timeoutMs: params.timeoutMs,
        signal: params.signal
      })

      if (result.exitCode !== 0) {
        throw new LocalSttError(
          "CLI_ERROR",
          `Local STT binary exited with code ${result.exitCode}: ${result.stderr.trim().slice(0, 200)}`
        )
      }
      const parsed = parseTranscriptPayload(result.stdout)
      const detectedLang = parsed.language
        ? normalizeVoiceLanguage(parsed.language).code
        : params.language.code
      const normalizedText = normalizeTranscriptText(parsed.text, {
        language: detectedLang,
        codeAware: params.codeAware,
        stripFillers: params.stripFillers
      })
      return {
        rawText: parsed.text,
        normalizedText,
        language: detectedLang,
        engine: this.getEngine(),
        durationMs: Math.max(0, this.now() - params.startedAt)
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  /**
   * Starts a ticket-gated streaming STT session. Cancelled or superseded sessions are
   * guaranteed never to emit late partial or final transcript events.
   */
  startStream(
    handlers: LocalSttStreamHandlers = {},
    sessionOptions?: {
      readonly language?: string | undefined
      readonly mode?: "clean" | "verbatim" | undefined
      readonly codeAware?: boolean | undefined
      readonly stripFillers?: boolean | undefined
    }
  ): LocalSttStreamSession {
    if (this.disposed) {
      throw new LocalSttError("ABORTED", "LocalMetalSttClient has been disposed.")
    }

    this.nextTicket += 1
    const ticket = this.nextTicket
    this.activeTicket = ticket

    const client = this
    const chunks: Array<Uint8Array> = []
    let totalBytes = 0
    let cancelled = false
    let partialSeq = 0
    let lastInterimAt = 0
    let interimInFlight = false
    const abortController = new AbortController()

    const isCurrent = (): boolean => !client.disposed && !cancelled && client.activeTicket === ticket

    const emit = (event: SttStreamEvent): void => {
      if (!isCurrent()) return
      handlers.onEvent?.(event)
      if (event.type === "partial") handlers.onPartial?.(event)
      else if (event.type === "final") handlers.onFinal?.(event)
      else handlers.onError?.(event)
    }

    const concatPcm = (): Uint8Array => {
      const out = new Uint8Array(totalBytes)
      let offset = 0
      for (const c of chunks) {
        out.set(c, offset)
        offset += c.byteLength
      }
      return out
    }

    const maybeRunInterimDecode = (): void => {
      if (!client.options.enableInterimPartials) return
      if (!isCurrent() || interimInFlight || totalBytes < VOICE_SAMPLE_RATE) return
      const minInterval = Math.max(200, client.options.interimIntervalMs ?? 850)
      const t = client.now()
      if (t - lastInterimAt < minInterval) return
      lastInterimAt = t
      interimInFlight = true
      const wav = encodeWavFromPcm16(concatPcm(), { sampleRate: VOICE_SAMPLE_RATE, channels: 1 })
      void client.transcribe({
        audioBytes: wav,
        contentType: "audio/wav",
        language: sessionOptions?.language,
        mode: sessionOptions?.mode,
        codeAware: sessionOptions?.codeAware,
        stripFillers: sessionOptions?.stripFillers,
        signal: abortController.signal
      })
        .then((res) => {
          if (!isCurrent() || !res.normalizedText) return
          partialSeq += 1
          emit({
            type: "partial",
            ticket,
            seq: partialSeq,
            text: res.rawText,
            normalizedText: res.normalizedText,
            language: res.language,
            isFinal: false
          })
        })
        .catch(() => {
          // Interim decode failures are non-fatal; final decode handles errors cleanly.
        })
        .finally(() => {
          interimInFlight = false
        })
    }

    return {
      ticket,
      pushAudioChunk(chunk: AudioCaptureChunk): void {
        if (!isCurrent() || chunk.pcm16.byteLength === 0) return
        chunks.push(chunk.pcm16)
        totalBytes += chunk.pcm16.byteLength
        maybeRunInterimDecode()
      },
      async finalize(clip?: CapturedAudioClip | undefined): Promise<SttFinalEvent | undefined> {
        if (!isCurrent()) return undefined
        const wavBytes =
          clip && clip.wav.byteLength > 0
            ? clip.wav
            : totalBytes > 0
              ? encodeWavFromPcm16(concatPcm(), { sampleRate: VOICE_SAMPLE_RATE, channels: 1 })
              : new Uint8Array(0)

        if (wavBytes.byteLength === 0) {
          emit({
            type: "error",
            ticket,
            code: "EMPTY_AUDIO",
            message: "No audio captured.",
            recoverable: true
          })
          return undefined
        }

        try {
          const result = await client.transcribe({
            audioBytes: wavBytes,
            contentType: "audio/wav",
            language: sessionOptions?.language,
            mode: sessionOptions?.mode,
            codeAware: sessionOptions?.codeAware,
            stripFillers: sessionOptions?.stripFillers,
            signal: abortController.signal,
            onPartial: (p) => {
              if (!isCurrent()) return
              partialSeq += 1
              const norm = normalizeTranscriptText(p.text, {
                language: sessionOptions?.language ?? client.options.language,
                codeAware: sessionOptions?.codeAware ?? client.options.codeAware,
                stripFillers: sessionOptions?.stripFillers ?? client.options.stripFillers
              })
              emit({
                type: "partial",
                ticket,
                seq: partialSeq,
                text: p.text,
                normalizedText: norm,
                language: normalizeVoiceLanguage(sessionOptions?.language ?? client.options.language).code,
                isFinal: false
              })
            }
          })
          if (!isCurrent()) return undefined
          const finalEvent: SttFinalEvent = {
            type: "final",
            ticket,
            rawText: result.rawText,
            text: result.normalizedText,
            normalizedText: result.normalizedText,
            language: result.language,
            engine: result.engine,
            durationMs: result.durationMs,
            isFinal: true
          }
          emit(finalEvent)
          return finalEvent
        } catch (err) {
          if (!isCurrent()) return undefined
          const code: SttErrorEvent["code"] =
            err instanceof LocalSttError ? err.code : "HTTP_ERROR"
          if (code === "ABORTED") return undefined
          const message = err instanceof Error ? err.message : String(err)
          emit({
            type: "error",
            ticket,
            code,
            message,
            recoverable: code !== "NON_LOOPBACK_ENDPOINT"
          })
          return undefined
        } finally {
          chunks.length = 0
          totalBytes = 0
        }
      },
      cancel(): void {
        if (cancelled) return
        cancelled = true
        abortController.abort()
        chunks.length = 0
        totalBytes = 0
      },
      isCancelled: () => cancelled,
      dispose(): void {
        cancelled = true
        abortController.abort()
        chunks.length = 0
        totalBytes = 0
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.activeTicket = -1
  }
}
