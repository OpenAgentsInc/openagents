import { evaluateEchoBargeInQ15 } from "./voiceAndMcpSheet.ts"
import { VOICE_MODEL_NEMOTRON_STREAMING_ID } from "./voiceModelStore.ts"

export const VOICE_CALL_LONG_PRESS_MIN_MS = 650
export const VOICE_CALL_BARGE_MAX_CUTOFF_MS = 250
export const VOICE_CALL_LIVE_ACTIVITY_THROTTLE_MS = 1_500
export const VOICE_CALL_SPEC_MIN_QUIET_MS = 320
export const VOICE_CALL_SPEC_FORCE_QUIET_MS = 480
export const VOICE_CALL_SPEC_MIN_WORDS = 4
export const VOICE_CALL_NEMOTRON_CHUNK_SAMPLES_16K = 2_560 // 160 ms @ 16 kHz
export const VOICE_CALL_NEMOTRON_MAX_CHUNK_MS = 45
export const VOICE_CALL_NEMOTRON_MIN_HEADROOM_BYTES = 1_200_000_000

export const OPENAGENTS_REALTIME_WSS_URL = "wss://openagents.com/api/v1/realtime" as const
export const OPENAGENTS_STAGING_REALTIME_WSS_URL =
  "wss://staging.openagents.com/api/v1/realtime" as const

export type ZeratulVoiceCallPhase = "closed" | "listening" | "thinking" | "speaking"
export type ZeratulVoiceOrbState = "idle" | "listening" | "thinking" | "speaking"

export type SpeculativePrefillAction =
  | "wait"
  | "start_spec"
  | "hold_spec"
  | "cancel_restart"
  | "commit_hit"
  | "final_start"

export interface SpeculativePrefillDecision {
  readonly action: SpeculativePrefillAction
  readonly allowSideEffectTools: boolean
  readonly wastedWords: number
}

function isSafeAsciiUrl(s: string): boolean {
  if (s.length <= 0 || s.length > 512) return false
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i)
    if (c <= 32 || c >= 127 || s[i] === "\\" || s[i] === "@") return false
  }
  return !s.includes("..")
}

export function admitVoiceCallLongPressMs(heldMs: number): boolean {
  return heldMs >= VOICE_CALL_LONG_PRESS_MIN_MS && heldMs <= 60_000
}

const FORBIDDEN_REALTIME_CLOUD_DOMAINS = [
  "googleapis.com",
  "openai.com",
  "deepgram.com",
  "elevenlabs.io",
  "anthropic.com"
] as const

function isForbiddenRealtimeCloudHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase()
  for (const dom of FORBIDDEN_REALTIME_CLOUD_DOMAINS) {
    if (host === dom || host.endsWith(`.${dom}`)) return true
  }
  return host.length >= 10 && host.startsWith("vertexai.")
}

export function admitRealtimeVoiceGatewayUrl(
  url: string,
  pairedHostOrigin: string = ""
): boolean {
  if (!isSafeAsciiUrl(url)) return false
  if (
    url === OPENAGENTS_REALTIME_WSS_URL ||
    url === OPENAGENTS_STAGING_REALTIME_WSS_URL ||
    url === "https://openagents.com/api/v1/realtime" ||
    url === "https://staging.openagents.com/api/v1/realtime"
  ) {
    return true
  }
  if (!isSafeAsciiUrl(pairedHostOrigin)) return false
  const origin = pairedHostOrigin.endsWith("/")
    ? pairedHostOrigin.slice(0, -1)
    : pairedHostOrigin
  if (origin.length < 9 || origin.length > 256) return false
  let schemeLen = 0
  if (origin.startsWith("wss://")) schemeLen = 6
  else if (origin.startsWith("ws://")) schemeLen = 5
  else if (origin.startsWith("https://")) schemeLen = 8
  else if (origin.startsWith("http://")) schemeLen = 7
  else return false
  if (origin.length <= schemeLen) return false
  const hostAuthority = origin.slice(schemeLen)
  if (
    hostAuthority.includes("/") ||
    hostAuthority.includes("?") ||
    hostAuthority.includes("#")
  ) {
    return false
  }
  let host = hostAuthority
  if (hostAuthority.startsWith("[")) {
    const closeIdx = hostAuthority.indexOf("]")
    if (closeIdx <= 1) return false
    host = hostAuthority.slice(0, closeIdx + 1)
  } else {
    const colonIdx = hostAuthority.indexOf(":")
    host = colonIdx >= 0 ? hostAuthority.slice(0, colonIdx) : hostAuthority
  }
  if (host.length === 0 || isForbiddenRealtimeCloudHost(host)) {
    return false
  }
  if (!url.startsWith(origin)) return false
  const tail = url.slice(origin.length)
  return tail === "/api/voice/realtime" || tail === "/api/voice/tts"
}

