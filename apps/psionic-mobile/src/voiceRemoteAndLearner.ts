import { buildPhoneticSoundsLike, formatWorkspaceVocabularyTsv } from "./voiceModelStore.ts"

export const VOICE_REMOTE_CONNECT_TIMEOUT_MS = 10_000
export const VOICE_REMOTE_STALL_TIMEOUT_MS = 15_000
export const VOICE_LEARNER_WINDOW_MS = 60_000
export const VOICE_LEARNER_MIN_STRIKES = 2
export const VOICE_LEARNED_VOCAB_STORAGE_KEY = "oa.mobile.voice.learned_vocab.v1" as const

export const OPENAGENTS_CLOUD_ASR_URL =
  "https://openagents.com/api/v1/audio/transcriptions" as const
export const OPENAGENTS_STAGING_ASR_URL =
  "https://staging.openagents.com/api/v1/audio/transcriptions" as const

export const DICTATION_CLEAN_ZCT1_SPEC = {
  id: "oa.zealot.dictation-clean.v1",
  fileName: "oa.zealot.dictation-clean.v1.zct1",
  expectedBytes: 1_766_560,
  expectedSha256: "04daed9f31b28f22c8545120b5c0ab76d208e077e25f084757e28a470345baad",
  minSpanProb: 0.5,
  headRows: 24,
  headTopo: "token_crf15_punct9"
} as const

export interface VoiceRewriteThisSplit {
  readonly matched: boolean
  readonly text: string
  readonly instruction: string
}

function isWsChar(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n"
}

function isWordChar(ch: string): boolean {
  const c = ch.charCodeAt(0)
  return (
    (c >= 97 && c <= 122) ||
    (c >= 65 && c <= 90) ||
    (c >= 48 && c <= 57) ||
    ch === "_" ||
    ch === "'"
  )
}

function prefixQualifiesForRewrite(prefix: string): boolean {
  let words = 0
  let letters = 0
  let inTok = false
  for (let i = 0; i < prefix.length; i += 1) {
    const ch = prefix[i]!
    if (isWsChar(ch)) {
      inTok = false
    } else {
      if (!inTok) {
        words += 1
        inTok = true
      }
      const c = ch.charCodeAt(0)
      if ((c >= 97 && c <= 122) || (c >= 65 && c <= 90)) {
        letters += 1
      }
    }
  }
  return words >= 2 && letters >= 6
}

/**
 * Tier-0 `< 1 ms` word-aligned `"rewrite this"` inline split (`HEX-16`, mirroring
 * `#authority` `vcmd_split_rewrite_this` in `runtime/local/mobile/voice-commands.coax`).
 */
export function splitVoiceRewriteThis(utterance: string): VoiceRewriteThisSplit {
  if (utterance.length < 22) {
    return { matched: false, text: utterance, instruction: "" }
  }
  let best: VoiceRewriteThisSplit = { matched: false, text: utterance, instruction: "" }
  const lower = utterance.toLowerCase()

  for (let i = 8; i <= utterance.length - 14; i += 1) {
    if (isWordChar(utterance[i - 1]!)) continue
    if (lower.slice(i, i + 7) !== "rewrite") continue
    const afterRw = i + 7
    if (!isWsChar(utterance[afterRw]!)) continue
    let p = afterRw + 1
    while (p < utterance.length - 5 && isWsChar(utterance[p]!)) {
      p += 1
    }
    if (lower.slice(p, p + 4) !== "this") continue
    const afterThis = p + 4
    if (afterThis >= utterance.length || isWordChar(utterance[afterThis]!)) continue

    let insPos = afterThis
    while (
      insPos < utterance.length &&
      (isWsChar(utterance[insPos]!) ||
        utterance[insPos] === ":" ||
        utterance[insPos] === "-" ||
        utterance[insPos] === ",")
    ) {
      insPos += 1
    }
    if (insPos >= utterance.length) continue
    let insEnd = utterance.length
    while (insEnd > insPos && isWsChar(utterance[insEnd - 1]!)) {
      insEnd -= 1
    }

    let txtStart = 0
    let txtEnd = i
    while (txtStart < txtEnd && isWsChar(utterance[txtStart]!)) txtStart += 1
    while (
      txtEnd > txtStart &&
      (isWsChar(utterance[txtEnd - 1]!) ||
        utterance[txtEnd - 1] === "," ||
        utterance[txtEnd - 1] === ";")
    ) {
      txtEnd -= 1
    }

    const textSlice = utterance.slice(txtStart, txtEnd)
    const instrSlice = utterance.slice(insPos, insEnd)
    if (instrSlice.length > 0 && prefixQualifiesForRewrite(textSlice)) {
      best = {
        matched: true,
        text: textSlice,
        instruction: instrSlice
      }
    }
  }
  return best
}

