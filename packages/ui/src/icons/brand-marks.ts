import type { Html } from "effect/ui/html"
import { MARK, outlinePaths, strokePaths } from "./openagents-mark.ts"
import { PSIONIC_MARK, psionicStrokePaths } from "./psionic-code-mark.ts"

export interface BrandMarkOptions {
  readonly className?: string | undefined
  readonly size?: number | undefined
}

export interface OpenAgentsMarkOptions extends BrandMarkOptions {
  /**
   * `tile` (default): the white symbol on the black rounded square.
   * `glyph`: the symbol alone, in `currentColor`.
   */
  readonly variant?: "tile" | "glyph" | undefined
  /** Draw filled paths instead of strokes. */
  readonly outline?: boolean | undefined
  /**
   * Ink color. The tile defaults to white, the glyph to `currentColor`. Use an
   * ink token; the mark never takes a semantic color (MARK.md §5).
   */
  readonly color?: string | undefined
  /**
   * Stroke width in the 64-unit square. Leave it unset above 24 px. For the
   * icon weight at 14, 16 or 20 px pass `strokeForPx(1.5, size)`.
   */
  readonly stroke?: number | undefined
}

// The tile ink is MARK.ink in the lower case that favicon.svg and this
// component have always emitted, so the default tile stays byte-identical.
const TILE_INK = MARK.ink.toLowerCase()

/**
 * The OpenAgents mark: the power symbol. Geometry comes from
 * `./openagents-mark.ts` (spec: docs/design/MARK.md). Never redraw it.
 */
export const OpenAgentsMark = <Msg>(
  h: Html.H<Msg>,
  options?: OpenAgentsMarkOptions | undefined
) => {
  const size = String(options?.size ?? 22)
  const variant = options?.variant ?? "tile"
  const ink = options?.color ?? (variant === "tile" ? TILE_INK : "currentColor")
  const strokeWidth = String(options?.stroke ?? MARK.stroke)
  const box = String(MARK.box)
  const svg = h.svg.class(options?.className ?? "lw-mark").attrs({
    viewBox: `0 0 ${box} ${box}`,
    width: size,
    height: size,
    fill: "none",
    "aria-hidden": "true",
    "data-no-autosize": "true"
  })
  const tile =
    variant === "tile"
      ? [
          h.rect.attrs({
            width: box,
            height: box,
            rx: String(MARK.tileRadius),
            fill: MARK.tileFill
          })
        ]
      : []
  if (options?.outline) {
    const outlined = outlinePaths(options?.stroke ?? MARK.stroke)
    return svg.children(
      ...tile,
      h.path.attrs({ d: `${outlined.ring}${outlined.bar}`, fill: ink })
    )
  }
  const stroked = strokePaths()
  return svg.children(
    ...tile,
    h.path.attrs({
      d: stroked.ring,
      fill: "none",
      stroke: ink,
      "stroke-width": strokeWidth,
      "stroke-linecap": "round"
    }),
    h.path.attrs({
      d: stroked.bar,
      fill: "none",
      stroke: ink,
      "stroke-width": strokeWidth,
      "stroke-linecap": "round"
    })
  )
}

export interface PsionicCodeMarkOptions extends BrandMarkOptions {
  /**
   * `tile` (default): white OpenAgents mark + light-blue Psi prongs on black rounded square.
   * `glyph`: the symbol alone (white/currentColor ring + stem, light-blue Psi prongs).
   */
  readonly variant?: "tile" | "glyph" | undefined
  /** Primary ring & vertical bar color (defaults to white on tile, currentColor on glyph). */
  readonly color?: string | undefined
  /** Light-blue Psi prongs color (defaults to `var(--oa-psionic-plasma)`). */
  readonly accentColor?: string | undefined
  /** Stroke width in the 64-unit square. */
  readonly stroke?: number | undefined
}

/**
 * The Psionic Code logo: the OpenAgents power symbol with light-blue Psi (`Ψ`)
 * prongs flanking the vertical bar. Geometry comes from `./psionic-code-mark.ts`.
 */
