/**
 * Tear Property-Based Tests (`@anomaly/tear/pbt`) for deterministic USD-micros
 * image generation pricing (`#14909`).
 *
 * Verifies exact integer precision, zero-charge on `0`/negative counts, linear
 * additivity across `0..4` counts, monotonic size-tier pricing (`512 <= 1K <= 2K <= 4K`),
 * and alias equivalence across all registered Google Imagen 4 & Gemini Image models.
 */
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { expect } from "vitest"
import {
  computeImageGenerationCostMicros,
  computeImageGenerationMaxCostMicros,
  resolveImageGenerationRateMicros
} from "./credits.ts"
import {
  IMAGE_GENERATION_MODELS,
  IMAGE_SIZE_TIERS,
  resolveImageGenerationModel,
  type ImageSizeTier
} from "./image-generation.ts"

const ALL_MODEL_KEYS: ReadonlyArray<string> = IMAGE_GENERATION_MODELS.flatMap((spec) => [
  spec.id,
  spec.upstreamModel,
  ...spec.aliases,
  `openagents/${spec.id}`
])

const modelKeyGen = gen.constantFrom(...ALL_MODEL_KEYS)
const sizeTierGen = gen.constantFrom(...IMAGE_SIZE_TIERS)
const countGen = gen.int({ min: -3, max: 6 })
const validCountGen = gen.int({ min: 0, max: 4 })

propTest(
  "computeImageGenerationCostMicros is exact non-negative integer USD micros with zero-charge on count <= 0",
  property(modelKeyGen, sizeTierGen, countGen, (model, imageSize, imageCount, cx) => {
    cx.collect(imageCount <= 0 ? "zero-or-negative" : `count-${imageCount}`)
    const cost = computeImageGenerationCostMicros({ model, imageCount, imageSize })
    expect(Number.isSafeInteger(cost)).toBe(true)
    expect(cost).toBeGreaterThanOrEqual(0)

    if (imageCount <= 0) {
      expect(cost).toBe(0)
    } else {
      const unit = resolveImageGenerationRateMicros(model, { imageSize })
      expect(unit).toBeGreaterThan(0)
      expect(cost).toBe(unit * imageCount)
    }
  })
)

propTest(
  "computeImageGenerationCostMicros scales additively across counts 0..4 and preserves alias equivalence",
  property(modelKeyGen, sizeTierGen, validCountGen, validCountGen, (alias, imageSize, a, b) => {
    const spec = resolveImageGenerationModel(alias)
    expect(spec).not.toBeNull()

    const costAlias = computeImageGenerationCostMicros({ model: alias, imageCount: a, imageSize })
    const costCanonical = computeImageGenerationCostMicros({
      model: spec!.id,
      imageCount: a,
      imageSize
    })
    expect(costAlias).toBe(costCanonical)

    const costB = computeImageGenerationCostMicros({ model: alias, imageCount: b, imageSize })
    const costSum = computeImageGenerationCostMicros({
      model: alias,
      imageCount: a + b,
      imageSize
    })
    expect(costSum).toBe(costAlias + costB)
  })
)

propTest(
  "size-tier rates are monotonically non-decreasing (512 <= 1K <= 2K <= 4K) and max preflight bounds actual cost",
  property(modelKeyGen, validCountGen, (model, actualCount) => {
    const ordered: ReadonlyArray<ImageSizeTier> = ["512", "1K", "2K", "4K"]
    for (let i = 0; i + 1 < ordered.length; i += 1) {
      const lo = resolveImageGenerationRateMicros(model, { imageSize: ordered[i] })
      const hi = resolveImageGenerationRateMicros(model, { imageSize: ordered[i + 1] })
      expect(lo).toBeLessThanOrEqual(hi)
    }

    const requestedN = Math.max(1, actualCount)
    for (const tier of ordered) {
      const maxPreflight = computeImageGenerationMaxCostMicros({
        model,
        n: requestedN,
        imageSize: tier
      })
      const settled = computeImageGenerationCostMicros({
        model,
        imageCount: actualCount,
        imageSize: tier
      })
      expect(maxPreflight).toBeGreaterThanOrEqual(settled)
    }
  })
)
