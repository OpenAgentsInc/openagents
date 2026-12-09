import type { Html } from "effect/ui/html"
import { RingGlyph, type RingGlyphOptions } from "../RingGlyph.ts"
import type { UiSlot } from "../types.ts"

export interface ComposerStatusBannerOptions<Msg, R = never> {
  readonly key: string
  readonly testId: string
  /** The status ring. Idle by default. Its label is read with the line, so keep it decorative. */
  readonly ring?: RingGlyphOptions | undefined
  /** One line, four words or fewer. */
  readonly title: string
  /** The longer detail, such as an error. It shows on hover and is read by screen readers. */
  readonly detail?: string | undefined
  /** The one button. */
  readonly action?: UiSlot<Msg, R> | undefined
  /** Every other action, as a `MoreMenu`. */
  readonly more?: UiSlot<Msg, R> | undefined
  readonly role?: "status" | "alert" | undefined
}

/**
 * The banner docked above the composer: a ring, one line and one button
 * (docs/design/2026-12-07-TRANSITION-ROADMAP.md, 4.9). It has no box and no
 * fill. Other actions go in `more`.
 */
export const ComposerStatusBanner = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ComposerStatusBannerOptions<Msg, R>
) => {
  const detailText =
    typeof options.detail === "string" && options.detail.trim().length > 0
      ? options.detail.trim()
      : undefined
  const tooltipText =
    detailText !== undefined ? `${options.title} — ${detailText}` : options.title
  return h.div
    .key(options.key)
    .class("oa-composer-banner")
    .attrs({
      role: options.role ?? "status",
      "data-testid": options.testId
    })
    .children(
      RingGlyph(h, { ...(options.ring ?? { state: "idle" }), decorative: true }),
      h.span
        .class("oa-composer-banner-title")
        .attrs({ title: tooltipText })
        .children(
          options.title,
          detailText !== undefined
            ? h.span.class("oa-composer-banner-detail").children(` · ${detailText}`)
            : null
        ),
      options.action !== undefined && options.action !== null
        ? h.div.class("oa-composer-banner-action").children(options.action)
        : null,
      options.more !== undefined && options.more !== null
        ? h.div.class("oa-composer-banner-more").children(options.more)
        : null
    )
}