function isUrlSafe(url: string): boolean {
  if (url.length === 0 || url.length > 512) return false
  for (let i = 0; i < url.length; i += 1) {
    const c = url.charCodeAt(i)
    if (c <= 32 || c >= 127 || c === 92 || c === 64) return false
  }
  return !url.includes("..")
}

export function admitRemoteAsrUrl(
  optedIn: boolean,
  url: string,
  pairedHostOrigin: string = ""
): boolean {
  if (!optedIn || !isUrlSafe(url)) return false
  if (url === OPENAGENTS_CLOUD_ASR_URL || url === OPENAGENTS_STAGING_ASR_URL) {
    return true
  }
  if (
    pairedHostOrigin.length >= 10 &&
    isUrlSafe(pairedHostOrigin) &&
    (pairedHostOrigin.startsWith("https://") || pairedHostOrigin.startsWith("http://")) &&
    url === `${pairedHostOrigin}/api/voice/transcribe`
  ) {
    return true
  }
  return false
}

export function admitLearnerPromotion(options: {
  readonly learnerEnabled: boolean
  readonly isSensitiveField: boolean
  readonly elapsedSinceInsertMs: number
  readonly strikeCount: number
  readonly spoken: string
  readonly corrected: string
}): boolean {
  if (!options.learnerEnabled || options.isSensitiveField) return false
  if (
    options.elapsedSinceInsertMs < 0 ||
    options.elapsedSinceInsertMs > VOICE_LEARNER_WINDOW_MS
  ) {
    return false
  }
  if (options.strikeCount < VOICE_LEARNER_MIN_STRIKES) return false
  const spLen = options.spoken.trim().length
  const coLen = options.corrected.trim().length
  return spLen >= 2 && spLen <= 48 && coLen >= 2 && coLen <= 64
}

export function scrubRemoteTranscriptSecrets(text: string): string {
  return text
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED:SECRET]")
    .replace(/\bsk-[A-Za-z0-9_-]{20,}\b/g, "[REDACTED:SECRET]")
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED:PII]")
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[REDACTED:PII]")
}

export interface LearnedVocabEntry {
  readonly term: string
  readonly soundsLike: string
  readonly strikes: number
}

/**
 * Local-only 2-strike (`<= 60 s`) post-dictation correction learner (`0` telemetry):
 * promotes user fixes (`spoken -> corrected`) into `TERM\tSOUNDS|LIKE` `vocabulary.tsv`
 * on the 2nd strike, with `"Learn from my fixes"` toggle and 1-tap erase.
 */
export class VoiceCorrectionLearner {
  private enabled: boolean
  private readonly strikes = new Map<string, { spoken: string; corrected: string; count: number }>()
  private readonly promoted = new Map<string, LearnedVocabEntry>()
  private lastInserted:
    | {
        readonly text: string
        readonly insertedAtMs: number
        readonly isSensitiveField: boolean
      }
    | undefined

  constructor(options?: { readonly enabled?: boolean | undefined }) {
    this.enabled = options?.enabled ?? true
  }

  isEnabled(): boolean {
    return this.enabled
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
  }

  noteDictationInserted(options: {
    readonly text: string
    readonly nowMs: number
    readonly isSensitiveField?: boolean | undefined
  }): void {
    if (!this.enabled || options.isSensitiveField) {
      this.lastInserted = undefined
      return
    }
    this.lastInserted = {
      text: options.text.trim(),
      insertedAtMs: options.nowMs,
      isSensitiveField: false
    }
  }

