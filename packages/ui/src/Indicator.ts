import type { Html } from "effect/ui/html"
import { RingGlyph, type RingGlyphSize } from "./RingGlyph.ts"

/**
 * Deprecated. These three keep their exports and props so call sites compile,
 * and each draws the one way to show work: a `RingGlyph` in its `working` state
 * (docs/design/COMPONENT-LIBRARY.md §4.1). Use `RingGlyph` in new code.
 */

/** The ring comes in 10, 12 and 14px. A requested size snaps to the nearest. */
const ringSize = (size: number | string | undefined): RingGlyphSize => {
  if (typeof size !== "number") return 12
  return size <= 10 ? 10 : size <= 12 ? 12 : 14
}

export interface LoadingIndicatorOptions {
  readonly size?: number | string | undefined
  /** No longer used. The ring has one stroke. */
  readonly stroke?: number | undefined
  readonly className?: string | undefined
  readonly label?: string | undefined
}

export const LoadingIndicator = <Msg>(
  h: Html.H<Msg>,
  options?: LoadingIndicatorOptions | undefined
) =>
  RingGlyph(h, {
    state: "working",
    size: ringSize(options?.size),
    label: options?.label ?? "Loading",
    className: options?.className
  })

export interface LoadingDotsOptions {
  readonly className?: string | undefined
  readonly label?: string | undefined
}

export const LoadingDots = <Msg>(
  h: Html.H<Msg>,
  options?: LoadingDotsOptions | undefined
) =>
  RingGlyph(h, {
    state: "working",
    size: 12,
    label: options?.label ?? "Loading",
    className: options?.className
  })

export interface CircularProgressOptions {
  readonly progress: number
  readonly size?: number | string | undefined
  /** No longer used. The ring has one stroke. */
  readonly strokeWidth?: number | undefined
  readonly className?: string | undefined
  readonly label?: string | undefined
}

/** A `working` ring that still reports its value to assistive technology. */
export const CircularProgress = <Msg>(
  h: Html.H<Msg>,
  options: CircularProgressOptions
) => {
  const clamped = Math.max(0, Math.min(100, options.progress))
  return h.span
    .class(options.className ? `oa-progress ${options.className}` : "oa-progress")
    .attrs({
      role: "progressbar",
      "aria-valuenow": String(Math.round(clamped)),
      "aria-valuemin": "0",
      "aria-valuemax": "100",
      "aria-label": options.label ?? "Progress"
    })
    .children(RingGlyph(h, { state: "working", size: ringSize(options.size), decorative: true }))
}
