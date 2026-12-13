/**
 * Co-Located Production WebSocket Voice Cluster & VLM Prefix Cache Routes (`IE-15` — `openagents#14649`).
 *
 * Strictly mirrors `#authority` `runtime/gateway/voice-cluster-policy.coax`:
 *   - Same-Zone Co-Location Law (`stt.zone === llm.zone === tts.zone`, intra-zone RTT <= 2 ms)
 *   - Atomic 3-stage tuple failover on health/SLA breach (STT P95 > 200 ms, TTS TTFB P95 > 150 ms, 5xx > 1%)
 *   - 15 ms Mimi/SNAC dynamic codec micro-batching (`batchWaitMs <= 15`, `maxBatch = 8`, `<= 30 s` segment cap)
 *   - Active WebSocket batch ceiling lock (HTTP 503 + `X-Psionic-Scale-Out: true` beyond tested ceiling)
 *   - Full-duplex `< 10 ms` barge-in cancellation token propagation across both LLM and TTS streams
 *   - Long-file parallel VAD transcription with WPM / compression-ratio hallucination retry
 *   - Content-addressed VLM screenshot tile-hash prefix cache (`HMAC-SHA256(tenant_salt, patch_sha256)`)
 */
import crypto from "node:crypto"
import http from "node:http"
import type { Duplex } from "node:stream"
import { Clock, Config, Duration, Effect, Fiber, Queue, Ref, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { Auth } from "../Auth.ts"
import { deriveTenantCacheSalt } from "../lib/oaFleetRouter.ts"
import {
  makeVlmScreenshotPrefixCache,
  type VlmScreenshotPrefixCacheApi
} from "../lib/vlmScreenshotPrefixCache.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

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
): { readonly selection: "primary" | "standby" | "none"; readonly tuple: VoiceZoneTuple | null; readonly primaryVerdict: VoicePolicyVerdict } => {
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

  // LZ77 4-byte back-reference compression proxy matching psionic/platform/cohere-asr.c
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
}): Effect.Effect<MicroBatchResult> =>
  Effect.gen(function*() {
    const clampedWaitMs = Math.max(1, Math.min(VOICE_CLUSTER_TTS_BATCH_WAIT_MAX_MS, input.batchWaitMs))
    const clampedMaxBatch = Math.max(1, Math.min(VOICE_CLUSTER_TTS_MAX_BATCH, input.maxBatch))
    const t0Ns = yield* Clock.currentTimeNanos

    const q = yield* Queue.unbounded<{ readonly idx: number; readonly bytes: Uint8Array }>()
    for (let i = 0; i < input.rawChunks.length; i++) {
      const chunk = input.rawChunks[i]
      if (chunk) yield* Queue.offer(q, { idx: i, bytes: chunk })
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
        const isLast = item.idx === input.rawChunks.length - 1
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

/* ---- Route Specs (explicit static authScope for check-architecture.mjs) ---- */

const ROUTE_VOICE_CLUSTER_HEALTH: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/voice/cluster/health",
  authScope: "public",
  summary: "Inspect co-located voice cluster zone tuple health, 15 ms micro-batch config, WS ceiling, and VLM tile cache telemetry"
}

const ROUTE_VOICE_CLUSTER_TURN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/voice/cluster/turn",
  authScope: "authenticated",
  summary: "Execute a co-located same-zone STT -> LLM -> TTS voice turn with atomic tuple failover and 15 ms codec micro-batching"
}

const ROUTE_VOICE_CLUSTER_LONG_TRANSCRIBE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/voice/cluster/transcribe-long",
  authScope: "authenticated",
  summary: "Run parallel VAD long-file transcription with WPM/compression-ratio hallucination detection and bounded re-chunk retry"
}

const ROUTE_VOICE_CLUSTER_VLM_REWRITE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/voice/cluster/vlm/rewrite",
  authScope: "authenticated",
  summary: "Plan tenant-salted HMAC-SHA256 VLM screenshot tile prefix cache hits for multimodal image_url prompts"
}

