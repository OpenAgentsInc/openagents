/**
 * Multimodal media validation and self-healing sanitization for Vertex AI / Gemini
 * OpenAI-compatible Chat Completions requests.
 *
 * Why this exists:
 * When an agent reads or attaches a truncated, corrupted, or mislabeled image/PDF
 * (for example, a JPEG truncated by command-output capping, an HTML error page saved
 * with a `.jpg` extension, or a partial PNG from ffmpeg), Vertex AI rejects the ENTIRE
 * Chat Completions request with:
 *   HTTP 400 INVALID_ARGUMENT: "The provided file is malformed or corrupted and could not be decoded."
 * Worse, because that broken attachment stays in conversation history, every follow-up
 * turn in the thread repeats the same HTTP 400 unless sanitized.
 *
 * Defense-in-depth:
 * 1. Pre-flight structural verification (`sanitizeMultimodalMessages`) validates real
 *    magic bytes and container integrity (JPEG markers/SOF/SOS/EOI, PNG IHDR/IDAT/IEND
 *    chunk bounds, WebP RIFF size/chunk, GIF header/trailer, PDF %PDF-/%%EOF) and
 *    auto-repairs mismatched MIME labels (e.g. a real PNG labeled `image/jpeg`).
 *    Any malformed/truncated attachment is replaced in-place with a diagnostic text part.
 * 2. Reactive self-healing (`isUpstreamMalformedMediaError` + `stripAllInlineMedia: true`)
 *    allows `/api/v1/inference` and `neonProviderPlugin` to automatically strip any
 *    remaining inline media and retry once if upstream still rejects an attachment
 *    due to corrupted entropy/codec internals.
 */

const MAX_INLINE_MEDIA_BYTES = 20 * 1024 * 1024
const MAX_IMAGE_DIMENSION = 32768

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/

const decodeStrictBase64 = (raw: string): Uint8Array | null => {
  const cleaned = raw.replace(/\s+/g, "")
  if (cleaned.length < 4 || cleaned.length % 4 !== 0) return null
  if (!BASE64_RE.test(cleaned)) return null
  // Estimate decoded size before allocating.
  const pad = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0
  const estBytes = (cleaned.length / 4) * 3 - pad
  if (estBytes <= 0 || estBytes > MAX_INLINE_MEDIA_BYTES) return null
  try {
    if (typeof Buffer !== "undefined") {
      const buf = Buffer.from(cleaned, "base64")
      if (buf.byteLength === 0) return null
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    }
    const bin = atob(cleaned)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i)
    }
    return out.byteLength > 0 ? out : null
  } catch {
    return null
  }
}

const asciiSlice = (bytes: Uint8Array, start: number, len: number): string => {
  if (start < 0 || start + len > bytes.length) return ""
  let out = ""
  for (let i = start; i < start + len; i++) {
    out += String.fromCharCode(bytes[i]!)
  }
  return out
}

const readU16BE = (bytes: Uint8Array, offset: number): number =>
  ((bytes[offset]! << 8) | bytes[offset + 1]!) >>> 0

const readU16LE = (bytes: Uint8Array, offset: number): number =>
  (bytes[offset]! | (bytes[offset + 1]! << 8)) >>> 0

const readU32BE = (bytes: Uint8Array, offset: number): number =>
  (((bytes[offset]! << 24) >>> 0) |
    (bytes[offset + 1]! << 16) |
    (bytes[offset + 2]! << 8) |
    bytes[offset + 3]!) >>>
  0

const readU32LE = (bytes: Uint8Array, offset: number): number =>
  (bytes[offset]! |
    (bytes[offset + 1]! << 8) |
    (bytes[offset + 2]! << 16) |
    ((bytes[offset + 3]! << 24) >>> 0)) >>>
  0

