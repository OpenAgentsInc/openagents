/**
 * Co-Located Production WebSocket Voice Cluster & VLM Prefix Cache Routes (`IE-15` / `OO-19`).
 *
 * Exposes:
 *   - `GET  /api/voice/cluster/health` (live tuple health + `wsGatewayUrl` for Cloud Run `oa-voice`)
 *   - `POST /api/voice/cluster/turn` (JSON summary OR incremental SSE/NDJSON/binary stream when `stream: true`)
 *   - `POST /api/voice/cluster/stream` (true incremental chunked TTS streaming `< 150 ms` first-chunk TTFB)
 *   - `POST /api/voice/cluster/transcribe-long` (parallel VAD transcription + hallucination retry)
 *   - `POST /api/voice/cluster/vlm/rewrite` (tenant-salted 2D `40x40` RGB VLM tile prefix cache)
 */
import { Clock, Effect, Queue, Schema, Stream } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { Auth } from "../Auth.ts"
import { deriveTenantCacheSalt } from "../lib/oaFleetRouter.ts"
import {
  attachVoiceClusterWebSocketUpgrade,
  decodeOav1AudioFrame,
  DEFAULT_VOICE_WS_PATHS,
  encodeOav1AudioFrame,
  evaluateAsrHallucination,
  evaluateBargeInBudget,
  evaluateVoiceColocation,
  evaluateVoiceTupleHealth,
  executeColocatedVoiceTurn,
  normalizeVoiceGatewayWsUrl,
  readDefaultClusterTuplesFromConfig,
  runTtsCodecMicroBatch,
  selectAtomicVoiceTuple,
  startVoiceClusterWebSocketGateway,
  VOICE_CLUSTER_BARGE_IN_MAX_MS,
  VOICE_CLUSTER_E2E_TURN_BUDGET_MS,
  VOICE_CLUSTER_HALLUCINATION_MAX_COMP_X100,
  VOICE_CLUSTER_HALLUCINATION_MAX_WPM,
  VOICE_CLUSTER_MAX_5XX_BPS,
  VOICE_CLUSTER_MAX_CROSS_ZONE_RTT_MS,
  VOICE_CLUSTER_MAX_WS_CEILING,
  VOICE_CLUSTER_STT_P95_BUDGET_MS,
  VOICE_CLUSTER_TTS_BATCH_WAIT_MAX_MS,
  VOICE_CLUSTER_TTS_MAX_BATCH,
  VOICE_CLUSTER_TTS_MAX_SEGMENT_MS,
  VOICE_CLUSTER_TTS_MIN_TOK_PER_SEC,
  VOICE_CLUSTER_TTS_TTFB_P95_BUDGET_MS,
  VoiceClusterError,
  type AttachedVoiceWsUpgradeHandle,
  type LiveVoiceWsGatewayHandle,
  type MicroBatchResult,
  type VoiceAudioCodec,
  type VoiceClusterConfig,
  type VoicePolicyVerdict,
  type VoiceStageEndpoint,
  type VoiceTurnExecutionResult,
  type VoiceZoneTuple
} from "../lib/voiceClusterGateway.ts"
import { makeVlmScreenshotPrefixCache } from "../lib/vlmScreenshotPrefixCache.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

