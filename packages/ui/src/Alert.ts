import type { Html } from "effect/ui/html"
import type { IconName } from "./Icon.ts"
import { RingGlyph, type RingGlyphTone } from "./RingGlyph.ts"
import type { AlertColor, AlertVariant, UiSlot } from "./types.ts"

export interface AlertOptions<Msg, R = never> {
  readonly color?: AlertColor | undefined
  /** @deprecated Darklit alerts have one look. Every variant renders the same. */
  readonly variant?: AlertVariant | undefined
  readonly title?: UiSlot<Msg, R> | undefined
  readonly description?: UiSlot<Msg, R> | undefined
  readonly actions?: UiSlot<Msg, R> | undefined
  readonly actionsPlacement?: "end" | "bottom" | undefined
  /** `false` hides the ring. A named icon is ignored: the ring is the only indicator. */
  readonly icon?: IconName | false | undefined
  readonly className?: string | undefined
  readonly attrs?: Record<string, string | undefined> | undefined
}

/** The ring stroke for each alert colour. Neutral alerts draw a plain bright ring. */
const alertTone = (color: AlertColor): RingGlyphTone | undefined => {
  switch (color) {
    case "warning":
    case "caution":
      return "warn"
    case "danger":
      return "alert"
    case "success":
      return "ok"
    case "info":
    case "discovery":
      return "info"
    default:
      return undefined
  }
}

/**
 * A ring plus one line (docs/design/COMPONENT-LIBRARY.md §4.10). It has no box
 * and no fill. `color` picks the ring stroke. `variant` and a named `icon` are
 * kept so old call sites compile, and both render the same flat alert.
 */
export const Alert = <Msg, R = never>(
  h: Html.H<Msg>,
  options: AlertOptions<Msg, R>
) => {
  const color = options.color ?? "primary"
  const tone = alertTone(color)
  const placement = options.actionsPlacement ?? "end"

  return h.div
    .class(options.className ? `oa-alert ${options.className}` : "oa-alert")
    .attrs({
      role: color === "danger" ? "alert" : "status",
      "data-color": color,
      "data-actions-placement": placement,
      ...options.attrs
    })
    .children(
      options.icon === false
        ? null
        : h.div
          .class("oa-alert-indicator")
          .children(
            RingGlyph(
              h,
              tone === undefined
                ? { state: "active", activeForm: "ring", decorative: true }
                : { state: "semantic", tone, decorative: true }
            )
          ),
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