export const detectMagicMime = (bytes: Uint8Array): string | null => {
  if (bytes.length >= 8) {
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return "image/png"
    }
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg"
  }
  if (
    bytes.length >= 12 &&
    asciiSlice(bytes, 0, 4) === "RIFF" &&
    asciiSlice(bytes, 8, 4) === "WEBP"
  ) {
    return "image/webp"
  }
  if (bytes.length >= 6) {
    const hdr = asciiSlice(bytes, 0, 6)
    if (hdr === "GIF87a" || hdr === "GIF89a") return "image/gif"
  }
  // PDF header may be preceded by up to 1024 leading bytes per spec.
  const pdfHead = asciiSlice(bytes, 0, Math.min(bytes.length, 1024))
  if (pdfHead.includes("%PDF-")) {
    return "application/pdf"
  }
  return null
}

const isSofMarker = (marker: number): boolean =>
  (marker >= 0xc0 && marker <= 0xc3) ||
  (marker >= 0xc5 && marker <= 0xc7) ||
  (marker >= 0xc9 && marker <= 0xcb) ||
  (marker >= 0xcd && marker <= 0xcf)

const validateJpegBytes = (bytes: Uint8Array): string | null => {
  if (bytes.length < 16 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    return "invalid JPEG header"
  }
  let pos = 2
  let sawSof = false
  let sawSos = false
  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) {
      return "corrupted JPEG marker stream"
    }
    while (pos < bytes.length && bytes[pos] === 0xff) pos++
    if (pos >= bytes.length) return "truncated JPEG marker"
    const marker = bytes[pos]!
    pos++

    if (marker === 0xd9) {
      return sawSof && sawSos ? null : "incomplete JPEG frame before EOI"
    }
    // Standalone restart / TEM / SOI markers carry no length payload.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue
    }
    if (pos + 2 > bytes.length) return "truncated JPEG segment length"
    const segLen = readU16BE(bytes, pos)
    if (segLen < 2 || pos + segLen > bytes.length) {
      return "truncated JPEG segment"
    }

    if (isSofMarker(marker)) {
      if (segLen < 8) return "malformed JPEG SOF segment"
      const height = readU16BE(bytes, pos + 3)
      const width = readU16BE(bytes, pos + 5)
      if (width === 0 || height === 0 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
        return "invalid JPEG dimensions"
      }
      sawSof = true
    }

    if (marker === 0xda) {
      sawSos = true
      pos += segLen
      // Scan entropy-coded data forward for EOI (FF D9).
      // Stop as soon as a valid trailing EOI is found (skipping byte-stuffed FF 00 and RST0..RST7).
      let foundEoi = false
      for (let i = bytes.length - 2; i >= pos; i--) {
        if (bytes[i] === 0xff && bytes[i + 1] === 0xd9) {
          foundEoi = true
          break
        }
      }
      if (!foundEoi) return "truncated JPEG (missing EOI marker)"
      return sawSof ? null : "JPEG missing SOF frame header"
    }

    pos += segLen
  }
  return "truncated JPEG (missing EOI marker)"
}

const validatePngBytes = (bytes: Uint8Array): string | null => {
  if (bytes.length < 33) return "truncated PNG"
  if (detectMagicMime(bytes) !== "image/png") return "invalid PNG signature"

  let pos = 8
  let sawIhdr = false
  let sawIdat = false
  let sawIend = false
  let chunkIdx = 0

  while (pos + 12 <= bytes.length) {
    const chunkLen = readU32BE(bytes, pos)
    const chunkType = asciiSlice(bytes, pos + 4, 4)
    if (!/^[A-Za-z]{4}$/.test(chunkType)) {
      return "corrupted PNG chunk type"
    }
    const nextPos = pos + 12 + chunkLen
    if (nextPos > bytes.length || nextPos <= pos) {
      return `truncated PNG ${chunkType} chunk`
    }

    if (chunkIdx === 0) {
      if (chunkType !== "IHDR" || chunkLen !== 13) {
        return "malformed PNG IHDR chunk"
      }
      const width = readU32BE(bytes, pos + 8)
      const height = readU32BE(bytes, pos + 12)
      if (width === 0 || height === 0 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
        return "invalid PNG dimensions"
      }
      sawIhdr = true
    } else if (chunkType === "IDAT") {
      sawIdat = true
    } else if (chunkType === "IEND") {
      if (chunkLen !== 0) return "malformed PNG IEND chunk"
      sawIend = true
      break
    }

    pos = nextPos
    chunkIdx++
  }

  if (!sawIhdr) return "PNG missing IHDR"
  if (!sawIdat) return "PNG missing IDAT image data"
  if (!sawIend) return "truncated PNG (missing IEND chunk)"
  return null
}