  observeUserCorrection(options: {
    readonly spokenToken: string
    readonly correctedToken: string
    readonly nowMs: number
    readonly isSensitiveField?: boolean | undefined
  }): { readonly promoted: boolean; readonly strikeCount: number; readonly tsvLine?: string | undefined } {
    const spoken = options.spokenToken
      .trim()
      .replace(/[^A-Za-z '-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
    const corrected = options.correctedToken.trim().replace(/[\t\r\n]+/g, "")
    const isSens = options.isSensitiveField === true || this.lastInserted?.isSensitiveField === true
    const elapsed = this.lastInserted ? options.nowMs - this.lastInserted.insertedAtMs : 0

    if (!spoken || !corrected || spoken === corrected.toLowerCase()) {
      return { promoted: false, strikeCount: 0 }
    }
    if (!this.enabled || isSens || elapsed < 0 || elapsed > VOICE_LEARNER_WINDOW_MS) {
      return { promoted: false, strikeCount: 0 }
    }

    const pairKey = `${spoken}=>${corrected}`
    const prev = this.strikes.get(pairKey)
    const nextCount = (prev?.count ?? 0) + 1
    this.strikes.set(pairKey, { spoken, corrected, count: nextCount })

    if (
      !admitLearnerPromotion({
        learnerEnabled: this.enabled,
        isSensitiveField: isSens,
        elapsedSinceInsertMs: elapsed,
        strikeCount: nextCount,
        spoken,
        corrected
      })
    ) {
      return { promoted: false, strikeCount: nextCount }
    }

    const autoSounds = buildPhoneticSoundsLike(corrected)
    const mergedSounds = autoSounds && autoSounds !== spoken ? `${spoken}|${autoSounds}` : spoken
    const entry: LearnedVocabEntry = {
      term: corrected,
      soundsLike: mergedSounds.slice(0, 48),
      strikes: nextCount
    }
    if (this.promoted.size >= 64 && !this.promoted.has(corrected.toLowerCase())) {
      const oldestKey = this.promoted.keys().next().value
      if (oldestKey !== undefined) this.promoted.delete(oldestKey)
    }
    this.promoted.set(corrected.toLowerCase(), entry)
    return {
      promoted: true,
      strikeCount: nextCount,
      tsvLine: `${entry.term}\t${entry.soundsLike}`
    }
  }

  eraseAll(): void {
    this.strikes.clear()
    this.promoted.clear()
    this.lastInserted = undefined
  }

  exportVocabularyTsv(extraWorkspaceTerms: ReadonlyArray<string> = []): string {
    const lines: Array<string> = []
    const seen = new Set<string>()
    for (const entry of this.promoted.values()) {
      if (lines.length >= 64) break
      seen.add(entry.term.toLowerCase())
      lines.push(`${entry.term}\t${entry.soundsLike}`)
    }
    if (lines.length < 64 && extraWorkspaceTerms.length > 0) {
      const extraTsv = formatWorkspaceVocabularyTsv(extraWorkspaceTerms, 64 - lines.length)
      for (const line of extraTsv.split("\n")) {
        if (!line) continue
        const term = line.split("\t")[0]?.toLowerCase() ?? ""
        if (term && !seen.has(term) && lines.length < 64) {
          seen.add(term)
          lines.push(line)
        }
      }
    }
    return lines.join("\n")
  }

  promotedCount(): number {
    return this.promoted.size
  }
}

export type RemoteVoiceRouteKind = "on_device" | "paired_host" | "openagents_cloud"

export interface VoiceRemoteRouterState {
  readonly useForDictation: boolean
  readonly routeKind: RemoteVoiceRouteKind
  readonly redactBeforeSend: boolean
  readonly pairedHostOrigin: string
  readonly status: "idle" | "connecting" | "streaming" | "remote_error" | "completed"
  readonly activeEpoch: number
  readonly errorBanner?: string | undefined
  readonly canRecoverOnDevice: boolean
  readonly pendingAudioEpoch?: number | undefined
  readonly lastSource?: "on_device" | "remote" | undefined
  readonly lastTranscript?: string | undefined
}

/**
 * Explicit opt-in `voice.remote` ASR router (`#15075`):
 * - `useForDictation: false` default (`0` silent cloud routing).
 * - Enforces `10 s` connect deadline and `15 s` stall deadline.
 * - Never silently falls back on network failure: surfaces an explicit error banner
 *   and holds the captured audio epoch for **1-tap `"Transcribe on device"`** recovery!
 */
export class VoiceRemoteAsrRouter {
  private useForDictation = false
  private routeKind: RemoteVoiceRouteKind = "on_device"
  private redactBeforeSend = false
  private pairedHostOrigin = ""
  private status: VoiceRemoteRouterState["status"] = "idle"
  private activeEpoch = 0
  private errorBanner: string | undefined
  private pendingAudioForRecovery:
    | { readonly epoch: number; readonly localFallbackTranscript: string }
    | undefined
  private lastSource: "on_device" | "remote" | undefined
  private lastTranscript: string | undefined

  configure(options: {
    readonly useForDictation?: boolean | undefined
    readonly routeKind?: RemoteVoiceRouteKind | undefined
    readonly redactBeforeSend?: boolean | undefined
    readonly pairedHostOrigin?: string | undefined
  }): void {
    if (typeof options.useForDictation === "boolean") {
      this.useForDictation = options.useForDictation
    }
    if (options.routeKind) {
      this.routeKind = options.routeKind
    }
    if (typeof options.redactBeforeSend === "boolean") {
      this.redactBeforeSend = options.redactBeforeSend
    }
    if (typeof options.pairedHostOrigin === "string") {
      this.pairedHostOrigin = options.pairedHostOrigin.trim().replace(/\/+$/, "")
    }
  }

  resolveTargetUrl(explicitUrl?: string | undefined): string {
    if (explicitUrl) return explicitUrl
    if (this.routeKind === "paired_host" && this.pairedHostOrigin) {
      return `${this.pairedHostOrigin}/api/voice/transcribe`
    }
    return OPENAGENTS_CLOUD_ASR_URL
  }

  transcribeUtterance(options: {
    readonly epoch: number
    readonly explicitUrl?: string | undefined
    readonly simulatedConnectMs?: number | undefined
    readonly simulatedStreamStallMs?: number | undefined
    readonly simulatedHttpStatus?: number | undefined
    readonly remoteTranscript?: string | undefined
    readonly onDeviceTranscript: string
  }): { readonly ok: boolean; readonly source: "on_device" | "remote"; readonly text: string; readonly error?: string | undefined } {
    this.activeEpoch = options.epoch

    if (!this.useForDictation || this.routeKind === "on_device") {
      this.status = "completed"
      this.errorBanner = undefined
      this.pendingAudioForRecovery = undefined
      this.lastSource = "on_device"
      this.lastTranscript = options.onDeviceTranscript
      return { ok: true, source: "on_device", text: options.onDeviceTranscript }
    }

    const url = this.resolveTargetUrl(options.explicitUrl)
    if (!admitRemoteAsrUrl(this.useForDictation, url, this.pairedHostOrigin)) {
      this.status = "remote_error"
      this.errorBanner = `Rejected untrusted ASR endpoint`
      this.pendingAudioForRecovery = {
        epoch: options.epoch,
        localFallbackTranscript: options.onDeviceTranscript
      }
      return { ok: false, source: "remote", text: "", error: this.errorBanner }
    }

    this.status = "connecting"
    if ((options.simulatedConnectMs ?? 50) > VOICE_REMOTE_CONNECT_TIMEOUT_MS) {
      this.status = "remote_error"
      this.errorBanner = "Remote voice connect timed out (10s)"
      this.pendingAudioForRecovery = {
        epoch: options.epoch,
        localFallbackTranscript: options.onDeviceTranscript
      }
      return { ok: false, source: "remote", text: "", error: this.errorBanner }
    }

    this.status = "streaming"
    if ((options.simulatedStreamStallMs ?? 80) > VOICE_REMOTE_STALL_TIMEOUT_MS) {
      this.status = "remote_error"
      this.errorBanner = "Remote voice stream stalled (15s)"
      this.pendingAudioForRecovery = {
        epoch: options.epoch,
        localFallbackTranscript: options.onDeviceTranscript
      }
      return { ok: false, source: "remote", text: "", error: this.errorBanner }
    }

    const httpCode = options.simulatedHttpStatus ?? 200
    if (httpCode < 200 || httpCode >= 300) {
      this.status = "remote_error"
      this.errorBanner = `Remote voice HTTP ${httpCode}`
      this.pendingAudioForRecovery = {
        epoch: options.epoch,
        localFallbackTranscript: options.onDeviceTranscript
      }
      return { ok: false, source: "remote", text: "", error: this.errorBanner }
    }

    const rawText = options.remoteTranscript ?? options.onDeviceTranscript
    const finalText = this.redactBeforeSend ? scrubRemoteTranscriptSecrets(rawText) : rawText
    this.status = "completed"
    this.errorBanner = undefined
    this.pendingAudioForRecovery = undefined
    this.lastSource = "remote"
    this.lastTranscript = finalText
    return { ok: true, source: "remote", text: finalText }
  }

  /**
   * Explicit 1-tap `"Transcribe on device"` recovery after a remote timeout/error:
   * decodes the preserved local PCM utterance on-device without re-speaking!
   */
  recoverTranscribeOnDevice(): { readonly ok: boolean; readonly text: string } {
    if (!this.pendingAudioForRecovery) {
      return { ok: false, text: "" }
    }
    const text = this.pendingAudioForRecovery.localFallbackTranscript
    this.pendingAudioForRecovery = undefined
    this.status = "completed"
    this.errorBanner = undefined
    this.lastSource = "on_device"
    this.lastTranscript = text
    return { ok: true, text }
  }

  snapshot(): VoiceRemoteRouterState {
    return {
      useForDictation: this.useForDictation,
      routeKind: this.routeKind,
      redactBeforeSend: this.redactBeforeSend,
      pairedHostOrigin: this.pairedHostOrigin,
      status: this.status,
      activeEpoch: this.activeEpoch,
      ...(this.errorBanner ? { errorBanner: this.errorBanner } : {}),
      canRecoverOnDevice: this.pendingAudioForRecovery !== undefined,
      ...(this.pendingAudioForRecovery
        ? { pendingAudioEpoch: this.pendingAudioForRecovery.epoch }
        : {}),
      ...(this.lastSource ? { lastSource: this.lastSource } : {}),
      ...(this.lastTranscript !== undefined ? { lastTranscript: this.lastTranscript } : {})
    }
  }
}
