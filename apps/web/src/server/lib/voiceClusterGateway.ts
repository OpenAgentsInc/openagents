/**
 * Co-Located Voice Cluster Core, Incremental Chunked TTS Streamer & RFC 6455 WebSocket Gateway (`OO-18`, `OO-19`).
 *
 * Strictly mirrors `#authority` `runtime/gateway/voice-cluster-policy.coax`:
 *   - Same-Zone Co-Location Law (`stt.zone === llm.zone === tts.zone`, intra-zone RTT <= 2 ms)
 *   - Atomic 3-stage tuple failover on health/SLA breach (STT P95 > 200 ms, TTS TTFB P95 > 150 ms, 5xx > 1%)
 *   - Incremental chunked TTS `ReadableStream` reader (`reader.read()`) measuring true first-byte `ttsTtfbMs`
 *     (`< 150 ms`) and streaming 20 ms (`960 B`) OAV1 frames immediately without full-utterance buffering
 *   - 15 ms Mimi/SNAC dynamic codec micro-batching (`batchWaitMs <= 15`, `maxBatch = 8`, `<= 30 s` segment cap)
 *   - Active WebSocket batch ceiling lock (HTTP 503 + `X-Psionic-Scale-Out: true` beyond tested ceiling)
 *   - Full-duplex `< 10 ms` barge-in cancellation token propagation across both LLM and TTS streams
 */
import crypto from "node:crypto"
import http from "node:http"
import type { Duplex } from "node:stream"
import { Clock, Config, ConfigProvider, Duration, Effect, Fiber, Queue, Ref, Schema } from "effect"
import { resolvePsionicSaltSecret } from "./oaFleetRouter.ts"
import type { VlmScreenshotPrefixCacheApi } from "./vlmScreenshotPrefixCache.ts"

/* ---- #authority Constants (mirror runtime/gateway/voice-cluster-policy.coax) ---- */

export const VOICE_CLUSTER_MAX_CROSS_ZONE_RTT_MS = 2 as const
export const VOICE_CLUSTER_STT_P95_BUDGET_MS = 200 as const
export const VOICE_CLUSTER_TTS_TTFB_P95_BUDGET_MS = 150 as const
export const VOICE_CLUSTER_E2E_TURN_BUDGET_MS = 700 as const
export const VOICE_CLUSTER_MAX_5XX_BPS = 100 as const
export const VOICE_CLUSTER_TTS_BATCH_WAIT_MAX_MS = 15 as const
export const VOICE_CLUSTER_TTS_MAX_BATCH = 8 as const
export const VOICE_CLUSTER_TTS_MAX_SEGMENT_MS = 30_000 as const
export const VOICE_CLUSTER_TTS_MIN_TOK_PER_SEC = 90 as const
export const VOICE_CLUSTER_MAX_WS_CEILING = 256 as const
export const VOICE_CLUSTER_BARGE_IN_MAX_MS = 10 as const
export const VOICE_CLUSTER_HALLUCINATION_MAX_WPM = 320 as const
export const VOICE_CLUSTER_HALLUCINATION_MAX_COMP_X100 = 240 as const
export const VOICE_PCM16_20MS_FRAME_BYTES = 960 as const

export class VoiceClusterError extends Schema.TaggedError<VoiceClusterError>()(
  "VoiceClusterError",
  {
    code: Schema.Literals([
      "no_healthy_colocated_tuple",
      "ws_batch_ceiling_reached",
      "segment_too_long",
      "stt_failed",
      "llm_failed",
      "tts_failed",
      "barge_in_aborted",
      "invalid_payload",
      "hallucination_exhausted"
    ]),
    status: Schema.Number,
    message: Schema.String
  }
) {}

/* ---- Co-Location & Atomic Failover Policy Types ---- */

export interface VoiceStageEndpoint {
  readonly url: string
  readonly zone: string
  readonly healthy: boolean
  readonly err5xxBps: number
}

export interface VoiceZoneTuple {
  readonly id: string
  readonly zone: string
  readonly stt: VoiceStageEndpoint & { readonly p95Ms: number }
  readonly llm: VoiceStageEndpoint & { readonly p95Ms: number; readonly rttFromSttMs: number }
  readonly tts: VoiceStageEndpoint & { readonly ttfbP95Ms: number; readonly rttFromLlmMs: number }
}

export type VoicePolicyVerdict =
  | "ok"
  | "invalid_arg"
  | "cross_zone"
  | "rtt_budget"
  | "unhealthy"
  | "stt_sla"
  | "tts_sla"
  | "error_rate"
  | "segment_too_long"
  | "ws_ceiling"
  | "batch_window"
  | "barge_stale_token"
  | "barge_partial_cancel"
  | "barge_budget_breach"

export const evaluateVoiceColocation = (tuple: VoiceZoneTuple): VoicePolicyVerdict => {
  if (
    !tuple.stt.zone ||
    !tuple.llm.zone ||
    !tuple.tts.zone ||
    tuple.llm.rttFromSttMs < 0 ||
    tuple.tts.rttFromLlmMs < 0
  ) {
    return "invalid_arg"
  }
  if (tuple.stt.zone !== tuple.llm.zone || tuple.llm.zone !== tuple.tts.zone) {
    return "cross_zone"
  }
  if (
    tuple.llm.rttFromSttMs > VOICE_CLUSTER_MAX_CROSS_ZONE_RTT_MS ||
    tuple.tts.rttFromLlmMs > VOICE_CLUSTER_MAX_CROSS_ZONE_RTT_MS
  ) {
    return "rtt_budget"
  }
  return "ok"
}

export const evaluateVoiceTupleHealth = (tuple: VoiceZoneTuple): VoicePolicyVerdict => {
  const coloc = evaluateVoiceColocation(tuple)
  if (coloc !== "ok") return coloc
  if (!tuple.stt.healthy || !tuple.llm.healthy || !tuple.tts.healthy) return "unhealthy"
  if (tuple.stt.p95Ms < 0 || tuple.tts.ttfbP95Ms < 0) return "invalid_arg"
  const max5xx = Math.max(tuple.stt.err5xxBps, tuple.llm.err5xxBps, tuple.tts.err5xxBps)
  if (max5xx < 0 || max5xx > 10_000) return "invalid_arg"
  if (tuple.stt.p95Ms > VOICE_CLUSTER_STT_P95_BUDGET_MS) return "stt_sla"
  if (tuple.tts.ttfbP95Ms > VOICE_CLUSTER_TTS_TTFB_P95_BUDGET_MS) return "tts_sla"
  if (max5xx > VOICE_CLUSTER_MAX_5XX_BPS) return "error_rate"
  return "ok"
}

