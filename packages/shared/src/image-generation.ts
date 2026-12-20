/**
 * Shared OpenAgents Image Generation Contracts, Model Resolution & Normalization.
 *
 * Strictly isomorphic (browser + Electron + Node safe; zero `node:*`).
 * Strictly USD-only (`usd_micros`, integer precision: 1 USD = 1_000_000 micros; zero sats/Bitcoin).
 *
 * Issue #14909: Shared image-generation pricing, catalog entries, and credit math.
 */
import * as Schema from "effect/Schema"

// ---------------------------------------------------------------------------
// Supported Models & Aliases
// ---------------------------------------------------------------------------

export const IMAGE_GENERATION_MODEL_IDS = [
  "google/gemini-3.1-flash-lite-image",
  "google/gemini-2.5-flash-image",
  "google/gemini-3.1-flash-image",
  "google/gemini-3-pro-image"
] as const

export type ImageGenerationModelId = (typeof IMAGE_GENERATION_MODEL_IDS)[number]

export const DEFAULT_IMAGE_GENERATION_MODEL: ImageGenerationModelId =
  "google/gemini-3.1-flash-image"

export type ImageGenerationBackendProtocol =
  | "vertex-imagen-predict"
  | "vertex-gemini-generate-content"

export const IMAGE_SIZE_TIERS = ["512", "1K", "2K", "4K"] as const
export type ImageSizeTier = (typeof IMAGE_SIZE_TIERS)[number]
export type ImageResolutionTier = ImageSizeTier

export interface ImageGenerationModelSpec {
  readonly id: ImageGenerationModelId
  readonly upstreamModel: string
  readonly providerName: string
  readonly label: string
  readonly protocol: ImageGenerationBackendProtocol
  readonly defaultVertexLocation: "us-central1" | "global"
  readonly fallbackVertexLocation: "us-central1" | "global"
  readonly aliases: ReadonlyArray<string>
  /** Optional 512px per-image price in integer USD micros (`1 USD = 1_000_000`). */
  readonly perImage512Micros?: number | undefined
  /** Optional 512px reference list price per generated image in integer USD micros. */
  readonly referencePerImage512Micros?: number | undefined
  /** Default (1K) price per generated image in integer USD micros (`1 USD = 1_000_000`). */
  readonly perImageMicros: number
  /** Reference list price per generated image in integer USD micros. */
  readonly referencePerImageMicros: number
  /** Optional 2K per-image price in integer USD micros (defaults to `perImageMicros` when unset). */
  readonly perImage2kMicros?: number | undefined
  /** Optional 2K reference list price in integer USD micros. */
  readonly referencePerImage2kMicros?: number | undefined
  /** Optional 4K / high-resolution per-image price in integer USD micros. */
  readonly perImage4kMicros?: number | undefined
  /** Optional 4K / high-resolution reference list price in integer USD micros. */
  readonly referencePerImage4kMicros?: number | undefined
  readonly maxImagesPerRequest: number
  readonly supportsNegativePrompt: boolean
  readonly supportsSeed: boolean
  readonly supportsReferenceImages: boolean
  readonly supportsImageSizeParam: boolean
  readonly supports4k: boolean
  readonly defaultMimeType: "image/png" | "image/jpeg" | "image/webp"
}

/**
 * Verified against live Vertex AI Model Garden availability (Dec 2026):
 * Google retired the `imagen-4.0-*-001` `:predict` publisher endpoints in August 2026 in favor
 * of the GA Gemini Native Image / Nano Banana family (`gemini-3.1-flash-lite-image`,
 * `gemini-2.5-flash-image`, `gemini-3.1-flash-image`, `gemini-3-pro-image`). Legacy `imagen-4*`
 * and `gemini-3-pro-image-preview` aliases resolve transparently to their GA replacements.
 */
