function decodeBase64ToPcm16(base64: string): Int16Array {
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(base64, "base64")
    const aligned = new Uint8Array(buf.byteLength)
    aligned.set(buf)
    return new Int16Array(aligned.buffer, 0, Math.floor(aligned.byteLength / 2))
  }
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new Int16Array(bytes.buffer, 0, Math.floor(bytes.byteLength / 2))
}

function computePcm16LinearRms(samples: Int16Array): number {
  if (samples.length === 0) return 0
  let sumSq = 0
  for (let i = 0; i < samples.length; i++) {
    const v = (samples[i] ?? 0) / 0x8000
    sumSq += v * v
  }
  return Math.max(0, Math.min(1, Math.sqrt(sumSq / samples.length)))
}

export const DEFAULT_ECHO_LOOKBACK_WINDOW_MS = 250
export const DEFAULT_ECHO_MIN_PROPAGATION_MS = 120
export const DEFAULT_BARGE_IN_BASE_THRESHOLD = 0.05
export const DEFAULT_BARGE_IN_ECHO_MARGIN_FACTOR = 1.5
export const DEFAULT_BARGE_IN_NOISE_FLOOR = 0.015
export const DEFAULT_BARGE_IN_CONSECUTIVE_FRAMES = 2

export interface EchoReferenceBargeInGuardOptions {
  /** Sliding acoustic lookback window in ms (~120-250ms speaker-to-mic propagation). */
  readonly lookbackWindowMs?: number | undefined
  /** Minimum expected speaker-to-mic propagation delay in ms (informational/windowing). */
  readonly minPropagationDelayMs?: number | undefined
  /** Base mic RMS threshold when playback is silent (default: `0.05`). */
  readonly baseThreshold?: number | undefined
  /** Multiplier applied to reference playback RMS (default: `1.5`). */
  readonly echoMarginFactor?: number | undefined
  /** Additive ambient noise floor margin above scaled playback RMS (default: `0.015`). */
  readonly noiseFloor?: number | undefined
  /** Consecutive speech frames exceeding dynamic threshold required to barge in (default: `2`). */
  readonly consecutiveFramesRequired?: number | undefined
}

export interface PlaybackEnergySample {
  readonly atMs: number
  readonly rms: number
}

export interface EchoBargeInEvaluation {
  readonly shouldBargeIn: boolean
  readonly micRms: number
  readonly playbackRms: number
  readonly effectiveThreshold: number
  readonly consecutiveSpeechFrames: number
  readonly suppressedAsEcho: boolean
}

/**
 * Reverse-stream echo-reference barge-in guard.
 *
 * Tracks active TTS playback RMS energy over a sliding acoustic propagation lookback
 * window (~120–250ms) and requires incoming microphone RMS to exceed
 * `max(baseThreshold, playbackRms * echoMarginFactor + noiseFloor)` across consecutive
 * frames before triggering barge-in—eliminating open-speaker self-interruption while
 * keeping genuine human interruption responsive.
 */
export class EchoReferenceBargeInGuard {
  readonly lookbackWindowMs: number
  readonly minPropagationDelayMs: number
  readonly baseThreshold: number
  readonly echoMarginFactor: number
  readonly noiseFloor: number
  readonly consecutiveFramesRequired: number

  private readonly samples: Array<PlaybackEnergySample> = []
  private consecutiveSpeechFrames = 0
  private activePlaybackRms = 0
  private playing = false

  constructor(options?: EchoReferenceBargeInGuardOptions) {
    this.lookbackWindowMs = Math.max(80, options?.lookbackWindowMs ?? DEFAULT_ECHO_LOOKBACK_WINDOW_MS)
    this.minPropagationDelayMs = Math.max(
      0,
      Math.min(this.lookbackWindowMs, options?.minPropagationDelayMs ?? DEFAULT_ECHO_MIN_PROPAGATION_MS)
    )
    this.baseThreshold = Math.max(0.005, options?.baseThreshold ?? DEFAULT_BARGE_IN_BASE_THRESHOLD)
    this.echoMarginFactor = Math.max(1.0, options?.echoMarginFactor ?? DEFAULT_BARGE_IN_ECHO_MARGIN_FACTOR)
    this.noiseFloor = Math.max(0, options?.noiseFloor ?? DEFAULT_BARGE_IN_NOISE_FLOOR)
    this.consecutiveFramesRequired = Math.max(
      1,
      Math.floor(options?.consecutiveFramesRequired ?? DEFAULT_BARGE_IN_CONSECUTIVE_FRAMES)
    )
  }

  /** Record an instantaneous reverse-stream TTS playback RMS sample at `nowMs`. */
  recordPlaybackRms(rms: number, nowMs: number = Date.now()): void {
    const clamped = Number.isFinite(rms) ? Math.max(0, Math.min(1, rms)) : 0
    this.samples.push({ atMs: nowMs, rms: clamped })
    this.pruneOldSamples(nowMs)
  }

