import { UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { Schema } from "effect"
import {
  ImageAttachment,
  isSupportedImageMimeType,
  MAX_IMAGE_ATTACHMENTS,
  MAX_IMAGE_BASE64_BYTES,
  type ImageAttachmentMimeType
} from "@openagentsinc/shared/wire.ts"
import { Icon } from "../Icon.ts"
import { primitiveButton, primitiveInput } from "../primitives/ControlPrimitives.ts"

const MAX_RAW_UPLOAD_BYTES = 20 * 1024 * 1024
const TARGET_BASE64_BYTES = 180_000
const TARGET_MAX_DIMENSION = 1280
const PREVIEW_MAX_DIMENSION = 320
const PREVIEW_BASE64_THRESHOLD = 24_000

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|heic|heif|bmp|avif)$/i

let attachmentCounter = 0

const nextAttachmentId = (): string => {
  attachmentCounter += 1
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    const seed = Date.now() + attachmentCounter
    for (let i = 0; i < 16; i += 1) bytes[i] = (seed >>> ((i % 4) * 8)) & 0xff
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(i + chunk, bytes.length))
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

const stripDataUrl = (url: string): string => {
  const idx = url.indexOf(",")
  return idx === -1 ? url : url.slice(idx + 1)
}

const inferMimeFromFile = (file: File): ImageAttachmentMimeType | null => {
  const raw = (file.type || "").trim().toLowerCase()
  const normalized = raw === "image/jpg" ? "image/jpeg" : raw
  if (isSupportedImageMimeType(normalized)) return normalized
  const name = file.name.toLowerCase()
  if (name.endsWith(".png")) return "image/png"
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg"
  if (name.endsWith(".webp")) return "image/webp"
  if (name.endsWith(".gif")) return "image/gif"
  return null
}

const isCandidateImageFile = (file: File): boolean =>
  file.type.toLowerCase().startsWith("image/") || IMAGE_EXT_RE.test(file.name)

const loadImageElement = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error("Could not decode image"))
    img.src = src
  })

const readFileAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    if (typeof FileReader === "undefined") {
      reject(new Error("FileReader unavailable"))
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result)
      } else {
        reject(new Error("Failed to read file"))
      }
    }
    reader.onerror = () => reject(new Error("Failed to read file"))
    reader.readAsDataURL(file)
  })

const encodeCanvasJpeg = (
  img: HTMLImageElement,
  maxDim: number,
  qualities: ReadonlyArray<number>,
  maxBase64Bytes: number
): { readonly data: string; readonly width: number; readonly height: number } | null => {
  if (typeof document === "undefined") return null
  const natW = img.naturalWidth || img.width
  const natH = img.naturalHeight || img.height
  if (natW <= 0 || natH <= 0) return null
  const scale = Math.min(1, maxDim / Math.max(natW, natH))
  const w = Math.max(1, Math.round(natW * scale))
  const h = Math.max(1, Math.round(natH * scale))
  const canvas = document.createElement("canvas")
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext?.("2d")
  if (!ctx) return null
  ctx.drawImage(img, 0, 0, w, h)
  let best = ""
  for (const q of qualities) {
    const dataUrl = canvas.toDataURL("image/jpeg", q)
    if (!dataUrl.startsWith("data:image/jpeg;base64,")) return null
    const b64 = stripDataUrl(dataUrl)
    best = b64
    if (b64.length <= maxBase64Bytes) {
      return { data: b64, width: w, height: h }
    }
  }
  return best.length > 0 ? { data: best, width: w, height: h } : null
}

const canUseCanvasEncoding = (): boolean => {
  if (typeof document === "undefined" || typeof Image === "undefined") return false
  try {
    const c = document.createElement("canvas")
    return Boolean(c.getContext?.("2d"))
  } catch {
    return false
  }
}

