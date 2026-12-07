import type { Html } from "effect/ui/html"
import type { BadgeColor, BadgeSize, BadgeVariant, UiChild } from "./types.ts"

export interface BadgeOptions<Msg, C extends UiChild<Msg>> {
  /** A semantic colour draws a small hollow ring before the text. It never fills or tints the badge. */
  readonly color?: BadgeColor | undefined
  /** @deprecated Darklit has one badge look: no fill, a hairline, body ink. `soft` and `solid` render the same. */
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
      "data-variant": "outline",
      "data-size": options.size ?? "sm",
      "data-pill": options.pill ? "" : undefined,
      ...options.attrs
    })
  return el.children(options.children)
}