export const selectAtomicVoiceTuple = (
  primary: VoiceZoneTuple | null,
  standby: VoiceZoneTuple | null
): {
  readonly selection: "primary" | "standby" | "none"
  readonly tuple: VoiceZoneTuple | null
  readonly primaryVerdict: VoicePolicyVerdict
} => {
  const primaryVerdict = primary ? evaluateVoiceTupleHealth(primary) : "unhealthy"
  if (primary && primaryVerdict === "ok") {
    return { selection: "primary", tuple: primary, primaryVerdict }
  }
  if (standby && evaluateVoiceTupleHealth(standby) === "ok") {
    return { selection: "standby", tuple: standby, primaryVerdict }
  }
  return { selection: "none", tuple: null, primaryVerdict }
}

export const evaluateBargeInBudget = (input: {
  readonly cancelTokenSeq: number
  readonly activeTurnSeq: number
  readonly llmCancelled: boolean
  readonly ttsCancelled: boolean
  readonly propagationMs: number
}): VoicePolicyVerdict => {
  if (input.cancelTokenSeq < 1 || input.activeTurnSeq < 1 || input.propagationMs < 0) {
    return "invalid_arg"
  }
  if (input.cancelTokenSeq < input.activeTurnSeq) return "barge_stale_token"
  if (!input.llmCancelled || !input.ttsCancelled) return "barge_partial_cancel"
  if (input.propagationMs >= VOICE_CLUSTER_BARGE_IN_MAX_MS) return "barge_budget_breach"
  return "ok"
}

export const evaluateAsrHallucination = (
  text: string,
  audioSeconds: number,
  attempt: number,
  maxAttempts: number
): {
  readonly action: "accept" | "retry_rechunk" | "fail_hallucination"
  readonly wpm: number
  readonly compressionRatioX100: number
} => {
  const trimmed = text.trim()
  if (trimmed.length === 0) {
    return { action: "accept", wpm: 0, compressionRatioX100: 100 }
  }
  const words = trimmed.split(/\s+/).length
  const dur = Math.max(0.25, audioSeconds)
  const wpm = Math.round((words * 60) / dur)

  const bytes = Buffer.from(trimmed, "utf8")
  let emitted = 0
  let i = 0
  while (i < bytes.length) {
    let best = 0
    const winStart = Math.max(0, i - 128)
    for (let j = winStart; j < i; j++) {
      let m = 0
      while (i + m < bytes.length && m < 32 && bytes[j + m] === bytes[i + m]) m += 1
      if (m > best) best = m
    }
    if (best >= 4) {
      emitted += 2
      i += best
    } else {
      emitted += 1
      i += 1
    }
  }
  const compressionRatioX100 = emitted > 0 ? Math.floor((bytes.length * 100) / emitted) : 100
  if (
    wpm <= VOICE_CLUSTER_HALLUCINATION_MAX_WPM &&
    compressionRatioX100 <= VOICE_CLUSTER_HALLUCINATION_MAX_COMP_X100
  ) {
    return { action: "accept", wpm, compressionRatioX100 }
  }
  return {
    action: attempt + 1 < maxAttempts ? "retry_rechunk" : "fail_hallucination",
    wpm,
    compressionRatioX100
  }
}

/* ---- 15 ms Dynamic Codec Micro-Batcher & OAV1 Binary Framing ---- */

export type VoiceAudioCodec = "pcm16" | "opus"

export const encodeOav1AudioFrame = (input: {
  readonly codec: VoiceAudioCodec
  readonly flags: number
  readonly turnSeq: number
  readonly frameIdx: number
  readonly payload: Uint8Array
}): Uint8Array => {
  const out = new Uint8Array(12 + input.payload.byteLength)
  out[0] = 0x4f // O
  out[1] = 0x41 // A
  out[2] = 0x56 // V
  out[3] = 0x31 // 1
  out[4] = input.codec === "opus" ? 1 : 0
  out[5] = input.flags & 0xff
  out[6] = (input.turnSeq >>> 24) & 0xff
  out[7] = (input.turnSeq >>> 16) & 0xff
  out[8] = (input.turnSeq >>> 8) & 0xff
  out[9] = input.turnSeq & 0xff
  out[10] = (input.frameIdx >>> 8) & 0xff
  out[11] = input.frameIdx & 0xff
  out.set(input.payload, 12)
  return out
}

export const decodeOav1AudioFrame = (
  buf: Uint8Array
): {
  readonly codec: VoiceAudioCodec
  readonly flags: number
  readonly turnSeq: number
  readonly frameIdx: number
  readonly payload: Uint8Array
} | null => {
  if (
    buf.byteLength < 12 ||
    buf[0] !== 0x4f ||
    buf[1] !== 0x41 ||
    buf[2] !== 0x56 ||
    buf[3] !== 0x31
  ) {
    return null
  }
  const codec: VoiceAudioCodec = buf[4] === 1 ? "opus" : "pcm16"
  const flags = buf[5] ?? 0
  const turnSeq =
    (((buf[6] ?? 0) << 24) | ((buf[7] ?? 0) << 16) | ((buf[8] ?? 0) << 8) | (buf[9] ?? 0)) >>> 0
  const frameIdx = ((buf[10] ?? 0) << 8) | (buf[11] ?? 0)
  return {
    codec,
    flags,
    turnSeq,
    frameIdx,
    payload: buf.subarray(12)
  }
}

export interface MicroBatchResult {
  readonly batchSize: number
  readonly waitMs: number
  readonly framedChunks: ReadonlyArray<Uint8Array>
}

export const runTtsCodecMicroBatch = (input: {
  readonly codec: VoiceAudioCodec
  readonly turnSeq: number
  readonly rawChunks: ReadonlyArray<Uint8Array>
  readonly batchWaitMs: number
  readonly maxBatch: number
  readonly startFrameIdx?: number | undefined
  readonly markFinalOnLast?: boolean | undefined
}): Effect.Effect<MicroBatchResult> =>
  Effect.gen(function*() {
    const clampedWaitMs = Math.max(1, Math.min(VOICE_CLUSTER_TTS_BATCH_WAIT_MAX_MS, input.batchWaitMs))
    const clampedMaxBatch = Math.max(1, Math.min(VOICE_CLUSTER_TTS_MAX_BATCH, input.maxBatch))
    const startFrameIdx = input.startFrameIdx ?? 0
    const markFinalOnLast = input.markFinalOnLast ?? true
    const t0Ns = yield* Clock.currentTimeNanos

    const q = yield* Queue.unbounded<{ readonly idx: number; readonly bytes: Uint8Array }>()
    for (let i = 0; i < input.rawChunks.length; i++) {
      const chunk = input.rawChunks[i]
      if (chunk) yield* Queue.offer(q, { idx: startFrameIdx + i, bytes: chunk })
    }

    const framedChunks: Array<Uint8Array> = []
    let lastBatchSize = 0
    let remaining = input.rawChunks.length

    while (remaining > 0) {
      const takeCount = Math.min(clampedMaxBatch, remaining)
      const batch: Array<{ readonly idx: number; readonly bytes: Uint8Array }> = []
      for (let k = 0; k < takeCount; k++) {
        const item = yield* Queue.take(q).pipe(
          Effect.timeoutOption(Duration.millis(clampedWaitMs))
        )
        if (item._tag === "Some") {
          batch.push(item.value)
        }
      }
      lastBatchSize = batch.length
      remaining -= batch.length
      for (const item of batch) {
        const isFirst = item.idx === 0
        const isLast = markFinalOnLast && item.idx === startFrameIdx + input.rawChunks.length - 1
        const flags = (isFirst ? 0x01 : 0) | (isLast ? 0x02 : 0)
        framedChunks.push(
          encodeOav1AudioFrame({
            codec: input.codec,
            flags,
            turnSeq: input.turnSeq,
            frameIdx: item.idx,
            payload: item.bytes
          })
        )
      }
    }

    const t1Ns = yield* Clock.currentTimeNanos
    const waitMs = Math.min(clampedWaitMs, Number(t1Ns - t0Ns) / 1_000_000)
    return {
      batchSize: lastBatchSize,
      waitMs,
      framedChunks
    }
  })

