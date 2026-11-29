import type { Html } from "@effect/ui/html"
import type { UiChild } from "./types.ts"

export interface ShimmerTextOptions<Msg, C extends UiChild<Msg>> {
  readonly idle?: boolean | undefined
  readonly className?: string | undefined
  readonly children: C
}

export const ShimmerText = <Msg, C extends UiChild<Msg>>(
  h: Html.H<Msg>,
  options: ShimmerTextOptions<Msg, C>
) =>
  h.span
    .class(options.className ? `oa-shimmer ${options.className}` : "oa-shimmer")
    .attr("data-idle", options.idle ? "" : undefined)
    .children(options.children)
