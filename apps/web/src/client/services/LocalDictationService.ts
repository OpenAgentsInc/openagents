import { Context, Effect, Layer } from "effect"
import { LocalDictationError } from "@openagentsinc/voice"
import { getAppIdeBridge, isElectronLocalModelHost } from "../app/bridge.ts"

export interface LocalDictationStartOutcome {
  readonly ok: boolean
  readonly sessionId?: string | undefined
  readonly needsDownload?: boolean | undefined
  readonly error?: string | undefined
}

export interface LocalDictationStopOutcome {
  readonly ok: boolean
  readonly text: string
  readonly error?: string | undefined
}

const TARGET_SAMPLE_RATE = 16_000
const CHUNK_SAMPLES = 4_000 // 250 ms at 16 kHz

const WORKLET_CODE = `
class OaDictationPcmProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input[0] && input[0].length > 0) {
      this.port.postMessage(input[0].slice());
    }
    return true;
  }
}
registerProcessor("oa-dictation-pcm-processor", OaDictationPcmProcessor);
`

function downsampleTo16k(input: Float32Array, inputRate: number): Float32Array {
  if (inputRate === TARGET_SAMPLE_RATE || inputRate <= 0) {
    return input
  }
  const ratio = inputRate / TARGET_SAMPLE_RATE
  const outLen = Math.max(1, Math.floor(input.length / ratio))
  const out = new Float32Array(outLen)
  for (let i = 0; i < outLen; i += 1) {
    const srcIdx = i * ratio
    const idx0 = Math.floor(srcIdx)
    const idx1 = Math.min(input.length - 1, idx0 + 1)
    const frac = srcIdx - idx0
    out[i] = (input[idx0] ?? 0) * (1 - frac) + (input[idx1] ?? 0) * frac
  }
  return out
}

function float32ToBase64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
  let binary = ""
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + step))
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

function computeRmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i] ?? 0
    sum += s * s
  }
  const rms = Math.sqrt(sum / samples.length)
  return Math.min(1, rms * 6)
}

export class LocalDictationClient {
  private sessionId: string | null = null
  private stream: MediaStream | null = null
  private audioCtx: AudioContext | null = null
  private workletNode: AudioWorkletNode | null = null
  private scriptNode: ScriptProcessorNode | null = null
  private workletUrl: string | null = null
  private pendingChunks: Array<Float32Array> = []
  private pendingSamples = 0
  private onLevel: ((level: number) => void) | null = null
  private lastLevelPushMs = 0

  isActive(): boolean {
    return this.sessionId !== null
  }

