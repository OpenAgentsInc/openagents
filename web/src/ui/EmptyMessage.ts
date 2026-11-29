import type { Html } from "@effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"
import type { UiSlot } from "./types.ts"

export interface EmptyMessageOptions<Msg, R = never> {
  readonly icon?: IconName | undefined
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly actions?: UiSlot<Msg, R> | undefined
  readonly fill?: "static" | "absolute" | "none" | undefined
  readonly size?: "sm" | "md" | undefined
  readonly color?: "secondary" | "warning" | "danger" | undefined
  readonly className?: string | undefined
  readonly attrs?: Record<string, string | undefined> | undefined
}

export const EmptyMessage = <Msg, R = never>(
  h: Html.H<Msg>,
  options: EmptyMessageOptions<Msg, R>
) => {
  const color = options.color ?? "secondary"
  return h.div
    .class(options.className ? `oa-empty ${options.className}` : "oa-empty")
    .attrs({
      "data-fill": options.fill ?? "none",
      ...options.attrs
    })
    .children(
      options.icon !== undefined
        ? h.div
          .class("oa-empty-icon")
          .attrs({
            "data-size": options.size ?? "md",
            "data-color": color
          })
          .children(Icon(h, { name: options.icon, size: options.size === "sm" ? 18 : 22 }))
        : null,
      options.title !== undefined
        ? h.div
          .class("oa-empty-title")
          .attr("data-color", color)
          .children(options.title)
        : null,
      options.description !== undefined
        ? h.p.class("oa-empty-description").children(options.description)
        : null,
      options.actions !== undefined && options.actions !== null
        ? h.div.class("oa-empty-actions").children(options.actions)
        : null
    )
}