/**
 *Exact mirror of `#authority` `vcp_speculative_prefill_decide` (`voice-call-policy.coax`,
 * backed by `@psionic/voice-steer.coax` `vs_turn_p` / `vs_start_act` and `vp-pipeline-v1`).
 */
export function decideSpeculativePrefill(options: {
  readonly quietMs: number
  readonly partialWords: number
  readonly completeSyntax: boolean
  readonly fallingPitch: boolean
  readonly alreadySpecWords: number
  readonly turnEnded: boolean
}): SpeculativePrefillDecision {
  const {
    quietMs,
    partialWords,
    completeSyntax,
    fallingPitch,
    alreadySpecWords,
    turnEnded
  } = options
  if (
    partialWords < 0 ||
    partialWords > 256 ||
    alreadySpecWords < 0 ||
    alreadySpecWords > 256 ||
    quietMs < 0
  ) {
    return { action: "wait", allowSideEffectTools: false, wastedWords: 0 }
  }

  if (turnEnded) {
    if (partialWords === 0) {
      return { action: "wait", allowSideEffectTools: false, wastedWords: alreadySpecWords }
    }
    if (alreadySpecWords > 0 && alreadySpecWords === partialWords) {
      return { action: "commit_hit", allowSideEffectTools: true, wastedWords: 0 }
    }
    return {
      action: "final_start",
      allowSideEffectTools: true,
      wastedWords: alreadySpecWords
    }
  }

  if (alreadySpecWords > 0) {
    if (partialWords !== alreadySpecWords) {
      return {
        action: "cancel_restart",
        allowSideEffectTools: false,
        wastedWords: alreadySpecWords
      }
    }
    return { action: "hold_spec", allowSideEffectTools: false, wastedWords: 0 }
  }

  if (partialWords < VOICE_CALL_SPEC_MIN_WORDS || quietMs < VOICE_CALL_SPEC_MIN_QUIET_MS) {
    return { action: "wait", allowSideEffectTools: false, wastedWords: 0 }
  }

  // Exact posterior from @psionic/voice-steer.coax (`vs_turn_p` + `vs_start_act` > 0.5 / 0.62)
  const turnP =
    completeSyntax && fallingPitch
      ? 7_200_000 / 7_380_000
      : completeSyntax
        ? 1_800_000 / 2_220_000
        : fallingPitch
          ? 800_000 / 1_820_000
          : 200_000 / 2_580_000
  const vsEarlyStartAdmitted = turnP > 0.5 / 0.62
  if (vsEarlyStartAdmitted || quietMs >= VOICE_CALL_SPEC_FORCE_QUIET_MS) {
    return { action: "start_spec", allowSideEffectTools: false, wastedWords: 0 }
  }
  return { action: "wait", allowSideEffectTools: false, wastedWords: 0 }
}

export function admitNemotronChunkBudget(options: {
  readonly chunkSamples16k: number
  readonly decodeMs: number
  readonly availHeadroomBytes: number
}): boolean {
  return (
    options.chunkSamples16k === VOICE_CALL_NEMOTRON_CHUNK_SAMPLES_16K &&
    options.decodeMs >= 0 &&
    options.decodeMs < VOICE_CALL_NEMOTRON_MAX_CHUNK_MS &&
    options.availHeadroomBytes >= VOICE_CALL_NEMOTRON_MIN_HEADROOM_BYTES
  )
}

export interface GpuVoiceOrbSurfaceConfig {
  readonly scene: "voice_orb" | "none"
  readonly orbState: ZeratulVoiceOrbState
  readonly rmsQ15: number
  readonly targetHz: 0 | 120
  readonly paused: boolean
  readonly pureOledGround: "#000000"
}

