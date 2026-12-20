import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/http"
import { describe, expect, it, vi } from "vitest"
import { Auth, AuthError } from "./Auth.ts"
import { CreditLedgerService } from "./CreditLedgerService.ts"
import { GatewayV1Service } from "./GatewayV1Service.ts"
import {
  buildVertexGeminiGenerateContentBody,
  buildVertexImagenPredictBody,
  type ImageGenerationUpstreamExecutor,
  makeVertexImageGenerationUpstreamExecutor,
  normalizeImageGenerationInput,
  ProviderRejectedPrompt,
  ProviderUnavailable
} from "./ImageGenerationService.ts"
import { makeImageGenerationRoutes } from "./routes/imageGenerationRoutes.ts"

const ONE_PIXEL_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
const ONE_PIXEL_PNG_BYTES = new Uint8Array(Buffer.from(ONE_PIXEL_PNG_B64, "base64"))

const makeDynamicAuthLayer = (options?: {
  readonly authenticated?: boolean | undefined
  readonly defaultAccountId?: string | undefined
}) => {
  const authenticated = options?.authenticated ?? true
  const defaultAccountId = options?.defaultAccountId ?? "acct_img_user"
  return Layer.succeed(Auth, {
    mode: "required" as const,
    sessionSecret: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    readCookie: () => null,
    resolveHeaders: (headers) => {
      if (!authenticated) {
        return Effect.fail(new AuthError("Authentication required", 401))
      }
      const overrideAcct =
        typeof headers["x-test-account"] === "string" && headers["x-test-account"].trim().length > 0
          ? headers["x-test-account"].trim()
          : defaultAccountId
      return Effect.succeed({
        accountId: overrideAcct,
        kind: "person" as const,
        label: "Test Image User",
        email: `${overrideAcct}@openagents.com`,
        authMethod: "bearer" as const,
        meshApiKeyId: "key_img_1"
      })
    }
  })
}

