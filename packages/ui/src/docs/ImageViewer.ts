/**
 * Clickable image component that opens the full-screen zoom/pan lightbox
 * (`openImageLightbox`). Reusable across docs, chat, and component library.
 */
import { Component, Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { openImageLightbox, type ImageLightboxItem } from "./imageLightbox.ts"

const ImageViewerItemSchema = Schema.Struct({
  src: Schema.String,
  alt: Schema.optional(Schema.String),
  caption: Schema.optional(Schema.String)
})

const AttachImageViewerClick = Mount.make(
  "oa-docs/ImageViewerClick",
  {
    args: {
      items: Schema.Array(ImageViewerItemSchema),
      index: Schema.Number
    }
  },
  (host: HTMLElement, initial) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const onClick = (event: Event) => {
          event.preventDefault()
          event.stopPropagation()
          openImageLightbox({
            items: initial.items,
            initialIndex: initial.index
          })
        }
        host.addEventListener("click", onClick)
        return onClick
      }),
      (onClick) => Effect.sync(() => host.removeEventListener("click", onClick))
    ).pipe(Effect.as(Component.noop))
)

export interface ImageViewerOptions {
  readonly src: string
  readonly alt?: string | undefined
  readonly caption?: string | undefined
  /** Optional full gallery list so the viewer supports Prev/Next navigation. */
  readonly gallery?: ReadonlyArray<ImageLightboxItem> | undefined
  readonly galleryIndex?: number | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/** A clickable image figure that opens a full-screen zoom & pan lightbox. */
export const ImageViewer = <Msg>(h: Html.H<Msg>, options: ImageViewerOptions) => {
  const items: ReadonlyArray<ImageLightboxItem> =
    options.gallery !== undefined && options.gallery.length > 0
      ? options.gallery
      : [
          {
            src: options.src,
            ...(options.alt !== undefined ? { alt: options.alt } : {}),
            ...(options.caption !== undefined ? { caption: options.caption } : {})
          }
        ]
  const index = options.galleryIndex ?? 0
  const caption = options.caption?.trim() ?? ""
  const alt = options.alt?.trim() ?? caption
  return h.figure
    .class(options.className ? `oa-doc-figure ${options.className}` : "oa-doc-figure")
    .attrs({ "data-state": "ready", "data-testid": options.testId ?? "image-viewer-trigger" })
    .children(
      h.button
        .class("oa-image-trigger")
        .attrs({
          type: "button",
          "aria-label": alt.length > 0 ? `Zoom image: ${alt}` : "Zoom image",
          title: "Click to zoom",
          "data-testid": options.testId ? `${options.testId}-btn` : "image-viewer-trigger-btn"
        })
        .onMount(
          AttachImageViewerClick({
            items: items.map((item) => ({
              src: item.src,
              ...(item.alt !== undefined ? { alt: item.alt } : {}),
              ...(item.caption !== undefined ? { caption: item.caption } : {})
            })),
            index
          })
        )
        .children(
          h.img.class("oa-doc-image").attrs({
            src: options.src,
            alt
          })
        ),
      caption.length > 0 ? h.figcaption.class("oa-doc-caption").children(caption) : null
    )
}