export {
  attachVoiceClusterWebSocketUpgrade,
  decodeOav1AudioFrame,
  DEFAULT_VOICE_WS_PATHS,
  encodeOav1AudioFrame,
  evaluateAsrHallucination,
  evaluateBargeInBudget,
  evaluateVoiceColocation,
  evaluateVoiceTupleHealth,
  executeColocatedVoiceTurn,
  normalizeVoiceGatewayWsUrl,
  readDefaultClusterTuplesFromConfig,
  runTtsCodecMicroBatch,
  selectAtomicVoiceTuple,
  startVoiceClusterWebSocketGateway,
  VOICE_CLUSTER_BARGE_IN_MAX_MS,
  VOICE_CLUSTER_E2E_TURN_BUDGET_MS,
  VOICE_CLUSTER_HALLUCINATION_MAX_COMP_X100,
  VOICE_CLUSTER_HALLUCINATION_MAX_WPM,
  VOICE_CLUSTER_MAX_5XX_BPS,
  VOICE_CLUSTER_MAX_CROSS_ZONE_RTT_MS,
  VOICE_CLUSTER_MAX_WS_CEILING,
  VOICE_CLUSTER_STT_P95_BUDGET_MS,
  VOICE_CLUSTER_TTS_BATCH_WAIT_MAX_MS,
  VOICE_CLUSTER_TTS_MAX_BATCH,
  VOICE_CLUSTER_TTS_MAX_SEGMENT_MS,
  VOICE_CLUSTER_TTS_MIN_TOK_PER_SEC,
  VOICE_CLUSTER_TTS_TTFB_P95_BUDGET_MS,
  VoiceClusterError,
  type AttachedVoiceWsUpgradeHandle,
  type LiveVoiceWsGatewayHandle,
  type MicroBatchResult,
  type VoiceAudioCodec,
  type VoiceClusterConfig,
  type VoicePolicyVerdict,
  type VoiceStageEndpoint,
  type VoiceTurnExecutionResult,
  type VoiceZoneTuple
}

/* ---- Route Specs (explicit static authScope for check-architecture.mjs) ---- */

const ROUTE_VOICE_CLUSTER_HEALTH: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/voice/cluster/health",
  authScope: "public",
  summary:
    "Inspect co-located voice cluster zone tuple health, Cloud Run wsGatewayUrl, 15 ms micro-batch config, WS ceiling, and VLM tile cache telemetry"
}

const ROUTE_VOICE_CLUSTER_TURN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/voice/cluster/turn",
  authScope: "authenticated",
  summary:
    "Execute a co-located same-zone STT -> LLM -> TTS voice turn with atomic tuple failover and incremental first-chunk TTS TTFB"
}

const ROUTE_VOICE_CLUSTER_STREAM: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/voice/cluster/stream",
  authScope: "authenticated",
  summary:
    "Stream incremental co-located STT transcript + 20 ms OAV1 TTS audio chunks (< 150 ms first-chunk TTFB) over SSE, NDJSON, or binary HTTP"
}

const ROUTE_VOICE_CLUSTER_LONG_TRANSCRIBE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/voice/cluster/transcribe-long",
  authScope: "authenticated",
  summary:
    "Run parallel VAD long-file transcription with WPM/compression-ratio hallucination detection and bounded re-chunk retry"
}

const ROUTE_VOICE_CLUSTER_VLM_REWRITE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/voice/cluster/vlm/rewrite",
  authScope: "authenticated",
  summary:
    "Plan tenant-salted HMAC-SHA256 40x40 RGB VLM screenshot tile prefix cache hits for multimodal image_url prompts"
}

export const VOICE_CLUSTER_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_VOICE_CLUSTER_HEALTH,
  ROUTE_VOICE_CLUSTER_TURN,
  ROUTE_VOICE_CLUSTER_STREAM,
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
  turnSeq: Schema.optional(Schema.Number),
  stream: Schema.optional(Schema.Boolean)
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

const jsonResponse = (
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store", ...extraHeaders }
  }).pipe(Effect.orDie)

/* ---- Effect HTTP Router (Modular Route Factory) ---- */

