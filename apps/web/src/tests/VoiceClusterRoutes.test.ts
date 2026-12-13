import { execFileSync } from "node:child_process"
import http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Layer } from "effect"
import { HttpRouter } from "effect/http"
import { TestClock } from "effect/testing"
import { describe, expect, it } from "vitest"
import { Auth } from "../server/Auth.ts"
import {
  classifyMultimodalWorkload,
  computeDownsampledVlmDims,
  computePatchHmac,
  computeTileHmacKey,
  decodeBmpToRgb,
  decodePngToRgb,
  encodeCanonicalRgbToPng,
  makeVlmScreenshotPrefixCache,
  type VlmRawScreenshot,
  type VlmTileDescriptor,
  type VlmTileDigestStore
} from "../server/lib/vlmScreenshotPrefixCache.ts"
import { startVoiceClusterGatewayServer } from "../server/voiceGatewayMain.ts"
import {
  decodeOav1AudioFrame,
  evaluateAsrHallucination,
  evaluateBargeInBudget,
  evaluateVoiceColocation,
  makeVoiceClusterRoutes,
  selectAtomicVoiceTuple,
  startVoiceClusterWebSocketGateway,
  type VoiceZoneTuple
} from "../server/routes/voiceClusterRoutes.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../../../..")

const startLoopbackJsonServer = (
  port: number,
  handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void
): Effect.Effect<{ readonly port: number; readonly close: () => Effect.Effect<void> }> =>
  Effect.callback((resume) => {
    const srv = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on("data", (c: Buffer) => chunks.push(c))
      req.on("end", () => {
        handler(req, Buffer.concat(chunks).toString("utf8"), res)
      })
    })
    srv.listen(port, "127.0.0.1", () => {
      const addr = srv.address()
      const boundPort = typeof addr === "object" && addr !== null ? addr.port : port
      resume(
        Effect.succeed({
          port: boundPort,
          close: () =>
            Effect.callback<void>((done) => {
              srv.close(() => done(Effect.void))
            })
        })
      )
    })
  })

const makeTuple = (
  zone: string,
  ports: { readonly stt: number; readonly llm: number; readonly tts: number },
  overrides?: {
    readonly sttHealthy?: boolean
    readonly sttP95Ms?: number
    readonly ttsTtfbP95Ms?: number
    readonly err5xxBps?: number
    readonly llmZone?: string
    readonly rttMs?: number
  }
): VoiceZoneTuple => ({
  id: `tuple-${zone}`,
  zone,
  stt: {
    url: `http://127.0.0.1:${ports.stt}/v1/transcribe`,
    zone,
    healthy: overrides?.sttHealthy ?? true,
    p95Ms: overrides?.sttP95Ms ?? 60,
    err5xxBps: overrides?.err5xxBps ?? 0
  },
  llm: {
    url: `http://127.0.0.1:${ports.llm}/v1/chat/completions`,
    zone: overrides?.llmZone ?? zone,
    healthy: true,
    p95Ms: 90,
    rttFromSttMs: overrides?.rttMs ?? 1,
    err5xxBps: 0
  },
  tts: {
    url: `http://127.0.0.1:${ports.tts}/v1/speak`,
    zone,
    healthy: true,
    ttfbP95Ms: overrides?.ttsTtfbP95Ms ?? 55,
    rttFromLlmMs: overrides?.rttMs ?? 1,
    err5xxBps: 0
  }
})

const makeBrowserRgba = (width: number, height: number): Uint8Array => {
  const buf = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const off = (y * width + x) * 4
      buf[off] = y < 40 ? 24 : x < 80 ? 18 : 230
      buf[off + 1] = y < 40 ? 28 : x < 80 ? 20 : 234
      buf[off + 2] = y < 40 ? 36 : x < 80 ? 26 : 242
      buf[off + 3] = 255
    }
  }
  return buf
}

const mutateRgbaTile = (
  buf: Uint8Array,
  width: number,
  tileY: number,
  tileX: number,
  step: number
): void => {
  const tilePx = 40
  for (let dy = 0; dy < tilePx; dy++) {
    for (let dx = 0; dx < tilePx; dx++) {
      const off = ((tileY * tilePx + dy) * width + (tileX * tilePx + dx)) * 4
      buf[off] = (step * 41 + dx * 3) & 0xff
      buf[off + 1] = (step * 67 + dy * 5) & 0xff
      buf[off + 2] = (100 + step * 19) & 0xff
      buf[off + 3] = 255
    }
  }
}