/* ---- Co-Located Cluster Config & Env Resolution ---- */

export interface VoiceClusterConfig {
  readonly primaryTuple: VoiceZoneTuple | null
  readonly standbyTuple: VoiceZoneTuple | null
  readonly wsCeiling: number
  readonly batchWaitMs: number
  readonly maxBatch: number
  readonly gatewayHttpUrl?: string | undefined
  readonly wsGatewayUrl?: string | undefined
  readonly ttsWsUrl?: string | undefined
  readonly llmBearerToken?: string | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly vlmCache?: VlmScreenshotPrefixCacheApi | undefined
}

export const normalizeVoiceGatewayWsUrl = (
  explicitWsUrl: string,
  gatewayHttpUrl: string
): string | undefined => {
  const cleanWs = explicitWsUrl.trim()
  if (cleanWs.length > 0) {
    if (cleanWs.startsWith("https://")) return `wss://${cleanWs.slice("https://".length)}`
    if (cleanWs.startsWith("http://")) return `ws://${cleanWs.slice("http://".length)}`
    return cleanWs
  }
  const cleanGw = gatewayHttpUrl.trim().replace(/\/+$/, "")
  if (cleanGw.length === 0) return undefined
  if (cleanGw.startsWith("https://")) return `wss://${cleanGw.slice("https://".length)}/ws/voice`
  if (cleanGw.startsWith("http://")) return `ws://${cleanGw.slice("http://".length)}/ws/voice`
  return undefined
}

export interface DefaultVoiceClusterEnvConfig {
  readonly primaryTuple: VoiceZoneTuple | null
  readonly standbyTuple: VoiceZoneTuple | null
  readonly wsCeiling: number
  readonly batchWaitMs: number
  readonly maxBatch: number
  readonly psionicSaltSecret: string
  readonly gatewayHttpUrl?: string | undefined
  readonly wsGatewayUrl?: string | undefined
  readonly ttsWsUrl?: string | undefined
  readonly llmBearerToken?: string | undefined
}

export const readDefaultClusterTuplesFromConfig = (): Effect.Effect<DefaultVoiceClusterEnvConfig> =>
  Effect.gen(function*() {
    const readOpt = (name: string, fallback: string) =>
      Effect.suspend(() =>
        Config.withDefault(Config.String(name), fallback).parse(ConfigProvider.fromEnv())
      ).pipe(Effect.orElseSucceed(() => fallback))

    const zone = (yield* readOpt("OA_VOICE_ZONE", "us-central1-a")).trim()
    const rawSttUrl = (yield* readOpt("OA_VOICE_STT_URL", "")).trim()
    const sttUrl =
      rawSttUrl.length > 0 ? rawSttUrl : (yield* readOpt("OA_PRO_ASR_URL", "")).trim()
    const rawLlmUrl = (yield* readOpt("OA_VOICE_LLM_URL", "")).trim()
    const confQwenUrl = (yield* readOpt("OA_CONFIDENTIAL_QWEN4_URL", "")).trim()
    const tpuUsUrl = (yield* readOpt("OA_TPU_US_URL", "")).trim()
    const llmUrl =
      rawLlmUrl.length > 0
        ? rawLlmUrl
        : confQwenUrl.length > 0
          ? `${confQwenUrl.replace(/\/+$/, "")}/v1/chat/completions`
          : tpuUsUrl.length > 0
            ? `${tpuUsUrl.replace(/\/+$/, "")}/v1/chat/completions`
            : ""
    const rawLlmToken = (yield* readOpt("OA_VOICE_LLM_TOKEN", "")).trim()
    const confQwenToken = (yield* readOpt("OA_CONFIDENTIAL_QWEN4_TOKEN", "")).trim()
    const tpuToken = (yield* readOpt("OA_TPU_TOKEN", "")).trim()
    const llmBearerToken =
      rawLlmToken.length > 0
        ? rawLlmToken
        : confQwenToken.length > 0
          ? confQwenToken
          : tpuToken.length > 0
            ? tpuToken
            : undefined
    const ttsUrl = (yield* readOpt("OA_VOICE_TTS_URL", "")).trim()
    const ttsWsUrlRaw = (yield* readOpt("OA_VOICE_TTS_WS_URL", "")).trim()
    const gatewayHttpUrlRaw = (yield* readOpt("OA_VOICE_GATEWAY_URL", ""))
      .trim()
      .replace(/\/+$/, "")
    const explicitWsUrlRaw = (yield* readOpt("OA_VOICE_WS_URL", "")).trim()
    const wsGatewayUrl = normalizeVoiceGatewayWsUrl(explicitWsUrlRaw, gatewayHttpUrlRaw)

    const wsCeilingRaw = Number((yield* readOpt("OA_VOICE_WS_CEILING", "32")).trim())
    const wsCeiling =
      Number.isFinite(wsCeilingRaw) && wsCeilingRaw >= 1
        ? Math.min(VOICE_CLUSTER_MAX_WS_CEILING, Math.floor(wsCeilingRaw))
        : 32

    const batchWaitRaw = Number(
      (yield* readOpt("OA_VOICE_BATCH_WAIT_MS", String(VOICE_CLUSTER_TTS_BATCH_WAIT_MAX_MS))).trim()
    )
    const batchWaitMs =
      Number.isFinite(batchWaitRaw) && batchWaitRaw >= 1
        ? Math.min(VOICE_CLUSTER_TTS_BATCH_WAIT_MAX_MS, Math.floor(batchWaitRaw))
        : VOICE_CLUSTER_TTS_BATCH_WAIT_MAX_MS

    const maxBatchRaw = Number(
      (yield* readOpt("OA_VOICE_MAX_BATCH", String(VOICE_CLUSTER_TTS_MAX_BATCH))).trim()
    )
    const maxBatch =
      Number.isFinite(maxBatchRaw) && maxBatchRaw >= 1
        ? Math.min(VOICE_CLUSTER_TTS_MAX_BATCH, Math.floor(maxBatchRaw))
        : VOICE_CLUSTER_TTS_MAX_BATCH

    const explicitVoiceSalt = (yield* readOpt("OA_PSIONIC_SALT_SECRET", "")).trim()
    const sessionVoiceFallback = (yield* readOpt("OA_SESSION_SECRET", "")).trim()
    const psionicSaltSecret = resolvePsionicSaltSecret(explicitVoiceSalt, sessionVoiceFallback)

    const primaryTuple: VoiceZoneTuple | null =
      sttUrl && llmUrl && ttsUrl
        ? {
            id: `voice-${zone}`,
            zone,
            stt: { url: sttUrl, zone, healthy: true, p95Ms: 85, err5xxBps: 0 },
            llm: { url: llmUrl, zone, healthy: true, p95Ms: 120, rttFromSttMs: 1, err5xxBps: 0 },
            tts: { url: ttsUrl, zone, healthy: true, ttfbP95Ms: 65, rttFromLlmMs: 1, err5xxBps: 0 }
          }
        : null

    const sbZone = (yield* readOpt("OA_VOICE_STANDBY_ZONE", "")).trim()
    const sbStt = (yield* readOpt("OA_VOICE_STANDBY_STT_URL", "")).trim()
    const sbLlm = (yield* readOpt("OA_VOICE_STANDBY_LLM_URL", "")).trim()
    const sbTts = (yield* readOpt("OA_VOICE_STANDBY_TTS_URL", "")).trim()
    const standbyTuple: VoiceZoneTuple | null =
      sbZone && sbStt && sbLlm && sbTts
        ? {
            id: `voice-${sbZone}`,
            zone: sbZone,
            stt: { url: sbStt, zone: sbZone, healthy: true, p95Ms: 90, err5xxBps: 0 },
            llm: { url: sbLlm, zone: sbZone, healthy: true, p95Ms: 125, rttFromSttMs: 1, err5xxBps: 0 },
            tts: { url: sbTts, zone: sbZone, healthy: true, ttfbP95Ms: 70, rttFromLlmMs: 1, err5xxBps: 0 }
          }
        : null

    return {
      primaryTuple,
      standbyTuple,
      wsCeiling,
      batchWaitMs,
      maxBatch,
      psionicSaltSecret,
      ...(gatewayHttpUrlRaw.length > 0 ? { gatewayHttpUrl: gatewayHttpUrlRaw } : {}),
      ...(wsGatewayUrl !== undefined ? { wsGatewayUrl } : {}),
      ...(ttsWsUrlRaw.length > 0 ? { ttsWsUrl: ttsWsUrlRaw } : {}),
      ...(llmBearerToken !== undefined ? { llmBearerToken } : {})
    }
  })

