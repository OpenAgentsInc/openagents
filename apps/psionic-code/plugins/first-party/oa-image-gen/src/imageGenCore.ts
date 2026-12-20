/**
 * First-party `psionic/oa-image-gen` pure input schemas, MIME header detector,
 * and PNG/JPEG dimension inspector (`0` `node:fs`, `fetch`, `process`, or URL literals).
 */
import path from "node:path"
import * as Schema from "effect/Schema"

export const GENERATE_IMAGE_TOOL_NAME = "generate_image" as const
export const MAX_GENERATE_IMAGE_PROMPT_CHARS = 4_000 as const
export const MAX_GENERATE_IMAGE_COUNT = 4 as const
export const MAX_GENERATE_IMAGE_REFERENCES = 4 as const
export const MAX_REFERENCE_FILE_BYTES = 6 * 1024 * 1024

export const ASPECT_RATIOS = ["1:1", "3:4", "4:3", "9:16", "16:9"] as const
export const IMAGE_SIZES = ["512", "1K", "2K", "4K"] as const

export const GenerateImageInputSchema = Schema.Struct({
  prompt: Schema.String,
  output_path: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  aspect_ratio: Schema.optionalKey(Schema.Literals(ASPECT_RATIOS)),
  size: Schema.optionalKey(Schema.Literals(IMAGE_SIZES)),
  count: Schema.optionalKey(Schema.Number),
  reference_images: Schema.optionalKey(Schema.Array(Schema.String))
})

export type GenerateImageToolInput = typeof GenerateImageInputSchema.Type

export const GenerateImageInputJsonSchema = Schema.fromJsonString(GenerateImageInputSchema)

export const slugifyImagePrompt = (prompt: string): string => {
  const slug = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
  return slug.length > 0 ? slug : "image"
}

export const extForImageMime = (mime: "image/png" | "image/jpeg" | "image/webp"): string =>
  mime === "image/jpeg" ? ".jpg" : mime === "image/webp" ? ".webp" : ".png"

export const detectImageMimeTypeFromBytes = (
  filePath: string,
  bytes: Uint8Array
): "image/png" | "image/jpeg" | "image/webp" | null => {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png"
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg"
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp"
  }
  const ext = path.extname(filePath).toLowerCase()
  if (ext === ".png") return "image/png"
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg"
  if (ext === ".webp") return "image/webp"
  return null
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) >>> 0) +
    ((bytes[offset + 1]! << 16) >>> 0) +
    ((bytes[offset + 2]! << 8) >>> 0) +
    (bytes[offset + 3]! >>> 0)
  )
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 8) | bytes[offset + 1]!) >>> 0
}

export const inspectImageDimensions = (
  bytes: Uint8Array
): { readonly width: number; readonly height: number } | null => {
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const width = readU32BE(bytes, 16)
    const height = readU32BE(bytes, 20)
    if (width > 0 && height > 0) return { width, height }
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1
        continue
      }
      const marker = bytes[offset + 1]!
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const height = readU16BE(bytes, offset + 5)
        const width = readU16BE(bytes, offset + 7)
        if (width > 0 && height > 0) return { width, height }
        break
      }
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x00) {
        offset += 2
        continue
      }
      const segLen = readU16BE(bytes, offset + 2)
      if (segLen < 2) break
      offset += 2 + segLen
    }
  }
  return null
}