export const VOICE_CLUSTER_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_VOICE_CLUSTER_HEALTH,
  ROUTE_VOICE_CLUSTER_TURN,
  ROUTE_VOICE_CLUSTER_LONG_TRANSCRIBE,
  ROUTE_VOICE_CLUSTER_VLM_REWRITE
]

/* ---- Request Schemas ---- */

const VoiceTurnBodySchema = Schema.Struct({
  audioBase64: Schema.String,
  prevPrefixText: Schema.optional(Schema.String),
  systemPrompt: Schema.optional(Schema.String),
  voice: Schema.optional(Schema.String),
  codec: Schema.optional(Schema.Literals(["pcm16", "opus"])),
  segmentMs: Schema.optional(Schema.Number),
  turnSeq: Schema.optional(Schema.Number)
})

const LongTranscribeChunkSchema = Schema.Struct({
  chunkIndex: Schema.Number,
  audioBase64: Schema.String,
  audioSeconds: Schema.Number
})

const LongTranscribeBodySchema = Schema.Struct({
  chunks: Schema.Array(LongTranscribeChunkSchema),
  maxAttempts: Schema.optional(Schema.Number),
  language: Schema.optional(Schema.String)
})

const VlmRewriteBodySchema = Schema.Struct({
  messages: Schema.Array(Schema.Unknown),
  cachePrompt: Schema.optional(Schema.Boolean)
})

/* ---- Co-Located Cluster Execution Core ---- */

export interface VoiceClusterConfig {
  readonly primaryTuple: VoiceZoneTuple | null
  readonly standbyTuple: VoiceZoneTuple | null
  readonly wsCeiling: number
  readonly batchWaitMs: number
  readonly maxBatch: number
  readonly fetchImpl?: typeof fetch | undefined
  readonly vlmCache?: VlmScreenshotPrefixCacheApi | undefined
}

const readDefaultClusterTuplesFromConfig = (): Effect.Effect<{
  readonly primaryTuple: VoiceZoneTuple | null
  readonly standbyTuple: VoiceZoneTuple | null
  readonly wsCeiling: number
  readonly psionicSaltSecret: string
}> =>
  Effect.gen(function*() {
    const readOpt = (name: string, fallback: string) =>
      Config.withDefault(Config.String(name), fallback).pipe(
        Effect.orElseSucceed(() => fallback)
      )

    const zone = (yield* readOpt("OA_VOICE_ZONE", "us-central1-a")).trim()
    const sttUrl = (yield* readOpt("OA_VOICE_STT_URL", "")).trim()
    const llmUrl = (yield* readOpt("OA_VOICE_LLM_URL", "")).trim()
    const ttsUrl = (yield* readOpt("OA_VOICE_TTS_URL", "")).trim()
    const wsCeilingStr = (yield* readOpt("OA_VOICE_WS_CEILING", "32")).trim()
    const wsCeilingRaw = Number(wsCeilingStr)
    const wsCeiling =
      Number.isFinite(wsCeilingRaw) && wsCeilingRaw >= 1
        ? Math.min(VOICE_CLUSTER_MAX_WS_CEILING, Math.floor(wsCeilingRaw))
        : 32
    const explicitVoiceSalt = (yield* readOpt("OA_PSIONIC_SALT_SECRET", "")).trim()
    const sessionVoiceFallback = (yield* readOpt("OA_SESSION_SECRET", "")).trim()
    const psionicSaltSecret =
      explicitVoiceSalt.length > 0
        ? explicitVoiceSalt
        : sessionVoiceFallback.length > 0
          ? crypto
              .createHmac("sha256", sessionVoiceFallback)
              .update("oa-psionic-cache-salt-v1", "utf8")
              .digest("hex")
          : "oa-conf-cache-v1"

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

    return { primaryTuple, standbyTuple, wsCeiling, psionicSaltSecret }
  })

const jsonResponse = (
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store", ...extraHeaders }
  }).pipe(Effect.orDie)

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

