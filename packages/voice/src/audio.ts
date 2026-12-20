import { Context, Effect, Layer, Logger, ManagedRuntime, PubSub, References, Stream } from "effect"
import { VoiceError } from "./contracts.ts"
import {
  GEMINI_LIVE_INPUT_SAMPLE_RATE,
  GEMINI_LIVE_OUTPUT_SAMPLE_RATE
} from "./protocol.ts"

const voiceAudioRuntime = ManagedRuntime.make(
  Layer.mergeAll(
    Logger.layer([Logger.withLeveledConsole(Logger.formatSimple)]),
    Layer.succeed(References.MinimumLogLevel, "Debug")
  )
)

const isVoiceAudioDebugEnabled = (): boolean => {
  try {
    if (typeof process !== "undefined" && process.env) {
      const flag = process.env["OA_DEBUG_ERRORS"] ?? process.env["DEBUG"]
      return flag === "1" || flag === "true" || Boolean(flag && flag.includes("openagents"))
    }
    if (typeof globalThis !== "undefined") {
      return Boolean((globalThis as Record<string, unknown>)["__OA_DEBUG_ERRORS__"])
    }
  } catch {
    return false
  }
  return false
}

export const recordVoiceNonFatalError = (scope: string, detail: string, error: unknown): void => {
  if (!isVoiceAudioDebugEnabled()) return
  const message = error instanceof Error ? error.message : String(error)
  voiceAudioRuntime.runSync(Effect.logDebug(`[${scope}] non-fatal error (${detail}): ${message}`))
}

const recordVoiceAudioNonFatalError = (detail: string, error: unknown): void => {
  recordVoiceNonFatalError("voice/audio", detail, error)
}

/**
 * Linearly resamples mono Float32 PCM samples from `fromRate` to `toRate`.
 */
export function resampleLinear(
  input: Float32Array,
  fromRate: number,
  toRate: number
): Float32Array {
  if (input.length === 0 || fromRate === toRate || fromRate <= 0 || toRate <= 0) {
    return input
  }
  const ratio = fromRate / toRate
  const outputLength = Math.max(1, Math.round(input.length / ratio))
  const output = new Float32Array(outputLength)
  for (let i = 0; i < outputLength; i++) {
    const srcIndex = i * ratio
    const lo = Math.floor(srcIndex)
    const hi = Math.min(lo + 1, input.length - 1)
    const frac = srcIndex - lo
    const s0 = input[lo] ?? 0
    const s1 = input[hi] ?? s0
    output[i] = s0 + (s1 - s0) * frac
  }
  return output
}

/**
 * Converts normalized Float32 samples `[-1, 1]` to signed 16-bit PCM.
 */
export function float32ToPcm16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length)
  for (let i = 0; i < input.length; i++) {
    const clamped = Math.max(-1, Math.min(1, input[i] ?? 0))
    out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff)
  }
  return out
}

/**
 * Converts signed 16-bit PCM samples to normalized Float32 `[-1, 1]`.
 */
export function pcm16ToFloat32(input: Int16Array): Float32Array {
  const out = new Float32Array(input.length)
  for (let i = 0; i < input.length; i++) {
    out[i] = (input[i] ?? 0) / 0x8000
  }
  return out
}

/**
 * Computes a perceptually scaled RMS energy level in `[0, 1]` for UI metering.
 */
export function computeRmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sumSq = 0
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] ?? 0
    sumSq += v * v
  }
  const rms = Math.sqrt(sumSq / samples.length)
  // Boost speech-typical RMS (~0.02–0.25) smoothly into [0, 1].
  return Math.max(0, Math.min(1, Math.pow(rms * 3.8, 0.72)))
}

export function encodePcm16Base64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64")
  }
  let binary = ""
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