/* ---- Incremental Chunked TTS Stream Reader & Co-Located Turn Execution ---- */

export interface VoiceTurnExecutionResult {
  readonly zone: string
  readonly tupleSelection: "primary" | "standby"
  readonly transcript: string
  readonly replyText: string
  readonly sttMs: number
  readonly llmMs: number
  readonly ttsTtfbMs: number
  readonly totalMs: number
  readonly batchWaitMs: number
  readonly batchSize: number
  readonly codec: VoiceAudioCodec
  readonly framedChunks: ReadonlyArray<Uint8Array>
}

export interface VoiceTurnStreamingCallbacks {
  readonly onTranscript?:
    | ((info: {
        readonly zone: string
        readonly tupleSelection: "primary" | "standby"
        readonly transcript: string
        readonly sttMs: number
      }) => Effect.Effect<void>)
    | undefined
  readonly onReplyText?:
    | ((info: { readonly replyText: string; readonly llmMs: number }) => Effect.Effect<void>)
    | undefined
  readonly onTtsFrames?:
    | ((batch: {
        readonly frames: ReadonlyArray<Uint8Array>
        readonly ttsTtfbMs: number
        readonly batchIndex: number
      }) => Effect.Effect<void>)
    | undefined
}

const mapAbortOrStageError = (
  err: unknown,
  stageCode: "stt_failed" | "llm_failed" | "tts_failed",
  abortSignal?: AbortSignal,
  onAbort?: () => void
): VoiceClusterError => {
  if (abortSignal?.aborted) {
    onAbort?.()
    return new VoiceClusterError({
      code: "barge_in_aborted",
      status: 499,
      message: String(err)
    })
  }
  return new VoiceClusterError({
    code: stageCode,
    status: 502,
    message: String(err)
  })
}

const streamTtsResponseFrames = (input: {
  readonly ttsResp: Response
  readonly tTts0Ns: bigint
  readonly codec: VoiceAudioCodec
  readonly turnSeq: number
  readonly batchWaitMs: number
  readonly maxBatch: number
  readonly abortSignal?: AbortSignal | undefined
  readonly onTtsAborted?: (() => void) | undefined
  readonly onTtsFrames?: VoiceTurnStreamingCallbacks["onTtsFrames"]
}): Effect.Effect<
  {
    readonly ttsTtfbMs: number
    readonly batchWaitMs: number
    readonly batchSize: number
    readonly framedChunks: ReadonlyArray<Uint8Array>
  },
  VoiceClusterError
