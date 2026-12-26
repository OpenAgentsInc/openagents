import {
  computeZeratulSmartDictationInsertion,
  resolveZeratulDictationUndoTarget,
  ZERATUL_DICTATION_UNDO_TTL_MS,
  type ZeratulDictationInsertionRecord
} from "@openagentsinc/coalesce"
import {
  type MobileVoiceDictationMode,
  type MobileVoiceDictationResult,
  type MobileVoiceDictationState,
  type MobileVoiceDuplexEvent,
  type MobileVoiceStatus,
  type MobileVoiceStyle,
  classifyVoiceReleaseGesture,
  isVoiceEpochAdmitted,
  readMobileInitSnapshot,
  VOICE_HOLD_THRESHOLD_MS,
  VOICE_MAX_UTTERANCE_MS,
  VOICE_MODEL_APPLE_SPEECH_ID,
  VOICE_MODEL_AUTO_ID,
  VOICE_MODEL_WHISPER_TINY_ID
} from "./bridge.ts"
import {
  formatWorkspaceVocabularyTsv,
  VOICE_MODEL_NEMOTRON_STREAMING_ID,
  VOICE_MODEL_PARAKEET_06B_V3_ID,
  VOICE_MODEL_PARAKEET_110M_ID
} from "./voiceModelStore.ts"
import {
  DictationCorrectionLearner,
  splitVoiceRewriteThis,
  VoiceRemoteAsrRouter
} from "./voiceRemoteAndLearner.ts"
import { ZeratulVoiceCallController } from "./zeratulVoiceCall.ts"
import { computeComposerTextareaHeightPx } from "./workspaceControls.ts"

export * from "./voiceModelStore.ts"
export * from "./voiceRemoteAndLearner.ts"
export * from "./zeratulVoiceCall.ts"

export const VOICE_SETTINGS_STORAGE_KEY = "oa.mobile.voice.v1" as const
export const VOICE_SLIDE_CANCEL_PX = 48
export const VOICE_UNDO_TTL_MS = ZERATUL_DICTATION_UNDO_TTL_MS
export const VOICE_STATUS_PILL_TTL_MS = 1_500
export const VOICE_MAX_VOCABULARY_ITEMS = 64

export type VoiceLanguageCode = "en" | "auto" | "es" | "de" | "fr" | "ja" | "zh"

export const VOICE_LANGUAGE_CODES: ReadonlyArray<VoiceLanguageCode> = [
  "auto",
  "en",
  "es",
  "de",
  "fr",
  "ja",
  "zh"
]

export interface PersistedVoiceSettings {
  readonly modelId: string
  readonly language: VoiceLanguageCode
  readonly style: MobileVoiceStyle
  readonly sendOnRelease: boolean
}

export const DEFAULT_VOICE_SETTINGS: PersistedVoiceSettings = {
  modelId: VOICE_MODEL_AUTO_ID,
  language: "en",
  style: "code",
  sendOnRelease: false
}

export const BUILTIN_PSIONIC_VOICE_TERMS: ReadonlyArray<string> = [
  "Zeratul",
  "Coax",
  "Darklit",
  "PMU1",
  "OA3E",
  "bypassPermissions",
  "vitest",
  "pnpm"
]

export const ZERO_WAVEFORM_BARS_Q8: ReadonlyArray<number> = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
]

export type VoiceUndoInsertionRecord = ZeratulDictationInsertionRecord

export interface VoiceTransientPill {
  readonly kind: "no_speech" | "capped_1m"
  readonly text: "No speech heard" | "Stopped at 1m"
  readonly expiresAtMs: number
}

export interface VoiceDictationViewSnapshot {
  readonly dictationState: MobileVoiceDictationState
  readonly dictationMode: MobileVoiceDictationMode
  readonly epoch: number
  readonly cancelledEpoch: number
  readonly pointerHeld: boolean
  readonly elapsedMs: number
  readonly barsQ8: ReadonlyArray<number>
  readonly partialText: string
  readonly canUndo: boolean
  readonly transientPill?: VoiceTransientPill | undefined
  readonly settings: PersistedVoiceSettings
  readonly voiceStatus?: MobileVoiceStatus | undefined
  readonly preparingModelId?: string | undefined
  readonly prepareProgressPct?: number | undefined
  readonly modelChoiceDowngradeRecommended?: boolean | undefined
  readonly remoteErrorBanner?: string | undefined
  readonly canRecoverRemoteOnDevice?: boolean | undefined
  readonly learnedTermCount?: number | undefined
}

export interface ComposerTextareaTarget {
  value: string
  selectionStart: number | null
  selectionEnd: number | null
  readonly scrollHeight?: number | undefined
  style?: { height: string } | undefined
  setRangeText?: (
    replacement: string,
    start: number,
    end: number,
    selectionMode?: "select" | "start" | "end" | "preserve"
  ) => void
  setSelectionRange?: (start: number, end: number) => void
  dispatchEvent?: (event: Event) => boolean
}

function isVoiceLanguageCode(raw: unknown): raw is VoiceLanguageCode {
  return (
    raw === "en" ||
    raw === "auto" ||
    raw === "es" ||
    raw === "de" ||
    raw === "fr" ||
    raw === "ja" ||
    raw === "zh"
  )
}

function isVoiceStyle(raw: unknown): raw is MobileVoiceStyle {
  return raw === "code" || raw === "prose" || raw === "verbatim"
}

