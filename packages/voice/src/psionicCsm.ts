import { Context, Effect, Layer, Queue, Schema, Stream } from "effect"
import { pcm16ToFloat32 } from "./audio.ts"

export const DEFAULT_PSIONIC_CSM_URL = "http://127.0.0.1:8092" as const
export const PSIONIC_CSM_SAMPLE_RATE_HZ = 24_000 as const
export const PSIONIC_CSM_WAV_HEADER_BYTES = 44 as const
export const PSIONIC_CSM_LORA_SCALE_MIN = 0.0 as const
export const PSIONIC_CSM_LORA_SCALE_MAX = 2.0 as const

export const PsionicCsmErrorCodeSchema = Schema.Literals([
  "invalid_request",
  "connection_failed",
  "http_error",
  "aborted",
  "malformed_response"
])
export type PsionicCsmErrorCode = typeof PsionicCsmErrorCodeSchema.Type

export class PsionicCsmError extends Schema.TaggedError<PsionicCsmError>()(
  "PsionicCsmError",
  {
    code: PsionicCsmErrorCodeSchema,
    message: Schema.String,
    status: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Unknown)
  }
) {}

/**
 * Clamp continuous `/v1/lora` scale into `[0.0, 2.0]` with strict zero-NaN/Inf guard,
 * mirroring `#authority` `csm_clamp_lora_scale_milli` in `psionic/lib/csm/csm-policy.coax`.
 */
export function clampPsionicCsmLoraScale(rawScale: number): number {
  if (!Number.isFinite(rawScale) || Number.isNaN(rawScale) || rawScale <= PSIONIC_CSM_LORA_SCALE_MIN) {
    return PSIONIC_CSM_LORA_SCALE_MIN
  }
  if (rawScale >= PSIONIC_CSM_LORA_SCALE_MAX) {
    return PSIONIC_CSM_LORA_SCALE_MAX
  }
  return rawScale
}

export const PsionicCsmSegmentSchema = Schema.Struct({
  speakerId: Schema.Number,
  text: Schema.String,
  audioBase64: Schema.optional(Schema.String),
  audioPath: Schema.optional(Schema.String)
})
export type PsionicCsmSegment = typeof PsionicCsmSegmentSchema.Type

export const PsionicCsmHealthSchema = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.String,
  model: Schema.String,
  backend: Schema.String,
  device: Schema.String,
  loaded: Schema.Boolean,
  mimi_loaded: Schema.Boolean,
  smart_turn_loaded: Schema.Boolean,
  weight_bytes: Schema.Number,
  resident_bytes: Schema.Number,
  mem_mb: Schema.optional(Schema.Number),
  ttfa_ms: Schema.optional(Schema.Number),
  rtf: Schema.optional(Schema.Number),
  completed_speaks: Schema.optional(Schema.Number),
  aborted_speaks: Schema.optional(Schema.Number),
  active_lora_id: Schema.NullOr(Schema.String),
  active_lora_path: Schema.optional(Schema.NullOr(Schema.String)),
  active_lora_scale: Schema.Number,
  lora_pairs: Schema.Number,
  cached_prompts: Schema.Number
})
export type PsionicCsmHealth = typeof PsionicCsmHealthSchema.Type

export interface PsionicCsmSpeakRequest {
  readonly text: string
  readonly voice?: string | undefined
  readonly speakerId?: number | undefined
  readonly segments?: ReadonlyArray<PsionicCsmSegment> | undefined
  readonly temperature?: number | undefined
  readonly topk?: number | undefined
  readonly maxAudioLengthMs?: number | undefined
  readonly streamChunkFrames?: number | undefined
  readonly useDefaultPrompt?: boolean | undefined
  readonly seed?: number | undefined
  readonly signal?: AbortSignal | undefined
}

export interface PsionicCsmAudioChunk {
  readonly pcm16: Int16Array
  readonly pcmFloat32: Float32Array
  readonly byteLength: number
  readonly sampleRateHz: typeof PSIONIC_CSM_SAMPLE_RATE_HZ
  readonly chunkIndex: number
  readonly elapsedMs: number
}

export interface PsionicCsmSpeakWavResponse {
  readonly wavBytes: Uint8Array
  readonly pcm16: Int16Array
  readonly pcmFloat32: Float32Array
  readonly sampleRateHz: number
  readonly ttfaMs: number
  readonly prefillMs: number
  readonly decodeMs: number
  readonly mimiMs: number
  readonly totalMs: number
  readonly rtf: number
  readonly frames: number
  readonly evictedSegments: number
}