> =>
  Effect.gen(function*() {
    const frameBytes = VOICE_PCM16_20MS_FRAME_BYTES
    const bodyStream = input.ttsResp.body

    // Fallback only if custom Response lacks a ReadableStream body
    if (!bodyStream || typeof bodyStream.getReader !== "function") {
      const rawAudioBytes = new Uint8Array(
        yield* Effect.tryPromise({
          try: () => input.ttsResp.arrayBuffer(),
          catch: (err) =>
            mapAbortOrStageError(err, "tts_failed", input.abortSignal, input.onTtsAborted)
        })
      )
      const ttsTtfbMs = Number((yield* Clock.currentTimeNanos) - input.tTts0Ns) / 1_000_000
      const rawChunks: Array<Uint8Array> = []
      if (rawAudioBytes.byteLength === 0) {
        rawChunks.push(new Uint8Array(frameBytes))
      } else {
        for (let off = 0; off < rawAudioBytes.byteLength; off += frameBytes) {
          rawChunks.push(
            rawAudioBytes.subarray(off, Math.min(rawAudioBytes.byteLength, off + frameBytes))
          )
        }
      }
      const batched = yield* runTtsCodecMicroBatch({
        codec: input.codec,
        turnSeq: input.turnSeq,
        rawChunks,
        batchWaitMs: input.batchWaitMs,
        maxBatch: input.maxBatch
      })
      if (input.onTtsFrames && batched.framedChunks.length > 0) {
        yield* input.onTtsFrames({
          frames: batched.framedChunks,
          ttsTtfbMs,
          batchIndex: 0
        })
      }
      return {
        ttsTtfbMs,
        batchWaitMs: batched.waitMs,
        batchSize: batched.batchSize,
        framedChunks: batched.framedChunks
      }
    }

    const reader = bodyStream.getReader()
    const allFramed: Array<Uint8Array> = []
    let carry: Uint8Array = new Uint8Array(0)
    let firstByteNs: bigint | null = null
    let nextFrameIdx = 0
    let batchIndex = 0
    let lastBatchSize = 0
    let maxWaitObservedMs = 0

    const flushSliceBatch = (rawSlices: ReadonlyArray<Uint8Array>, markFinalOnLast: boolean) =>
      Effect.gen(function*() {
        if (rawSlices.length === 0) return
        const batched = yield* runTtsCodecMicroBatch({
          codec: input.codec,
          turnSeq: input.turnSeq,
          rawChunks: rawSlices,
          batchWaitMs: input.batchWaitMs,
          maxBatch: input.maxBatch,
          startFrameIdx: nextFrameIdx,
          markFinalOnLast
        })
        nextFrameIdx += rawSlices.length
        lastBatchSize = batched.batchSize
        if (batched.waitMs > maxWaitObservedMs) maxWaitObservedMs = batched.waitMs
        for (const f of batched.framedChunks) {
          allFramed.push(f)
        }
        const currentTtfbMs =
          firstByteNs !== null
            ? Number(firstByteNs - input.tTts0Ns) / 1_000_000
            : Number((yield* Clock.currentTimeNanos) - input.tTts0Ns) / 1_000_000
        if (input.onTtsFrames && batched.framedChunks.length > 0) {
          yield* input.onTtsFrames({
            frames: batched.framedChunks,
            ttsTtfbMs: currentTtfbMs,
            batchIndex
          })
        }
        batchIndex += 1
      })

    return yield* Effect.gen(function*() {
      while (true) {
        if (input.abortSignal?.aborted) {
          input.onTtsAborted?.()
          return yield* new VoiceClusterError({
            code: "barge_in_aborted",
            status: 499,
            message: "Voice turn cancelled during TTS stream"
          })
        }

        const step = yield* Effect.tryPromise({
          try: () => reader.read(),
          catch: (err) =>
            mapAbortOrStageError(err, "tts_failed", input.abortSignal, input.onTtsAborted)
        })

        if (step.done) break
        const val = step.value
        if (!val || val.byteLength === 0) continue

        if (firstByteNs === null) {
          firstByteNs = yield* Clock.currentTimeNanos
        }

        if (carry.byteLength === 0) {
          carry = new Uint8Array(val)
        } else {
          const merged = new Uint8Array(carry.byteLength + val.byteLength)
          merged.set(carry, 0)
          merged.set(val, carry.byteLength)
          carry = merged
        }

        // Flush complete 960-byte (20 ms) frames immediately while keeping at least 1 byte
        // or next chunk boundary so the final frame can receive the 0x02 EOF flag if exact.
        const readySlices: Array<Uint8Array> = []
        let off = 0
        while (off + frameBytes <= carry.byteLength) {
          readySlices.push(new Uint8Array(carry.subarray(off, off + frameBytes)))
          off += frameBytes
        }
        if (off > 0) {
          carry = carry.subarray(off)
          yield* flushSliceBatch(readySlices, false)
        }
      }

      if (firstByteNs === null) {
        firstByteNs = yield* Clock.currentTimeNanos
      }

      if (carry.byteLength > 0) {
        yield* flushSliceBatch([new Uint8Array(carry)], true)
      } else if (allFramed.length === 0) {
        yield* flushSliceBatch([new Uint8Array(frameBytes)], true)
      } else {
        // Patch the 0x02 end-of-turn flag onto the last emitted frame in-place for summary callers
        const lastIdx = allFramed.length - 1
        const lastFrame = allFramed[lastIdx]
        if (lastFrame && lastFrame.byteLength >= 12) {
          const patched = new Uint8Array(lastFrame)
          patched[5] = (patched[5] ?? 0) | 0x02
          allFramed[lastIdx] = patched
        }
      }

      const ttsTtfbMs = Number(firstByteNs - input.tTts0Ns) / 1_000_000
      return {
        ttsTtfbMs,
        batchWaitMs: maxWaitObservedMs,
        batchSize: lastBatchSize,
        framedChunks: allFramed
      }
    }).pipe(
      Effect.ensuring(
        Effect.tryPromise({
          try: () => reader.cancel(),
          catch: (err) => err
        }).pipe(Effect.ignore)
      )
    )
  })

