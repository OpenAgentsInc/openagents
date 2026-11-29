import type { Html } from "@effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"
import type { AlertColor, AlertVariant, UiSlot } from "./types.ts"

export interface AlertOptions<Msg, R = never> {
  readonly color?: AlertColor | undefined
  readonly variant?: AlertVariant | undefined
  readonly title?: UiSlot<Msg, R> | undefined
  readonly description?: UiSlot<Msg, R> | undefined
  readonly actions?: UiSlot<Msg, R> | undefined
  readonly actionsPlacement?: "end" | "bottom" | undefined
  readonly icon?: IconName | false | undefined
  readonly className?: string | undefined
  readonly attrs?: Record<string, string | undefined> | undefined
}

const defaultAlertIcon = (color: AlertColor): IconName => {
  switch (color) {
    case "warning":
    case "caution":
    case "danger":
      return "warning"
    case "success":
      return "check-circle"
    default:
      return "info"
  }
}

export const Alert = <Msg, R = never>(
  h: Html.H<Msg>,
  options: AlertOptions<Msg, R>
) => {
  const color = options.color ?? "primary"
  const variant = options.variant ?? "soft"
  const placement = options.actionsPlacement ?? "end"

  return h.div
    .class(options.className ? `oa-alert ${options.className}` : "oa-alert")
    .attrs({
      role: color === "danger" ? "alert" : "status",
      "data-color": color,
      "data-variant": variant,
      "data-actions-placement": placement,
      ...options.attrs
    })
    .children(
      options.icon === false
        ? null
        : h.div
          .class("oa-alert-indicator")
          .children(Icon(h, { name: options.icon ?? defaultAlertIcon(color), size: 18 })),
      h.div.class("oa-alert-content").children(
        h.div.class("oa-alert-message").children(
          options.title !== undefined
            ? h.div.class("oa-alert-title").children(options.title)
            : null,
          options.description !== undefined
            ? h.div.class("oa-alert-description").children(options.description)
            : null
        ),
        options.actions !== undefined
          ? h.div.class("oa-alert-actions").children(options.actions)
          : null
      )
    )
}