export function decodePcm16Base64(base64: string): Int16Array {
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

export interface AudioInputAdapter {
  readonly start: (handlers: {
    readonly onChunk: (pcm16Base64: string, rmsLevel: number) => void
    readonly onLevel?: (rmsLevel: number) => void
  }) => Promise<void>
  readonly setMuted: (muted: boolean) => void
  readonly stop: () => Promise<void>
}

export interface AudioOutputAdapter {
  readonly enqueuePcm16Base64: (base64: string, sampleRate?: number) => void
  readonly flush: () => void
  readonly close: () => Promise<void>
}

const CAPTURE_WORKLET_SOURCE = `
class OaPcmCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      const copy = new Float32Array(input[0].length);
      copy.set(input[0]);
      this.port.postMessage(copy, [copy.buffer]);
    }
    return true;
  }
}
registerProcessor("oa-pcm-capture-processor", OaPcmCaptureProcessor);
`

export interface AudioPcmChunkEvent {
  readonly pcm16Base64: string
  readonly rmsLevel: number
}

/**
 * Browser/Electron microphone capture adapter producing 16 kHz mono PCM16 chunks
 * (~100 ms cadence) using an inline Blob AudioWorklet with ScriptProcessor fallback.
 */
export class BrowserAudioInput implements AudioInputAdapter {
  private readonly targetSampleRate: number
  private readonly chunkSamples: number
  private readonly chunkPubSub: PubSub.PubSub<AudioPcmChunkEvent>
  private stream: MediaStream | null = null
  private context: AudioContext | null = null
  private sourceNode: MediaStreamAudioSourceNode | null = null
  private processorNode: AudioNode | null = null
  private silentGain: GainNode | null = null
  private workletUrl: string | null = null
  private muted = false
  private pending: Array<Int16Array> = []
  private pendingCount = 0

  constructor(options?: { readonly targetSampleRate?: number; readonly chunkMs?: number }) {
    this.targetSampleRate = options?.targetSampleRate ?? GEMINI_LIVE_INPUT_SAMPLE_RATE
    const chunkMs = options?.chunkMs ?? 100
    this.chunkSamples = Math.max(320, Math.round((this.targetSampleRate * chunkMs) / 1000))
    this.chunkPubSub = voiceAudioRuntime.runSync(PubSub.sliding<AudioPcmChunkEvent>(128))
  }

  /** Effect Stream of captured 16 kHz PCM16 chunks & RMS levels (#14508). */
  get chunkStream(): Stream.Stream<AudioPcmChunkEvent> {
    return Stream.fromPubSub(this.chunkPubSub)
  }

  startEffect(handlers: {
    readonly onChunk: (pcm16Base64: string, rmsLevel: number) => void
    readonly onLevel?: (rmsLevel: number) => void
  }): Effect.Effect<void, VoiceError> {
    return Effect.tryPromise({
      try: () => this.start(handlers),
      catch: (err) =>
        new VoiceError({
          code: "mic_unavailable",
          message: err instanceof Error ? err.message : String(err),
          cause: err
        })
    })
  }

  readonly stopEffect: Effect.Effect<void> = Effect.tryPromise({
    try: () => this.stop(),
    catch: (err) => (err instanceof Error ? err.message : String(err))
  }).pipe(Effect.catch(() => Effect.void))

  async start(handlers: {
    readonly onChunk: (pcm16Base64: string, rmsLevel: number) => void
    readonly onLevel?: (rmsLevel: number) => void
  }): Promise<void> {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone capture API (navigator.mediaDevices.getUserMedia) is unavailable.")
    }
    const AudioCtx =
      globalThis.AudioContext ??
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) {
      throw new Error("WebAudio AudioContext is unavailable in this runtime.")
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    })

    const ctx = new AudioCtx()
    this.context = ctx
    if (ctx.state === "suspended") {
      await ctx.resume()
    }
    const source = ctx.createMediaStreamSource(this.stream)
    this.sourceNode = source
    const gain = ctx.createGain()
    gain.gain.value = 0
    this.silentGain = gain

    const handleFloatFrame = (frame: Float32Array) => {
      if (this.muted) {
        handlers.onLevel?.(0)
        return
      }
      const resampled = resampleLinear(frame, ctx.sampleRate, this.targetSampleRate)
      const level = computeRmsLevel(resampled)
      handlers.onLevel?.(level)
      const pcm = float32ToPcm16(resampled)
      this.pending.push(pcm)
      this.pendingCount += pcm.length
      if (this.pendingCount >= this.chunkSamples) {
        const merged = new Int16Array(this.pendingCount)
        let offset = 0
        for (const part of this.pending) {
          merged.set(part, offset)
          offset += part.length
        }
        this.pending = []
        this.pendingCount = 0
        const encoded = encodePcm16Base64(merged)
        voiceAudioRuntime.runSync(PubSub.publish(this.chunkPubSub, { pcm16Base64: encoded, rmsLevel: level }))
        handlers.onChunk(encoded, level)
      }
    }

    let attachedWorklet = false
    if (typeof AudioWorkletNode !== "undefined" && ctx.audioWorklet && typeof Blob !== "undefined") {
      try {
        const blob = new Blob([CAPTURE_WORKLET_SOURCE], { type: "application/javascript" })
        this.workletUrl = URL.createObjectURL(blob)
        await ctx.audioWorklet.addModule(this.workletUrl)
        const worklet = new AudioWorkletNode(ctx, "oa-pcm-capture-processor")
        worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
          if (event.data instanceof Float32Array) {
            handleFloatFrame(event.data)
          }
        }
        source.connect(worklet)
        worklet.connect(gain)
        gain.connect(ctx.destination)
        this.processorNode = worklet
        attachedWorklet = true
      } catch {
        attachedWorklet = false
      }
    }

    if (!attachedWorklet) {
      const scriptNode = ctx.createScriptProcessor(2048, 1, 1)
      scriptNode.onaudioprocess = (ev: AudioProcessingEvent) => {
        const channel = ev.inputBuffer.getChannelData(0)
        handleFloatFrame(new Float32Array(channel))
      }
      source.connect(scriptNode)
      scriptNode.connect(gain)
      gain.connect(ctx.destination)
      this.processorNode = scriptNode
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    if (muted) {
      this.pending = []
      this.pendingCount = 0
    }
  }

  async stop(): Promise<void> {
    this.pending = []
    this.pendingCount = 0
    try {
      this.processorNode?.disconnect()
    } catch (err) { recordVoiceAudioNonFatalError("disconnect-processor", err) }
    try {
      this.sourceNode?.disconnect()
    } catch (err) { recordVoiceAudioNonFatalError("disconnect-source", err) }
    try {
      this.silentGain?.disconnect()
    } catch (err) { recordVoiceAudioNonFatalError("disconnect-silent-gain", err) }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop()
        } catch (err) { recordVoiceAudioNonFatalError("stop-media-track", err) }
      }
      this.stream = null
    }
    if (this.workletUrl) {
      try {
        URL.revokeObjectURL(this.workletUrl)
      } catch (err) { recordVoiceAudioNonFatalError("revoke-worklet-url", err) }
      this.workletUrl = null
    }
    if (this.context) {
      try {
        await this.context.close()
      } catch (err) { recordVoiceAudioNonFatalError("close-capture-context", err) }
      this.context = null
    }
    this.processorNode = null
    this.sourceNode = null
    this.silentGain = null
  }
}

