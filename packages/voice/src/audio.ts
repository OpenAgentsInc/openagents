import {
  GEMINI_LIVE_INPUT_SAMPLE_RATE,
  GEMINI_LIVE_OUTPUT_SAMPLE_RATE
} from "./protocol.ts"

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

/**
 * Browser/Electron microphone capture adapter producing 16 kHz mono PCM16 chunks
 * (~100 ms cadence) using an inline Blob AudioWorklet with ScriptProcessor fallback.
 */
export class BrowserAudioInput implements AudioInputAdapter {
  private readonly targetSampleRate: number
  private readonly chunkSamples: number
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
  }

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
        handlers.onChunk(encodePcm16Base64(merged), level)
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
    } catch {
      // ignore disconnect races
    }
    try {
      this.sourceNode?.disconnect()
    } catch {
      // ignore disconnect races
    }
    try {
      this.silentGain?.disconnect()
    } catch {
      // ignore disconnect races
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop()
        } catch {
          // ignore
        }
      }
      this.stream = null
    }
    if (this.workletUrl) {
      try {
        URL.revokeObjectURL(this.workletUrl)
      } catch {
        // ignore
      }
      this.workletUrl = null
    }
    if (this.context) {
      try {
        await this.context.close()
      } catch {
        // ignore
      }
      this.context = null
    }
    this.processorNode = null
    this.sourceNode = null
    this.silentGain = null
  }
}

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
      void ctx.resume().catch(() => {})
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
      } catch {
        // already ended
      }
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
      } catch {
        // ignore
      }
      this.context = null
    }
  }
}
