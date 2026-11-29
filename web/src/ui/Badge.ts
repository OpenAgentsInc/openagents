import type { Html } from "@effect/ui/html"
import type { BadgeColor, BadgeSize, BadgeVariant, UiChild } from "./types.ts"

export interface BadgeOptions<Msg, C extends UiChild<Msg>> {
  readonly color?: BadgeColor | undefined
  readonly variant?: BadgeVariant | undefined
  readonly size?: BadgeSize | undefined
  readonly pill?: boolean | undefined
  readonly className?: string | undefined
  readonly attrs?: Record<string, string | undefined> | undefined
  readonly children: C
}

export const Badge = <Msg, C extends UiChild<Msg>>(
  h: Html.H<Msg>,
  options: BadgeOptions<Msg, C>
) => {
  const el = h.span
    .class(options.className ? `oa-badge ${options.className}` : "oa-badge")
    .attrs({
      "data-color": options.color ?? "secondary",
      "data-variant": options.variant ?? "soft",
      "data-size": options.size ?? "sm",
      "data-pill": options.pill ? "" : undefined,
      ...options.attrs
    })
  return el.children(options.children)
}