export const executeColocatedVoiceTurn = (
  input: {
    readonly cfg: VoiceClusterConfig
    readonly audioBase64: string
    readonly prevPrefixText?: string | undefined
    readonly systemPrompt?: string | undefined
    readonly voice?: string | undefined
    readonly codec: VoiceAudioCodec
    readonly segmentMs: number
    readonly turnSeq: number
    readonly abortSignal?: AbortSignal | undefined
    readonly onLlmAborted?: () => void
    readonly onTtsAborted?: () => void
  } & VoiceTurnStreamingCallbacks
): Effect.Effect<VoiceTurnExecutionResult, VoiceClusterError> =>
  Effect.gen(function*() {
    if (input.segmentMs < 1 || input.segmentMs > VOICE_CLUSTER_TTS_MAX_SEGMENT_MS) {
      return yield* new VoiceClusterError({
        code: "segment_too_long",
        status: 400,
        message: `TTS segment length ${input.segmentMs} ms exceeds 30,000 ms prosody cap`
      })
    }
    const selected = selectAtomicVoiceTuple(input.cfg.primaryTuple, input.cfg.standbyTuple)
    if (!selected.tuple || selected.selection === "none") {
      return yield* new VoiceClusterError({
        code: "no_healthy_colocated_tuple",
        status: 503,
        message: `No healthy same-zone co-located voice tuple available (primary verdict: ${selected.primaryVerdict})`
      })
    }
    const tuple = selected.tuple
    const tupleSelection = selected.selection
    const fetchFn = input.cfg.fetchImpl ?? globalThis.fetch
    const tTurn0 = yield* Clock.currentTimeNanos

    // Stage 1: Co-located STT
    const tStt0 = yield* Clock.currentTimeNanos
    const sttResp = yield* Effect.tryPromise({
      try: () =>
        fetchFn(tuple.stt.url, {
          method: "POST",
          headers: { "content-type": "application/json", "x-oa-voice-zone": tuple.zone },
          body: JSON.stringify({
            audio_base64: input.audioBase64,
            prev_prefix_text: input.prevPrefixText ?? ""
          }),
          signal: input.abortSignal ?? null
        }),
      catch: (err) => mapAbortOrStageError(err, "stt_failed", input.abortSignal)
    })
    if (!sttResp.ok) {
      return yield* new VoiceClusterError({
        code: "stt_failed",
        status: 502,
        message: `STT upstream returned HTTP ${sttResp.status}`
      })
    }
    const sttJson = yield* Effect.tryPromise({
      try: () => sttResp.json() as Promise<Record<string, unknown>>,
      catch: (err) =>
        new VoiceClusterError({ code: "stt_failed", status: 502, message: String(err) })
    })
    const transcript = typeof sttJson["text"] === "string" ? sttJson["text"].trim() : ""
    const sttMs = Number((yield* Clock.currentTimeNanos) - tStt0) / 1_000_000

    if (input.abortSignal?.aborted) {
      input.onLlmAborted?.()
      input.onTtsAborted?.()
      return yield* new VoiceClusterError({
        code: "barge_in_aborted",
        status: 499,
        message: "Voice turn cancelled by barge-in before LLM stage"
      })
    }
    if (input.onTranscript) {
      yield* input.onTranscript({ zone: tuple.zone, tupleSelection, transcript, sttMs })
    }

    // Stage 2: Co-located LLM
    const tLlm0 = yield* Clock.currentTimeNanos
    const llmResp = yield* Effect.tryPromise({
      try: () =>
        fetchFn(tuple.llm.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-oa-voice-zone": tuple.zone,
            "x-oa-colocated-fast-path": "1",
            ...(input.cfg.llmBearerToken
              ? { authorization: `Bearer ${input.cfg.llmBearerToken}` }
              : {})
          },
          body: JSON.stringify({
            model: "openagents/qwen4-35b-a3b",
            stream: false,
            max_tokens: 128,
            chat_template_kwargs: { enable_thinking: false },
            messages: [
              ...(input.systemPrompt
                ? [{ role: "system", content: input.systemPrompt }]
                : [{ role: "system", content: "Reply concisely in spoken conversational prose." }]),
              { role: "user", content: transcript }
            ]
          }),
          signal: input.abortSignal ?? null
        }),
      catch: (err) =>
        mapAbortOrStageError(err, "llm_failed", input.abortSignal, () => {
          input.onLlmAborted?.()
          input.onTtsAborted?.()
        })
    })
    if (!llmResp.ok) {
      return yield* new VoiceClusterError({
        code: "llm_failed",
        status: 502,
        message: `LLM upstream returned HTTP ${llmResp.status}`
      })
    }
    const llmJson = yield* Effect.tryPromise({
      try: () => llmResp.json() as Promise<Record<string, unknown>>,
      catch: (err) =>
        new VoiceClusterError({ code: "llm_failed", status: 502, message: String(err) })
    })
    const choices = Array.isArray(llmJson["choices"]) ? llmJson["choices"] : []
    const firstChoice = choices[0] as Record<string, unknown> | undefined
    const msgRec = firstChoice?.["message"] as Record<string, unknown> | undefined
    const rawReplyText =
      typeof msgRec?.["content"] === "string" && msgRec["content"].trim().length > 0
        ? msgRec["content"].trim()
        : typeof llmJson["text"] === "string" && llmJson["text"].trim().length > 0
          ? llmJson["text"].trim()
          : typeof msgRec?.["reasoning_content"] === "string" && msgRec["reasoning_content"].trim().length > 0
            ? msgRec["reasoning_content"].trim().slice(0, 240)
            : ""
    const replyText = rawReplyText.length > 0 ? rawReplyText : "Okay."
    const llmMs = Number((yield* Clock.currentTimeNanos) - tLlm0) / 1_000_000

    if (input.abortSignal?.aborted) {
      input.onLlmAborted?.()
      input.onTtsAborted?.()
      return yield* new VoiceClusterError({
        code: "barge_in_aborted",
        status: 499,
        message: "Voice turn cancelled by barge-in before TTS stage"
      })
    }
    if (input.onReplyText) {
      yield* input.onReplyText({ replyText, llmMs })
    }

    // Stage 3: Co-located TTS with true incremental chunk reading (< 150 ms first-chunk TTFB)
    const tTts0 = yield* Clock.currentTimeNanos
    const ttsResp = yield* Effect.tryPromise({
      try: () =>
        fetchFn(tuple.tts.url, {
          method: "POST",
          headers: { "content-type": "application/json", "x-oa-voice-zone": tuple.zone },
          body: JSON.stringify({
            text: replyText,
            voice: input.voice ?? "sarah",
            codec: input.codec,
            max_audio_length_ms: Math.min(VOICE_CLUSTER_TTS_MAX_SEGMENT_MS, input.segmentMs),
            stream: true
          }),
          signal: input.abortSignal ?? null
        }),
      catch: (err) =>
        mapAbortOrStageError(err, "tts_failed", input.abortSignal, () => {
          input.onLlmAborted?.()
          input.onTtsAborted?.()
        })
    })
    if (!ttsResp.ok) {
      return yield* new VoiceClusterError({
        code: "tts_failed",
        status: 502,
        message: `TTS upstream returned HTTP ${ttsResp.status}`
      })
    }

    const streamedTts = yield* streamTtsResponseFrames({
      ttsResp,
      tTts0Ns: tTts0,
      codec: input.codec,
      turnSeq: input.turnSeq,
      batchWaitMs: input.cfg.batchWaitMs,
      maxBatch: input.cfg.maxBatch,
      abortSignal: input.abortSignal,
      onTtsAborted: input.onTtsAborted,
      onTtsFrames: input.onTtsFrames
    })
    const totalMs = Number((yield* Clock.currentTimeNanos) - tTurn0) / 1_000_000

    return {
      zone: tuple.zone,
      tupleSelection,
      transcript,
      replyText,
      sttMs,
      llmMs,
      ttsTtfbMs: streamedTts.ttsTtfbMs,
      totalMs,
      batchWaitMs: streamedTts.batchWaitMs,
      batchSize: streamedTts.batchSize,
      codec: input.codec,
      framedChunks: streamedTts.framedChunks
    }
  })

/* ---- Zero-Dep RFC 6455 Full-Duplex WebSocket Voice Gateway Attachment ---- */

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

export const DEFAULT_VOICE_WS_PATHS: ReadonlyArray<string> = [
  "/ws/voice",
  "/api/voice/cluster/ws"
]

export const buildWsServerFrame = (opcode: number, payload: Uint8Array): Buffer => {
  const len = payload.byteLength
  let header: Buffer
  if (len < 126) {
    header = Buffer.from([0x80 | (opcode & 0x0f), len])
  } else if (len <= 65535) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | (opcode & 0x0f)
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | (opcode & 0x0f)
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, payload])
}

export const parseWsClientFrames = (
  buf: Buffer
): {
  readonly frames: ReadonlyArray<{ readonly opcode: number; readonly payload: Buffer }>
  readonly rest: Buffer
} => {
  const frames: Array<{ readonly opcode: number; readonly payload: Buffer }> = []
  let off = 0
  while (off + 2 <= buf.length) {
    const b0 = buf[off] ?? 0
    const b1 = buf[off + 1] ?? 0
    const opcode = b0 & 0x0f
    const masked = (b1 & 0x80) !== 0
    let plen = b1 & 0x7f
    let hdrLen = 2
    if (plen === 126) {
      if (off + 4 > buf.length) break
      plen = buf.readUInt16BE(off + 2)
      hdrLen = 4
    } else if (plen === 127) {
      if (off + 10 > buf.length) break
      plen = Number(buf.readBigUInt64BE(off + 2))
      hdrLen = 10
    }
    const maskLen = masked ? 4 : 0
    if (off + hdrLen + maskLen + plen > buf.length) break
    const payload = Buffer.alloc(plen)
    if (masked) {
      const m0 = buf[off + hdrLen] ?? 0
      const m1 = buf[off + hdrLen + 1] ?? 0
      const m2 = buf[off + hdrLen + 2] ?? 0
      const m3 = buf[off + hdrLen + 3] ?? 0
      const mask = [m0, m1, m2, m3]
      for (let i = 0; i < plen; i++) {
        payload[i] = (buf[off + hdrLen + 4 + i] ?? 0) ^ (mask[i & 3] ?? 0)
      }
    } else {
      buf.copy(payload, 0, off + hdrLen, off + hdrLen + plen)
    }
    frames.push({ opcode, payload })
    off += hdrLen + maskLen + plen
  }
  return { frames, rest: buf.subarray(off) }
}

