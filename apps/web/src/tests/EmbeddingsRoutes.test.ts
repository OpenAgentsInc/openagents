import http from "node:http"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { fileURLToPath } from "node:url"
import { Effect, Layer } from "effect"
import { HttpRouter } from "effect/http"
import { describe, expect, it } from "vitest"
// @ts-expect-error ESM script module outside src/
import * as checkArchMod from "../../scripts/check-architecture.mjs"
import { Auth } from "../server/Auth.ts"
import {
  admitEmbeddingsRequest,
  decodeEmbeddingFloat32Base64,
  EMBEDDINGS_ROUTE_SPECS,
  evaluateEmbeddingsSlaAndParity,
  evaluateSiliconRooflineGate,
  isValidMatryoshkaDimension,
  makeEmbeddingsRoutes,
  MATRYOSHKA_SUPPORTED_DIMS,
  PSIONIC_QWEN3_EMBED_MODEL_ID,
  routeEmbeddingsQueueWithCaps,
  truncateAndNormalizeMatryoshka
} from "../server/routes/embeddingsRoutes.ts"
import { validateDeclaredRouteSpecs } from "../server/routes/routeAuth.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, "../..")

const { auditEffectRatchetFile } = checkArchMod as {
  readonly auditEffectRatchetFile: (
    relPath: string,
    content: string
  ) => {
    readonly counts: Readonly<Record<string, number>>
    readonly hardViolations: ReadonlyArray<string>
  }
}

/** Deterministic semantic fixture vector (1024-d) for loopback HTTP verification. */
const makeDeterministic1024Vector = (text: string): Array<number> => {
  let seed = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    seed ^= text.charCodeAt(i)
    seed = Math.imul(seed, 16777619) >>> 0
  }
  const raw = new Array<number>(1024)
  let sumSq = 0
  for (let d = 0; d < 1024; d += 1) {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    const scale = d < 128 ? 2.5 : d < 256 ? 1.5 : d < 512 ? 0.9 : 0.45
    const v = (((seed >>> 0) / 4294967295) * 2 - 1) * scale
    raw[d] = v
    sumSq += v * v
  }
  const inv = 1 / Math.sqrt(sumSq)
  for (let d = 0; d < 1024; d += 1) {
    raw[d] = (raw[d] ?? 0) * inv
  }
  return raw
}

const l2Norm = (vec: ReadonlyArray<number> | Float32Array): number => {
  let sum = 0
  for (let i = 0; i < vec.length; i += 1) {
    const v = Number(vec[i] ?? 0)
    sum += v * v
  }
  return Math.sqrt(sum)
}

const startLoopbackPsionicEmbedUpstream = (
  port: number,
  options?: {
    readonly batchDelayMs?: number
    readonly onRequest?: (meta: {
      readonly queueHeader: string
      readonly zdrHeader: string
      readonly nInputs: number
      readonly dimensions: number
    }) => void
  }
): Promise<{ readonly url: string; readonly close: () => Promise<void> }> =>
  new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.method === "GET" && req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(
          JSON.stringify({
            status: "ok",
            model: PSIONIC_QWEN3_EMBED_MODEL_ID,
            dtype: "fp8_e4m3",
            matryoshka_dims: MATRYOSHKA_SUPPORTED_DIMS
          })
        )
        return
      }

      const chunks: Array<Buffer> = []
      req.on("data", (chunk: Buffer) => chunks.push(chunk))
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<
          string,
          unknown
        >
        const rawInput = body["input"]
        const inputs = Array.isArray(rawInput)
          ? rawInput.map((x) => String(x))
          : [String(rawInput ?? "")]
        const dims =
          typeof body["dimensions"] === "number" ? (body["dimensions"] as 128 | 256 | 512 | 1024) : 1024
        const fmt = body["encoding_format"] === "base64" ? "base64" : "float"
        const queueHeader = String(
          req.headers["x-openagents-embed-queue"] ?? req.headers["x-psionic-queue"] ?? ""
        )
        const zdrHeader = String(req.headers["x-openagents-zdr"] ?? "")

        options?.onRequest?.({
          queueHeader,
          zdrHeader,
          nInputs: inputs.length,
          dimensions: dims
        })

        const respond = () => {
          const data = inputs.map((text, index) => {
            const full = makeDeterministic1024Vector(text)
            const truncated = truncateAndNormalizeMatryoshka(full, dims)
            if (fmt === "base64") {
              const buf = Buffer.allocUnsafe(truncated.length * 4)
              for (let i = 0; i < truncated.length; i += 1) {
                buf.writeFloatLE(truncated[i] ?? 0, i * 4)
              }
              return { object: "embedding", index, embedding: buf.toString("base64") }
            }
            return { object: "embedding", index, embedding: truncated }
          })
          const promptTokens = inputs.reduce(
            (acc, s) => acc + Math.max(1, Math.ceil(Buffer.byteLength(s, "utf8") / 4)),
            0
          )
          res.writeHead(200, {
            "content-type": "application/json",
            "x-psionic-dtype": "fp8_e4m3"
          })
          res.end(
            JSON.stringify({
              object: "list",
              data,
              model: String(body["model"] ?? PSIONIC_QWEN3_EMBED_MODEL_ID),
              usage: { prompt_tokens: promptTokens, total_tokens: promptTokens }
            })
          )
        }

        // Simulate heavy batch GPU occupancy only on repo_index_batch lane
        if (queueHeader === "repo_index_batch" && (options?.batchDelayMs ?? 0) > 0) {
          // arch-allow-timer: intentional simulated slow batch upstream to prove interactive_rag queue isolation
          setTimeout(respond, options?.batchDelayMs ?? 0)
        } else {
          respond()
        }
      })
    })
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => {
      resolve({
        url: `http://127.0.0.1:${port}/v1/embeddings`,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done())
          })
      })
    })
  })