const validateWebpBytes = (bytes: Uint8Array): string | null => {
  if (bytes.length < 20) return "truncated WebP"
  if (asciiSlice(bytes, 0, 4) !== "RIFF" || asciiSlice(bytes, 8, 4) !== "WEBP") {
    return "invalid WebP header"
  }
  const riffSize = readU32LE(bytes, 4)
  if (riffSize < 12 || riffSize + 8 > bytes.length) {
    return "truncated WebP RIFF payload"
  }
  const chunkFourCc = asciiSlice(bytes, 12, 4)
  if (chunkFourCc !== "VP8 " && chunkFourCc !== "VP8L" && chunkFourCc !== "VP8X") {
    return `unsupported WebP chunk ${chunkFourCc}`
  }
  const chunkSize = readU32LE(bytes, 16)
  if (chunkSize === 0 || 20 + chunkSize > bytes.length) {
    return "truncated WebP frame chunk"
  }
  return null
}

const validateGifBytes = (bytes: Uint8Array): string | null => {
  if (bytes.length < 14) return "truncated GIF"
  const hdr = asciiSlice(bytes, 0, 6)
  if (hdr !== "GIF87a" && hdr !== "GIF89a") return "invalid GIF header"
  const width = readU16LE(bytes, 6)
  const height = readU16LE(bytes, 8)
  if (width === 0 || height === 0 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    return "invalid GIF dimensions"
  }
  let end = bytes.length - 1
  while (end > 10 && bytes[end] === 0x00) end--
  if (bytes[end] !== 0x3b) return "truncated GIF (missing trailer)"
  return null
}

const validatePdfBytes = (bytes: Uint8Array): string | null => {
  if (bytes.length < 20) return "truncated PDF"
  const head = asciiSlice(bytes, 0, Math.min(bytes.length, 1024))
  if (!head.includes("%PDF-")) return "invalid PDF header"
  const tailStart = Math.max(0, bytes.length - 2048)
  const tail = asciiSlice(bytes, tailStart, bytes.length - tailStart)
  if (!tail.includes("%%EOF")) return "truncated PDF (missing %%EOF)"
  return null
}

export type MediaValidationResult =
  | { readonly ok: true; readonly mime: string; readonly repairedMime: boolean }
  | { readonly ok: false; readonly reason: string; readonly declaredMime: string }

const normalizeMime = (raw: string): string => {
  const lower = raw.trim().toLowerCase().split(";")[0]?.trim() ?? ""
  if (lower === "image/jpg") return "image/jpeg"
  return lower
}

export const validateInlineMediaBytes = (
  declaredMimeRaw: string,
  base64Data: string
): MediaValidationResult => {
  const declaredMime = normalizeMime(declaredMimeRaw) || "application/octet-stream"
  const bytes = decodeStrictBase64(base64Data)
  if (!bytes) {
    return { ok: false, reason: "invalid or empty base64 data", declaredMime }
  }

  // Allow non-image/non-pdf audio/video payloads through basic base64 check unless clearly empty.
  const isAudioOrVideo =
    declaredMime.startsWith("audio/") || declaredMime.startsWith("video/")
  const detected = detectMagicMime(bytes)

  if (isAudioOrVideo && detected === null) {
    if (bytes.length < 16) {
      return { ok: false, reason: "truncated media file", declaredMime }
    }
    return { ok: true, mime: declaredMime, repairedMime: false }
  }

  const targetMime = detected ?? declaredMime
  let err: string | null = null
  switch (targetMime) {
    case "image/jpeg":
      err = validateJpegBytes(bytes)
      break
    case "image/png":
      err = validatePngBytes(bytes)
      break
    case "image/webp":
      err = validateWebpBytes(bytes)
      break
    case "image/gif":
      err = validateGifBytes(bytes)
      break
    case "application/pdf":
      err = validatePdfBytes(bytes)
      break
    default:
      err = `unsupported or unrecognized media format (${declaredMime})`
      break
  }

  if (err !== null) {
    return { ok: false, reason: err, declaredMime }
  }
  return {
    ok: true,
    mime: targetMime,
    repairedMime: targetMime !== declaredMime
  }
}