export const IMAGE_GENERATION_MODELS: ReadonlyArray<ImageGenerationModelSpec> = [
  {
    id: "google/gemini-3.1-flash-lite-image",
    upstreamModel: "gemini-3.1-flash-lite-image",
    providerName: "Google",
    label: "Gemini 3.1 Flash-Lite Image",
    protocol: "vertex-gemini-generate-content",
    defaultVertexLocation: "global",
    fallbackVertexLocation: "us-central1",
    aliases: [
      "gemini-3.1-flash-lite-image",
      "imagen-4-fast",
      "google/imagen-4-fast",
      "imagen-4.0-fast-generate-001",
      "google/imagen-4.0-fast-generate-001"
    ],
    perImageMicros: 34_000, // $0.034 / image
    referencePerImageMicros: 34_000,
    maxImagesPerRequest: 4,
    supportsNegativePrompt: false,
    supportsSeed: true,
    supportsReferenceImages: true,
    supportsImageSizeParam: false,
    supports4k: false,
    defaultMimeType: "image/jpeg"
  },
  {
    id: "google/gemini-2.5-flash-image",
    upstreamModel: "gemini-2.5-flash-image",
    providerName: "Google",
    label: "Gemini 2.5 Flash Image",
    protocol: "vertex-gemini-generate-content",
    defaultVertexLocation: "us-central1",
    fallbackVertexLocation: "global",
    aliases: [
      "gemini-2.5-flash-image",
      "gemini-2.5-flash-image-preview",
      "google/gemini-2.5-flash-image-preview",
      "nano-banana"
    ],
    perImageMicros: 39_000, // $0.039 / image
    referencePerImageMicros: 39_000,
    maxImagesPerRequest: 4,
    supportsNegativePrompt: false,
    supportsSeed: true,
    supportsReferenceImages: true,
    supportsImageSizeParam: false,
    supports4k: false,
    defaultMimeType: "image/png"
  },
  {
    id: "google/gemini-3.1-flash-image",
    upstreamModel: "gemini-3.1-flash-image",
    providerName: "Google",
    label: "Gemini 3.1 Flash Image",
    protocol: "vertex-gemini-generate-content",
    defaultVertexLocation: "global",
    fallbackVertexLocation: "us-central1",
    aliases: [
      "gemini-3.1-flash-image",
      "gemini-3.1-flash-image-preview",
      "google/gemini-3.1-flash-image-preview",
      "nano-banana-2",
      "gemini-nano-banana-2.1",
      "google/gemini-nano-banana-2.1",
      "imagen-4",
      "google/imagen-4",
      "imagen-4.0-generate-001",
      "google/imagen-4.0-generate-001",
      "imagen-3",
      "imagen-3.0-generate-002",
      "google/imagen-3.0-generate-002"
    ],
    perImage512Micros: 45_000, // $0.045 / 512px image
    referencePerImage512Micros: 45_000,
    perImageMicros: 67_000, // $0.067 / 1K image
    referencePerImageMicros: 67_000,
    perImage2kMicros: 101_000, // $0.101 / 2K image
    referencePerImage2kMicros: 101_000,
    perImage4kMicros: 150_000, // $0.150 / 4K image
    referencePerImage4kMicros: 150_000,
    maxImagesPerRequest: 4,
    supportsNegativePrompt: false,
    supportsSeed: true,
    supportsReferenceImages: true,
    supportsImageSizeParam: true,
    supports4k: true,
    defaultMimeType: "image/png"
  },
  {
    id: "google/gemini-3-pro-image",
    upstreamModel: "gemini-3-pro-image",
    providerName: "Google",
    label: "Gemini 3 Pro Image",
    protocol: "vertex-gemini-generate-content",
    defaultVertexLocation: "global",
    fallbackVertexLocation: "us-central1",
    aliases: [
      "gemini-3-pro-image",
      "gemini-3-pro-image-preview",
      "google/gemini-3-pro-image-preview",
      "nano-banana-pro",
      "nano-banana-3",
      "gemini-nano-banana-3",
      "google/gemini-nano-banana-3",
      "imagen-4-ultra",
      "google/imagen-4-ultra",
      "imagen-4.0-ultra-generate-001",
      "google/imagen-4.0-ultra-generate-001"
    ],
    perImageMicros: 134_000, // $0.134 / 1K-2K image
    referencePerImageMicros: 134_000,
    perImage4kMicros: 240_000, // $0.240 / 4K image
    referencePerImage4kMicros: 240_000,
    maxImagesPerRequest: 4,
    supportsNegativePrompt: false,
    supportsSeed: true,
    supportsReferenceImages: true,
    supportsImageSizeParam: true,
    supports4k: true,
    defaultMimeType: "image/png"
  }
]

const IMAGE_MODEL_BY_LOWER: ReadonlyMap<string, ImageGenerationModelSpec> = (() => {
  const map = new Map<string, ImageGenerationModelSpec>()
  for (const spec of IMAGE_GENERATION_MODELS) {
    map.set(spec.id.toLowerCase(), spec)
    map.set(spec.upstreamModel.toLowerCase(), spec)
    for (const alias of spec.aliases) {
      map.set(alias.toLowerCase(), spec)
    }
  }
  return map
})()

export const resolveImageGenerationModel = (
  rawModel?: string | null
): ImageGenerationModelSpec | null => {
  const trimmed = (rawModel ?? "").trim()
  if (trimmed.length === 0) {
    return IMAGE_MODEL_BY_LOWER.get(DEFAULT_IMAGE_GENERATION_MODEL) ?? null
  }
  const lower = trimmed.toLowerCase()
  const direct = IMAGE_MODEL_BY_LOWER.get(lower)
  if (direct) return direct
  if (lower.startsWith("openagents/")) {
    return IMAGE_MODEL_BY_LOWER.get(lower.slice("openagents/".length)) ?? null
  }
  return null
}

