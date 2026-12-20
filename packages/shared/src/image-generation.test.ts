import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import {
  computeImageGenerationCostMicros,
  computeImageGenerationMaxCostMicros,
  IMAGE_MODEL_RATES_USD_MICROS,
  resolveImageGenerationRateMicros
} from "./credits.ts"
import {
  computeModelDiscountPercent,
  findGatewayCatalogModel,
  GATEWAY_MODEL_CATALOG
} from "./gateway.ts"
import {
  DEFAULT_IMAGE_GENERATION_MODEL,
  IMAGE_GENERATION_MODEL_IDS,
  IMAGE_GENERATION_MODELS,
  ImageGenerationRequestSchema,
  ImageGenerationResponseSchema,
  isImageGenerationModel,
  resolveImageAspectRatio,
  resolveImageGenerationModel,
  resolveImageSizeTier
} from "./image-generation.ts"

describe("image-generation shared contracts & credit pricing (#14909)", () => {
  it("resolves canonical image model IDs and legacy Imagen 4 / Nano Banana aliases deterministically", () => {
    expect(resolveImageGenerationModel()?.id).toBe(DEFAULT_IMAGE_GENERATION_MODEL)
    expect(DEFAULT_IMAGE_GENERATION_MODEL).toBe("google/gemini-3.1-flash-image")
    expect(resolveImageGenerationModel("imagen-4-fast")?.id).toBe(
      "google/gemini-3.1-flash-lite-image"
    )
    expect(resolveImageGenerationModel("google/imagen-4-fast")?.id).toBe(
      "google/gemini-3.1-flash-lite-image"
    )
    expect(resolveImageGenerationModel("imagen-4")?.id).toBe("google/gemini-3.1-flash-image")
    expect(resolveImageGenerationModel("google/imagen-4")?.id).toBe(
      "google/gemini-3.1-flash-image"
    )
    expect(resolveImageGenerationModel("imagen-3")?.id).toBe("google/gemini-3.1-flash-image")
    expect(resolveImageGenerationModel("imagen-4-ultra")?.id).toBe("google/gemini-3-pro-image")
    expect(resolveImageGenerationModel("nano-banana")?.id).toBe("google/gemini-2.5-flash-image")
    expect(resolveImageGenerationModel("nano-banana-2")?.id).toBe("google/gemini-3.1-flash-image")
    expect(resolveImageGenerationModel("nano-banana-pro")?.id).toBe("google/gemini-3-pro-image")
    expect(resolveImageGenerationModel("google/gemini-3-pro-image-preview")?.id).toBe(
      "google/gemini-3-pro-image"
    )
    expect(resolveImageGenerationModel("openagents/google/gemini-3.1-flash-image")?.id).toBe(
      "google/gemini-3.1-flash-image"
    )
    expect(resolveImageGenerationModel("unknown/not-an-image-model")).toBeNull()
    expect(isImageGenerationModel("google/gemini-3.1-flash-lite-image")).toBe(true)
    expect(isImageGenerationModel("openai/gpt-5.4")).toBe(false)
  })

  it("computes exact integer USD-micros image costs across all models and sizes (512, 1K, 2K, 4K)", () => {
    expect(
      computeImageGenerationCostMicros({
        model: "google/gemini-3.1-flash-lite-image",
        imageCount: 1
      })
    ).toBe(34_000)

    expect(
      computeImageGenerationCostMicros({
        model: "google/gemini-2.5-flash-image",
        imageCount: 4
      })
    ).toBe(156_000)

    expect(
      computeImageGenerationCostMicros({
        model: "google/gemini-3.1-flash-image",
        imageCount: 2,
        imageSize: "512"
      })
    ).toBe(90_000)

    expect(
      computeImageGenerationCostMicros({
        model: "google/gemini-3.1-flash-image",
        imageCount: 3,
        imageSize: "1K"
      })
    ).toBe(201_000)

    expect(
      computeImageGenerationCostMicros({
        model: "google/gemini-3.1-flash-image",
        imageCount: 2,
        imageSize: "2K"
      })
    ).toBe(202_000)

    expect(
      computeImageGenerationCostMicros({
        model: "google/gemini-3.1-flash-image",
        imageCount: 2,
        imageSize: "4K"
      })
    ).toBe(300_000)

    expect(
      computeImageGenerationCostMicros({
        model: "google/gemini-3-pro-image",
        imageCount: 2,
        imageSize: "1K"
      })
    ).toBe(268_000)

    expect(
      computeImageGenerationCostMicros({
        model: "google/gemini-3-pro-image",
        imageCount: 2,
        imageSize: "2K"
      })
    ).toBe(268_000)

    expect(
      computeImageGenerationCostMicros({
        model: "google/gemini-3-pro-image",
        imageCount: 2,
        imageSize: "4K"
      })
    ).toBe(480_000)

    expect(
      computeImageGenerationCostMicros({
        model: "google/gemini-3-pro-image-preview",
        imageCount: 1,
        size: "4096x4096"
      })
    ).toBe(240_000)
  })

  it("fails closed to 0 micros for non-positive or non-finite counts and computes max preflight cost", () => {
    expect(computeImageGenerationCostMicros({ model: "imagen-4", imageCount: 0 })).toBe(0)
    expect(computeImageGenerationCostMicros({ model: "imagen-4", imageCount: -2 })).toBe(0)
    expect(computeImageGenerationCostMicros({ model: "imagen-4", imageCount: Number.NaN })).toBe(0)

    expect(
      computeImageGenerationMaxCostMicros({ model: "google/gemini-3-pro-image", n: 4, imageSize: "4K" })
    ).toBe(960_000)
    expect(computeImageGenerationMaxCostMicros({ model: "imagen-4-fast" })).toBe(34_000)

    for (const id of IMAGE_GENERATION_MODEL_IDS) {
      expect(IMAGE_MODEL_RATES_USD_MICROS[id]).toBeDefined()
      expect(Number.isInteger(resolveImageGenerationRateMicros(id))).toBe(true)
      expect(resolveImageGenerationRateMicros(id)).toBeGreaterThan(0)
    }
  })

  it("normalizes OpenAI size strings and aspect_ratio/imageSize/quality hints", () => {
    expect(resolveImageAspectRatio({ size: "1024x1024" })).toBe("1:1")
    expect(resolveImageAspectRatio({ size: "1792x1024" })).toBe("16:9")
    expect(resolveImageAspectRatio({ size: "1024x1792" })).toBe("9:16")
    expect(resolveImageAspectRatio({ size: "1536x1024" })).toBe("4:3")
    expect(resolveImageAspectRatio({ size: "1024x1536" })).toBe("3:4")
    expect(resolveImageAspectRatio({ aspectRatio: "16:9", size: "1024x1024" })).toBe("16:9")
    expect(resolveImageAspectRatio({ size: "1920x1080" })).toBe("16:9")
    expect(resolveImageAspectRatio({})).toBe("1:1")

    expect(resolveImageSizeTier({ imageSize: "512" })).toBe("512")
    expect(resolveImageSizeTier({ size: "512x512" })).toBe("512")
    expect(resolveImageSizeTier({ quality: "4K" })).toBe("4K")
    expect(resolveImageSizeTier({ size: "4096x4096" })).toBe("4K")
    expect(resolveImageSizeTier({ quality: "hd" })).toBe("2K")
    expect(resolveImageSizeTier({ size: "1024x1024" })).toBe("1K")
  })

  it("registers all image models in GATEWAY_MODEL_CATALOG with modelType 'image'", () => {
    const imageModels = GATEWAY_MODEL_CATALOG.filter((m) => m.modelType === "image")
    expect(imageModels.length).toBe(IMAGE_GENERATION_MODELS.length)

    for (const spec of IMAGE_GENERATION_MODELS) {
      const entry = findGatewayCatalogModel(spec.id)
      expect(entry).not.toBeNull()
      expect(entry?.modelType).toBe("image")
      expect(entry?.endpoint).toBe("/api/v1/images/generations")
      expect(entry?.supportedEndpoints).toContain("/api/v1/images/generations")
      expect(entry?.perImageMicros).toBe(spec.perImageMicros)
      expect(computeModelDiscountPercent(entry!)).toBe(0)
    }

    expect(findGatewayCatalogModel("imagen-4-fast")?.id).toBe(
      "google/gemini-3.1-flash-lite-image"
    )
    expect(findGatewayCatalogModel("nano-banana")?.id).toBe("google/gemini-2.5-flash-image")
    expect(findGatewayCatalogModel("nano-banana-2")?.id).toBe("google/gemini-3.1-flash-image")
    expect(findGatewayCatalogModel("nano-banana-pro")?.id).toBe("google/gemini-3-pro-image")
  })

  it("decodes valid OpenAI-compatible image request and response payloads", () => {
    const req = Schema.decodeUnknownSync(ImageGenerationRequestSchema)({
      model: "google/gemini-2.5-flash-image",
      prompt: "A minimal monochrome obsidian monolith under darklit studio rim light",
      n: 2,
      size: "1024x1024",
      image_size: "1K",
      response_format: "b64_json",
      output_mime_type: "image/png",
      reference_images: [{ data: "iVBORw0KGgo=", mime_type: "image/png" }]
    })
    expect(req.prompt).toContain("monolith")
    expect(req.n).toBe(2)
    expect(req.reference_images).toHaveLength(1)

    const res = Schema.decodeUnknownSync(ImageGenerationResponseSchema)({
      created: 1_766_100_000,
      model: "google/imagen-4.0-generate-001",
      data: [{ b64_json: "iVBORw0KGgo=", mime_type: "image/png" }],
      usage: {
        images_generated: 1,
        cost_micros: 40_000,
        cost_usd_micros: 40_000,
        cost_usd: "0.040000"
      },
      billing: {
        currency: "USD",
        pricing_unit: "per_image",
        unit_price_usd_micros: 40_000,
        unit_price_usd: "0.040000",
        images_generated: 1,
        cost_micros: 40_000,
        cost_usd_micros: 40_000,
        cost_usd: "0.040000",
        list_cost_usd_micros: 40_000,
        list_cost_usd: "0.040000",
        saved_usd_micros: 0,
        saved_usd: "0.000000",
        resolution_tier: "1K"
      }
    })
    expect(res.data).toHaveLength(1)
    expect(res.billing?.cost_usd_micros).toBe(40_000)
  })
})
