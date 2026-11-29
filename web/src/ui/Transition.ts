import type { Html } from "@effect/ui/html"
import type { UiChild } from "./types.ts"

export type TransitionState = "entering" | "entered" | "exiting"

export interface TransitionBoxOptions<Msg, C extends UiChild<Msg>> {
  readonly state?: TransitionState | undefined
  readonly durationMs?: number | undefined
  readonly className?: string | undefined
  readonly children: C
}

export const TransitionBox = <Msg, C extends UiChild<Msg>>(
  h: Html.H<Msg>,
  options: TransitionBoxOptions<Msg, C>
) => {
  const el = h.div
    .class(options.className ? `oa-transition ${options.className}` : "oa-transition")
    .attr("data-state", options.state ?? "entered")
  return (
    options.durationMs !== undefined
      ? el.style({ "--oa-transition-duration": `${options.durationMs}ms` })
      : el
  ).children(options.children)
}

export const TransitionGroup = <Msg, C extends UiChild<Msg>>(
  h: Html.H<Msg>,
  options: {
    readonly className?: string | undefined
    readonly children: C
  }
) =>
  h.div
    .class(options.className ? `relative ${options.className}` : "relative")
    .children(options.children)
