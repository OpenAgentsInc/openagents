/**
 * On-device attachment normalization (JPEG EXIF GPS stripping + <= 1568px downscaling),
 * psf1.* preview URL resolution, removable composer attachment chips, and inline
 * transcript thumbnail views for Psionic Code Mobile.
 */
import type { Html } from "effect/ui/html"
import {
  ArcadeButton,
  Drawer,
  RingGlyph,
  Row,
  RowList,
  SciFiFrame
} from "@openagentsinc/ui"
import type {
  MobileAttachmentSourceKind,
  MobilePickedAttachment,
  MobileRecentPhotoThumb,
  PairedHostSummary
} from "@openagentsinc/shared/mobile-bridge.ts"

export const MAX_IMAGE_LONG_EDGE_PX = 1568
export const JPEG_EXPORT_QUALITY = 0.82
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

export interface TranscriptAttachmentBadge {
  readonly id: string
  readonly kind: "image" | "file"
  readonly fileName: string
  readonly mediaType: string
  readonly previewUrl?: string | undefined
  readonly dataUrl?: string | undefined
}

function asciiMatchAt(bytes: Uint8Array, offset: number, ascii: string): boolean {
  if (offset < 0 || offset + ascii.length > bytes.length) return false
  for (let i = 0; i < ascii.length; i += 1) {
    if (bytes[offset + i] !== ascii.charCodeAt(i)) return false
  }
  return true
}

/**
 * Losslessly strips JPEG `APP1` (`0xFFE1` Exif / XMP GPS) metadata segments prior to `SOS`
 * (`0xFFDA`) without recompressing scanlines when pixel dimensions are already <= 1568px
 * or in headless non-Canvas environments.
 */
export function stripJpegExifSegments(bytes: Uint8Array): {
  readonly bytes: Uint8Array
  readonly stripped: boolean
} {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { bytes, stripped: false }
  }

  const keptChunks: Array<Uint8Array> = [bytes.subarray(0, 2)]
  let cursor = 2
  let stripped = false

  while (cursor < bytes.length) {
    if (bytes[cursor] !== 0xff) {
      keptChunks.push(bytes.subarray(cursor))
      break
    }
    let markerPos = cursor + 1
    while (markerPos < bytes.length && bytes[markerPos] === 0xff) {
      markerPos += 1
    }
    if (markerPos >= bytes.length) {
      keptChunks.push(bytes.subarray(cursor))
      break
    }
    const marker = bytes[markerPos]!
    // Standalone markers without length (TEM 0x01, RST0..RST7 0xD0..0xD7, SOI 0xD8, EOI 0xD9)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      keptChunks.push(bytes.subarray(cursor, markerPos + 1))
      cursor = markerPos + 1
      if (marker === 0xd9) break
      continue
    }
    // Start of Scan (0xDA): copy remainder of compressed scan + EOI verbatim
    if (marker === 0xda) {
      keptChunks.push(bytes.subarray(cursor))
      break
    }
    if (markerPos + 2 >= bytes.length) {
      keptChunks.push(bytes.subarray(cursor))
      break
    }
    const segLen = (bytes[markerPos + 1]! << 8) | bytes[markerPos + 2]!
    if (segLen < 2 || markerPos + 1 + segLen > bytes.length) {
      keptChunks.push(bytes.subarray(cursor))
      break
    }
    const payloadOffset = markerPos + 3
    const nextCursor = markerPos + 1 + segLen

    const isExifOrXmpApp1 =
      marker === 0xe1 &&
      (asciiMatchAt(bytes, payloadOffset, "Exif\0\0") ||
        asciiMatchAt(bytes, payloadOffset, "http://ns.adobe.com/xap/1.0/"))

    if (isExifOrXmpApp1) {
      stripped = true
    } else {
      keptChunks.push(bytes.subarray(cursor, nextCursor))
    }
    cursor = nextCursor
  }

  if (!stripped) {
    return { bytes, stripped: false }
  }
  const totalLen = keptChunks.reduce((acc, c) => acc + c.length, 0)
  const out = new Uint8Array(totalLen)
  let writeOffset = 0
  for (const chunk of keptChunks) {
    out.set(chunk, writeOffset)
    writeOffset += chunk.length
  }
  return { bytes: out, stripped: true }
}

export function computeDownscaledDimensions(
  width: number,
  height: number,
  maxLongEdge: number = MAX_IMAGE_LONG_EDGE_PX
): { readonly width: number; readonly height: number; readonly scaled: boolean } {
  if (width <= 0 || height <= 0) {
    return { width: 0, height: 0, scaled: false }
  }
  const longEdge = Math.max(width, height)
  if (longEdge <= maxLongEdge) {
    return { width, height, scaled: false }
  }
  const ratio = maxLongEdge / longEdge
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
    scaled: true
  }
}