export class BrowserAudioInputService extends Context.Service<
  BrowserAudioInputService,
  AudioInputAdapter
>()("@openagentsinc/voice/BrowserAudioInputService") {}

/**
 * Scoped Effect `Layer` providing `BrowserAudioInputService` with guaranteed
 * `MediaStream` / `AudioContext` teardown on `Scope` close (#14508).
 */
export const makeBrowserAudioInputLayer = (options?: {
  readonly targetSampleRate?: number
  readonly chunkMs?: number
  readonly adapter?: AudioInputAdapter | undefined
}): Layer.Layer<BrowserAudioInputService> =>
  Layer.effect(
    BrowserAudioInputService,
    Effect.acquireRelease(
      Effect.sync(
        () =>
          options?.adapter ??
          new BrowserAudioInput({
            ...(options?.targetSampleRate !== undefined
              ? { targetSampleRate: options.targetSampleRate }
              : {}),
            ...(options?.chunkMs !== undefined ? { chunkMs: options.chunkMs } : {})
          })
      ),
      (input) =>
        Effect.tryPromise({
          try: () => input.stop(),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(Effect.catch(() => Effect.void))
    )
  )

/**
 * Browser/Electron gapless 24 kHz PCM16 WebAudio player with instant barge-in `flush()`
 * and live output energy metering.
 */
export class BrowserAudioOutput implements AudioOutputAdapter {
  private context: AudioContext | null = null
  private nextStartTime = 0
  private readonly activeSources = new Set<AudioBufferSourceNode>()
  private readonly onStateChange: ((playing: boolean, level: number) => void) | undefined

  constructor(options?: { readonly onStateChange?: (playing: boolean, level: number) => void }) {
    this.onStateChange = options?.onStateChange
  }

  private ensureContext(): AudioContext | null {
    if (this.context) return this.context
    const AudioCtx =
      globalThis.AudioContext ??
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return null
    this.context = new AudioCtx({ sampleRate: GEMINI_LIVE_OUTPUT_SAMPLE_RATE })
    return this.context
  }

  enqueuePcm16Base64(base64: string, sampleRate = GEMINI_LIVE_OUTPUT_SAMPLE_RATE): void {
    const ctx = this.ensureContext()
    if (!ctx) return
    if (ctx.state === "suspended") {
      void ctx.resume().catch((err) => {
        recordVoiceAudioNonFatalError("resume-playback-context", err)
      })
    }
    const pcm = decodePcm16Base64(base64)
    if (pcm.length === 0) return
    const floats = pcm16ToFloat32(pcm)
    const level = computeRmsLevel(floats)
    const buffer = ctx.createBuffer(1, floats.length, sampleRate)
    buffer.copyToChannel(floats as Float32Array<ArrayBuffer>, 0)

    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(ctx.destination)

    const now = ctx.currentTime
    if (this.nextStartTime < now + 0.015) {
      this.nextStartTime = now + 0.02
    }
    const startAt = this.nextStartTime
    this.nextStartTime += buffer.duration

    this.activeSources.add(source)
    this.onStateChange?.(true, level)

    source.onended = () => {
      this.activeSources.delete(source)
      if (this.activeSources.size === 0) {
        this.onStateChange?.(false, 0)
      }
    }

    try {
      source.start(startAt)
    } catch {
      this.activeSources.delete(source)
    }
  }

  flush(): void {
    for (const source of this.activeSources) {
      try {
        source.stop()
        source.disconnect()
      } catch (err) { recordVoiceAudioNonFatalError("stop-playback-source", err) }
    }
    this.activeSources.clear()
    this.nextStartTime = this.context?.currentTime ?? 0
    this.onStateChange?.(false, 0)
  }

  async close(): Promise<void> {
    this.flush()
    if (this.context) {
      try {
        await this.context.close()
      } catch (err) { recordVoiceAudioNonFatalError("close-playback-context", err) }
      this.context = null
    }
  }

  readonly closeEffect: Effect.Effect<void> = Effect.tryPromise({
    try: () => this.close(),
    catch: (err) => (err instanceof Error ? err.message : String(err))
  }).pipe(Effect.catch(() => Effect.void))
}

export class BrowserAudioOutputService extends Context.Service<
  BrowserAudioOutputService,
  AudioOutputAdapter
>()("@openagentsinc/voice/BrowserAudioOutputService") {}

/**
 * Scoped Effect `Layer` providing `BrowserAudioOutputService` with guaranteed
 * playback flush & `AudioContext.close()` on `Scope` close (#14508).
 */
export const makeBrowserAudioOutputLayer = (options?: {
  readonly onStateChange?: (playing: boolean, level: number) => void
  readonly adapter?: AudioOutputAdapter | undefined
}): Layer.Layer<BrowserAudioOutputService> =>
  Layer.effect(
    BrowserAudioOutputService,
    Effect.acquireRelease(
      Effect.sync(
        () =>
          options?.adapter ??
          new BrowserAudioOutput(
            options?.onStateChange ? { onStateChange: options.onStateChange } : undefined
          )
      ),
      (output) =>
        Effect.tryPromise({
          try: () => output.close(),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(Effect.catch(() => Effect.void))
    )
  )

/**
 * Encodes an array of base64-encoded mono PCM16 chunks into a self-contained
 * 44-byte RIFF WAVE (`audio/wav`) byte buffer for durable turn archival.
 */
export function encodePcm16ChunksToWavBytes(
  pcm16Base64Chunks: ReadonlyArray<string>,
  sampleRateHz: number
): { readonly wavBytes: Uint8Array; readonly durationMs: number; readonly sampleCount: number } {
  const decodedArrays: Array<Int16Array> = []
  let totalSamples = 0
  for (const b64 of pcm16Base64Chunks) {
    if (!b64) continue
    const samples = decodePcm16Base64(b64)
    if (samples.length > 0) {
      decodedArrays.push(samples)
      totalSamples += samples.length
    }
  }

  const dataByteLength = totalSamples * 2
  const out = new Uint8Array(44 + dataByteLength)
  const view = new DataView(out.buffer)
  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      out[offset + i] = str.charCodeAt(i)
    }
  }

  const safeRate = Math.max(8_000, Math.round(sampleRateHz))
  writeAscii(0, "RIFF")
  view.setUint32(4, 36 + dataByteLength, true)
  writeAscii(8, "WAVE")
  writeAscii(12, "fmt ")
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // PCM format = 1
  view.setUint16(22, 1, true) // Mono = 1 channel
  view.setUint32(24, safeRate, true)
  view.setUint32(28, safeRate * 2, true) // byteRate = sampleRate * blockAlign
  view.setUint16(32, 2, true) // blockAlign = 2 bytes
  view.setUint16(34, 16, true) // bitsPerSample = 16
  writeAscii(36, "data")
  view.setUint32(40, dataByteLength, true)

  let byteCursor = 44
  for (const chunk of decodedArrays) {
    for (let i = 0; i < chunk.length; i++) {
      view.setInt16(byteCursor, chunk[i] ?? 0, true)
      byteCursor += 2
    }
  }

  const durationMs = totalSamples > 0 ? Math.round((totalSamples / safeRate) * 1000) : 0
  return {
    wavBytes: out,
    durationMs,
    sampleCount: totalSamples
  }
}

export function encodeUint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64")
  }
  let binary = ""
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

export function decodeBase64ToUint8(base64: string): Uint8Array {
  const clean = base64.trim()
  if (!clean) return new Uint8Array(0)
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(clean, "base64")
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  }
  const binary = atob(clean)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i)
  }
  return out
}