export type PsionicCsmLoraRequest =
  | {
      readonly action: "load"
      readonly path: string
      readonly id?: string | undefined
      readonly scale?: number | undefined
    }
  | {
      readonly action: "scale"
      readonly scale: number
    }
  | {
      readonly action: "unload"
    }

export interface PsionicCsmLoraResponse {
  readonly ok: boolean
  readonly action: "load" | "scale" | "unload"
  readonly activeLoraId: string | null
  readonly activeLoraPath: string | null
  readonly scale: number
  readonly loraPairs: number
  readonly elapsedMs: number
}

export interface PsionicCsmSmartTurnRequest {
  readonly wavBytes?: Uint8Array | undefined
  readonly audioBase64?: string | undefined
  readonly audioPath?: string | undefined
  readonly signal?: AbortSignal | undefined
}

export interface PsionicCsmSmartTurnResponse {
  readonly ok: boolean
  readonly prediction: 0 | 1
  readonly probability: number
  readonly melMs: number
  readonly inferMs: number
  readonly totalMs: number
}

export interface PsionicCsmClientConfig {
  readonly baseUrl?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly defaultTimeoutMs?: number | undefined
}

export interface PsionicCsmClient {
  readonly baseUrl: string
  readonly health: () => Effect.Effect<PsionicCsmHealth, PsionicCsmError>
  readonly speakWav: (
    request: PsionicCsmSpeakRequest
  ) => Effect.Effect<PsionicCsmSpeakWavResponse, PsionicCsmError>
  readonly speakStream: (
    request: PsionicCsmSpeakRequest
  ) => Stream.Stream<PsionicCsmAudioChunk, PsionicCsmError>
  readonly setLora: (
    request: PsionicCsmLoraRequest
  ) => Effect.Effect<PsionicCsmLoraResponse, PsionicCsmError>
  readonly smartTurn: (
    request: PsionicCsmSmartTurnRequest
  ) => Effect.Effect<PsionicCsmSmartTurnResponse, PsionicCsmError>
  readonly cancel: () => Effect.Effect<void, PsionicCsmError>
}

function normalizeBaseUrl(raw?: string): string {
  const trimmed = (raw ?? DEFAULT_PSIONIC_CSM_URL).trim()
  return trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed
}

function buildSpeakJsonBody(request: PsionicCsmSpeakRequest, stream: boolean): string {
  const payload: Record<string, unknown> = {
    text: request.text,
    stream
  }
  if (request.voice !== undefined) payload["voice"] = request.voice
  if (request.speakerId !== undefined) payload["speaker_id"] = request.speakerId
  if (request.temperature !== undefined) payload["temperature"] = request.temperature
  if (request.topk !== undefined) payload["topk"] = request.topk
  if (request.maxAudioLengthMs !== undefined) {
    payload["max_audio_length_ms"] = request.maxAudioLengthMs
  }
  if (request.streamChunkFrames !== undefined) {
    payload["stream_chunk_frames"] = request.streamChunkFrames
  }
  if (request.useDefaultPrompt !== undefined) {
    payload["use_default_prompt"] = request.useDefaultPrompt
  }
  if (request.seed !== undefined) payload["seed"] = request.seed
  if (request.segments !== undefined) {
    payload["segments"] = request.segments.map((seg) => {
      const s: Record<string, unknown> = {
        speaker_id: seg.speakerId,
        text: seg.text
      }
      if (seg.audioBase64 !== undefined) s["audio_base64"] = seg.audioBase64
      if (seg.audioPath !== undefined) s["audio_path"] = seg.audioPath
      return s
    })
  }
  return JSON.stringify(payload)
}

function decodeLittleEndianPcm16(bytes: Uint8Array): Int16Array {
  const sampleCount = Math.floor(bytes.byteLength / 2)
  const out = new Int16Array(sampleCount)
  const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2)
  for (let i = 0; i < sampleCount; i++) {
    out[i] = view.getInt16(i * 2, true)
  }
  return out
}