describe("RC-12 FP8 + Matryoshka /v1/embeddings Gateway & Zero-Slop Effect Ratchet", () => {
  it("enforces zero Effect anti-slop ratchet counters on embeddingsRoutes.ts and valid static route auth specs", async () => {
    const fs = await import("node:fs/promises")
    const routePath = path.join(WEB_ROOT, "src/server/routes/embeddingsRoutes.ts")
    const source = await fs.readFile(routePath, "utf8")
    const audit = auditEffectRatchetFile("apps/web/src/server/routes/embeddingsRoutes.ts", source)

    expect(audit).toEqual({
      counts: {
        eventEmitterClasses: 0,
        nonWorkerPlainErrorClasses: 0,
        fsSyncCalls: 0,
        swallowedCatches: 0,
        rawFetchCalls: 0,
        rawProcessEnvReads: 0,
        effectRunCalls: 0,
        unsafePrimitiveCalls: 0,
        consoleCalls: 0,
        rawTimerCalls: 0,
        newPromiseCalls: 0
      },
      hardViolations: []
    })

    expect(validateDeclaredRouteSpecs(EMBEDDINGS_ROUTE_SPECS)).toEqual([])
  })

  it("mirrors #authority runtime/gateway/embed-policy.coax verdicts across Matryoshka dims, ZDR, SLA, and silicon rooflines", () => {
    for (const dim of MATRYOSHKA_SUPPORTED_DIMS) {
      expect(isValidMatryoshkaDimension(dim, 1024)).toBe(true)
      expect(
        admitEmbeddingsRequest({
          nInputs: 2,
          totalTokens: 128,
          dimensions: dim,
          maxDimensions: 1024,
          encodingFormat: "float",
          zdr: true,
          persistLog: false
        })
      ).toBe("ok")
    }

    // Invalid Matryoshka dimensions rejected
    for (const badDim of [0, 64, 192, 384, 768, 1536, 2048]) {
      expect(isValidMatryoshkaDimension(badDim, 1024)).toBe(false)
      expect(
        admitEmbeddingsRequest({
          nInputs: 1,
          totalTokens: 16,
          dimensions: badDim,
          encodingFormat: "float",
          zdr: false,
          persistLog: false
        })
      ).toBe("invalid_dim")
    }

    // --zdr strictly refuses prompt/vector persistence
    expect(
      admitEmbeddingsRequest({
        nInputs: 1,
        totalTokens: 32,
        dimensions: 512,
        encodingFormat: "float",
        zdr: true,
        persistLog: true
      })
    ).toBe("zdr_persist")

    // Dual-queue routing & independent capacity caps
    expect(
      routeEmbeddingsQueueWithCaps({
        requestedQueue: "auto",
        nInputs: 1,
        totalTokens: 64,
        interactiveInflight: 0,
        interactiveCap: 16,
        batchInflight: 8,
        batchCap: 8
      })
    ).toEqual({ ok: true, queue: "interactive_rag" })

    expect(
      routeEmbeddingsQueueWithCaps({
        requestedQueue: "auto",
        nInputs: 16,
        totalTokens: 4096,
        interactiveInflight: 0,
        interactiveCap: 16,
        batchInflight: 8,
        batchCap: 8
      })
    ).toEqual({ ok: false, verdict: "batch_busy" })

    // Parity & SLA verifier
    expect(
      evaluateEmbeddingsSlaAndParity({
        meanCosineBps: 9_962,
        rankPreservationBps: 9_921,
        interactiveP95Us: 4_200,
        batchTokPerSec: 68_400
      })
    ).toBe("ok")
    expect(
      evaluateEmbeddingsSlaAndParity({
        meanCosineBps: 9_899,
        rankPreservationBps: 9_950,
        interactiveP95Us: 4_200,
        batchTokPerSec: 68_400
      })
    ).toBe("cosine_parity")

    // Silicon roofline verifier (H100 >= 20K, PRO 6000 >= 15K, TPU >= 22K, T=1 DRAM >= 60%)
    expect(
      evaluateSiliconRooflineGate({
        arch: "h100",
        decodeBwPctX100: 6_450,
        pp4096TokPerSec: 24_500
      })
    ).toBe("ok")
    expect(
      evaluateSiliconRooflineGate({
        arch: "h100",
        decodeBwPctX100: 5_990,
        pp4096TokPerSec: 24_500
      })
    ).toBe("decode_bw_floor")
    expect(
      evaluateSiliconRooflineGate({
        arch: "rtx_pro_6000",
        decodeBwPctX100: 6_800,
        pp4096TokPerSec: 14_999
      })
    ).toBe("prefill_floor")
    expect(
      evaluateSiliconRooflineGate({
        arch: "tpu",
        decodeBwPctX100: 7_100,
        pp4096TokPerSec: 21_999
      })
    ).toBe("prefill_floor")
  })

  it("serves live E2E /v1/embeddings & /api/v1/embeddings across {128, 256, 512, 1024} (float & base64) on port 19823", async () => {
    const observed: Array<{
      readonly queueHeader: string
      readonly zdrHeader: string
      readonly nInputs: number
      readonly dimensions: number
    }> = []
    const upstream = await startLoopbackPsionicEmbedUpstream(19823, {
      onRequest: (m) => observed.push(m)
    })

    const layer = makeEmbeddingsRoutes({
      upstreamUrl: upstream.url,
      interactiveCap: 16,
      batchCap: 4
    }).pipe(Layer.provide(Auth.layerDev("acct_rc12_embed")))

    const { handler, dispose } = HttpRouter.toWebHandler(layer)

    try {
      for (const dim of MATRYOSHKA_SUPPORTED_DIMS) {
        const res = await handler(
          new Request("http://localhost/v1/embeddings", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-openagents-zdr": "true"
            },
            body: JSON.stringify({
              model: PSIONIC_QWEN3_EMBED_MODEL_ID,
              input: ["effect v4 fiber semaphore", "psionic fp8 matryoshka embeddings"],
              dimensions: dim,
              encoding_format: "float"
            })
          })
        )
        expect(res.status).toBe(200)
        expect(res.headers.get("x-openagents-embed-queue")).toBe("interactive_rag")
        expect(res.headers.get("x-openagents-zdr")).toBe("enforced")
        expect(res.headers.get("x-psionic-dtype")).toBe("fp8_e4m3")
        expect(res.headers.get("x-psionic-dimensions")).toBe(String(dim))

        const json = (await res.json()) as {
          readonly object: string
          readonly data: ReadonlyArray<{ readonly index: number; readonly embedding: Array<number> }>
          readonly usage: { readonly prompt_tokens: number; readonly total_tokens: number }
        }
        expect(json.object).toBe("list")
        expect(json.data.length).toBe(2)
        for (const item of json.data) {
          expect(item.embedding.length).toBe(dim)
          expect(Math.abs(l2Norm(item.embedding) - 1.0)).toBeLessThan(1e-4)
        }
      }

      // Base64 encoding format on /api/v1/embeddings
      const b64Res = await handler(
        new Request("http://localhost/api/v1/embeddings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "text-embedding-3-small",
            input: "matryoshka base64 wire test",
            dimensions: 256,
            encoding_format: "base64"
          })
        })
      )
      expect(b64Res.status).toBe(200)
      const b64Json = (await b64Res.json()) as {
        readonly data: ReadonlyArray<{ readonly embedding: string }>
      }
      const decodedVec = decodeEmbeddingFloat32Base64(b64Json.data[0]?.embedding ?? "")
      expect(decodedVec.length).toBe(256)
      expect(Math.abs(l2Norm(decodedVec) - 1.0)).toBeLessThan(1e-4)

      // Reject unsupported Matryoshka dimension (384) and ZDR persistence attempt
      const badDimRes = await handler(
        new Request("http://localhost/v1/embeddings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input: "test", dimensions: 384 })
        })
      )
      expect(badDimRes.status).toBe(400)

      const badZdrRes = await handler(
        new Request("http://localhost/v1/embeddings", {
          method: "POST",
          headers: { "content-type": "application/json", "x-openagents-zdr": "true" },
          body: JSON.stringify({ input: "secret repo snippet", dimensions: 512, persist_log: true })
        })
      )
      expect(badZdrRes.status).toBe(400)

      expect(observed.some((m) => m.zdrHeader === "true")).toBe(true)
    } finally {
      await dispose()
      await upstream.close()
    }
  })

  it("proves dual-queue isolation on port 19824: saturated slow repo_index_batch never blocks <12ms P95 interactive_rag", async () => {
    const upstream = await startLoopbackPsionicEmbedUpstream(19824, {
      batchDelayMs: 65
    })

    const layer = makeEmbeddingsRoutes({
      upstreamUrl: upstream.url,
      interactiveCap: 16,
      batchCap: 2
    }).pipe(Layer.provide(Auth.layerDev("acct_rc12_dual_queue")))

    const { handler, dispose } = HttpRouter.toWebHandler(layer)

    try {
      // Saturate both repo_index_batch slots (cap = 2, each takes ~65 ms)
      const batchInputs = Array.from({ length: 12 }, (_, i) => `repo file chunk #${i} content`)
      const batch1Promise = handler(
        new Request("http://localhost/v1/embeddings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input: batchInputs, dimensions: 512 })
        })
      )
      const batch2Promise = handler(
        new Request("http://localhost/v1/embeddings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input: batchInputs, dimensions: 512 })
        })
      )

      // Yield briefly to let both batch requests enter upstream flight
      await Effect.runPromise(Effect.yieldNow)

      // A 3rd batch request hits batch_busy (429), proving batch cap is saturated
      const batch3Res = await handler(
        new Request("http://localhost/v1/embeddings", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-openagents-embed-queue": "repo_index_batch"
          },
          body: JSON.stringify({ input: batchInputs, dimensions: 512 })
        })
      )
      expect(batch3Res.status).toBe(429)

      // While repo_index_batch is 100% saturated, fire 10 single-query interactive_rag requests
      const ragLatenciesMs: Array<number> = []
      for (let q = 0; q < 10; q += 1) {
        const t0 = performance.now()
        const ragRes = await handler(
          new Request("http://localhost/v1/embeddings", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              input: `live agent memory lookup ${q}`,
              dimensions: 128
            })
          })
        )
        const dt = performance.now() - t0
        expect(ragRes.status).toBe(200)
        expect(ragRes.headers.get("x-openagents-embed-queue")).toBe("interactive_rag")
        ragLatenciesMs.push(dt)
      }

      const sorted = [...ragLatenciesMs].sort((a, b) => a - b)
      const p95Ms = sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)] ?? 999
      expect(p95Ms).toBeLessThan(12)

      const [b1, b2] = await Promise.all([batch1Promise, batch2Promise])
      expect(b1.status).toBe(200)
      expect(b2.status).toBe(200)

      const healthRes = await handler(new Request("http://localhost/api/v1/embeddings/health"))
      expect(healthRes.status).toBe(200)
      const health = (await healthRes.json()) as {
        readonly ok: boolean
        readonly queues: {
          readonly interactive_rag: { readonly completed: number; readonly inflight: number }
          readonly repo_index_batch: {
            readonly completed: number
            readonly rejectedBusy: number
            readonly inflight: number
          }
        }
      }
      expect(health.ok).toBe(true)
      expect(health.queues.interactive_rag.completed).toBe(10)
      expect(health.queues.interactive_rag.inflight).toBe(0)
      expect(health.queues.repo_index_batch.completed).toBe(2)
      expect(health.queues.repo_index_batch.rejectedBusy).toBeGreaterThanOrEqual(1)
      expect(health.queues.repo_index_batch.inflight).toBe(0)
    } finally {
      await dispose()
      await upstream.close()
    }
  })

  it("normalizes bare origin PSIONIC_EMBED_URL to /v1/embeddings", async () => {
    const { normalizeEmbeddingsUpstreamUrl } = await import("../server/routes/embeddingsRoutes.ts")
    expect(normalizeEmbeddingsUpstreamUrl("https://embed.8-231-45-72.sslip.io")).toBe(
      "https://embed.8-231-45-72.sslip.io/v1/embeddings"
    )
    expect(normalizeEmbeddingsUpstreamUrl("https://embed.8-231-45-72.sslip.io/")).toBe(
      "https://embed.8-231-45-72.sslip.io/v1/embeddings"
    )
    expect(normalizeEmbeddingsUpstreamUrl("https://embed.8-231-45-72.sslip.io/v1/embeddings")).toBe(
      "https://embed.8-231-45-72.sslip.io/v1/embeddings"
    )
  })
})
