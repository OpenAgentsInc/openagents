import type { Html } from "@effect/ui/html"

export type SurfaceElevation =
  | "surface"
  | "secondary"
  | "tertiary"
  | "elevated"
  | "elevated-secondary"

export const Surface = <Msg>(
  h: Html.H<Msg>,
  options?: {
    readonly elevation?: SurfaceElevation | undefined
    readonly className?: string | undefined
  } | undefined
) => {
  const base = h.div
    .class(options?.className ? `oa-surface ${options.className}` : "oa-surface")
    .attr("data-elevation", options?.elevation ?? "surface")
  return base
}

export const Card = <Msg>(
  h: Html.H<Msg>,
  options?: {
    readonly elevation?: "surface" | "secondary" | "elevated" | undefined
    readonly className?: string | undefined
  } | undefined
) =>
  h.section
    .class(options?.className ? `oa-card ${options.className}` : "oa-card")
    .attr("data-elevation", options?.elevation ?? "secondary")

export const StatusDot = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly status: "ready" | "running" | "waiting_approval" | "error" | "starting" | string
    readonly className?: string | undefined
  }
) =>
  h.span
    .class(options.className ? `oa-status-dot ${options.className}` : "oa-status-dot")
    .attrs({
      "data-status": options.status,
      "aria-hidden": "true"
    })