export const isImageGenerationModel = (rawModel?: string | null): boolean =>
  resolveImageGenerationModel(rawModel) !== null

// ---------------------------------------------------------------------------
// Aspect Ratio, Size & Quality Normalization
// ---------------------------------------------------------------------------

export const IMAGE_ASPECT_RATIOS = ["1:1", "3:4", "4:3", "9:16", "16:9"] as const
export type ImageAspectRatio = (typeof IMAGE_ASPECT_RATIOS)[number]

export const IMAGE_OUTPUT_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const
export type ImageOutputMimeType = (typeof IMAGE_OUTPUT_MIME_TYPES)[number]

export const IMAGE_PERSON_GENERATION_MODES = [
  "dont_allow",
  "allow_adult",
  "allow_all"
] as const
export type ImagePersonGenerationMode = (typeof IMAGE_PERSON_GENERATION_MODES)[number]

export const IMAGE_RESPONSE_FORMATS = ["b64_json", "url"] as const
export type ImageResponseFormat = (typeof IMAGE_RESPONSE_FORMATS)[number]

export const IMAGE_QUALITY_VALUES = ["standard", "hd", "512", "1K", "2K", "4K"] as const
export type ImageQualityValue = (typeof IMAGE_QUALITY_VALUES)[number]

export const MAX_IMAGE_PROMPT_CHARS = 4_000 as const
export const MIN_IMAGE_PROMPT_CHARS = 1 as const
export const MAX_IMAGE_GENERATION_COUNT = 4 as const
export const MAX_REFERENCE_IMAGES = 4 as const
export const MAX_REFERENCE_IMAGE_BASE64_CHARS = 8 * 1024 * 1024 // 8 MiB base64 string cap

const SIZE_TO_ASPECT_RATIO: Readonly<Record<string, ImageAspectRatio>> = {
  "256x256": "1:1",
  "512x512": "1:1",
  "1024x1024": "1:1",
  "2048x2048": "1:1",
  "4096x4096": "1:1",
  "1024x1536": "3:4",
  "768x1024": "3:4",
  "896x1200": "3:4",
  "1536x1024": "4:3",
  "1024x768": "4:3",
  "1200x896": "4:3",
  "1024x1792": "9:16",
  "768x1408": "9:16",
  "1792x1024": "16:9",
  "1408x768": "16:9"
}

export const resolveImageSizeTier = (input?: {
  readonly imageSize?: string | null | undefined
  readonly size?: string | null | undefined
  readonly quality?: string | null | undefined
}): ImageSizeTier => {
  const explicitImageSize = (input?.imageSize ?? "").trim().toUpperCase()
  const qualityClean = (input?.quality ?? "").trim().toUpperCase()
  const sizeClean = (input?.size ?? "").trim().toUpperCase()

  if (
    explicitImageSize === "4K" ||
    qualityClean === "4K" ||
    sizeClean === "4K" ||
    sizeClean === "4096X4096"
  ) {
    return "4K"
  }
  if (
    explicitImageSize === "2K" ||
    qualityClean === "2K" ||
    qualityClean === "HD" ||
    sizeClean === "2K" ||
    sizeClean === "2048X2048"
  ) {
    return "2K"
  }
  if (
    explicitImageSize === "512" ||
    qualityClean === "512" ||
    sizeClean === "512" ||
    sizeClean === "512X512" ||
    sizeClean === "256X256"
  ) {
    return "512"
  }
  return "1K"
}

export const resolveImageResolutionTier = resolveImageSizeTier

export const resolveImageAspectRatio = (input?: {
  readonly aspectRatio?: string | null | undefined
  readonly size?: string | null | undefined
}): ImageAspectRatio => {
  const arClean = (input?.aspectRatio ?? "").trim()
  if ((IMAGE_ASPECT_RATIOS as ReadonlyArray<string>).includes(arClean)) {
    return arClean as ImageAspectRatio
  }
  const sizeClean = (input?.size ?? "").trim().toLowerCase()
  if (
    sizeClean.length > 0 &&
    Object.prototype.hasOwnProperty.call(SIZE_TO_ASPECT_RATIO, sizeClean)
  ) {
    return SIZE_TO_ASPECT_RATIO[sizeClean]!
  }
  const match = /^(\d{2,5})x(\d{2,5})$/.exec(sizeClean)
  if (match) {
    const w = Number(match[1])
    const h = Number(match[2])
    if (w > 0 && h > 0) {
      const ratio = w / h
      if (ratio >= 1.55) return "16:9"
      if (ratio >= 1.15) return "4:3"
      if (ratio <= 0.65) return "9:16"
      if (ratio <= 0.87) return "3:4"
      return "1:1"
    }
  }
  return "1:1"
}