const DATA_URL_RE = /^data:([^;,\s]+)(?:;[^,]*)?;base64,([\s\S]*)$/i

export const validateDataUrlMedia = (
  url: string
):
  | { readonly ok: true; readonly url: string; readonly repaired: boolean }
  | { readonly ok: false; readonly reason: string; readonly declaredMime: string } => {
  const trimmed = url.trim()
  if (!trimmed.toLowerCase().startsWith("data:")) {
    // Non-data URLs (https://, gs://) are passed through unchanged.
    return { ok: true, url, repaired: false }
  }
  const match = DATA_URL_RE.exec(trimmed)
  if (!match) {
    return {
      ok: false,
      reason: "malformed data URL (expected base64 encoding)",
      declaredMime: "unknown"
    }
  }
  const declaredMime = match[1]!
  const b64 = match[2]!
  const check = validateInlineMediaBytes(declaredMime, b64)
  if (!check.ok) return check
  if (check.repairedMime) {
    const cleanB64 = b64.replace(/\s+/g, "")
    return { ok: true, url: `data:${check.mime};base64,${cleanB64}`, repaired: true }
  }
  return { ok: true, url, repaired: false }
}

const buildOmittedNotice = (label: string, reason: string): Record<string, unknown> => ({
  type: "text",
  text: `[Attachment omitted: ${label} could not be decoded (${reason}).]`
})

const isInlineMediaPart = (part: Record<string, unknown>): boolean => {
  const type = typeof part["type"] === "string" ? part["type"] : ""
  if (type === "image_url" || type === "file" || type === "input_audio" || type === "media") {
    return true
  }
  if (isRecord(part["inline_data"]) || isRecord(part["inlineData"])) {
    return true
  }
  if (type === "image" && isRecord(part["source"]) && part["source"]["type"] === "base64") {
    return true
  }
  return false
}