  /** Update active speaker playback state and record current level into the lookback buffer. */
  setPlaybackState(playing: boolean, rmsLevel = 0, nowMs: number = Date.now()): void {
    this.playing = playing
    this.activePlaybackRms = playing ? Math.max(0, Math.min(1, rmsLevel)) : 0
    if (playing && this.activePlaybackRms > 0) {
      this.recordPlaybackRms(this.activePlaybackRms, nowMs)
    } else {
      this.pruneOldSamples(nowMs)
    }
  }

  /**
   * Slice a scheduled PCM16 base64 playback chunk into 50ms RMS envelope buckets so the
   * lookback window tracks exact speaker energy across the entire scheduled buffer duration.
   */
  recordScheduledPcm16Base64(
    pcm16Base64: string,
    sampleRateHz = 24_000,
    startAtMs: number = Date.now()
  ): number {
    const pcm = decodeBase64ToPcm16(pcm16Base64)
    if (pcm.length === 0) return startAtMs
    const safeRate = Math.max(8_000, Math.round(sampleRateHz))
    const bucketSamples = Math.max(160, Math.round(safeRate * 0.05))
    let cursorMs = startAtMs
    for (let offset = 0; offset < pcm.length; offset += bucketSamples) {
      const slice = pcm.subarray(offset, Math.min(pcm.length, offset + bucketSamples))
      const bucketRms = computePcm16LinearRms(slice)
      this.samples.push({ atMs: Math.round(cursorMs), rms: bucketRms })
      cursorMs += (slice.length / safeRate) * 1000
    }
    this.pruneOldSamples(startAtMs)
    return Math.round(cursorMs)
  }

  /** Peak reference playback RMS across `[nowMs - lookbackWindowMs, nowMs]`. */
  getReferencePlaybackRms(nowMs: number = Date.now()): number {
    this.pruneOldSamples(nowMs)
    const windowStart = nowMs - this.lookbackWindowMs
    let peak = this.playing ? this.activePlaybackRms : 0
    for (const sample of this.samples) {
      if (sample.atMs >= windowStart && sample.atMs <= nowMs && sample.rms > peak) {
        peak = sample.rms
      }
    }
    return peak
  }

  /** Compute dynamic barge-in threshold for `nowMs`. */
  getEffectiveThreshold(nowMs: number = Date.now()): number {
    const playbackRms = this.getReferencePlaybackRms(nowMs)
    if (playbackRms <= 0) return this.baseThreshold
    return Math.min(0.88, Math.max(this.baseThreshold, playbackRms * this.echoMarginFactor + this.noiseFloor))
  }

  /** Evaluate an incoming microphone RMS frame against the reverse-stream echo reference. */
  evaluateMicFrame(micRms: number, nowMs: number = Date.now()): EchoBargeInEvaluation {
    const safeMic = Number.isFinite(micRms) ? Math.max(0, micRms) : 0
    const playbackRms = this.getReferencePlaybackRms(nowMs)
    const effectiveThreshold =
      playbackRms <= 0
        ? this.baseThreshold
        : Math.min(0.88, Math.max(this.baseThreshold, playbackRms * this.echoMarginFactor + this.noiseFloor))

    const exceedsDynamic = safeMic >= effectiveThreshold
    const suppressedAsEcho = !exceedsDynamic && safeMic >= this.baseThreshold && playbackRms > 0

    if (exceedsDynamic) {
      this.consecutiveSpeechFrames += 1
    } else {
      this.consecutiveSpeechFrames = 0
    }

    const shouldBargeIn = this.consecutiveSpeechFrames >= this.consecutiveFramesRequired
    if (shouldBargeIn) {
      this.consecutiveSpeechFrames = 0
    }

    return {
      shouldBargeIn,
      micRms: safeMic,
      playbackRms,
      effectiveThreshold,
      consecutiveSpeechFrames: this.consecutiveSpeechFrames,
      suppressedAsEcho
    }
  }

  /** Clear queued/future scheduled samples and reset consecutive speech counter on barge-in/flush. */
  reset(): void {
    this.samples.length = 0
    this.consecutiveSpeechFrames = 0
    this.activePlaybackRms = 0
    this.playing = false
  }

  private pruneOldSamples(nowMs: number): void {
    const cutoff = nowMs - this.lookbackWindowMs - 100
    let dropCount = 0
    while (dropCount < this.samples.length && (this.samples[dropCount]?.atMs ?? nowMs) < cutoff) {
      dropCount += 1
    }
    if (dropCount > 0) {
      this.samples.splice(0, dropCount)
    }
  }
}
