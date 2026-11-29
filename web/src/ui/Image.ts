import type { Html } from "@effect/ui/html"

export interface ImageOptions {
  readonly src: string
  readonly alt: string
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly loading?: "eager" | "lazy" | undefined
  readonly className?: string | undefined
  readonly attrs?: Record<string, string | undefined> | undefined
}

export const Image = <Msg>(h: Html.H<Msg>, options: ImageOptions) =>
  h.img
    .class(options.className ? `oa-image ${options.className}` : "oa-image")
    .attrs({
      src: options.src,
      alt: options.alt,
      width: options.width !== undefined ? String(options.width) : undefined,
      height: options.height !== undefined ? String(options.height) : undefined,
      loading: options.loading,
      ...options.attrs
    })