const makeTestHarness = async (options?: {
  readonly authenticated?: boolean
  readonly enforceBalance?: boolean
  readonly upstreamExecutor?: ImageGenerationUpstreamExecutor
}) => {
  const ledger = CreditLedgerService.makeMemory({
    enforceBalance: options?.enforceBalance ?? true
  })
  const gatewayV1 = await Effect.runPromise(GatewayV1Service.make({ creditLedger: ledger }))
  const upstreamSpy = vi.fn<ImageGenerationUpstreamExecutor>(
    options?.upstreamExecutor ??
      (({ normalized }) =>
        Effect.succeed({
          backendId: "vertex-us-central1",
          images: Array.from({ length: normalized.n }, (_, idx) => ({
            b64Json: ONE_PIXEL_PNG_B64,
            bytes: ONE_PIXEL_PNG_BYTES,
            mimeType: normalized.outputMimeType,
            revisedPrompt: `${normalized.prompt} (#${idx + 1})`
          }))
        }))
  )

  const routes = makeImageGenerationRoutes({
    env: { OA_SESSION_SECRET: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" },
    upstreamExecutor: upstreamSpy
  })
  const layer = routes.pipe(
    Layer.provide(
      Layer.mergeAll(
        HttpServer.layerServices,
        makeDynamicAuthLayer({ authenticated: options?.authenticated }),
        Layer.succeed(CreditLedgerService, ledger),
        Layer.succeed(GatewayV1Service, gatewayV1)
      )
    )
  )
  const { handler, dispose } = HttpRouter.toWebHandler(layer)
  let seedCounter = 0
  const seedBalance = async (micros: number, accountId = "acct_img_user") => {
    if (micros <= 0) return
    seedCounter += 1
    await Effect.runPromise(
      ledger.grantCredits!({
        accountId,
        amountMicros: micros,
        expiresAtMs: Date.now() + 30 * 86_400_000,
        reason: "test_seed",
        grantId: `seed:${accountId}:${micros}:${seedCounter}`
      })
    )
  }

  return { handler, dispose, ledger, gatewayV1, upstreamSpy, seedBalance }
}

describe("POST /api/v1/images/generations & ImageGenerationService (#14910)", () => {
  it("rejects unauthenticated callers with 401 without calling upstream", async () => {
    const { handler, dispose, upstreamSpy } = await makeTestHarness({ authenticated: false })
    try {
      const res = await handler(
        new Request("http://localhost/api/v1/images/generations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ prompt: "minimalist silver cube" })
        })
      )
      expect(res.status).toBe(401)
      expect(upstreamSpy).not.toHaveBeenCalled()
    } finally {
      await dispose()
    }
  })

  it("enforces fail-closed 402 insufficient_credits BEFORE calling Vertex AI", async () => {
    const { handler, dispose, ledger, upstreamSpy, seedBalance } = await makeTestHarness()
    try {
      // Seed $0.01 (10_000 micros), below gemini-3.1-flash-lite-image ($0.034 = 34_000 micros)
      await seedBalance(10_000)

      const res = await handler(
        new Request("http://localhost/api/v1/images/generations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "google/gemini-3.1-flash-lite-image",
            prompt: "a retro synthwave terminal"
          })
        })
      )
      expect(res.status).toBe(402)
      const body = (await res.json()) as {
        code: string
        required_micros: number
        balance_micros: number
        error: { code: string; required_micros: number; balance_micros: number }
      }
      expect(body.code).toBe("insufficient_credits")
      expect(body.error.code).toBe("insufficient_credits")
      expect(body.required_micros).toBe(34_000)
      expect(body.balance_micros).toBe(10_000)
      expect(upstreamSpy).not.toHaveBeenCalled()

      const summary = await Effect.runPromise(ledger.getAccountSummary("acct_img_user"))
      expect(summary.balanceUsdMicros).toBe(10_000)
    } finally {
      await dispose()
    }
  })

  it("generates images on /api/v1/images/generations & /v1/images/generations, deducts exact USD micros, and records receipts + usage summary", async () => {
    const { handler, dispose, ledger, gatewayV1, upstreamSpy, seedBalance } = await makeTestHarness()
    try {
      await seedBalance(1_000_000) // $1.00

      const res = await handler(
        new Request("http://localhost/v1/images/generations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "imagen-4-fast",
            prompt: "minimalist monochrome geometric owl",
            n: 2,
            aspect_ratio: "16:9",
            output_mime_type: "image/png"
          })
        })
      )

      expect(res.status).toBe(200)
      expect(upstreamSpy).toHaveBeenCalledTimes(1)
      expect(res.headers.get("x-oa-model")).toBe("google/gemini-3.1-flash-lite-image")
      expect(res.headers.get("x-oa-images-generated")).toBe("2")
      expect(res.headers.get("x-openagents-cost-micros")).toBe("68000")
      expect(res.headers.get("x-openagents-balance-micros")).toBe("932000")

      const body = (await res.json()) as {
        model: string
        data: ReadonlyArray<{ b64_json: string; mime_type: string; revised_prompt?: string }>
        usage: {
          images_generated: number
          cost_micros: number
          cost_usd_micros: number
          cost_usd: string
          balance_micros?: number
        }
        billing: {
          unit_price_usd_micros: number
          cost_usd_micros: number
          balance_usd_micros?: number
          resolution_tier: string
        }
        request_id: string
      }

      expect(body.model).toBe("google/gemini-3.1-flash-lite-image")
      expect(body.data).toHaveLength(2)
      expect(body.data[0]?.b64_json).toBe(ONE_PIXEL_PNG_B64)
      expect(body.data[0]?.mime_type).toBe("image/png")
      expect(body.usage.images_generated).toBe(2)
      expect(body.usage.cost_micros).toBe(68_000)
      expect(body.usage.cost_usd_micros).toBe(68_000)
      expect(body.usage.cost_usd).toBe("0.068000")
      expect(body.usage.balance_micros).toBe(932_000)
      expect(body.billing.unit_price_usd_micros).toBe(34_000)
      expect(body.billing.balance_usd_micros).toBe(932_000)
      expect(body.request_id.startsWith("req_")).toBe(true)

      const summary = await Effect.runPromise(ledger.getAccountSummary("acct_img_user"))
      expect(summary.balanceUsdMicros).toBe(932_000)

      const usageSummary = await Effect.runPromise(ledger.getUsageSummary("acct_img_user"))
      expect(usageSummary.todayUsdMicros).toBe(68_000)
      expect(usageSummary.lifetimeRequests).toBe(1)

      const receipts = (await Effect.runPromise(
        gatewayV1.listUsageRequests({ accountId: "acct_img_user", limit: 10 })
      )) as { data: ReadonlyArray<Record<string, unknown>> }
      expect(receipts.data).toHaveLength(1)
      expect(receipts.data[0]?.["endpoint"]).toBe("/api/v1/images/generations")
      expect(receipts.data[0]?.["status"]).toBe("settled")
      expect(receipts.data[0]?.["billed_cost_usd"]).toBe("0.068000")
    } finally {
      await dispose()
    }
  })

  it("meters google/gemini-3-pro-image (including -preview alias) at 4K tier ($0.24 = 240_000 micros) and supports reference_images editing", async () => {
    const { handler, dispose, ledger, upstreamSpy, seedBalance } = await makeTestHarness()
    try {
      await seedBalance(500_000) // $0.50

      const res = await handler(
        new Request("http://localhost/api/mesh/v1/images/generations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "google/gemini-3-pro-image-preview",
            prompt: "add warm studio rim light to the ceramic teapot",
            quality: "4K",
            reference_images: [{ data: ONE_PIXEL_PNG_B64, mime_type: "image/png" }]
          })
        })
      )
      expect(res.status).toBe(200)
      expect(upstreamSpy).toHaveBeenCalledTimes(1)
      const calledNormalized = upstreamSpy.mock.calls[0]?.[0]?.normalized
      expect(calledNormalized?.referenceImages).toHaveLength(1)
      expect(calledNormalized?.sizeTier).toBe("4K")

      const body = (await res.json()) as {
        model: string
        usage: { cost_usd_micros: number }
        billing: { resolution_tier: string; balance_usd_micros?: number }
      }
      expect(body.model).toBe("google/gemini-3-pro-image")
      expect(body.usage.cost_usd_micros).toBe(240_000)
      expect(body.billing.resolution_tier).toBe("4K")
      expect(body.billing.balance_usd_micros).toBe(260_000)

      const summary = await Effect.runPromise(ledger.getAccountSummary("acct_img_user"))
      expect(summary.balanceUsdMicros).toBe(260_000)

      // Reject > 4 reference_images fail-closed with 400
      const badRefRes = await handler(
        new Request("http://localhost/api/v1/images/generations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "google/gemini-3.1-flash-image",
            prompt: "edit this",
            reference_images: Array.from({ length: 5 }, () => ({
              data: ONE_PIXEL_PNG_B64,
              mime_type: "image/png"
            }))
          })
        })
      )
      expect(badRefRes.status).toBe(400)
      const badBody = (await badRefRes.json()) as { code: string }
      expect(badBody.code).toBe("reference_images_max_count")
    } finally {
      await dispose()
    }
  })

  it("deducts zero credits on prompt safety rejection (422) and upstream failure (502)", async () => {
    let failMode: "safety" | "upstream" = "safety"
    const { handler, dispose, ledger, gatewayV1, seedBalance } = await makeTestHarness({
      upstreamExecutor: () =>
        failMode === "safety"
          ? Effect.fail(
              new ProviderRejectedPrompt({
                status: 422,
                message: "Prompt blocked by safety filter."
              })
            )
          : Effect.fail(
              new ProviderUnavailable({
                status: 502,
                code: "upstream_unavailable",
                message: "Simulated Vertex upstream failure"
              })
            )
    })
    try {
      await seedBalance(500_000)

      const safetyRes = await handler(
        new Request("http://localhost/api/v1/images/generations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "imagen-4.0-generate-001",
            prompt: "safety test"
          })
        })
      )
      expect(safetyRes.status).toBe(422)

      failMode = "upstream"
      const errRes = await handler(
        new Request("http://localhost/api/v1/images/generations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "imagen-4.0-generate-001",
            prompt: "minimalist watch"
          })
        })
      )
      expect(errRes.status).toBe(502)

      const summary = await Effect.runPromise(ledger.getAccountSummary("acct_img_user"))
      expect(summary.balanceUsdMicros).toBe(500_000)

      const receipts = (await Effect.runPromise(
        gatewayV1.listUsageRequests({ accountId: "acct_img_user", limit: 10 })
      )) as { data: ReadonlyArray<Record<string, unknown>> }
      expect(receipts.data).toHaveLength(2)
      expect(receipts.data.every((r) => r["status"] === "failed")).toBe(true)
      expect(receipts.data.every((r) => r["billed_cost_usd"] === null)).toBe(true)
    } finally {
      await dispose()
    }
  })

  it("deduplicates retried Idempotency-Key requests without double-charging or double-calling Vertex", async () => {
    const { handler, dispose, ledger, upstreamSpy, seedBalance } = await makeTestHarness()
    try {
      await seedBalance(67_000) // Exact budget for 1 default image ($0.067)

      const makeReq = () =>
        new Request("http://localhost/api/v1/images/generations", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "idem_img_key_001"
          },
          body: JSON.stringify({
            model: "google/imagen-4",
            prompt: "single obsidian sphere"
          })
        })

      const first = await handler(makeReq())
      expect(first.status).toBe(200)
      const second = await handler(makeReq())
      expect(second.status).toBe(200)
      expect(second.headers.get("x-openagents-idempotent-replay")).toBe("true")
      expect(upstreamSpy).toHaveBeenCalledTimes(1)

      const summary = await Effect.runPromise(ledger.getAccountSummary("acct_img_user"))
      expect(summary.balanceUsdMicros).toBe(0)
    } finally {
      await dispose()
    }
  })

  it("enforces Zero-Data-Retention (X-OpenAgents-ZDR: true) isolation and private URL ownership checks", async () => {
    const { handler, dispose, gatewayV1, seedBalance } = await makeTestHarness()
    try {
      await seedBalance(500_000)

      // 1. ZDR + response_format="url" is rejected with 400
      const zdrUrlRes = await handler(
        new Request("http://localhost/api/v1/images/generations", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-openagents-zdr": "true"
          },
          body: JSON.stringify({
            model: "imagen-4-fast",
            prompt: "confidential diagram",
            response_format: "url"
          })
        })
      )
      expect(zdrUrlRes.status).toBe(400)
      expect(zdrUrlRes.headers.get("x-openagents-zdr")).toBe("enforced")
      const zdrErr = (await zdrUrlRes.json()) as { code: string }
      expect(zdrErr.code).toBe("zdr_persist_forbidden")

      // 2. ZDR + response_format="b64_json" succeeds with zero usage-receipt persistence
      const zdrB64Res = await handler(
        new Request("http://localhost/api/v1/images/generations", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-openagents-zdr": "true"
          },
          body: JSON.stringify({
            model: "imagen-4-fast",
            prompt: "confidential diagram"
          })
        })
      )
      expect(zdrB64Res.status).toBe(200)
      expect(zdrB64Res.headers.get("x-openagents-zdr")).toBe("enforced")
      const receiptsAfterZdr = (await Effect.runPromise(
        gatewayV1.listUsageRequests({ accountId: "acct_img_user", limit: 10 })
      )) as { data: ReadonlyArray<unknown> }
      expect(receiptsAfterZdr.data).toHaveLength(0)

      // 3. Non-ZDR response_format="url" stores private artifact accessible only to owner
      const urlGenRes = await handler(
        new Request("http://localhost/api/v1/images/generations", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "imagen-4-fast",
            prompt: "publicly non-accessible private user chart",
            response_format: "url"
          })
        })
      )
      expect(urlGenRes.status).toBe(200)
      const urlBody = (await urlGenRes.json()) as { data: ReadonlyArray<{ url?: string }> }
      const artifactUrl = urlBody.data[0]?.url ?? ""
      expect(artifactUrl).toContain("/api/v1/images/artifacts/generated-images%2F")

      const ownerGet = await handler(new Request(artifactUrl, { method: "GET" }))
      expect(ownerGet.status).toBe(200)
      expect(ownerGet.headers.get("content-type")).toBe("image/jpeg")
      const bytes = new Uint8Array(await ownerGet.arrayBuffer())
      expect(bytes).toEqual(ONE_PIXEL_PNG_BYTES)

      // Foreign account is denied with 403
      const foreignGet = await handler(
        new Request(artifactUrl, {
          method: "GET",
          headers: { "x-test-account": "acct_other_attacker" }
        })
      )
      expect(foreignGet.status).toBe(403)
    } finally {
      await dispose()
    }
  })

  it("omits imageSize on non-size-parameterized models and routes Vertex Gemini Image OAuth2 requests cleanly", async () => {
    const fastNorm = await Effect.runPromise(
      normalizeImageGenerationInput({
        model: "google/gemini-3.1-flash-lite-image",
        prompt: "test fast",
        imageSize: "2K"
      })
    )
    const fastBody = buildVertexGeminiGenerateContentBody(fastNorm)
    expect(
      (
        (fastBody["generationConfig"] as Record<string, unknown>)["imageConfig"] as Record<
          string,
          unknown
        >
      )["imageSize"]
    ).toBeUndefined()

    const stdNorm = await Effect.runPromise(
      normalizeImageGenerationInput({
        model: "google/gemini-3.1-flash-image",
        prompt: "test std",
        imageSize: "2K"
      })
    )
    const stdBody = buildVertexGeminiGenerateContentBody(stdNorm)
    expect(
      (
        (stdBody["generationConfig"] as Record<string, unknown>)["imageConfig"] as Record<
          string,
          unknown
        >
      )["imageSize"]
    ).toBe("2K")
    // Also verify `:predict` payload builder for custom/publisher Imagen-protocol specs
    const predictBody = buildVertexImagenPredictBody(stdNorm)
    expect((predictBody["parameters"] as Record<string, unknown>)["imageSize"]).toBe("2K")

    const geminiNorm = await Effect.runPromise(
      normalizeImageGenerationInput({
        prompt: "edit image",
        referenceImages: [{ data: ONE_PIXEL_PNG_B64, mime_type: "image/png" }]
      })
    )
    expect(geminiNorm.spec.id).toBe("google/gemini-3.1-flash-image")
    const geminiBody = buildVertexGeminiGenerateContentBody(geminiNorm)
    expect(
      ((geminiBody["generationConfig"] as Record<string, unknown>)["responseModalities"] as string[])
    ).toContain("IMAGE")

    const fakeFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      expect(url).toContain(
        "https://aiplatform.googleapis.com/v1/projects/test-vertex-project/locations/global/publishers/google/models/gemini-3.1-flash-lite-image:generateContent"
      )
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [{ inlineData: { data: ONE_PIXEL_PNG_B64, mimeType: "image/png" } }]
              }
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    })

    const executor = makeVertexImageGenerationUpstreamExecutor(
      {
        OA_VERTEX_PROJECT: "test-vertex-project",
        OA_INFERENCE_TOKEN: "test_vertex_oauth_token"
      },
      fakeFetch
    )
    const res = await Effect.runPromise(
      executor({ normalized: fastNorm, signal: new AbortController().signal })
    )
    expect(res.backendId).toBe("vertex-global")
    expect(res.images).toHaveLength(1)
  })

  it("exposes image generation models in GatewayV1Service.listCatalogModels with type='image' and per_image pricing", async () => {
    const { gatewayV1, dispose } = await makeTestHarness()
    try {
      const catalog = (await Effect.runPromise(
        gatewayV1.listCatalogModels({ type: "image" })
      )) as { data: ReadonlyArray<Record<string, unknown>> }
      expect(catalog.data.length).toBe(4)
      const flashLite = catalog.data.find(
        (m) => m["id"] === "google/gemini-3.1-flash-lite-image"
      )
      const flash31 = catalog.data.find((m) => m["id"] === "google/gemini-3.1-flash-image")
      const geminiPro = catalog.data.find((m) => m["id"] === "google/gemini-3-pro-image")
      expect(flashLite?.["type"]).toBe("image")
      expect((flashLite?.["pricing"] as Record<string, unknown>)?.["per_image"]).toBe("0.034000")
      expect(flash31?.["type"]).toBe("image")
      expect((flash31?.["pricing"] as Record<string, unknown>)?.["per_image_512"]).toBe("0.045000")
      expect((flash31?.["pricing"] as Record<string, unknown>)?.["per_image"]).toBe("0.067000")
      expect((flash31?.["pricing"] as Record<string, unknown>)?.["per_image_2k"]).toBe("0.101000")
      expect((flash31?.["pricing"] as Record<string, unknown>)?.["per_image_4k"]).toBe("0.150000")
      expect(geminiPro?.["type"]).toBe("image")
      expect((geminiPro?.["pricing"] as Record<string, unknown>)?.["per_image"]).toBe("0.134000")
      expect((geminiPro?.["pricing"] as Record<string, unknown>)?.["per_image_4k"]).toBe(
        "0.240000"
      )
    } finally {
      await dispose()
    }
  })
})