export const isAllowedImageMimeType = (value: unknown): value is ImageOutputMimeType =>
  typeof value === "string" && (IMAGE_OUTPUT_MIME_TYPES as ReadonlyArray<string>).includes(value)

// ---------------------------------------------------------------------------
// Wire Request & Response Schemas (OpenAI `/v1/images/generations` compatible)
// ---------------------------------------------------------------------------

export const ImageAspectRatioSchema = Schema.Literals(IMAGE_ASPECT_RATIOS)
export const ImageSizeTierSchema = Schema.Literals(IMAGE_SIZE_TIERS)
export const ImageOutputMimeTypeSchema = Schema.Literals(IMAGE_OUTPUT_MIME_TYPES)
export const ImagePersonGenerationSchema = Schema.Literals(IMAGE_PERSON_GENERATION_MODES)
export const ImageResponseFormatSchema = Schema.Literals(IMAGE_RESPONSE_FORMATS)
export const ImageQualitySchema = Schema.Literals(IMAGE_QUALITY_VALUES)

export const ReferenceImageInputSchema = Schema.Struct({
  data: Schema.String,
  mime_type: Schema.optional(ImageOutputMimeTypeSchema),
  mimeType: Schema.optional(ImageOutputMimeTypeSchema)
})

export type ReferenceImageInput = typeof ReferenceImageInputSchema.Type

export const ImageGenerationRequestSchema = Schema.Struct({
  prompt: Schema.String,
  model: Schema.optional(Schema.String),
  n: Schema.optional(Schema.Number),
  size: Schema.optional(Schema.String),
  image_size: Schema.optional(ImageSizeTierSchema),
  aspect_ratio: Schema.optional(ImageAspectRatioSchema),
  quality: Schema.optional(ImageQualitySchema),
  response_format: Schema.optional(ImageResponseFormatSchema),
  output_mime_type: Schema.optional(ImageOutputMimeTypeSchema),
  negative_prompt: Schema.optional(Schema.String),
  seed: Schema.optional(Schema.Number),
  person_generation: Schema.optional(ImagePersonGenerationSchema),
  reference_images: Schema.optional(Schema.Array(ReferenceImageInputSchema)),
  zdr: Schema.optional(Schema.Boolean),
  user: Schema.optional(Schema.String)
})

export type ImageGenerationRequest = typeof ImageGenerationRequestSchema.Type

export const ImageGenerationDatumSchema = Schema.Struct({
  b64_json: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  revised_prompt: Schema.optional(Schema.String),
  mime_type: Schema.optional(Schema.String)
})

export type ImageGenerationDatum = typeof ImageGenerationDatumSchema.Type
export type ImageGenerationDataItem = ImageGenerationDatum

export const ImageGenerationUsageSchema = Schema.Struct({
  images_generated: Schema.Number,
  cost_micros: Schema.Number,
  cost_usd_micros: Schema.Number,
  cost_usd: Schema.String,
  balance_micros: Schema.optional(Schema.Number),
  balance_usd_micros: Schema.optional(Schema.Number)
})

export type ImageGenerationUsage = typeof ImageGenerationUsageSchema.Type

export const ImageGenerationBillingSchema = Schema.Struct({
  currency: Schema.Literal("USD"),
  pricing_unit: Schema.Literal("per_image"),
  unit_price_usd_micros: Schema.Number,
  unit_price_usd: Schema.String,
  images_generated: Schema.Number,
  cost_micros: Schema.Number,
  cost_usd_micros: Schema.Number,
  cost_usd: Schema.String,
  list_cost_usd_micros: Schema.Number,
  list_cost_usd: Schema.String,
  saved_usd_micros: Schema.Number,
  saved_usd: Schema.String,
  resolution_tier: ImageSizeTierSchema,
  balance_micros: Schema.optional(Schema.Number),
  balance_usd_micros: Schema.optional(Schema.Number),
  balance_usd: Schema.optional(Schema.String)
})

export type ImageGenerationBilling = typeof ImageGenerationBillingSchema.Type

export const ImageGenerationResponseSchema = Schema.Struct({
  created: Schema.Number,
  model: Schema.String,
  data: Schema.Array(ImageGenerationDatumSchema),
  usage: Schema.optional(ImageGenerationUsageSchema),
  billing: Schema.optional(ImageGenerationBillingSchema),
  request_id: Schema.optional(Schema.String)
})

export type ImageGenerationResponse = typeof ImageGenerationResponseSchema.Type