export interface PendingVisualConsentCard {
  readonly requestId: string
  readonly kind: "camera" | "screen"
  readonly callEpoch: number
  readonly heading: "Share camera once?" | "Share screen once?"
  readonly confirmLabel: "Share once"
  readonly declineLabel: "Decline"
}

export interface ZeratulVoiceCallSnapshot {
  readonly open: boolean
  readonly callEpoch: number
  readonly turnEpoch: number
  readonly permissionMode: "bypassPermissions"
  readonly phase: ZeratulVoiceCallPhase
  readonly phaseLabel: "Listening" | "Thinking" | "Speaking" | "Muted" | ""
  readonly muted: boolean
  readonly reducedMotion: boolean
  readonly appInBackground: boolean
  readonly gpuSurface: GpuVoiceOrbSurfaceConfig
  readonly controls: readonly ["Mute" | "Unmute", "Camera · Screen", "End"]
  readonly userCaption: string
  readonly zeratulCaption: string
  readonly streamingPackId: string
  readonly activeGatewayUrl: string
  readonly speculativeActive: boolean
  readonly speculativeWords: number
  readonly speculativeHits: number
  readonly speculativeCancels: number
  readonly wastedWords: number
  readonly allowSideEffectTools: boolean
  readonly bargeInCount: number
  readonly lastBargeCutoffMs?: number | undefined
  readonly pendingVisualConsent?: PendingVisualConsentCard | undefined
  readonly visualCapturesExecuted: number
  readonly liveActivityEmissions: number
  readonly liveActivityThrottledDrops: number
}

function countChromeWords(strings: ReadonlyArray<string>): number {
  let total = 0
  for (const s of strings) {
    const words = s
      .trim()
      .split(/\s+/)
      .filter((w) => w.length > 0 && /[A-Za-z0-9]/.test(w))
    total += words.length
  }
  return total
}

/**
 * Pure-OLED `#000000` `120 Hz` Zeratul Full-Screen Voice Call Controller (`#15076`):
 * - Scoped strictly to Zeratul Mode (`psionic/zeratul`, `bypassPermissions` default).
 * - Drives `CoalesceGpuCompositor` (`voice_orb` @ `120 Hz`, `0%` GPU when closed/backgrounded).
 * - Enforces `< 250 ms` hardware-AEC `pmc_echo_barge_in_admit` speaker cutoff + stale-epoch drop.
 * - Runs `#authority` `vp-pipeline-v1` / `vs-steer-v1` speculative quiet-partial prefill (`0`
 *   side-effecting tools before EOT).
 * - Enforces explicit one-shot `Share once / Decline` visual consent (`0` silent capture) and
 *   `1.5 s` Live Activity / Foreground Service throttle.
 */
export class ZeratulVoiceCallController {
  private open = false
  private callEpoch = 0
  private turnEpoch = 0
  private phase: ZeratulVoiceCallPhase = "closed"
  private muted = false
  private reducedMotion = false
  private appInBackground = false
  private rmsQ15 = 0
  private userCaption = ""
  private zeratulCaption = ""
  private streamingPackId: string = VOICE_MODEL_NEMOTRON_STREAMING_ID
  private activeGatewayUrl: string = OPENAGENTS_REALTIME_WSS_URL
  private pairedHostOrigin = ""

  private speculativeWords = 0
  private speculativeHits = 0
  private speculativeCancels = 0
  private wastedWords = 0
  private allowSideEffectTools = false

  private speakerRefRmsQ15 = 0
  private bargeInCount = 0
  private lastBargeCutoffMs: number | undefined

  private pendingVisualConsent: PendingVisualConsentCard | undefined
  private approvedVisualToken:
    | { readonly requestId: string; readonly callEpoch: number; consumed: boolean }
    | undefined
  private visualCapturesExecuted = 0

  private lastLiveActivityEmitMs = -1
  private lastLiveActivityPhase: ZeratulVoiceCallPhase = "closed"
  private liveActivityEmissions = 0
  private liveActivityThrottledDrops = 0