const sanitizeContentPart = (
  part: unknown,
  opts: {
    readonly stripAllInlineMedia: boolean
    readonly stripReason: string
    readonly normalizePdfFilePartsForVertex: boolean
  }
): { readonly part: unknown; readonly mutated: boolean; readonly hadInlineMedia: boolean } => {
  if (!isRecord(part)) return { part, mutated: false, hadInlineMedia: false }
  const type = typeof part["type"] === "string" ? part["type"] : ""

  if (!isInlineMediaPart(part)) {
    return { part, mutated: false, hadInlineMedia: false }
  }

  if (opts.stripAllInlineMedia) {
    return {
      part: buildOmittedNotice(type || "inline media", opts.stripReason),
      mutated: true,
      hadInlineMedia: true
    }
  }

  // OpenAI / Vertex Chat Completions `image_url`: { type: "image_url", image_url: { url: "data:..." } | "data:..." }
  if (type === "image_url") {
    const imgField = part["image_url"]
    if (typeof imgField === "string") {
      const res = validateDataUrlMedia(imgField)
      if (!res.ok) {
        return {
          part: buildOmittedNotice(res.declaredMime, res.reason),
          mutated: true,
          hadInlineMedia: true
        }
      }
      if (res.repaired) {
        return { part: { ...part, image_url: res.url }, mutated: true, hadInlineMedia: true }
      }
      return { part, mutated: false, hadInlineMedia: imgField.trim().toLowerCase().startsWith("data:") }
    }
    if (isRecord(imgField) && typeof imgField["url"] === "string") {
      const res = validateDataUrlMedia(imgField["url"])
      if (!res.ok) {
        return {
          part: buildOmittedNotice(res.declaredMime, res.reason),
          mutated: true,
          hadInlineMedia: true
        }
      }
      if (res.repaired) {
        return {
          part: { ...part, image_url: { ...imgField, url: res.url } },
          mutated: true,
          hadInlineMedia: true
        }
      }
      return {
        part,
        mutated: false,
        hadInlineMedia: imgField["url"].trim().toLowerCase().startsWith("data:")
      }
    }
    return {
      part: buildOmittedNotice("image_url", "missing image_url.url"),
      mutated: true,
      hadInlineMedia: true
    }
  }

  // OpenAI `file`: { type: "file", file: { file_data: "data:..." | "<b64>", filename?, mime_type? } }
  if (type === "file") {
    const fileObj = isRecord(part["file"]) ? part["file"] : null
    const rawData =
      fileObj && typeof fileObj["file_data"] === "string"
        ? fileObj["file_data"]
        : typeof part["data"] === "string"
          ? part["data"]
          : typeof part["url"] === "string"
            ? part["url"]
            : null
    if (rawData !== null) {
      if (rawData.trim().toLowerCase().startsWith("data:")) {
        const res = validateDataUrlMedia(rawData)
        if (!res.ok) {
          return {
            part: buildOmittedNotice(res.declaredMime, res.reason),
            mutated: true,
            hadInlineMedia: true
          }
        }
        const normalizedUrl = res.url
        const isPdfDataUrl = normalizedUrl.trim().toLowerCase().startsWith("data:application/pdf;")
        // Vertex AI's OpenAI-compatible Chat Completions endpoint accepts inline PDFs
        // via `{ type: "image_url", image_url: { url: "data:application/pdf;base64,..." } }`
        // rather than OpenAI's `{ type: "file", file: { file_data } }` extension.
        if (opts.normalizePdfFilePartsForVertex && isPdfDataUrl) {
          return {
            part: {
              type: "image_url",
              image_url: { url: normalizedUrl }
            },
            mutated: true,
            hadInlineMedia: true
          }
        }
        if (res.repaired && fileObj && typeof fileObj["file_data"] === "string") {
          return {
            part: { ...part, file: { ...fileObj, file_data: normalizedUrl } },
            mutated: true,
            hadInlineMedia: true
          }
        }
        return { part, mutated: false, hadInlineMedia: true }
      }
      if (/^https?:\/\//i.test(rawData.trim()) || /^gs:\/\//i.test(rawData.trim())) {
        return { part, mutated: false, hadInlineMedia: false }
      }
      const declaredMime =
        (fileObj && typeof fileObj["mime_type"] === "string" && fileObj["mime_type"]) ||
        (typeof part["mime_type"] === "string" && part["mime_type"]) ||
        (typeof part["media_type"] === "string" && part["media_type"]) ||
        "application/pdf"
      const check = validateInlineMediaBytes(declaredMime, rawData)
      if (!check.ok) {
        return {
          part: buildOmittedNotice(check.declaredMime, check.reason),
          mutated: true,
          hadInlineMedia: true
        }
      }
      if (opts.normalizePdfFilePartsForVertex && check.mime === "application/pdf") {
        const cleanB64 = rawData.replace(/\s+/g, "")
        return {
          part: {
            type: "image_url",
            image_url: { url: `data:application/pdf;base64,${cleanB64}` }
          },
          mutated: true,
          hadInlineMedia: true
        }
      }
      return { part, mutated: false, hadInlineMedia: true }
    }
    return { part, mutated: false, hadInlineMedia: false }
  }

  // Gemini `inline_data` / `inlineData`
  const inlineObj = isRecord(part["inline_data"])
    ? part["inline_data"]
    : isRecord(part["inlineData"])
      ? part["inlineData"]
      : null
  if (inlineObj) {
    const mime =
      (typeof inlineObj["mime_type"] === "string" && inlineObj["mime_type"]) ||
      (typeof inlineObj["mimeType"] === "string" && inlineObj["mimeType"]) ||
      "application/octet-stream"
    const data = typeof inlineObj["data"] === "string" ? inlineObj["data"] : ""
    const check = validateInlineMediaBytes(mime, data)
    if (!check.ok) {
      return {
        part: buildOmittedNotice(check.declaredMime, check.reason),
        mutated: true,
        hadInlineMedia: true
      }
    }
    if (check.repairedMime) {
      const key = isRecord(part["inline_data"]) ? "inline_data" : "inlineData"
      const mimeKey = "mime_type" in inlineObj ? "mime_type" : "mimeType"
      return {
        part: { ...part, [key]: { ...inlineObj, [mimeKey]: check.mime } },
        mutated: true,
        hadInlineMedia: true
      }
    }
    return { part, mutated: false, hadInlineMedia: true }
  }

  // OpenAI `input_audio`: { type: "input_audio", input_audio: { data, format } }
  if (type === "input_audio" && isRecord(part["input_audio"])) {
    const data = typeof part["input_audio"]["data"] === "string" ? part["input_audio"]["data"] : ""
    const fmt = typeof part["input_audio"]["format"] === "string" ? part["input_audio"]["format"] : "wav"
    const check = validateInlineMediaBytes(`audio/${fmt}`, data)
    if (!check.ok) {
      return {
        part: buildOmittedNotice(`audio/${fmt}`, check.reason),
        mutated: true,
        hadInlineMedia: true
      }
    }
    return { part, mutated: false, hadInlineMedia: true }
  }

  return { part, mutated: false, hadInlineMedia: true }
}