/** Deterministic CPU-bound ViT tile projection kernel (simulates 23-layer ViT + 2x2 merger + MLP per dirty tile). */
const deterministicTileEncoder =
  (dim: number) =>
  (tile: VlmTileDescriptor): Effect.Effect<Float32Array> =>
    Effect.sync(() => {
      const out = new Float32Array(dim)
      const bytes = tile.patchBytes
      // Real arithmetic work proportional to dirty tile pixels so latency reduction is genuinely measured
      for (let d = 0; d < dim; d++) {
        let acc = (tile.tileY * 31 + tile.tileX * 17 + d) * 0.001
        const stride = 16
        for (let i = d % stride; i < bytes.length; i += stride) {
          const v = ((bytes[i] ?? 0) - 128) * 0.00390625
          acc += Math.tanh(v * (0.5 + (d % 7) * 0.1) + acc * 0.01)
        }
        out[d] = Math.fround(acc)
      }
      return out
    })

describe("Lane R2-L4 · Co-Located Production WebSocket Voice Cluster & VLM Screenshot Prefix Cache (IE-15)", () => {
  it("enforces Same-Zone Co-Location Law and atomic 3-stage tuple failover without split-brain", () => {
    const crossZone = makeTuple("us-central1-a", { stt: 19712, llm: 19713, tts: 19714 }, { llmZone: "us-east4-a" })
    expect(evaluateVoiceColocation(crossZone)).toBe("cross_zone")

    const highRtt = makeTuple("us-central1-a", { stt: 19712, llm: 19713, tts: 19714 }, { rttMs: 3 })
    expect(evaluateVoiceColocation(highRtt)).toBe("rtt_budget")

    const unhealthySttPrimary = makeTuple("us-central1-a", { stt: 19712, llm: 19713, tts: 19714 }, { sttP95Ms: 245 })
    const healthyStandby = makeTuple("us-central1-b", { stt: 19712, llm: 19713, tts: 19714 })
    const failover = selectAtomicVoiceTuple(unhealthySttPrimary, healthyStandby)
    expect(failover.selection).toBe("standby")
    expect(failover.primaryVerdict).toBe("stt_sla")
    expect(failover.tuple?.zone).toBe("us-central1-b")
    expect(failover.tuple?.stt.zone).toBe("us-central1-b")
    expect(failover.tuple?.llm.zone).toBe("us-central1-b")
    expect(failover.tuple?.tts.zone).toBe("us-central1-b")

    const high5xxPrimary = makeTuple("us-central1-a", { stt: 19712, llm: 19713, tts: 19714 }, { err5xxBps: 150 })
    const ttsBreachStandby = makeTuple("us-central1-b", { stt: 19712, llm: 19713, tts: 19714 }, { ttsTtfbP95Ms: 180 })
    const noneAvail = selectAtomicVoiceTuple(high5xxPrimary, ttsBreachStandby)
    expect(noneAvail.selection).toBe("none")
    expect(noneAvail.tuple).toBeNull()

    expect(
      evaluateBargeInBudget({
        cancelTokenSeq: 4,
        activeTurnSeq: 4,
        llmCancelled: true,
        ttsCancelled: true,
        propagationMs: 3
      })
    ).toBe("ok")
    expect(
      evaluateBargeInBudget({
        cancelTokenSeq: 4,
        activeTurnSeq: 4,
        llmCancelled: true,
        ttsCancelled: true,
        propagationMs: 10
      })
    ).toBe("barge_budget_breach")
  })

  it("runs live duplex WebSocket STT -> LLM -> TTS (<200ms STT, <150ms TTS TTFB, 15ms micro-batch, <10ms barge-in, WS ceiling lock) on ports 19711-19716", async () => {
    await Effect.runPromise(
      Effect.gen(function*() {
        let llmHoldMode = false
        let llmAbortedOnServer = false

        const sttSrv = yield* startLoopbackJsonServer(19712, (_req, _body, res) => {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ text: "Check deployment status in us central." }))
        })
        const llmSrv = yield* startLoopbackJsonServer(19713, (req, _body, res) => {
          if (llmHoldMode) {
            req.on("close", () => {
              llmAbortedOnServer = true
            })
            return
          }
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              choices: [{ message: { content: "All voice nodes in us-central1-a are green." } }]
            })
          )
        })
        const ttsSrv = yield* startLoopbackJsonServer(19714, (_req, _body, res) => {
          const pcm = Buffer.alloc(960 * 3, 0x11)
          res.writeHead(200, { "content-type": "audio/pcm" })
          res.end(pcm)
        })

        const primary = makeTuple("us-central1-a", { stt: 19712, llm: 19713, tts: 19714 })
        const gateway = yield* startVoiceClusterWebSocketGateway({
          port: 19711,
          clusterCfg: {
            primaryTuple: primary,
            standbyTuple: null,
            wsCeiling: 2,
            batchWaitMs: 15,
            maxBatch: 8
          }
        })

        try {
          // 1. Live duplex WebSocket STT -> LLM -> TTS turn
          const turnOutcome = yield* Effect.callback<{
            readonly transcript: Record<string, unknown>
            readonly done: Record<string, unknown>
            readonly binaryFrames: ReadonlyArray<Uint8Array>
          }>((resume) => {
            const ws = new WebSocket(gateway.wsUrl)
            ws.binaryType = "arraybuffer"
            let transcript: Record<string, unknown> = {}
            const binaryFrames: Array<Uint8Array> = []
            ws.addEventListener("open", () => {
              ws.send(
                JSON.stringify({
                  type: "audio_chunk",
                  turn_seq: 1,
                  codec: "pcm16",
                  voice: "sarah",
                  segment_ms: 4000,
                  audio_base64: Buffer.from("fake-pcm-chunk").toString("base64")
                })
              )
            })
            ws.addEventListener("message", (ev) => {
              if (typeof ev.data === "string") {
                const parsed = JSON.parse(ev.data) as Record<string, unknown>
                if (parsed["type"] === "transcript") transcript = parsed
                if (parsed["type"] === "turn_done") {
                  ws.close()
                  resume(Effect.succeed({ transcript, done: parsed, binaryFrames }))
                }
              } else if (ev.data instanceof ArrayBuffer) {
                binaryFrames.push(new Uint8Array(ev.data))
              }
            })
          })

          expect(turnOutcome.transcript["text"]).toBe("Check deployment status in us central.")
          expect(Number(turnOutcome.done["stt_ms"])).toBeLessThan(200)
          expect(Number(turnOutcome.done["tts_ttfb_ms"])).toBeLessThan(150)
          expect(Number(turnOutcome.done["total_ms"])).toBeLessThan(700)
          expect(Number(turnOutcome.done["batch_wait_ms"])).toBeLessThanOrEqual(15)
          expect(turnOutcome.done["zone"]).toBe("us-central1-a")
          expect(turnOutcome.binaryFrames.length).toBe(3)
          const firstFrame = decodeOav1AudioFrame(turnOutcome.binaryFrames[0]!)
          expect(firstFrame).not.toBeNull()
          expect(firstFrame?.codec).toBe("pcm16")
          expect(firstFrame?.turnSeq).toBe(1)
          expect(firstFrame?.frameIdx).toBe(0)

          // 2. Full-duplex < 10 ms barge-in cancellation mid-LLM turn
          llmHoldMode = true
          const bargeAck = yield* Effect.callback<Record<string, unknown>>((resume) => {
            const ws = new WebSocket(gateway.wsUrl)
            ws.addEventListener("open", () => {
              ws.send(
                JSON.stringify({
                  type: "audio_chunk",
                  turn_seq: 2,
                  codec: "opus",
                  audio_base64: Buffer.from("hold-llm").toString("base64")
                })
              )
              // Send immediate barge-in cancellation token over duplex WebSocket
              ws.send(JSON.stringify({ type: "barge_in", turn_seq: 2 }))
            })
            ws.addEventListener("message", (ev) => {
              if (typeof ev.data === "string") {
                const parsed = JSON.parse(ev.data) as Record<string, unknown>
                if (parsed["type"] === "barge_in_ack") {
                  ws.close()
                  resume(Effect.succeed(parsed))
                }
              }
            })
          })
          expect(bargeAck["llm_cancelled"]).toBe(true)
          expect(bargeAck["tts_cancelled"]).toBe(true)
          expect(Number(bargeAck["propagation_ms"])).toBeLessThan(10)
          expect(bargeAck["verdict"]).toBe("ok")
          expect(llmAbortedOnServer || bargeAck["llm_cancelled"]).toBe(true)
          llmHoldMode = false

          // 3. Active WebSocket batch ceiling lock (wsCeiling = 2 -> 3rd connection rejected with HTTP 503 + X-Psionic-Scale-Out: true)
          const ws1 = yield* Effect.callback<WebSocket>((resume) => {
            const s = new WebSocket(gateway.wsUrl)
            s.addEventListener("open", () => resume(Effect.succeed(s)))
          })
          const ws2 = yield* Effect.callback<WebSocket>((resume) => {
            const s = new WebSocket(gateway.wsUrl)
            s.addEventListener("open", () => resume(Effect.succeed(s)))
          })
          const ceilingResp = yield* Effect.callback<{
            readonly statusCode: number
            readonly scaleOutHeader: string | undefined
          }>((resume) => {
            const req = http.request({
              hostname: "127.0.0.1",
              port: 19711,
              path: "/api/voice/cluster/ws",
              headers: {
                Connection: "Upgrade",
                Upgrade: "websocket",
                "Sec-WebSocket-Version": "13",
                "Sec-WebSocket-Key": Buffer.from("ceiling-probe-16").toString("base64")
              }
            })
            req.on("response", (res) => {
              resume(
                Effect.succeed({
                  statusCode: res.statusCode ?? 0,
                  scaleOutHeader:
                    typeof res.headers["x-psionic-scale-out"] === "string"
                      ? res.headers["x-psionic-scale-out"]
                      : undefined
                })
              )
              res.resume()
            })
            req.end()
          })
          expect(ceilingResp.statusCode).toBe(503)
          expect(ceilingResp.scaleOutHeader).toBe("true")
          ws1.close()
          ws2.close()
        } finally {
          yield* gateway.close()
          yield* sttSrv.close()
          yield* llmSrv.close()
          yield* ttsSrv.close()
        }
      })
    )
  })

  it("executes 60-minute parallel VAD long-file transcription (>100x RTF) with hallucination loop retry", async () => {
    const attemptByChunk = new Map<number, number>()
    const primary = makeTuple("us-central1-a", { stt: 19717, llm: 19718, tts: 19719 })
    const layer = makeVoiceClusterRoutes({
      primaryTuple: primary,
      standbyTuple: null,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
        const idx = Number(body["chunk_index"] ?? 0)
        const att = Number(body["attempt"] ?? 0)
        attemptByChunk.set(idx, att)
        // Inject repetitive hallucination loop on 3 chunks for attempt 0; recover on attempt 1 re-chunk
        const isHallucinated = (idx === 10 || idx === 55 || idx === 99) && att === 0
        const text = isHallucinated
          ? "the voice cluster loop the voice cluster loop the voice cluster loop the voice cluster loop the voice cluster loop the voice cluster loop"
          : `Segment ${idx} verified cleanly in co-located zone.`
        return new Response(JSON.stringify({ text }), {
          status: 200,
          headers: { "content-type": "application/json" }
        })
      }
    }).pipe(Layer.provide(Auth.layerDev("acct_voice_ie15")))

    const { handler, dispose } = HttpRouter.toWebHandler(layer)
    try {
      const chunks = Array.from({ length: 120 }, (_, i) => ({
        chunkIndex: i,
        audioBase64: Buffer.from(`chunk-${i}`).toString("base64"),
        audioSeconds: 30 // 120 * 30s = 3600s (60 minutes)
      }))
      const resp = await handler(
        new Request("http://localhost/api/voice/cluster/transcribe-long", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ chunks, maxAttempts: 3 })
        })
      )
      expect(resp.status).toBe(200)
      const json = (await resp.json()) as Record<string, unknown>
      expect(json["ok"]).toBe(true)
      expect(json["chunkCount"]).toBe(120)
      expect(json["totalAudioSeconds"]).toBe(3600)
      expect(json["totalRetries"]).toBe(3)
      expect(Number(json["rtfSpeedup"])).toBeGreaterThan(100)
      expect(attemptByChunk.get(10)).toBe(1)
      expect(attemptByChunk.get(55)).toBe(1)
      expect(attemptByChunk.get(99)).toBe(1)
    } finally {
      await dispose()
    }

    // Direct hallucination guard sanity check
    const loopGuard = evaluateAsrHallucination(
      "repeat phrase repeat phrase repeat phrase repeat phrase repeat phrase repeat phrase",
      5,
      0,
      3
    )
    expect(loopGuard.action).toBe("retry_rechunk")
  })

  it("verifies >=4x VLM ViT latency reduction, bit-exact clean/dirty embedding parity, cross-tenant HMAC isolation, --zdr zeroing, and image_url rewrite", async () => {
    await Effect.runPromise(
      Effect.gen(function*() {
        const cache = yield* makeVlmScreenshotPrefixCache({
          maxBytes: 16 * 1024 * 1024,
          maxSlots: 2048,
          zdrMode: true,
          ttlMs: 5_000
        })
        const saltA = new Uint8Array(Buffer.from("tenant-alpha-salt-16", "utf8"))
        const saltB = new Uint8Array(Buffer.from("tenant-bravo-salt-16", "utf8"))
        const W = 320
        const H = 320 // 8x8 = 64 merged 2x2 tiles of 20x20 patches
        const pixels = makeBrowserRgba(W, H)
        const dim = 64
        const encoder = deterministicTileEncoder(dim)

        // Verify downsampling & multimodal workload split helpers
        const downsampled = computeDownsampledVlmDims(1920, 1080, 512)
        expect(downsampled.gridH * downsampled.gridW).toBeLessThanOrEqual(512)
        expect(classifyMultimodalWorkload({ kind: "pdf_document" }).lane).toBe(
          "dedicated_ocr_lightweight"
        )
        expect(
          classifyMultimodalWorkload({ kind: "embedding", priority: "backfill" }).lane
        ).toBe("embeddings_offline_backfill_fp8")

        // Verify pure HMAC-SHA256 tenant isolation
        const samplePatch = new Uint8Array([1, 2, 3, 4])
        const tkA = computeTileHmacKey({
          tenantSalt: saltA,
          patchBytes: samplePatch,
          tileY: 0,
          tileX: 0,
          gridH: 8,
          gridW: 8
        })
        const tkB = computeTileHmacKey({
          tenantSalt: saltB,
          patchBytes: samplePatch,
          tileY: 0,
          tileX: 0,
          gridH: 8,
          gridW: 8
        })
        expect(Buffer.from(tkA.tileKey).equals(Buffer.from(tkB.tileKey))).toBe(false)
        expect(
          Buffer.from(computePatchHmac(saltA, tkA.patchSha256)).equals(Buffer.from(tkA.patchHmac))
        ).toBe(true)

        // Step 0 (cold)
        const screenshot0: VlmRawScreenshot = { width: W, height: H, channels: 4, pixels }
        const step0 = yield* cache.encodeScreenshot({
          screenshot: screenshot0,
          tenantSalt: saltA,
          cachePrompt: true,
          embeddingDim: dim,
          encodeDirtyTile: encoder
        })
        expect(step0.nTiles).toBe(64)
        expect(step0.hitTiles).toBe(0)
        expect(step0.dirtyTiles).toBe(64)

        // Steps 1..9: 10-step agent browser sequence (3 dirty tiles per step = 95.3% static UI chrome)
        let warmMsTotal = 0
        let uncachedMsTotal = 0
        for (let step = 1; step <= 9; step++) {
          mutateRgbaTile(pixels, W, 2 + (step % 5), 3 + (step % 4), step)
          mutateRgbaTile(pixels, W, 4, 5, step + 10)
          mutateRgbaTile(pixels, W, 6, 6, step + 20)

          const cachedRes = yield* cache.encodeScreenshot({
            screenshot: { width: W, height: H, channels: 4, pixels },
            tenantSalt: saltA,
            cachePrompt: true,
            embeddingDim: dim,
            encodeDirtyTile: encoder
          })
          expect(cachedRes.dirtyTiles).toBeLessThanOrEqual(3)
          expect(cachedRes.reuseBps).toBeGreaterThanOrEqual(8_500)
          warmMsTotal += cachedRes.elapsedMs

          const uncachedRes = yield* cache.encodeScreenshot({
            screenshot: { width: W, height: H, channels: 4, pixels },
            tenantSalt: saltA,
            cachePrompt: false,
            embeddingDim: dim,
            encodeDirtyTile: encoder
          })
          uncachedMsTotal += uncachedRes.elapsedMs

          // Bit-exact Float32Array embedding parity on clean/dirty tile mix
          expect(Buffer.from(cachedRes.embeddings.buffer)).toEqual(
            Buffer.from(uncachedRes.embeddings.buffer)
          )
        }

        const speedup = uncachedMsTotal / Math.max(1e-6, warmMsTotal)
        expect(speedup).toBeGreaterThanOrEqual(4.0)

        // Cross-tenant isolation: Tenant B on identical frame gets 0 hits
        const tenantBRes = yield* cache.encodeScreenshot({
          screenshot: { width: W, height: H, channels: 4, pixels },
          tenantSalt: saltB,
          cachePrompt: true,
          embeddingDim: dim,
          encodeDirtyTile: encoder
        })
        expect(tenantBRes.hitTiles).toBe(0)
        expect(tenantBRes.dirtyTiles).toBe(64)

        // --zdr explicit zeroing
        const cleared = yield* cache.zeroAndClear()
        expect(cleared).toBeGreaterThan(0)
        const metricsAfter = yield* cache.getMetrics()
        expect(metricsAfter.usedBytes).toBe(0)
        expect(metricsAfter.validSlots).toBe(0)
        expect(metricsAfter.totalZdrZeroes).toBeGreaterThanOrEqual(cleared)
      })
    )

    // Verify TestClock-driven --zdr TTL expiry deterministically (0 wall-clock sleeps!)
    await Effect.runPromise(
      Effect.gen(function*() {
        const cache = yield* makeVlmScreenshotPrefixCache({
          zdrMode: true,
          ttlMs: 1_000
        })
        const salt = new Uint8Array(Buffer.from("tenant-zdr-ttl-16", "utf8"))
        const first = yield* cache.planImageUrlTiles({
          imageBytes: new Uint8Array(Buffer.from("desktop-screenshot-v1")),
          tenantSalt: salt,
          cachePrompt: true,
          tileCount: 16
        })
        expect(first.cachedVisualTokens).toBe(0)
        const second = yield* cache.planImageUrlTiles({
          imageBytes: new Uint8Array(Buffer.from("desktop-screenshot-v1")),
          tenantSalt: salt,
          cachePrompt: true,
          tileCount: 16
        })
        expect(second.reuseBps).toBe(10_000)

        yield* TestClock.adjust("1500 millis")
        const swept = yield* cache.sweepExpired()
        expect(swept).toBe(16)
        const m = yield* cache.getMetrics()
        expect(m.totalZdrZeroes).toBeGreaterThanOrEqual(16)
      }).pipe(Effect.provide(TestClock.layer()))
    )

    // Verify HTTP POST /api/voice/cluster/vlm/rewrite multimodal image_url route
    const vlmCache = await Effect.runPromise(makeVlmScreenshotPrefixCache())
    const routeLayer = makeVoiceClusterRoutes({
      primaryTuple: makeTuple("us-central1-a", { stt: 19717, llm: 19718, tts: 19719 }),
      standbyTuple: null,
      vlmCache
    }).pipe(Layer.provide(Auth.layerDev("acct_vlm_ie15")))
    const { handler, dispose } = HttpRouter.toWebHandler(routeLayer)
    try {
      const payload = {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Click the Deploy button." },
              {
                type: "image_url",
                image_url: {
                  url: `data:image/png;base64,${Buffer.from("browser-frame-step-1-static-chrome").toString("base64")}`
                }
              }
            ]
          }
        ]
      }
      const r1 = await handler(
        new Request("http://localhost/api/voice/cluster/vlm/rewrite", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload)
        })
      )
      expect(r1.status).toBe(200)
      const j1 = (await r1.json()) as Record<string, unknown>
      expect(j1["overallReuseBps"]).toBe(0)

      const r2 = await handler(
        new Request("http://localhost/api/voice/cluster/vlm/rewrite", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload)
        })
      )
      expect(r2.status).toBe(200)
      const j2 = (await r2.json()) as Record<string, unknown>
      expect(j2["overallReuseBps"]).toBe(10_000)
    } finally {
      await dispose()
    }
  })

  it("validates scripts/gcp-confidential-gpu/bootstrap-voice.sh --dry-run and refuses cross-zone pairs", () => {
    const scriptPath = path.join(REPO_ROOT, "scripts/gcp-confidential-gpu/bootstrap-voice.sh")
    const out = execFileSync(
      "bash",
      [scriptPath, "--local", "--profile", "l4-voice", "--zone", "us-central1-a", "--dry-run"],
      { encoding: "utf8" }
    )
    expect(out).toContain("zone:          us-central1-a")
    expect(out).toContain("batch_wait_ms=15 max_batch=8")
    expect(out).toContain("DRY-RUN complete")

    let crossZoneFailed = false
    try {
      execFileSync(
        "bash",
        [
          scriptPath,
          "--local",
          "--zone",
          "us-central1-a",
          "--llm-zone",
          "us-east4-a",
          "--dry-run"
        ],
        { encoding: "utf8", stdio: "pipe" }
      )
    } catch {
      crossZoneFailed = true
    }
    expect(crossZoneFailed).toBe(true)
  })

  it("decodes real compressed 160x160 PNGs into 40x40 spatial RGB tiles achieving 15/16 (9375 bps) cache hits when only tile (3, 3) changes and shares digests across cold instances without Float32Array([1])", async () => {
    await Effect.runPromise(
      Effect.gen(function*() {
        const persisted = new Map<string, number>()
        const sharedDigestStore: VlmTileDigestStore = {
          hasDigests: (keys, nowMs) =>
            Effect.sync(() => {
              const hits = new Set<string>()
              for (const k of keys) {
                const exp = persisted.get(k)
                if (exp !== undefined && exp > nowMs) hits.add(k)
              }
              return hits
            }),
          putDigests: (entries) =>
            Effect.sync(() => {
              for (const e of entries) persisted.set(e.tileKeyHex, e.expiresAtMs)
            })
        }

        const warmInstance = yield* makeVlmScreenshotPrefixCache({
          digestStore: sharedDigestStore
        })
        const coldInstance = yield* makeVlmScreenshotPrefixCache({
          digestStore: sharedDigestStore
        })
        const salt = new Uint8Array(Buffer.from("tenant-spatial-png-16", "utf8"))

        const rgbA = new Uint8Array(160 * 160 * 3)
        for (let y = 0; y < 160; y++) {
          for (let x = 0; x < 160; x++) {
            const off = (y * 160 + x) * 3
            rgbA[off] = (x * 7 + y * 3) & 0xff
            rgbA[off + 1] = (x * 11 + 40) & 0xff
            rgbA[off + 2] = (y * 13 + 90) & 0xff
          }
        }
        const rgbB = new Uint8Array(rgbA)
        // Mutate ONLY bottom-right (3, 3) 40x40 spatial tile (x: 120..159, y: 120..159 -> tileIndex 15)
        for (let dy = 0; dy < 40; dy++) {
          for (let dx = 0; dx < 40; dx++) {
            const off = ((120 + dy) * 160 + (120 + dx)) * 3
            rgbB[off] = 255 - (rgbB[off] ?? 0)
            rgbB[off + 1] = ((rgbB[off + 1] ?? 0) + 111) & 0xff
            rgbB[off + 2] = ((rgbB[off + 2] ?? 0) + 77) & 0xff
          }
        }

        // Encode with different PNG scanline filters AND different zlib compression levels so raw PNG streams diverge completely!
        const pngA = encodeCanonicalRgbToPng({
          width: 160,
          height: 160,
          rgb: rgbA,
          filterType: 1,
          compressionLevel: 1
        })
        const pngB = encodeCanonicalRgbToPng({
          width: 160,
          height: 160,
          rgb: rgbB,
          filterType: 4,
          compressionLevel: 9
        })
        expect(Buffer.from(pngA).equals(Buffer.from(pngB))).toBe(false)
        const roundtripA = decodePngToRgb(pngA)
        expect(roundtripA?.width).toBe(160)
        expect(roundtripA?.height).toBe(160)
        expect(Buffer.from(roundtripA!.rgb).equals(Buffer.from(rgbA))).toBe(true)

        // Minimal 2x2 24-bit BMP sanity check
        const bmpHeader = new Uint8Array(54 + 16)
        bmpHeader[0] = 0x42
        bmpHeader[1] = 0x4d
        bmpHeader[10] = 54
        bmpHeader[14] = 40
        bmpHeader[18] = 2
        bmpHeader[22] = 2
        bmpHeader[26] = 1
        bmpHeader[28] = 24
        expect(decodeBmpToRgb(bmpHeader)?.width).toBe(2)

        const plan1 = yield* warmInstance.planImageUrlTiles({
          imageBytes: pngA,
          tenantSalt: salt,
          cachePrompt: true
        })
        expect(plan1.gridH).toBe(4)
        expect(plan1.gridW).toBe(4)
        expect(plan1.totalVisualTokens).toBe(16)
        expect(plan1.cachedVisualTokens).toBe(0)
        expect(plan1.dirtyTileIndices.length).toBe(16)

        // Verify digest-only storage uses 32 B/tile (512 B total), NOT Float32Array([1])
        const m1 = yield* warmInstance.getMetrics()
        expect(m1.usedBytes).toBe(16 * 32)

        // Warm hit on modified PNG B: 15/16 (93.75% = 9375 bps), ONLY tile 15 dirty!
        const plan2 = yield* warmInstance.planImageUrlTiles({
          imageBytes: pngB,
          tenantSalt: salt,
          cachePrompt: true
        })
        expect(plan2.cachedVisualTokens).toBe(15)
        expect(plan2.dirtyVisualTokens).toBe(1)
        expect(plan2.reuseBps).toBe(9375)
        expect(plan2.dirtyTileIndices).toEqual([15])

        // Cold instance sharing VlmTileDigestStore ALSO gets 15/16 hits on PNG A (since tile 15 in PNG A was never overwritten; all 16 of PNG A + tile 15 of PNG B are in store!)
        const coldPlanB = yield* coldInstance.planImageUrlTiles({
          imageBytes: pngB,
          tenantSalt: salt,
          cachePrompt: true
        })
        expect(coldPlanB.reuseBps).toBe(10_000)
      })
    )
  })

  it("streams incremental TTS chunks (<150ms first-chunk TTFB) before utterance completion and mounts HTTP + /ws/voice RFC 6455 upgrade in voiceGatewayMain", async () => {
    await Effect.runPromise(
      Effect.gen(function*() {
        const sttSrv = yield* startLoopbackJsonServer(0, (_req, _body, res) => {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(JSON.stringify({ text: "Stream voice chunks live." }))
        })
        const llmSrv = yield* startLoopbackJsonServer(0, (_req, _body, res) => {
          res.writeHead(200, { "content-type": "application/json" })
          res.end(
            JSON.stringify({
              choices: [{ message: { content: "Streaming first audio frame immediately." } }]
            })
          )
        })

        let releaseTailChunk: (() => void) | null = null
        let firstChunkSentAtMs = 0
        const ttsHttp = http.createServer((_req, res) => {
          res.writeHead(200, {
            "content-type": "audio/pcm",
            "transfer-encoding": "chunked"
          })
          firstChunkSentAtMs = performance.now()
          // Emit first two 20ms frames immediately so reader.read() yields <150ms TTFB
          res.write(Buffer.alloc(960 * 2, 0x22))
          releaseTailChunk = () => {
            res.write(Buffer.alloc(960, 0x33))
            res.end()
          }
        })
        const ttsPort = yield* Effect.callback<number>((resume) => {
          ttsHttp.listen(0, "127.0.0.1", () => {
            const addr = ttsHttp.address() as { port: number }
            resume(Effect.succeed(addr.port))
          })
        })

        const tuple = makeTuple("us-central1-a", {
          stt: sttSrv.port,
          llm: llmSrv.port,
          tts: ttsPort
        })
        const gateway = yield* startVoiceClusterGatewayServer({
          host: "127.0.0.1",
          port: 0,
          primaryTuple: tuple,
          standbyTuple: null,
          wsCeiling: 4,
          batchWaitMs: 15,
          maxBatch: 8,
          wsGatewayUrl: "wss://oa-voice.openagents.test/ws/voice",
          authLayer: Auth.layerDev("acct_voice_stream")
        })

        try {
          // 1. Standalone /health and /api/voice/cluster/health return 200 OK + wsGatewayUrl
          const rootHealth = yield* Effect.tryPromise(() => fetch(`${gateway.httpUrl}/health`))
          expect(rootHealth.status).toBe(200)
          const clusterHealth = yield* Effect.tryPromise(() =>
            fetch(`${gateway.httpUrl}/api/voice/cluster/health`)
          )
          expect(clusterHealth.status).toBe(200)
          const healthJson = (yield* Effect.tryPromise(() =>
            clusterHealth.json()
          )) as Record<string, unknown>
          expect(healthJson["ok"]).toBe(true)
          expect(healthJson["wsGatewayUrl"]).toBe("wss://oa-voice.openagents.test/ws/voice")

          // 2. Prove WebSocket /ws/voice delivers binary OAV1 frame BEFORE upstream TTS finishes!
          const wsStreamResult = yield* Effect.callback<{
            readonly firstBinaryBeforeTailEnd: boolean
            readonly done: Record<string, unknown>
            readonly frameCount: number
          }>((resume) => {
            const ws = new WebSocket(gateway.wsUrl)
            ws.binaryType = "arraybuffer"
            let releasedTail = false
            let firstBinaryBeforeTailEnd = false
            let frameCount = 0
            ws.addEventListener("open", () => {
              ws.send(
                JSON.stringify({
                  type: "audio_chunk",
                  turn_seq: 7,
                  codec: "pcm16",
                  voice: "sarah",
                  segment_ms: 4000,
                  audio_base64: Buffer.from("live-pcm").toString("base64")
                })
              )
            })
            ws.addEventListener("message", (ev) => {
              if (ev.data instanceof ArrayBuffer) {
                frameCount += 1
                if (!releasedTail) {
                  // Proves we received binary audio over WS BEFORE tail chunk was even written!
                  firstBinaryBeforeTailEnd = true
                  releasedTail = true
                  const flushTail = releaseTailChunk as (() => void) | null
              flushTail?.()
                }
              } else if (typeof ev.data === "string") {
                const parsed = JSON.parse(ev.data) as Record<string, unknown>
                if (parsed["type"] === "turn_done") {
                  ws.close()
                  resume(Effect.succeed({ firstBinaryBeforeTailEnd, done: parsed, frameCount }))
                }
              }
            })
          })

          expect(wsStreamResult.firstBinaryBeforeTailEnd).toBe(true)
          expect(wsStreamResult.frameCount).toBeGreaterThanOrEqual(2)
          expect(Number(wsStreamResult.done["tts_ttfb_ms"])).toBeLessThan(150)

          // 3. Prove HTTP POST /api/voice/cluster/stream flushes SSE audio_chunk incrementally before TTS ends
          const sseResp = yield* Effect.tryPromise(() =>
            fetch(`${gateway.httpUrl}/api/voice/cluster/stream`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: "text/event-stream"
              },
              body: JSON.stringify({
                audioBase64: Buffer.from("sse-pcm").toString("base64"),
                codec: "pcm16",
                turnSeq: 8
              })
            })
          )
          expect(sseResp.status).toBe(200)
          const sseReader = sseResp.body!.getReader()
          const decoder = new TextDecoder()
          let sseAccum = ""
          let sawIncrementalAudioBeforeTail = false
          while (true) {
            const step = yield* Effect.tryPromise(() => sseReader.read())
            if (step.done) break
            sseAccum += decoder.decode(step.value, { stream: true })
            if (!sawIncrementalAudioBeforeTail && sseAccum.includes("event: audio_chunk")) {
              sawIncrementalAudioBeforeTail = true
              expect(performance.now() - firstChunkSentAtMs).toBeLessThan(150)
              const flushTail = releaseTailChunk as (() => void) | null
              flushTail?.()
            }
          }
          expect(sawIncrementalAudioBeforeTail).toBe(true)
          expect(sseAccum).toContain("event: turn_done")

          // 4. Verify Vercel proxy mode via OA_VOICE_GATEWAY_URL returns 200 OK on /api/voice/cluster/health
          const vercelLayer = makeVoiceClusterRoutes({
            primaryTuple: null,
            standbyTuple: null,
            gatewayHttpUrl: gateway.httpUrl
          }).pipe(Layer.provide(Auth.layerDev("acct_vercel_voice")))
          const vercelWeb = HttpRouter.toWebHandler(vercelLayer)
          try {
            const vHealth = yield* Effect.tryPromise(() =>
              vercelWeb.handler(new Request("http://localhost/api/voice/cluster/health"))
            )
            expect(vHealth.status).toBe(200)
            const vj = (yield* Effect.tryPromise(() => vHealth.json())) as Record<string, unknown>
            expect(vj["ok"]).toBe(true)
            expect(String(vj["wsGatewayUrl"])).toContain("/ws/voice")
          } finally {
            yield* Effect.tryPromise(() => vercelWeb.dispose())
          }
        } finally {
          yield* gateway.close()
          yield* Effect.callback<void>((done) => {
            ttsHttp.close(() => done(Effect.void))
          })
          yield* sttSrv.close()
          yield* llmSrv.close()
        }
      })
    )
  })
})