export const executeColocatedVoiceTurn = (input: {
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
}): Effect.Effect<VoiceTurnExecutionResult, VoiceClusterError> =>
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
    const fetchFn = input.cfg.fetchImpl ?? globalThis.fetch
    const tTurn0 = yield* Clock.currentTimeNanos

    // Stage 1: Co-located STT (psionic-transcribe-serve / Cohere Transcribe 2 Nano)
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
      catch: (err) =>
        new VoiceClusterError({
          code: input.abortSignal?.aborted ? "barge_in_aborted" : "stt_failed",
          status: input.abortSignal?.aborted ? 499 : 502,
          message: String(err)
        })
    })
    if (!sttResp.ok) {
      return yield* new VoiceClusterError({
        code: "stt_failed",
        status: 502,
        message: `STT upstream returned HTTP ${sttResp.status}`
      })
    }
    const sttJson = (yield* Effect.tryPromise({
      try: () => sttResp.json() as Promise<Record<string, unknown>>,
      catch: (err) =>
        new VoiceClusterError({ code: "stt_failed", status: 502, message: String(err) })
    }))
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

    // Stage 2: Co-located LLM (same-zone oa-fleet-router fast path, < 1 ms intra-zone RTT)
    const tLlm0 = yield* Clock.currentTimeNanos
    const llmResp = yield* Effect.tryPromise({
      try: () =>
        fetchFn(tuple.llm.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-oa-voice-zone": tuple.zone,
            "x-oa-colocated-fast-path": "1"
          },
          body: JSON.stringify({
            model: "openagents/qwen4-35b-a3b",
            stream: false,
            max_tokens: 128,
            messages: [
              ...(input.systemPrompt ? [{ role: "system", content: input.systemPrompt }] : []),
              { role: "user", content: transcript }
            ]
          }),
          signal: input.abortSignal ?? null
        }),
      catch: (err) => {
        if (input.abortSignal?.aborted) {
          input.onLlmAborted?.()
          input.onTtsAborted?.()
        }
        return new VoiceClusterError({
          code: input.abortSignal?.aborted ? "barge_in_aborted" : "llm_failed",
          status: input.abortSignal?.aborted ? 499 : 502,
          message: String(err)
        })
      }
    })
    if (!llmResp.ok) {
      return yield* new VoiceClusterError({
        code: "llm_failed",
        status: 502,
        message: `LLM upstream returned HTTP ${llmResp.status}`
      })
    }
    const llmJson = (yield* Effect.tryPromise({
      try: () => llmResp.json() as Promise<Record<string, unknown>>,
      catch: (err) =>
        new VoiceClusterError({ code: "llm_failed", status: 502, message: String(err) })
    }))
    const choices = Array.isArray(llmJson["choices"]) ? llmJson["choices"] : []
    const firstChoice = choices[0] as Record<string, unknown> | undefined
    const msgRec = firstChoice?.["message"] as Record<string, unknown> | undefined
    const replyText =
      typeof msgRec?.["content"] === "string"
        ? msgRec["content"].trim()
        : typeof llmJson["text"] === "string"
          ? llmJson["text"].trim()
          : ""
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

    // Stage 3: Co-located TTS (psionic-csm-serve / FP8 Orpheus/Kokoro) + 15 ms Codec Micro-Batcher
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
      catch: (err) => {
        if (input.abortSignal?.aborted) {
          input.onLlmAborted?.()
          input.onTtsAborted?.()
        }
        return new VoiceClusterError({
          code: input.abortSignal?.aborted ? "barge_in_aborted" : "tts_failed",
          status: input.abortSignal?.aborted ? 499 : 502,
          message: String(err)
        })
      }
    })
    if (!ttsResp.ok) {
      return yield* new VoiceClusterError({
        code: "tts_failed",
        status: 502,
        message: `TTS upstream returned HTTP ${ttsResp.status}`
      })
    }
    const rawAudioBytes = new Uint8Array(
      yield* Effect.tryPromise({
        try: () => ttsResp.arrayBuffer(),
        catch: (err) => {
          if (input.abortSignal?.aborted) {
            input.onTtsAborted?.()
          }
          return new VoiceClusterError({
            code: input.abortSignal?.aborted ? "barge_in_aborted" : "tts_failed",
            status: input.abortSignal?.aborted ? 499 : 502,
            message: String(err)
          })
        }
      })
    )
    const ttsTtfbMs = Number((yield* Clock.currentTimeNanos) - tTts0) / 1_000_000

    // Slice into 20 ms codec frames (960 bytes PCM16 @ 24 kHz mono) and pass through 15 ms micro-batcher
    const frameBytes = 960
    const rawChunks: Array<Uint8Array> = []
    if (rawAudioBytes.byteLength === 0) {
      rawChunks.push(new Uint8Array(frameBytes))
    } else {
      for (let off = 0; off < rawAudioBytes.byteLength; off += frameBytes) {
        rawChunks.push(rawAudioBytes.subarray(off, Math.min(rawAudioBytes.byteLength, off + frameBytes)))
      }
    }
    const batched = yield* runTtsCodecMicroBatch({
      codec: input.codec,
      turnSeq: input.turnSeq,
      rawChunks,
      batchWaitMs: input.cfg.batchWaitMs,
      maxBatch: input.cfg.maxBatch
    })
    const totalMs = Number((yield* Clock.currentTimeNanos) - tTurn0) / 1_000_000

    return {
      zone: tuple.zone,
      tupleSelection: selected.selection,
      transcript,
      replyText,
      sttMs,
      llmMs,
      ttsTtfbMs,
      totalMs,
      batchWaitMs: batched.waitMs,
      batchSize: batched.batchSize,
      codec: input.codec,
      framedChunks: batched.framedChunks
    }
  })