export function encodePcm16SamplesToWavBytes(
  samples: Int16Array,
  sampleRateHz: number
): { readonly wavBytes: Uint8Array; readonly durationMs: number; readonly sampleCount: number } {
  const safeRate = Math.max(8_000, Math.round(sampleRateHz))
  const dataByteLength = samples.length * 2
  const out = new Uint8Array(44 + dataByteLength)
  const view = new DataView(out.buffer)
  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      out[offset + i] = str.charCodeAt(i)
    }
  }

  writeAscii(0, "RIFF")
  view.setUint32(4, 36 + dataByteLength, true)
  writeAscii(8, "WAVE")
  writeAscii(12, "fmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, safeRate, true)
  view.setUint32(28, safeRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(36, "data")
  view.setUint32(40, dataByteLength, true)

  let byteCursor = 44
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(byteCursor, samples[i] ?? 0, true)
    byteCursor += 2
  }

  const durationMs = samples.length > 0 ? Math.round((samples.length / safeRate) * 1000) : 0
  return {
    wavBytes: out,
    durationMs,
    sampleCount: samples.length
  }
}

export const MAX_VOICE_UPLOAD_WAV_BASE64_CHARS = 2_600_000

export interface FittedWavUploadPayload {
  readonly wavBase64: string
  readonly sampleRateHz: number
  readonly durationMs: number
  readonly byteLength: number
}