const processSingleImageFile = async (file: File): Promise<ImageAttachment> => {
  if (!isCandidateImageFile(file)) {
    throw new Error(`Unsupported file "${file.name || "file"}". Choose a PNG, JPEG, WebP, or GIF image.`)
  }
  if (file.size > MAX_RAW_UPLOAD_BYTES) {
    throw new Error(`"${file.name || "Image"}" is over the 20 MB upload limit.`)
  }

  const inferredMime = inferMimeFromFile(file)
  const rawBuffer = await file.arrayBuffer()
  const rawBytes = new Uint8Array(rawBuffer)
  if (rawBytes.byteLength === 0) {
    throw new Error(`"${file.name || "Image"}" is empty.`)
  }
  const rawBase64 = bytesToBase64(rawBytes)

  // Fast browser path: decode via Image + <canvas> so oversized camera photos & HEIC
  // images from iOS/macOS are automatically normalized and downscaled within oa-worker's budget.
  if (canUseCanvasEncoding()) {
    let objectUrl: string | null = null
    try {
      const src =
        typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
          ? (objectUrl = URL.createObjectURL(file))
          : await readFileAsDataUrl(file)
      const img = await loadImageElement(src)
      const natW = img.naturalWidth || img.width
      const natH = img.naturalHeight || img.height
      const preview = encodeCanvasJpeg(
        img,
        PREVIEW_MAX_DIMENSION,
        [0.68, 0.52, 0.4],
        PREVIEW_BASE64_THRESHOLD
      )

      // Keep crisp lossless PNG / GIF / WebP untouched when already small enough.
      if (
        inferredMime !== null &&
        rawBase64.length <= TARGET_BASE64_BYTES &&
        natW <= TARGET_MAX_DIMENSION &&
        natH <= TARGET_MAX_DIMENSION
      ) {
        return {
          id: nextAttachmentId(),
          name: file.name || "image",
          mimeType: inferredMime,
          data: rawBase64,
          ...(rawBase64.length > PREVIEW_BASE64_THRESHOLD && preview
            ? { previewData: preview.data }
            : {}),
          width: natW,
          height: natH,
          sizeBytes: rawBytes.byteLength
        }
      }

      let encoded = encodeCanvasJpeg(
        img,
        TARGET_MAX_DIMENSION,
        [0.84, 0.72, 0.6, 0.48],
        TARGET_BASE64_BYTES
      )
      if (!encoded || encoded.data.length > TARGET_BASE64_BYTES) {
        encoded = encodeCanvasJpeg(img, 960, [0.68, 0.54, 0.42], TARGET_BASE64_BYTES)
      }
      if (!encoded || encoded.data.length > MAX_IMAGE_BASE64_BYTES) {
        encoded = encodeCanvasJpeg(img, 720, [0.55, 0.4], TARGET_BASE64_BYTES)
      }
      if (encoded && encoded.data.length <= MAX_IMAGE_BASE64_BYTES) {
        return {
          id: nextAttachmentId(),
          name: file.name || "image.jpg",
          mimeType: "image/jpeg",
          data: encoded.data,
          ...(encoded.data.length > PREVIEW_BASE64_THRESHOLD && preview
            ? { previewData: preview.data }
            : {}),
          width: encoded.width,
          height: encoded.height,
          sizeBytes: Math.round((encoded.data.length * 3) / 4)
        }
      }
    } catch {
      // Fall through to raw supported bytes when canvas decoding fails (e.g. headless DOM tests)
    } finally {
      if (objectUrl !== null) {
        try {
          URL.revokeObjectURL(objectUrl)
        } catch {
          // ignore
        }
      }
    }
  }

  if (inferredMime === null) {
    throw new Error(`Could not decode "${file.name || "image"}". Try PNG, JPEG, WebP, or GIF.`)
  }
  if (rawBase64.length > MAX_IMAGE_BASE64_BYTES) {
    throw new Error(`"${file.name || "Image"}" is too large to attach.`)
  }
  return {
    id: nextAttachmentId(),
    name: file.name || "image",
    mimeType: inferredMime,
    data: rawBase64,
    sizeBytes: rawBytes.byteLength
  }
}

export interface ProcessImagesResult {
  readonly attachments: ReadonlyArray<ImageAttachment>
  readonly error: string | null
}

export const processImageFiles = async (
  files: ReadonlyArray<File>,
  existingCount: number
): Promise<ProcessImagesResult> => {
  const remaining = Math.max(0, MAX_IMAGE_ATTACHMENTS - existingCount)
  if (remaining === 0) {
    return {
      attachments: [],
      error: `You can attach up to ${MAX_IMAGE_ATTACHMENTS} images per message.`
    }
  }
  const acceptedFiles = files.slice(0, remaining)
  const overflowError =
    files.length > remaining
      ? `Only the first ${MAX_IMAGE_ATTACHMENTS} images can be attached per message.`
      : null

  const attachments: Array<ImageAttachment> = []
  let firstError: string | null = overflowError

  for (const file of acceptedFiles) {
    try {
      const processed = await processSingleImageFile(file)
      attachments.push(processed)
    } catch (err) {
      if (firstError === null) {
        firstError = err instanceof Error ? err.message : "Could not attach image."
      }
    }
  }

  return { attachments, error: firstError }
}

export const attachmentDataUrl = (att: ImageAttachment): string =>
  `data:${att.mimeType};base64,${att.data}`

export const attachmentPreviewUrl = (att: ImageAttachment): string =>
  att.previewData
    ? `data:image/jpeg;base64,${att.previewData}`
    : attachmentDataUrl(att)

// ---- Transcript Message Attachment Gallery (with click-to-expand lightbox) ----