export interface SanitizeMultimodalResult {
  readonly messages: ReadonlyArray<unknown>
  readonly mutated: boolean
  readonly omittedCount: number
  readonly repairedCount: number
  readonly hadInlineMedia: boolean
}

export const sanitizeMultimodalMessages = (
  messages: ReadonlyArray<unknown>,
  opts?: {
    readonly stripAllInlineMedia?: boolean | undefined
    readonly stripReason?: string | undefined
    readonly normalizePdfFilePartsForVertex?: boolean | undefined
  }
): SanitizeMultimodalResult => {
  const stripAllInlineMedia = opts?.stripAllInlineMedia === true
  const stripReason =
    opts?.stripReason ?? "upstream provider rejected inline media as malformed or corrupted"
  const normalizePdfFilePartsForVertex = opts?.normalizePdfFilePartsForVertex === true
  let mutated = false
  let omittedCount = 0
  let repairedCount = 0
  let hadInlineMedia = false

  const nextMessages = messages.map((msg) => {
    if (!isRecord(msg)) return msg
    const content = msg["content"]
    if (!Array.isArray(content)) return msg

    let msgMutated = false
    const nextContent = content.map((part) => {
      const res = sanitizeContentPart(part, {
        stripAllInlineMedia,
        stripReason,
        normalizePdfFilePartsForVertex
      })
      if (res.hadInlineMedia) hadInlineMedia = true
      if (res.mutated) {
        msgMutated = true
        if (isRecord(res.part) && res.part["type"] === "text") {
          omittedCount++
        } else {
          repairedCount++
        }
      }
      return res.part
    })

    if (!msgMutated) return msg
    mutated = true
    return { ...msg, content: nextContent }
  })

  return {
    messages: mutated ? nextMessages : messages,
    mutated,
    omittedCount,
    repairedCount,
    hadInlineMedia
  }
}

/**
 * Returns true when an upstream HTTP 400 error indicates Vertex AI / Gemini / OpenAI
 * failed to decode an inline image/PDF/media attachment in the request.
 */
export const isUpstreamMalformedMediaError = (status: number, bodyText: string): boolean => {
  if (status !== 400) return false
  const lower = bodyText.toLowerCase()
  return (
    lower.includes("provided file is malformed") ||
    lower.includes("malformed or corrupted") ||
    lower.includes("could not be decoded") ||
    lower.includes("unable to process input image") ||
    lower.includes("invalid image") ||
    lower.includes("corrupted image") ||
    lower.includes("unsupported mime type") ||
    lower.includes("unsupported content type") ||
    (lower.includes("invalid_argument") &&
      (lower.includes("image") ||
        lower.includes("pdf") ||
        lower.includes("file_data") ||
        lower.includes("decode") ||
        lower.includes("corrupted") ||
        lower.includes("mime")))
  )
}