  async start(opts?: {
    readonly onLevel?: ((level: number) => void) | undefined
  }): Promise<LocalDictationStartOutcome> {
    if (!isElectronLocalModelHost()) {
      return { ok: false, error: "Local dictation is available in OpenAgents Desktop." }
    }
    const bridge = getAppIdeBridge()
    if (!bridge?.invokeIde) {
      return { ok: false, error: "Desktop IPC bridge unavailable." }
    }

    await this.cleanupAudio()
    this.onLevel = opts?.onLevel ?? null

    const res = await bridge.invokeIde<Record<string, unknown>>("dictationStart", {
      requestMicPermission: true
    })
    if (!res || res["ok"] !== true || typeof res["sessionId"] !== "string") {
      return {
        ok: false,
        needsDownload: res?.["needsDownload"] === true,
        error: typeof res?.["error"] === "string" ? res["error"] : "Could not start local dictation."
      }
    }

    const sessionId = res["sessionId"]
    this.sessionId = sessionId
    this.pendingChunks = []
    this.pendingSamples = 0

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      })
      this.stream = stream
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!AudioCtxCtor) {
        throw new Error("Web AudioContext is unavailable.")
      }
      const ctx = new AudioCtxCtor()
      this.audioCtx = ctx
      const source = ctx.createMediaStreamSource(stream)
      const inputRate = ctx.sampleRate

      const handlePcm = (raw: Float32Array) => {
        if (this.sessionId !== sessionId) return
        const pcm16k = downsampleTo16k(raw, inputRate)
        const now = performance.now()
        if (this.onLevel && now - this.lastLevelPushMs >= 80) {
          this.lastLevelPushMs = now
          this.onLevel(computeRmsLevel(pcm16k))
        }
        this.pendingChunks.push(pcm16k)
        this.pendingSamples += pcm16k.length
        if (this.pendingSamples >= CHUNK_SAMPLES) {
          this.flushChunk(sessionId, true)
        }
      }

      let usedWorklet = false
      if (typeof ctx.audioWorklet?.addModule === "function") {
        try {
          const blob = new Blob([WORKLET_CODE], { type: "application/javascript" })
          const url = URL.createObjectURL(blob)
          this.workletUrl = url
          await ctx.audioWorklet.addModule(url)
          const node = new AudioWorkletNode(ctx, "oa-dictation-pcm-processor")
          node.port.onmessage = (ev: MessageEvent<Float32Array>) => {
            if (ev.data instanceof Float32Array) handlePcm(ev.data)
          }
          source.connect(node)
          node.connect(ctx.destination)
          this.workletNode = node
          usedWorklet = true
        } catch {
          // Fall back to ScriptProcessorNode if CSP blocks blob AudioWorklet
        }
      }

      if (!usedWorklet) {
        const node = ctx.createScriptProcessor(4096, 1, 1)
        node.onaudioprocess = (ev: AudioProcessingEvent) => {
          const ch = ev.inputBuffer.getChannelData(0)
          handlePcm(new Float32Array(ch))
        }
        source.connect(node)
        node.connect(ctx.destination)
        this.scriptNode = node
      }

      return { ok: true, sessionId }
    } catch (err) {
      this.sessionId = null
      await this.cleanupAudio()
      await bridge.invokeIde("dictationCancel", { sessionId }).catch(() => undefined)
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to capture microphone audio."
      }
    }
  }

  private flushChunk(sessionId: string, requestPartial: boolean): Promise<void> {
    if (this.pendingSamples === 0) return Promise.resolve()
    const merged = new Float32Array(this.pendingSamples)
    let offset = 0
    for (const c of this.pendingChunks) {
      merged.set(c, offset)
      offset += c.length
    }
    this.pendingChunks = []
    this.pendingSamples = 0
    const bridge = getAppIdeBridge()
    if (!bridge?.invokeIde) return Promise.resolve()
    const pcmBase64 = float32ToBase64(merged)
    return bridge
      .invokeIde("dictationChunk", { sessionId, pcmBase64, requestPartial })
      .then(() => undefined)
      .catch(() => undefined)
  }

  async stop(): Promise<LocalDictationStopOutcome> {
    const sid = this.sessionId
    this.sessionId = null
    this.onLevel?.(0)
    await this.cleanupAudio()
    if (!sid) {
      return { ok: true, text: "" }
    }
    await this.flushChunk(sid, false)
    const bridge = getAppIdeBridge()
    if (!bridge?.invokeIde) {
      return { ok: false, text: "", error: "Desktop IPC bridge unavailable." }
    }
    const res = await bridge.invokeIde<Record<string, unknown>>("dictationStop", {
      sessionId: sid
    })
    if (!res || res["ok"] !== true) {
      return {
        ok: false,
        text: "",
        error: typeof res?.["error"] === "string" ? res["error"] : "Transcription failed."
      }
    }
    return {
      ok: true,
      text: typeof res["text"] === "string" ? res["text"] : ""
    }
  }

  async cancel(): Promise<void> {
    const sid = this.sessionId
    this.sessionId = null
    this.pendingChunks = []
    this.pendingSamples = 0
    this.onLevel?.(0)
    await this.cleanupAudio()
    if (!sid) return
    const bridge = getAppIdeBridge()
    await bridge?.invokeIde?.("dictationCancel", { sessionId: sid }).catch(() => undefined)
  }

  private async cleanupAudio(): Promise<void> {
    try {
      this.workletNode?.disconnect()
    } catch {
      // ignore
    }
    this.workletNode = null
    try {
      this.scriptNode?.disconnect()
    } catch {
      // ignore
    }
    this.scriptNode = null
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
    if (this.audioCtx) {
      try {
        await this.audioCtx.close()
      } catch {
        // ignore
      }
      this.audioCtx = null
    }
    if (this.workletUrl) {
      URL.revokeObjectURL(this.workletUrl)
      this.workletUrl = null
    }
  }
  startEffect(opts?: {
    readonly onLevel?: ((level: number) => void) | undefined
  }): Effect.Effect<LocalDictationStartOutcome, LocalDictationError> {
    return Effect.tryPromise({
      try: () => this.start(opts),
      catch: (err) =>
        new LocalDictationError({
          code: "dictation_start_failed",
          message: err instanceof Error ? err.message : String(err)
        })
    })
  }

  readonly stopEffect: Effect.Effect<LocalDictationStopOutcome, LocalDictationError> =
    Effect.tryPromise({
      try: () => this.stop(),
      catch: (err) =>
        new LocalDictationError({
          code: "dictation_stop_failed",
          message: err instanceof Error ? err.message : String(err)
        })
    })

  readonly cancelEffect: Effect.Effect<void> = Effect.tryPromise({
    try: () => this.cancel(),
    catch: (err) => (err instanceof Error ? err.message : String(err))
  }).pipe(Effect.catch(() => Effect.void))
}

export class LocalDictationService extends Context.Service<
  LocalDictationService,
  LocalDictationClient
>()("@openagentsinc/web/LocalDictationService") {}

export const makeLocalDictationLayer = (
  client?: LocalDictationClient
): Layer.Layer<LocalDictationService> =>
  Layer.effect(
    LocalDictationService,
    Effect.acquireRelease(
      Effect.sync(() => client ?? new LocalDictationClient()),
      (dictation) => dictation.cancelEffect
    )
  )

export const localDictationClient = new LocalDictationClient()