const MessageAttachmentGalleryProps = Schema.Struct({
  attachments: Schema.Array(ImageAttachment)
})

const MessageAttachmentGalleryModel = Schema.Struct({
  expandedId: Schema.NullOr(Schema.String)
})

const MessageAttachmentGalleryMessage = UiSchema.TaggedEnum({
  Expanded: { id: Schema.String },
  Closed: {}
})

export const MessageAttachmentGallery = Html.component({
  name: "MessageAttachmentGallery",
  props: MessageAttachmentGalleryProps,
  model: MessageAttachmentGalleryModel,
  message: MessageAttachmentGalleryMessage,
  restore: false
}).make({
  init: () => ({ expandedId: null }),
  update: {
    Expanded: ($, { id }) => $.evolve({ expandedId: id }),
    Closed: ($) => $.evolve({ expandedId: null })
  },
  subscriptions: ({ model }) => [
    model.expandedId !== null &&
      HtmlSubscription.onDocument("keydown", (ev) =>
        ev.key === "Escape" ? MessageAttachmentGalleryMessage.Closed() : undefined
      )
  ],
  view: (h, model) => {
    const attachments = h.props.attachments
    const expanded =
      model.expandedId !== null
        ? attachments.find((a) => a.id === model.expandedId) ?? null
        : null
    const isSingle = attachments.length === 1

    return h.div.class("oa-msg-attachments-wrap").attrs({ "data-testid": "message-attachments" }).children(
      attachments.length === 0
        ? null
        : h.div
          .class(
            isSingle
              ? "flex flex-wrap gap-2"
              : "grid grid-cols-2 gap-1.5"
          )
          .children(
            ...attachments.map((att) =>
              primitiveButton(h)
                .attrs({
                  type: "button",
                  "aria-label": `View ${att.name}`,
                  title: att.name,
                  "data-testid": "message-attachment-thumb"
                })
                .class(
                  isSingle
                    ? "group relative block overflow-hidden rounded-lg border border-subtle bg-surface-secondary p-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    : "group relative block h-28 w-28 overflow-hidden rounded-lg border border-subtle bg-surface-secondary p-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                )
                .on("click", () => MessageAttachmentGalleryMessage.Expanded({ id: att.id }))
                .children(
                  h.img
                    .attrs({
                      src: attachmentDataUrl(att),
                      alt: att.name,
                      loading: "lazy"
                    })
                    .class(
                      isSingle
                        ? "block max-h-64 max-w-full rounded-lg object-contain"
                        : "block h-full w-full object-cover transition-transform duration-150 group-hover:scale-[1.03]"
                    )
                )
            )
          ),

      expanded !== null
        ? h.div
          .attrs({
            role: "dialog",
            "aria-modal": "true",
            "aria-label": expanded.name,
            "data-testid": "attachment-lightbox"
          })
          .class("fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm")
          .on("click", () => MessageAttachmentGalleryMessage.Closed())
          .children(
            primitiveButton(h)
              .attrs({
                type: "button",
                "aria-label": "Close preview"
              })
              .class("fixed top-4 right-4 inline-flex h-9 w-9 items-center justify-center rounded-full border border-subtle bg-surface text-primary hover:bg-surface-secondary cursor-pointer")
              .on("click", () => MessageAttachmentGalleryMessage.Closed())
              .children(Icon(h, { name: "x", size: 16 })),
            h.img
              .attrs({
                src: attachmentDataUrl(expanded),
                alt: expanded.name
              })
              .class("max-h-[85vh] max-w-[90vw] rounded-xl border border-subtle object-contain shadow-2xl")
          )
        : null
    )
  }
})

export const ImageAttachmentActionButton = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly className: string
    readonly ariaLabel: string
    readonly testId?: string | undefined
    readonly iconSize: number
    readonly onClick: Msg
  }
) =>
  primitiveButton(h)
    .class(options.className)
    .attrs({
      type: "button",
      "aria-label": options.ariaLabel,
      ...(options.testId ? { "data-testid": options.testId } : {})
    })
    .on("click", options.onClick)
    .children(Icon(h, { name: "x", size: options.iconSize }))

export const ImageFilePickerControl = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly className: string
    readonly accept: string
    readonly disabled: boolean
    readonly ariaLabel: string
    readonly testId?: string | undefined
    readonly onFiles: (files: ReadonlyArray<File>) => Msg | undefined
  }
) =>
  primitiveInput(h)
    .class(options.className)
    .attrs({
      type: "file",
      accept: options.accept,
      multiple: "",
      "aria-label": options.ariaLabel,
      ...(options.testId ? { "data-testid": options.testId } : {})
    })
    .prop("disabled", options.disabled)
    .value("")
    .on("change", ({ files }): Msg | undefined =>
      files.length > 0 ? options.onFiles(files) : undefined
    )