export const PsionicCodeMark = <Msg>(
  h: Html.H<Msg>,
  options?: PsionicCodeMarkOptions | undefined
) => {
  const size = String(options?.size ?? 32)
  const variant = options?.variant ?? "tile"
  const ink = options?.color ?? (variant === "tile" ? TILE_INK : "currentColor")
  const accent = options?.accentColor ?? "var(--oa-psionic-plasma)"
  const strokeWidth = options?.stroke ?? PSIONIC_MARK.stroke
  const prongStrokeWidth =
    options?.stroke !== undefined
      ? (options.stroke * PSIONIC_MARK.prongStroke) / PSIONIC_MARK.stroke
      : PSIONIC_MARK.prongStroke
  const box = String(PSIONIC_MARK.box)
  const paths = psionicStrokePaths()

  const tile =
    variant === "tile"
      ? [
          h.rect.attrs({
            width: box,
            height: box,
            rx: String(PSIONIC_MARK.tileRadius),
            fill: MARK.tileFill
          })
        ]
      : []

  return h.svg
    .class(options?.className ?? "lw-mark")
    .attrs({
      viewBox: `0 0 ${box} ${box}`,
      width: size,
      height: size,
      fill: "none",
      "aria-hidden": "true",
      "data-no-autosize": "true"
    })
    .children(
      ...tile,
      h.path.attrs({
        d: paths.ring,
        fill: "none",
        stroke: ink,
        "stroke-width": String(strokeWidth),
        "stroke-linecap": "round"
      }),
      h.path.attrs({
        d: paths.prongs,
        fill: "none",
        stroke: accent,
        "stroke-width": String(Math.round(prongStrokeWidth * 100) / 100),
        "stroke-linecap": "round"
      }),
      h.path.attrs({
        d: paths.bar,
        fill: "none",
        stroke: ink,
        "stroke-width": String(strokeWidth),
        "stroke-linecap": "round"
      })
    )
}

export const GoogleMark = <Msg>(
  h: Html.H<Msg>,
  options?: BrandMarkOptions | undefined
) =>
  h.svg
    .class(options?.className ?? "si-mark")
    .attrs({
      viewBox: "0 0 24 24",
      fill: "none",
      "aria-hidden": "true",
      "data-no-autosize": "true"
    })
    .children(
      h.g.attr("transform", "translate(1.575 2) scale(1.25)").children(
        h.path.attrs({
          "fill-rule": "evenodd",
          "clip-rule": "evenodd",
          d: "M16.18 8.1818C16.18 7.61453 16.1291 7.06908 16.0345 6.54544H8.5V9.63999H12.8055C12.62 10.64 12.0564 11.4873 11.2091 12.0545V14.0618H13.7945C15.3073 12.6691 16.18 10.6182 16.18 8.1818Z",
          fill: "#4285F4"
        }),
        h.path.attrs({
          "fill-rule": "evenodd",
          "clip-rule": "evenodd",
          d: "M8.49992 16C10.6599 16 12.4708 15.2836 13.7945 14.0618L11.209 12.0545C10.4926 12.5345 9.57629 12.8182 8.49992 12.8182C6.41629 12.8182 4.65265 11.4109 4.02356 9.51999H1.35083V11.5927C2.66719 14.2073 5.37265 16 8.49992 16Z",
          fill: "#34A853"
        }),
        h.path.attrs({
          "fill-rule": "evenodd",
          "clip-rule": "evenodd",
          d: "M4.02364 9.52001C3.86364 9.04001 3.77273 8.52729 3.77273 8.00001C3.77273 7.47274 3.86364 6.96001 4.02364 6.48001V4.40729H1.35091C0.809091 5.48729 0.5 6.70911 0.5 8.00001C0.5 9.29092 0.809091 10.5127 1.35091 11.5927L4.02364 9.52001Z",
          fill: "#FBBC05"
        }),
        h.path.attrs({
          "fill-rule": "evenodd",
          "clip-rule": "evenodd",
          d: "M8.49992 3.18182C9.67447 3.18182 10.729 3.58545 11.5581 4.37818L13.8526 2.08364C12.4672 0.792727 10.6563 0 8.49992 0C5.37265 0 2.66719 1.79273 1.35083 4.40727L4.02356 6.48C4.65265 4.58909 6.41629 3.18182 8.49992 3.18182Z",
          fill: "#EA4335"
        })
      )
    )

export const AppleMark = <Msg>(
  h: Html.H<Msg>,
  options?: BrandMarkOptions | undefined
) =>
  h.svg
    .class(options?.className ?? "si-mark")
    .attrs({
      viewBox: "0 0 24 24",
      fill: "currentColor",
      "aria-hidden": "true",
      "data-no-autosize": "true"
    })
    .children(
      h.g.attr("transform", "translate(3.86 0) scale(0.02)").children(
        h.path.attr(
          "d",
          "M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z"
        )
      )
    )

export const GitHubMark = <Msg>(
  h: Html.H<Msg>,
  options?: BrandMarkOptions | undefined
) =>
  h.svg
    .class(options?.className ?? "si-mark")
    .attrs({
      viewBox: "0 0 24 24",
      fill: "currentColor",
      "aria-hidden": "true",
      "data-no-autosize": "true"
    })
    .children(
      h.path.attrs({
        "fill-rule": "evenodd",
        "clip-rule": "evenodd",
        d: "M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"
      })
    )