export const makeVoiceClusterRoutes = (opts?: Partial<VoiceClusterConfig>) =>
  HttpRouter.addAll(
    Effect.gen(function*() {
      const auth = yield* Auth
      const envDefaults = yield* readDefaultClusterTuplesFromConfig()
      const vlmCache = opts?.vlmCache ?? (yield* makeVlmScreenshotPrefixCache())
      const gatewayHttpUrl = opts?.gatewayHttpUrl ?? envDefaults.gatewayHttpUrl
      const wsGatewayUrl =
        opts?.wsGatewayUrl ??
        normalizeVoiceGatewayWsUrl("", gatewayHttpUrl ?? "") ??
        envDefaults.wsGatewayUrl
      const ttsWsUrl = opts?.ttsWsUrl ?? envDefaults.ttsWsUrl
      const llmBearerToken = opts?.llmBearerToken ?? envDefaults.llmBearerToken

      const clusterCfg: VoiceClusterConfig = {
        primaryTuple:
          opts?.primaryTuple !== undefined ? opts.primaryTuple : envDefaults.primaryTuple,
        standbyTuple:
          opts?.standbyTuple !== undefined ? opts.standbyTuple : envDefaults.standbyTuple,
        wsCeiling: opts?.wsCeiling ?? envDefaults.wsCeiling,
        batchWaitMs: Math.min(
          VOICE_CLUSTER_TTS_BATCH_WAIT_MAX_MS,
          Math.max(1, opts?.batchWaitMs ?? envDefaults.batchWaitMs)
        ),
        maxBatch: Math.min(
          VOICE_CLUSTER_TTS_MAX_BATCH,
          Math.max(1, opts?.maxBatch ?? envDefaults.maxBatch)
        ),
        ...(gatewayHttpUrl !== undefined ? { gatewayHttpUrl } : {}),
        ...(wsGatewayUrl !== undefined ? { wsGatewayUrl } : {}),
        ...(ttsWsUrl !== undefined ? { ttsWsUrl } : {}),
        ...(llmBearerToken !== undefined ? { llmBearerToken } : {}),
        fetchImpl: opts?.fetchImpl,
        vlmCache
      }

      const fetchFn = clusterCfg.fetchImpl ?? globalThis.fetch

      const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
        auth.resolveHeaders(
          req.headers as Readonly<Record<string, string | undefined>>,
          req.method,
          req.url
        )

      const proxyVoiceGatewayPost = (
        req: HttpServerRequest.HttpServerRequest,
        remotePath: string,
        rawBodyText: string
      ): Effect.Effect<HttpServerResponse.HttpServerResponse, VoiceClusterError> =>
        Effect.gen(function*() {
          const base = clusterCfg.gatewayHttpUrl ?? ""
          const authHeader = req.headers["authorization"]
          const acceptHeader = req.headers["accept"]
          const upstreamResp = yield* Effect.tryPromise({
            try: () =>
              fetchFn(`${base}${remotePath}`, {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  ...(typeof authHeader === "string" && authHeader.length > 0
                    ? { authorization: authHeader }
                    : {}),
                  ...(typeof acceptHeader === "string" && acceptHeader.length > 0
                    ? { accept: acceptHeader }
                    : {})
                },
                body: rawBodyText,
                signal: AbortSignal.timeout(VOICE_CLUSTER_TTS_MAX_SEGMENT_MS + 5_000)
              }),
            catch: (err) =>
              new VoiceClusterError({
                code: "no_healthy_colocated_tuple",
                status: 502,
                message: `Remote voice gateway unreachable: ${String(err)}`
              })
          })
          const contentType = upstreamResp.headers.get("content-type") ?? "application/json"
          if (upstreamResp.body && contentType.includes("event-stream")) {
            const proxyBody = upstreamResp.body
            return HttpServerResponse.stream(
              Stream.fromReadableStream({
                evaluate: () => proxyBody,
                onError: (e: unknown) => e
              }).pipe(Stream.orDie),
              {
                status: upstreamResp.status,
                headers: {
                  "content-type": contentType,
                  "cache-control": "no-store",
                  "x-accel-buffering": "no"
                }
              }
            )
          }
          const text = yield* Effect.tryPromise({
            try: () => upstreamResp.text(),
            catch: (err) =>
              new VoiceClusterError({
                code: "tts_failed",
                status: 502,
                message: String(err)
              })
          })
          return HttpServerResponse.text(text, {
            status: upstreamResp.status,
            headers: {
              "content-type": contentType,
              "cache-control": "no-store"
            }
          })
        })

      const streamVoiceTurnResponse = (
        req: HttpServerRequest.HttpServerRequest,
        body: typeof VoiceTurnBodySchema.Type
      ): Effect.Effect<HttpServerResponse.HttpServerResponse, VoiceClusterError> =>
        Effect.gen(function*() {
          const sel = selectAtomicVoiceTuple(clusterCfg.primaryTuple, clusterCfg.standbyTuple)
          if (!sel.tuple || sel.selection === "none") {
            if (clusterCfg.gatewayHttpUrl) {
              return yield* proxyVoiceGatewayPost(
                req,
                "/api/voice/cluster/stream",
                JSON.stringify({ ...body, stream: true })
              )
            }
            return yield* new VoiceClusterError({
              code: "no_healthy_colocated_tuple",
              status: 503,
              message: `No healthy same-zone co-located voice tuple available (primary verdict: ${sel.primaryVerdict})`
            })
          }
          const segmentMs = body.segmentMs ?? 4_000
          if (segmentMs < 1 || segmentMs > VOICE_CLUSTER_TTS_MAX_SEGMENT_MS) {
            return yield* new VoiceClusterError({
              code: "segment_too_long",
              status: 400,
              message: `TTS segment length ${segmentMs} ms exceeds 30,000 ms prosody cap`
            })
          }

          const accept = String(req.headers["accept"] ?? "").toLowerCase()
          const format: "binary" | "ndjson" | "sse" = accept.includes("application/octet-stream")
            ? "binary"
            : accept.includes("application/x-ndjson")
              ? "ndjson"
              : "sse"

          const encoder = new TextEncoder()
          const turnSeq = body.turnSeq ?? 1
          const codec: VoiceAudioCodec = body.codec ?? "pcm16"

          const encodeEvent = (eventName: string, payload: Record<string, unknown>): Uint8Array => {
            const json = JSON.stringify(payload)
            if (format === "ndjson") return encoder.encode(`${json}\n`)
            return encoder.encode(`event: ${eventName}\ndata: ${json}\n\n`)
          }

          const bytesStream = Stream.callback<Uint8Array>((queue) =>
            Effect.gen(function*() {
              const abortCtrl = new AbortController()
              yield* Effect.addFinalizer(() =>
                Effect.sync(() => {
                  abortCtrl.abort()
                })
              )
              yield* Effect.forkScoped(
                executeColocatedVoiceTurn({
                  cfg: clusterCfg,
                  audioBase64: body.audioBase64,
                  prevPrefixText: body.prevPrefixText,
                  systemPrompt: body.systemPrompt,
                  voice: body.voice,
                  codec,
                  segmentMs,
                  turnSeq,
                  abortSignal: abortCtrl.signal,
                  onTranscript: (info) =>
                    format === "binary"
                      ? Effect.void
                      : Queue.offer(
                          queue,
                          encodeEvent("transcript", {
                            type: "transcript",
                            turn_seq: turnSeq,
                            zone: info.zone,
                            tuple_selection: info.tupleSelection,
                            text: info.transcript,
                            stt_ms: info.sttMs
                          })
                        ).pipe(Effect.asVoid),
                  onTtsFrames: (batch) =>
                    Effect.gen(function*() {
                      if (format === "binary") {
                        for (const frame of batch.frames) {
                          yield* Queue.offer(queue, frame)
                        }
                        return
                      }
                      yield* Queue.offer(
                        queue,
                        encodeEvent("audio_chunk", {
                          type: "audio_chunk",
                          turn_seq: turnSeq,
                          batch_index: batch.batchIndex,
                          tts_ttfb_ms: batch.ttsTtfbMs,
                          frames_base64: batch.frames.map((f) => Buffer.from(f).toString("base64"))
                        })
                      )
                    })
                }).pipe(
                  Effect.tap((res) =>
                    format === "binary"
                      ? Effect.void
                      : Queue.offer(
                          queue,
                          encodeEvent("turn_done", {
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
                        ).pipe(Effect.asVoid)
                  ),
                  Effect.catch((err) =>
                    format === "binary"
                      ? Effect.void
                      : Queue.offer(
                          queue,
                          encodeEvent("error", {
                            type: "error",
                            turn_seq: turnSeq,
                            code: err.code,
                            error: err.message
                          })
                        ).pipe(Effect.asVoid)
                  ),
                  Effect.ensuring(Queue.end(queue))
                )
              )
            })
          )

          const contentType =
            format === "binary"
              ? "application/octet-stream"
              : format === "ndjson"
                ? "application/x-ndjson; charset=utf-8"
                : "text/event-stream; charset=utf-8"

          return HttpServerResponse.stream(bytesStream, {
            status: 200,
            headers: {
              "content-type": contentType,
              "cache-control": "no-store",
              "x-accel-buffering": "no",
              "x-oa-voice-zone": sel.tuple.zone,
              "x-oa-voice-tuple": sel.selection
            }
          })
        })

      return [
        declareRoute(ROUTE_VOICE_CLUSTER_HEALTH, () =>
          Effect.gen(function*() {
            const sel = selectAtomicVoiceTuple(clusterCfg.primaryTuple, clusterCfg.standbyTuple)
            const cacheMetrics = yield* vlmCache.getMetrics()

            if (sel.tuple === null && clusterCfg.gatewayHttpUrl) {
              const remoteHealth = yield* Effect.tryPromise({
                try: async () => {
                  const res = await fetchFn(
                    `${clusterCfg.gatewayHttpUrl}/api/voice/cluster/health`,
                    {
                      method: "GET",
                      headers: { accept: "application/json" },
                      signal: AbortSignal.timeout(3_000)
                    }
                  )
                  const json = (await res.json()) as Record<string, unknown>
                  return { status: res.status, json }
                },
                catch: () => null
              }).pipe(Effect.orElseSucceed(() => null))

              if (remoteHealth !== null && remoteHealth.json["ok"] === true) {
                return yield* jsonResponse(
                  {
                    ...remoteHealth.json,
                    wsGatewayUrl:
                      clusterCfg.wsGatewayUrl ??
                      (typeof remoteHealth.json["wsGatewayUrl"] === "string"
                        ? remoteHealth.json["wsGatewayUrl"]
                        : null),
                    gatewayUrl: clusterCfg.gatewayHttpUrl,
                    vlmPrefixCache: cacheMetrics
                  },
                  200
                )
              }
            }

            return yield* jsonResponse(
              {
                ok: sel.tuple !== null,
                selection: sel.selection,
                primaryVerdict: sel.primaryVerdict,
                zone: sel.tuple?.zone ?? null,
                wsGatewayUrl: clusterCfg.wsGatewayUrl ?? null,
                gatewayUrl: clusterCfg.gatewayHttpUrl ?? null,
                ttsWsUrl: clusterCfg.ttsWsUrl ?? null,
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
            const accept = String(req.headers["accept"] ?? "").toLowerCase()
            if (body.stream === true || accept.includes("text/event-stream")) {
              return yield* streamVoiceTurnResponse(req, body)
            }

            const sel = selectAtomicVoiceTuple(clusterCfg.primaryTuple, clusterCfg.standbyTuple)
            if (!sel.tuple && clusterCfg.gatewayHttpUrl) {
              return yield* proxyVoiceGatewayPost(
                req,
                "/api/voice/cluster/turn",
                JSON.stringify(body)
              )
            }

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

        declareRoute(ROUTE_VOICE_CLUSTER_STREAM, (req) =>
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
            return yield* streamVoiceTurnResponse(req, body)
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
                  const j = yield* Effect.tryPromise({
                    try: () => resp.json() as Promise<Record<string, unknown>>,
                    catch: (err) =>
                      new VoiceClusterError({ code: "stt_failed", status: 502, message: String(err) })
                  })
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
              text: sorted
                .map((s) => s.text)
                .filter(Boolean)
                .join(" "),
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
