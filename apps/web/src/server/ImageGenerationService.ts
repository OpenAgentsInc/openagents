/**
 * Server-Side Vertex AI Generative Imaging Service (`#14910`).
 *
 * Modernized from `d613b8ea22^:apps/openagents.com/workers/api/src/image-generation.ts`
 * onto Effect v4 `Context.Service` + `Schema.TaggedError` and server-side Google Vertex AI
 * OAuth2 (`inferenceUpstreamVertexAndUsage.ts`).
 *
 * Security & architecture invariants (`AGENTS.md`, 2026-12-18):
 * - Runs strictly inside the OpenAgents server-side gateway fulfilling `/api/v1/images/generations`.
 * - Authenticates upstream to Vertex AI via control-plane service account OAuth2 (`mintVertexAccessToken`);
 *   never uses consumer `GEMINI_API_KEY` or `generativelanguage.googleapis.com`.
 * - Enforces strict prompt length (`1..4,000` chars), count (`1..4`), reference-image editing bounds
 *   (`<= 4` images, `image/png | image/jpeg | image/webp`, `<= 8 MiB` base64 each), and decoded byte/MIME checks.
 */
import { Context, Effect, Layer } from "effect"
import * as Schema from "effect/Schema"
import {
  DEFAULT_IMAGE_GENERATION_MODEL,
  type ImageAspectRatio,
  type ImageGenerationModelSpec,
  type ImageOutputMimeType,
  type ImagePersonGenerationMode,
  type ImageResponseFormat,
  type ImageSizeTier,
  isAllowedImageMimeType,
  MAX_IMAGE_GENERATION_COUNT,
  MAX_IMAGE_PROMPT_CHARS,
  MAX_REFERENCE_IMAGE_BASE64_CHARS,
  MAX_REFERENCE_IMAGES,
  type ReferenceImageInput,
  resolveImageAspectRatio,
  resolveImageGenerationModel,
  resolveImageSizeTier
} from "@openagentsinc/shared/image-generation.ts"
import {
  cancelResponseBodySafely,
  mintVertexAccessToken,
  resolveVertexProjectId
} from "./lib/inferenceUpstreamVertexAndUsage.ts"
import { buildChildProcessEnv } from "./ServerEnvConfig.ts"

// ---------------------------------------------------------------------------
// Typed Effect v4 Error Taxonomy (modernized from d613b8ea22^)
// ---------------------------------------------------------------------------

export class ImageGenerationInvalidRequest extends Schema.TaggedError<ImageGenerationInvalidRequest>()(
  "ImageGenerationInvalidRequest",
  {
    reason: Schema.String,
    message: Schema.String
  }
) {}

export class ProviderRejectedPrompt extends Schema.TaggedError<ProviderRejectedPrompt>()(
  "ProviderRejectedPrompt",
  {
    status: Schema.Number,
    message: Schema.String
  }
) {}

export class ProviderRateLimited extends Schema.TaggedError<ProviderRateLimited>()(
  "ProviderRateLimited",
  {
    status: Schema.Number,
    message: Schema.String
  }
) {}

export class ProviderAuthFailed extends Schema.TaggedError<ProviderAuthFailed>()(
  "ProviderAuthFailed",
  {
    status: Schema.Number,
    code: Schema.String,
    message: Schema.String
  }
) {}

export class ProviderUnavailable extends Schema.TaggedError<ProviderUnavailable>()(
  "ProviderUnavailable",
  {
    status: Schema.Number,
    code: Schema.String,
    message: Schema.String
  }
) {}

export class ProviderInvalidRequest extends Schema.TaggedError<ProviderInvalidRequest>()(
  "ProviderInvalidRequest",
  {
    status: Schema.Number,
    message: Schema.String
  }
) {}

export class StorageFailed extends Schema.TaggedError<StorageFailed>()(
  "StorageFailed",
  {
    message: Schema.String
  }
) {}

export class UnknownImageGenerationError extends Schema.TaggedError<UnknownImageGenerationError>()(
  "UnknownImageGenerationError",
  {
    message: Schema.String
  }
) {}

export class ProviderNoImageReturned extends Schema.TaggedError<ProviderNoImageReturned>()(
  "ProviderNoImageReturned",
  {
    message: Schema.String
  }
) {}

export type ImageGenerationError =
  | ImageGenerationInvalidRequest
  | ProviderRejectedPrompt
  | ProviderRateLimited
  | ProviderAuthFailed
  | ProviderUnavailable
  | ProviderInvalidRequest
  | StorageFailed
  | UnknownImageGenerationError
  | ProviderNoImageReturned

