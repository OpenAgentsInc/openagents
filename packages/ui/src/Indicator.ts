import type { Html } from "effect/ui/html"
import { initSpinnerEpoch } from "./dom/spinnerEpoch.ts"

export interface LoadingIndicatorOptions {
  readonly size?: number | string | undefined
  readonly stroke?: number | undefined
  readonly className?: string | undefined
  readonly label?: string | undefined
}

export const LoadingIndicator = <Msg>(
  h: Html.H<Msg>,
  options?: LoadingIndicatorOptions | undefined
) => {
  initSpinnerEpoch()
  const style: Record<string, string> = {}
  if (options?.size !== undefined) {
    style["--indicator-size"] =
      typeof options.size === "number" ? `${options.size}px` : options.size
  }
  if (options?.stroke !== undefined) {
    style["--indicator-stroke"] = `${options.stroke}px`
  }
  return h.span
    .class(options?.className ? `oa-spinner ${options.className}` : "oa-spinner")
    .style(style)
    .attrs({
      role: "status",
      "aria-label": options?.label ?? "Loading"
    })
}

export interface LoadingDotsOptions {
  readonly className?: string | undefined
  readonly label?: string | undefined
}

export const LoadingDots = <Msg>(
  h: Html.H<Msg>,
  options?: LoadingDotsOptions | undefined
) =>
  h.span
    .class(options?.className ? `oa-dots ${options.className}` : "oa-dots")
    .attrs({
      role: "status",
      "aria-label": options?.label ?? "Loading"
    })
    .children(
      h.span.class("oa-dot"),
      h.span.class("oa-dot"),
      h.span.class("oa-dot")
    )

export interface CircularProgressOptions {
  readonly progress: number
  readonly size?: number | string | undefined
  readonly strokeWidth?: number | undefined
  readonly className?: string | undefined
  readonly label?: string | undefined
}

export const CircularProgress = <Msg>(
  h: Html.H<Msg>,
  options: CircularProgressOptions
) => {
  const clamped = Math.max(0, Math.min(100, options.progress))
  const circumference = 2 * Math.PI * 8
  const offset = circumference - circumference * (clamped / 100)
  const style: Record<string, string> = {}
  if (options.size !== undefined) {
    style["--circular-progress-size"] =
      typeof options.size === "number" ? `${options.size}px` : options.size
  }
  if (options.strokeWidth !== undefined) {
    style["--circular-progress-stroke"] = `${Math.min(4, options.strokeWidth)}px`
  }
  return h.div
    .class(options.className ? `oa-progress ${options.className}` : "oa-progress")
    .style(style)
    .attrs({
      role: "progressbar",
      "aria-valuenow": String(Math.round(clamped)),
      "aria-valuemin": "0",
      "aria-valuemax": "100",
      "aria-label": options.label ?? "Progress"
    })
    .children(
      h.svg
        .class("oa-progress-track")
        .attrs({ viewBox: "0 0 20 20", "aria-hidden": "true" })
        .children(h.circle.attrs({ cx: "10", cy: "10", r: "8", fill: "none" })),
      h.svg
        .class("oa-progress-bar")
        .attrs({ viewBox: "0 0 20 20", "aria-hidden": "true" })
        .style({
          strokeDasharray: String(circumference),
          strokeDashoffset: String(offset)
        })
        .children(h.circle.attrs({ cx: "10", cy: "10", r: "8", fill: "none" }))
    )
}