export function loadPersistedVoiceSettings(): PersistedVoiceSettings {
  try {
    const raw = globalThis.localStorage?.getItem(VOICE_SETTINGS_STORAGE_KEY)
    if (!raw) return DEFAULT_VOICE_SETTINGS
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_VOICE_SETTINGS
    return {
      modelId:
        typeof parsed["modelId"] === "string" && parsed["modelId"].trim().length > 0
          ? parsed["modelId"].trim()
          : DEFAULT_VOICE_SETTINGS.modelId,
      language: isVoiceLanguageCode(parsed["language"])
        ? parsed["language"]
        : DEFAULT_VOICE_SETTINGS.language,
      style: isVoiceStyle(parsed["style"]) ? parsed["style"] : DEFAULT_VOICE_SETTINGS.style,
      sendOnRelease: parsed["sendOnRelease"] === true
    }
  } catch {
    return DEFAULT_VOICE_SETTINGS
  }
}

export function savePersistedVoiceSettings(settings: PersistedVoiceSettings): void {
  try {
    globalThis.localStorage?.setItem(VOICE_SETTINGS_STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // Ignore sandboxed / quota storage errors.
  }
}

export function resolveEffectiveVoiceModelId(
  configuredModelId: string,
  voiceStatus?: MobileVoiceStatus | undefined,
  osOverride?: "ios" | "android" | "web" | undefined
): string {
  if (configuredModelId && configuredModelId !== VOICE_MODEL_AUTO_ID) {
    return configuredModelId
  }
  if (voiceStatus?.activeModelId && voiceStatus.activeModelId !== VOICE_MODEL_AUTO_ID) {
    return voiceStatus.activeModelId
  }
  const os = osOverride ?? readMobileInitSnapshot().os
  const appleAvailable =
    voiceStatus !== undefined ? voiceStatus.appleSpeechOnDeviceAvailable : os === "ios"
  if (os === "ios" && appleAvailable) {
    return VOICE_MODEL_APPLE_SPEECH_ID
  }
  return VOICE_MODEL_WHISPER_TINY_ID
}

export function formatVoiceActivePackShortTag(
  settings: PersistedVoiceSettings,
  voiceStatus?: MobileVoiceStatus | undefined
): string {
  const effective =
    settings.modelId === VOICE_MODEL_AUTO_ID
      ? voiceStatus?.activeModelId ?? resolveEffectiveVoiceModelId(settings.modelId, voiceStatus)
      : settings.modelId
  if (effective === VOICE_MODEL_APPLE_SPEECH_ID) return "On-device"
  if (effective === VOICE_MODEL_PARAKEET_110M_ID) return "Parakeet 110M"
  if (effective === VOICE_MODEL_PARAKEET_06B_V3_ID) return "Parakeet 0.6B"
  if (effective === VOICE_MODEL_NEMOTRON_STREAMING_ID) return "Nemotron Q8"
  if (effective.includes("tiny")) return "Tiny"
  if (effective.includes("base")) return "Base"
  if (effective.includes("small")) return "Small"
  return "On-device"
}

export function formatDictationTimerMmSs(elapsedMs: number): string {
  const clampedSec = Math.max(0, Math.floor(Math.min(VOICE_MAX_UTTERANCE_MS, elapsedMs) / 1_000))
  const mins = Math.floor(clampedSec / 60)
  const secs = clampedSec % 60
  return `${mins}:${secs < 10 ? `0${secs}` : String(secs)}`
}

export interface VocabularyHarvestInput {
  readonly messages?: ReadonlyArray<{ readonly text?: string | undefined }> | undefined
  readonly diffFiles?: ReadonlyArray<{ readonly file?: string | undefined }> | undefined
  readonly fsItems?: ReadonlyArray<{ readonly path?: string | undefined; readonly name?: string | undefined }> | undefined
  readonly workspaceFiles?: ReadonlyArray<string> | undefined
}

export interface HarvestedVoiceVocabulary {
  readonly repoTerms: ReadonlyArray<string>
  readonly workspacePaths: ReadonlyArray<string>
  readonly vocabularyTsv: string
}

export function collectVoiceWorkspaceVocabulary(
  input: VocabularyHarvestInput = {}
): HarvestedVoiceVocabulary {
  const seenTerms = new Set<string>()
  const repoTerms: Array<string> = []
  const pushTerm = (raw: string): void => {
    if (repoTerms.length >= VOICE_MAX_VOCABULARY_ITEMS) return
    const cleaned = raw.trim().replace(/^[`"'([{]+|[`"')\]}.,:;!?]+$/g, "")
    if (cleaned.length < 2 || cleaned.length > 48) return
    if (/^\d+$/.test(cleaned) || /^https?:\/\//i.test(cleaned)) return
    const key = cleaned.toLowerCase()
    if (seenTerms.has(key)) return
    seenTerms.add(key)
    repoTerms.push(cleaned)
  }

  for (const builtIn of BUILTIN_PSIONIC_VOICE_TERMS) {
    pushTerm(builtIn)
  }

  const seenPaths = new Set<string>()
  const workspacePaths: Array<string> = []
  const pushPath = (rawPath: string | undefined): void => {
    if (!rawPath || workspacePaths.length >= VOICE_MAX_VOCABULARY_ITEMS) return
    const trimmed = rawPath.trim().replace(/^\.\//, "")
    if (!trimmed || seenPaths.has(trimmed)) return
    seenPaths.add(trimmed)
    workspacePaths.push(trimmed)
    const base = trimmed.split("/").pop() ?? ""
    if (base) {
      pushTerm(base)
      const stem = base.replace(/\.[a-z0-9]+$/i, "")
      if (stem.length >= 3) pushTerm(stem)
    }
  }

  for (const d of input.diffFiles ?? []) {
    pushPath(d.file)
  }
  for (const f of input.workspaceFiles ?? []) {
    pushPath(f)
  }
  for (const item of input.fsItems ?? []) {
    pushPath(item.path ?? item.name)
  }

  const recentMessages = (input.messages ?? []).slice(-12)
  for (let i = recentMessages.length - 1; i >= 0; i -= 1) {
    if (repoTerms.length >= VOICE_MAX_VOCABULARY_ITEMS) break
    const text = recentMessages[i]?.text ?? ""
    if (!text) continue
    for (const backtickMatch of text.matchAll(/`([^`\n]{2,48})`/g)) {
      const span = backtickMatch[1]?.trim() ?? ""
      if (span && !/\s/.test(span)) {
        if (span.includes("/") || /\.[a-z]{1,4}$/i.test(span)) {
          pushPath(span)
        } else {
          pushTerm(span)
        }
      }
    }
    for (const codeTok of text.matchAll(
      /\b(?:[a-z]+[A-Z][A-Za-z0-9]*|[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*|[a-z0-9]+_[a-z0-9_]+|[a-z0-9]+-[a-z0-9-]+)\b/g
    )) {
      pushTerm(codeTok[0])
      if (repoTerms.length >= VOICE_MAX_VOCABULARY_ITEMS) break
    }
  }

  const cappedTerms = repoTerms.slice(0, VOICE_MAX_VOCABULARY_ITEMS)
  const cappedPaths = workspacePaths.slice(0, VOICE_MAX_VOCABULARY_ITEMS)
  const vocabularyTsv = formatWorkspaceVocabularyTsv(cappedTerms, VOICE_MAX_VOCABULARY_ITEMS)

  return {
    repoTerms: cappedTerms,
    workspacePaths: cappedPaths,
    vocabularyTsv
  }
}

export function resolveDomComposerTextarea(
  textareaId: string = "pm-composer-input"
): ComposerTextareaTarget | null {
  if (typeof document === "undefined") return null
  const el = document.getElementById(textareaId)
  if (typeof HTMLTextAreaElement !== "undefined" && el instanceof HTMLTextAreaElement) {
    return el
  }
  if (el && "value" in el && "selectionStart" in el && "selectionEnd" in el) {
    return el as ComposerTextareaTarget
  }
  return null
}

/**
 * Uncontrolled `<textarea>` insertion (anti-`3470da0bd7` invariant):
 * delegates smart range calculation + TTL undo slot creation to `@openagentsinc/coalesce`,
 * mutates selection via `setRangeText(..., "end")`, updates auto-grow height,
 * and dispatches bubbling `input` so draft state syncs without fighting IME or resetting cursor.
 */
export function insertDictatedTextAtSelection(options: {
  readonly text: string
  readonly textarea?: ComposerTextareaTarget | null | undefined
  readonly fallbackDraft?: string | undefined
  readonly savedSelectionStart?: number | undefined
  readonly savedSelectionEnd?: number | undefined
  readonly nowMs?: number | undefined
}): VoiceUndoInsertionRecord | null {
  const nowMs = options.nowMs ?? Date.now()
  const ta = options.textarea !== undefined ? options.textarea : resolveDomComposerTextarea()

  if (ta) {
    const beforeValue = ta.value ?? ""
    const rawStart =
      typeof options.savedSelectionStart === "number"
        ? options.savedSelectionStart
        : typeof ta.selectionStart === "number"
          ? ta.selectionStart
          : beforeValue.length
    const rawEnd =
      typeof options.savedSelectionEnd === "number"
        ? options.savedSelectionEnd
        : typeof ta.selectionEnd === "number"
          ? ta.selectionEnd
          : rawStart

    const computed = computeZeratulSmartDictationInsertion({
      beforeValue,
      rawSelectionStart: rawStart,
      rawSelectionEnd: rawEnd,
      dictatedText: options.text,
      nowMs
    })
    if (!computed) return null
    const { record } = computed

    if (typeof ta.setRangeText === "function") {
      ta.setRangeText(record.insertedText, record.prevSelectionStart, record.prevSelectionEnd, "end")
    } else {
      ta.value = record.afterValue
      ta.selectionStart = record.insertEnd
      ta.selectionEnd = record.insertEnd
      ta.setSelectionRange?.(record.insertEnd, record.insertEnd)
    }

    const syncHeight = (): void => {
      if (!ta.style) return
      const basePx = computeComposerTextareaHeightPx(ta.value, 36, 132, 20)
      ta.style.height = "auto"
      const scrollPx = typeof ta.scrollHeight === "number" ? ta.scrollHeight : 0
      ta.style.height = `${Math.min(132, Math.max(basePx, scrollPx))}px`
    }
    syncHeight()
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => syncHeight())
    }
    if (typeof Event === "function" && typeof ta.dispatchEvent === "function") {
      ta.dispatchEvent(new Event("input", { bubbles: true }))
    }

    return {
      ...record,
      afterValue: ta.value
    }
  }

  // Headless TestHost fallback when `document` is absent
  const beforeValue = options.fallbackDraft ?? ""
  const computed = computeZeratulSmartDictationInsertion({
    beforeValue,
    rawSelectionStart: options.savedSelectionStart,
    rawSelectionEnd: options.savedSelectionEnd,
    dictatedText: options.text,
    nowMs
  })
  return computed ? computed.record : null
}

export function restoreUndoInsertionRecord(
  record: VoiceUndoInsertionRecord,
  textarea?: ComposerTextareaTarget | null | undefined
): { readonly restoredValue: string; readonly selectionStart: number; readonly selectionEnd: number } {
  const ta = textarea !== undefined ? textarea : resolveDomComposerTextarea()
  const resolved = resolveZeratulDictationUndoTarget(
    record,
    ta ? ta.value : record.afterValue,
    record.createdAtMs
  ) ?? {
    restoredValue: record.beforeValue,
    selectionStart: record.prevSelectionStart,
    selectionEnd: record.prevSelectionEnd
  }
  if (ta) {
    ta.value = resolved.restoredValue
    ta.selectionStart = resolved.selectionStart
    ta.selectionEnd = resolved.selectionEnd
    let ignoredSelectionErr = 0
    try {
      ta.setSelectionRange?.(resolved.selectionStart, resolved.selectionEnd)
    } catch {
      ignoredSelectionErr += 1
    }
    void ignoredSelectionErr
    if (ta.style) {
      ta.style.height = `${computeComposerTextareaHeightPx(resolved.restoredValue, 36, 132, 20)}px`
    }
    if (typeof Event === "function" && typeof ta.dispatchEvent === "function") {
      ta.dispatchEvent(new Event("input", { bubbles: true }))
    }
  }
  return resolved
}

export class VoiceDictationController {
  private settings: PersistedVoiceSettings = loadPersistedVoiceSettings()
  private dictationState: MobileVoiceDictationState = "idle"
  private dictationMode: MobileVoiceDictationMode = "hold"
  private currentEpoch = 0
  private cancelledEpoch = 0
  private pointerHeld = false
  private pressStartMs = 0
  private pressStartX = 0
  private listeningStartedMs = 0
  private elapsedMs = 0
  private barsQ8: ReadonlyArray<number> = ZERO_WAVEFORM_BARS_Q8
  private partialText = ""
  private savedPrePressValue = ""
  private savedSelectionStart: number | undefined
  private savedSelectionEnd: number | undefined
  private pendingHoldReleaseMs: number | undefined
  private suppressSyntheticClickUntilMs = 0
  private undoRecord: VoiceUndoInsertionRecord | undefined
  private transientPill: VoiceTransientPill | undefined
  private voiceStatus: MobileVoiceStatus | undefined
  private preparingModelId: string | undefined
  private prepareProgressPct: number | undefined
  private readonly now: () => number
  readonly learner = new DictationCorrectionLearner()
  readonly remoteRouter = new VoiceRemoteAsrRouter()
  readonly voiceCall = new ZeratulVoiceCallController()

  constructor(options?: { readonly now?: (() => number) | undefined }) {
    this.now = options?.now ?? (() => Date.now())
  }

  hydrateFromStorage(): VoiceDictationViewSnapshot {
    this.settings = loadPersistedVoiceSettings()
    return this.getSnapshot()
  }

  resetForTests(): void {
    this.settings = loadPersistedVoiceSettings()
    this.dictationState = "idle"
    this.dictationMode = "hold"
    this.currentEpoch = 0
    this.cancelledEpoch = 0
    this.pointerHeld = false
    this.pressStartMs = 0
    this.pressStartX = 0
    this.listeningStartedMs = 0
    this.elapsedMs = 0
    this.barsQ8 = ZERO_WAVEFORM_BARS_Q8
    this.partialText = ""
    this.savedPrePressValue = ""
    this.savedSelectionStart = undefined
    this.savedSelectionEnd = undefined
    this.pendingHoldReleaseMs = undefined
    this.suppressSyntheticClickUntilMs = 0
    this.undoRecord = undefined
    this.transientPill = undefined
    this.preparingModelId = undefined
    this.prepareProgressPct = undefined
    this.learner.eraseAll()
    this.remoteRouter.configure({ useForDictation: false, routeKind: "on_device", pairedHostOrigin: "" })
    this.voiceCall.endCall(this.now())
  }

  isActive(): boolean {
    return (
      this.dictationState === "opening" ||
      this.dictationState === "listening" ||
      this.dictationState === "transcribing"
    )
  }

  getSettings(): PersistedVoiceSettings {
    return this.settings
  }

  updateSettings(patch: Partial<PersistedVoiceSettings>): PersistedVoiceSettings {
    this.settings = {
      ...this.settings,
      ...patch
    }
    savePersistedVoiceSettings(this.settings)
    return this.settings
  }

  syncVoiceStatus(status: MobileVoiceStatus | undefined): void {
    if (!status) return
    this.voiceStatus = status
    if (this.preparingModelId) {
      const matched = status.models.find((m) => m.modelId === this.preparingModelId)
      if (matched?.state === "ready" || matched?.state === "error" || matched?.state === "not_downloaded") {
        this.preparingModelId = undefined
        this.prepareProgressPct = undefined
      }
    }
  }

  markPreparingModel(modelId: string | undefined): void {
    this.preparingModelId = modelId
    this.prepareProgressPct = modelId ? 0 : undefined
  }

  private captureTextareaSelection(
    fallbackDraft: string,
    textarea?: ComposerTextareaTarget | null | undefined
  ): void {
    const ta = textarea !== undefined ? textarea : resolveDomComposerTextarea()
    if (ta) {
      this.savedPrePressValue = ta.value ?? ""
      this.savedSelectionStart =
        typeof ta.selectionStart === "number" ? ta.selectionStart : this.savedPrePressValue.length
      this.savedSelectionEnd =
        typeof ta.selectionEnd === "number" ? ta.selectionEnd : this.savedSelectionStart
    } else {
      this.savedPrePressValue = fallbackDraft
      this.savedSelectionStart = fallbackDraft.length
      this.savedSelectionEnd = fallbackDraft.length
    }
  }

  beginPress(options?: {
    readonly clientX?: number | undefined
    readonly nowMs?: number | undefined
    readonly fallbackDraft?: string | undefined
    readonly textarea?: ComposerTextareaTarget | null | undefined
  }): { readonly epoch: number; readonly effectiveModelId: string; readonly settings: PersistedVoiceSettings } {
    const nowMs = options?.nowMs ?? this.now()
    this.captureTextareaSelection(options?.fallbackDraft ?? "", options?.textarea)
    const epoch = ++this.currentEpoch
    this.pointerHeld = true
    this.pressStartMs = nowMs
    this.pressStartX = options?.clientX ?? 0
    this.listeningStartedMs = nowMs
    this.elapsedMs = 0
    this.dictationMode = "hold"
    this.dictationState = "opening"
    this.barsQ8 = ZERO_WAVEFORM_BARS_Q8
    this.partialText = ""
    this.pendingHoldReleaseMs = undefined
    this.undoRecord = undefined
    this.transientPill = undefined
    this.suppressSyntheticClickUntilMs = nowMs + 1_000
    return {
      epoch,
      effectiveModelId:
        this.settings.modelId === VOICE_MODEL_AUTO_ID && !this.voiceStatus
          ? VOICE_MODEL_AUTO_ID
          : resolveEffectiveVoiceModelId(this.settings.modelId, this.voiceStatus),
      settings: this.settings
    }
  }

  beginTap(options?: {
    readonly nowMs?: number | undefined
    readonly fallbackDraft?: string | undefined
    readonly textarea?: ComposerTextareaTarget | null | undefined
  }): { readonly epoch: number; readonly effectiveModelId: string; readonly settings: PersistedVoiceSettings } {
    const nowMs = options?.nowMs ?? this.now()
    this.captureTextareaSelection(options?.fallbackDraft ?? "", options?.textarea)
    const epoch = ++this.currentEpoch
    this.pointerHeld = false
    this.pressStartMs = nowMs
    this.pressStartX = 0
    this.listeningStartedMs = nowMs
    this.elapsedMs = 0
    this.dictationMode = "tap"
    this.dictationState = "opening"
    this.barsQ8 = ZERO_WAVEFORM_BARS_Q8
    this.partialText = ""
    this.pendingHoldReleaseMs = undefined
    this.undoRecord = undefined
    this.transientPill = undefined
    return {
      epoch,
      effectiveModelId:
        this.settings.modelId === VOICE_MODEL_AUTO_ID && !this.voiceStatus
          ? VOICE_MODEL_AUTO_ID
          : resolveEffectiveVoiceModelId(this.settings.modelId, this.voiceStatus),
      settings: this.settings
    }
  }

  shouldHandleClickAsTapStart(nowMs?: number): boolean {
    const ts = nowMs ?? this.now()
    if (this.isActive()) return false
    if (ts <= this.suppressSyntheticClickUntilMs) return false
    return true
  }

  movePress(options: { readonly clientX: number; readonly nowMs?: number | undefined }): number | null {
    if (!this.pointerHeld || (this.dictationState !== "opening" && this.dictationState !== "listening")) {
      return null
    }
    const deltaLeftPx = this.pressStartX - options.clientX
    if (deltaLeftPx > VOICE_SLIDE_CANCEL_PX) {
      return this.cancel("slide_cancel", options.nowMs)
    }
    return null
  }

  endPress(options?: { readonly nowMs?: number | undefined }):
    | { readonly kind: "noop" }
    | { readonly kind: "latched_tap"; readonly epoch: number; readonly heldMs: number }
    | {
        readonly kind: "finish_hold"
        readonly epoch: number
        readonly heldMs: number
        readonly style: MobileVoiceStyle
        readonly queuedUntilOpen?: boolean | undefined
      } {
    if (!this.pointerHeld || (this.dictationState !== "opening" && this.dictationState !== "listening")) {
      return { kind: "noop" }
    }
    const nowMs = options?.nowMs ?? this.now()
    const heldMs = Math.max(0, nowMs - this.pressStartMs)
    this.pointerHeld = false
    this.suppressSyntheticClickUntilMs = nowMs + 450

    const classification = classifyVoiceReleaseGesture(heldMs)
    if (classification === "tap") {
      this.dictationMode = "tap"
      if (this.dictationState === "opening") {
        this.pendingHoldReleaseMs = undefined
      }
      return { kind: "latched_tap", epoch: this.currentEpoch, heldMs }
    }

    if (this.dictationState === "opening") {
      this.pendingHoldReleaseMs = heldMs
      this.dictationState = "transcribing"
      return {
        kind: "finish_hold",
        epoch: this.currentEpoch,
        heldMs,
        style: this.settings.style,
        queuedUntilOpen: true
      }
    }

    this.dictationState = "transcribing"
    return {
      kind: "finish_hold",
      epoch: this.currentEpoch,
      heldMs,
      style: this.settings.style,
      queuedUntilOpen: false
    }
  }

  confirmDictationStarted(params: {
    readonly epoch: number
    readonly dictationMode?: MobileVoiceDictationMode | undefined
    readonly voiceStatus?: MobileVoiceStatus | undefined
    readonly error?: string | undefined
  }):
    | { readonly action: "stale" }
    | { readonly action: "error"; readonly message: string }
    | { readonly action: "listening" }
    | { readonly action: "finish_pending_hold"; readonly epoch: number; readonly heldMs: number; readonly style: MobileVoiceStyle } {
    if (params.voiceStatus) {
      this.syncVoiceStatus(params.voiceStatus)
    }
    if (!isVoiceEpochAdmitted(params.epoch, this.currentEpoch, this.cancelledEpoch)) {
      return { action: "stale" }
    }
    if (params.error) {
      this.dictationState = "idle"
      this.pointerHeld = false
      return { action: "error", message: params.error }
    }
    if (this.pendingHoldReleaseMs !== undefined) {
      const heldMs = this.pendingHoldReleaseMs
      this.pendingHoldReleaseMs = undefined
      this.dictationState = "transcribing"
      return {
        action: "finish_pending_hold",
        epoch: this.currentEpoch,
        heldMs,
        style: this.settings.style
      }
    }
    if (this.dictationMode !== "tap" && params.dictationMode) {
      this.dictationMode = params.dictationMode
    }
    if (this.dictationState === "opening") {
      this.dictationState = "listening"
    }
    return { action: "listening" }
  }

  requestFinish(nowMs?: number): {
    readonly epoch: number
    readonly heldMs: number
    readonly style: MobileVoiceStyle
    readonly queuedUntilOpen?: boolean | undefined
  } | null {
    if (this.dictationState !== "listening" && this.dictationState !== "opening") {
      return null
    }
    const ts = nowMs ?? this.now()
    const wasOpening = this.dictationState === "opening"
    this.pointerHeld = false
    this.dictationState = "transcribing"
    const heldMs = Math.max(VOICE_HOLD_THRESHOLD_MS, ts - this.pressStartMs)
    if (wasOpening) {
      this.pendingHoldReleaseMs = heldMs
    }
    return {
      epoch: this.currentEpoch,
      heldMs,
      style: this.settings.style,
      queuedUntilOpen: wasOpening
    }
  }

  cancel(_reason: string = "user_cancel", nowMs?: number): number {
    const ts = nowMs ?? this.now()
    const targetEpoch = this.currentEpoch
    this.cancelledEpoch = Math.max(this.cancelledEpoch, targetEpoch)
    this.currentEpoch = Math.max(this.currentEpoch, this.cancelledEpoch) + 1
    this.pointerHeld = false
    this.pendingHoldReleaseMs = undefined
    this.dictationState = "idle"
    this.dictationMode = "hold"
    this.elapsedMs = 0
    this.barsQ8 = ZERO_WAVEFORM_BARS_Q8
    this.partialText = ""
    this.suppressSyntheticClickUntilMs = ts + 450
    return targetEpoch
  }

  handleVoiceBridgeEvent(ev: MobileVoiceDuplexEvent, nowMs?: number): {
    readonly spontaneousResult?: MobileVoiceDictationResult | undefined
  } {
    const ts = nowMs ?? this.now()
    if (ev.kind === "model_progress" && ev.modelId) {
      this.preparingModelId = ev.modelId
      if (typeof ev.totalBytes === "number" && ev.totalBytes > 0 && typeof ev.downloadedBytes === "number") {
        this.prepareProgressPct = Math.min(100, Math.round((ev.downloadedBytes / ev.totalBytes) * 100))
      }
      if (ev.sha256Verified) {
        this.preparingModelId = undefined
        this.prepareProgressPct = undefined
      }
      return {}
    }

    if (typeof ev.epoch === "number" && !isVoiceEpochAdmitted(ev.epoch, this.currentEpoch, this.cancelledEpoch)) {
      return {}
    }

    if (ev.kind === "dictation_state") {
      if (ev.dictationMode) this.dictationMode = ev.dictationMode
      if (typeof ev.elapsedMs === "number") this.elapsedMs = ev.elapsedMs
      if (ev.barsQ8 && ev.barsQ8.length === 16) this.barsQ8 = [...ev.barsQ8]
      if (ev.state === "listening" && this.dictationState === "opening") {
        this.dictationState = "listening"
      } else if (ev.state === "transcribing" && this.isActive()) {
        this.dictationState = "transcribing"
      } else if (ev.state === "idle") {
        this.dictationState = "idle"
        this.pointerHeld = false
      }
      return {}
    }

    if (ev.kind === "dictation_partial") {
      if (ev.barsQ8 && ev.barsQ8.length === 16) this.barsQ8 = [...ev.barsQ8]
      if (typeof ev.elapsedMs === "number") {
        this.elapsedMs = ev.elapsedMs
      } else if (this.listeningStartedMs > 0) {
        this.elapsedMs = Math.max(0, ts - this.listeningStartedMs)
      }
      const parts = [ev.stable?.trim() ?? "", ev.tentative?.trim() ?? ""].filter((p) => p.length > 0)
      this.partialText = parts.join(" ")
      return {}
    }

    if (ev.kind === "dictation_result" && typeof ev.epoch === "number") {
      // Only treat as spontaneous when native auto-capped at 60s while still listening
      if (this.dictationState === "listening" && ev.cappedAt60s === true) {
        return {
          spontaneousResult: {
            epoch: ev.epoch,
            rawText: ev.rawText ?? ev.text ?? "",
            cleanedText: ev.text ?? "",
            text: ev.text ?? "",
            style: this.settings.style,
            durationMs: ev.durationMs ?? VOICE_MAX_UTTERANCE_MS,
            decodeMs: ev.decodeMs ?? 0,
            modelId: ev.modelId ?? resolveEffectiveVoiceModelId(this.settings.modelId, this.voiceStatus),
            backend: ev.backend ?? "native",
            ...(ev.silentSkipped ? { silentSkipped: true } : {}),
            cappedAt60s: true
          }
        }
      }
    }

    return {}
  }

  applyDictationResult(options: {
    readonly result?: MobileVoiceDictationResult | undefined
    readonly tapLatched?: boolean | undefined
    readonly error?: string | undefined
    readonly textarea?: ComposerTextareaTarget | null | undefined
    readonly fallbackDraft?: string | undefined
    readonly nowMs?: number | undefined
  }): {
    readonly accepted: boolean
    readonly insertedText: string
    readonly nextDraft?: string | undefined
    readonly shouldAutoSend: boolean
    readonly silentSkipped: boolean
    readonly cappedAt60s: boolean
    readonly error?: string | undefined
  } {
    const nowMs = options.nowMs ?? this.now()

    if (options.tapLatched) {
      if (this.dictationState === "transcribing" || this.dictationState === "opening") {
        this.dictationState = "listening"
      }
      this.dictationMode = "tap"
      return {
        accepted: false,
        insertedText: "",
        shouldAutoSend: false,
        silentSkipped: false,
        cappedAt60s: false
      }
    }

    if (options.error) {
      this.dictationState = "idle"
      this.pointerHeld = false
      this.barsQ8 = ZERO_WAVEFORM_BARS_Q8
      this.partialText = ""
      return {
        accepted: false,
        insertedText: "",
        shouldAutoSend: false,
        silentSkipped: false,
        cappedAt60s: false,
        error: options.error
      }
    }

    const res = options.result
    if (!res) {
      this.dictationState = "idle"
      this.pointerHeld = false
      return {
        accepted: false,
        insertedText: "",
        shouldAutoSend: false,
        silentSkipped: false,
        cappedAt60s: false
      }
    }

    // Strict #authority monotonic epoch fence: stale or cancelled completions NEVER mutate draft!
    if (res.cancelled === true || !isVoiceEpochAdmitted(res.epoch, this.currentEpoch, this.cancelledEpoch)) {
      return {
        accepted: false,
        insertedText: "",
        shouldAutoSend: false,
        silentSkipped: false,
        cappedAt60s: false
      }
    }

    // Advance epoch on accepted completion so duplicate deliveries of the same epoch are idempotent no-ops
    this.cancelledEpoch = Math.max(this.cancelledEpoch, res.epoch)
    this.dictationState = "idle"
    this.pointerHeld = false
    this.elapsedMs = 0
    this.barsQ8 = ZERO_WAVEFORM_BARS_Q8
    this.partialText = ""

    const cappedAt60s = res.cappedAt60s === true
    if (res.silentSkipped === true || res.text.trim().length === 0) {
      this.transientPill = {
        kind: cappedAt60s ? "capped_1m" : "no_speech",
        text: cappedAt60s ? "Stopped at 1m" : "No speech heard",
        expiresAtMs: nowMs + VOICE_STATUS_PILL_TTL_MS
      }
      return {
        accepted: true,
        insertedText: "",
        shouldAutoSend: false,
        silentSkipped: true,
        cappedAt60s
      }
    }

    const ta = options.textarea !== undefined ? options.textarea : resolveDomComposerTextarea()
    const currentVal = ta ? ta.value : (options.fallbackDraft ?? "")
    const selectionUnchanged = currentVal === this.savedPrePressValue

    const routed = this.remoteRouter.transcribeUtterance({
      epoch: res.epoch,
      onDeviceTranscript: res.text
    })
    if (!routed.ok) {
      return {
        accepted: false,
        insertedText: "",
        shouldAutoSend: false,
        silentSkipped: false,
        cappedAt60s,
        error: routed.error ?? "Remote voice transcription failed"
      }
    }

    const split =
      this.settings.style === "verbatim"
        ? { matched: false, text: routed.text, instruction: "" }
        : splitVoiceRewriteThis(routed.text)
    const effectiveText =
      split.matched && split.text.length > 0 && split.instruction.length > 0
        ? `Rewrite the following text (${split.instruction}):\n\n${split.text}`
        : routed.text

    const record = insertDictatedTextAtSelection({
      text: effectiveText,
      textarea: ta,
      fallbackDraft: options.fallbackDraft,
      savedSelectionStart: selectionUnchanged ? this.savedSelectionStart : undefined,
      savedSelectionEnd: selectionUnchanged ? this.savedSelectionEnd : undefined,
      nowMs
    })
    if (record) {
      this.learner.noteDictationInserted({
        text: record.insertedText,
        nowMs,
        isSensitiveField: false
      })
    }

    if (cappedAt60s) {
      this.transientPill = {
        kind: "capped_1m",
        text: "Stopped at 1m",
        expiresAtMs: nowMs + VOICE_STATUS_PILL_TTL_MS
      }
    } else {
      this.transientPill = undefined
    }

    const shouldAutoSend = this.settings.sendOnRelease === true && Boolean(record)
    this.undoRecord = shouldAutoSend ? undefined : (record ?? undefined)

    return {
      accepted: true,
      insertedText: record?.insertedText ?? "",
      nextDraft: record?.afterValue,
      shouldAutoSend,
      silentSkipped: false,
      cappedAt60s
    }
  }

  getExpectedPostInsertDraft(): string | undefined {
    return this.undoRecord?.afterValue
  }

  invalidateUndoOnManualEdit(): void {
    this.undoRecord = undefined
  }

  observeSubmittedComposerDraft(
    submittedText: string,
    extraWorkspaceTerms: ReadonlyArray<string> = [],
    nowMs?: number
  ): { readonly promotedCount: number; readonly vocabularyTsv: string } {
    const prevCount = this.learner.promotedCount()
    this.learner.observeComposerSubmitDiff({
      submittedText,
      nowMs: nowMs ?? this.now(),
      isSensitiveField: false
    })
    const nextCount = this.learner.promotedCount()
    return {
      promotedCount: Math.max(0, nextCount - prevCount),
      vocabularyTsv: this.learner.exportVocabularyTsv(extraWorkspaceTerms)
    }
  }

  eraseLearnedVocabulary(): void {
    this.learner.eraseAll()
  }

  recoverRemoteDictationOnDevice(options?: {
    readonly textarea?: ComposerTextareaTarget | null | undefined
    readonly fallbackDraft?: string | undefined
    readonly nowMs?: number | undefined
  }): { readonly ok: boolean; readonly nextDraft?: string | undefined; readonly insertedText: string } {
    const rec = this.remoteRouter.recoverTranscribeOnDevice()
    if (!rec.ok || !rec.text.trim()) {
      return { ok: false, insertedText: "" }
    }
    const nowMs = options?.nowMs ?? this.now()
    const record = insertDictatedTextAtSelection({
      text: rec.text,
      textarea: options?.textarea,
      fallbackDraft: options?.fallbackDraft,
      nowMs
    })
    if (record) {
      this.learner.noteDictationInserted({ text: record.insertedText, nowMs })
    }
    return {
      ok: Boolean(record),
      insertedText: record?.insertedText ?? "",
      nextDraft: record?.afterValue
    }
  }

  undoLastInsertion(
    textarea?: ComposerTextareaTarget | null | undefined,
    nowMs?: number
  ): { readonly restoredValue: string; readonly selectionStart: number; readonly selectionEnd: number } | null {
    const ts = nowMs ?? this.now()
    if (!this.undoRecord || ts > this.undoRecord.expiresAtMs) {
      this.undoRecord = undefined
      return null
    }
    const rec = this.undoRecord
    this.undoRecord = undefined
    return restoreUndoInsertionRecord(rec, textarea)
  }

  tickTimers(nowMs?: number): boolean {
    const ts = nowMs ?? this.now()
    let changed = false

    if (this.dictationState === "listening" && this.listeningStartedMs > 0) {
      const nextElapsed = Math.min(VOICE_MAX_UTTERANCE_MS, Math.max(0, ts - this.listeningStartedMs))
      if (Math.floor(nextElapsed / 1_000) !== Math.floor(this.elapsedMs / 1_000)) {
        changed = true
      }
      this.elapsedMs = nextElapsed
    }

    if (this.undoRecord && ts > this.undoRecord.expiresAtMs) {
      this.undoRecord = undefined
      changed = true
    }

    if (this.transientPill && ts > this.transientPill.expiresAtMs) {
      this.transientPill = undefined
      changed = true
    }

    return changed
  }

  getSnapshot(nowMs?: number): VoiceDictationViewSnapshot {
    const ts = nowMs ?? this.now()
    const canUndo = this.undoRecord !== undefined && ts <= this.undoRecord.expiresAtMs
    const activePill =
      this.transientPill && ts <= this.transientPill.expiresAtMs ? this.transientPill : undefined
    const remoteSnap = this.remoteRouter.snapshot()
    const downgradeRec =
      (this.voiceStatus as { readonly modelChoiceDowngradeRecommended?: boolean } | undefined)
        ?.modelChoiceDowngradeRecommended === true
    return {
      dictationState: this.dictationState,
      dictationMode: this.dictationMode,
      epoch: this.currentEpoch,
      cancelledEpoch: this.cancelledEpoch,
      pointerHeld: this.pointerHeld,
      elapsedMs: this.elapsedMs,
      barsQ8: this.barsQ8,
      partialText: this.partialText,
      canUndo,
      ...(activePill ? { transientPill: activePill } : {}),
      settings: this.settings,
      ...(this.voiceStatus ? { voiceStatus: this.voiceStatus } : {}),
      ...(this.preparingModelId ? { preparingModelId: this.preparingModelId } : {}),
      ...(this.prepareProgressPct !== undefined
        ? { prepareProgressPct: this.prepareProgressPct }
        : {}),
      ...(downgradeRec ? { modelChoiceDowngradeRecommended: true } : {}),
      ...(remoteSnap.errorBanner ? { remoteErrorBanner: remoteSnap.errorBanner } : {}),
      ...(remoteSnap.canRecoverOnDevice ? { canRecoverRemoteOnDevice: true } : {}),
      learnedTermCount: this.learner.promotedCount()
    }
  }
}