  configureEnvironment(options: {
    readonly pairedHostOrigin?: string | undefined
    readonly reducedMotion?: boolean | undefined
    readonly availHeadroomBytes?: number | undefined
  }): void {
    if (typeof options.pairedHostOrigin === "string") {
      this.pairedHostOrigin = options.pairedHostOrigin.trim().replace(/\/+$/, "")
    }
    if (typeof options.reducedMotion === "boolean") {
      this.reducedMotion = options.reducedMotion
    }
    if (typeof options.availHeadroomBytes === "number") {
      this.streamingPackId =
        options.availHeadroomBytes >= VOICE_CALL_NEMOTRON_MIN_HEADROOM_BYTES
          ? VOICE_MODEL_NEMOTRON_STREAMING_ID
          : "psionic-parakeet-tdt-110m-q8"
    }
  }

  startCall(options: {
    readonly workbenchMode: "zeratul" | "classic_retired"
    readonly trigger: "long_press_mic" | "menu_voice_call" | "quick_url"
    readonly heldMs?: number | undefined
    readonly gatewayUrl?: string | undefined
    readonly nowMs: number
  }): { readonly ok: boolean; readonly error?: string | undefined } {
    if (options.workbenchMode !== "zeratul") {
      return { ok: false, error: "Voice Call is scoped strictly to Zeratul Mode" }
    }
    if (
      options.trigger === "long_press_mic" &&
      !admitVoiceCallLongPressMs(options.heldMs ?? 0)
    ) {
      return { ok: false, error: "Mic long-press below 650 ms threshold" }
    }
    const targetUrl =
      options.gatewayUrl ??
      (this.pairedHostOrigin
        ? `${this.pairedHostOrigin}/api/voice/realtime`
        : OPENAGENTS_REALTIME_WSS_URL)
    if (!admitRealtimeVoiceGatewayUrl(targetUrl, this.pairedHostOrigin)) {
      return { ok: false, error: "Forbidden realtime voice gateway URL" }
    }

    this.open = true
    this.callEpoch += 1
    this.turnEpoch += 1
    this.phase = "listening"
    this.muted = false
    this.rmsQ15 = 0
    this.userCaption = ""
    this.zeratulCaption = ""
    this.activeGatewayUrl = targetUrl
    this.speculativeWords = 0
    this.allowSideEffectTools = false
    this.speakerRefRmsQ15 = 0
    this.pendingVisualConsent = undefined
    this.approvedVisualToken = undefined
    this.recordLiveActivitySync(options.nowMs)
    return { ok: true }
  }

  endCall(nowMs: number): void {
    if (!this.open) return
    this.open = false
    this.phase = "closed"
    this.rmsQ15 = 0
    this.speakerRefRmsQ15 = 0
    this.speculativeWords = 0
    this.allowSideEffectTools = false
    this.pendingVisualConsent = undefined
    this.approvedVisualToken = undefined
    this.turnEpoch += 1
    this.recordLiveActivitySync(nowMs)
  }

  toggleMute(): boolean {
    if (!this.open) return false
    this.muted = !this.muted
    if (this.muted) {
      this.rmsQ15 = 0
    }
    return this.muted
  }

  onAppBackgrounded(): void {
    this.appInBackground = true
  }

  onAppForegrounded(): void {
    this.appInBackground = false
  }

  /**
   * Feeds a causal `160 ms` partial transcript update (`psionic-nemotron-streaming-en-q8`),
   * running `#authority` `vp-pipeline-v1` / `vs-steer-v1` speculative quiet-partial prefill.
   */
  ingestPartialTranscript(options: {
    readonly partialText: string
    readonly quietMs: number
    readonly completeSyntax: boolean
    readonly fallingPitch: boolean
    readonly nowMs: number
  }): SpeculativePrefillDecision {
    if (!this.open || this.muted) {
      return { action: "wait", allowSideEffectTools: false, wastedWords: 0 }
    }
    const trimmed = options.partialText.trim()
    this.userCaption = trimmed
    const words = trimmed ? trimmed.split(/\s+/).length : 0

    const dec = decideSpeculativePrefill({
      quietMs: options.quietMs,
      partialWords: words,
      completeSyntax: options.completeSyntax,
      fallingPitch: options.fallingPitch,
      alreadySpecWords: this.speculativeWords,
      turnEnded: false
    })
    this.allowSideEffectTools = false

    if (dec.action === "start_spec") {
      this.speculativeWords = words
    } else if (dec.action === "cancel_restart") {
      this.speculativeCancels += 1
      this.wastedWords += dec.wastedWords
      this.speculativeWords = 0
      this.turnEpoch += 1 // invalidate cancelled speculative prefill fiber
    }
    this.recordLiveActivitySync(options.nowMs)
    return dec
  }