export const mapImageGenerationErrorToHttp = (
  error: ImageGenerationError
): {
  readonly status: number
  readonly type:
    | "invalid_request_error"
    | "authentication_error"
    | "rate_limit_error"
    | "api_error"
  readonly code: string
  readonly message: string
} => {
  switch (error._tag) {
    case "ImageGenerationInvalidRequest":
      return {
        status: 400,
        type: "invalid_request_error",
        code: error.reason,
        message: error.message
      }
    case "ProviderInvalidRequest":
      return {
        status: 400,
        type: "invalid_request_error",
        code: "invalid_request",
        message: error.message
      }
    case "ProviderRejectedPrompt":
      return {
        status: 422,
        type: "invalid_request_error",
        code: "content_policy_violation",
        message: error.message
      }
    case "ProviderRateLimited":
      return {
        status: 429,
        type: "rate_limit_error",
        code: "rate_limited",
        message: error.message
      }
    case "ProviderAuthFailed":
      return {
        status: error.status === 503 ? 503 : 502,
        type: "api_error",
        code: error.code,
        message: error.message
      }
    case "ProviderUnavailable":
      return {
        status: error.status >= 500 && error.status <= 599 ? error.status : 503,
        type: "api_error",
        code: error.code,
        message: error.message
      }
    case "ProviderNoImageReturned":
      return {
        status: 502,
        type: "api_error",
        code: "provider_no_image_returned",
        message: error.message
      }
    case "StorageFailed":
      return {
        status: 502,
        type: "api_error",
        code: "storage_failed",
        message: error.message
      }
    case "UnknownImageGenerationError":
      return {
        status: 502,
        type: "api_error",
        code: "upstream_error",
        message: error.message
      }
  }
}

// ---------------------------------------------------------------------------
// Normalized Input & Generated Image Types
// ---------------------------------------------------------------------------

export interface NormalizedReferenceImage {
  readonly data: string
  readonly mimeType: ImageOutputMimeType
}

export interface NormalizedImageGenerationInput {
  readonly spec: ImageGenerationModelSpec
  readonly prompt: string
  readonly n: number
  readonly aspectRatio: ImageAspectRatio
  readonly sizeTier: ImageSizeTier
  readonly outputMimeType: ImageOutputMimeType
  readonly responseFormat: ImageResponseFormat
  readonly negativePrompt?: string | undefined
  readonly seed?: number | undefined
  readonly personGeneration?: ImagePersonGenerationMode | undefined
  readonly referenceImages: ReadonlyArray<NormalizedReferenceImage>
  readonly zdr: boolean
}

export interface GeneratedImageBuffer {
  readonly b64Json: string
  readonly bytes: Uint8Array
  readonly mimeType: ImageOutputMimeType
  readonly revisedPrompt?: string | undefined
}

export interface ImageGenerationResult {
  readonly images: ReadonlyArray<GeneratedImageBuffer>
  readonly backendId: string
}

export interface ImageGenerationUpstreamInput {
  readonly normalized: NormalizedImageGenerationInput
  readonly signal: AbortSignal
}

export type ImageGenerationUpstreamExecutor = (
  input: ImageGenerationUpstreamInput
) => Effect.Effect<ImageGenerationResult, ImageGenerationError>

// ---------------------------------------------------------------------------
// Normalization & Payload Builders
// ---------------------------------------------------------------------------

const BASE64_CONTENT_RE = /^[A-Za-z0-9+/=\r\n_-]+$/

const stripDataUriPrefix = (
  raw: string
): { readonly base64: string; readonly detectedMime?: string | undefined } => {
  const trimmed = raw.trim()
  const match = /^data:([a-zA-Z0-9.+/-]+);base64,([\s\S]+)$/i.exec(trimmed)
  if (match) {
    return { base64: match[2]!.trim(), detectedMime: match[1]!.toLowerCase() }
  }
  return { base64: trimmed }
}