function parseWavPcm16(wavBytes: Uint8Array): {
  readonly sampleRateHz: number
  readonly pcm16: Int16Array
} {
  if (wavBytes.byteLength < PSIONIC_CSM_WAV_HEADER_BYTES) {
    throw new PsionicCsmError({
      code: "malformed_response",
      message: `WAV payload shorter than 44-byte RIFF header (${wavBytes.byteLength} bytes).`
    })
  }
  const magic = String.fromCharCode(
    wavBytes[0] ?? 0,
    wavBytes[1] ?? 0,
    wavBytes[2] ?? 0,
    wavBytes[3] ?? 0
  )
  const wave = String.fromCharCode(
    wavBytes[8] ?? 0,
    wavBytes[9] ?? 0,
    wavBytes[10] ?? 0,
    wavBytes[11] ?? 0
  )
  if (magic !== "RIFF" || wave !== "WAVE") {
    throw new PsionicCsmError({
      code: "malformed_response",
      message: "Expected RIFF/WAVE audio response from psionic-csm-serve."
    })
  }
  const headerView = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength)
  const sampleRateHz = headerView.getUint32(24, true)
  let offset = 12
  while (offset + 8 <= wavBytes.byteLength) {
    const id = String.fromCharCode(
      wavBytes[offset] ?? 0,
      wavBytes[offset + 1] ?? 0,
      wavBytes[offset + 2] ?? 0,
      wavBytes[offset + 3] ?? 0
    )
    const chunkLen = headerView.getUint32(offset + 4, true)
    offset += 8
    if (id === "data") {
      const available = wavBytes.byteLength - offset
      const take = chunkLen === 0xffffffff ? available : Math.min(available, chunkLen)
      return {
        sampleRateHz,
        pcm16: decodeLittleEndianPcm16(wavBytes.subarray(offset, offset + take))
      }
    }
    offset += chunkLen + (chunkLen & 1)
  }
  return {
    sampleRateHz,
    pcm16: decodeLittleEndianPcm16(wavBytes.subarray(PSIONIC_CSM_WAV_HEADER_BYTES))
  }
}

function mapUnknownFetchError(
  err: unknown,
  aborted: boolean,
  operation: string
): PsionicCsmError {
  if (err instanceof PsionicCsmError) return err
  if (
    aborted ||
    (err instanceof Error && (err.name === "AbortError" || err.message.includes("aborted")))
  ) {
    return new PsionicCsmError({
      code: "aborted",
      message: `${operation} aborted via barge-in signal.`,
      cause: err
    })
  }
  return new PsionicCsmError({
    code: "connection_failed",
    message: err instanceof Error ? `${operation} failed: ${err.message}` : `${operation} failed.`,
    cause: err
  })
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const text = await res.text()
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>
      if (typeof parsed["error"] === "string" && parsed["error"].length > 0) {
        return parsed["error"]
      }
    } catch {
      // plain text fallback
    }
    return text || `HTTP ${res.status}`
  } catch {
    return `HTTP ${res.status}`
  }
}

function parseHeaderFloat(headers: Headers, name: string): number {
  const raw = headers.get(name)
  if (!raw) return 0
  const n = Number(raw)
  return Number.isFinite(n) ? n : 0
}

type StreamEvent =
  | { readonly _tag: "chunk"; readonly chunk: PsionicCsmAudioChunk }
  | { readonly _tag: "error"; readonly error: PsionicCsmError }

/**
 * Create a typed Effect v4 client for native Apple Metal `psionic-csm-serve`
 * (`GET /health`, `POST /v1/speak` WAV & chunked 24 kHz streaming with `< 5 ms`
 * `AbortSignal` / Effect fiber-interruption barge-in, `POST /v1/lora` hot-swap,
 * and `POST /v1/smart-turn` EOU endpointing).
 */