  commitEndOfSpeech(options: {
    readonly finalText: string
    readonly nowMs: number
  }): { readonly turnEpoch: number; readonly decision: SpeculativePrefillDecision } {
    const trimmed = options.finalText.trim()
    this.userCaption = trimmed
    const words = trimmed ? trimmed.split(/\s+/).length : 0
    const dec = decideSpeculativePrefill({
      quietMs: 0,
      partialWords: words,
      completeSyntax: true,
      fallingPitch: true,
      alreadySpecWords: this.speculativeWords,
      turnEnded: true
    })
    if (dec.action === "commit_hit") {
      this.speculativeHits += 1
    } else if (dec.wastedWords > 0) {
      this.wastedWords += dec.wastedWords
    }
    this.speculativeWords = 0
    this.allowSideEffectTools = dec.allowSideEffectTools
    this.turnEpoch += 1
    this.phase = "thinking"
    this.recordLiveActivitySync(options.nowMs)
    return { turnEpoch: this.turnEpoch, decision: dec }
  }

  attemptToolExecution(options: {
    readonly hasSideEffects: boolean
  }): boolean {
    if (!options.hasSideEffects) return true
    if (!this.allowSideEffectTools) {
      return false
    }
    return true
  }

  beginZeratulSpeech(options: {
    readonly replyEpoch: number
    readonly captionChunk: string
    readonly speakerRmsQ15: number
    readonly nowMs: number
  }): boolean {
    if (!this.open || options.replyEpoch !== this.turnEpoch) {
      // Stale reply epoch after barge-in or endCall: drop immediately!
      return false
    }
    this.phase = "speaking"
    this.zeratulCaption = options.captionChunk.trim()
    this.speakerRefRmsQ15 = Math.max(0, Math.min(32768, options.speakerRmsQ15))
    this.recordLiveActivitySync(options.nowMs)
    return true
  }

  /**
   * Hardware-AEC echo-cancelled barge-in (`pmc_echo_barge_in_admit`):
   * cuts speaker output in `< 250 ms`, emits `response-cancel`, and advances `turnEpoch`.
   */
  evaluateMicFrameForBargeIn(options: {
    readonly micRmsQ15: number
    readonly echoTailMs: number
    readonly noiseFloorRmsQ15: number
    readonly consecutiveSpeechFrames: number
    readonly cutoffElapsedMs: number
    readonly nowMs: number
  }): { readonly bargedIn: boolean; readonly sentResponseCancel: boolean } {
    if (!this.open || this.muted) {
      return { bargedIn: false, sentResponseCancel: false }
    }
    this.rmsQ15 = Math.max(0, Math.min(32768, options.micRmsQ15))
    if (this.phase !== "speaking") {
      return { bargedIn: false, sentResponseCancel: false }
    }
    const echoAdmitted = evaluateEchoBargeInQ15({
      micRms: options.micRmsQ15,
      speakerRefRms: this.speakerRefRmsQ15,
      echoTailMs: options.echoTailMs,
      noiseFloorRms: options.noiseFloorRmsQ15,
      consecutiveSpeechFrames: options.consecutiveSpeechFrames
    })
    if (
      !echoAdmitted ||
      options.cutoffElapsedMs < 0 ||
      options.cutoffElapsedMs >= VOICE_CALL_BARGE_MAX_CUTOFF_MS
    ) {
      return { bargedIn: false, sentResponseCancel: false }
    }
    this.bargeInCount += 1
    this.lastBargeCutoffMs = options.cutoffElapsedMs
    this.speakerRefRmsQ15 = 0
    this.zeratulCaption = ""
    this.phase = "listening"
    this.allowSideEffectTools = false
    this.turnEpoch += 1
    this.recordLiveActivitySync(options.nowMs)
    return { bargedIn: true, sentResponseCancel: true }
  }

  requestVisualContext(options: {
    readonly requestId: string
    readonly kind: "camera" | "screen"
  }): PendingVisualConsentCard | null {
    if (!this.open) return null
    const card: PendingVisualConsentCard = {
      requestId: options.requestId,
      kind: options.kind,
      callEpoch: this.callEpoch,
      heading: options.kind === "camera" ? "Share camera once?" : "Share screen once?",
      confirmLabel: "Share once",
      declineLabel: "Decline"
    }
    this.pendingVisualConsent = card
    this.approvedVisualToken = undefined
    return card
  }