export function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64")
  }
  let binary = ""
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

export function base64ToUint8(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "")
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(clean, "base64"))
  }
  const bin = atob(clean)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i)
  }
  return out
}

export async function normalizeBrowserPickedFile(
  file: {
    readonly name: string
    readonly type: string
    readonly arrayBuffer: () => Promise<ArrayBuffer>
  },
  idSeed: string
): Promise<MobilePickedAttachment> {
  const rawBytes = new Uint8Array(await file.arrayBuffer())
  if (rawBytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new Error(`Attachment '${file.name}' exceeds 25 MiB limit`)
  }
  const rawType = (file.type || "application/octet-stream").toLowerCase()
  if (rawType === "image/jpeg" || rawType === "image/jpg") {
    const stripped = stripJpegExifSegments(rawBytes)
    return {
      id: idSeed,
      fileName: file.name || "photo.jpg",
      mediaType: "image/jpeg",
      base64Data: uint8ToBase64(stripped.bytes),
      byteLength: stripped.bytes.byteLength,
      exifStripped: true
    }
  }
  return {
    id: idSeed,
    fileName: file.name || "attachment.txt",
    mediaType: rawType || "text/plain",
    base64Data: uint8ToBase64(rawBytes),
    byteLength: rawBytes.byteLength,
    exifStripped: rawType.startsWith("image/")
  }
}

export function resolveHostPreviewUrl(
  previewUrl: string | undefined,
  hostId: string | undefined,
  hosts: ReadonlyArray<PairedHostSummary>
): string | undefined {
  if (!previewUrl) return undefined
  if (
    previewUrl.startsWith("http://") ||
    previewUrl.startsWith("https://") ||
    previewUrl.startsWith("data:")
  ) {
    return previewUrl
  }
  const host = hostId ? hosts.find((h) => h.hostId === hostId) : hosts[0]
  const origin = host?.activeUrl ?? host?.candidateUrls[0]?.url
  if (!origin) return previewUrl
  return `${origin.replace(/\/+$/, "")}${previewUrl.startsWith("/") ? "" : "/"}${previewUrl}`
}

export function extractPsf1PreviewUrlsFromText(text: string | undefined): ReadonlyArray<string> {
  if (!text) return []
  const matches = text.match(/\/api\/session\/[^/\s"')]+\/file\?[^\s"')]*ticket=psf1\.[^\s"')]+/g)
  if (!matches) return []
  return [...new Set(matches)]
}

export function renderAttachmentSourceSheet<Msg>(
  h: Html.H<Msg>,
  opts: {
    readonly open: boolean
    readonly recentPhotos?: ReadonlyArray<MobileRecentPhotoThumb> | undefined
    readonly photoPermission?: "authorized" | "limited" | "prompt" | "denied" | undefined
    readonly onClose: Msg
    readonly onPickSource: (source: MobileAttachmentSourceKind) => Msg
    readonly onRequestRecentPhotos?: Msg | undefined
    readonly onPickRecentPhoto?: ((assetId: string) => Msg) | undefined
  }
) {
  const recentPhotos = opts.recentPhotos ?? []
  return Drawer(h, {
    key: "mobile-attach-source-drawer",
    open: opts.open,
    onClose: opts.onClose,
    title: "Attach",
    swipeDirection: "down",
    className: "pm-diff-drawer",
    testId: "attach-source-drawer",
    children: h.div.class("pm-diff-drawer-stack").children(
      recentPhotos.length > 0 && opts.onPickRecentPhoto
        ? h.div
            .class("pm-recent-photos-section")
            .attrs({ "data-testid": "attach-recent-photos-section" })
            .children(
              h.span.class("pm-recent-photos-label").children("Recent photos · GPS stripped"),
              h.div
                .class("pm-recent-photos-strip")
                .attrs({ "data-testid": "attach-recent-photos-strip" })
                .children(
                  ...recentPhotos.map((photo, idx) =>
                    h.button
                      .key(`recent-photo-${photo.assetId}`)
                      .class("pm-recent-photo-tile")
                      .attrs({
                        type: "button",
                        "aria-label": `Attach recent photo ${idx + 1}`,
                        "data-testid": `attach-recent-photo-${idx}`
                      })
                      .on("click", opts.onPickRecentPhoto!(photo.assetId))
                      .children(
                        h.img.class("pm-recent-photo-img").attrs({
                          src: photo.thumbDataUrl,
                          alt: `Recent photo ${idx + 1}`,
                          loading: "lazy"
                        })
                      )
                  )
                )
            )
        : opts.photoPermission === "prompt" && opts.onRequestRecentPhotos
          ? h.button
              .class("pm-recent-photo-enable-btn")
              .attrs({
                type: "button",
                "data-testid": "attach-enable-recent-photos"
              })
              .on("click", opts.onRequestRecentPhotos)
              .children("Show recent photos")
          : null,
      h.div.class("pm-hud-bay").children(
        SciFiFrame(h, { variant: "corners", strokeWidth: 1, cornerLength: 10 }),
        RowList(h, {
          label: "Attachment sources",
          dividers: true,
          testId: "attach-source-list",
          children: [
            Row(h, {
              key: "src-library",
              size: "settings",
              ring: { state: "semantic", tone: "info", size: 10 },
              pair: { primary: "Photo library", muted: "Images" },
              onSelect: opts.onPickSource("library"),
              mainTestId: "attach-source-library"
            }),
            Row(h, {
              key: "src-camera",
              size: "settings",
              ring: { state: "semantic", tone: "ok", size: 10 },
              pair: { primary: "Camera", muted: "Capture" },
              onSelect: opts.onPickSource("camera"),
              mainTestId: "attach-source-camera"
            }),
            Row(h, {
              key: "src-files",
              size: "settings",
              ring: { state: "idle", size: 10 },
              pair: { primary: "Files", muted: "Documents" },
              onSelect: opts.onPickSource("files"),
              mainTestId: "attach-source-files"
            })
          ]
        })
      )
    )
  })
}

