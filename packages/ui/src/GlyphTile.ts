import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "./Icon.ts"
import type { UiSlot } from "./types.ts"

/**
 * The glyph tile (docs/design/DESIGN-SYSTEM.md §3.4,
 * docs/design/COMPONENT-LIBRARY.md §4.4).
 *
 * A glyph that stands alone as a target: in a dock, a hint or a history row.
 * Icon only, so it always carries an accessible name. The active tile is the
 * view's one inverted element.
 */
// `R` is what a custom glyph requires. An icon tile requires nothing, so it
// adds no requirement to the view it sits in.
export interface GlyphTileOptions<Msg, R = never> {
  readonly key?: string | undefined
  /** A 16px kit icon. */
  readonly icon?: IconName | undefined
  /** A custom glyph, such as a `RingGlyph`. Used when `icon` is not set. */
  readonly glyph?: UiSlot<Msg, R> | undefined
  /** The accessible name. Required: the tile shows no words. */
  readonly label: string
  /** Inverts the tile. At most one per view. */
  readonly active?: boolean | undefined
  /** `pressed` for a toggle (default), `current` for the current view or place. */
  readonly activeAs?: "pressed" | "current" | undefined
  readonly disabled?: boolean | undefined
  readonly onPress?: Msg | undefined
  /** The id of the hint that explains the tile. */
  readonly describedBy?: string | undefined
  /** 36px (default), or 32px in a dense dock. Touch targets stay 44px. */
  readonly size?: "tile" | "dock" | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

const glyphOf = <Msg, R = never>(
  h: Html.H<Msg>,
  options: { readonly icon?: IconName | undefined; readonly glyph?: UiSlot<Msg, R> | undefined }
) =>
  options.icon !== undefined
    ? Icon(h, { name: options.icon, size: 16 })
    : options.glyph ?? null

export const GlyphTile = <Msg, R = never>(h: Html.H<Msg>, options: GlyphTileOptions<Msg, R>) => {
  const active = options.active === true
  const current = options.activeAs === "current"
  const button = h.button
    .class(options.className ? `oa-glyph-tile ${options.className}` : "oa-glyph-tile")
    .attrs({
      type: "button",
      "aria-label": options.label,
      "aria-pressed": current ? undefined : active ? "true" : "false",
      "aria-current": current && active ? "true" : undefined,
      "aria-describedby": options.describedBy,
      "data-active": active ? "true" : undefined,
      "data-size": options.size ?? "tile",
      disabled: options.disabled ? "" : undefined,
      "data-testid": options.testId
    })
    .children(glyphOf(h, options))
  const keyed = options.key !== undefined ? button.key(options.key) : button
  return options.onPress !== undefined ? keyed.on("click", options.onPress) : keyed
}

export interface GlyphTileMarkOptions<Msg, R = never> {
  readonly icon?: IconName | undefined
  readonly glyph?: UiSlot<Msg, R> | undefined
  readonly size?: "tile" | "dock" | undefined
  readonly className?: string | undefined
}

/**
 * A tile that is not a target: the glyph beside a hint or on a rail. It is
 * hidden from assistive technology, because the text beside it names it.
 */
export const GlyphTileMark = <Msg, R = never>(
  h: Html.H<Msg>,
  options: GlyphTileMarkOptions<Msg, R>
) =>
  h.span
    .class(options.className ? `oa-glyph-tile ${options.className}` : "oa-glyph-tile")
    .attrs({
      "data-static": "true",
      "data-size": options.size ?? "tile",
      "aria-hidden": "true"
    })
    .children(glyphOf(h, options))