export function makePsionicCsmClient(config?: PsionicCsmClientConfig): PsionicCsmClient {
  const baseUrl = normalizeBaseUrl(config?.baseUrl)
  const fetchFn = config?.fetchImpl ?? globalThis.fetch
  const defaultTimeoutMs = Math.max(250, config?.defaultTimeoutMs ?? 30_000)

  const runAbortable = <A>(
    operation: string,
    externalSignal: AbortSignal | undefined,
    timeoutMs: number,
    fn: (signal: AbortSignal) => Promise<A>
  ): Effect.Effect<A, PsionicCsmError> =>
    Effect.callback<A, PsionicCsmError>((resume) => {
      if (externalSignal?.aborted) {
        resume(
          Effect.fail(
            new PsionicCsmError({
              code: "aborted",
              message: `${operation} aborted before start.`
            })
          )
        )
        return
      }

      const controller = new AbortController()
      let externalAborted = false
      const onExternalAbort = () => {
        externalAborted = true
        controller.abort(externalSignal?.reason)
      }
      externalSignal?.addEventListener("abort", onExternalAbort, { once: true })

      const timer = setTimeout(() => {
        controller.abort(new Error(`${operation} timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      fn(controller.signal).then(
        (value) => {
          clearTimeout(timer)
          externalSignal?.removeEventListener("abort", onExternalAbort)
          resume(Effect.succeed(value))
        },
        (err) => {
          clearTimeout(timer)
          externalSignal?.removeEventListener("abort", onExternalAbort)
          resume(Effect.fail(mapUnknownFetchError(err, externalAborted, operation)))
        }
      )

      return Effect.sync(() => {
        clearTimeout(timer)
        externalSignal?.removeEventListener("abort", onExternalAbort)
        controller.abort()
      })
    })

  const health = Effect.fn("PsionicCsmClient.health")(function* () {
    return yield* runAbortable("GET /health", undefined, Math.min(defaultTimeoutMs, 5_000), async (signal) => {
      const res = await fetchFn(`${baseUrl}/health`, { method: "GET", signal })
      if (!res.ok) {
        throw new PsionicCsmError({
          code: "http_error",
          status: res.status,
          message: await readErrorMessage(res)
        })
      }
      const json: unknown = await res.json()
      return Schema.decodeUnknownSync(PsionicCsmHealthSchema)(json)
    })
  })

  const speakWav = Effect.fn("PsionicCsmClient.speakWav")(function* (
    request: PsionicCsmSpeakRequest
  ) {
    const cleanText = request.text.trim()
    if (cleanText.length === 0) {
      return yield* Effect.fail(
        new PsionicCsmError({
          code: "invalid_request",
          message: "PsionicCsmClient.speakWav requires non-empty text."
        })
      )
    }

    return yield* runAbortable("POST /v1/speak", request.signal, defaultTimeoutMs, async (signal) => {
      const res = await fetchFn(`${baseUrl}/v1/speak`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: buildSpeakJsonBody({ ...request, text: cleanText }, false),
        signal
      })
      if (!res.ok) {
        throw new PsionicCsmError({
          code: "http_error",
          status: res.status,
          message: await readErrorMessage(res)
        })
      }
      const wavBytes = new Uint8Array(await res.arrayBuffer())
      const { sampleRateHz, pcm16 } = parseWavPcm16(wavBytes)
      return {
        wavBytes,
        pcm16,
        pcmFloat32: pcm16ToFloat32(pcm16),
        sampleRateHz,
        ttfaMs: parseHeaderFloat(res.headers, "x-psionic-ttfa-ms"),
        prefillMs: parseHeaderFloat(res.headers, "x-psionic-prefill-ms"),
        decodeMs: parseHeaderFloat(res.headers, "x-psionic-decode-ms"),
        mimiMs: parseHeaderFloat(res.headers, "x-psionic-mimi-ms"),
        totalMs: parseHeaderFloat(res.headers, "x-psionic-total-ms"),
        rtf: parseHeaderFloat(res.headers, "x-psionic-rtf"),
        frames: Math.trunc(parseHeaderFloat(res.headers, "x-psionic-frames")),
        evictedSegments: Math.trunc(parseHeaderFloat(res.headers, "x-psionic-evicted-segments"))
      } satisfies PsionicCsmSpeakWavResponse
    })
  })

  const speakStream = (
    request: PsionicCsmSpeakRequest
  ): Stream.Stream<PsionicCsmAudioChunk, PsionicCsmError> => {
    const cleanText = request.text.trim()
    if (cleanText.length === 0) {
      return Stream.fail(
        new PsionicCsmError({
          code: "invalid_request",
          message: "PsionicCsmClient.speakStream requires non-empty text."
        })
      )
    }

    const events = Stream.callback<StreamEvent>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const controller = new AbortController()
          let abortedByCaller = Boolean(request.signal?.aborted)
          let closed = false

          const onExternalAbort = () => {
            abortedByCaller = true
            controller.abort(request.signal?.reason)
          }

          if (abortedByCaller) {
            Queue.offerUnsafe(queue, {
              _tag: "error",
              error: new PsionicCsmError({
                code: "aborted",
                message: "POST /v1/speak stream aborted before start."
              })
            })
            Queue.endUnsafe(queue)
            return {
              abort: () => {}
            }
          }

          request.signal?.addEventListener("abort", onExternalAbort, { once: true })
          const startedAt = performance.now()

          void (async () => {
            try {
              const res = await fetchFn(`${baseUrl}/v1/speak`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: buildSpeakJsonBody({ ...request, text: cleanText }, true),
                signal: controller.signal
              })
              if (!res.ok) {
                const msg = await readErrorMessage(res)
                if (!closed) {
                  Queue.offerUnsafe(queue, {
                    _tag: "error",
                    error: new PsionicCsmError({
                      code: "http_error",
                      status: res.status,
                      message: msg
                    })
                  })
                  Queue.endUnsafe(queue)
                }
                return
              }
              if (!res.body) {
                throw new PsionicCsmError({
                  code: "malformed_response",
                  message: "Streaming /v1/speak response missing ReadableStream body."
                })
              }

              const reader = res.body.getReader()
              let headerBuf = new Uint8Array(0)
              let headerStripped = false
              let oddByte: number | null = null
              let chunkIndex = 0

              for (;;) {
                const { done, value } = await reader.read()
                if (done) break
                if (!value || value.byteLength === 0) continue

                let pcmSlice: Uint8Array = value
                if (!headerStripped) {
                  const merged = new Uint8Array(headerBuf.byteLength + value.byteLength)
                  merged.set(headerBuf, 0)
                  merged.set(value, headerBuf.byteLength)
                  if (merged.byteLength < PSIONIC_CSM_WAV_HEADER_BYTES) {
                    headerBuf = merged
                    continue
                  }
                  const magic = String.fromCharCode(
                    merged[0] ?? 0,
                    merged[1] ?? 0,
                    merged[2] ?? 0,
                    merged[3] ?? 0
                  )
                  if (magic !== "RIFF") {
                    throw new PsionicCsmError({
                      code: "malformed_response",
                      message: "Streaming /v1/speak missing 44-byte RIFF WAV header."
                    })
                  }
                  headerStripped = true
                  headerBuf = new Uint8Array(0)
                  pcmSlice = merged.subarray(PSIONIC_CSM_WAV_HEADER_BYTES)
                }

                if (oddByte !== null) {
                  const joined = new Uint8Array(1 + pcmSlice.byteLength)
                  joined[0] = oddByte
                  joined.set(pcmSlice, 1)
                  pcmSlice = joined
                  oddByte = null
                }

                if ((pcmSlice.byteLength & 1) === 1) {
                  oddByte = pcmSlice[pcmSlice.byteLength - 1] ?? 0
                  pcmSlice = pcmSlice.subarray(0, pcmSlice.byteLength - 1)
                }

                if (pcmSlice.byteLength >= 2 && !closed) {
                  const pcm16 = decodeLittleEndianPcm16(pcmSlice)
                  Queue.offerUnsafe(queue, {
                    _tag: "chunk",
                    chunk: {
                      pcm16,
                      pcmFloat32: pcm16ToFloat32(pcm16),
                      byteLength: pcmSlice.byteLength,
                      sampleRateHz: PSIONIC_CSM_SAMPLE_RATE_HZ,
                      chunkIndex: chunkIndex++,
                      elapsedMs: performance.now() - startedAt
                    }
                  })
                }
              }

              if (!closed) {
                Queue.endUnsafe(queue)
              }
            } catch (err) {
              if (!closed) {
                if (abortedByCaller) {
                  Queue.offerUnsafe(queue, {
                    _tag: "error",
                    error: mapUnknownFetchError(err, true, "POST /v1/speak (stream)")
                  })
                } else if (!controller.signal.aborted) {
                  Queue.offerUnsafe(queue, {
                    _tag: "error",
                    error: mapUnknownFetchError(err, false, "POST /v1/speak (stream)")
                  })
                }
                Queue.endUnsafe(queue)
              }
            } finally {
              request.signal?.removeEventListener("abort", onExternalAbort)
            }
          })()

          return {
            abort: () => {
              closed = true
              request.signal?.removeEventListener("abort", onExternalAbort)
              controller.abort()
            }
          }
        }),
        (handle) => Effect.sync(() => handle.abort())
      )
    )

    return events.pipe(
      Stream.mapEffect((ev) =>
        ev._tag === "chunk" ? Effect.succeed(ev.chunk) : Effect.fail(ev.error)
      )
    )
  }

  const setLora = Effect.fn("PsionicCsmClient.setLora")(function* (
    request: PsionicCsmLoraRequest
  ) {
    let bodyObj: Record<string, unknown>
    if (request.action === "load") {
      const cleanPath = request.path.trim()
      if (cleanPath.length === 0) {
        return yield* Effect.fail(
          new PsionicCsmError({
            code: "invalid_request",
            message: "PsionicCsmClient.setLora(load) requires a non-empty adapter path."
          })
        )
      }
      bodyObj = {
        action: "load",
        path: cleanPath,
        scale: clampPsionicCsmLoraScale(request.scale ?? 1.0)
      }
      if (request.id !== undefined) bodyObj["id"] = request.id
    } else if (request.action === "scale") {
      bodyObj = {
        action: "scale",
        scale: clampPsionicCsmLoraScale(request.scale)
      }
    } else {
      bodyObj = { action: "unload" }
    }

    return yield* runAbortable("POST /v1/lora", undefined, Math.min(defaultTimeoutMs, 10_000), async (signal) => {
      const res = await fetchFn(`${baseUrl}/v1/lora`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyObj),
        signal
      })
      if (!res.ok) {
        throw new PsionicCsmError({
          code: "http_error",
          status: res.status,
          message: await readErrorMessage(res)
        })
      }
      const raw = (await res.json()) as Record<string, unknown>
      return {
        ok: Boolean(raw["ok"]),
        action: request.action,
        activeLoraId: typeof raw["active_lora_id"] === "string" ? raw["active_lora_id"] : null,
        activeLoraPath: typeof raw["active_lora_path"] === "string" ? raw["active_lora_path"] : null,
        scale: clampPsionicCsmLoraScale(typeof raw["scale"] === "number" ? raw["scale"] : 0),
        loraPairs: typeof raw["lora_pairs"] === "number" ? raw["lora_pairs"] : 0,
        elapsedMs: typeof raw["elapsed_ms"] === "number" ? raw["elapsed_ms"] : 0
      } satisfies PsionicCsmLoraResponse
    })
  })

  const smartTurn = Effect.fn("PsionicCsmClient.smartTurn")(function* (
    request: PsionicCsmSmartTurnRequest
  ) {
    if (!request.wavBytes && !request.audioBase64 && !request.audioPath) {
      return yield* Effect.fail(
        new PsionicCsmError({
          code: "invalid_request",
          message: "PsionicCsmClient.smartTurn requires wavBytes, audioBase64, or audioPath."
        })
      )
    }

    return yield* runAbortable(
      "POST /v1/smart-turn",
      request.signal,
      Math.min(defaultTimeoutMs, 10_000),
      async (signal) => {
        const init: RequestInit = request.wavBytes
          ? {
              method: "POST",
              headers: { "Content-Type": "audio/wav" },
              body: request.wavBytes as BodyInit,
              signal
            }
          : {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ...(request.audioBase64 !== undefined ? { audio_base64: request.audioBase64 } : {}),
                ...(request.audioPath !== undefined ? { audio_path: request.audioPath } : {})
              }),
              signal
            }

        const res = await fetchFn(`${baseUrl}/v1/smart-turn`, init)
        if (!res.ok) {
          throw new PsionicCsmError({
            code: "http_error",
            status: res.status,
            message: await readErrorMessage(res)
          })
        }
        const raw = (await res.json()) as Record<string, unknown>
        return {
          ok: Boolean(raw["ok"]),
          prediction: raw["prediction"] === 1 ? 1 : 0,
          probability: typeof raw["probability"] === "number" ? raw["probability"] : 0,
          melMs: typeof raw["mel_ms"] === "number" ? raw["mel_ms"] : 0,
          inferMs: typeof raw["infer_ms"] === "number" ? raw["infer_ms"] : 0,
          totalMs: typeof raw["total_ms"] === "number" ? raw["total_ms"] : 0
        } satisfies PsionicCsmSmartTurnResponse
      }
    )
  })

  const cancel = Effect.fn("PsionicCsmClient.cancel")(function* () {
    yield* runAbortable("POST /v1/cancel", undefined, 2_000, async (signal) => {
      const res = await fetchFn(`${baseUrl}/v1/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        signal
      })
      if (!res.ok) {
        throw new PsionicCsmError({
          code: "http_error",
          status: res.status,
          message: await readErrorMessage(res)
        })
      }
    })
  })

  return {
    baseUrl,
    health,
    speakWav,
    speakStream,
    setLora,
    smartTurn,
    cancel
  }
}

export class PsionicCsmClientService extends Context.Service<
  PsionicCsmClientService,
  PsionicCsmClient
>()("@openagentsinc/voice/PsionicCsmClientService") {}

export const makePsionicCsmClientLayer = (
  config?: PsionicCsmClientConfig
): Layer.Layer<PsionicCsmClientService> =>
  Layer.succeed(PsionicCsmClientService, makePsionicCsmClient(config))