  respondVisualConsent(decision: "share_once" | "decline"): void {
    const pending = this.pendingVisualConsent
    this.pendingVisualConsent = undefined
    if (!pending || !this.open || decision !== "share_once") {
      this.approvedVisualToken = undefined
      return
    }
    this.approvedVisualToken = {
      requestId: pending.requestId,
      callEpoch: pending.callEpoch,
      consumed: false
    }
  }

  captureApprovedVisualFrame(requestId: string): boolean {
    const tok = this.approvedVisualToken
    if (
      !this.open ||
      !tok ||
      tok.consumed ||
      tok.requestId !== requestId ||
      tok.callEpoch !== this.callEpoch
    ) {
      return false
    }
    tok.consumed = true
    this.visualCapturesExecuted += 1
    return true
  }

  private recordLiveActivitySync(nowMs: number): boolean {
    if (nowMs < 0) return false
    const phaseChanged = this.phase !== this.lastLiveActivityPhase
    if (
      !phaseChanged &&
      this.lastLiveActivityEmitMs >= 0 &&
      nowMs - this.lastLiveActivityEmitMs < VOICE_CALL_LIVE_ACTIVITY_THROTTLE_MS
    ) {
      this.liveActivityThrottledDrops += 1
      return false
    }
    this.lastLiveActivityEmitMs = nowMs
    this.lastLiveActivityPhase = this.phase
    this.liveActivityEmissions += 1
    return true
  }

  chromeVisibleWordCount(): number {
    if (!this.open) return 0
    const snap = this.snapshot()
    const labels: Array<string> = [snap.phaseLabel, ...snap.controls]
    if (snap.pendingVisualConsent) {
      labels.push(
        snap.pendingVisualConsent.heading,
        snap.pendingVisualConsent.confirmLabel,
        snap.pendingVisualConsent.declineLabel
      )
    }
    return countChromeWords(labels)
  }

  snapshot(): ZeratulVoiceCallSnapshot {
    const gpuActive = this.open && !this.appInBackground
    const orbState: ZeratulVoiceOrbState = !this.open
      ? "idle"
      : this.phase === "speaking"
        ? "speaking"
        : this.phase === "thinking"
          ? "thinking"
          : "listening"
    const phaseLabel = !this.open
      ? ""
      : this.muted
        ? "Muted"
        : this.phase === "speaking"
          ? "Speaking"
          : this.phase === "thinking"
            ? "Thinking"
            : "Listening"
    return {
      open: this.open,
      callEpoch: this.callEpoch,
      turnEpoch: this.turnEpoch,
      permissionMode: "bypassPermissions",
      phase: this.phase,
      phaseLabel,
      muted: this.muted,
      reducedMotion: this.reducedMotion,
      appInBackground: this.appInBackground,
      gpuSurface: {
        scene: gpuActive ? "voice_orb" : "none",
        orbState,
        rmsQ15: gpuActive ? this.rmsQ15 : 0,
        targetHz: gpuActive && !this.reducedMotion ? 120 : 0,
        paused: !gpuActive,
        pureOledGround: "#000000"
      },
      controls: [this.muted ? "Unmute" : "Mute", "Camera · Screen", "End"],
      userCaption: this.userCaption,
      zeratulCaption: this.zeratulCaption,
      streamingPackId: this.streamingPackId,
      activeGatewayUrl: this.activeGatewayUrl,
      speculativeActive: this.speculativeWords > 0,
      speculativeWords: this.speculativeWords,
      speculativeHits: this.speculativeHits,
      speculativeCancels: this.speculativeCancels,
      wastedWords: this.wastedWords,
      allowSideEffectTools: this.allowSideEffectTools,
      bargeInCount: this.bargeInCount,
      ...(this.lastBargeCutoffMs !== undefined
        ? { lastBargeCutoffMs: this.lastBargeCutoffMs }
        : {}),
      ...(this.pendingVisualConsent
        ? { pendingVisualConsent: this.pendingVisualConsent }
        : {}),
      visualCapturesExecuted: this.visualCapturesExecuted,
      liveActivityEmissions: this.liveActivityEmissions,
      liveActivityThrottledDrops: this.liveActivityThrottledDrops
    }
  }
}