export const decodeValidatedBase64Image = (
  rawBase64: string,
  reason = "invalid_base64_image"
): Effect.Effect<Uint8Array, ImageGenerationInvalidRequest> =>
  Effect.gen(function* () {
    const clean = rawBase64.replace(/\s+/g, "")
    if (clean.length === 0 || !BASE64_CONTENT_RE.test(clean)) {
      return yield* new ImageGenerationInvalidRequest({
        reason,
        message: "Image base64 data must be non-empty valid base64."
      })
    }
    const normalizedB64 = clean.replace(/-/g, "+").replace(/_/g, "/")
    const buf = Buffer.from(normalizedB64, "base64")
    if (buf.byteLength === 0) {
      return yield* new ImageGenerationInvalidRequest({
        reason,
        message: "Decoded image buffer is empty."
      })
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  })

export const normalizeImageGenerationInput = (input: {
  readonly prompt: string
  readonly model?: string | undefined
  readonly n?: number | undefined
  readonly size?: string | undefined
  readonly imageSize?: string | undefined
  readonly aspectRatio?: string | undefined
  readonly quality?: string | undefined
  readonly responseFormat?: ImageResponseFormat | undefined
  readonly outputMimeType?: ImageOutputMimeType | undefined
  readonly negativePrompt?: string | undefined
  readonly seed?: number | undefined
  readonly personGeneration?: ImagePersonGenerationMode | undefined
  readonly referenceImages?: ReadonlyArray<ReferenceImageInput> | undefined
  readonly zdr?: boolean | undefined
}): Effect.Effect<NormalizedImageGenerationInput, ImageGenerationInvalidRequest> =>
  Effect.gen(function* () {
    const prompt = input.prompt.trim()
    if (prompt.length === 0) {
      return yield* new ImageGenerationInvalidRequest({
        reason: "invalid_prompt",
        message: "Field `prompt` must be a non-empty string."
      })
    }
    if (prompt.length > MAX_IMAGE_PROMPT_CHARS) {
      return yield* new ImageGenerationInvalidRequest({
        reason: "prompt_max_length",
        message: `Field \`prompt\` exceeds maximum length of ${MAX_IMAGE_PROMPT_CHARS} characters.`
      })
    }

    const rawRefs = input.referenceImages ?? []
    if (rawRefs.length > MAX_REFERENCE_IMAGES) {
      return yield* new ImageGenerationInvalidRequest({
        reason: "reference_images_max_count",
        message: `At most ${MAX_REFERENCE_IMAGES} reference_images are supported per request.`
      })
    }

    const explicitModel = input.model?.trim()
    const defaultModelForReq =
      rawRefs.length > 0 ? "google/gemini-2.5-flash-image" : DEFAULT_IMAGE_GENERATION_MODEL
    const targetModelKey =
      explicitModel && explicitModel.length > 0 ? explicitModel : defaultModelForReq
    const spec = resolveImageGenerationModel(targetModelKey)
    if (!spec) {
      return yield* new ImageGenerationInvalidRequest({
        reason: "unknown_model",
        message: `Unsupported image model "${targetModelKey}".`
      })
    }

    if (rawRefs.length > 0 && !spec.supportsReferenceImages) {
      return yield* new ImageGenerationInvalidRequest({
        reason: "imagen_reference_images_unsupported",
        message: `Model "${spec.id}" does not support reference_images editing; use "google/gemini-2.5-flash-image" or "google/gemini-3-pro-image-preview".`
      })
    }

    const normalizedRefs: Array<NormalizedReferenceImage> = []
    for (const ref of rawRefs) {
      const stripped = stripDataUriPrefix(ref.data)
      if (stripped.base64.length > MAX_REFERENCE_IMAGE_BASE64_CHARS) {
        return yield* new ImageGenerationInvalidRequest({
          reason: "reference_images_max_bytes",
          message: `Each reference image must be at most ${MAX_REFERENCE_IMAGE_BASE64_CHARS} base64 characters (8 MiB).`
        })
      }
      const mimeCandidate = ref.mime_type ?? ref.mimeType ?? stripped.detectedMime ?? "image/png"
      if (!isAllowedImageMimeType(mimeCandidate)) {
        return yield* new ImageGenerationInvalidRequest({
          reason: "invalid_reference_mime_type",
          message: `Unsupported reference image MIME type "${String(mimeCandidate)}". Allowed: image/png, image/jpeg, image/webp.`
        })
      }
      yield* decodeValidatedBase64Image(stripped.base64, "invalid_reference_image_base64")
      normalizedRefs.push({
        data: stripped.base64.replace(/\s+/g, ""),
        mimeType: mimeCandidate
      })
    }

    const rawN = input.n ?? 1
    if (
      !Number.isInteger(rawN) ||
      rawN < 1 ||
      rawN > Math.min(MAX_IMAGE_GENERATION_COUNT, spec.maxImagesPerRequest)
    ) {
      return yield* new ImageGenerationInvalidRequest({
        reason: "invalid_n",
        message: `Model "${spec.id}" supports integer \`n\` between 1 and ${spec.maxImagesPerRequest}.`
      })
    }

    const zdr = input.zdr === true
    const responseFormat: ImageResponseFormat = input.responseFormat ?? "b64_json"
    if (zdr && responseFormat === "url") {
      return yield* new ImageGenerationInvalidRequest({
        reason: "zdr_persist_forbidden",
        message:
          "Zero-Data-Retention (ZDR) strictly forbids persisting generated images to URL storage; use response_format=\"b64_json\"."
      })
    }

    const outputMimeType: ImageOutputMimeType = input.outputMimeType ?? spec.defaultMimeType
    if (!isAllowedImageMimeType(outputMimeType)) {
      return yield* new ImageGenerationInvalidRequest({
        reason: "invalid_output_mime_type",
        message: "Allowed output_mime_type values: image/png, image/jpeg, image/webp."
      })
    }

    const aspectRatio = resolveImageAspectRatio({
      aspectRatio: input.aspectRatio,
      size: input.size
    })
    const sizeTier = resolveImageSizeTier({
      imageSize: input.imageSize,
      size: input.size,
      quality: input.quality
    })

    const negativePrompt = input.negativePrompt?.trim() || undefined
    const seed =
      input.seed !== undefined && Number.isFinite(input.seed) ? Math.trunc(input.seed) : undefined

    return {
      spec,
      prompt,
      n: rawN,
      aspectRatio,
      sizeTier,
      outputMimeType,
      responseFormat,
      ...(negativePrompt !== undefined ? { negativePrompt } : {}),
      ...(seed !== undefined ? { seed } : {}),
      ...(input.personGeneration !== undefined ? { personGeneration: input.personGeneration } : {}),
      referenceImages: normalizedRefs,
      zdr
    }
  })

export const buildVertexImagenPredictBody = (
  input: NormalizedImageGenerationInput
): Record<string, unknown> => {
  const includeImageSize =
    input.spec.supportsImageSizeParam &&
    (input.sizeTier === "1K" || input.sizeTier === "2K")

  return {
    instances: [{ prompt: input.prompt }],
    parameters: {
      sampleCount: input.n,
      aspectRatio: input.aspectRatio,
      outputOptions: { mimeType: input.outputMimeType },
      ...(includeImageSize ? { imageSize: input.sizeTier } : {}),
      ...(input.personGeneration ? { personGeneration: input.personGeneration } : {}),
      ...(input.negativePrompt && input.spec.supportsNegativePrompt
        ? { negativePrompt: input.negativePrompt }
        : {}),
      ...(input.seed !== undefined && input.spec.supportsSeed
        ? { seed: input.seed, addWatermark: false }
        : {})
    }
  }
}

export const buildVertexGeminiGenerateContentBody = (
  input: NormalizedImageGenerationInput,
  seedOffset = 0
): Record<string, unknown> => {
  const includeImageSize =
    input.spec.supportsImageSizeParam &&
    (input.sizeTier === "1K" ||
      input.sizeTier === "2K" ||
      (input.sizeTier === "4K" && input.spec.supports4k))

  return {
    contents: [
      {
        role: "user",
        parts: [
          { text: input.prompt },
          ...input.referenceImages.map((img) => ({
            inlineData: {
              mimeType: img.mimeType,
              data: img.data
            }
          }))
        ]
      }
    ],
    generationConfig: {
      responseModalities: ["IMAGE", "TEXT"],
      imageConfig: {
        aspectRatio: input.aspectRatio,
        ...(includeImageSize ? { imageSize: input.sizeTier } : {})
      },
      ...(input.seed !== undefined && input.spec.supportsSeed
        ? { seed: input.seed + seedOffset }
        : {})
    }
  }
}

// ---------------------------------------------------------------------------
// Response Parsers & Safety Rejection Detection
// ---------------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

const SAFETY_FINISH_REASONS: ReadonlySet<string> = new Set([
  "SAFETY",
  "IMAGE_SAFETY",
  "PROHIBITED_CONTENT",
  "BLOCKLIST",
  "SPII",
  "RECITATION",
  "IMAGE_PROHIBITED_CONTENT"
])

const UnknownJsonStringSchema = Schema.fromJsonString(Schema.Unknown)

const extractErrorMessage = (rawText: string, fallback: string): string => {
  const trimmed = rawText.trim()
  if (trimmed.length === 0) return fallback
  const decoded = Schema.decodeUnknownOption(UnknownJsonStringSchema)(trimmed)
  if (decoded._tag === "Some" && isRecord(decoded.value)) {
    const err = decoded.value["error"]
    if (typeof err === "string" && err.trim().length > 0) return err.trim().slice(0, 400)
    if (isRecord(err) && typeof err["message"] === "string" && err["message"].trim().length > 0) {
      return err["message"].trim().slice(0, 400)
    }
  }
  return trimmed.slice(0, 400)
}

const looksLikePromptSafetyError = (status: number, msg: string): boolean => {
  if (status === 422) return true
  if (status !== 400) return false
  return /\b(safety|blocked|prohibited|policy|rai|harmful|violat)/i.test(msg)
}

const validateExtractedImages = (
  rawItems: ReadonlyArray<{
    readonly b64: string
    readonly mime: string
    readonly revisedPrompt?: string | undefined
  }>,
  fallbackMime: ImageOutputMimeType
): Effect.Effect<ReadonlyArray<GeneratedImageBuffer>, ImageGenerationError> =>
  Effect.gen(function* () {
    const out: Array<GeneratedImageBuffer> = []
    for (const item of rawItems) {
      const cleanB64 = item.b64.replace(/\s+/g, "")
      if (cleanB64.length === 0) continue
      const mime: ImageOutputMimeType = isAllowedImageMimeType(item.mime) ? item.mime : fallbackMime
      const bytes = yield* decodeValidatedBase64Image(cleanB64, "upstream_invalid_base64").pipe(
        Effect.mapError(
          (e) =>
            new UnknownImageGenerationError({
              message: `Upstream returned invalid base64 image payload: ${e.message}`
            })
        )
      )
      out.push({
        b64Json: Buffer.from(bytes).toString("base64"),
        bytes,
        mimeType: mime,
        ...(item.revisedPrompt !== undefined ? { revisedPrompt: item.revisedPrompt } : {})
      })
    }
    return out
  })

export const parseVertexImagenPayload = (
  body: unknown,
  defaultMime: ImageOutputMimeType
): Effect.Effect<ReadonlyArray<GeneratedImageBuffer>, ImageGenerationError> =>
  Effect.gen(function* () {
    if (!isRecord(body)) {
      return yield* new ProviderNoImageReturned({
        message: "Vertex Imagen response was not a JSON object."
      })
    }
    const predictions = Array.isArray(body["predictions"]) ? body["predictions"] : []
    const rawItems: Array<{
      readonly b64: string
      readonly mime: string
      readonly revisedPrompt?: string | undefined
    }> = []
    let safetyFilteredReason: string | undefined

    for (const pred of predictions) {
      if (!isRecord(pred)) continue
      if (
        typeof pred["raiFilteredReason"] === "string" &&
        pred["raiFilteredReason"].trim().length > 0
      ) {
        safetyFilteredReason = pred["raiFilteredReason"].trim()
      }
      const nested = isRecord(pred["image"]) ? pred["image"] : null
      const b64 =
        (typeof pred["bytesBase64Encoded"] === "string" && pred["bytesBase64Encoded"]) ||
        (typeof pred["bytes_base64_encoded"] === "string" && pred["bytes_base64_encoded"]) ||
        (nested && typeof nested["bytesBase64Encoded"] === "string" && nested["bytesBase64Encoded"]) ||
        ""
      if (b64.trim().length === 0) continue
      const mime =
        (typeof pred["mimeType"] === "string" && pred["mimeType"].trim()) ||
        (nested && typeof nested["mimeType"] === "string" && nested["mimeType"].trim()) ||
        defaultMime
      const revisedPrompt =
        typeof pred["prompt"] === "string" && pred["prompt"].trim().length > 0
          ? pred["prompt"].trim()
          : undefined
      rawItems.push({ b64, mime, revisedPrompt })
    }

    const validated = yield* validateExtractedImages(rawItems, defaultMime)
    if (validated.length === 0) {
      if (safetyFilteredReason) {
        return yield* new ProviderRejectedPrompt({
          status: 422,
          message: `Prompt rejected by upstream safety filter (${safetyFilteredReason}).`
        })
      }
      return yield* new ProviderNoImageReturned({
        message: "Vertex Imagen completed without returning any image bytes."
      })
    }
    return validated
  })

export const parseVertexGeminiImagePayload = (
  body: unknown,
  defaultMime: ImageOutputMimeType
): Effect.Effect<ReadonlyArray<GeneratedImageBuffer>, ImageGenerationError> =>
  Effect.gen(function* () {
    if (!isRecord(body)) {
      return yield* new ProviderNoImageReturned({
        message: "Vertex Gemini Image response was not a JSON object."
      })
    }
    const promptFeedback = isRecord(body["promptFeedback"]) ? body["promptFeedback"] : null
    const promptBlockReason =
      promptFeedback && typeof promptFeedback["blockReason"] === "string"
        ? promptFeedback["blockReason"].trim()
        : ""

    const candidates = Array.isArray(body["candidates"]) ? body["candidates"] : []
    const rawItems: Array<{
      readonly b64: string
      readonly mime: string
      readonly revisedPrompt?: string | undefined
    }> = []
    let candidateSafetyReason: string | undefined

    for (const cand of candidates) {
      if (!isRecord(cand)) continue
      const finishReason =
        typeof cand["finishReason"] === "string" ? cand["finishReason"].trim().toUpperCase() : ""
      if (SAFETY_FINISH_REASONS.has(finishReason)) {
        candidateSafetyReason = finishReason
      }
      const content = isRecord(cand["content"]) ? cand["content"] : null
      const parts = content && Array.isArray(content["parts"]) ? content["parts"] : []
      let candidateText: string | undefined
      const candImages: Array<{ readonly b64: string; readonly mime: string }> = []
      for (const part of parts) {
        if (!isRecord(part)) continue
        if (typeof part["text"] === "string" && part["text"].trim().length > 0 && !candidateText) {
          candidateText = part["text"].trim()
        }
        const inline = isRecord(part["inlineData"])
          ? part["inlineData"]
          : isRecord(part["inline_data"])
            ? part["inline_data"]
            : null
        if (inline && typeof inline["data"] === "string" && inline["data"].trim().length > 0) {
          const mime =
            (typeof inline["mimeType"] === "string" && inline["mimeType"].trim()) ||
            (typeof inline["mime_type"] === "string" && inline["mime_type"].trim()) ||
            defaultMime
          candImages.push({ b64: inline["data"], mime })
        }
      }
      for (const img of candImages) {
        rawItems.push({
          b64: img.b64,
          mime: img.mime,
          ...(candidateText !== undefined ? { revisedPrompt: candidateText } : {})
        })
      }
    }

    const validated = yield* validateExtractedImages(rawItems, defaultMime)
    if (validated.length === 0) {
      if (promptBlockReason.length > 0 || candidateSafetyReason !== undefined) {
        const reason = promptBlockReason || candidateSafetyReason || "SAFETY"
        return yield* new ProviderRejectedPrompt({
          status: 422,
          message: `Prompt rejected by upstream safety filter (${reason}).`
        })
      }
      return yield* new ProviderNoImageReturned({
        message: "Vertex Gemini Image completed without returning any image bytes."
      })
    }
    return validated
  })

// ---------------------------------------------------------------------------
// Vertex AI & Custom Upstream Executor
// ---------------------------------------------------------------------------

const buildVertexHost = (location: string): string =>
  location === "global"
    ? "https://aiplatform.googleapis.com"
    : `https://${encodeURIComponent(location)}-aiplatform.googleapis.com`

const buildVertexLocations = (
  spec: ImageGenerationModelSpec,
  env: Readonly<Record<string, string | undefined>>
): ReadonlyArray<string> => {
  const configured = (env["OA_VERTEX_IMAGE_LOCATION"] ?? "").trim()
  if (configured.length > 0) return [configured]
  return spec.defaultVertexLocation === spec.fallbackVertexLocation
    ? [spec.defaultVertexLocation]
    : [spec.defaultVertexLocation, spec.fallbackVertexLocation]
}

const mapUpstreamHttpError = (status: number, rawText: string): ImageGenerationError => {
  const msg = extractErrorMessage(rawText, `Upstream image provider failed with HTTP ${status}.`)
  if (looksLikePromptSafetyError(status, msg)) {
    return new ProviderRejectedPrompt({ status: 422, message: msg })
  }
  if (status === 400) {
    return new ProviderInvalidRequest({ status: 400, message: msg })
  }
  if (status === 401 || status === 403) {
    return new ProviderAuthFailed({
      status: 502,
      code: "upstream_auth_failed",
      message: msg
    })
  }
  if (status === 429) {
    return new ProviderRateLimited({ status: 429, message: msg })
  }
  if (status === 504) {
    return new ProviderUnavailable({ status: 504, code: "upstream_timeout", message: msg })
  }
  return new ProviderUnavailable({
    status: status >= 500 && status <= 599 ? status : 502,
    code: "upstream_unavailable",
    message: msg
  })
}

const executeCustomOpenAiImageUpstream = (
  upstreamUrl: string,
  upstreamToken: string,
  input: NormalizedImageGenerationInput,
  signal: AbortSignal,
  fetchImpl: typeof fetch
): Effect.Effect<ImageGenerationResult, ImageGenerationError> =>
  Effect.gen(function* () {
    const headers: Record<string, string> = { "content-type": "application/json" }
    if (upstreamToken.length > 0) {
      headers["authorization"] = `Bearer ${upstreamToken}`
    }
    if (input.zdr) {
      headers["x-openagents-zdr"] = "true"
    }
    const res = yield* Effect.tryPromise({
      try: () =>
        fetchImpl(upstreamUrl, {
          method: "POST",
          headers,
          signal,
          body: JSON.stringify({
            model: input.spec.id,
            prompt: input.prompt,
            n: input.n,
            aspect_ratio: input.aspectRatio,
            image_size: input.sizeTier,
            quality: input.sizeTier,
            output_mime_type: input.outputMimeType,
            response_format: "b64_json",
            ...(input.negativePrompt ? { negative_prompt: input.negativePrompt } : {}),
            ...(input.seed !== undefined ? { seed: input.seed } : {}),
            ...(input.referenceImages.length > 0
              ? {
                  reference_images: input.referenceImages.map((r) => ({
                    data: r.data,
                    mime_type: r.mimeType
                  }))
                }
              : {})
          })
        }),
      catch: (err) =>
        signal.aborted
          ? new ProviderUnavailable({
              status: 504,
              code: "upstream_timeout",
              message: "Image generation timed out waiting for upstream provider."
            })
          : new ProviderUnavailable({
              status: 502,
              code: "upstream_unreachable",
              message: err instanceof Error ? err.message : "Failed to reach image upstream."
            })
    })
    const rawText = yield* Effect.tryPromise({
      try: () => res.text(),
      catch: (err) =>
        new UnknownImageGenerationError({
          message: err instanceof Error ? err.message : "Failed to read upstream body."
        })
    })
    if (!res.ok) {
      return yield* mapUpstreamHttpError(res.status, rawText)
    }
    const decodedBody = Schema.decodeUnknownOption(UnknownJsonStringSchema)(rawText)
    if (decodedBody._tag === "None") {
      return yield* new UnknownImageGenerationError({
        message: "Image upstream returned non-JSON response."
      })
    }
    const parsed = decodedBody.value
    const dataArr = isRecord(parsed) && Array.isArray(parsed["data"]) ? parsed["data"] : []
    const rawItems = dataArr
      .filter(isRecord)
      .map((entry) => ({
        b64: typeof entry["b64_json"] === "string" ? entry["b64_json"] : "",
        mime:
          typeof entry["mime_type"] === "string" && entry["mime_type"].trim().length > 0
            ? entry["mime_type"].trim()
            : input.outputMimeType,
        revisedPrompt:
          typeof entry["revised_prompt"] === "string" && entry["revised_prompt"].trim().length > 0
            ? entry["revised_prompt"].trim()
            : undefined
      }))
    const images = yield* validateExtractedImages(rawItems, input.outputMimeType)
    if (images.length === 0) {
      return yield* new ProviderNoImageReturned({
        message: "Image upstream returned zero valid images."
      })
    }
    return { images: images.slice(0, input.n), backendId: "custom-image-upstream" }
  })

export const makeVertexImageGenerationUpstreamExecutor = (
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl?: typeof fetch | undefined
): ImageGenerationUpstreamExecutor => {
  const effectiveFetch = fetchImpl ?? globalThis.fetch
  return ({ normalized, signal }) =>
    Effect.gen(function* () {
      const customUrl = (env["OA_IMAGE_UPSTREAM_URL"] ?? "").trim()
      if (customUrl.length > 0) {
        const customToken = (env["OA_IMAGE_UPSTREAM_TOKEN"] ?? "").trim()
        return yield* executeCustomOpenAiImageUpstream(
          customUrl,
          customToken,
          normalized,
          signal,
          effectiveFetch
        )
      }

      const project = resolveVertexProjectId(env)
      if (project.length === 0) {
        return yield* new ProviderAuthFailed({
          status: 503,
          code: "image_upstream_not_configured",
          message:
            "Hosted image generation credentials are not configured on this control plane (missing Vertex project)."
        })
      }

      const initialAuth = yield* Effect.tryPromise({
        try: () => mintVertexAccessToken(env, effectiveFetch, false),
        catch: (err) =>
          new ProviderAuthFailed({
            status: 503,
            code: "vertex_token_exchange_failed",
            message:
              err instanceof Error ? err.message : "Failed to mint Vertex OAuth2 access token."
          })
      })
      if (!initialAuth) {
        return yield* new ProviderAuthFailed({
          status: 503,
          code: "image_upstream_not_configured",
          message:
            "Hosted image generation credentials are not configured on this control plane (missing Vertex service account)."
        })
      }

      let token = initialAuth.token
      const canRefresh = initialAuth.fromServiceAccount
      let refreshedOnce = false

      const locations = buildVertexLocations(normalized.spec, env)
      const isImagen = normalized.spec.protocol === "vertex-imagen-predict"
      const encodedProject = encodeURIComponent(project)
      const encodedModel = encodeURIComponent(normalized.spec.upstreamModel)

      const postSingleCall = (
        location: string,
        bodyObj: Record<string, unknown>
      ): Effect.Effect<{ readonly res: Response; readonly location: string }, ImageGenerationError> =>
        Effect.tryPromise({
          try: async () => {
            const host = buildVertexHost(location)
            const encodedLocation = encodeURIComponent(location)
            const suffix = isImagen ? "predict" : "generateContent"
            const url = `${host}/v1/projects/${encodedProject}/locations/${encodedLocation}/publishers/google/models/${encodedModel}:${suffix}`
            const bodyJson = JSON.stringify(bodyObj)

            let res = await effectiveFetch(url, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `Bearer ${token}`
              },
              signal,
              body: bodyJson
            })
            if (res.status === 401 && canRefresh && !refreshedOnce) {
              refreshedOnce = true
              await cancelResponseBodySafely(res)
              const refreshed = await mintVertexAccessToken(env, effectiveFetch, true)
              if (refreshed) {
                token = refreshed.token
                res = await effectiveFetch(url, {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    authorization: `Bearer ${token}`
                  },
                  signal,
                  body: bodyJson
                })
              }
            }
            return { res, location }
          },
          catch: (err) =>
            signal.aborted
              ? new ProviderUnavailable({
                  status: 504,
                  code: "upstream_timeout",
                  message: "Vertex AI image generation timed out."
                })
              : new ProviderUnavailable({
                  status: 502,
                  code: "upstream_unreachable",
                  message:
                    err instanceof Error ? err.message : "Failed to connect to Vertex AI endpoint."
                })
        })

      const executeAgainstLocations = (
        bodyObj: Record<string, unknown>
      ): Effect.Effect<
        { readonly parsed: unknown; readonly location: string },
        ImageGenerationError
      > =>
        Effect.gen(function* () {
          let lastError: ImageGenerationError | null = null
          for (let idx = 0; idx < locations.length; idx += 1) {
            const loc = locations[idx]!
            const hasFallback = idx + 1 < locations.length
            const callRes = yield* postSingleCall(loc, bodyObj)
            if (
              hasFallback &&
              (callRes.res.status === 404 ||
                callRes.res.status === 503 ||
                callRes.res.status === 502)
            ) {
              yield* Effect.promise(() => cancelResponseBodySafely(callRes.res))
              lastError = new ProviderUnavailable({
                status: callRes.res.status,
                code: "upstream_unavailable",
                message: `Vertex location ${loc} returned HTTP ${callRes.res.status}.`
              })
              continue
            }
            const rawText = yield* Effect.tryPromise({
              try: () => callRes.res.text(),
              catch: (err) =>
                new UnknownImageGenerationError({
                  message: err instanceof Error ? err.message : "Failed reading Vertex response."
                })
            })
            if (!callRes.res.ok) {
              return yield* mapUpstreamHttpError(callRes.res.status, rawText)
            }
            const decodedVertex = Schema.decodeUnknownOption(UnknownJsonStringSchema)(rawText)
            if (decodedVertex._tag === "None") {
              return yield* new UnknownImageGenerationError({
                message: "Vertex AI image generation returned a non-JSON payload."
              })
            }
            return { parsed: decodedVertex.value, location: loc }
          }
          return yield* (
            lastError ??
            new ProviderUnavailable({
              status: 502,
              code: "upstream_unavailable",
              message: "All Vertex AI image locations failed."
            })
          )
        })

      if (isImagen) {
        const { parsed, location } = yield* executeAgainstLocations(
          buildVertexImagenPredictBody(normalized)
        )
        const images = yield* parseVertexImagenPayload(parsed, normalized.outputMimeType)
        return {
          images: images.slice(0, normalized.n),
          backendId: `vertex-${location}`
        }
      }

      // Gemini `:generateContent` image modality supports 1 candidate per call on Vertex AI;
      // fan out bounded concurrent calls (`<= 4`) when `n > 1`.
      const calls = Array.from({ length: normalized.n }, (_, i) =>
        executeAgainstLocations(buildVertexGeminiGenerateContentBody(normalized, i)).pipe(
          Effect.flatMap(({ parsed, location }) =>
            parseVertexGeminiImagePayload(parsed, normalized.outputMimeType).pipe(
              Effect.map((imgs) => ({ imgs, location }))
            )
          )
        )
      )
      const results = yield* Effect.all(calls, { concurrency: 4 })
      const combined: Array<GeneratedImageBuffer> = []
      let resolvedLocation: string = normalized.spec.defaultVertexLocation
      for (const r of results) {
        resolvedLocation = r.location
        for (const img of r.imgs) {
          if (combined.length < normalized.n) {
            combined.push(img)
          }
        }
      }
      if (combined.length === 0) {
        return yield* new ProviderNoImageReturned({
          message: "Vertex Gemini Image returned zero images."
        })
      }
      return {
        images: combined,
        backendId: `vertex-${resolvedLocation}`
      }
    })
}

// ---------------------------------------------------------------------------
// Effect v4 Service Definition & Layer
// ---------------------------------------------------------------------------

export interface ImageGenerationServiceApi {
  readonly generate: (input: {
    readonly normalized: NormalizedImageGenerationInput
    readonly signal: AbortSignal
  }) => Effect.Effect<ImageGenerationResult, ImageGenerationError>
}

export class ImageGenerationService extends Context.Service<
  ImageGenerationService,
  ImageGenerationServiceApi
>()("openagents/ImageGenerationService") {
  static readonly make = (options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly upstreamExecutor?: ImageGenerationUpstreamExecutor | undefined
  }): ImageGenerationServiceApi => {
    const env = options?.env ?? buildChildProcessEnv()
    const executor =
      options?.upstreamExecutor ??
      makeVertexImageGenerationUpstreamExecutor(env, options?.fetchImpl)

    return ImageGenerationService.of({
      generate: Effect.fn("ImageGenerationService.generate")(function* (input) {
        return yield* executor(input)
      })
    })
  }

  static readonly layer = (options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly upstreamExecutor?: ImageGenerationUpstreamExecutor | undefined
  }) => Layer.succeed(ImageGenerationService, ImageGenerationService.make(options))
}