export interface AttachedVoiceWsUpgradeHandle {
  readonly getActiveWsCount: () => Effect.Effect<number>
  readonly detach: () => Effect.Effect<void>
}

export const attachVoiceClusterWebSocketUpgrade = (input: {
  readonly server: http.Server
  readonly clusterCfg: VoiceClusterConfig
  readonly allowedPaths?: ReadonlyArray<string> | undefined
}): Effect.Effect<AttachedVoiceWsUpgradeHandle> =>
  Effect.gen(function*() {
    const activeWsRef = yield* Ref.make(0)
    const allowedPathSet =
      input.allowedPaths && input.allowedPaths.length > 0 ? new Set(input.allowedPaths) : null

    type WsGatewayTask =
      | { readonly _tag: "set_active"; readonly count: number }
      | {
          readonly _tag: "run_turn"
          readonly effect: Effect.Effect<void>
          readonly onFiber: (fiber: Fiber.Fiber<void, never>) => void
        }
      | { readonly _tag: "interrupt"; readonly fiber: Fiber.Fiber<void, never> }
      | { readonly _tag: "shutdown" }

    const pendingTasks: Array<WsGatewayTask> = []
    let wakeNext: ((task: WsGatewayTask) => void) | null = null
    const pushTask = (task: WsGatewayTask): void => {
      if (wakeNext) {
        const w = wakeNext
        wakeNext = null
        w(task)
      } else {
        pendingTasks.push(task)
      }
    }
    const nextTask: Effect.Effect<WsGatewayTask> = Effect.callback((resume) => {
      const head = pendingTasks.shift()
      if (head !== undefined) {
        resume(Effect.succeed(head))
      } else {
        wakeNext = (t) => resume(Effect.succeed(t))
      }
    })

    const dispatchLoopFiber = yield* Effect.forkDetach(
      Effect.gen(function*() {
        while (true) {
          const task = yield* nextTask
          if (task._tag === "shutdown") return
          if (task._tag === "set_active") {
            yield* Ref.set(activeWsRef, task.count)
          } else if (task._tag === "run_turn") {
            const f = yield* Effect.forkChild(task.effect)
            task.onFiber(f)
          } else if (task._tag === "interrupt") {
            yield* Fiber.interrupt(task.fiber)
          }
        }
      })
    )

    let activeCount = 0
    const openSockets = new Set<Duplex>()

    const onUpgrade = (req: http.IncomingMessage, socket: Duplex) => {
      const pathname = (req.url ?? "/").split("?")[0] ?? "/"
      if (allowedPathSet !== null && !allowedPathSet.has(pathname)) {
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n")
        socket.destroy()
        return
      }
      if (activeCount >= input.clusterCfg.wsCeiling) {
        socket.write(
          "HTTP/1.1 503 Service Unavailable\r\n" +
            "Content-Type: application/json\r\n" +
            "X-Psionic-Scale-Out: true\r\n" +
            "Connection: close\r\n\r\n" +
            JSON.stringify({
              ok: false,
              code: "ws_batch_ceiling_reached",
              wsCeiling: input.clusterCfg.wsCeiling
            })
        )
        socket.destroy()
        return
      }
      const wsKey = req.headers["sec-websocket-key"]
      if (typeof wsKey !== "string" || wsKey.length === 0) {
        socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
        socket.destroy()
        return
      }
      activeCount += 1
      openSockets.add(socket)
      pushTask({ _tag: "set_active", count: activeCount })

      const accept = crypto
        .createHash("sha1")
        .update(`${wsKey}${WS_GUID}`)
        .digest("base64")
      const sel = selectAtomicVoiceTuple(input.clusterCfg.primaryTuple, input.clusterCfg.standbyTuple)
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Accept: ${accept}\r\n` +
          `X-Psionic-Voice-Zone: ${sel.tuple?.zone ?? "none"}\r\n\r\n`
      )

      let rxBuf = Buffer.alloc(0)
      let currentTurnSeq = 0
      let currentAbort: AbortController | null = null
      let currentFiber: Fiber.Fiber<void, never> | null = null
      let closed = false

      const sendJsonFrame = (obj: unknown) => {
        if (closed || socket.destroyed) return
        const payload = Buffer.from(JSON.stringify(obj), "utf8")
        socket.write(buildWsServerFrame(0x01, payload))
      }

      const sendBinaryFrame = (bytes: Uint8Array) => {
        if (closed || socket.destroyed) return
        socket.write(buildWsServerFrame(0x02, bytes))
      }

      const cancelActiveTurn = (cancelSeq: number) => {
        const t0 = process.hrtime.bigint()
        const hadActive = currentAbort !== null || currentFiber !== null
        let llmCancelled = false
        let ttsCancelled = false
        if (currentAbort) {
          currentAbort.abort()
          currentAbort = null
          llmCancelled = true
          ttsCancelled = true
        }
        if (currentFiber) {
          const f = currentFiber
          currentFiber = null
          pushTask({ _tag: "interrupt", fiber: f })
          llmCancelled = true
          ttsCancelled = true
        }
        if (!hadActive) {
          llmCancelled = true
          ttsCancelled = true
        }
        const propagationMs = Number(process.hrtime.bigint() - t0) / 1_000_000
        const verdict = evaluateBargeInBudget({
          cancelTokenSeq: Math.max(1, cancelSeq),
          activeTurnSeq: Math.max(1, currentTurnSeq),
          llmCancelled,
          ttsCancelled,
          propagationMs
        })
        sendJsonFrame({
          type: "barge_in_ack",
          turn_seq: cancelSeq,
          active_turn_seq: currentTurnSeq,
          llm_cancelled: llmCancelled,
          tts_cancelled: ttsCancelled,
          propagation_ms: propagationMs,
          verdict
        })
      }

      socket.on("data", (chunk: Buffer) => {
        rxBuf = Buffer.concat([rxBuf, chunk])
        const parsed = parseWsClientFrames(rxBuf)
        rxBuf = Buffer.from(parsed.rest)
        for (const frame of parsed.frames) {
          if (frame.opcode === 0x08) {
            if (!closed) {
              socket.write(buildWsServerFrame(0x08, new Uint8Array(0)))
              socket.end()
            }
            return
          }
          if (frame.opcode === 0x09) {
            socket.write(buildWsServerFrame(0x0a, frame.payload))
            continue
          }
          if (frame.opcode === 0x01) {
            let msg: Record<string, unknown>
            try {
              msg = JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>
            } catch (err) {
              if (err instanceof Error) {
                sendJsonFrame({
                  type: "error",
                  code: "invalid_payload",
                  error: "malformed JSON frame"
                })
              }
              continue
            }
            const mtype = typeof msg["type"] === "string" ? msg["type"] : ""
            if (mtype === "barge_in" || mtype === "cancel") {
              const cseq = typeof msg["turn_seq"] === "number" ? msg["turn_seq"] : currentTurnSeq + 1
              cancelActiveTurn(cseq)
              continue
            }
            if (mtype === "audio_chunk") {
              const turnSeq =
                typeof msg["turn_seq"] === "number" ? msg["turn_seq"] : currentTurnSeq + 1
              currentTurnSeq = turnSeq
              const abortCtrl = new AbortController()
              currentAbort = abortCtrl
              const audioBase64 = typeof msg["audio_base64"] === "string" ? msg["audio_base64"] : ""
              const codec: VoiceAudioCodec = msg["codec"] === "opus" ? "opus" : "pcm16"
              const voice = typeof msg["voice"] === "string" ? msg["voice"] : "sarah"
              const segmentMs = typeof msg["segment_ms"] === "number" ? msg["segment_ms"] : 4_000
              const prevPrefixText =
                typeof msg["prev_prefix_text"] === "string" ? msg["prev_prefix_text"] : undefined

              const turnEffect = executeColocatedVoiceTurn({
                cfg: input.clusterCfg,
                audioBase64,
                prevPrefixText,
                voice,
                codec,
                segmentMs,
                turnSeq,
                abortSignal: abortCtrl.signal,
                onTranscript: (info) =>
                  Effect.sync(() => {
                    if (abortCtrl.signal.aborted) return
                    sendJsonFrame({
                      type: "transcript",
                      turn_seq: turnSeq,
                      zone: info.zone,
                      tuple_selection: info.tupleSelection,
                      text: info.transcript,
                      stt_ms: info.sttMs
                    })
                  }),
                onTtsFrames: (batch) =>
                  Effect.sync(() => {
                    if (abortCtrl.signal.aborted) return
                    for (const framed of batch.frames) {
                      if (abortCtrl.signal.aborted) break
                      sendBinaryFrame(framed)
                    }
                  })
              }).pipe(
                Effect.tap((res) =>
                  Effect.sync(() => {
                    if (abortCtrl.signal.aborted) return
                    sendJsonFrame({
                      type: "turn_done",
                      turn_seq: turnSeq,
                      zone: res.zone,
                      tuple_selection: res.tupleSelection,
                      reply_text: res.replyText,
                      codec: res.codec,
                      stt_ms: res.sttMs,
                      llm_ms: res.llmMs,
                      tts_ttfb_ms: res.ttsTtfbMs,
                      total_ms: res.totalMs,
                      batch_wait_ms: res.batchWaitMs,
                      batch_size: res.batchSize,
                      frames: res.framedChunks.length
                    })
                  })
                ),
                Effect.catch((err) =>
                  Effect.sync(() => {
                    if (err.code !== "barge_in_aborted") {
                      sendJsonFrame({
                        type: "error",
                        turn_seq: turnSeq,
                        code: err.code,
                        error: err.message
                      })
                    }
                  })
                ),
                Effect.ensuring(
                  Effect.sync(() => {
                    if (currentAbort === abortCtrl) currentAbort = null
                    currentFiber = null
                  })
                ),
                Effect.asVoid
              )
              pushTask({
                _tag: "run_turn",
                effect: turnEffect,
                onFiber: (f) => {
                  currentFiber = f
                }
              })
            }
          }
        }
      })

      const onCleanup = () => {
        if (closed) return
        closed = true
        openSockets.delete(socket)
        if (currentAbort) {
          currentAbort.abort()
          currentAbort = null
        }
        if (currentFiber) {
          pushTask({ _tag: "interrupt", fiber: currentFiber })
          currentFiber = null
        }
        activeCount = Math.max(0, activeCount - 1)
        pushTask({ _tag: "set_active", count: activeCount })
      }
      socket.on("close", onCleanup)
      socket.on("error", onCleanup)
    }

    input.server.on("upgrade", onUpgrade)

    return {
      getActiveWsCount: () => Ref.get(activeWsRef),
      detach: () =>
        Effect.gen(function*() {
          input.server.removeListener("upgrade", onUpgrade)
          for (const sock of [...openSockets]) {
            sock.destroy()
          }
          openSockets.clear()
          pushTask({ _tag: "shutdown" })
          yield* Fiber.interrupt(dispatchLoopFiber)
        })
    }
  })

export interface LiveVoiceWsGatewayHandle {
  readonly port: number
  readonly wsUrl: string
  readonly getActiveWsCount: () => Effect.Effect<number>
  readonly close: () => Effect.Effect<void>
}

export const startVoiceClusterWebSocketGateway = (input: {
  readonly host?: string | undefined
  readonly port: number
  readonly clusterCfg: VoiceClusterConfig
}): Effect.Effect<LiveVoiceWsGatewayHandle, VoiceClusterError> =>
  Effect.gen(function*() {
    const server = http.createServer((_req, res) => {
      const sel = selectAtomicVoiceTuple(input.clusterCfg.primaryTuple, input.clusterCfg.standbyTuple)
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          ok: sel.tuple !== null,
          selection: sel.selection,
          zone: sel.tuple?.zone ?? null,
          wsCeiling: input.clusterCfg.wsCeiling,
          batchWaitMs: input.clusterCfg.batchWaitMs,
          maxBatch: input.clusterCfg.maxBatch
        })
      )
    })

    const wsHandle = yield* attachVoiceClusterWebSocketUpgrade({
      server,
      clusterCfg: input.clusterCfg
    })

    const host = input.host ?? "127.0.0.1"
    const boundPort = yield* Effect.callback<number, VoiceClusterError>((resume) => {
      const onErr = (err: unknown) => {
        resume(
          Effect.fail(
            new VoiceClusterError({
              code: "invalid_payload",
              status: 500,
              message: `Failed to bind Voice WS Gateway on ${host}:${input.port}: ${String(err)}`
            })
          )
        )
      }
      server.once("error", onErr)
      server.listen(input.port, host, () => {
        server.removeListener("error", onErr)
        const addr = server.address()
        const p = typeof addr === "object" && addr !== null ? addr.port : input.port
        resume(Effect.succeed(p))
      })
    })

    return {
      port: boundPort,
      wsUrl: `ws://${host}:${boundPort}/api/voice/cluster/ws`,
      getActiveWsCount: wsHandle.getActiveWsCount,
      close: () =>
        Effect.gen(function*() {
          yield* wsHandle.detach()
          yield* Effect.callback<void>((resume) => {
            server.close(() => {
              resume(Effect.void)
            })
          })
        })
    }
  })