/**
 * Ensures an encoded 16-bit mono RIFF WAV stays safely under serverless HTTP JSON
 * body limits (e.g. Vercel's 4.5 MB ceiling -> 2.6M base64 chars ~= 1.95 MB raw WAV)
 * by downsampling long utterances (24 kHz -> 16 kHz -> 12 kHz -> 8 kHz) and, only if
 * a turn exceeds ~2 minutes continuously at 8 kHz, retaining the trailing window.
 */
export function fitWavBase64ForUpload(
  wavBase64: string | null | undefined,
  sampleRateHz: number,
  durationMs: number,
  maxBase64Chars: number = MAX_VOICE_UPLOAD_WAV_BASE64_CHARS
): FittedWavUploadPayload | null {
  if (!wavBase64) return null
  const clean = wavBase64.trim()
  if (!clean) return null
  const safeMaxChars = Math.max(64_000, Math.floor(maxBase64Chars))
  if (clean.length <= safeMaxChars) {
    const approxBytes = Math.floor((clean.length * 3) / 4)
    return {
      wavBase64: clean,
      sampleRateHz: Math.max(8_000, Math.round(sampleRateHz || 24_000)),
      durationMs: Math.max(0, Math.round(durationMs || 0)),
      byteLength: approxBytes
    }
  }

  let raw: Uint8Array
  try {
    raw = decodeBase64ToUint8(clean)
  } catch (err) {
    recordVoiceAudioNonFatalError("fit-wav-decode", err)
    return null
  }
  if (
    raw.byteLength < 44 ||
    raw[0] !== 0x52 ||
    raw[1] !== 0x49 ||
    raw[2] !== 0x46 ||
    raw[3] !== 0x46
  ) {
    return null
  }

  const hdr = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const origRate = Math.max(8_000, hdr.getUint32(24, true) || Math.round(sampleRateHz || 24_000))
  const totalSamples = Math.floor((raw.byteLength - 44) / 2)
  if (totalSamples <= 0) return null

  const origSamples = new Int16Array(totalSamples)
  let offset = 44
  for (let i = 0; i < totalSamples; i++) {
    origSamples[i] = hdr.getInt16(offset, true)
    offset += 2
  }

  const maxRawWavBytes = Math.max(4_096, Math.floor((safeMaxChars * 3) / 4) - 128)
  const maxSamples = Math.max(512, Math.floor((maxRawWavBytes - 44) / 2))

  let targetRate = origRate
  for (const candidateRate of [16_000, 12_000, 8_000]) {
    if (candidateRate < origRate) {
      const projectedSamples = Math.ceil((totalSamples * candidateRate) / origRate)
      targetRate = candidateRate
      if (projectedSamples <= maxSamples) break
    }
  }

  let finalSamples: Int16Array
  if (targetRate < origRate) {
    const floats = pcm16ToFloat32(origSamples)
    const resampled = resampleLinear(floats, origRate, targetRate)
    finalSamples = float32ToPcm16(resampled)
  } else {
    finalSamples = origSamples
  }

  if (finalSamples.length > maxSamples) {
    finalSamples = finalSamples.subarray(finalSamples.length - maxSamples)
  }

  const encoded = encodePcm16SamplesToWavBytes(finalSamples, targetRate)
  return {
    wavBase64: encodeUint8ToBase64(encoded.wavBytes),
    sampleRateHz: targetRate,
    durationMs: encoded.durationMs,
    byteLength: encoded.wavBytes.byteLength
  }
}

export function encodePcm16ChunksToWavBase64(
  pcm16Base64Chunks: ReadonlyArray<string>,
  sampleRateHz: number
): { readonly wavBase64: string; readonly durationMs: number; readonly byteLength: number } | null {
  const encoded = encodePcm16ChunksToWavBytes(pcm16Base64Chunks, sampleRateHz)
  if (encoded.sampleCount === 0) return null
  return {
    wavBase64: encodeUint8ToBase64(encoded.wavBytes),
    durationMs: encoded.durationMs,
    byteLength: encoded.wavBytes.byteLength
  }
}

export * from "./echoReferenceGuard.ts"
export * from "./streamingTts.ts"