/* ---- Zero-Dep RFC 6455 Full-Duplex WebSocket Voice Gateway Server (Effect v4) ---- */

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

const buildWsServerFrame = (opcode: number, payload: Uint8Array): Buffer => {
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

const parseWsClientFrames = (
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

export interface LiveVoiceWsGatewayHandle {
  readonly port: number
  readonly wsUrl: string
  readonly getActiveWsCount: () => Effect.Effect<number>
  readonly close: () => Effect.Effect<void>
}

/**
 * Start a real loopback RFC 6455 full-duplex WebSocket Voice Cluster gateway on the requested port
 * (dedicated Lane R2-L4 test range: `19711-19720`), enforcing the WebSocket batch ceiling lock,
 * same-zone atomic failover, 15 ms codec micro-batching, and `< 10 ms` duplex barge-in cancellation.
 */
export const startVoiceClusterWebSocketGateway = (input: {
  readonly host?: string | undefined
  readonly port: number
  readonly clusterCfg: VoiceClusterConfig
}): Effect.Effect<LiveVoiceWsGatewayHandle, VoiceClusterError> =>
  Effect.gen(function*() {
    const activeWsRef = yield* Ref.make(0)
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

    let activeCount = 0
    server.on("upgrade", (req, socket: Duplex) => {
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
            } catch {
              sendJsonFrame({ type: "error", code: "invalid_payload", error: "malformed JSON frame" })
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
                abortSignal: abortCtrl.signal
              }).pipe(
                Effect.tap((res) =>
                  Effect.sync(() => {
                    if (abortCtrl.signal.aborted) return
                    sendJsonFrame({
                      type: "transcript",
                      turn_seq: turnSeq,
                      zone: res.zone,
                      tuple_selection: res.tupleSelection,
                      text: res.transcript,
                      stt_ms: res.sttMs
                    })
                    for (const framed of res.framedChunks) {
                      if (abortCtrl.signal.aborted) break
                      sendBinaryFrame(framed)
                    }
                    if (!abortCtrl.signal.aborted) {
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
                    }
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
      getActiveWsCount: () => Ref.get(activeWsRef),
      close: () =>
        Effect.gen(function*() {
          pushTask({ _tag: "shutdown" })
          yield* Fiber.interrupt(dispatchLoopFiber)
          yield* Effect.callback<void>((resume) => {
            server.close(() => {
              resume(Effect.void)
            })
          })
        })
    }
  })

/* ---- Effect HTTP Router (Modular Route Factory) ---- */

export const makeVoiceClusterRoutes = (opts?: Partial<VoiceClusterConfig>) =>
  HttpRouter.addAll(
    Effect.gen(function*() {
      const auth = yield* Auth
      const envDefaults = yield* readDefaultClusterTuplesFromConfig()
      const vlmCache = opts?.vlmCache ?? (yield* makeVlmScreenshotPrefixCache())
      const clusterCfg: VoiceClusterConfig = {
        primaryTuple: opts?.primaryTuple !== undefined ? opts.primaryTuple : envDefaults.primaryTuple,
        standbyTuple: opts?.standbyTuple !== undefined ? opts.standbyTuple : envDefaults.standbyTuple,
        wsCeiling: opts?.wsCeiling ?? envDefaults.wsCeiling,
        batchWaitMs: Math.min(
          VOICE_CLUSTER_TTS_BATCH_WAIT_MAX_MS,
          Math.max(1, opts?.batchWaitMs ?? VOICE_CLUSTER_TTS_BATCH_WAIT_MAX_MS)
        ),
        maxBatch: Math.min(
          VOICE_CLUSTER_TTS_MAX_BATCH,
          Math.max(1, opts?.maxBatch ?? VOICE_CLUSTER_TTS_MAX_BATCH)
        ),
        fetchImpl: opts?.fetchImpl,
        vlmCache
      }

      const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
        auth.resolveHeaders(
          req.headers as Readonly<Record<string, string | undefined>>,
          req.method,
          req.url
        )

      return [
        declareRoute(ROUTE_VOICE_CLUSTER_HEALTH, () =>
          Effect.gen(function*() {
            const sel = selectAtomicVoiceTuple(clusterCfg.primaryTuple, clusterCfg.standbyTuple)
            const cacheMetrics = yield* vlmCache.getMetrics()
            return yield* jsonResponse(
              {
                ok: sel.tuple !== null,
                selection: sel.selection,
                primaryVerdict: sel.primaryVerdict,
                zone: sel.tuple?.zone ?? null,
                policy: {
                  maxCrossZoneRttMs: VOICE_CLUSTER_MAX_CROSS_ZONE_RTT_MS,
                  sttP95BudgetMs: VOICE_CLUSTER_STT_P95_BUDGET_MS,
                  ttsTtfbP95BudgetMs: VOICE_CLUSTER_TTS_TTFB_P95_BUDGET_MS,
                  e2eTurnBudgetMs: VOICE_CLUSTER_E2E_TURN_BUDGET_MS,
                  bargeInMaxMs: VOICE_CLUSTER_BARGE_IN_MAX_MS,
                  batchWaitMs: clusterCfg.batchWaitMs,
                  maxBatch: clusterCfg.maxBatch,
                  wsCeiling: clusterCfg.wsCeiling,
                  minTokPerSec: VOICE_CLUSTER_TTS_MIN_TOK_PER_SEC
                },
                vlmPrefixCache: cacheMetrics
              },
              sel.tuple !== null ? 200 : 503
            )
          })
        ),

        declareRoute(ROUTE_VOICE_CLUSTER_TURN, (req) =>
          Effect.gen(function*() {
            yield* authenticate(req)
            const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
            const body = yield* Schema.decodeUnknownEffect(VoiceTurnBodySchema)(rawBody).pipe(
              Effect.mapError(
                (err) =>
                  new VoiceClusterError({
                    code: "invalid_payload",
                    status: 400,
                    message: String(err)
                  })
              )
            )
            const turnRes = yield* executeColocatedVoiceTurn({
              cfg: clusterCfg,
              audioBase64: body.audioBase64,
              prevPrefixText: body.prevPrefixText,
              systemPrompt: body.systemPrompt,
              voice: body.voice,
              codec: body.codec ?? "pcm16",
              segmentMs: body.segmentMs ?? 4_000,
              turnSeq: body.turnSeq ?? 1
            })
            return yield* jsonResponse(
              {
                ok: true,
                zone: turnRes.zone,
                tupleSelection: turnRes.tupleSelection,
                transcript: turnRes.transcript,
                replyText: turnRes.replyText,
                codec: turnRes.codec,
                sttMs: turnRes.sttMs,
                llmMs: turnRes.llmMs,
                ttsTtfbMs: turnRes.ttsTtfbMs,
                totalMs: turnRes.totalMs,
                batchWaitMs: turnRes.batchWaitMs,
                batchSize: turnRes.batchSize,
                framedAudioBase64: turnRes.framedChunks.map((c) => Buffer.from(c).toString("base64"))
              },
              200,
              {
                "x-oa-voice-zone": turnRes.zone,
                "x-oa-voice-tuple": turnRes.tupleSelection
              }
            )
          }).pipe(
            Effect.catch((err) => {
              if (err instanceof VoiceClusterError) {
                return jsonResponse({ ok: false, code: err.code, error: err.message }, err.status)
              }
              return jsonResponse({ ok: false, code: "unauthorized", error: String(err) }, 401)
            })
          )
        ),

        declareRoute(ROUTE_VOICE_CLUSTER_LONG_TRANSCRIBE, (req) =>
          Effect.gen(function*() {
            yield* authenticate(req)
            const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
            const body = yield* Schema.decodeUnknownEffect(LongTranscribeBodySchema)(rawBody).pipe(
              Effect.mapError(
                (err) =>
                  new VoiceClusterError({
                    code: "invalid_payload",
                    status: 400,
                    message: String(err)
                  })
              )
            )
            const sel = selectAtomicVoiceTuple(clusterCfg.primaryTuple, clusterCfg.standbyTuple)
            if (!sel.tuple) {
              return yield* new VoiceClusterError({
                code: "no_healthy_colocated_tuple",
                status: 503,
                message: "No healthy co-located STT endpoint available"
              })
            }
            const sttUrl = sel.tuple.stt.url
            const zone = sel.tuple.zone
            const fetchFn = clusterCfg.fetchImpl ?? globalThis.fetch
            const maxAttempts = Math.min(8, Math.max(1, body.maxAttempts ?? 3))
            const t0 = yield* Clock.currentTimeNanos

            const transcribeOneChunk = (chunk: (typeof body.chunks)[number]) =>
              Effect.gen(function*() {
                let retries = 0
                for (let attempt = 0; attempt < maxAttempts; attempt++) {
                  const resp = yield* Effect.tryPromise({
                    try: () =>
                      fetchFn(sttUrl, {
                        method: "POST",
                        headers: { "content-type": "application/json", "x-oa-voice-zone": zone },
                        body: JSON.stringify({
                          audio_base64: chunk.audioBase64,
                          chunk_index: chunk.chunkIndex,
                          attempt,
                          temperature: attempt === 0 ? 0.0 : 0.2 * attempt,
                          rechunk: attempt > 0,
                          language: body.language ?? "auto"
                        })
                      }),
                    catch: (err) =>
                      new VoiceClusterError({
                        code: "stt_failed",
                        status: 502,
                        message: String(err)
                      })
                  })
                  if (!resp.ok) {
                    return yield* new VoiceClusterError({
                      code: "stt_failed",
                      status: 502,
                      message: `STT chunk ${chunk.chunkIndex} returned HTTP ${resp.status}`
                    })
                  }
                  const j = (yield* Effect.tryPromise({
                    try: () => resp.json() as Promise<Record<string, unknown>>,
                    catch: (err) =>
                      new VoiceClusterError({ code: "stt_failed", status: 502, message: String(err) })
                  }))
                  const text = typeof j["text"] === "string" ? j["text"].trim() : ""
                  const guard = evaluateAsrHallucination(
                    text,
                    chunk.audioSeconds,
                    attempt,
                    maxAttempts
                  )
                  if (guard.action === "accept") {
                    return {
                      chunkIndex: chunk.chunkIndex,
                      text,
                      retries,
                      wpm: guard.wpm,
                      compressionRatioX100: guard.compressionRatioX100
                    }
                  }
                  if (guard.action === "retry_rechunk") {
                    retries += 1
                    continue
                  }
                  return yield* new VoiceClusterError({
                    code: "hallucination_exhausted",
                    status: 422,
                    message: `Chunk ${chunk.chunkIndex} failed hallucination guard after ${maxAttempts} attempts (wpm=${guard.wpm}, comp=${guard.compressionRatioX100})`
                  })
                }
                return yield* new VoiceClusterError({
                  code: "hallucination_exhausted",
                  status: 422,
                  message: `Chunk ${chunk.chunkIndex} exhausted retries`
                })
              })

            // Parallel VAD chunk fan-out (concurrency = 8)
            const results = yield* Effect.forEach(body.chunks, transcribeOneChunk, {
              concurrency: 8
            })
            const sorted = [...results].sort((a, b) => a.chunkIndex - b.chunkIndex)
            const elapsedMs = Number((yield* Clock.currentTimeNanos) - t0) / 1_000_000
            const totalAudioSeconds = body.chunks.reduce((acc, c) => acc + c.audioSeconds, 0)
            const rtf = elapsedMs > 0 ? (totalAudioSeconds * 1000) / elapsedMs : 0

            return yield* jsonResponse({
              ok: true,
              zone,
              text: sorted.map((s) => s.text).filter(Boolean).join(" "),
              chunkCount: sorted.length,
              totalRetries: sorted.reduce((acc, s) => acc + s.retries, 0),
              totalAudioSeconds,
              elapsedMs,
              rtfSpeedup: rtf,
              chunks: sorted
            })
          }).pipe(
            Effect.catch((err) => {
              if (err instanceof VoiceClusterError) {
                return jsonResponse({ ok: false, code: err.code, error: err.message }, err.status)
              }
              return jsonResponse({ ok: false, code: "unauthorized", error: String(err) }, 401)
            })
          )
        ),

        declareRoute(ROUTE_VOICE_CLUSTER_VLM_REWRITE, (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const rawBody = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
            const body = yield* Schema.decodeUnknownEffect(VlmRewriteBodySchema)(rawBody).pipe(
              Effect.mapError(
                (err) =>
                  new VoiceClusterError({
                    code: "invalid_payload",
                    status: 400,
                    message: String(err)
                  })
              )
            )
            const saltHex = deriveTenantCacheSalt(
              principal.organizationId ?? principal.accountId,
              envDefaults.psionicSaltSecret
            )
            const tenantSalt = new Uint8Array(Buffer.from(saltHex, "hex").subarray(0, 32))
            const rewritten = yield* vlmCache.rewriteMultimodalMessages({
              messages: body.messages,
              tenantSalt,
              cachePrompt: body.cachePrompt ?? true
            })
            return yield* jsonResponse({
              ok: true,
              totalVisualTokens: rewritten.totalVisualTokens,
              cachedVisualTokens: rewritten.cachedVisualTokens,
              overallReuseBps: rewritten.overallReuseBps,
              summaries: rewritten.summaries,
              messages: rewritten.messages
            })
          }).pipe(
            Effect.catch((err) => {
              if (err instanceof VoiceClusterError) {
                return jsonResponse({ ok: false, code: err.code, error: err.message }, err.status)
              }
              return jsonResponse({ ok: false, code: "unauthorized", error: String(err) }, 401)
            })
          )
        )
      ]
    })
  )

export const VoiceClusterRoutes = makeVoiceClusterRoutes()