export function renderComposerAttachmentChips<Msg>(
  h: Html.H<Msg>,
  opts: {
    readonly attachments: ReadonlyArray<MobilePickedAttachment>
    readonly onRemove: (attachmentId: string) => Msg
  }
) {
  if (opts.attachments.length === 0) return null
  return h.div
    .key("composer-attachments-strip")
    .class("pm-attachment-strip")
    .attrs({ "data-testid": "composer-attachments-strip" })
    .children(
      ...opts.attachments.map((att, idx) => {
        const isImg = att.mediaType.startsWith("image/")
        const dataSrc = isImg ? `data:${att.mediaType};base64,${att.base64Data}` : undefined
        return h.div
          .key(`draft-att-${att.id}`)
          .class("pm-attachment-chip")
          .attrs({ "data-testid": `composer-attachment-chip-${idx}` })
          .children(
            dataSrc
              ? h.img.class("pm-attachment-thumb").attrs({
                  src: dataSrc,
                  alt: att.fileName,
                  "data-testid": `composer-attachment-thumb-${idx}`
                })
              : RingGlyph(h, { state: "semantic", tone: "info", size: 10, decorative: true }),
            h.span.class("pm-attachment-name").children(att.fileName),
            ArcadeButton(h, {
              key: `rm-att-${att.id}`,
              preset: "hud",
              size: "xs",
              onClick: opts.onRemove(att.id),
              ariaLabel: "Remove attachment",
              testId: `remove-attachment-${idx}`,
              attrs: { "data-variant": "ghost" },
              text: "Remove"
            })
          )
      })
    )
}

export function renderTranscriptAttachmentsRow<Msg>(
  h: Html.H<Msg>,
  opts: {
    readonly items: ReadonlyArray<TranscriptAttachmentBadge>
    readonly hostId: string | undefined
    readonly hosts: ReadonlyArray<PairedHostSummary>
    readonly keyPrefix: string
  }
) {
  if (opts.items.length === 0) return null
  return h.div
    .key(`${opts.keyPrefix}-att-row`)
    .class("pm-transcript-attachments")
    .attrs({ "data-testid": "transcript-attachments" })
    .children(
      ...opts.items.map((att, idx) => {
        const imgUrl =
          att.kind === "image"
            ? (resolveHostPreviewUrl(att.previewUrl, opts.hostId, opts.hosts) ?? att.dataUrl)
            : undefined
        return h.div
          .key(`${opts.keyPrefix}-att-${att.id}-${idx}`)
          .class("pm-transcript-attachment-card")
          .children(
            imgUrl
              ? h.img.class("pm-transcript-thumb").attrs({
                  src: imgUrl,
                  alt: att.fileName,
                  loading: "lazy",
                  "data-testid": `transcript-psf1-thumb-${idx}`
                })
              : null,
            h.span.class("pm-attachment-name").children(att.fileName)
          )
      })
    )
}
